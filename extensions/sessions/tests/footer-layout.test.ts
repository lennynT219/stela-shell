import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatUsageLine, registerUsageFooter } from "../usage-footer.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const asciiClip = (s: string, n: number, mark = "…") => s.length <= n ? s : s.slice(0, n - 1) + mark;
const count = (s: string) => s.length;

test("the footer groups telemetry and abbreviates the model before effort or speed", () => {
  const model = "modelo-con-un-nombre-largo";
  const footer = (w: number, modes = ["high", "fast"]) => formatUsageLine("Ctx 38%", "US$0.42", model, modes, w, count, asciiClip);
  assert.equal(footer(84), `Ctx 38% · US$0.42  │  ${model} · high · fast`);
  // 17 counter cells + 3 for the divider + 10 for ·high·fast = 30 of 38.
  assert.equal(footer(38), "Ctx 38% · US$0.42 │ modelo-…·high·fast");
  assert.equal(footer(38, ["xhigh", "ultrafast"]), "Ctx 38%·US$0.42 │ mod…·xhigh·ultrafast");
  assert.equal(footer(38, []), "Ctx 38% · US$0.42 │ modelo-con-un-nom…");
  for (let width = 0; width <= 84; width++) {
    assert.ok(footer(width, ["xhigh", "ultrafast"]).length <= width);
  }
});

test("the live footer keeps independent context and session cost and displays effective mode changes", () => {
  let context: number | undefined = 38, level: string | undefined = "high";
  let reasoning = true, speed: string | undefined = "fast", id = "example-model", leaf = "one", reads = 0;
  let render!: (width: number) => readonly string[];
  const ctx = {mode: "tui", sessionManager: {
    getSessionId: () => "session", getLeafId: () => leaf,
    getEntries() { reads++; return [{type:"usage", usage:{cost:{total:.08}}},
      {type:"message", message:{role:"assistant", usage:{cost:{total:.34}}}}]; },
  }, getContextUsage: () => ({percent: context}), get model() { return {id, reasoning}; },
  get thinkingLevel() { return level; }, ui: {setFooter(factory: Function) { render = factory({}, {fg: (_: string,s: string) => s}).render; }}};
  registerUsageFooter({on: (_: string, handler: Function) => handler({},ctx)} as unknown as ExtensionAPI, asciiClip, () => speed);
  assert.deepEqual(render(84), ["Ctx 38% · US$0.42  │  example-model · high · fast"]);
  level = "off"; speed = undefined;
  assert.deepEqual(render(84), ["Ctx 38% · US$0.42  │  example-model · off"]);
  assert.equal(reads, 1, "effort and speed do not change the session cost source");
  context = undefined; leaf = "next"; level = undefined;
  assert.deepEqual(render(84), ["Ctx — · US$0.42  │  example-model · —"]);
  id = "another-model"; reasoning = false;
  assert.deepEqual(render(84), ["Ctx — · US$0.42  │  another-model"]);
  assert.equal(reads, 3);
});

test("Pi measures narrow footer IDs in terminal cells rather than UTF-16 units", {skip: !cli}, async () => {
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const line = formatUsageLine("Ctx 38%", "US$0.42", "模型モデル長い識別子", ["high","fast"], 38,
    ui.visibleWidth, ui.truncateToWidth);
  assert.equal(ui.visibleWidth(line), 37);
  assert.equal(line, "Ctx 38% · US$0.42 │ 模型モ…·high·fast");
});

test("Pi TUI: the grouped footer stays by Stela when it fits and moves one row below at 38 columns", {
  skip: !cli || process.platform !== "linux", timeout: 25_000,
}, () => {
  const path = fileURLToPath(new URL("./fixtures/footer-layout.py", import.meta.url));
  const run = spawnSync("python3", ["-B", path, process.execPath, cli!], {encoding:"utf8", timeout:20_000});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /verified 84\/38 columns/);
});
