import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const probe = `import shutil, sys

def missing(reason):
    print(reason, file=sys.stderr)
    sys.exit(77)

try:
    from PIL import Image
except ModuleNotFoundError as error:
    if error.name != 'PIL':
        raise
    missing('Pillow is not installed in this Python')
if not hasattr(Image, 'Resampling'):
    missing('Pillow with Image.Resampling is required')
try:
    Image.new('RGBA', (1, 1)).getbbox(alpha_only=False)
except TypeError:
    missing('Pillow with alpha_only support in getbbox is required')
if not shutil.which('rsvg-convert'):
    missing('rsvg-convert is not on PATH')
`;

function python(): string | undefined {
  const explicit = process.env.SS_TEST_PYTHON;
  if (explicit !== undefined) {
    if (!isAbsolute(explicit)) throw new Error("SS_TEST_PYTHON must be an absolute Python 3 executable path");
    return explicit;
  }
  if (process.platform !== "win32") return "python3";
  // Do not start the Microsoft Store launch aliases while looking for Python.
  for (const name of ["python3.exe", "python.exe"]) for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/u, "$1");
    if (!isAbsolute(dir) || /[\\/]Microsoft[\\/]WindowsApps[\\/]*$/iu.test(dir)) continue;
    const candidate = join(dir, name);
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
}

function unavailable(t: TestContext, reason: string): undefined {
  if (process.env.SS_REQUIRE_ART === "1") throw new Error(`SVG oracle prerequisite missing: ${reason}`);
  t.skip(reason);
}

/** Optional authoring dependencies are classified only before the oracle starts. Any later failure fails the test. */
export async function svgOracle(t: TestContext, script: URL, source: Iterable<string>, timeout: number): Promise<string | undefined> {
  const command = python();
  if (!command) return unavailable(t, "Python 3 executable not found on PATH (Microsoft Store aliases ignored)");
  const ready = spawnSync(command, ["-B", "-c", probe], { encoding: "utf8", timeout: 5_000, windowsHide: true });
  if ((ready.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" && process.env.SS_TEST_PYTHON === undefined) {
    return unavailable(t, "Python 3 executable not found on PATH");
  }
  if (ready.error) throw ready.error;
  if (ready.status === 77) return unavailable(t, ready.stderr.trim());
  if (ready.status !== 0) throw new Error(`SVG oracle preflight failed (${ready.status ?? ready.signal}): ${ready.stderr.trim()}`);

  const child = spawn(command, ["-B", fileURLToPath(script)], { timeout, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.setEncoding("utf8").on("data", (s: string) => { out = (out + s).slice(-8_192); });
  child.stderr.setEncoding("utf8").on("data", (s: string) => { err = (err + s).slice(-32_768); });
  const [closed, sent] = await Promise.allSettled([once(child, "close"), pipeline(Readable.from(source), child.stdin)]);
  if (closed.status === "rejected") throw closed.reason;
  const [code, signal] = closed.value;
  if (code !== 0) throw new Error(`SVG oracle failed (${code ?? signal}): ${err.replace(/[a-zA-Z0-9+/=]{170,}/gu, "[PNG]")}`);
  if (sent.status === "rejected") throw sent.reason;
  return out;
}
