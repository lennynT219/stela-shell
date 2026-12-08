import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { footerPlain } from "../footer-meter.ts";
import { layoutUsageFooter, registerUsageFooter } from "../usage-footer.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const asciiClip = (s: string, n: number, mark = "…") => s.length <= n ? s : s.slice(0, n - 1) + mark;
const count = (s: string) => s.length;

test("the footer groups telemetry and abbreviates the model before effort or speed", () => {
  const model = "modelo-con-un-nombre-largo";
  const footer = (width: number, effort?: string, speed?: string) =>
    footerPlain(layoutUsageFooter({context:38,cost:"US$0.42",model,effort,speed}, {width,cells:count,truncate:asciiClip}));
  assert.equal(footer(84, "high", "fast"), `Ctx ▬▬▬───── 38% · US$0.42  │  ${model} · high · fast`);
  // With the four-cell meter and compact separators, five cells remain for the model.
  assert.equal(footer(38, "high", "fast"), "Ctx ▬▬── 38%·US$0.42 │ mode…·high·fast");
  assert.equal(footer(38, "xhigh", "ultrafast"), "Ctx 38%·US$0.42 │ mod…·xhigh·ultrafast");
  assert.equal(footer(38), "Ctx ▬▬── 38% · US$0.42 │ modelo-con-u…");
  for (let width = 0; width <= 84; width++) {
    assert.ok(footer(width, "xhigh", "ultrafast").length <= width, `exceeds ${width} cells`);
  }
});

test("the live footer totals session usage apart from context and refreshes for leaf, model and session changes", () => {
  const usage = (total: number) => ({cost: {total}});
  let entries = [
    {type:"usage", usage:usage(.08)},
    {type:"message", message:{role:"assistant", usage:usage(.12)}},
    {type:"message", message:{role:"toolResult", usage:usage(.05)}},
    {type:"compaction", usage:usage(.10)},
    {type:"branch_summary", usage:usage(.07)},
    {type:"message", message:{role:"user", usage:usage(99)}},
    {type:"tool_result", usage:usage(99)},
  ];
  let context: number | null = 38, level: string | undefined = "high";
  let reasoning = true, speed: string | undefined = "fast", id = "example-model", leaf = "one", session = "session", reads = 0;
  let render!: (width: number) => readonly string[];
  const ctx = {mode: "tui", sessionManager: {
    getSessionId: () => session, getLeafId: () => leaf,
    getEntries() { reads++; return entries; },
  }, getContextUsage: () => ({percent: context}), get model() { return {id, reasoning}; },
  get thinkingLevel() { return level; }, ui: {setFooter(factory: Function) { render = factory({}, {fg: (_: string,s: string) => s}).render; }}};
  registerUsageFooter({on: (_: string, handler: Function) => handler({},ctx)} as unknown as ExtensionAPI, asciiClip, () => speed);
  assert.deepEqual(render(84), ["Ctx ▬▬▬───── 38% · US$0.42  │  example-model · high · fast"]);
  render(84);
  level = "off"; speed = undefined;
  assert.deepEqual(render(84), ["Ctx ▬▬▬───── 38% · US$0.42  │  example-model · off"]);
  assert.equal(reads, 1, "redraws, effort and speed do not rescan session cost");
  context = null; leaf = "compaction"; level = undefined;
  assert.deepEqual(render(84), ["Ctx — · US$0.42  │  example-model · —"]);
  assert.equal(reads, 2);
  id = "another-model"; reasoning = false;
  assert.deepEqual(render(84), ["Ctx — · US$0.42  │  another-model"]);
  assert.equal(reads, 3);

  id = "long-model-name-for-small-terminals"; reasoning = true; level = "high";
  assert.match(render(38)[0], /^Ctx — · US\$0\.42 │ long-model[a-z-]*… · high$/u);
  level = undefined;
  assert.match(render(38)[0], /^Ctx — · US\$0\.42 │ long-model[a-z-]*… · —$/u);
  assert.equal(reads, 4);

  // The next session may reuse the same leaf and model, but not the previous cost.
  session = "second-session"; entries = [{type:"usage", usage:usage(NaN)}];
  assert.deepEqual(render(84), ["Ctx — · —  │  long-model-name-for-small-terminals · —"]);
  assert.equal(reads, 5);
});

test("Pi measures narrow footer IDs in terminal cells rather than UTF-16 units", {skip: !cli}, async () => {
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const line = footerPlain(layoutUsageFooter({context:38,cost:"US$0.42",model:"模型モデル長い識別子",effort:"high",speed:"fast"},
    {width:38,cells:ui.visibleWidth,truncate:ui.truncateToWidth}));
  assert.equal(ui.visibleWidth(line), 38);
  assert.equal(line, "Ctx ▬▬── 38%·US$0.42 │ 模型…·high·fast");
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
