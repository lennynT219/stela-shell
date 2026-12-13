import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";

const LOGIN = "https://login.microsoftonline.com";
export const GRAPH = "https://graph.microsoft.com";
const SCOPE = "Sites.Selected";
const INDEX_SCOPE = "Files.Read.All";
// Response-only compatibility. OAuth requests and Graph operations do not use these companion scopes.
const ALLOWED_RESPONSE_SCOPES = new Set([
  SCOPE, `${GRAPH}/${SCOPE}`, "User.Read", `${GRAPH}/User.Read`, "openid", "profile", "email",
]);
// Only static labels may reach the UI. Unknown response values could contain private data.
const DIAGNOSTIC_SCOPE_NAMES = ["openid", "profile", "email", "offline_access", "User.Read",
  "User.ReadBasic.All", "User.Read.All", "User.ReadWrite", "Files.Read", "Files.Read.All", "Files.ReadWrite",
  "Files.ReadWrite.All", "Sites.Read.All", "Sites.ReadWrite.All", "Sites.Manage.All", "Sites.FullControl.All"];

function unacceptedScopes(scopes: Set<string>, indexed: boolean): string {
  const labels = new Set<string>();
  let unknown = 0;
  for (const value of scopes) {
    if (ALLOWED_RESPONSE_SCOPES.has(value) || indexed && (value === INDEX_SCOPE || value === `${GRAPH}/${INDEX_SCOPE}`)) continue;
    const name = value.startsWith(`${GRAPH}/`) ? value.slice(GRAPH.length + 1) : value;
    const known = DIAGNOSTIC_SCOPE_NAMES.find(label => label.toLowerCase() === name.toLowerCase());
    if (!known) { unknown++; continue; }
    labels.add(known === name ? known : `${known} (mayúsculas/minúsculas distintas)`);
  }
  return [...labels, ...(unknown ? [`${unknown} sin identificar`] : [])].join(", ");
}
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const ID = new RegExp(`^${UUID}$`, "i");
const SITE = new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.sharepoint\\.com,${UUID},${UUID}$`, "i");

export type Config = { tenant_id: string; client_id: string; site_id: string };
export type Grant = { token: string; expiresAt: number; indexed?: true };
export class PilotError extends Error {}

export function parseConfig(json: string): Config {
  const value = JSON.parse(json.replace(/^\uFEFF/u, ""));
  if (!value || Object.keys(value).length !== 3 ||
      typeof value.tenant_id !== "string" || !ID.test(value.tenant_id) ||
      typeof value.client_id !== "string" || !ID.test(value.client_id) ||
      typeof value.site_id !== "string" || !SITE.test(value.site_id)) throw new Error("Invalid SharePoint pilot config");
  return { tenant_id: value.tenant_id.toLowerCase(), client_id: value.client_id.toLowerCase(), site_id: value.site_id.toLowerCase() };
}

export async function readBody(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing JSON body");
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new PilotError("La respuesta supera el límite de lectura.");
      chunks.push(value);
    }
    return Buffer.concat(chunks, bytes);
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function jsonBody(response: Response, limit: number): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readBody(response, limit)));
}

export const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export class GraphError extends PilotError {
  readonly status: number;
  constructor(status: number) {
    super(status === 401 ? "Graph rechazó la sesión (HTTP 401). Vuelve a iniciar sesión." :
      status === 403 ? "Graph denegó la consulta (HTTP 403). No se cambiaron los permisos." :
      `Graph no completó la consulta (HTTP ${status}).`);
    this.status = status;
  }
}

export class PageLimit extends PilotError {
  constructor() { super("El catálogo supera el límite de páginas por carpeta."); }
}

export function discard(response: Response): void { void response.body?.cancel().catch(() => {}); }

export async function signIn(config: Config, openBrowser: (url: URL, signal: AbortSignal) => Promise<void>,
                             signal: AbortSignal, request = fetch, indexed = false): Promise<Grant> {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const siteScope = `${GRAPH}/${SCOPE}`, indexScope = `${GRAPH}/${INDEX_SCOPE}`;
  const scope = indexed ? `${siteScope} ${indexScope}` : siteScope;
  let redirect: URL | undefined;
  let settle!: (result: string | undefined) => void;
  const callback = new Promise<string | undefined>(resolve => { settle = resolve; });
  let consumed = false;
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000, maxHeaderSize: 16_384 }, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Connection", "close");
    const reject = (status: number) => { res.statusCode = status; res.end("Solicitud no aceptada."); };
    if (consumed || signal.aborted || !redirect || req.method !== "GET" || req.headers.host !== redirect.host ||
        !req.url?.startsWith("/?")) return reject(404);
    const params = new URLSearchParams(req.url.slice(2));
    const states = params.getAll("state"), codes = params.getAll("code"), errors = params.getAll("error");
    if (states.length !== 1 || states[0].length !== state.length ||
        Buffer.byteLength(states[0]) !== state.length || !timingSafeEqual(Buffer.from(states[0]), Buffer.from(state))) return reject(400);
    const success = codes.length === 1 && !!codes[0] && errors.length === 0;
    if (!success && (codes.length || errors.length !== 1 || !errors[0])) return reject(400);
    consumed = true;
    res.end(success ? "Respuesta de Microsoft recibida. Vuelve a StelaShell para comprobar el resultado." :
      "Microsoft no completó la autorización. Vuelve a StelaShell.");
    settle(success ? codes[0] : undefined);
  });
  server.setTimeout(5_000, socket => socket.destroy());
  const abort = () => settle(undefined);
  signal.addEventListener("abort", abort, { once: true });
  let code: string | undefined;
  try {
    signal.throwIfAborted();
    const ready = once(server, "listening", { signal });
    server.listen({ port: 0, host: "127.0.0.1", signal });
    await ready;
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Loopback not available");
    redirect = new URL(`http://localhost:${address.port}/`);
    const authorize = new URL(`${LOGIN}/${config.tenant_id}/oauth2/v2.0/authorize`);
    authorize.search = new URLSearchParams({ client_id: config.client_id, redirect_uri: redirect.href, scope,
      response_type: "code", response_mode: "query", prompt: "select_account", state,
      code_challenge: challenge, code_challenge_method: "S256" }).toString();
    signal.throwIfAborted();
    await openBrowser(authorize, signal);
    code = await callback;
  } finally {
    signal.removeEventListener("abort", abort);
    server.close();
    // Allow the successful browser response to drain, but close idle sockets now.
    if (!consumed) server.closeAllConnections();
    else server.closeIdleConnections();
  }
  signal.throwIfAborted();
  if (!code || !redirect) throw new PilotError("Microsoft no completó la autorización.");
  const body = new URLSearchParams({ client_id: config.client_id, scope, code, redirect_uri: redirect.href,
    grant_type: "authorization_code", code_verifier: verifier });
  const reply = await request(`${LOGIN}/${config.tenant_id}/oauth2/v2.0/token`, {
    method: "POST", redirect: "error", cache: "no-store", body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (reply.status !== 200) {
    void reply.body?.cancel().catch(() => {});
    throw new PilotError(`Microsoft no entregó un token (HTTP ${reply.status}). Revisa la aplicación pública y su URI de retorno.`);
  }
  const data = record(await jsonBody(reply, 64 * 1024));
  if (typeof data.scope !== "string" || !data.scope.trim()) {
    throw new PilotError("Microsoft no indicó el alcance delegado del token. No se abrió la conexión.");
  }
  const scopes = new Set(data.scope.trim().split(/\s+/u));
  if (!scopes.has(SCOPE) && !scopes.has(siteScope)) {
    throw new PilotError("El token no tiene el alcance delegado esperado: falta Sites.Selected. Revisa el consentimiento de la aplicación en Entra para Microsoft Graph.");
  }
  const canIndex = indexed && (scopes.has(INDEX_SCOPE) || scopes.has(indexScope));
  const unexpected = unacceptedScopes(scopes, indexed);
  if (unexpected) {
    throw new PilotError(`El token no tiene el alcance delegado esperado: Microsoft devolvió permisos además de Sites.Selected que StelaShell no admite. Alcances no admitidos: ${unexpected}. No se abrió la conexión.`);
  }
  if (typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer") {
    throw new PilotError("Microsoft no devolvió un token de tipo Bearer. No se abrió la conexión.");
  }
  if (typeof data.access_token !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/u.test(data.access_token)) {
    throw new PilotError("El token de acceso de Microsoft falta o tiene un formato no admitido. No se abrió la conexión.");
  }
  if (typeof data.expires_in !== "number" || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0 || data.expires_in > 86_400) {
    throw new PilotError("Microsoft devolvió un plazo de validez del token no admitido. No se abrió la conexión.");
  }
  return { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000, ...(canIndex ? { indexed: true as const } : {}) };
}

export async function graphGet(url: URL, grant: Grant, signal: AbortSignal, request: typeof fetch, content = false): Promise<Response> {
  signal.throwIfAborted();
  if (url.origin !== GRAPH || url.username || url.password || url.hash) throw new PilotError("Graph devolvió un destino fuera de alcance.");
  if (grant.expiresAt <= Date.now()) throw new PilotError("La sesión local expiró. Vuelve a iniciar sesión.");
  const response = await request(url, { method: "GET", redirect: content ? "manual" : "error", cache: "no-store",
    signal, headers: { authorization: `Bearer ${grant.token}`, accept: content ? "*/*" : "application/json" } });
  if (response.status === 200 || (content && response.status === 302)) return response;
  discard(response);
  throw new GraphError(response.status);
}

export async function graphObject(url: URL, grant: Grant, signal: AbortSignal, request: typeof fetch) {
  return record(await jsonBody(await graphGet(url, grant, signal, request), 1024 * 1024));
}

export async function graphSearch(queryString: string, grant: Grant, signal: AbortSignal, request: typeof fetch) {
  signal.throwIfAborted();
  if (!grant.indexed || grant.expiresAt <= Date.now()) throw new PilotError("No hay una sesión vigente para Microsoft Search.");
  const response = await request(`${GRAPH}/v1.0/search/query`, {
    method: "POST", redirect: "error", cache: "no-store", signal,
    headers: { authorization: `Bearer ${grant.token}`, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ requests: [{ entityTypes: ["driveItem"], query: { queryString }, from: 0, size: 25 }] }),
  });
  if (response.status === 200) return record(await jsonBody(response, 1024 * 1024));
  discard(response);
  throw new GraphError(response.status);
}

