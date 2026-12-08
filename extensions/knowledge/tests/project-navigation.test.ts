import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ObjectValue } from "../../memory/protocol.ts";
import { BRAIN_OBSERVED } from "../../panel-observations.ts";
import { registerProjectAssociation } from "../../project-association.ts";
import { registerKnowledge } from "../index.ts";
import type { ProjectOperation } from "../project-client.ts";
import { projectMenu, type ProjectChoice, type ProjectMenuPort } from "../project-menu.ts";

const principal = { project_id: "11111111-1111-4111-8111-111111111111", title: "Principal", path: "01-proyectos/principal/Principal.md" };
const other = { project_id: "22222222-2222-4222-8222-222222222222", title: "Órbita", path: "01-proyectos/orbita/Órbita.md" };
const body = "## Summary\n\nPropósito de prueba.\n\n## Objective\n\nUn alcance concreto.\n\n## Scope\n\nTexto de muestra.\n";
const expected = { vault_directory: "/private-vault", marker: "private-marker", legacy_marker: null, memory: { status: "found", memory: "private-memory" } };
const found = { status: "found", principal, expected, allow_write: true };
const unbound = { status: "unbound", principal: null, expected: { ...expected, marker: null, memory: { status: "unbound" } }, allow_write: false };
const defaultReply = (op: ProjectOperation): ObjectValue => {
  switch (op) {
    case "status": return found;
    case "read": return { status: "found", project: principal, body, markdown: `---\nprivate-frontmatter\n---\n${body}` };
    case "list": return { status: "listed", projects: [principal, other] };
    case "bind": return { status: "bound", project: other };
    default: throw Error(`Unexpected operation: ${op}`);
  }
};

function commands(actions: RegExp[], options: {
  active?: string[];
  approved?: boolean;
  check?: (op: ProjectOperation, step: number) => ObjectValue;
  atRead?: () => void;
} = {}) {
  let active = options.active ?? ["ss_memory_read", "ss_memory_save"];
  const calls: { op: ProjectOperation; args: ObjectValue }[] = [];
  const menus: { title: string; values: string[] }[] = [];
  const confirms: { title: string; message: string }[] = [];
  const notices: string[] = [], writes: string[] = [];
  const events = new Map<string, (event: unknown, ctx: ExtensionContext) => void>();
  let command: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
  const pi = {
    on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => void) => events.set(name, handler),
    registerCommand(name: string, spec: { handler: typeof command }) { if (name === "ss-project") command = spec.handler; },
    registerTool() {}, getActiveTools: () => active,
    events: { emit(name: string) { assert.equal(name, BRAIN_OBSERVED); } },
  } as unknown as ExtensionAPI;
  const ctx = {
    cwd: process.cwd(), hasUI: true, mode: "rpc", isProjectTrusted: () => true, isIdle: () => true,
    hasPendingMessages: () => false, sessionManager: { getSessionId: () => "fixture" },
    modelRegistry: { complete() { writes.push("model"); throw Error("No model call"); } },
    ui: {
      async select(title: string, values: string[]) {
        menus.push({ title, values });
        const action = actions.shift();
        if (!action) return;
        const match = values.find(v => action.test(v));
        assert.ok(match, `${action} not in ${values.join("; ")}`);
        return match;
      },
      async confirm(title: string, message: string) { confirms.push({ title, message }); return options.approved ?? false; },
      async input() { writes.push("input"); },
      async editor() { writes.push("editor"); },
      async custom() { writes.push("custom not supported in RPC"); },
      notify(message: string) { notices.push(message); },
    },
  } as unknown as ExtensionCommandContext;
  const scope = { executable: "/fixture/brain", environment: "", vaultScope: "fixture" };
  registerKnowledge(pi, { env: {}, projects: () => ({ authority: scope, valid: () => true,
    async call(op, args) {
      calls.push({ op, args });
      if (op === "read") options.atRead?.();
      return options.check?.(op, calls.length) ?? defaultReply(op);
    },
  }) });
  events.get("session_start")?.({}, ctx);
  const stop = registerProjectAssociation(ctx, {
    canRead: (owner, target) => owner.cwd === ctx.cwd && target === scope && active.includes("ss_memory_read"),
    reserve: () => !active.includes("ss_memory_save") ? undefined : {
      valid: () => active.includes("ss_memory_save"), finish: outcome => { if (outcome !== "not_applied") writes.push(outcome); },
    },
  });
  return { calls, menus, confirms, notices, writes, setTools: (values: string[]) => { active = values; },
    async run() { try { await command!("", ctx); } finally { stop(); events.get("session_shutdown")?.({}, ctx); } },
  };
}

