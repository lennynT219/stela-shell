import { randomBytes } from "node:crypto";
import { GRAPH, collectionPage, drivesEndpoint, graphObject, PilotError, record, type Config, type Grant } from "./client.ts";
import { citation, clean, facet, id, inSite, normalFile, verifiedSite, type DocumentItem } from "./site-scope.ts";

const PAGE_SIZE = 20, MAX_PAGES = 25, REF_TTL = 10 * 60 * 1000;
const FIELDS = "id,name,webUrl,file,folder,remoteItem,deleted,malware,parentReference";
const noRef = () => new PilotError("Referencia de SharePoint desconocida o vencida. Vuelve a explorar desde el sitio.");
const noCursor = () => new PilotError("Cursor de SharePoint no válido. Repite la exploración desde el mismo sitio, biblioteca o carpeta.");

type Scope = { kind: "site"; root: URL } | { kind: "drive" | "folder"; root: URL; drive: string; folder?: string };
type Cursor = { ref: string; next: URL; visited: Set<string> };

class References<T> {
  private readonly values = new Map<string, { value: T; expires: number }>();
  private readonly limit: number;
  private readonly expires: number;
  constructor(limit: number, expires: number) { this.limit = limit; this.expires = expires; }
  clear() { this.values.clear(); }
  forget(key: string) { this.values.delete(key); }
  get(key: string) {
    const entry = this.values.get(key);
    if (entry && entry.expires > Date.now()) return entry.value;
    this.forget(key);
  }
  add(prefix: string, value: T) {
    const key = `${prefix}_${randomBytes(18).toString("base64url")}`;
    this.values.set(key, { value, expires: Math.min(this.expires, Date.now() + REF_TTL) });
    if (this.values.size > this.limit) this.values.delete(this.values.keys().next().value!);
    return key;
  }
}

/** Browsing is a single Graph page per call. Only internally verified references can select a collection. */
export class SiteNavigator {
  private readonly scopes: References<Scope>;
  private readonly cursors: References<Cursor>;
  private readonly host: string;
  private readonly config: Config;
  private readonly grant: Grant;
  private readonly request: typeof fetch;
  private readonly document: (file: DocumentItem) => { ref: string; readable: boolean };
  constructor(config: Config, grant: Grant, request: typeof fetch, document: (file: DocumentItem) => { ref: string; readable: boolean }) {
    this.config = config;
    this.grant = grant;
    this.request = request;
    this.document = document;
    this.scopes = new References(96, grant.expiresAt);
    this.cursors = new References(16, grant.expiresAt);
    this.host = config.site_id.split(",", 1)[0];
  }

  private lifetime = new AbortController();
  clear() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.scopes.clear(); this.cursors.clear();
  }

  async browse(ref: string | undefined, cursor: string | undefined, signal: AbortSignal) {
    signal = AbortSignal.any([signal, this.lifetime.signal]);
    signal.throwIfAborted();
    if (ref === undefined) {
      if (cursor !== undefined) throw noCursor();
      const { root, name } = await verifiedSite(this.config, this.grant, signal, this.request, true);
      signal.throwIfAborted();
      return { status: "ok", view: "sites", items: [{ kind: "site", ref: this.scopes.add("site", { kind: "site", root }), name, url: root.href }],
        coverage: "configured_site" };
    }
    const scope = this.scopes.get(ref);
    if (!scope) throw noRef();
    const previous = cursor === undefined ? undefined : this.cursors.get(cursor);
    if (cursor !== undefined && (!previous || previous.ref !== ref)) throw noCursor();
    const endpoint = scope.kind === "site" ? drivesEndpoint(this.config, "id,name,webUrl") :
      new URL(`${GRAPH}/v1.0/drives/${scope.drive}/${scope.folder ? `items/${scope.folder}` : "root"}/children`);
    if (scope.kind !== "site") endpoint.searchParams.set("$select", FIELDS);
    endpoint.searchParams.set("$top", String(PAGE_SIZE));
    const visited = new Set(previous?.visited);
    const page = previous?.next ?? endpoint;
    safeContinuation(endpoint, page, visited);
    // Consume before yielding: a duplicate request cannot race the first one.
    if (cursor !== undefined) this.cursors.forget(cursor);
    const data = await graphObject(page, this.grant, signal, this.request);
    signal.throwIfAborted();
    if (!Array.isArray(data.value)) throw new PilotError("Graph devolvió una lista de SharePoint no reconocida.");
    visited.add(page.href);
    const next = data["@odata.nextLink"];
    let continuation: URL | undefined;
    if (next !== undefined && visited.size < MAX_PAGES) {
      if (typeof next !== "string" || next.length > 16_384) throw noCursor();
      try { continuation = new URL(next); } catch { throw noCursor(); }
      safeContinuation(endpoint, continuation, visited);
    }
    const items = [];
    let partial = data.value.length > PAGE_SIZE || next !== undefined;
    for (const raw of data.value.slice(0, PAGE_SIZE)) {
      const entry = record(raw), name = clean(entry.name, 192), link = citation(entry.webUrl, this.host);
      if (!id(entry.id) || !name || !link || !inSite(new URL(link), scope.root)) { partial = true; continue; }
      if (scope.kind === "site") {
        const drive = this.scopes.add("drv", { kind: "drive", root: new URL(link), drive: entry.id });
        items.push({ kind: "library", ref: drive, name, url: link });
        continue;
      }
      const parent = record(entry.parentReference);
      if (!normalFile(entry, scope.drive) || parent.driveId !== scope.drive ||
          (scope.folder && parent.id !== undefined && parent.id !== scope.folder)) { partial = true; continue; }
      if (facet(entry.folder) && !facet(entry.file)) {
        items.push({ kind: "folder", ref: this.scopes.add("fld", { kind: "folder", root: scope.root, drive: scope.drive, folder: entry.id }), name, url: link });
      } else if (facet(entry.file) && !facet(entry.folder)) {
        const file = this.document({ drive: scope.drive, item: entry.id, name, link, root: scope.root,
          path: clean(decodeURIComponent(new URL(link).pathname), 512) });
        items.push({ kind: "file", ...file, name, url: link });
      } else partial = true;
    }
    return { status: partial ? "partial" : "ok", view: scope.kind === "site" ? "libraries" : "children", items,
      ...(continuation ? { next_cursor: this.cursors.add("cur", { ref, next: continuation, visited }) } : {}) };
  }
}

function safeContinuation(endpoint: URL, page: URL, visited: Set<string>) {
  try { collectionPage(endpoint, page, visited); } catch { throw noCursor(); }
}
