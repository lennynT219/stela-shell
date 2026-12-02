import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const brain = process.env.SS_TEST_BRAIN_PRINCIPAL_EXE;

test("Linux Pi Panel: first open reads the exact Project title once; no fallback, no access if denied", {
  skip: !cli || !brain || process.platform !== "linux", timeout: 45_000,
}, () => {
  const fixture = fileURLToPath(new URL("./fixtures/panel-principal.py", import.meta.url));
  const run = spawnSync("python3", ["-B", fixture, process.execPath, cli!, brain!], { encoding: "utf8", timeout: 40_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /bound: 38 columns, one scoped read at most/);
});