export function drivesEndpoint(config: Config, select: string): URL {
  const url = new URL(`${GRAPH}/v1.0/sites/${config.site_id}/drives`);
  url.searchParams.set("$select", select);
  return url;
}

/** A Graph continuation is opaque; it may not change the resource or host. */
export function collectionPage(endpoint: URL, page: URL, visited: Set<string>) {
  if (page.origin !== GRAPH || page.username || page.password || page.hash ||
      decodeURIComponent(page.pathname) !== decodeURIComponent(endpoint.pathname) ||
      visited.has(page.href) || page.href.length > 16_384) {
    throw new PilotError("No se pudo completar el listado: paginación inesperada.");
  }
}

export async function* collection(endpoint: URL, grant: Grant, signal: AbortSignal, request: typeof fetch) {
  const visited = new Set<string>();
  let page = endpoint;
  for (;;) {
    collectionPage(endpoint, page, visited);
    if (visited.size >= 25) throw new PageLimit();
    visited.add(page.href);
    const data = await graphObject(page, grant, signal, request);
    if (!Array.isArray(data.value)) throw new PilotError("Graph devolvió una lista no reconocida.");
    yield data.value as unknown[];
    const next = data["@odata.nextLink"];
    if (next === undefined) return;
    if (typeof next !== "string") throw new PilotError("Graph devolvió una página siguiente no reconocida.");
    page = new URL(next);
  }
}

export async function listLibraries(config: Config, grant: Grant, signal: AbortSignal, request = fetch): Promise<string[]> {
  const names: string[] = [];
  for await (const page of collection(drivesEndpoint(config, "name"), grant, signal, request)) {
    for (const value of page) {
      const name = record(value).name;
      if (typeof name !== "string") throw new PilotError("Graph devolvió una biblioteca no reconocida.");
      if (names.length >= 250) throw new PilotError("Hay más bibliotecas que el límite de la vista; no se mostró un listado incompleto.");
      names.push(name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim().slice(0, 256) || "(Sin nombre)");
    }
  }
  return names;
}
