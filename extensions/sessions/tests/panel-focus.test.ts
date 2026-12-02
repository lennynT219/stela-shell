import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("Linux Pi Panel: Alt+A preserves editor focus alongside the chat; Alt+O and Esc navigate it explicitly", {
  skip: !cli || process.platform !== "linux", timeout: 35_000,
}, () => {
  const fixture = fileURLToPath(new URL("./fixtures/panel-focus.py", import.meta.url));
  const run = spawnSync("python3", ["-B", fixture, process.execPath, cli!], {encoding:"utf8", timeout:30_000});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  for (const shape of ["fullscreen/120", "regular/120", "fullscreen/38"]) {
    assert.ok(run.stdout.includes(`${shape}: focus and draft verified`), run.stdout);
  }
});
