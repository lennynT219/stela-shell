import { hostTarget } from "./archive.ts";
import { check, localPath, object, only, parse, plain, releaseVersion, validId, validTool, type Manifest, type PluginTool } from "./package.ts";

export const catalogLimit = 512 * 1024;
export interface Listing {
  id: string;
  publisher: string;
  version: string;
  api: number;
  target: string;
  command?: string;
  tools: Pick<PluginTool, "name" | "mode">[];
}
export interface CatalogEntry extends Listing {
  channel: "official" | "community";
  summary?: string;
  url: string;
  sha256: string;
}

// Only explicit public GitHub asset links. No credentials, ports, aliases, query,
// fragment, percent encoding, normalization, moving /latest links or arbitrary hosts.
function github(value: unknown, catalog: boolean): value is string {
  if (!plain(value, 1024)) return false;
  const [scheme, empty, host, owner, repo, ...path] = value.split("/");
  if (scheme !== "https:" || empty !== "" || !/^[a-zA-Z0-9-]{1,39}$/u.test(owner ?? "") || !repo) return false;
  if (![repo, ...path].every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,199}$/u.test(part))) return false;
  if (catalog ? !value.endsWith(".json") : !/\.ssplugins?$/u.test(value)) return false;
  if (catalog && host === "raw.githubusercontent.com") return path.length >= 2;
  return host === "github.com" && path.length === 4 && path[0] === "releases" && path[1] === "download";
}
export const releaseURL = (value: unknown): value is string => github(value, false);
export const catalogURL = (value: unknown): value is string => github(value, true);
export const catalogSource = (value: unknown): value is string => catalogURL(value) || localPath(value) && value.endsWith(".json");

export function listing(spec: Manifest): Listing {
  const { api, id, publisher, version, command } = spec;
  return { api, id, publisher, version, target: hostTarget, command, tools: spec.tools.map(({ name, mode }) => ({ name, mode })) };
}
export function matches(entry: CatalogEntry, spec: Manifest) {
  const actual = listing(spec);
  check(entry.id === actual.id && entry.api === actual.api && entry.publisher === actual.publisher && entry.version === actual.version &&
    entry.target === actual.target && entry.command === actual.command && entry.tools.length === actual.tools.length &&
    actual.tools.every(({ name, mode }, i) => entry.tools[i].name === name && entry.tools[i].mode === mode),
    "La identidad, versión o herramientas no coinciden con el catálogo.");
}

export function readCatalog(bytes: Buffer): CatalogEntry[] {
  const invalid = "Catálogo de plugins inválido, ambiguo o incompatible.";
  check(bytes.length <= catalogLimit, invalid);
  const data: unknown = parse(bytes);
  check(object(data) && data.catalog === 1 && Array.isArray(data.entries) && data.entries.length <= 256, invalid);
  only(data, ["catalog", "entries"]);
  const seen = new Set<string>();
  for (const entry of data.entries) {
    check(object(entry), invalid);
    only(entry, ["channel", "summary", "url", "sha256", "api", "id", "publisher", "version", "target", "command", "tools"]);
    check((entry.channel === "official" || entry.channel === "community") && (entry.summary === undefined || plain(entry.summary, 180)) &&
      validId(entry.id) && plain(entry.publisher, 80) && releaseVersion(entry.version) && Number.isSafeInteger(entry.api) && Number(entry.api) > 0 &&
      plain(entry.target, 32) && /^[a-z0-9_]+-[a-z0-9_]+$/u.test(entry.target) && releaseURL(entry.url) &&
      typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/u.test(entry.sha256) &&
      (entry.command === undefined || entry.command === `ss-${entry.id}`) && Array.isArray(entry.tools) && entry.tools.length <= 24 &&
      (entry.tools.length || entry.command), invalid);
    const key = `${entry.id}:${entry.target}`;
    check(!seen.has(key), invalid);
    seen.add(key);
    const names = new Set<string>();
    for (const tool of entry.tools) {
      check(object(tool) && validTool(entry.id, tool.name) && !names.has(tool.name) && (tool.mode === "query" || tool.mode === "review"), invalid);
      only(tool, ["name", "mode"]);
      names.add(tool.name);
    }
  }
  return data.entries;
}

// Compare numeric components without truncation. Only unambiguous SemVer versions
// can replace an installation; API 1 development folders can have looser spellings.
function parts(version: string) {
  if (!releaseVersion(version)) return;
  const [core, ...suffix] = version.split("-");
  return { numbers: core.split("."), pre: suffix.length ? suffix.join("-").split(".") : [] };
}
export function newer(candidate: string, installed: string): boolean {
  const next = parts(candidate), old = parts(installed);
  if (!next || !old) return false;
  for (let i = 0; i < 3; i++) {
    const a = BigInt(next.numbers[i]), b = BigInt(old.numbers[i]);
    if (a !== b) return a > b;
  }
  if (!next.pre.length || !old.pre.length) return old.pre.length > 0;
  for (let i = 0; i < Math.min(next.pre.length, old.pre.length); i++) {
    const a = next.pre[i], b = old.pre[i];
    if (a === b) continue;
    const numericA = /^\d+$/u.test(a), numericB = /^\d+$/u.test(b);
    if (numericA && numericB) return BigInt(a) > BigInt(b);
    return numericA !== numericB ? numericB : a > b;
  }
  return next.pre.length > old.pre.length;
}
