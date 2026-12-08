import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { PANEL_BANDS, PANEL_PNG } from "../mascot-static-art.ts";
import { svgOracle } from "./fixtures/svg-oracle.ts";

test("authoring: the 144 px portrait and its four crops match the still SVG", { timeout: 25_000 }, async t => {
  await svgOracle(t, new URL("./fixtures/mascot-artwork.py", import.meta.url), [JSON.stringify([PANEL_PNG, ...PANEL_BANDS])], 15_000);
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("Pi keeps the large portrait aligned with the footer as long draft lines wrap beside it", {
  skip: !cli || process.platform !== "linux", timeout: 45_000,
}, async () => {
  const { stdout } = await promisify(execFile)("python3", ["-B", fileURLToPath(new URL("./fixtures/mascot-size.py", import.meta.url)), process.execPath, cli!], { timeout: 40_000 });
  assert.match(stdout, /Both layouts verified/);
});
