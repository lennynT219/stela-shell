import { createHash, randomBytes } from "node:crypto";
import { GRAPH, GraphError, PageLimit, PilotError, collection, collectionPage, discard, drivesEndpoint, graphGet, graphObject, graphSearch,
  readBody, record, type Config, type Grant } from "./client.ts";
import { docxText } from "./docx.ts";
import { MAX_PDF, type PdfReader, type Position } from "./pdf.ts";
import { SiteNavigator } from "./navigation.ts";
import { matchesType, scopedQuery, searchPlan, type SearchPlan } from "./search-plan.ts";
import { citation, citationRejection, clean, facet, id, inSite, normalFile, parseSharePointURL, UnverifiedSite, verifiedSite,
  type DocumentItem, type FormatCounts, type LinkRejection } from "./site-scope.ts";

export const SEARCH_BYTES = 240;
export const HANDLE_BYTES = 24;
const HANDLE = /^[a-zA-Z0-9_-]{24}$/u;
const MAX_REQUESTS = 30, PAGE_SLICE = 25, MAX_RESULTS = 8, MAX_HANDLES = 32, TEXT_CANDIDATES = 12;
const MAX_SEARCH_LIBRARIES = 6;
// The two indexed attempts and the first catalog slice must fit inside the tool's 25 s deadline.
const INDEX_MS = 7_000, LIBRARY_MS = 5_000, CATALOG_AFTER_INDEX_MS = 9_000, CATALOG_MS = 14_000;
const MAX_TEXT = 512 * 1024, MAX_DOCX = 4 * 1024 * 1024, MAX_EXCERPT = 16 * 1024, HANDLE_TTL = 10 * 60 * 1000;
const FIELDS = "id,name,description,webUrl,file,folder,remoteItem,size,malware,deleted,parentReference";
const normalized = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// Only these formats participate in automatic candidate checks. PDFs require an explicit read.
const format = (name: string) => /\.docx$/iu.test(name) ? "docx" : /\.(?:txt|md|markdown|csv|tsv)$/iu.test(name) ? "text" : undefined;
type IndexStatus = "no_verified_match" | "not_granted" | "skipped" | "unavailable" | `http_${number}`;
type SearchStage = "site_verification" | "index_query" | "library_verification" | "file_verification" | "library_listing" | "library_query";
type SearchIssue = { stage: SearchStage; reason: "timeout" | "unverified_scope" | "invalid_response" | "page_limit" | "unavailable" | `http_${number}` };
type LibraryReport = { queried: number; limited: boolean; issue?: SearchIssue };
type IndexLinkRejections = Partial<Record<LinkRejection, number>>;
type IndexReport = {
  received: number; verified: number; discarded: { link_with_query: number; other_link: number; other: number };
  unchecked: number; more_available: boolean; incomplete_response: boolean;
};
type SearchDiagnostics = { verified_site?: string; index?: IndexStatus; index_report?: IndexReport;
  index_link_rejections?: IndexLinkRejections; index_invalid_format?: FormatCounts; index_issue?: SearchIssue; library_search?: LibraryReport };
type IndexAttempt = { stage: SearchStage; root?: URL };

const permitsFallback = (error: unknown) => !(error instanceof GraphError) || [400, 403, 404, 405, 501].includes(error.status);

function searchIssue(stage: SearchStage, error: unknown, deadline: AbortSignal): SearchIssue {
  // Never serialize the original exception or any fields from Graph's error body.
  return { stage, reason: error instanceof GraphError ? `http_${error.status}` :
    deadline.aborted || (error instanceof DOMException && error.name === "TimeoutError") ? "timeout" :
    error instanceof UnverifiedSite ? "unverified_scope" : error instanceof PageLimit ? "page_limit" :
    error instanceof PilotError || error instanceof SyntaxError ? "invalid_response" : "unavailable" };
}

