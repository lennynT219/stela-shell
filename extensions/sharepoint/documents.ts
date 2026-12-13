import { randomBytes } from "node:crypto";
import { GRAPH, GraphError, PilotError, collection, collectionPage, discard, drivesEndpoint, graphGet, graphObject, graphSearch, readBody, record,
  type Config, type Grant } from "./client.ts";
import { docxText } from "./docx.ts";

export const SEARCH_BYTES = 240;
export const HANDLE_BYTES = 24;
const HANDLE = /^[a-zA-Z0-9_-]{24}$/u;
const MAX_REQUESTS = 30, PAGE_SLICE = 25, MAX_RESULTS = 8, MAX_HANDLES = 32, TEXT_CANDIDATES = 12;
const MAX_TEXT = 512 * 1024, MAX_DOCX = 4 * 1024 * 1024, MAX_EXCERPT = 16 * 1024;
const FIELDS = "id,name,description,webUrl,file,folder,remoteItem,size,malware,deleted,parentReference";
const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9!_-][a-zA-Z0-9!._-]{0,255}$/u.test(value);
const facet = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
const clean = (value: unknown, length: number) => typeof value === "string"
  ? value.slice(0, length).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim() : "";
const normalized = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const format = (name: string) => /\.docx$/iu.test(name) ? "docx" : /\.(?:txt|md|markdown|csv|tsv)$/iu.test(name) ? "text" : undefined;
type IndexStatus = "no_verified_match" | "not_granted" | "skipped" | "unavailable" | `http_${number}`;

function normalFile(value: Record<string, unknown>, drive: string) {
  const parentDrive = record(value.parentReference).driveId;
  return !value.remoteItem && !value.deleted && !value.malware &&
    (parentDrive === undefined || parentDrive === drive);
}

function downloadURL(value: string | null, host: string): URL | undefined {
  if (!value || value.length > 16_384 || /[\s\\]/u.test(value) || !value.startsWith("https://")) return;
  let url: URL;
  try { url = new URL(value); } catch { return; }
  if (url.origin !== `https://${host}` || url.username || url.password || url.hash) return;
  return url;
}

function citation(value: unknown, host: string): string | undefined {
  const url = typeof value === "string" ? downloadURL(value, host) : undefined;
  // No sharing URLs, query strings, preauthorized URLs or links supplied in file contents.
  if (!url || url.search || url.pathname.includes(":") || /\/_(?:layouts|api)(?:\/|$)/iu.test(url.pathname) || url.href.length > 512) return;
  return url.href;
}

type Item = { drive: string; item: string; path: string; name: string; link?: string };
type Hit = { file: Item; rank: number; evidence?: string };
type Queue = { drive: string; folder?: string; path: string };
type Cursor = { endpoint: URL; next: URL; visited: Set<string>; folder?: Queue };
type Scan = { term: string; index?: IndexStatus; cursor?: Cursor; queue: Queue[]; folders: Set<string>; hits: Hit[];
  candidates: Hit[]; matches: number; examined: number; gaps: number; textChecked: number; textSkipped: number; textTruncated: number };

function cursor(endpoint: URL, folder?: Queue): Cursor {
  return { endpoint, next: endpoint, visited: new Set(), folder };
}

function retain(list: Hit[], hit: Hit, limit: number) {
  if (list.some(other => other.file.drive === hit.file.drive && other.file.item === hit.file.item)) return;
  list.push(hit);
  list.sort((a, b) => a.rank - b.rank || a.file.path.localeCompare(b.file.path));
  if (list.length > limit) list.pop();
}

function inSite(file: URL, site: URL) {
  try {
    const prefix = decodeURIComponent(site.pathname).replace(/\/+$/u, "").toLowerCase();
    const path = decodeURIComponent(file.pathname).toLowerCase();
    return file.origin === site.origin && path.startsWith(`${prefix}/`) && !/[\\\p{Cc}\p{Cf}]/u.test(path) &&
      !path.split("/").some(segment => segment === "." || segment === "..");
  } catch { return false; }
}

