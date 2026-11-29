import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { PANEL_BANDS, PANEL_PNG } from "../mascot-static-art.ts";

test("authoring: the 144 px portrait and its four crops match the still SVG", t => {
  const script = fileURLToPath(new URL("./fixtures/mascot-artwork.py", import.meta.url));
  const run = spawnSync("python3", ["-B", script], { input: JSON.stringify([PANEL_PNG, ...PANEL_BANDS]), encoding: "utf8", timeout: 15_000 });
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return t.skip("Python 3 not installed");
  assert.ifError(run.error);
  if (run.status === 77) return t.skip(run.stderr.trim());
  assert.equal(run.status, 0, run.stderr);
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("Pi presents the large sprite only in a free corner, with the same draft and footer rows", {
  skip: !cli || process.platform !== "linux", timeout: 45_000,
}, async () => {
  const { stdout } = await promisify(execFile)("python3", ["-B", fileURLToPath(new URL("./fixtures/mascot-size.py", import.meta.url)), process.execPath, cli!], { timeout: 40_000 });
  assert.match(stdout, /Both layouts verified/);
});
