import {spawn} from "node:child_process";
import {lstatSync, mkdirSync, realpathSync, statSync} from "node:fs";
import {mkdtemp, realpath, rmdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename, dirname, join} from "node:path";
import {bundledCodexBin, childEnv, codexHome} from "../codex-runtime.ts";
import {ensurePreviewStore, within} from "./files.ts";

export type LoginStatus = "chatgpt"|"signed_out"|"other"|"unavailable"|"runtime_missing";
type StatusOfRun = "failed"|"runtime_missing"|"cancelled"|"timeout";
type Run = {status: StatusOfRun}|{status: "exited"; code: number; output: string};
export type BrowserLogin = "exited"|"failed"|"timeout"|"cancelled"|"not_started";
type Current = () => boolean;

// A first-party local binary with fixed arguments, never an exec turn, shell,
// or model tool. Discard browser output: it can include an OAuth URL and state.
async function run(bin: string, cwd: string, env: Record<string,string>, operation: "status"|"browser", signal: AbortSignal): Promise<Run> {
  if (signal.aborted) return {status: "cancelled"};
  const status = operation === "status";
  return new Promise(resolve => {
    const child = spawn(bin, status ? ["login", "status"] : ["login"], {
      cwd, env, windowsHide: true, shell: false, stdio: status ? ["ignore", "pipe", "pipe"] : "ignore",
    });
    let failure: StatusOfRun|undefined, size = 0;
    const streams = [child.stdout, child.stderr];
    const chunks: Buffer[][] = [[], []];
    const stop = (why: StatusOfRun) => {
      if (failure) return;
      failure = why;
      try { child.kill("SIGKILL"); } catch { /* Still wait for the close receipt. */ }
      for (const stream of streams) stream?.destroy();
    };
    const cancel = () => stop("cancelled");
    const timer = setTimeout(() => stop("timeout"), status ? 10_000 : 5 * 60_000);
    signal.addEventListener("abort", cancel, {once: true});
    child.on("error", error => stop((error as NodeJS.ErrnoException).code === "ENOENT" ? "runtime_missing" : "failed"));
    for (const [i, stream] of streams.entries()) {
      stream?.on("error", () => stop("failed"));
      stream?.on("data", (chunk: Buffer) => {
        if (failure) return;
        if ((size += chunk.length) > 256 * 1024) stop("failed");
        else chunks[i].push(chunk);
      });
    }
    // Do not admit another login until the previous child has actually closed.
    child.once("close", (code, killed) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (failure || code === null || killed) resolve({status: failure ?? "failed"});
      else resolve({status: "exited", code, output: chunks.map(bytes => Buffer.concat(bytes).toString("utf8")).join("\n")});
    });
    if (signal.aborted) cancel();
  });
}

export async function readCodexLogin(bin: string, cwd: string, env: Record<string,string>, signal: AbortSignal): Promise<LoginStatus> {
  try {
    const result = await run(bin, cwd, env, "status", signal);
    if (result.status === "runtime_missing") return "runtime_missing";
    if (result.status !== "exited" || signal.aborted) return "unavailable";
    const receipts = new Set(result.output.split(/\r?\n/u).map(line => line.trim().replace(/[.!]$/u, "").toLowerCase())
      .filter(line => line === "not logged in" || /^logged in (?:using|with) /u.test(line)));
    if (receipts.size !== 1) return "unavailable";
    const line = [...receipts][0];
    if (result.code === 1 && line === "not logged in") return "signed_out";
    if (result.code !== 0 || line === "not logged in") return "unavailable";
    return /^logged in (?:using|with) chatgpt$/u.test(line) ? "chatgpt" : "other";
  } catch { return "unavailable"; }
}

export async function launchBrowserLogin(bin: string, cwd: string, env: Record<string,string>, signal: AbortSignal): Promise<BrowserLogin> {
  try {
    const result = await run(bin, cwd, env, "browser", signal);
    if (result.status === "exited") return result.code === 0 ? "exited" : "failed";
    return result.status === "runtime_missing" ? "failed" : result.status;
  } catch { return signal.aborted ? "cancelled" : "failed"; }
}

function folder(input: string) {
  const path = realpathSync(input), st = statSync(path, {bigint: true});
  if (!st.isDirectory()) throw new Error("Codex directory unavailable");
  return {path, identity: `${st.dev}:${st.ino}`};
}
function targetHome(input: string, project: string) {
  const exists = !!lstatSync(input, {throwIfNoEntry: false});
  const entry = folder(exists ? input : dirname(input));
  const path = exists ? entry.path : join(entry.path, basename(input));
  ensurePreviewStore(project, path);
  // A missing leaf can be created only by the explicit browser action. Do
  // not follow a dangling link, choose a different home, or create ancestors.
  return {exists, path, identity: entry.identity};
}

export interface ImageLogin {
  status(signal: AbortSignal, current: Current): Promise<LoginStatus>;
  signIn(signal: AbortSignal, current: Current): Promise<BrowserLogin>;
}
export function openImageLogin(project: string, env: NodeJS.ProcessEnv): ImageLogin {
  const dir = folder(project), configured = codexHome(env), bin = bundledCodexBin();
  if (!statSync(bin).isFile()) throw new Error("Bundled Codex unavailable");
  let home = targetHome(configured, dir.path);
  const intact = () => {
    try {
      if (codexHome(env) !== configured) return false;
      const here = folder(project);
      if (here.path !== dir.path || here.identity !== dir.identity) return false;
      const actual = targetHome(configured, dir.path);
      return actual.path === home.path && actual.exists === home.exists && actual.identity === home.identity;
    } catch { return false; }
  };
  const allowed = (signal: AbortSignal, current: Current) => !signal.aborted && current() && intact();
  const scratch = async <T>(work: (cwd: string) => Promise<T>) => {
    const base = await realpath(tmpdir());
    if (within(dir.path, base)) throw new Error("No temporary directory outside the project");
    const cwd = await mkdtemp(join(base, "ss-image-login-"));
    try { return await work(cwd); }
    finally { await rmdir(cwd).catch(() => {}); }
  };
  const status = async (cwd: string, signal: AbortSignal, current: Current): Promise<LoginStatus> => {
    if (!allowed(signal, current)) return "unavailable";
    if (!home.exists) return "signed_out";
    const value = await readCodexLogin(bin, cwd, childEnv(home.path, env), signal);
    return allowed(signal, current) ? value : "unavailable";
  };
  return {
    async status(signal, current) {
      if (!allowed(signal, current)) return "unavailable";
      if (!home.exists) return "signed_out";
      try { return await scratch(cwd => status(cwd, signal, current)); }
      catch { return "unavailable"; }
    },
    async signIn(signal, current) {
      if (!allowed(signal, current)) return "not_started";
      try {
        return await scratch(async cwd => {
          // The menu can be left open while Codex connects elsewhere; never
          // replace observed credentials or turn a failed check into consent.
          if (await status(cwd, signal, current) !== "signed_out" || !allowed(signal, current)) return "not_started";
          if (!home.exists) {
            mkdirSync(home.path, {mode: 0o700});
            const next = targetHome(configured, dir.path);
            if (!next.exists || next.path !== home.path) return "not_started";
            home = next;
          }
          const desktop = childEnv(home.path, env);
          for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_CURRENT_DESKTOP"])
            if (env[key]) desktop[key] = env[key]!;
          if (!allowed(signal, current)) return "not_started";
          return launchBrowserLogin(bin, cwd, desktop, signal);
        });
      } catch { return signal.aborted ? "cancelled" : "failed"; }
    },
  };
}
