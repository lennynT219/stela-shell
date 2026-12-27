import { GRAPH, graphObject, PilotError, record, type Config, type Grant } from "./client.ts";

export const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9!_-][a-zA-Z0-9!._-]{0,255}$/u.test(value);
export const facet = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
export const clean = (value: unknown, length: number) => typeof value === "string"
  ? value.slice(0, length).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim() : "";

/** A missing parent is tolerated by the original catalog; new scoped paths require it separately. */
export function normalFile(value: Record<string, unknown>, drive: string) {
  const parentDrive = record(value.parentReference).driveId;
  return !value.remoteItem && !value.deleted && !value.malware && (parentDrive === undefined || parentDrive === drive);
}

export type LinkRejection = "missing_url" | "invalid_format" | "url_too_long" | "origin_mismatch" | "credentials_present" | "fragment_present" |
  "query_parameters" | "sharing_path" | "system_path" | "unverified_site_path";

type FormatIssue = "non_string" | "https_prefix" | "backslash" | "control_or_whitespace" | "space_outside_path" | "parse_error";
export type FormatCounts = Partial<Record<FormatIssue, number>>;

export function parseSharePointURL(value: unknown, host: string, purpose: "download" | "citation" = "download", counts?: FormatCounts): URL | LinkRejection {
  const invalid = (reason: FormatIssue) => {
    if (counts) counts[reason] = (counts[reason] ?? 0) + 1;
    return "invalid_format" as const;
  };
  if (value === undefined || value === null || value === "") return "missing_url";
  if (typeof value !== "string") return invalid("non_string");
  if (value.length > 16_384) return "url_too_long";
  if (!value.startsWith("https://")) return invalid("https_prefix");
  if (value.includes("\\")) return invalid("backslash");
  let source = value;
  if (purpose === "citation" && value.includes(" ")) {
    // Only Graph webUrl paths can contain raw spaces. Never rewrite a signed download Location.
    if (!/^https:\/\/[^/?# ]+\/[^?#]*(?:[?#][^ ]*)?$/u.test(value)) return invalid("space_outside_path");
    source = value.replaceAll(" ", "%20");
  }
  if (/\s/u.test(source) || (purpose === "citation" && /[\p{Cc}\p{Cf}]/u.test(source))) return invalid("control_or_whitespace");
  let url: URL;
  try { url = new URL(source); } catch { return invalid("parse_error"); }
  if (url.origin !== `https://${host}`) return "origin_mismatch";
  if (url.username || url.password) return "credentials_present";
  if (url.hash) return "fragment_present";
  return url;
}

export function citationRejection(url: URL): LinkRejection | undefined {
  // No sharing URLs, query strings, preauthorized URLs or links supplied in file contents.
  if (url.search) return "query_parameters";
  if (url.pathname.includes(":")) return "sharing_path";
  if (/\/_(?:layouts|api)(?:\/|$)/iu.test(url.pathname)) return "system_path";
  if (url.href.length > 512) return "url_too_long";
}

export function citation(value: unknown, host: string): string | undefined {
  const url = parseSharePointURL(value, host, "citation");
  return typeof url !== "string" && !citationRejection(url) ? url.href : undefined;
}

export function inSite(file: URL, site: URL) {
  try {
    const prefix = decodeURIComponent(site.pathname).replace(/\/+$/u, "").toLowerCase();
    const path = decodeURIComponent(file.pathname).toLowerCase();
    return file.origin === site.origin && path.startsWith(`${prefix}/`) && !/[\\\p{Cc}\p{Cf}]/u.test(path) &&
      !path.split("/").some(segment => segment === "." || segment === "..");
  } catch { return false; }
}

export class UnverifiedSite extends PilotError {}

export async function verifiedSite(config: Config, grant: Grant, signal: AbortSignal, request: typeof fetch, includeName = false) {
  const url = new URL(`${GRAPH}/v1.0/sites/${config.site_id}?$select=${includeName ? "id,webUrl,displayName" : "id,webUrl"}`);
  const site = await graphObject(url, grant, signal, request);
  signal.throwIfAborted();
  const source = citation(site.webUrl, config.site_id.split(",", 1)[0]);
  if (typeof site.id !== "string" || site.id.toLowerCase() !== config.site_id.toLowerCase() || !source) {
    throw new UnverifiedSite("No se pudo verificar el sitio configurado en SharePoint.");
  }
  const root = new URL(source);
  try { decodeURIComponent(root.pathname); } catch { throw new UnverifiedSite("No se pudo verificar la ruta del sitio configurado."); }
  return { root, name: clean(site.displayName, 120) || clean(decodeURIComponent(root.pathname), 120) || root.hostname };
}

export type DocumentItem = { drive: string; item: string; path: string; name: string; link?: string; root?: URL };
