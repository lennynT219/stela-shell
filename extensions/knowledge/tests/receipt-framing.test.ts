import assert from "node:assert/strict";
import { test } from "node:test";
import { decode, ProtocolError, type Request } from "../../memory/protocol.ts";
import { decodeReceipt } from "../client.ts";
import { decodeProject } from "../project-client.ts";

const request_id = "550e8400-e29b-41d4-a716-446655440001";
const project_id = "550e8400-e29b-41d4-a716-446655440002";
const note_id = "550e8400-e29b-41d4-a716-446655440003";
const envelope = { protocol_version: 1, request_id } as const;

test("Memory, Notes and Projects preserve Unicode and escaped newlines in one LF or CRLF response", () => {
  const body = "Ámbito 漢字\nSiguiente línea";
  const memory = { status: "unbound", directory: body };
  const note = { status: "found", project_id, note_id, title: "Nota Á", markdown: `# Nota Á\n\n${body}`, body };
  const project = { status: "found", project: { project_id, title: "Ámbito", path: "01-proyectos/fixture/Ámbito.md" }, markdown: `# Ámbito\n\n${body}`, body };
  const request: Request = { ...envelope, operation: "resolve", arguments: {} };
  const cases = [
    { wire: { ...envelope, operation: "resolve", result: memory }, value: memory,
      read: (b: Uint8Array) => decode(b, request, 4096, 4096).result, utf8Error: ProtocolError },
    { wire: { ...envelope, result: note }, value: note,
      read: (b: Uint8Array) => decodeReceipt(b, request_id, "read", {project_id, note_id}), utf8Error: TypeError },
    { wire: { ...envelope, operation: "read", result: project }, value: project,
      read: (b: Uint8Array) => decodeProject(b, request_id, "read", {project_id}), utf8Error: TypeError },
  ];
  for (const { wire, value, read, utf8Error } of cases) {
    const line = JSON.stringify(wire);
    for (const eol of ["\n", "\r\n"]) assert.deepEqual(read(Buffer.from(line + eol)), value);
    for (const invalid of [line, line + "\n\n", "\n" + line + "\n", "\uFEFF" + line + "\n"])
      assert.throws(() => read(Buffer.from(invalid)));
    const damaged = Buffer.from(line + "\n"), unicode = damaged.indexOf(Buffer.from("Á"));
    assert.ok(unicode >= 0);
    damaged[unicode + 1] = 0xff;
    assert.throws(() => read(damaged), utf8Error);
  }
});

test("one-line receipt framing shares neither operation schema nor write uncertainty", () => {
  const result = { status: "output_limit", message: "Private backend detail" };
  const wire = (operation?: string) => Buffer.from(JSON.stringify({ ...envelope, ...(operation ? { operation } : {}), result }) + "\n");
  assert.deepEqual(decodeReceipt(wire(), request_id, "read", {}), { status: "output_limit" });
  assert.deepEqual(decodeReceipt(wire(), request_id, "update", {}), { status: "save_unconfirmed" });
  assert.throws(() => decodeReceipt(wire("read"), request_id, "read", {}), /Invalid Brain notes receipt/u);
  assert.throws(() => decodeProject(wire(), request_id, "read", {}), /Invalid Brain projects receipt/u);
  assert.deepEqual(decodeProject(wire("read"), request_id, "read", {}), { status: "output_limit" });
  assert.deepEqual(decodeProject(wire("update_body"), request_id, "update_body", {}), { status: "save_unconfirmed" });
  const request: Request = { ...envelope, operation: "resolve", arguments: {} };
  assert.throws(() => decode(wire(), request, 4096, 4096), ProtocolError);
});
