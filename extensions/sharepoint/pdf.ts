import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PilotError, record } from "./client.ts";

export const MAX_PDF = 12 * 1024 * 1024;
export type Position = [number, number];
type Page = { page: number; text: string };
type Fragment = { total: number; pages: Page[]; next?: Position };
export type PdfReader = (data: Buffer, start: Position, signal: AbortSignal) => Promise<Fragment>;
const failed = () => new PilotError("EXTRACTION_FAILED: no se pudo extraer texto fiable del PDF dentro de los límites.");

// Only accept a bounded, sequential page list; never forward worker diagnostics or arbitrary fields.
function decode(output: Buffer, [first, offset]: Position): Fragment {
  let value;
  try { value = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(output))); }
  catch { throw failed(); }
  if (value.error === "protected") throw new PilotError("POLICY_BLOCKED: no se leen PDF cifrados o protegidos.");
  if (value.error === "limit") throw new PilotError("TOO_LARGE: el PDF supera los límites de páginas o texto.");
  if (value.error === "unavailable") throw new PilotError("El entorno no permite la extracción restringida de PDF.");
  const { total, pages, next } = value;
  if (typeof total !== "number" || !Number.isInteger(total) || total < first || total > 2000 ||
      !Array.isArray(pages) || !pages.length || pages.length > 12 || first + pages.length - 1 > total) throw failed();
  let remaining = 12000;
  const items = pages.map((raw, i) => {
    const { page, text } = record(raw);
    if (page !== first + i || typeof text !== "string" || (remaining -= Buffer.byteLength(text)) < 0) throw failed();
    return { page: first + i, text };
  });
  const last = items.at(-1)!;
  if (next === undefined) {
    if (last.page !== total) throw failed();
    return { total, pages: items };
  }
  if (!Array.isArray(next) || next.length !== 2 || next[0] > total ||
      !(next[0] === last.page + 1 && next[1] === 0 || next[0] === last.page && last.text.length > 0 &&
        next[1] === last.text.length + (last.page === first ? offset : 0))) throw failed();
  return { total, pages: items, next: [next[0], next[1]] };
}

/** Resolve at connection time; no native canvas, persistent worker, profile, network or disk output. */
export function localPdfReader(): PdfReader | undefined {
  if (!process.allowedNodeEnvironmentFlags.has("--allow-net")) return undefined;
  let worker: string, library: string, parser: string;
  try {
    worker = realpathSync(fileURLToPath(new URL("./pdf-extract.mjs", import.meta.url)));
    const resolve = createRequire(worker).resolve;
    library = realpathSync(resolve("pdfjs-dist/build/pdf.mjs"));
    parser = realpathSync(resolve("pdfjs-dist/build/pdf.worker.mjs"));
    if ([worker, library, parser].some(path => /[*?,]/u.test(path))) return undefined;
  } catch { return undefined; }
  return async (data, start, signal) => {
    signal.throwIfAborted();
    if (data.length > MAX_PDF || !data.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw failed();
    const output = await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(process.execPath, ["--permission", "--max-old-space-size=128", "--disallow-code-generation-from-strings",
        ...[worker, library, parser].map(path => `--allow-fs-read=${path}`), worker, library, String(start[0]), String(start[1])],
      { cwd: dirname(worker), env: {}, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      let stopped = false, size = 0;
      const chunks: Buffer[] = [];
      const stop = () => { stopped = true; if (!child.killed) child.kill("SIGKILL"); };
      const timer = setTimeout(stop, 8000);
      signal.addEventListener("abort", stop, { once: true });
      child.on("error", () => { stopped = true; });
      child.stdin.on("error", stop);
      child.stdout.on("error", stop);
      child.stdout.on("data", (chunk: Buffer) => {
        if ((size += chunk.length) > 32768) stop();
        else chunks.push(chunk);
      });
      child.once("close", code => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        if (signal.aborted) reject(signal.reason);
        else if (stopped || code !== 0) reject(failed());
        else resolve(Buffer.concat(chunks));
      });
      child.stdin.end(data);
    });
    signal.throwIfAborted();
    return decode(output, start);
  };
}
