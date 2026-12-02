import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readPanelPrincipal } from "../../panel-observations.ts";
import { registerKnowledge } from "../index.ts";
import { decodeProject, type ProjectCall } from "../project-client.ts";

const title = "Proyecto de prueba";
const decode = (result: object) => decodeProject(Buffer.from(JSON.stringify({
  protocol_version: 1, request_id: "fixture", operation: "principal_title", result,
}) + "\n"), "fixture", "principal_title", {});

test("the principal receipt contains only a bounded title or confirmed absence", () => {
  assert.deepEqual(decode({status: "found", title}), {status: "found", title});
  assert.deepEqual(decode({status: "unbound"}), {status: "unbound"});
  assert.deepEqual(decode({status: "unsupported", message: "private"}), {status: "unsupported"});
  for (const result of [{status: "found", title, body: "private"}, {status: "found", title: "\x1b[32m"},
    {status: "found", title: "á".repeat(129)}, {status: "unbound", message: "not a confirmed absence"}]) {
    assert.throws(() => decode(result), /Invalid Brain projects receipt/);
  }
});

function fixture(call: ProjectCall) {
  const listeners = new Map<string, (() => unknown)[]>();
  let trusted = true, active = true, valid = true;
  const ctx = {mode: "tui", hasUI: true, cwd: "/fixture", sessionManager: {getSessionId: () => "fixture-session"},
    isProjectTrusted: () => trusted} as unknown as ExtensionContext;
  const emit = (event: string) => listeners.get(event)?.forEach(run => run());
  const pi = {on(event: string, handler: (_event: object, ctx: ExtensionContext) => void) {
    listeners.set(event, [...listeners.get(event) ?? [], () => handler({}, ctx)]);
  }, registerCommand() {}, registerTool() {}, getActiveTools: () => active ? ["ss_knowledge_list"] : []};
  registerKnowledge(pi as unknown as ExtensionAPI, {env: {}, projects: () => ({call, valid: () => valid,
    authority: {executable: "/fixture/brain", environment: "", vaultScope: "fixture"}})});
  emit("session_start");
  return {ctx, emit, revoke: (what: "active" | "trusted" | "valid") => {
    if (what === "active") active = false;
    else if (what === "trusted") trusted = false;
    else valid = false;
  }};
}

test("the Panel reader keeps the lookup in the trusted Knowledge owner and does not need Memory or a write tool", async () => {
  const calls: string[] = [];
  const f = fixture(async (op, args) => { calls.push(op); assert.deepEqual(args, {}); return {status: "found", title}; });
  const signal = new AbortController().signal;
  try {
    assert.equal(await readPanelPrincipal({...f.ctx, mode: "rpc"}, signal), undefined);
    assert.equal(await readPanelPrincipal({...f.ctx, cwd: "/other"}, signal), undefined);
    assert.equal(await readPanelPrincipal(f.ctx, signal), title);
    f.revoke("trusted");
    assert.equal(await readPanelPrincipal(f.ctx, signal), undefined);
    assert.deepEqual(calls, ["principal_title"]);
  } finally { f.emit("session_shutdown"); }
});

test("scope loss, tool revocation, and navigation discard an in-flight title", async () => {
  for (const what of ["valid", "active", "session_before_tree"] as const) {
    const f = fixture(async (_op, _args, signal) => {
      if (what === "session_before_tree") { f.emit(what); assert.equal(signal.aborted, true); }
      else f.revoke(what);
      return {status: "found", title};
    });
    try { assert.equal(await readPanelPrincipal(f.ctx, new AbortController().signal), undefined); }
    finally { f.emit("session_shutdown"); }
  }
});