/** A connection may address only libraries observed under its one configured site. */
export class SiteDocuments {
  private handles = new Map<string, Item>();
  private scan?: Scan;
  private readonly host: string;
  private readonly config: Config;
  private readonly grant: Grant;
  private readonly request: typeof fetch;
  private readonly indexRequested: boolean;
  constructor(config: Config, grant: Grant, request = fetch, indexRequested = grant.indexed === true) {
    this.config = config;
    this.grant = grant;
    this.request = request;
    this.indexRequested = indexRequested;
    this.host = config.site_id.split(",", 1)[0];
  }

  clear() { this.handles.clear(); this.scan = undefined; }

  private remember(file: Item) {
    const handle = randomBytes(18).toString("base64url");
    this.handles.set(handle, file);
    if (this.handles.size > MAX_HANDLES) this.handles.delete(this.handles.keys().next().value!);
    return handle;
  }

  private results(hits: Hit[]) {
    return hits.slice(0, MAX_RESULTS).map(({ file, evidence }) => ({
      ref: this.remember(file), name: file.name, path: file.path, ...(file.link ? { url: file.link } : {}),
      readable: format(file.name) !== undefined, ...(evidence ? { evidence } : {}),
    }));
  }

  private async indexedSearch(terms: string[], signal: AbortSignal) {
    const site = await graphObject(new URL(`${GRAPH}/v1.0/sites/${this.config.site_id}?$select=id,webUrl`), this.grant, signal, this.request);
    const source = citation(site.webUrl, this.host);
    if (typeof site.id !== "string" || site.id.toLowerCase() !== this.config.site_id.toLowerCase() || !source) {
      throw new PilotError("No se pudo verificar el sitio para Microsoft Search.");
    }
    const root = new URL(source);
    // Search terms and scope are deliberately separate: no user-supplied KQL operators or paths.
    const kql = `${terms.map(term => `"${term}"`).join(" AND ")} AND path:"${root.href.replace(/\/+$/u, "")}/"`;
    const data = await graphSearch(kql, this.grant, signal, this.request);
    const containers = Array.isArray(data.value) ? data.value.flatMap(v => {
      const value = record(v).hitsContainers;
      return Array.isArray(value) ? value : [];
    }) : [];
    const candidates: (Hit & { fileFacet: boolean })[] = [];
    let more = false;
    for (const container of containers) {
      const value = record(container);
      if (value.moreResultsAvailable === true) more = true;
      for (const entry of Array.isArray(value.hits) ? value.hits : []) {
        const hit = record(entry), item = record(hit.resource), drive = record(item.parentReference).driveId;
        const link = citation(item.webUrl, this.host), name = clean(item.name, 192);
        if (!id(drive) || !id(item.id) || !name || !link || !inSite(new URL(link), root) || facet(item.folder) || !normalFile(item, drive)) continue;
        if (!candidates.some(hit => hit.file.drive === drive && hit.file.item === item.id)) {
          const evidence = clean(typeof hit.summary === "string" ? hit.summary.slice(0, 800).replace(/<\/?c\d+>|<ddd\s*\/>/gu, " ") : "", 320);
          candidates.push({ file: { drive, item: item.id, name, path: clean(decodeURIComponent(new URL(link).pathname), 1024), link },
            rank: candidates.length, fileFacet: facet(item.file), ...(evidence ? { evidence } : {}) });
        }
      }
    }
    const allowed = new Set<string>();
    if (candidates.length) {
      for await (const page of collection(drivesEndpoint(this.config, "id"), this.grant, signal, this.request)) {
        for (const drive of page) {
          const key = record(drive).id;
          if (typeof key === "string" && candidates.some(hit => hit.file.drive === key)) allowed.add(key);
        }
        if (candidates.every(hit => allowed.has(hit.file.drive))) break;
      }
    }
    const hits: Hit[] = [];
    for (const hit of candidates.filter(hit => allowed.has(hit.file.drive)).slice(0, MAX_RESULTS + 1)) {
      if (!hit.fileFacet) {
        // The index can omit the file facet. Confirm the ID, type and site before minting a reference.
        const { drive, item } = hit.file;
        const url = new URL(`${GRAPH}/v1.0/drives/${drive}/items/${item}`);
        url.searchParams.set("$select", FIELDS);
        try {
          const meta = await graphObject(url, this.grant, signal, this.request);
          const link = citation(meta.webUrl, this.host), name = clean(meta.name, 192);
          if (meta.id !== item || !normalFile(meta, drive) || !facet(meta.file) || !name || !link || !inSite(new URL(link), root)) continue;
          hit.file = { ...hit.file, name, path: clean(decodeURIComponent(new URL(link).pathname), 1024), link };
        } catch (error) {
          if (error instanceof GraphError && [403, 404].includes(error.status)) continue;
          throw error;
        }
      }
      hits.push(hit);
    }
    return { hits, more: more || candidates.length > MAX_RESULTS + 1 };
  }

