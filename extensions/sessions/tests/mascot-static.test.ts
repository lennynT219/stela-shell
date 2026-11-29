import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PANEL_BANDS, PANEL_PNG } from "../mascot-static-art.ts";

const pngs = [PANEL_PNG, ...PANEL_BANDS].map(data => Buffer.from(data, "base64"));

test("the Panel ships one still RGBA portrait and four one-row crops", () => {
  assert.equal(PANEL_BANDS.length, 4);
  for (const [i, png] of pngs.entries()) {
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.toString("ascii", 12, 16), "IHDR");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [144, i ? 36 : 144, 6]);
    for (let offset = 8; offset < png.length; offset += png.readUInt32BE(offset) + 12)
      assert.notEqual(png.toString("ascii", offset + 4, offset + 8), "acTL");
  }
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
for (const [mode, scenario] of [["fullscreen", "text"], ["regular", "text"], ["fullscreen", "tool-error"], ["fullscreen", "abort"]]) {
  test(`Pi ${mode}: static Luz de sonda portrait through ${scenario} and settlement`, {
    skip: !cli || process.platform !== "linux", timeout: 35_000,
  }, async () => {
    const { stdout } = await promisify(execFile)("python3", ["-B", fileURLToPath(new URL("./fixtures/mascot-static.py", import.meta.url)), process.execPath, cli!, mode, scenario], {
      timeout: 30_000, env: { ...process.env, SS_FIXTURE_PORTRAIT: JSON.stringify(pngs.map(p => createHash("sha256").update(p).digest("hex"))) },
    });
    assert.match(stdout, /Static portrait verified/);
  });
}
