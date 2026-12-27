/**
 * Ejemplo autocontenido. No solicita credenciales ni realiza llamadas de red.
 * El servicio real debe validar el esquema y resolver siteRef y cursor en
 * una sesión autorizada antes de llamar a estas funciones.
 */
export type Search = {
  mode: "filename" | "content" | "phrase"
  terms: string[]
  types?: string[]
}
export type Scope = {
  siteUrl: string
  siteId: string
  drives: ReadonlySet<string>
}
export type Metadata = {
  id: string
  name: string
  webUrl: string
  file?: object
  remoteItem?: object
  folder?: object
  parentReference?: { driveId?: string, siteId?: string }
}

const supported = new Set(["pdf", "docx", "txt"])
function requireValue(value: unknown): asserts value {
  if (!value) throw new Error("INVALID_ARGUMENT")
}

function literal(raw: string): string {
  requireValue(typeof raw === "string" && raw.length <= 80)
  requireValue(/^[\p{L}\p{M}\p{N} ._-]+$/u.test(raw) && !/[\r\n]/u.test(raw))
  const value = raw.normalize("NFC").trim().replace(/ +/g, " ")
  requireValue(/[\p{L}\p{N}]/u.test(value))
  return '"' + value + '"'
}

// Este ejemplo solo acepta URLs de sitio comerciales simples, ya autorizadas
// por el operador. Admitir otros formatos requiere validación específica.
function siteRoot(siteUrl: string): URL {
  requireValue(typeof siteUrl === "string")
  requireValue(/^https:\/\/[a-z0-9][a-z0-9-]*\.sharepoint\.com\/(?:sites|teams)\/[a-zA-Z0-9_-]+\/?$/.test(siteUrl))
  const url = new URL(siteUrl)
  requireValue(!url.hostname.endsWith("-my.sharepoint.com"))
  url.pathname = url.pathname.replace(/\/$/, "")
  return url
}

export function buildQuery(input: Search, approvedSiteUrl: string, from = 0, size = 25) {
  const site = siteRoot(approvedSiteUrl)
  requireValue(input && Object.keys(input).every(k => ["mode", "terms", "types"].includes(k)))
  requireValue(["filename","content","phrase"].includes(input.mode))
  requireValue(Number.isInteger(size) && size >= 1 && size <= 50)
  requireValue(Number.isSafeInteger(from) && from >= 0 && from % size === 0)
  requireValue(Array.isArray(input.terms) && input.terms.length > 0 && input.terms.length <= 8)
  requireValue(input.mode !== "phrase" || input.terms.length === 1)
  const types = input.types === undefined ? [...supported] : input.types
  requireValue(Array.isArray(types) && types.length > 0 && types.length <= supported.size)
  requireValue(new Set(types).size === types.length && types.every(t => supported.has(t)))
  const prefix = input.mode === "filename" ? "FileName:" : ""
  const words = input.terms.map(t => prefix + literal(t)).join(" AND ")
  const kinds = types.map(t => "FileType:" + t).join(" OR ")
  const queryString = "(" + words + ") AND IsDocument:true AND (" + kinds + ') AND Path:"' + site.href + '"'
  return { requests: [{ entityTypes: ["driveItem"], query: { queryString }, from, size }] }
}

// Prefiltro local posterior a GET /drives/{d}/items/{i}. La ACL la aplica
// Graph. La lista de drives se obtuvo para el usuario y sitio actuales.
// siteId se espera normalizado al formato de Graph. Un valor dudoso se excluye.
export function acceptMetadata(scope: Scope, expected: {driveId: string, itemId: string}, item: Metadata): boolean {
  try {
    const site = siteRoot(scope.siteUrl)
    if (!scope.siteId || !expected.itemId || !expected.driveId || !scope.drives.has(expected.driveId)) return false
    if (!item.file || item.remoteItem || item.folder || item.id !== expected.itemId) return false
    if (!item.parentReference || item.parentReference.driveId !== expected.driveId) return false
    if (item.parentReference.siteId !== undefined && item.parentReference.siteId !== scope.siteId) return false
    if (!supported.has(item.name.split(".").pop()?.toLowerCase() ?? "") || !item.name.includes(".")) return false
    if (/[\u0000-\u001f\\]|%2f|%5c|%25|%2e/i.test(item.webUrl)) return false
    const url = new URL(item.webUrl)
    if (url.origin !== site.origin || url.username || url.password || url.hash || url.search) return false
    const segments = site.pathname.split("/")
    const found = url.pathname.split("/")
    return found.length > segments.length && segments.every((s,i) => found[i] === s)
  } catch {
    return false
  }
}

export function nextOffset(page: {from: number, size: number, more: boolean, maxPages: number}) {
  const {from,size,more,maxPages} = page
  requireValue(Number.isInteger(size) && size > 0 && size <= 50)
  requireValue(Number.isSafeInteger(from) && from >= 0 && from % size === 0)
  requireValue(Number.isSafeInteger(maxPages) && maxPages > 0 && from / size < maxPages)
  requireValue(typeof more === "boolean")
  if (!more) return { coverage: "complete_for_query", from: null }
  if (from / size + 1 >= maxPages) return { coverage: "partial", from: null }
  return { coverage: "partial", from: from + size }
}
