import { execFile } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { win32 as path } from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeFrame, WINDOWS_SESSIONS_HELPER } from "./transport-windows.ts";

const spaces = /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/gu;
const control = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const device = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?: *\.| *$)/iu;
const letter = /^[a-z]:\\/iu;
const absent = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
function verify(ok: unknown): asserts ok { if (!ok) throw new Error("Unverifiable Windows file location or rule."); }

function normalPart(s: string) {
  return s.length > 0 && s.length <= 255 && !/[<>:"/\\|?*]/u.test(s) &&
    !/[. ]$/u.test(s) && !device.test(s);
}

/** Accept only ordinary, absolute drive paths that Pi will use without another rewrite. */
export function checkedWindowsPath(s: string): string {
  verify(typeof s === "string" && s.length <= 4096 && letter.test(s) && !control.test(s) && s.replace(spaces, " ") === s);
  const normalized = s[0].toUpperCase() + s.slice(1);
  const components = normalized.slice(3);
  verify(!components || components.split("\\").every(normalPart));
  return normalized;
}

function requestedPath(cwd: string, raw: unknown): string {
  verify(typeof raw === "string" && raw.length > 0 && raw.length <= 4096 && !control.test(raw));
  let s = raw.replace(spaces, " ").replace(/^@/u, "");
  // Pi 1.8 accepts Git Bash, WSL-style and Cygwin spellings in its native Windows tools.
  if (s[0] === "/" && !s.includes("\\")) {
    const shell = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/iu.exec(s);
    if (shell) s = `${shell[1]}:\\${shell[2] ?? ""}`;
  }
  if (s === "~" || /^~[/\\]/u.test(s)) s = path.join(homedir(), s.slice(2));
  else if (s.startsWith("file://")) s = fileURLToPath(s);
  s = s.replaceAll("/", "\\");
  // Do not resolve device/UNC namespaces or rely on per-drive current directories.
  verify(s !== "" && !s.startsWith("\\") && (!s.includes(":") || (letter.test(s) && !s.slice(2).includes(":"))));
  const tail = letter.test(s) ? s.slice(3) : s;
  verify(tail.split("\\").every(p => !p || p === "." || p === ".." || normalPart(p)));
  return checkedWindowsPath(path.resolve(cwd, s));
}

export interface WindowsLocation { path: string; identity: string }
function verifiedObject(p: string, directory: boolean): WindowsLocation {
  const canonical = checkedWindowsPath(realpathSync.native(p));
  const entry = lstatSync(canonical, { bigint: true });
  verify(entry.ino > 0n && (directory ? entry.isDirectory() : entry.isFile() && entry.nlink === 1n));
  return { path: canonical, identity: `${entry.dev}:${entry.ino}` };
}

export function windowsDirectory(p: string): WindowsLocation {
  const absolute = p.replaceAll("/", "\\");
  return verifiedObject(checkedWindowsPath(absolute.length > 3 ? absolute.replace(/\\+$/u, "") : absolute), true);
}

export function windowsTarget(cwd: string, raw: unknown): WindowsLocation {
  let candidate = requestedPath(cwd, raw);
  const missing: string[] = [];
  while (true) {
    try { lstatSync(candidate); break; }
    catch (e) {
      const parent = path.dirname(candidate);
      if (!absent(e) || parent === candidate) throw e;
      missing.unshift(path.basename(candidate)); candidate = parent;
    }
  }
  const base = verifiedObject(candidate, missing.length > 0);
  return { path: checkedWindowsPath(path.join(base.path, ...missing)), identity: `${missing.length ? "parent" : "file"}:${base.identity}` };
}

// Final names of existing components come from Windows. Do not fold two names that may
// be separate NTFS directories in a case-sensitive tree. (The drive letter is normalized.)
export function withinWindows(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith("\\") ? root : root + "\\");
}

const frameLimit = 140 * 1024;
const recordLimit = 4096;
const digest = /^[a-f0-9]{64}$/u;
const mode = "--write-rules-v1";

function response(bytes: Buffer): Buffer[] {
  verify(bytes.length >= 9 && bytes.length <= frameLimit + 4 && bytes.readUInt32LE(0) === bytes.length - 4);
  verify(bytes[4] === 0 && bytes.readUInt32LE(5) === 1);
  const values: Buffer[] = [];
  for (let i = 9; i < bytes.length;) {
    verify(i + 4 <= bytes.length && values.length < 128);
    const n = bytes.readUInt32LE(i); i += 4;
    verify(n <= recordLimit && i + n <= bytes.length);
    values.push(bytes.subarray(i, i + n)); i += n;
  }
  return values;
}

export class WindowsRulesError extends Error {
  constructor() { super("No se pudieron verificar las reglas de Windows. Comprueba el perfil local y que el binario de Sessions esté actualizado."); }
}

/** One-shot ACL-checked storage. Never opens a session transport or falls back to a plain file. */
export function windowsRuleFiles(profile: string, scope: string, signal?: AbortSignal) {
  const helper = WINDOWS_SESSIONS_HELPER;
  async function request(op: number, fields: Buffer[] = []): Promise<Buffer[]> {
    try {
      verify(digest.test(scope)); signal?.throwIfAborted();
      const input = bridgeFrame(op, 1, [Buffer.from(profile), Buffer.from(scope), ...fields]);
      const bytes = await new Promise<Buffer>((resolve, reject) => {
        const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
        const child = execFile(helper, [mode], { cwd: path.dirname(helper), shell: false, windowsHide: true,
          env, signal, timeout: 4000, maxBuffer: frameLimit + 4, encoding: "buffer" }, (err, stdout) => {
          if (err) reject(err); else resolve(stdout);
        });
        child.stdin?.on("error", reject);
        child.stdin?.end(input);
      });
      signal?.throwIfAborted();
      return response(bytes);
    } catch { throw new WindowsRulesError(); }
  }
  const id = (value: string) => { verify(digest.test(value)); return Buffer.from(value, "ascii"); };
  async function read(ids: string[]) {
    const values = await request(1, ids.map(id));
    verify(values.length === ids.length);
    return values;
  }
  async function mutation(op: number, key: string, value: Buffer) {
    verify(value.length > 0 && value.length <= recordLimit);
    verify((await request(op, [id(key), value])).length === 0);
  }
  return {
    read,
    async list(): Promise<{ id: string; bytes: Buffer }[]> {
      const ids = (await request(2)).map(b => b.toString("utf8"));
      verify(ids.every(k => digest.test(k)) && new Set(ids).size === ids.length);
      const records: { id: string; bytes: Buffer }[] = [];
      for (let i = 0; i < ids.length; i += 16) {
        const keys = ids.slice(i, i + 16);
        (await read(keys)).forEach((bytes, n) => { if (bytes.length) records.push({ id: keys[n], bytes }); });
      }
      return records;
    },
    add: (key: string, expected: Buffer) => mutation(3, key, expected),
    remove: (key: string, expected: Buffer) => mutation(4, key, expected),
  };
}
