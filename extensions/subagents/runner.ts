import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { executionTimeoutSeconds, type Assignment } from "./tasks.ts";
import { spawnManaged, type ManagedProcess } from "./processes.ts";

export const CHILD_MARKER = "STELA_SUBAGENT_CHILD";
export const CHILD_SCOPE = "STELA_SUBAGENT_SCOPE";
export const READY_ENTRY = "stela-helper-ready";
export const BLOCKED_ENTRY = "stela-helper-blocked";
export const READ_TOOLS = ["read", "grep", "find", "ls"] as const;
export const RESULT_BYTES = 8 * 1024;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_STREAM_BYTES = 16 * 1024 * 1024;

export interface Launch { command: string; prefix: string[]; resourceArgs: string[]; agentDir?: string }
export interface Scope { roots: Array<{ path: string; directory: boolean }>; tools: string[] }
export interface RunOptions {
  assignment: Assignment;
  cwd: string;
  model: string;
  thinking: string;
  scope: Scope;
  launch: Launch;
  trusted: boolean;
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  onAction?: (action: string) => void;
  /** Internal test seam: may shorten, never extend, the assignment's hard budget. */
  timeoutMs?: number;
  killGraceMs?: number;
}
export interface RunResult {
  status: "completed" | "failed" | "cancelled";
  output: string;
  error?: string;
  diagnostics: string;
  trace: string[];
  truncated: boolean;
}

function cleanText(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
}

export function boundedText(text: string, bytes: number): string {
  const clean = cleanText(text);
  if (Buffer.byteLength(clean) <= bytes) return clean;
  const suffix = "\n[Truncated; omitted text was not retained.]";
  let prefix = Buffer.from(clean).subarray(0, Math.max(0, bytes - Buffer.byteLength(suffix))).toString("utf8");
  while (Buffer.byteLength(prefix + suffix) > bytes) prefix = prefix.slice(0, -1);
  return prefix + suffix;
}

// Pi 1.10 rewrites leading @ and Unicode spaces; 1.11+ tries literal spellings first.
// Only authorize an existing first candidate, never a guessed alternative.
function readerTarget(path: string, cwd: string): string {
  if (!path || /^(?:@|~(?:[\\/]|$)|file:\/\/)/iu.test(path) || /[\u00a0\u2000-\u200a\u202f\u205f\u3000]/u.test(path) ||
      (process.platform === "win32" && (/^\/(?!\/)/u.test(path) || /^[a-z]:(?![\\/])/iu.test(path)))) {
    throw new Error("Use an explicit filesystem path without shorthand or special spaces; use ./@name for a literal @name.");
  }
  return realpathSync(resolve(cwd, path));
}

export function makeScope(references: string[], cwd: string, tools: string[]): Scope {
  if (!tools.length || tools.some((name) => !READ_TOOLS.includes(name as typeof READ_TOOLS[number]))) throw new Error("No supported, authorized read tools are available.");
  return {
    roots: [...new Set(references.map((path) => readerTarget(path, cwd)))]
      .map((path) => {
        const stat = statSync(path);
        if (!stat.isFile() && !stat.isDirectory()) throw new Error("References must be regular files or directories.");
        return { path, directory: stat.isDirectory() };
      }),
    tools: [...tools],
  };
}

