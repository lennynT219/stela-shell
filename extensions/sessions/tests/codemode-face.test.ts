import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolFaces } from "../mascot-tool-calls.ts";

const call = (toolCallId: string, toolName: string, parentToolCallId?: string) => ({ toolCallId, toolName, parentToolCallId });

test("Codemode keeps its own pictogram through the entire block, including concurrent and nested calls", () => {
  const faces = new ToolFaces();
  const block = call("script", "codemode");
  const first = call("read-inside", "read", "script");
  const second = call("edit-inside", "edit", "script");
  const nested = call("nested", "codemode", "script");
  const grandchild = call("unknown", "external", "nested");

  faces.start(block);
  assert.equal(faces.visible, "codemode");
  for (const event of [first, second, nested, grandchild]) {
    faces.start(event);
    assert.equal(faces.visible, "codemode");
  }
  for (const event of [second, first, grandchild, nested]) {
    faces.end(event);
    assert.equal(faces.visible, "codemode");
  }
  faces.end(block);
  assert.equal(faces.visible, undefined);

  faces.start(call("edit-alone", "edit"));
  assert.equal(faces.visible, "edit");
});

test("Codemode retains the first-active-independent order and ignores late child events after abort", () => {
  const faces = new ToolFaces();
  const edit = call("edit", "edit");
  const block = call("script", "codemode");
  const child = call("child", "bash", "script");
  const next = call("next", "read");
  faces.start(edit);
  faces.start(block);
  faces.start(child);
  faces.start(next);
  assert.equal(faces.visible, "edit");
  faces.end(edit);
  assert.equal(faces.visible, "codemode");

  // Abort can end the parent before its children; another root still has its own sign.
  faces.end(block);
  assert.equal(faces.visible, "read");
  faces.end(child);
  faces.start(call("late", "edit", "script"));
  assert.equal(faces.visible, "read");
  faces.end(next);
  assert.equal(faces.visible, undefined);
});
