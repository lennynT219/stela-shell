import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { TASKS_EVENT } from "../../activity-events.ts";
import { registerSubagents } from "../../subagents/index.ts";
import type { RunResult } from "../../subagents/runner.ts";
import { PANEL_PNG, PANEL_BANDS } from "../mascot-static-art.ts";

test("the helper wait still delivers on completion and discards delivery on abort or navigation", async () => {
  for (const end of ["completed", "aborted", "navigation"] as const) {
    const hooks = new Map<string, Function>();
    const ctl = new AbortController(), manager = { getSessionId: () => "one", getBranch: () => [] };
    const ctx = { mode: "tui", hasUI: true, sessionManager: manager, model: {provider:"test",id:"fixture"},
      signal: ctl.signal, cwd: process.cwd(), isProjectTrusted: () => false, ui: { setWidget() {} } };
    let delegate!: Function, finish!: () => void, running!: () => void;
    const started = new Promise<void>(resolve => { running = resolve; });
    const pi = { registerTool: (t: any) => { if (t.name === "ss_tasks_delegate") delegate = t.execute; },
      on: (name: string, fn: Function) => hooks.set(name,fn), registerFlag() {}, getFlag() { return "1"; },
      registerCommand() {}, appendEntry() {}, getActiveTools: () => ["read"],
      getAllTools: () => [{name:"read",sourceInfo:{source:"builtin",path:"builtin:read"}}], events: { on() {}, emit(name:string, data:any) {
        if (name === TASKS_EVENT) data.claim();
      } },
    };
    registerSubagents(pi as any, { env:{}, launch:() => ({command:"unused",prefix:[],resourceArgs:[]}), run:({ signal }) => new Promise<RunResult>(resolve => {
      finish = () => resolve({status:signal.aborted ? "cancelled" : "completed",output:"fixture evidence",error:"",diagnostics:"",trace:[],truncated:false});
      signal.addEventListener("abort", finish, {once:true}); running();
    }) });
    const emit = (name:string, event = {}) => hooks.get(name)!(event,ctx);
    await emit("session_start"); await delegate("fixture", {label:"evidence",objective:"read",references:[import.meta.filename],done_when:"done"}, undefined, undefined, ctx);
    await started;
    let returned = false;
    const wait = emit("agent_before_settle", {entries:[],outcome:"completed"}).then((result: any) => { returned = true; return result; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(returned, false, "the parent must wait for the held helper");
    if (end === "aborted") ctl.abort();
    if (end === "navigation") await emit("session_tree");
    if (end === "completed") finish();
    const result = await wait;
    finish();
    if (end === "completed") { assert.equal(result.entries.length,1); assert.match(result.entries[0].content,/fixture evidence/); assert.equal(result.continue,true); }
    else assert.equal(result,undefined);
    await emit("session_shutdown");
  }
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("Pi: helper wait, peer notice and result delivery preserve the static portrait and draft", {
  skip: !cli || process.platform !== "linux", timeout: 55_000,
}, async () => {
  const hashes = [PANEL_PNG, ...PANEL_BANDS].map(png => createHash("sha256").update(png, "base64").digest("hex"));
  const { stdout } = await promisify(execFile)("python3", ["-B", fileURLToPath(new URL("./fixtures/helper-wait.py", import.meta.url)), process.execPath, cli!], {
    env: { ...process.env, SS_FIXTURE_PORTRAIT: JSON.stringify(hashes) }, timeout: 50_000, maxBuffer: 512 * 1024,
  });
  assert.match(stdout, /Verified helper wait in both layouts/);
});
