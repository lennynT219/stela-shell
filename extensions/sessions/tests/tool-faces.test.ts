import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { TOOLS, type Tool } from "../../blocks/families.ts";
import { ToolFaces, observeToolFaces } from "../mascot-tool-calls.ts";
import { PANEL_BANDS, PANEL_PNG } from "../mascot-static-art.ts";
import { TOOL_TILES } from "../mascot-tool-art.ts";

const call = (toolCallId: string, toolName: string, parentToolCallId?: string) => ({ toolCallId, toolName, parentToolCallId });
const fixture = (file: string) => fileURLToPath(new URL(`./fixtures/${file}`, import.meta.url));

test("exactly the atlas tools have a face; an unrecognized call never borrows another icon", () => {
  assert.equal(Object.keys(TOOLS).length, 23);
  assert.deepEqual(Object.keys(TOOL_TILES).sort(), Object.keys(TOOLS).sort());
  const faces = new ToolFaces();
  for (const name of Object.keys(TOOLS)) {
    const e = call("one", name); faces.start(e); assert.equal(faces.visible, name);
    faces.end(e); assert.equal(faces.visible, undefined);
  }
  const unknown = call("a", "other"), known = call("b", "write");
  faces.start(unknown); faces.start(known); assert.equal(faces.visible, undefined);
  faces.end(unknown); assert.equal(faces.visible, "write");
});

test("first live root, then first live Codemode child, even for simultaneous calls of the same tool", () => {
  const faces = new ToolFaces();
  const first = call("one", "read"), batch = call("a/b", "codemode"), a = call("opaque-A", "edit", "a/b"),
    b = call("opaque-B", "ss_web_search", "a/b"), c = call("opaque-C", "edit", "a/b"), other = call("last", "bash");
  for (const e of [first, batch, a, b, c, other]) faces.start(e);
  assert.equal(faces.visible, "read"); faces.end(first); assert.equal(faces.visible, "edit");
  faces.start(a); faces.end(call(a.toolCallId, "edit")); faces.end(call(a.toolCallId, "write", batch.toolCallId));
  assert.equal(faces.visible, "edit");
  faces.end(c); assert.equal(faces.visible, "edit"); faces.end(a); assert.equal(faces.visible, "ss_web_search");
  faces.end(b); assert.equal(faces.visible, "codemode"); faces.end(batch); assert.equal(faces.visible, "bash");
  faces.end(other); assert.equal(faces.visible, undefined);
});

test("end of an outer call drops its descendants; orphan/late events cannot steal a later face", () => {
  const f = new ToolFaces(), p = call("root/1", "codemode"), sub = call("nested", "codemode", "root/1"),
    leaf = call("different", "ss_tasks_cancel", "nested"), other = call("root/2", "ss_images_edit");
  f.start(leaf); f.start(p); assert.equal(f.visible, "codemode");
  f.start(sub); f.start(leaf); f.start(other); assert.equal(f.visible, "ss_tasks_cancel");
  f.end(p); f.end(leaf); f.start(leaf); assert.equal(f.visible, "ss_images_edit");
  f.start(call("other-child", "bash", other.toolCallId)); assert.equal(f.visible, "ss_images_edit");
  f.clear(); assert.equal(f.visible, undefined);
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
  emit("tool_execution_start", one); emit("tool_execution_start", two); assert.equal(paints, 1);
  emit("tool_execution_end", two); assert.equal(paints, 1);
  emit("session_tree", {}); assert.equal(f.visible, undefined); assert.equal(paints, 2);
  emit("tool_execution_start", one); emit("agent_settled", { aborted: true }); assert.equal(f.visible, undefined);
  id = "b"; emit("tool_execution_start", two); assert.equal(f.visible, undefined);
  emit("session_start", {}); const fresh = mount(ctx as never, notify);
  emit("tool_execution_start", two); emit("tool_execution_end", one); assert.equal(fresh.visible, "write");
  emit("session_shutdown", {}); emit("tool_execution_start", two); assert.equal(fresh.visible, undefined);
});

test("all 23 honey silhouettes match their atlas glyphs and each banded face recomposes the full PNG", t => {
  const run = spawnSync("python3", ["-B", fixture("tool-face-art.py")], {
    input: JSON.stringify({ base: PANEL_PNG, bands: PANEL_BANDS, faces: TOOL_TILES }), encoding: "utf8", timeout: 45_000,
  });
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" || run.status === 77) return t.skip("Python, Pillow or rsvg-convert unavailable");
  assert.ifError(run.error); assert.equal(run.status, 0, run.stderr);
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const scenarios = { fullscreen: "overlapping roots, nested Codemode, error and abort", regular: "the same transitions in four Kitty rows",
  text: "text fallback during a call, without a graphics lane", catalog: "all 23 honey icons during real, blocked attempts" };
for (const [mode, what] of Object.entries(scenarios)) test(`Pi ${mode}: ${what}`, {
  skip: !cli || process.platform !== "linux", timeout: 60_000,
}, async () => {
  const sha = (s: string) => createHash("sha256").update(Buffer.from(s, "base64")).digest("hex");
  const ids = Object.keys(TOOLS) as Tool[];
  const expected = Object.fromEntries(ids.map(name => { const [full, a, b] = TOOL_TILES[name];
    return [name, [full, PANEL_BANDS[0], a, b, PANEL_BANDS[3]].map(sha)]; }));
  expected.calm = [PANEL_PNG, ...PANEL_BANDS].map(sha);
  const { stdout } = await promisify(execFile)("python3", ["-B", fixture("tool-faces.py"), process.execPath, cli!, mode], {
    timeout: 55_000, env: { ...process.env, SS_FIXTURE_FACES: JSON.stringify(expected) },
  });
  assert.match(stdout, /Verified tool faces/);
});
