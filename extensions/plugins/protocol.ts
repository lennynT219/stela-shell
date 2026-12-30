import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawnManaged } from "../subagents/processes.ts";
import { check, object, parse, plain, PluginError } from "./package.ts";

interface Target {
  root: string;
  entry: string;
  projectDir: string;
  dataDir: string;
  config: Record<string, unknown>;
}
export interface Invocation {
  kind: "tool" | "command";
  name: string;
  args: unknown;
  mode: "query" | "review";
}
const unknown = "No se confirmó el resultado del plugin. Comprueba el estado antes de repetir la operación.";

// One bounded process per phase. No shell, user-supplied argv, inherited credentials or Pi API.
function exchange(target: Target, request: object, signal: AbortSignal): Promise<unknown> {
  const { root, entry, ...context } = target;
  const input = JSON.stringify({ api: 1, ...context, ...request }) + "\n";
  check(Buffer.byteLength(input) <= 64 * 1024, "Petición de plugin demasiado grande.");
  const file = join(root, entry), js = entry.endsWith(".mjs");
  const env: NodeJS.ProcessEnv = { BUN_BE_BUN: "1" };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  signal.throwIfAborted();
  const managed = spawnManaged(js ? process.execPath : file, js ? [file] : [], { cwd: root, env });
  const { child } = managed;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0, done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", cancel);
      clearTimeout(timer);
      if (!ok) {
        try { managed.forceTerminate(); } catch { /* A failed stop is not proof of rollback. */ }
        reject(new PluginError(unknown));
        return;
      }
      try { resolve(parse(Buffer.concat(chunks))); } catch { reject(new PluginError(unknown)); }
    };
    const cancel = () => finish(false);
    const timer = setTimeout(cancel, 30_000);
    child.on("error", cancel);
    child.stdin.on("error", cancel);
    child.stdout.on("error", cancel);
    child.stderr.on("error", cancel);
    child.stderr.resume();
    child.stdout.on("data", (bytes: Buffer) => {
      if (done) return;
      size += bytes.length;
      if (size > 64 * 1024) cancel(); else chunks.push(bytes);
    });
    child.once("close", code => finish(code === 0 && !signal.aborted));
    signal.addEventListener("abort", cancel, { once: true });
    child.stdin.end(input);
  });
}

function message(value: unknown, max: number): value is string {
  return typeof value === "string" && plain(value.replace(/[\n\t]/gu, " "), max);
}

/** Only the manager adds phase and token. No argument or plugin output stands in for a UI choice. */
export async function invoke(call: Invocation, current: () => Target, ctx: ExtensionContext, signal: AbortSignal) {
  const request = { kind: call.kind, name: call.name, args: call.args, requestId: randomUUID() };
  const review = call.mode === "review";
  let reply = await exchange(current(), { ...request, phase: review ? "preview" : "query" }, signal);
  signal.throwIfAborted();
  current();
  if (review && object(reply) && reply.type === "review") {
    check(message(reply.summary, 1200) && plain(reply.token, 512), unknown);
    const answer = await ctx.ui.select(`Autorizar una operación · ${call.name}\n${reply.summary}`, ["Cancelar", "Aplicar una vez"], { signal, blockedKind: "permission" });
    signal.throwIfAborted();
    check(answer === "Aplicar una vez", "Operación cancelada. No se solicitó aplicar el cambio.");
    reply = await exchange(current(), { ...request, phase: "apply", token: reply.token }, signal);
    signal.throwIfAborted();
    current();
  } else if (review && call.kind === "tool") {
    check(object(reply) && reply.type === "error", unknown);
  }
  check(object(reply) && (reply.type === "result" || reply.type === "error") && message(reply.text, 32_768), unknown);
  return { text: reply.text, failed: reply.type === "error" };
}
