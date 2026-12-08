import assert from "node:assert/strict";
import { test } from "node:test";
import { portraitSignatures, runPortraitFixture } from "./fixtures/portrait-signatures.ts";
import { svgOracle } from "./fixtures/svg-oracle.ts";
import { TOOLS, type Tool } from "../../blocks/families.ts";
import { ToolFaces, observeToolFaces } from "../mascot-tool-calls.ts";
import { PANEL_BANDS, PANEL_PNG } from "../mascot-static-art.ts";
import { TOOL_TILES } from "../mascot-tool-art.ts";

const call = (toolCallId: string, toolName: string, parentToolCallId?: string) => ({ toolCallId, toolName, parentToolCallId });

test("exactly the atlas tools have a face; an unrecognized call never borrows another icon", () => {
  assert.equal(Object.keys(TOOLS).length, 23);
  assert.deepEqual(Object.keys(TOOL_TILES).sort(), Object.keys(TOOLS).sort());
  const faces = new ToolFaces();
  for (const name of Object.keys(TOOLS)) {
    const e = call("one", name); faces.start(e); assert.equal(faces.visible, name);
    faces.end(e); assert.equal(faces.visible, name);
  }
  const unknown = call("a", "other"), known = call("b", "write");
  faces.start(unknown); assert.equal(faces.visible, undefined);
  faces.start(known); assert.equal(faces.visible, "write");
  faces.end(unknown); assert.equal(faces.visible, "write");
});

test("only a mounted TUI session owns faces; cleanup and navigation don't replay old cards", () => {
  const handlers = new Map<string, (e: any, ctx: any) => unknown>();
  const mount = observeToolFaces({ on(k: string, fn: any) { handlers.set(k, fn); } } as never);
  assert(!handlers.has("tool_call") && !handlers.has("tool_result"));
  let id = "a", paints = 0;
  const ctx = { mode: "tui", sessionManager: { getSessionId: () => id } };
  const notify = () => { paints++; }, one = call("one", "edit"), two = call("two", "write");
  const emit = (k: string, e: object, c = ctx) => { assert.equal(handlers.get(k)!(e, c), undefined); };
  const f = mount(ctx as never, notify);
  emit("tool_execution_start", one, { ...ctx, mode: "rpc" }); assert.equal(paints, 0);
  emit("tool_execution_start", one); emit("tool_execution_start", two); assert.equal(paints, 2);
  assert.equal(f.visible, "write");
  emit("tool_execution_end", two); assert.equal(paints, 2); assert.equal(f.visible, "write");
  emit("session_tree", {}); assert.equal(f.visible, undefined); assert.equal(paints, 3);
  emit("tool_execution_start", one); emit("agent_settled", { aborted: true }); assert.equal(f.visible, undefined);
  id = "b"; emit("tool_execution_start", two); assert.equal(f.visible, undefined);
  emit("session_start", {}); const fresh = mount(ctx as never, notify);
  emit("tool_execution_start", two); emit("tool_execution_end", one); assert.equal(fresh.visible, "write");
  emit("session_shutdown", {}); emit("tool_execution_start", two); assert.equal(fresh.visible, undefined);
});

test("all 23 eye-blue silhouettes match their atlas glyphs and each banded face recomposes the full PNG", { timeout: 55_000 }, async t => {
  const out = await svgOracle(t, new URL("./fixtures/tool-face-art.py", import.meta.url),
    [JSON.stringify({ base: PANEL_PNG, bands: PANEL_BANDS, faces: TOOL_TILES })], 45_000);
  if (out !== undefined) assert.match(out, /23 atlas eye-blue glyphs/);
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const scenarios = { fullscreen: "overlapping cards, nested Codemode, error and abort", regular: "the same transitions in four Kitty rows",
  text: "text fallback during a call, without a graphics lane", catalog: "all 23 rotating eye-blue icons during real, blocked attempts" };
for (const [mode, what] of Object.entries(scenarios)) test(`Pi ${mode}: ${what}`, {
  skip: !cli || process.platform !== "linux", timeout: 60_000,
}, async () => {
  const tools: Tool[] = mode === "catalog" ? Object.keys(TOOLS) as Tool[]
    : mode === "text" ? [] : ["ss_web_search", "ss_memory_read", "codemode"];
  const stdout = await runPortraitFixture(new URL("./fixtures/tool-faces.py", import.meta.url),
    [process.execPath, cli!, mode], portraitSignatures(mode === "regular", tools), 55_000);
  assert.match(stdout, /Verified tool faces/);
});
