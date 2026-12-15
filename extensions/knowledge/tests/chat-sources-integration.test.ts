import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixtureRpc } from "../../tests/fixtures/pi-rpc.ts";

const cli = process.env.SS_TEST_PI_CLI, brain = process.env.SS_TEST_BRAIN_NOTES_EXE;
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const alpha = "11111111-1111-4111-8111-111111111111", beta = "22222222-2222-4222-8222-222222222222";
const gamma = "33333333-3333-4333-8333-333333333333", archived = "44444444-4444-4444-8444-444444444444";
const note = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name = "Convención Alfa", body = "# Consulta\r\n\r\nNota sintética de Alfa.\r\n";
const title = (project_id: string, title: string, path: string) => ({ project_id, title, path, read_only: true });
const enabled = [title(alpha, "Alfa", "01-proyectos/alfa/Alfa.md"), title(beta, "Beta", "01-proyectos/beta/Beta.md")];

function prepare(root: string) {
  const vault = join(root, "vault"), work = join(root, "work"), profile = join(root, "profile"), config = join(root, ".config", "brain");
  for (const dir of [work, profile, config, ...["00-limbo", "01-proyectos", "02-areas", "03-recursos", "04-archivo",
    "05-memorias", "99-sistema/plantillas", "99-sistema/documentacion"].map(p => join(vault, p))]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(config, "config.toml"), `config_version = 1\nvault_path = ${JSON.stringify(vault)}\n`);
  for (const [id, name, state] of [[alpha, "Alfa", "active"], [beta, "Beta", "active"], [gamma, "Gamma", "active"], [archived, "Archivado", "archived"]]) {
    const dir = join(vault, "01-proyectos", name.toLowerCase());
    mkdirSync(join(dir, "notas"), { recursive: true });
    writeFileSync(join(dir, `${name}.md`), `---\nbrain_type: project\nbrain_version: 1\nbrain_id: ${id}\ntitle: ${name}\nproject_status: ${state}\n---\n`);
  }
  writeFileSync(join(vault, "01-proyectos", "alfa", "notas", "Convención Alfa.md"),
    `---\r\nbrain_type: note\r\nbrain_version: 1\r\nbrain_id: ${note}\r\ntitle: ${name}\r\n---\r\n${body}`);
  return { vault, work, profile };
}

function snapshot(folder: string): unknown[] {
  return readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry =>
    [entry.name, entry.isDirectory() ? snapshot(join(folder, entry.name)) : readFileSync(join(folder, entry.name))]);
}

function open(root: string, setup: ReturnType<typeof prepare>, session: string) {
  const child = spawn(process.execPath, [cli!, "--mode", "rpc", "--offline", "--session", session, "--approve", "--no-extensions", "--no-mcp", "--no-skills",
    "--no-prompt-templates", "--no-context-files", "-e", local("./fixtures/chat-sources-provider.ts"), "-e", local("../index.ts"),
    "--model", "ss-chat-sources-fixture/deterministic", "--tools", "ss_knowledge_sources,ss_knowledge_list,ss_knowledge_read,ss_knowledge_create,ss_knowledge_update,ss_knowledge_rename"], {
    cwd: setup.work, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
      TEMP: root, TMP: root, TMPDIR: root, PI_CODING_AGENT_DIR: setup.profile, NO_UPDATE_NOTIFIER: "1", BRAIN_BIN: brain }, stdio: "pipe",
  });
  return fixtureRpc(child, { maxBytes: 8 * 1024 * 1024, idPrefix: "sources-", diagnosticEvents: 10 });
}

type Rpc = ReturnType<typeof open>;
async function menu(rpc: Rpc, steps: RegExp[], scope: RegExp, beforeLast?: () => void) {
  const start = rpc.events.length;
  let cursor = start;
  const pending = rpc.request("prompt", { message: "/ss-knowledge" });
  for (const [index, step] of steps.entries()) {
    const event = await rpc.waitFor(e => e.type === "extension_ui_request" && e.method === "select" || e.type === "response" && e.command === "prompt", cursor);
    assert.equal(event.method, "select", JSON.stringify(rpc.events.slice(cursor)));
    assert.match(event.title, scope);
    assert.ok(!event.options.some((s: string) => /Archivado/.test(s)), "archived projects must not be offered");
    const value = event.options.find((s: string) => step.test(s));
    assert.ok(value, `${step} not in ${JSON.stringify(event.options)}`);
    if (index === steps.length - 1) beforeLast?.();
    rpc.send({ type: "extension_ui_response", id: event.id, value });
    cursor = rpc.events.indexOf(event) + 1;
  }
  assert.equal((await pending).disposition, "handled");
  assert.ok(!rpc.events.slice(start).some(e => e.type === "agent_start" || e.type === "tool_execution_start"));
  return rpc.events.slice(start).filter(e => e.type === "extension_ui_request" && e.method === "notify").map(e => e.message).join("\n");
}

async function consult(rpc: Rpc, calls: [string, Record<string, unknown>][]) {
  const start = rpc.events.length;
  await rpc.request("prompt", { message: "Fixture: " + JSON.stringify(calls) });
  await rpc.waitFor(e => e.type === "agent_settled", start);
  return rpc.events.slice(start).filter(e => e.type === "tool_execution_end" && e.toolName.startsWith("ss_knowledge_"))
    .map(e => JSON.parse(e.result.content[0].text));
}