export function pathInScope(path: string, cwd: string, scope: Scope): boolean {
  try {
    const target = readerTarget(path, cwd);
    return scope.roots.some((root) => {
      const rel = relative(root.path, target);
      return rel === "" || (root.directory && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
    });
  } catch { return false; }
}

function verifyAgentDir(path: string | undefined): string {
  try {
    if (path && isAbsolute(path) && resolve(path) === path && statSync(path).isDirectory()) return path;
  } catch { /* Fail closed without exposing the profile location. */ }
  throw new Error("Cannot verify the effective Pi profile; delegation was not started.");
}

/** Only native Pi launches are supported. Never silently fall back to another pi on PATH. */
export function resolveLaunch(argv = process.argv, execPath = process.execPath,
  effectiveAgentDir = process.env.PI_CODING_AGENT_DIR): Launch {
  const script = argv[1] && existsSync(argv[1]) ? realpathSync(argv[1]) : undefined;
  let prefix: string[];
  if (/^(node|bun)(\.exe)?$/i.test(basename(execPath))) {
    if (!script || !/[\\/]dist[\\/](bundle[\\/])?cli\.js$/.test(script)) throw new Error("Subagents require a native packaged Pi CLI launch; this SDK/bridge/source launcher is not supported.");
    const packageRoot = basename(dirname(script)) === "bundle" ? resolve(dirname(script), "../..") : resolve(dirname(script), "..");
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
    if (manifest.name !== "@earendil-works/pi-coding-agent") throw new Error("Cannot identify the parent Pi executable.");
    prefix = [script];
  } else {
    if (!/^pi(\.exe)?$/i.test(basename(execPath))) throw new Error("Unsupported Pi executable; no fallback was attempted.");
    prefix = [];
  }
  // Pi consumes --agent-dir before parsing other options and exports an absolute
  // PI_CODING_AGENT_DIR. Inherit the resolved directory, not the raw spelling
  // (which may be relative to a different cwd), and never fall back to another profile.
  const args = argv.slice(2);
  let agentDir: string | undefined;
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    if (args[i] !== "--agent-dir") continue;
    if (!args[i + 1] || args[i + 1].startsWith("-")) throw new Error("Missing parent option value: --agent-dir");
    agentDir ??= verifyAgentDir(effectiveAgentDir);
    args.splice(i, 2);
    i--;
  }
  const resourceArgs: string[] = [];
  const retainedValues = new Set(["-e", "--extension", "--system-prompt", "--append-system-prompt", "--skill", "--prompt-template", "--theme"]);
  const retainedFlags = new Set(["-ne", "--no-extensions", "-ns", "--no-skills", "-np", "--no-prompt-templates", "--no-themes", "-nc", "--no-context-files", "--no-mcp"]);
  const skippedValues = new Set(["--mode", "--provider", "--model", "--thinking", "--models", "--session", "--session-id", "--session-dir", "--fork", "-n", "--name", "-t", "--tools", "-xt", "--exclude-tools", "--tui-mode", "--use-theme", "--ss-tasks-concurrency"]);
  const skippedFlags = new Set(["-p", "--print", "-c", "--continue", "-r", "--resume", "--no-session", "-nt", "--no-tools", "-nbt", "--no-builtin-tools", "-a", "--approve", "-na", "--no-approve", "--offline", "--verbose"]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (retainedValues.has(arg) || skippedValues.has(arg)) {
      const value = args[++i];
      if (!value) throw new Error(`Missing parent option value: ${arg}`);
      if (retainedValues.has(arg)) {
        // Re-resolving remote -e sources could install or update packages. Do not do it.
        if (["-e", "--extension"].includes(arg) && !value.startsWith("builtin:") && !existsSync(value)) throw new Error("Child launch requires local explicit extension paths; remote package flags are not replayed.");
        resourceArgs.push(arg, value);
      }
    } else if (retainedFlags.has(arg)) resourceArgs.push(arg);
    else if (!skippedFlags.has(arg) && arg.startsWith("-")) {
      throw new Error(`Cannot safely inherit parent option ${arg}; delegation was not started.`);
    }
  }
  return { command: execPath, prefix, resourceArgs, ...(agentDir ? { agentDir } : {}) };
}

export function childArguments(options: RunOptions): string[] {
  return [
    ...options.launch.prefix, ...options.launch.resourceArgs,
    "--offline", "--mode", "json", "--print", "--no-session", "--no-mcp", "--tools", options.scope.tools.join(","),
    options.trusted ? "--approve" : "--no-approve",
    "--extension", fileURLToPath(new URL("./index.ts", import.meta.url)),
    "--append-system-prompt", fileURLToPath(new URL("./assets/helper.md", import.meta.url)),
    "--model", options.model, "--thinking", options.thinking,
  ];
}