test("the linked menu leads with Ver ficha and reads only the exact principal without a write tool", async () => {
  const writable = commands([/Ver ficha/]);
  const readonly = commands([/Ver ficha/], { active: ["ss_memory_read"] });
  for (const f of [writable, readonly]) {
    await f.run();
    assert.equal(f.menus[0].title, "Proyecto de esta carpeta · Principal");
    assert.deepEqual(f.menus[0].values, f === writable
      ? ["1. Ver ficha", "2. Editar ficha", "3. Cambiar proyecto vinculado…"] : ["1. Ver ficha"]);
    assert.deepEqual(f.calls, [
      { op: "status", args: {} }, { op: "status", args: {} }, { op: "read", args: { project_id: principal.project_id } }, { op: "status", args: {} },
    ]);
    assert.deepEqual(f.notices, [`Ficha · Principal · Solo lectura\n\n${body}`]);
    assert.deepEqual(f.confirms, []);
    assert.deepEqual(f.writes, []);
  }
  const f = commands([], { check: op => op === "status" ? { ...found, allow_write: false } : defaultReply(op) });
  await f.run();
  assert.deepEqual(f.menus[0].values, ["1. Ver ficha", "2. Cambiar proyecto vinculado…"]);
});

test("unbound, blocked and conflicting status are not presented as the same state", async () => {
  const f = commands([], { check: op => op === "status" ? unbound : defaultReply(op) });
  await f.run();
  assert.deepEqual(f.menus, [{ title: "Proyecto de esta carpeta · Sin proyecto", values: ["1. Vincular uno existente…", "2. Crear y vincular…"] }]);
  assert.deepEqual(f.calls.map(r => r.op), ["status"]);
  for (const options of [{ active: ["ss_memory_save"] }, { check: () => ({ status: "conflict" }) }, { check: () => ({ status: "unbound" }) }]) {
    const blocked = commands([], options);
    await blocked.run();
    assert.deepEqual(blocked.menus, []);
    assert.match(blocked.notices.join("\n"), /No se pudo comprobar el vínculo/);
    assert.doesNotMatch(blocked.notices.join("\n"), /Sin proyecto/);
    assert.deepEqual(blocked.calls.map(r => r.op), options.active ? [] : ["status"]);
  }
});

test("a moved binding, mismatched sheet or revoked read cannot display an old body", async () => {
  for (const changedAt of [2, 4]) {
    const f = commands([/Ver ficha/], { check: (op, step) => op === "status" && step === changedAt
      ? { ...found, expected: { ...expected, marker: "different" } } : defaultReply(op) });
    await f.run();
    assert.deepEqual(f.calls.map(r => r.op), changedAt === 2 ? ["status", "status"] : ["status", "status", "read", "status"]);
    assert.match(f.notices.join("\n"), /No se pudo comprobar el vínculo/);
    assert.doesNotMatch(f.notices.join("\n"), /Propósito de prueba/);
  }
  const mismatch = commands([/Ver ficha/], { check: op => op === "read" ? { ...defaultReply(op), project: { ...principal, title: "Otro título" } } : defaultReply(op) });
  await mismatch.run();
  assert.deepEqual(mismatch.notices, ["No se pudo leer la ficha del proyecto vinculado."]);
  const revoked = commands([/Ver ficha/], { atRead: () => revoked.setTools([]) });
  await revoked.run();
  assert.deepEqual(revoked.calls.map(r => r.op), ["status", "status", "read"]);
  assert.doesNotMatch(revoked.notices.join("\n"), /Propósito de prueba/);
});