const testOptions = { skip: !cli || !brain, timeout: 65_000 };
const none = { status: "listed", principal: null, sources: [] };
const chatTitle = /Solo este chat/;
const discover: [string, Record<string, unknown>][] = [["sources", {}]];

test("Pi + Brain: choose multiple read-only sources in an unbound chat, reopen it, isolate and reset", testOptions, async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ss-chat-sources-pi-")));
  try {
    const setup = prepare(root), expectedVault = snapshot(setup.vault), session = join(root, "original.jsonl");
    const first = open(root, setup, session);
    let originalId: string;
    try {
      originalId = (await first.request("get_state")).sessionId;
      assert.equal(existsSync(session), false);
      // Set the preference before the very first message; canceling another selection must not change it.
      assert.match(await menu(first, [/\[ \] Alfa/, /\[ \] Beta/, /Aplicar$/], chatTitle), /para este chat: 2/);
      assert.equal(existsSync(session), false, "opening and applying the menu is not a chat turn");
      await menu(first, [/\[x\] Alfa/, /Cancelar$/], chatTitle);
      const [sources, listed, found, denied, noDefault, create, update, rename] = await consult(first, [...discover,
        ["list", { project_id: alpha }], ["read", { project_id: alpha, note_id: note }], ["list", { project_id: gamma }], ["list", {}],
        ["create", { title: "No publicar", body }], ["update", { note_id: note, body }], ["rename", { note_id: note, title: "No renombrar" }],
      ]);
      assert.deepEqual(sources, { ...none, sources: enabled });
      const source = { project_id: alpha, title: "Alfa", read_only: true };
      assert.deepEqual(listed, { status: "listed", notes: [{ note_id: note, title: name }], source });
      assert.deepEqual(found, { status: "found", note_id: note, title: name, body, source });
      assert.deepEqual(denied, { status: "source_not_enabled" });
      for (const value of [noDefault, create, update, rename]) assert.deepEqual(value, { status: "unbound_or_unavailable" });
      assert.ok(existsSync(session));
      assert.deepEqual(await first.request("clone"), { cancelled: false });
      assert.notEqual((await first.request("get_state")).sessionId, originalId);
      assert.deepEqual(await consult(first, discover), [none]);
      assert.deepEqual(await first.request("new_session"), { cancelled: false });
      assert.deepEqual(await consult(first, discover), [none]);
    } finally { await first.close(); }

    const reopened = open(root, setup, session);
    try {
      assert.equal((await reopened.request("get_state")).sessionId, originalId!);
      assert.deepEqual(await consult(reopened, discover), [{ ...none, sources: enabled }]);
      assert.match(await menu(reopened, [/Restablecer$/], chatTitle), /no tiene fuentes/);
      assert.deepEqual(await consult(reopened, [...discover, ["list", { project_id: alpha }]]), [none, { status: "source_not_enabled" }]);
      const marker = join(setup.work, ".brain.toml");
      assert.match(await menu(reopened, [/\[ \] Gamma/, /Aplicar$/], chatTitle, () => writeFileSync(marker, "not a valid binding\n")), /No se pudo completar/);
      assert.equal(readFileSync(marker, "utf8"), "not a valid binding\n");
      rmSync(marker);
    } finally { await reopened.close(); }
    const bindings = readdirSync(setup.work);
    assert.deepEqual(bindings, [], "no Brain markers, Memory or work files created");
    assert.deepEqual(snapshot(setup.vault), expectedVault);
    const preferences = readdirSync(setup.profile).filter(p => p.startsWith("ss-knowledge-") && p.endsWith(".json"));
    assert.equal(preferences.length, 1, "no preferences copied, or published after binding changed");
    assert.deepEqual(JSON.parse(readFileSync(join(setup.profile, preferences[0]), "utf8")), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Pi + Brain: a linked folder keeps its folder-wide additional sources", testOptions, async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ss-linked-sources-pi-")));
  try {
    const setup = prepare(root), expectedVault = snapshot(setup.vault), marker = join(setup.work, ".brain-notes.toml");
    const binding = `binding_version = 1\nproject_id = "${alpha}"\nproject_path = "01-proyectos/alfa/Alfa.md"\nallow_write = false\n`;
    writeFileSync(marker, binding);
    const rpc = open(root, setup, join(root, "linked.jsonl"));
    try {
      assert.match(await menu(rpc, [/\[ \] Beta/, /Aplicar$/], /Principal: Alfa/), /Fuentes adicionales activas: 1/);
      assert.deepEqual(await rpc.request("new_session"), { cancelled: false });
      assert.deepEqual(await consult(rpc, [...discover, ["list", {}]]), [
        { status: "listed", principal: { title: "Alfa" }, sources: [enabled[1]] },
        { status: "listed", notes: [{ note_id: note, title: name }] },
      ]);
      assert.equal(readFileSync(marker, "utf8"), binding);
      assert.deepEqual(snapshot(setup.vault), expectedVault);
    } finally { await rpc.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
