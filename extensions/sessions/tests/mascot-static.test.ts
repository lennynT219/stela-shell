import assert from "node:assert/strict";
import { test } from "node:test";
import { portraitSignatures, runPortraitFixture } from "./fixtures/portrait-signatures.ts";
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
  test(`Pi ${mode}: animated portrait, Panel and draft through ${scenario} and settlement`, {
    skip: !cli || process.platform !== "linux", timeout: 35_000,
  }, async () => {
    const stdout = await runPortraitFixture(new URL("./fixtures/mascot-static.py", import.meta.url),
      [process.execPath, cli!, mode, scenario], portraitSignatures(mode === "regular"), 30_000);
    assert.match(stdout, /Panel portrait and settlement verified/);
  });
}