/** One-shot JSON process; no session transcripts, whole-conversation copies, or model-side polling. */
export async function runChild(options: RunOptions): Promise<RunResult> {
  const result: RunResult = { status: "failed", output: "", diagnostics: "", trace: [], truncated: false };
  if (options.signal.aborted) return { ...result, status: "cancelled", error: "Cancelled before launch." };
  let timeoutMs: number;
  try {
    const budgetMs = executionTimeoutSeconds(options.assignment.timeout_seconds) * 1000;
    timeoutMs = options.timeoutMs ?? budgetMs;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > budgetMs) {
      throw new Error("Invalid execution timeout: it must be a positive integer no greater than the assignment budget in milliseconds.");
    }
  } catch (error) {
    return { ...result, error: error instanceof Error ? error.message : "Invalid execution budget." };
  }
  return new Promise((resolveResult) => {
    let managed: ManagedProcess;
    let child: ManagedProcess["child"];
    let ready = false;
    let settled = false;
    let stopReason: string | undefined;
    let hasFinalAnswer = false;
    let streaming = false;
    let streamCapped = false;
    let streamBytes = 0;
    const streamBlocks = new Map<number, string>();
    let completed = false;
    let stopping = false;
    let reason: string | undefined;
    let buffer = "";
    let totalBytes = 0;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let shutdownDeadline: ReturnType<typeof setTimeout> | undefined;
    const kill = (force: boolean) => {
      if (!managed) return;
      try {
        if (force) managed.forceTerminate();
        else managed.terminate();
      } catch (error) {
        result.diagnostics = boundedText(`${result.diagnostics}\nCould not terminate child: ${String(error)}`, 2048);
      }
    };
    const stop = (message: string) => {
      reason ??= message;
      if (stopping || completed) return;
      stopping = true;
      kill(false);
      killTimer = setTimeout(() => kill(true), options.killGraceMs ?? 1000);
    };
    const abort = () => stop("Cancelled by the parent.");
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (completed) return;
      completed = true;
      clearTimeout(deadline); clearTimeout(killTimer); clearTimeout(shutdownDeadline);
      options.signal.removeEventListener("abort", abort);
      if (options.signal.aborted) result.status = "cancelled";
      else if (reason || code !== 0 || signal || !ready || !settled || !hasFinalAnswer) result.status = "failed";
      else result.status = "completed";
      if (result.status !== "completed") result.error = boundedText(reason ?? (signal ? `Child terminated by ${signal}.` : code !== 0 ? `Child exited with code ${code}.` : !ready ? "Child read-only guard did not initialize." : !settled ? "Child exited without agent_settled." : `Incomplete child response (${stopReason ?? "no assistant output"}); a nonempty final answer is required.`), 1024);
      resolveResult(result);
    };
    const retainPublicText = (output: string): boolean => {
      const clean = cleanText(output);
      // A generated truncation notice is not assistant evidence. Validate the
      // public text first so blank/control-only finals preserve earlier partials.
      if (!clean.trim()) return false;
      result.output = boundedText(clean, RESULT_BYTES);
      result.truncated = Buffer.byteLength(clean) > RESULT_BYTES;
      return true;
    };
    const resetStream = (active: boolean) => {
      streaming = active;
      streamCapped = false;
      streamBytes = 0;
      streamBlocks.clear();
    };
    const frame = (line: string) => {
      if (!line.trim() || stopping) return;
      let event: any;
      try { event = JSON.parse(line); } catch { stop("Malformed child JSON stream."); return; }
      if (!event || typeof event.type !== "string") { stop("Invalid child event."); return; }
      if (event.type === "entry_appended" && event.entry?.customType === READY_ENTRY) ready = true;
      if (event.type === "entry_appended" && event.entry?.customType === BLOCKED_ENTRY) stop("Child attempted a disallowed operation or exceeded its work budget.");
      if (event.type === "agent_start") {
        settled = false;
        hasFinalAnswer = false;
        stopReason = undefined;
        resetStream(false);
        if (!ready) stop("Child started without the read-only guard.");
      }
      if (event.type === "message_start" && event.message?.role === "assistant") {
        hasFinalAnswer = false;
        resetStream(true);
      }
      if (event.type === "message_update" && streaming && !streamCapped) {
        // JSON mode sends deltas, not the SDK's cumulative message snapshots.
        // Store only public text blocks; never buffer thinking or tool-call arguments.
        const update = event.assistantMessageEvent;
        const index = update?.contentIndex;
        if (Number.isSafeInteger(index) && index >= 0 && ["text_delta", "text_end"].includes(update.type)) {
          const incoming = update.type === "text_delta" ? update.delta : update.content;
          if (typeof incoming === "string") {
            const previous = streamBlocks.get(index) ?? "";
            const next = update.type === "text_delta" ? previous + incoming : incoming;
            // Four extra bytes allow one complete UTF-8 code point past the output cap,
            // so boundedText can mark truncation without retaining an unbounded stream.
            const available = RESULT_BYTES + 4 - (streamBytes - Buffer.byteLength(previous));
            const prefix = new TextDecoder().decode(Buffer.from(next).subarray(0, available), { stream: true });
            if (prefix) streamBlocks.set(index, prefix); else streamBlocks.delete(index);
            streamBytes += Buffer.byteLength(prefix) - Buffer.byteLength(previous);
            const text = [...streamBlocks].sort(([a], [b]) => a - b).map(([, block]) => block).join("\n");
            const retained = retainPublicText(text);
            streamCapped = streamBytes > RESULT_BYTES || Buffer.byteLength(text) > RESULT_BYTES || Buffer.byteLength(next) > available;
            if (streamCapped && retained) result.truncated = true;
          }
        }
      }
      if (event.type === "tool_execution_start") {
        if (!options.scope.tools.includes(event.toolName)) { stop("Unexpected child tool execution."); return; }
        const detail = typeof event.args?.path === "string" ? ` ${event.args.path}` : "";
        if (ready && options.onAction) {
          const verb = ({read:"Leer", ls:"Listar", find:"Buscar archivos", grep:"Buscar texto"} as Record<string,string>)[event.toolName];
          // Display only the reader name and basename, never command arguments, search expressions or output.
          const leaf = typeof event.args?.path === "string" ? basename(event.args.path) : "";
          try { options.onAction(boundedText(`${verb}${leaf ? ` · ${leaf}` : ""}`, 220)); } catch { /* Display is optional. */ }
        }
        const ranges = event.toolName === "read" ? ["offset", "limit"]
          .filter((key) => Number.isSafeInteger(event.args?.[key]))
          .map((key) => ` ${key}=${event.args[key]}`).join("") : "";
        if (result.trace.length < 32) result.trace.push(`${boundedText(`${event.toolName}${detail}`, 256 - Buffer.byteLength(ranges))}${ranges}`);
      }
      if (event.type === "message_end" && event.message?.role === "assistant") {
        const message = event.message;
        stopReason = message.stopReason;
        // Retain only already emitted public text, never thinking or tool-call payloads.
        // Empty/tool-only messages cannot erase a partial, nor make it a valid final answer.
        const output = Array.isArray(message.content) ? message.content.filter((part: any) => part?.type === "text" && typeof part.text === "string").map((part: any) => part.text).join("\n") : "";
        const hasText = retainPublicText(output);
        hasFinalAnswer = stopReason === "stop" && hasText;
        resetStream(false);
        if (typeof message.errorMessage === "string") result.diagnostics = boundedText(message.errorMessage, 2048);
      }
      if (event.type === "agent_settled") {
        settled = true;
        if (event.aborted) reason ??= "Child run was aborted.";
        // The run is done; do not let extension shutdown hang indefinitely.
        shutdownDeadline ??= setTimeout(() => stop("Child did not exit after settlement."), 5000);
      }
    };
    try {
      const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env), [CHILD_MARKER]: "1", [CHILD_SCOPE]: JSON.stringify(options.scope), PI_OFFLINE: "1" };
      if (options.launch.agentDir) env.PI_CODING_AGENT_DIR = verifyAgentDir(options.launch.agentDir);
      managed = spawnManaged(options.launch.command, childArguments(options), { cwd: options.cwd, env });
      child = managed.child;
    } catch (error) {
      reason = `Could not spawn child: ${String(error)}`;
      finish(null, null);
      return;
    }
    child.stdout!.setEncoding("utf8");
    child.stderr!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      if (stopping) return;
      totalBytes += Buffer.byteLength(chunk);
      if (totalBytes > MAX_STREAM_BYTES) { stop("Child stream exceeded 16 MiB."); return; }
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(line) > MAX_FRAME_BYTES) { stop("Child JSON frame exceeded 1 MiB."); return; }
        frame(line);
      }
      if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES) stop("Child JSON frame exceeded 1 MiB.");
    });
    child.stderr!.on("data", (chunk: string) => { result.diagnostics = boundedText(result.diagnostics + chunk, 2048); });
    child.on("error", (error) => { reason ??= `Could not run child: ${error.message}`; });
    child.on("close", (code, signal) => {
      try { managed.cleanup(); }
      catch (error) { reason ??= `Could not clean up child processes: ${String(error)}`; }
      if (buffer.trim() && !stopping) reason ??= "Unterminated child JSON record.";
      finish(code, signal);
    });
    child.stdin!.on("error", (error) => stop(`Could not send assignment: ${error.message}`));
    // Piped input avoids command-line prompt interpolation and temporary prompt files.
    child.stdin!.end(`Resolve this bounded assignment. Its references are the only authorized read surfaces.\nExecution budget: ${timeoutMs / 1000} seconds (hard deadline; no automatic extension).\n${JSON.stringify(options.assignment)}\n`);
    options.signal.addEventListener("abort", abort, { once: true });
    deadline = setTimeout(() => stop(`Child exceeded its ${timeoutMs / 1000}-second execution deadline; no retry was started.`), timeoutMs);
    if (options.signal.aborted) abort();
  });
}
