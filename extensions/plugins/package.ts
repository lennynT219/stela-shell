import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export class PluginError extends Error {}
export function check(ok: unknown, message = "Paquete de plugin inválido o incompatible."): asserts ok {
  if (!ok) throw new PluginError(message);
}
export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function plain(value: unknown, max: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}
export function parse(bytes: Buffer) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new PluginError("Se esperaba JSON UTF-8 válido."); }
}
export function regular(path: string, max: number): Buffer {
  const info = lstatSync(path);
  check(info.isFile() && info.nlink === 1 && info.size <= max, "Archivo no regular, enlazado o demasiado grande.");
  const fd = openSync(path, "r");
  try {
    const opened = fstatSync(fd);
    check(opened.dev === info.dev && opened.ino === info.ino && opened.size === info.size && opened.isFile() && opened.nlink === 1);
    // Bound actual reads even if the file grows or its reported size is unreliable.
    const bytes = Buffer.allocUnsafe(info.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(fd, bytes, used, bytes.length - used, null);
      if (!count) break;
      used += count;
    }
    check(used === info.size && fstatSync(fd).size === used);
    return bytes.subarray(0, used);
  } finally { closeSync(fd); }
}

const reserved = new Set(["activity", "chat", "images", "knowledge", "memory", "method", "permissions", "plugins", "project", "sessions", "sharepoint", "speed", "tasks", "web"]);
export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z][a-z0-9]{1,23}$/u.test(id) && !reserved.has(id);
}
export function validVersion(version: unknown): version is string {
  return plain(version, 48) && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u.test(version);
}
// Loose version spelling remains readable in legacy API 1 folders. New releases
// must have unambiguous precedence, including any pre-release identifiers.
export function releaseVersion(version: unknown): version is string {
  if (!validVersion(version)) return false;
  const [core, ...suffix] = version.split("-");
  const identifiers = [...core.split("."), ...(suffix.length ? suffix.join("-").split(".") : [])];
  return identifiers.every(x => x.length > 0 && !/^0\d+$/u.test(x));
}
export function validTool(id: string, name: unknown): name is string {
  return plain(name, 64) && name.startsWith(`ss_${id}_`) && /^ss_[a-z0-9]+_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(name);
}
export interface PluginTool {
  name: string;
  label: string;
  description: string;
  mode: "query" | "review";
  parameters: Record<string, unknown>;
}
export interface Manifest {
  api: 1;
  id: string;
  version: string;
  publisher: string;
  entry: string;
  files?: string[];
  command?: string;
  instructions?: string;
  tools: PluginTool[];
}
export function only(value: Record<string, unknown>, keys: string[]) {
  check(Object.keys(value).every(key => keys.includes(key)));
}
// Keep schemas declarative and bounded. No external refs, custom formats, regexes or embedded code.
function schema(value: unknown, depth = 0) {
  check(object(value) && depth <= 5 && (value.description === undefined || plain(value.description, 400)));
  if (value.type === "object") {
    only(value, ["type", "description", "additionalProperties", "properties", "required"]);
    const props = value.properties;
    check(value.additionalProperties === false && object(props) && Object.keys(props).length <= 48);
    const required = value.required === undefined ? [] : value.required;
    check(Array.isArray(required) && new Set(required).size === required.length && required.every(k => typeof k === "string" && Object.hasOwn(props, k)));
    for (const [key, child] of Object.entries(props)) {
      check(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/u.test(key) && key !== "constructor" && key !== "prototype");
      schema(child, depth + 1);
    }
  } else if (value.type === "array") {
    only(value, ["type", "description", "items"]);
    schema(value.items, depth + 1);
  } else {
    only(value, ["type", "description", "enum"]);
    check(value.type === "string" || value.type === "boolean" || value.type === "integer" || value.type === "number");
    if (value.enum !== undefined) check(value.type === "string" && Array.isArray(value.enum) && value.enum.length && value.enum.every(v => plain(v, 128)));
  }
}
function manifest(value: unknown, platform: string): asserts value is Manifest {
  check(object(value));
  only(value, ["api", "id", "version", "publisher", "entry", "files", "command", "instructions", "tools"]);
  check(value.api === 1 && validId(value.id) && plain(value.publisher, 80) && validVersion(value.version));
  check(value.command === undefined || value.command === `ss-${value.id}`);
  check(value.instructions === undefined || plain(value.instructions, 1600));
  check(value.files === undefined || Array.isArray(value.files) && value.files.length <= 12);
  check(plain(value.entry, 64) && (value.entry.endsWith(".mjs") || (platform === "win32" ? value.entry.endsWith(".exe") : !value.entry.includes("."))));
  check(Array.isArray(value.tools) && value.tools.length <= 24 && (value.tools.length || value.command));
  const names = new Set<string>();
  for (const tool of value.tools) {
    check(object(tool));
    only(tool, ["name", "label", "description", "mode", "parameters"]);
    check(validTool(value.id, tool.name) && !names.has(tool.name));
    names.add(tool.name);
    check(plain(tool.label, 60) && plain(tool.description, 600) && (tool.mode === "query" || tool.mode === "review"));
    check(object(tool.parameters) && tool.parameters.type === "object");
    schema(tool.parameters);
  }
}

export const descriptor = "stela-plugin.json";
export const descriptorLimit = 64 * 1024, payloadLimit = 64 * 1024 * 1024;
export function localPath(path: unknown): path is string {
  return plain(path, 1024) && isAbsolute(path) && (process.platform !== "win32" || /^[A-Za-z]:[\\/]/u.test(path));
}
export function inspect(directory: string, platform: string = process.platform) {
  check(localPath(directory) && lstatSync(directory).isDirectory(), "Indica una carpeta local absoluta, sin enlaces.");
  const source = realpathSync(directory);
  check(localPath(source));
  return readPackage(source, (name, max) => regular(join(source, name), max), platform);
}

// Directory and archive readers use the same names, order, limits and digest. Only
// the validated descriptor chooses files; the archive cannot introduce more names.
export function readPackage(source: string, read: (name: string, max: number) => Buffer, platform: string = process.platform) {
  const raw = read(descriptor, descriptorLimit);
  const spec: unknown = parse(raw);
  manifest(spec, platform);
  const files = new Map([[descriptor, raw]]);
  const seen = new Set([descriptor]);
  let remaining = payloadLimit;
  for (const name of [spec.entry, ...(spec.files ?? [])]) {
    check(plain(name, 64) && /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\.[a-zA-Z0-9_-]+)*$/u.test(name) &&
      !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(name) && !seen.has(name.toLowerCase()));
    seen.add(name.toLowerCase());
    const bytes = read(name, remaining);
    check(bytes.length);
    files.set(name, bytes);
    remaining -= bytes.length;
  }
  const hash = createHash("sha256");
  for (const [name, bytes] of files) hash.update(`${name}:${bytes.length}:`).update(bytes);
  return { source, spec, files, digest: hash.digest("hex") };
}
export type Package = ReturnType<typeof inspect>;
