import assert from "node:assert/strict";
import { test } from "node:test";
import { observeToolFaces } from "../mascot-tool-calls.ts";

const tool = (id: string, name: string) => ({ type: "toolCall", id, name, arguments: {} });
const text = (value: string) => ({ type: "text", text: value });
const thought = (value: string) => ({ type: "thinking", thinking: value });
const assistant = (...content: object[]) => ({ role: "assistant", content });
const call = (toolCallId: string, toolName: string, parentToolCallId?: string) => ({ toolCallId, toolName, parentToolCallId });

function setup() {
  const events = new Map<string, (event: object, ctx: object) => void>();
  const mount = observeToolFaces({ on: (name: string, cb: (event: object, ctx: object) => void) => events.set(name, cb) } as never);
  let id = "live";
  const ctx = { mode: "tui", sessionManager: { getSessionId: () => id } };
  const faces = mount(ctx as never, () => {});
  const emit = (name: string, event: object = {}, context = ctx) => events.get(name)?.(event, context);
  const begin = (...content: object[]) => emit("message_start", { message: assistant(...content) });
  const finish = (...content: object[]) => emit("message_end", { message: { ...assistant(...content), stopReason: "stop" } });
  const update = (type: string, content: object[], contentIndex = 0, delta?: string) => {
    const message = assistant(...content);
    emit("message_update", { message, assistantMessageEvent: { type, contentIndex, delta, partial: message } });
  };
  emit("agent_start");
  return { faces, ctx, emit, begin, finish, update, anotherSession: () => { id = "other"; } };
}

test("the pending card selects its icon before execution; a fast result does not clear it", () => {
  const { faces, begin, update, finish, emit } = setup();
  const read = tool("one", "read"), edit = tool("two", "edit");
  begin();
  update("toolcall_start", [read]);
  assert.equal(faces.visible, "read");
  update("toolcall_start", [read, edit], 1);
  assert.equal(faces.visible, "edit");
  update("toolcall_delta", [read, edit], 0);
  assert.equal(faces.visible, "edit", "updating an older card is not a new card");
  finish(read, edit);
  emit("tool_execution_start", call("one", "read"));
  emit("tool_execution_end", call("one", "read"));
  emit("tool_execution_start", call("two", "edit"));
  emit("tool_execution_end", call("two", "edit"));
  assert.equal(faces.visible, "edit");
  begin(); // Pi starts a new response before output arrives.
  assert.equal(faces.visible, "edit");
  update("thinking_start", [thought("")]);
  assert.equal(faces.visible, undefined);
  assert.equal(faces.working, true);
});

test("Codemode represents its own card and keeps its sign through nested and final results", () => {
  const { faces, begin, update, finish, emit } = setup();
  const script = tool("script", "codemode"), block = call("script", "codemode");
  const late = call("late", "edit", "script");
  emit("tool_execution_start", late); // No parent card yet.
  assert.equal(faces.visible, undefined);
  begin();
  update("toolcall_start", [script]);
  assert.equal(faces.visible, "codemode");
  finish(script);
  emit("tool_execution_start", block);
  for (const child of [call("child", "edit", "script"), call("nested", "codemode", "script"), call("leaf", "read", "nested")]) {
    emit("tool_execution_start", child);
    assert.equal(faces.visible, "codemode");
    emit("tool_execution_end", child);
    assert.equal(faces.visible, "codemode");
  }
  emit("tool_execution_end", block);
  emit("tool_execution_start", late);
  emit("tool_execution_end", late);
  assert.equal(faces.visible, "codemode");
  begin();
  update("text_start", [text("")]);
  update("text_delta", [text(" ")], 0, " ");
  assert.equal(faces.visible, "codemode");
  update("text_delta", [text("Resultado")], 0, "Resultado");
  assert.equal(faces.visible, undefined);
  assert.equal(faces.working, true);
  emit("agent_settled");
  assert.equal(faces.working, false);
  emit("tool_execution_start", late);
  assert.equal(faces.visible, undefined);
  emit("agent_start");
  emit("tool_execution_start", call("next", "write"));
  for (const child of [late, call("other-child", "bash", "next")]) {
    emit("tool_execution_start", child);
    emit("tool_execution_end", child);
    assert.equal(faces.visible, "write");
  }
});

test("new cards win over already seen text, repainting and an old tool's progress", () => {
  const { faces, begin, update, finish, emit } = setup();
  const preface = text("Primero comprobaré el cambio."), edit = tool("edit", "edit");
  begin();
  update("text_delta", [preface], 0, preface.text);
  update("toolcall_start", [preface, edit], 1);
  assert.equal(faces.visible, "edit");
  update("text_end", [preface, edit]);
  emit("tool_execution_update", call("edit", "edit"));
  finish(preface, edit);
  assert.equal(faces.visible, "edit");
  // A later, independent native card without artwork should not inherit Edit's sign.
  emit("tool_execution_start", call("other", "unmapped"));
  assert.equal(faces.visible, undefined);
});

test("fallback card creation, non-streamed replies and session boundaries do not replay icons", () => {
  const { faces, begin, update, finish, emit, anotherSession, ctx } = setup();
  const read = call("one", "read");
  emit("tool_execution_start", read, { ...ctx, mode: "rpc" });
  assert.equal(faces.visible, undefined);
  emit("tool_execution_start", read);
  assert.equal(faces.visible, "read");
  emit("tool_execution_end", read);
  emit("agent_end"); // A low-level run may be followed by a continuation.
  assert.equal(faces.visible, "read");
  begin(text("Respuesta recibida de una vez."));
  assert.equal(faces.visible, undefined);
  finish(text("Respuesta recibida de una vez."));
  emit("tool_execution_start", call("two", "write"));
  emit("agent_settled", { aborted: true });
  const late = call("late-after-abort", "edit", "two");
  emit("tool_execution_start", late);
  emit("tool_execution_end", late);
  assert.equal(faces.visible, undefined);
  emit("agent_start");
  begin();
  update("toolcall_start", [tool("three", "edit")]);
  assert.equal(faces.visible, "edit");
  emit("session_tree");
  update("toolcall_delta", [tool("three", "edit")]);
  assert.equal(faces.visible, undefined);
  anotherSession();
  emit("tool_execution_start", call("new", "bash"));
  assert.equal(faces.visible, undefined);
});
