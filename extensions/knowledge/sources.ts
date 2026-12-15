import { createHash, randomUUID } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { uuid } from "../memory/protocol.ts";

export interface SourcePreference {
  ids: readonly string[];
  commit(ids: readonly string[]): void;
  valid(): boolean;
}
const LIMIT = 64 * 1024;
const absent = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
const validIds = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length <= 1024 && ids.every(uuid) && new Set(ids).size === ids.length;
const pathKey = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;
const digest = (parts: readonly unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function read(path: string): string | null {
  try {
    const initial = lstatSync(path);
    if (!initial.isFile() || initial.isSymbolicLink() || initial.nlink !== 1 || initial.size > LIMIT) throw new Error("Invalid Knowledge preferences");
    const fd = openSync(path, "r");
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.dev !== initial.dev || file.ino !== initial.ino || file.size !== initial.size) throw new Error("Knowledge preferences changed");
      const buffer = Buffer.alloc(LIMIT + 1);
      let size = 0;
      while (size < buffer.length) {
        const n = readSync(fd, buffer, size, buffer.length - size, null);
        if (!n) break;
        size += n;
      }
      if (size !== initial.size) throw new Error("Knowledge preferences changed");
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
    } finally { closeSync(fd); }
  } catch (e) { if (absent(e)) return null; throw e; }
}

function storedPreference(root: string, key: string, principal?: string): SourcePreference {
  const path = join(root, `ss-knowledge-${key}.json`), original = read(path);
  const ids: unknown = original === null ? [] : JSON.parse(original);
  const allowed = (ids: unknown): ids is string[] => validIds(ids) && (principal === undefined || !ids.includes(principal));
  if (!allowed(ids)) throw new Error("Invalid Knowledge preferences");
  const valid = () => {
    try { return read(path) === original; }
    catch { return false; }
  };
  return {
    ids: Object.freeze(ids), valid,
    commit(next) {
      if (!allowed(next) || !valid()) throw new Error("Knowledge preferences changed");
      if (JSON.stringify(next) === JSON.stringify(ids)) return;
      const temp = join(root, `.ss-knowledge-${randomUUID()}.tmp`);
      let created = false;
      try {
        const fd = openSync(temp, "wx", 0o600);
        created = true;
        try { writeFileSync(fd, JSON.stringify(next) + "\n", "utf8"); }
        finally { closeSync(fd); }
        if (!valid()) throw new Error("Knowledge preferences changed");
        renameSync(temp, path);
        created = false;
      } finally { if (created) unlinkSync(temp); }
    },
  };
}

/** Linked folders retain the existing preference key and never store notes or Memory. */
export function sourcesPreference(profile: string, cwd: string, principal: string, vaultScope: string | undefined): SourcePreference {
  if (!isAbsolute(profile) || !isAbsolute(cwd) || !uuid(principal) || !vaultScope) throw new Error("Invalid Knowledge preference scope");
  const root = realpathSync.native(profile), folder = pathKey(realpathSync.native(cwd));
  return storedPreference(root, digest([folder, principal, vaultScope]), principal);
}

type Chat = Pick<ExtensionContext, "cwd" | "sessionManager">;

/** Only the human menu can commit. A copied session transcript cannot carry this allowlist. */
export function chatSourcesPreferences() {
  const volatile = new WeakMap<Chat["sessionManager"], { key: string; ids: readonly string[] }>();
  return (profile: string, ctx: Chat, vaultScope: string | undefined): SourcePreference => {
    if (!isAbsolute(profile) || !isAbsolute(ctx.cwd) || !vaultScope) throw new Error("Invalid Knowledge chat scope");
    const manager = ctx.sessionManager, id = manager.getSessionId(), file = manager.getSessionFile();
    const started = manager.getHeader()?.timestamp, cwd = ctx.cwd;
    if (!id || !started || (file !== undefined && !isAbsolute(file))) throw new Error("Invalid Knowledge chat identity");
    const root = realpathSync.native(profile), folder = pathKey(realpathSync.native(cwd));
    const key = digest(["chat", folder, id, started, file === undefined ? null : pathKey(normalize(file)), vaultScope]);
    const previous = volatile.get(manager);
    const stored = file === undefined ? undefined : storedPreference(root, key);
    const ids = stored?.ids ?? (previous?.key === key ? previous.ids : Object.freeze([]));
    const valid = () => {
      try {
        return ctx.sessionManager === manager && ctx.cwd === cwd && id === manager.getSessionId() &&
          file === manager.getSessionFile() && started === manager.getHeader()?.timestamp &&
          pathKey(realpathSync.native(profile)) === pathKey(root) && pathKey(realpathSync.native(cwd)) === folder &&
          (stored ? stored.valid() : volatile.get(manager) === previous);
      } catch { return false; }
    };
    return { ids, valid, commit(next) {
      if (!validIds(next) || !valid()) throw new Error("Knowledge chat preferences changed");
      if (JSON.stringify(next) === JSON.stringify(ids)) return;
      if (stored) stored.commit(next);
      else volatile.set(manager, { key, ids: Object.freeze([...next]) });
    } };
  };
}
