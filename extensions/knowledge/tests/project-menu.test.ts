import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeProject } from "../project-client.ts";
import { sourcesMenu, type ProjectChoice } from "../project-menu.ts";

const principal: ProjectChoice = { id: "11111111-1111-4111-8111-111111111111", title: "Principal", path: "01-proyectos/principal/Proyecto.md" };
const additional: ProjectChoice = { id: "22222222-2222-4222-8222-222222222222", title: "Adicional", path: "01-proyectos/adicional/Proyecto.md" };
const other: ProjectChoice = { id: "33333333-3333-4333-8333-333333333333", title: "Otro", path: "01-proyectos/otro/Proyecto.md" };
const created: ProjectChoice = { ...principal, title: "StelaShell", path: `01-proyectos/stelashell-${principal.id}/StelaShell.md` };
const draft = "## Summary\n\nEntorno personal sobre Pi.\n\n## Objective\n\nIntegrar Brain.\n\n## Scope\n\nExtensiones de Pi.\n";

function ui(actions: RegExp[]) {
  return {
    async select(_title: string, labels: string[]) {
      const action = actions.shift();
      if (!action) return;
      const match = labels.find(label => action.test(label));
      assert.ok(match, `missing ${action} in ${labels.join("; ")}`);
      return match;
    },
    async input() { return undefined; },
    async editor() { return undefined; },
    async confirm() { return false; },
    notify() {},
  };
}

test("select multiple read-only sources, reset them, or cancel without committing", async () => {
  const writes: (readonly string[])[] = [];
  const port = {
    status: async () => ({ principal, memory: "unavailable" as const }),
    list: async () => [principal, additional, other], selected: async () => [other.id],
    async apply(ids: readonly string[]) { writes.push(ids); assert.ok(!ids.includes(principal.id)); },
  };
  await sourcesMenu(ui([/Adicional.*solo lectura/, /Aplicar/]), port);
  await sourcesMenu(ui([/Restablecer$/]), port);
  await sourcesMenu(ui([/Adicional.*solo lectura/, /Cancelar/]), port);
  assert.deepEqual(writes, [[additional.id, other.id], []]);
});

test("project receipts match request, editable body and selected identity; partial creation is not success", () => {
  const id = "request";
  const project = { project_id: created.id, title: created.title, path: created.path };
  const preview = { ...project, body: draft }, expected = { vault_directory: "/private-vault", marker: null, legacy_marker: null, memory: { status: "unbound" } };
  const draftArgs = { title: created.title, body: draft };
  const wire = (operation: string, result: object, request_id = id) => Buffer.from(JSON.stringify({ protocol_version: 1, operation, request_id, result }) + "\n");
  const response = { status: "preview", preview, expected };
  const invalidName = { status: "invalid", reason: "INVALID_PROJECT_FILENAME" };
  assert.deepEqual(decodeProject(wire("preview_create", { ...invalidName, message: "private backend message" }), id,
    "preview_create", { ...draftArgs, title: "CON" }), invalidName);
  assert.deepEqual(decodeProject(wire("preview_create", { ...invalidName, reason: "arbitrary", message: "private" }), id,
    "preview_create", draftArgs), { status: "invalid" });
  assert.deepEqual(decodeProject(wire("preview_create", response), id, "preview_create", draftArgs), response);
  assert.throws(() => decodeProject(wire("preview_create", response), id, "preview_create", { ...draftArgs, body: draft + "changed" }));
  assert.throws(() => decodeProject(wire("preview_create", response, "unexpected"), id, "preview_create", draftArgs));
  const { vault_directory: _vault, ...legacyBaseline } = expected;
  assert.throws(() => decodeProject(wire("preview_create", { ...response, expected: legacyBaseline }), id, "preview_create", draftArgs));
  for (const project_created of [true, false]) {
    const partial = { status: "partial", project_created, project_reserved: true, notes_created: false, project };
    assert.deepEqual(decodeProject(wire("create_and_bind", { ...partial, reason: "internal", message: "private" }), id,
      "create_and_bind", { preview, expected }), partial);
    assert.throws(() => decodeProject(wire("create_and_bind", partial), id, "create_and_bind", { preview, expected }));
  }
  const bound = { status: "bound", project, allow_write: true, memory: { status: "deferred" }, created: true, notes_created: false };
  assert.deepEqual(decodeProject(wire("create_and_bind", bound), id, "create_and_bind", { preview, expected }), bound);
  const existingProject = { project_id: principal.id, title: principal.title, path: principal.path };
  const bind = { ...bound, project: existingProject, created: false, notes_created: true };
  const args = { project_id: principal.id, expected_project: existingProject, expected };
  assert.deepEqual(decodeProject(wire("bind", bind), id, "bind", args), bind);
  assert.throws(() => decodeProject(wire("bind", { ...bind, created: true }), id, "bind", args));
  assert.throws(() => decodeProject(wire("bind", { ...bind, project: { ...existingProject, title: "Changed" } }), id, "bind", args));
  const memory_id = other.id;
  const found = { ...expected, memory: { status: "found", memory: { status: "found", memory_id, revision: 7 } } };
  const associated = { ...bind, memory: { status: "associated", memory_id, revision: 8 } };
  const foundArgs = { ...args, expected: found };
  assert.deepEqual(decodeProject(wire("bind", associated), id, "bind", foundArgs), associated);
  assert.throws(() => decodeProject(wire("bind", { ...associated, memory: { ...associated.memory, memory_id: additional.id } }), id, "bind", foundArgs));
  assert.throws(() => decodeProject(wire("bind", { ...associated, memory: { ...associated.memory, revision: 7 } }), id, "bind", foundArgs));
  assert.throws(() => decodeProject(wire("create_and_bind", { status: "conflict", message: "conflicting evidence", project_created: true }), id,
    "create_and_bind", { preview }), "do not mistake a contradictory mutation receipt for an ordinary refusal");
});