test("changing the binding groups the two choices and still needs one exact confirmation", async () => {
  for (const approved of [false, true]) {
    const f = commands([/Cambiar proyecto vinculado/, /Vincular otro existente/, /Órbita/], { approved });
    await f.run();
    assert.deepEqual(f.menus[1].values, ["1. Vincular otro existente…", "2. Crear y vincular…"]);
    assert.deepEqual(f.menus[2].values, [`1. ${other.title} · ${other.path}`]);
    assert.equal(f.confirms.length, 1);
    assert.equal(f.confirms[0].title, "Cambiar vínculo");
    assert.match(f.confirms[0].message, /Principal.*→ Órbita/);
    assert.match(f.confirms[0].message, /conservando su identidad y su historial/);
    assert.deepEqual(f.calls.map(r => r.op), approved ? ["status", "list", "list", "bind"] : ["status", "list"]);
    if (approved) assert.deepEqual(f.calls.at(-1)!.args, { project_id: other.project_id, expected_project: other, expected, human_approved: true });
  }
});

const sheet: ProjectChoice = { id: other.project_id, path: `01-proyectos/orbita-${other.project_id}/Órbita.md`, title: other.title };

test("creating through the new menu checks the exact draft and distinguishes partial outcomes from success", async () => {
  for (const [variant, expectedNotice] of [
    ["linked", /^Carpeta vinculada/u],
    ["mismatched", /no coincide con el nombre/u],
    ["reserved", /^Carpeta reservada.*no hay ficha confirmada[\s\S]*No se confirmó el vínculo/u],
    ["created", /^Project creado[\s\S]*No se confirmó el vínculo/u],
  ] as const) {
    let drafts = 0, writes = 0, confirms = 0;
    const notices: { message: string; level: string | undefined }[] = [];
    const edited = body + "\n## References\n\nUna referencia.\n";
    const port: ProjectMenuPort = {
      status: async () => ({ memory: "unbound" }),
      list: async () => { throw Error("No catalog needed"); },
      draft: async input => {
        assert.deepEqual(input, { title: sheet.title, description: "" });
        drafts++;
        return body;
      },
      preview: async (title, text) => {
        assert.equal(title, sheet.title);
        assert.equal(text, edited);
        return { path: variant === "mismatched" ? sheet.path.replace("Órbita.md", "Proyecto.md") : sheet.path,
          apply: async () => {
            assert.equal(confirms, 1, "creation requires prior confirmation");
            writes++;
            if (variant === "reserved" || variant === "created") {
              const created = variant === "created";
              return { status: "partial", project: sheet, effects: { created, reserved: true, notesCreated: created } };
            }
            return { status: "linked", project: sheet };
          },
        };
      },
      bind: async () => { throw Error("No second write"); },
    };
    const actions = [/Crear y vincular/, /Generar borrador/];
    await projectMenu({
      async select(_title, choices) { const action = actions.shift()!; return choices.find(v => action.test(v)); },
      async input() { return ""; },
      async editor(_title, text) { assert.equal(text, body); return edited; },
      async confirm(title, message) {
        assert.equal(title, "Crear y vincular"); assert.ok(message.includes(sheet.path)); assert.match(message, /primer guardado útil/);
        confirms++; return true;
      },
      notify(message, level) { notices.push({ message, level }); },
    }, sheet.title, port);
    assert.equal(drafts, 1, variant);
    assert.equal(writes, variant === "mismatched" ? 0 : 1, variant);
    assert.equal(confirms, writes, variant);
    assert.equal(notices.length, 1, variant);
    const [{ message, level }] = notices;
    assert.equal(level, variant === "linked" ? "info" : "warning", variant);
    assert.match(message, expectedNotice, variant);
    if (variant !== "linked") assert.doesNotMatch(message, /Carpeta vinculada/u, variant);
    if (variant === "reserved") assert.doesNotMatch(message, /Project creado/u);
  }
});