type Hit = { file: DocumentItem; rank: number; evidence?: string };
type IndexResult = { hits: Hit[]; more: boolean; report: IndexReport; linkRejections: IndexLinkRejections; invalidFormat: FormatCounts; linksResolved: number };
type Queue = { drive: string; folder?: string; path: string };
type Cursor = { endpoint: URL; next: URL; visited: Set<string>; folder?: Queue };
type Scan = SearchDiagnostics & { term: string; cursor?: Cursor; queue: Queue[]; folders: Set<string>; hits: Hit[];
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

function indexLink(value: unknown, host: string, site: URL, discarded: IndexReport["discarded"], reasons: IndexLinkRejections, invalidFormat: FormatCounts) {
  const reject = (reason: LinkRejection, bucket: keyof IndexReport["discarded"]) => {
    // Refine the existing discard count using only a fixed reason; keep no rejected URL or metadata.
    discarded[bucket]++;
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    return undefined;
  };
  const url = parseSharePointURL(value, host, "citation", invalidFormat);
  if (typeof url === "string") return reject(url, "other_link");
  const reason = citationRejection(url);
  if (reason) return reject(reason, reason === "query_parameters" && inSite(url, site) ? "link_with_query" : "other_link");
  if (!inSite(url, site)) return reject("unverified_site_path", "other");
  return url.href;
}

type PdfContinuation = { cursor: string; position: Position; revision: string; hash: string };
type Handle = { file: DocumentItem; expires: number; continuation?: PdfContinuation };
const changed = () => new PilotError("DOCUMENT_CHANGED: el PDF cambió o no se pudo confirmar la misma revisión. Vuelve a buscarlo.");

/** A connection may address only libraries observed under its one configured site. */
export class SiteDocuments {
  private handles = new Map<string, Handle>();
  private readonly pdf?: PdfReader;
  private scan?: Scan;
  private readonly navigation: SiteNavigator;
  private readonly host: string;
  private readonly config: Config;
  private readonly grant: Grant;
  private readonly request: typeof fetch;
  private readonly indexRequested: boolean;
  constructor(config: Config, grant: Grant, request = fetch, indexRequested = grant.indexed === true, pdf?: PdfReader) {
    this.pdf = pdf;
    this.config = config;
    this.grant = grant;
    this.request = request;
    this.indexRequested = indexRequested;
    this.host = config.site_id.split(",", 1)[0];
    this.navigation = new SiteNavigator(config, grant, request, file => this.remember(file));
  }

  private lifetime = new AbortController();
  clear() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.handles.clear(); this.navigation.clear(); this.scan = undefined;
  }

  browse(ref: string | undefined, cursor: string | undefined, signal: AbortSignal) {
    return this.navigation.browse(ref, cursor, signal);
  }

  private readable(name: string, link?: string) {
    return !!format(name) || !!(this.pdf && link && /\.pdf$/iu.test(name));
  }

  private remember(file: DocumentItem) {
    const ref = randomBytes(18).toString("base64url");
    this.handles.set(ref, { file, expires: Math.min(this.grant.expiresAt, Date.now() + HANDLE_TTL) });
    if (this.handles.size > MAX_HANDLES) this.handles.delete(this.handles.keys().next().value!);
    return { ref, readable: this.readable(file.name, file.link) };
  }

  private results(hits: Hit[]) {
    return hits.slice(0, MAX_RESULTS).map(({ file, evidence }) => ({
      ...this.remember(file), name: file.name, path: file.path, ...(file.link ? { url: file.link } : {}), ...(evidence ? { evidence } : {}),
    }));
  }

  private async indexedSearch(terms: string[], signal: AbortSignal, attempt: IndexAttempt, plan?: SearchPlan): Promise<IndexResult> {
    const { root } = await verifiedSite(this.config, this.grant, signal, this.request);
    attempt.root = root;
    // Search terms and scope are deliberately separate: no user-supplied KQL operators or paths.
    const kql = plan ? scopedQuery(plan, root) : `${terms.map(term => `"${term}"`).join(" AND ")} AND path:"${root.href.replace(/\/+$/u, "")}/"`;
    attempt.stage = "index_query";
    const data = await graphSearch(kql, this.grant, signal, this.request);
    if (!Array.isArray(data.value)) throw new PilotError("Microsoft Search devolvió una respuesta no reconocida.");
    const containers = data.value.flatMap(v => {
      const value = record(v).hitsContainers;
      if (!Array.isArray(value)) throw new PilotError("Microsoft Search devolvió una respuesta no reconocida.");
      return value;
    });
    const candidates: (Hit & { needsMetadata: boolean; scoped: boolean })[] = [];
    const report: IndexReport = { received: 0, verified: 0, discarded: { link_with_query: 0, other_link: 0, other: 0 },
      unchecked: 0, more_available: false, incomplete_response: false };
    const linkRejections: IndexLinkRejections = {}, invalidFormat: FormatCounts = {};
    for (const container of containers) {
      const value = record(container), entries = Array.isArray(value.hits) ? value.hits : [];
      if (value.moreResultsAvailable === true) report.more_available = true;
      if ((!Array.isArray(value.hits) && !(value.hits === undefined && value.total === 0)) ||
          (!entries.length && (value.moreResultsAvailable === true || typeof value.total === "number" && value.total > 0))) {
        report.incomplete_response = true;
      }
      report.received += entries.length;
      for (const entry of entries) {
        const hit = record(entry), item = record(hit.resource), drive = record(item.parentReference).driveId;
        const name = clean(item.name, 192);
        if (!id(drive) || !id(item.id) || (!name && !plan) || facet(item.folder) || !normalFile(item, drive)) { report.discarded.other++; continue; }
        // A missing URL may be resolved by Graph metadata after drive verification; never follow or repair a rejected value.
        const resolveMissing = plan && (item.webUrl === undefined || item.webUrl === null || item.webUrl === "");
        const link = resolveMissing ? undefined : indexLink(item.webUrl, this.host, root, report.discarded, linkRejections, invalidFormat);
        if (!link && !resolveMissing) continue;
        if (candidates.some(hit => hit.file.drive === drive && hit.file.item === item.id)) { report.discarded.other++; continue; }
        // A newly accepted display URL is only a candidate, even when the index includes a file facet.
        const scoped = !!plan || (typeof item.webUrl === "string" && item.webUrl.includes(" "));
        const evidence = !scoped && clean(typeof hit.summary === "string" ? hit.summary.slice(0, 800).replace(/<\/?c\d+>|<ddd\s*\/>/gu, " ") : "", 320);
        candidates.push({ file: { drive, item: item.id, name, path: link ? clean(decodeURIComponent(new URL(link).pathname), 1024) : "", link },
          rank: candidates.length, scoped, needsMetadata: scoped || !facet(item.file), ...(evidence ? { evidence } : {}) });
      }
    }
    const allowed = new Set<string>();
    if (candidates.length) {
      attempt.stage = "library_verification";
      for await (const page of collection(drivesEndpoint(this.config, "id"), this.grant, signal, this.request)) {
        for (const drive of page) {
          const key = record(drive).id;
          if (typeof key === "string" && candidates.some(hit => hit.file.drive === key)) allowed.add(key);
        }
        if (candidates.every(hit => allowed.has(hit.file.drive))) break;
      }
    }
    const inLibrary = candidates.filter(hit => allowed.has(hit.file.drive));
    report.discarded.other += candidates.length - inLibrary.length;
    const checked = inLibrary.slice(0, MAX_RESULTS + 1), hits: Hit[] = [];
    report.unchecked = inLibrary.length - checked.length;
    let linksResolved = 0;
    for (const hit of checked) {
      if (hit.needsMetadata) {
        // Use the current metadata from the verified library, not the index display title.
        attempt.stage = "file_verification";
        const { drive, item } = hit.file;
        const url = new URL(`${GRAPH}/v1.0/drives/${drive}/items/${item}`);
        url.searchParams.set("$select", FIELDS);
        try {
          const meta = await graphObject(url, this.grant, signal, this.request);
          const name = clean(meta.name, 192);
          if (meta.id !== item || !normalFile(meta, drive) || !facet(meta.file) || !name ||
              (hit.scoped && (facet(meta.folder) || record(meta.parentReference).driveId !== drive)) ||
              (plan && !matchesType(plan, name))) {
            report.discarded.other++; continue;
          }
          const link = indexLink(meta.webUrl, this.host, root, report.discarded, linkRejections, invalidFormat);
          if (!link) continue;
          if (!hit.file.link) linksResolved++;
          hit.file = { ...hit.file, name, path: clean(decodeURIComponent(new URL(link).pathname), 1024), link, ...(hit.scoped ? { root } : {}) };
        } catch (error) {
          if (error instanceof GraphError && [403, 404].includes(error.status)) { report.discarded.other++; continue; }
          throw error;
        }
      }
      hits.push(hit);
    }
    report.verified = hits.length;
    return { hits, more: report.more_available || candidates.length > MAX_RESULTS + 1, report, linkRejections, invalidFormat, linksResolved };
  }

  private async tryIndex(terms: string[], signal: AbortSignal, plan?: SearchPlan) {
    const diagnostics: SearchDiagnostics = {};
    const deadline = AbortSignal.timeout(INDEX_MS), step = AbortSignal.any([signal, deadline]);
    const attempt: IndexAttempt = { stage: "site_verification" };
    let indexed: IndexResult | undefined;
    try {
      const found = await this.indexedSearch(terms, step, attempt, plan);
      step.throwIfAborted();
      indexed = found;
    } catch (error) {
      signal.throwIfAborted();
      if (!permitsFallback(error)) throw error;
      diagnostics.index = error instanceof GraphError ? `http_${error.status}` : "unavailable";
      diagnostics.index_issue = searchIssue(attempt.stage, error, deadline);
    }
    if (attempt.root) diagnostics.verified_site = attempt.root.origin + attempt.root.pathname;
    if (indexed) {
      diagnostics.index_report = indexed.report;
      if (Object.keys(indexed.linkRejections).length) diagnostics.index_link_rejections = indexed.linkRejections;
      if (Object.keys(indexed.invalidFormat).length) diagnostics.index_invalid_format = indexed.invalidFormat;
      if (!indexed.hits.length) diagnostics.index = "no_verified_match";
    }
    return { indexed, diagnostics, root: attempt.root };
  }

  private async searchLibraries(terms: string[], term: string, tokens: string[], siteRoot: URL | undefined, signal: AbortSignal) {
    const deadline = AbortSignal.timeout(LIBRARY_MS), step = AbortSignal.any([signal, deadline]);
    const report: LibraryReport = { queried: 0, limited: false };
    const hits: Hit[] = [];
    let more = false;
    const restricted = (stage: SearchStage, error: unknown) => {
      signal.throwIfAborted();
      if (!permitsFallback(error)) throw error;
      report.limited = true;
      report.issue ??= searchIssue(stage, error, deadline);
    };
    // Only the first page of libraries reported by this exact site; never take a drive from a search hit or a user path.
    const libraries = new Map<string, URL>();
    try {
      const data = await graphObject(drivesEndpoint(this.config, "id,webUrl"), this.grant, step, this.request);
      step.throwIfAborted();
      if (!Array.isArray(data.value)) throw new PilotError("Graph devolvió una lista de bibliotecas no reconocida.");
      report.limited = data["@odata.nextLink"] !== undefined;
      for (const row of data.value) {
        const { id: drive, webUrl } = record(row), link = citation(webUrl, this.host);
        if (!id(drive) || !link || (siteRoot && !inSite(new URL(link), siteRoot))) {
          restricted("library_listing", new UnverifiedSite("No se pudo verificar una biblioteca del sitio."));
          continue;
        }
        if (libraries.has(drive)) continue;
        if (libraries.size === MAX_SEARCH_LIBRARIES) { report.limited = true; break; }
        libraries.set(drive, new URL(link));
      }
    } catch (error) {
      restricted("library_listing", error);
      return { hits, more, report };
    }

    const text = encodeURIComponent(terms.join(" "));
    for (const [drive, root] of libraries) {
      try {
        step.throwIfAborted();
        const endpoint = new URL(`${GRAPH}/v1.0/drives/${drive}/root/search(q='${text}')`);
        endpoint.searchParams.set("$select", FIELDS);
        endpoint.searchParams.set("$top", String(MAX_RESULTS + 1));
        report.queried++;
        const data = await graphObject(endpoint, this.grant, step, this.request);
        step.throwIfAborted();
        if (!Array.isArray(data.value)) throw new PilotError("Graph devolvió una búsqueda de biblioteca no reconocida.");
        if (data["@odata.nextLink"] !== undefined) { report.limited = true; more = true; }
        for (const row of data.value) {
          const item = record(row), link = citation(item.webUrl, this.host), name = clean(item.name, 192);
          if (!id(item.id) || !link || !name || !facet(item.file) || facet(item.folder) || !normalFile(item, drive) ||
              record(item.parentReference).driveId !== drive || !inSite(new URL(link), root)) continue;
          const base = normalized(name.replace(/\.[^.]+$/u, ""));
          const rank = base === term ? 0 : base.includes(term) ? 1 : tokens.every(t => base.includes(t)) ? 2 : 3;
          retain(hits, { file: { drive, item: item.id, name, link, path: clean(decodeURIComponent(new URL(link).pathname), 1024) }, rank }, MAX_RESULTS + 1);
        }
      } catch (error) {
        restricted("library_query", error);
        if (deadline.aborted) break;
      }
    }
    return { hits, more, report };
  }

  async search(query: unknown, signal: AbortSignal, catalogOnly = false, mode?: unknown, types?: unknown) {
    signal = AbortSignal.any([signal, this.lifetime.signal]);
    signal.throwIfAborted();
    if (typeof query !== "string" || Buffer.byteLength(query) > SEARCH_BYTES) throw new PilotError("Indica palabras breves del documento.");
    if (mode !== undefined || types !== undefined) {
      const plan = searchPlan(query, mode, types);
      if (catalogOnly) throw new PilotError("La búsqueda por modo no se combina con solo catálogo.");
      if (!this.grant.indexed) throw new PilotError("Los modos por nombre, contenido o frase requieren Microsoft Search. Puedes consultar el catálogo sin indicar un modo.");
      const { indexed, diagnostics } = await this.tryIndex(plan.terms, signal, plan);
      signal.throwIfAborted();
      const more = !!indexed && (indexed.more || indexed.hits.length > MAX_RESULTS);
      const report = indexed?.report;
      const partial = !report || more || report.incomplete_response || report.received !== report.verified;
      return { status: partial ? "partial" : "ok", match: "microsoft_search", search_mode: plan.mode, scan_complete: false,
        coverage: partial ? "partial" : "index_response", more_matches: more, files: this.results(indexed?.hits ?? []), ...diagnostics,
        ...(indexed?.linksResolved ? { links_resolved_from_metadata: indexed.linksResolved } : {}) };
    }
    const term = normalized(query), tokens = term.split(" ");
    if (!term || tokens.length > 12) throw new PilotError("Indica de una a doce palabras del documento.");
    signal.throwIfAborted();
    let scan = this.scan?.term === term ? this.scan : undefined;
    let catalogMs = CATALOG_MS;
    if (!scan) {
      this.scan = undefined;
      let diagnostics: SearchDiagnostics = {};
      if (catalogOnly) diagnostics.index = "skipped";
      else if (this.indexRequested && !this.grant.indexed) diagnostics.index = "not_granted";
      if (!catalogOnly && this.grant.indexed) {
        catalogMs = CATALOG_AFTER_INDEX_MS;
        // Keep document codes together while stripping any operator, quote or URL syntax.
        const terms = query.normalize("NFKC").match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu)?.slice(0, 12) ?? tokens;
        const outcome = await this.tryIndex(terms, signal);
        signal.throwIfAborted();
        const { indexed, root } = outcome;
        diagnostics = outcome.diagnostics;
        if (indexed?.hits.length) return { status: "ok", match: "microsoft_search", scan_complete: false,
          more_matches: indexed.more || indexed.hits.length > MAX_RESULTS, files: this.results(indexed.hits), ...diagnostics };
        const found = await this.searchLibraries(terms, term, tokens, root, signal);
        signal.throwIfAborted();
        diagnostics.library_search = found.report;
        if (found.hits.length) return { status: found.report.limited ? "partial" : "ok", match: "library_search", scan_complete: false,
          more_matches: found.more || found.hits.length > MAX_RESULTS, files: this.results(found.hits), ...diagnostics };
      }
      scan = this.scan = { term, ...diagnostics, cursor: cursor(drivesEndpoint(this.config, "id,name")), queue: [], folders: new Set(),
        hits: [], candidates: [], matches: 0, examined: 0, gaps: 0, textChecked: 0, textSkipped: 0, textTruncated: 0 };
    }
    const slice = AbortSignal.timeout(catalogMs), step = AbortSignal.any([signal, slice]);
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
        signal.throwIfAborted();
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
        ...(scan.verified_site ? { verified_site: scan.verified_site } : {}), ...(scan.index_report ? { index_report: scan.index_report } : {}),
        ...(scan.index_link_rejections ? { index_link_rejections: scan.index_link_rejections } : {}),
        ...(scan.index_invalid_format ? { index_invalid_format: scan.index_invalid_format } : {}),
        ...(scan.index_issue ? { index_issue: scan.index_issue } : {}), ...(scan.library_search ? { library_search: scan.library_search } : {}),
        candidate_excerpts_read: scan.textChecked, candidates_unreadable: scan.textSkipped, candidate_excerpts_truncated: scan.textTruncated, exhaustive_content_search: false } : {}) };
  }

  async read(ref: unknown, signal: AbortSignal, metadataOnly = false, cursor?: unknown) {
    const selected = typeof ref === "string" && HANDLE.test(ref) ? this.handles.get(ref) : undefined;
    if (!selected || selected.expires <= Date.now()) throw new PilotError("Referencia desconocida para esta conexión. Busca el documento en SharePoint primero.");
    signal = AbortSignal.any([signal, this.lifetime.signal]);
    signal.throwIfAborted();
    if (cursor !== undefined && (metadataOnly || typeof cursor !== "string" || selected.continuation?.cursor !== cursor)) {
      throw new PilotError("Cursor de PDF no válido para esta referencia y conexión.");
    }
    if (!metadataOnly && this.pdf && /\.pdf$/iu.test(selected.file.name)) {
      const previous = cursor === undefined ? undefined : selected.continuation;
      selected.continuation = undefined;
      return this.readPdf(selected, this.pdf, previous, signal);
    }
    if (!metadataOnly) return this.readItem(selected.file, signal);
    const { meta, name, url, size } = await this.currentFile(selected.file, signal, true);
    signal.throwIfAborted();
    const modified = clean(meta.lastModifiedDateTime, 48), eTag = clean(meta.eTag, 160);
    return { status: "ok", scope: "metadata", name, size_bytes: size, readable: this.readable(name, url),
      path_at_search: selected.file.path, ...(url ? { url } : {}), ...(modified && !Number.isNaN(Date.parse(modified)) ? { modified_at: modified } : {}),
      ...(eTag ? { e_tag: eTag } : {}) };
  }

  private async currentFile(selected: DocumentItem, signal: AbortSignal, stat = false) {
    const endpoint = new URL(`${GRAPH}/v1.0/drives/${selected.drive}/items/${selected.item}`);
    endpoint.searchParams.set("$select", stat ? `${FIELDS},eTag,lastModifiedDateTime` : FIELDS);
    const meta = await graphObject(endpoint, this.grant, signal, this.request);
    signal.throwIfAborted();
    const name = clean(meta.name, 192), url = citation(meta.webUrl, this.host);
    if (meta.id !== selected.item || !normalFile(meta, selected.drive) || !facet(meta.file) || !name ||
        typeof meta.size !== "number" || !Number.isSafeInteger(meta.size) || meta.size < 0 ||
        (selected.root && (facet(meta.folder) || record(meta.parentReference).driveId !== selected.drive || !url || !inSite(new URL(url), selected.root)))) {
      throw new PilotError("No se pudo confirmar el archivo seleccionado en la biblioteca de este sitio.");
    }
    if (name !== selected.name) throw new PilotError("El archivo cambió de nombre. Vuelve a buscarlo antes de leerlo.");
    return { endpoint, meta, name, url, size: meta.size };
  }

  private async readPdf(handle: Handle, extract: PdfReader, previous: PdfContinuation | undefined, signal: AbortSignal) {
    const file = handle.file;
    if (!file.link) throw new PilotError("No se pudo verificar el enlace del PDF. Vuelve a buscarlo.");
    const root = file.root ?? (await verifiedSite(this.config, this.grant, signal, this.request)).root;
    if (!inSite(new URL(file.link), root)) throw new UnverifiedSite("El PDF no pertenece al sitio verificado.");
    const scoped = { ...file, root };
    const before = await this.currentFile(scoped, signal, true);
    const revision = before.meta.eTag;
    if (typeof revision !== "string" || !revision.trim() || revision.length > 512 ||
        (previous && previous.revision !== revision) || before.url !== file.link) throw changed();
    const mime = record(before.meta.file).mimeType;
    if (mime !== undefined && mime !== "application/pdf") throw new PilotError("El tipo de archivo no coincide con PDF.");
    if (before.size > MAX_PDF) throw new PilotError("TOO_LARGE: el PDF supera 12 MiB.");
    const data = await this.download(before.endpoint, before.size, MAX_PDF, signal);
    const hash = createHash("sha256").update(data).digest("hex");
    if (previous && previous.hash !== hash) throw changed();
    const start: Position = previous?.position ?? [1, 0];
    const fragment = await extract(data, start, signal);
    signal.throwIfAborted();
    const after = await this.currentFile(scoped, signal, true);
    signal.throwIfAborted();
    if (after.meta.eTag !== revision || after.size !== before.size || after.url !== before.url || handle.expires <= Date.now()) throw changed();
    const { pages, total, next } = fragment;
    const empty = pages.filter(p => !p.text).map(p => p.page);
    const cursor = next ? randomBytes(18).toString("base64url") : undefined;
    if (cursor && next) handle.continuation = { cursor, position: next, revision, hash };
    return { status: empty.length === pages.length ? "empty" : next || empty.length ? "partial" : "ok",
      format: "pdf", scope: "pdf_page_text", name: before.name, url: before.url, path_at_search: file.path,
      total_pages: total, pages, continued: !!previous, truncated: !!next, untrusted_content: true,
      ...(cursor ? { next_cursor: cursor } : {}), ...(empty.length ? { pages_without_text: empty, notice: "OCR_REQUIRED" } : {}) };
  }

  private async readItem(selected: DocumentItem, signal: AbortSignal) {
    const { endpoint, name, url, size } = await this.currentFile(selected, signal);
    const type = format(name);
    if (!type) throw new PilotError(/\.pdf$/iu.test(name) ? "El lector del formato PDF no está disponible con este entorno de Node y PDF.js." : "Ese formato aún no se puede leer.");
    const maxSize = type === "docx" ? MAX_DOCX : MAX_TEXT;
    if (size > maxSize) throw new PilotError("El archivo supera el tamaño admitido para su formato.");
    const data = await this.download(endpoint, size, maxSize, signal);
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
    return { status: !excerpt ? "empty" : truncated ? "partial" : "ok", format: type,
      name, path_at_search: selected.path, ...(url ? { url } : {}), truncated, scope: type === "docx" ? "docx_main_body_text" : "text",
      untrusted_content: true, excerpt };
  }

  private async download(endpoint: URL, size: number, maxSize: number, signal: AbortSignal) {
    signal.throwIfAborted();
    endpoint.search = "";
    endpoint.pathname += "/content";
    let response = await graphGet(endpoint, this.grant, signal, this.request, true);
    if (response.status === 302) {
      const target = parseSharePointURL(response.headers.get("location"), this.host);
      discard(response);
      if (typeof target === "string") throw new PilotError("Microsoft devolvió una descarga fuera del dominio del sitio. No se abrió.");
      signal.throwIfAborted();
      // Preauthorized Microsoft URL, fetched once without Graph credentials. Never expose it to the chat.
      response = await this.request(target, { method: "GET", redirect: "error", cache: "no-store", signal });
      if (response.status !== 200) { discard(response); throw new PilotError(`SharePoint no entregó el archivo (HTTP ${response.status}).`); }
    }
    const data = await readBody(response, maxSize);
    signal.throwIfAborted();
    if (data.length !== size) throw new PilotError("El tamaño del archivo cambió o el contenido llegó incompleto. Vuelve a buscarlo.");
    return data;
  }
}