  async search(query: unknown, signal: AbortSignal, catalogOnly = false) {
    if (typeof query !== "string" || Buffer.byteLength(query) > SEARCH_BYTES) throw new PilotError("Indica palabras breves del documento.");
    const term = normalized(query), tokens = term.split(" ");
    if (!term || tokens.length > 12) throw new PilotError("Indica de una a doce palabras del documento.");
    signal.throwIfAborted();
    let scan = this.scan?.term === term ? this.scan : undefined;
    if (!scan) {
      this.scan = undefined;
      let index: IndexStatus | undefined = catalogOnly ? "skipped" : this.indexRequested && !this.grant.indexed ? "not_granted" : undefined;
      if (!catalogOnly && this.grant.indexed) {
        try {
          const attempt = AbortSignal.any([signal, AbortSignal.timeout(7_000)]);
          const found = await this.indexedSearch(query.normalize("NFKC").match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? tokens, attempt);
          signal.throwIfAborted();
          if (found.hits.length) return { status: "ok", match: "microsoft_search", scan_complete: false,
            more_matches: found.more || found.hits.length > MAX_RESULTS, files: this.results(found.hits) };
          index = "no_verified_match";
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof GraphError) {
            if (![400, 403, 404, 405, 501].includes(error.status)) throw error;
            index = `http_${error.status}`;
          } else index = "unavailable";
        }
      }
      scan = this.scan = { term, index, cursor: cursor(drivesEndpoint(this.config, "id,name")), queue: [], folders: new Set(),
        hits: [], candidates: [], matches: 0, examined: 0, gaps: 0, textChecked: 0, textSkipped: 0, textTruncated: 0 };
    }
    const slice = AbortSignal.timeout(14_000), step = AbortSignal.any([signal, slice]);
    let pageCount = 0, withinFolder = 0;
    while ((scan.cursor || scan.queue.length) && pageCount < MAX_REQUESTS && withinFolder < PAGE_SLICE && !step.aborted) {
      if (!scan.cursor) {
        const folder = scan.queue.shift()!;
        const url = new URL(`${GRAPH}/v1.0/drives/${folder.drive}/${folder.folder ? `items/${folder.folder}` : "root"}/children`);
        url.searchParams.set("$select", FIELDS);
        url.searchParams.set("$top", "100");
        scan.cursor = cursor(url, folder);
      }
      const current = scan.cursor, parent = current.folder;
      let data: Record<string, unknown>;
      try {
        collectionPage(current.endpoint, current.next, current.visited);
        data = await graphObject(current.next, this.grant, step, this.request);
      } catch (error) {
        signal.throwIfAborted();
        if (slice.aborted) break;
        if (parent && error instanceof GraphError && (error.status === 403 || error.status === 404)) {
          scan.gaps++; scan.cursor = undefined; withinFolder = 0; pageCount++; continue;
        }
        this.scan = undefined;
        throw error;
      }
      if (!Array.isArray(data.value)) { this.scan = undefined; throw new PilotError("Graph devolvió una lista no reconocida."); }
      current.visited.add(current.next.href);
      pageCount++; withinFolder++;
      for (const entry of data.value) {
        scan.examined++;
        const item = record(entry), name = clean(item.name, 192);
        if (parent && !normalFile(item, parent.drive)) continue;
        if (!id(item.id) || !name) { scan.gaps++; continue; }
        const path = parent ? `${parent.path}/${name}` : name;
        if (!parent || facet(item.folder)) {
          const key = parent ? `${parent.drive}/${item.id}` : item.id;
          if (!scan.folders.has(key)) {
            scan.folders.add(key);
            scan.queue.push(parent ? { drive: parent.drive, folder: item.id, path } : { drive: item.id, path });
          }
          continue;
        }
        if (!facet(item.file)) continue;
        const file = { drive: parent.drive, item: item.id, name, path: clean(path, 1024), link: citation(item.webUrl, this.host) };
        const fields = record(record(item.listItem).fields);
        const title = clean(fields.Title, 256), description = clean(item.description, 512) || clean(fields.Description, 512);
        const base = normalized(name), searchable = normalized(`${path} ${title} ${description}`);
        const score = tokens.filter(t => searchable.includes(t)).length;
        if (score === tokens.length) {
          scan.matches++;
          retain(scan.hits, { file, rank: base === term || normalized(title) === term ? 0 : base.includes(term) ? 1 : 2,
            ...(title || description ? { evidence: title || description } : {}) }, MAX_RESULTS);
        } else if (scan.index && score > 0 && format(name)) retain(scan.candidates, { file, rank: -score }, TEXT_CANDIDATES);
      }
      const next = data["@odata.nextLink"];
      if (next === undefined) { scan.cursor = undefined; withinFolder = 0; }
      else if (typeof next === "string" && next.length <= 16_384) {
        try { current.next = new URL(next); }
        catch { this.scan = undefined; throw new PilotError("Graph devolvió una página siguiente no reconocida."); }
      } else { this.scan = undefined; throw new PilotError("Graph devolvió una página siguiente no reconocida."); }
    }
    const hasPages = Boolean(scan.cursor || scan.queue.length);
    if (scan.index && !hasPages && !scan.matches) {
      // Read a small ranked set, never every document in the site. Keep the remainder for the next call.
      for (let i = 0; i < 3 && scan.candidates.length && !step.aborted; i++) {
        const hit = scan.candidates[0];
        try {
          const result = await this.readItem(hit.file, step);
          const excerpt = result.excerpt;
          if (tokens.every(t => normalized(excerpt).includes(t))) {
            const evidence = excerpt.split("\n").filter(line => tokens.some(t => normalized(line).includes(t))).slice(0, 3).join(" · ") || excerpt;
            retain(scan.hits, { ...hit, evidence: clean(evidence, 320) }, MAX_RESULTS);
          }
          scan.textChecked++;
          if (result.truncated) scan.textTruncated++;
        } catch (error) {
          signal.throwIfAborted();
          if (slice.aborted) break;
          if (error instanceof GraphError && ![403, 404].includes(error.status)) throw error;
          scan.textSkipped++;
        }
        scan.candidates.shift();
      }
    }
    signal.throwIfAborted();
    const pending = hasPages || Boolean(scan.index && !scan.matches && scan.candidates.length);
    const scanComplete = !hasPages && scan.gaps === 0;
    if (!pending && this.scan === scan) this.scan = undefined;
    return { status: scanComplete && !pending ? "ok" : "partial", match: scan.index ? "catalog_or_candidate_excerpt" : "name_and_path", scan_complete: scanComplete,
      more_matches: scan.matches > MAX_RESULTS, files: this.results(scan.hits),
      ...(scan.index ? { index: scan.index, can_continue: pending, examined: scan.examined, gaps: scan.gaps,
        candidate_excerpts_read: scan.textChecked, candidates_unreadable: scan.textSkipped, candidate_excerpts_truncated: scan.textTruncated, exhaustive_content_search: false } : {}) };
  }

  async read(ref: unknown, signal: AbortSignal) {
    const selected = typeof ref === "string" && HANDLE.test(ref) ? this.handles.get(ref) : undefined;
    if (!selected) throw new PilotError("Referencia desconocida para esta conexión. Busca el documento en SharePoint primero.");
    return this.readItem(selected, signal);
  }

  private async readItem(selected: Item, signal: AbortSignal) {
    const endpoint = new URL(`${GRAPH}/v1.0/drives/${selected.drive}/items/${selected.item}`);
    endpoint.searchParams.set("$select", FIELDS);
    const meta = await graphObject(endpoint, this.grant, signal, this.request);
    const name = clean(meta.name, 192), type = format(name);
    if (meta.id !== selected.item || !normalFile(meta, selected.drive) || !facet(meta.file) || !name ||
        typeof meta.size !== "number" || !Number.isSafeInteger(meta.size) || meta.size < 0) {
      throw new PilotError("No se pudo confirmar el archivo seleccionado en la biblioteca de este sitio.");
    }
    if (name !== selected.name) throw new PilotError("El archivo cambió de nombre. Vuelve a buscarlo antes de leerlo.");
    if (!type) throw new PilotError("Ese formato aún no se puede leer. Se admite DOCX y texto UTF-8 (TXT, Markdown, CSV y TSV).");
    const maxSize = type === "docx" ? MAX_DOCX : MAX_TEXT;
    if (meta.size > maxSize) throw new PilotError("El archivo supera el tamaño admitido para su formato.");
    endpoint.search = "";
    endpoint.pathname += "/content";
    let response = await graphGet(endpoint, this.grant, signal, this.request, true);
    if (response.status === 302) {
      const target = downloadURL(response.headers.get("location"), this.host);
      discard(response);
      if (!target) throw new PilotError("Microsoft devolvió una descarga fuera del dominio del sitio. No se abrió.");
      signal.throwIfAborted();
      // Preauthorized Microsoft URL, fetched once without Graph credentials. Never expose it to the chat.
      response = await this.request(target, { method: "GET", redirect: "error", cache: "no-store", signal });
      if (response.status !== 200) { discard(response); throw new PilotError(`SharePoint no entregó el archivo (HTTP ${response.status}).`); }
    }
    const data = await readBody(response, maxSize);
    if (data.length !== meta.size) throw new PilotError("El tamaño del archivo cambió o el contenido llegó incompleto. Vuelve a buscarlo.");
    let text = "";
    try { text = type === "docx" ? await docxText(data) : new TextDecoder("utf-8", { fatal: true }).decode(data); }
    catch (error) {
      if (error instanceof PilotError) throw error;
      throw new PilotError("El archivo no contiene texto UTF-8 válido.");
    }
    signal.throwIfAborted();
    text = text.replace(/\r\n?/gu, "\n").replace(/[\p{Cc}\p{Cf}]/gu, ch => ch === "\n" || ch === "\t" ? ch : " ").trim();
    const bytes = Buffer.from(text, "utf8"), truncated = bytes.byteLength > MAX_EXCERPT;
    // Avoid ending inside a multibyte sequence.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const excerpt = decoder.decode(bytes.subarray(0, MAX_EXCERPT), { stream: truncated });
    const url = citation(meta.webUrl, this.host);
    return { status: !excerpt ? "empty" : truncated ? "partial" : "ok", format: type,
      name, path_at_search: selected.path, ...(url ? { url } : {}), truncated, scope: type === "docx" ? "docx_main_body_text" : "text",
      excerpt };
  }
}
