import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("Pi soft-wraps the draft, keeps the full-size portrait and navigates the wrapped text", {
  skip: !cli || process.platform !== "linux", timeout: 45_000,
}, async () => {
  const fixture = fileURLToPath(new URL("./fixtures/mascot-wrap.py", import.meta.url));
  const { stdout } = await promisify(execFile)("python3", ["-B", fixture, process.execPath, cli!], { timeout: 40_000 });
  assert.match(stdout, /Verified soft wrap and fixed portrait in both layouts/);
});
