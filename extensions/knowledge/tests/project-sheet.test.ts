import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { projectSheetView } from "../project-sheet.ts";

const cli = process.env.SS_TEST_PI_CLI, brain = process.env.SS_TEST_BRAIN_PROJECT_EDIT_EXE;
const local = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

test("Pi's native text renders and scrolls the sheet within the terminal width, using the active keys", { skip: !cli }, async () => {
  const ui: typeof import("@earendil-works/pi-tui") = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href);
  const keys = new ui.KeybindingsManager(ui.TUI_KEYBINDINGS, { "tui.select.pageDown": "f6" });
  const term = { rows: 16 };
  let renders = 0;
  const make = (signal: AbortSignal) => {
    const source = Array.from({ length: 25 }, (_, i) => `Renglón ${String(i + 1).padStart(2, "0")} · Café 漢字`).join("\n");
    let closed = false;
    const view = projectSheetView(ui, "Ficha · Proyecto de prueba", source, () => !signal.aborted, signal)(
      { terminal: term, requestRender: () => { renders++; } } as Parameters<ReturnType<typeof projectSheetView>>[0],
      { fg: (_color: string, text: string) => text, bold: (text: string) => text } as Parameters<ReturnType<typeof projectSheetView>>[1],
      keys, () => { closed = true; },
    );
    return { view, closed: () => closed };
  };
  const abort = new AbortController(), { view, closed } = make(abort.signal);
  try {
    const first = view.render(88);
    assert.match(first[0], /Ficha · Proyecto de prueba/);
    assert.match(first[1], /Renglón 01 · Café 漢字/);
    assert.match(first.at(-1)!, /Solo lectura.*1–6\/25/);
    view.handleInput!("\x1b[6~"); // default page-down was remapped
    assert.equal(view.render(88)[1], first[1]);
    view.handleInput!("\x1b[17~"); // F6
    assert.match(view.render(38)[1], /Renglón 07/);
    view.handleInput!("\x1b[A");
    assert.match(view.render(38)[1], /Renglón 06/);
    term.rows = 10;
    const narrow = view.render(19);
    assert.ok(narrow.every(line => ui.visibleWidth(line) <= 19));
    assert.ok(narrow.length <= 5);
    assert.equal(renders, 2);
    view.handleInput!("\x1b");
    assert.equal(closed(), true);
  } finally { view.dispose(); }
  const cleared = make(abort.signal);
  try {
    abort.abort();
    assert.equal(cleared.closed(), true);
    assert.deepEqual(cleared.view.render(38), []);
  } finally { cleared.view.dispose(); }
});

test("disposable Pi + Brain: view a linked sheet with only Memory read enabled, without adding chat messages or changing files", { skip: !cli || !brain, timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "ss-project-reader-"));
  try {
    const work = join(root, "work"), vault = join(root, "vault"), profile = join(root, "profile"), config = join(root, ".config", "brain");
    for (const dir of [work, profile, config, ...["00-limbo", "01-proyectos/test/notas", "02-areas", "03-recursos", "04-archivo", "99-sistema/plantillas", "99-sistema/documentacion"].map(path => join(vault, path))]) mkdirSync(dir, { recursive: true });
    const title = "Proyecto de prueba", id = "11111111-1111-4111-8111-111111111111", path = "01-proyectos/test/Proyecto de prueba.md";
    const marker = join(work, ".brain.toml"), doc = join(vault, path), note = join(vault, "01-proyectos/test/notas/Sample.md");
    const binding = `binding_version = 2\n[principal_project]\nproject_id = "${id}"\nproject_path = "${path}"\nallow_write = false\n`;
    const body = "## Summary\r\n\r\nDescripción · Café 漢字.\r\n\r\n## Objective\r\n\r\nUna ficha.\r\n\r\n## Scope\r\n\r\nSolo prueba.\r\n";
    const markdown = `---\r\nbrain_type: project\r\nbrain_version: 1\r\nbrain_id: ${id}\r\ntitle: ${title}\r\n# Private metadata\r\n---\r\n${body}`;
    const noteText = "Nota sintética que no debe consultarse ni cambiarse.\n";
    writeFileSync(join(config, "config.toml"), `config_version = 1\nvault_path = ${JSON.stringify(vault)}\n`);
    writeFileSync(marker, binding); writeFileSync(doc, markdown); writeFileSync(note, noteText);
    const tree = readdirSync(vault, { recursive: true }).sort();

    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, TEMP: root, TMP: root,
      PI_CODING_AGENT_DIR: profile, NO_UPDATE_NOTIFIER: "1", BRAIN_BIN: brain };
    const child = spawn(process.execPath, [cli!, "--mode", "rpc", "--offline", "--no-session", "--approve", "--no-extensions",
      "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files", "-e", local("./fixtures/project-edit-provider.ts"),
      "-e", local("../../memory/index.ts"), "-e", local("../index.ts"), "--tools", "ss_memory_read", "--model", "ss-project-edit-fixture/deterministic"], { cwd: work, env, stdio: "pipe" });
    const closed = new Promise<number | null>((ok, fail) => { child.once("error", fail); child.once("close", ok); });
    child.stdin.on("error", () => {});
    let stderr = "", selected = false, completed = false, checked = false;
    child.stderr.setEncoding("utf8").on("data", s => { stderr = (stderr + s).slice(-4096); });
    const timer = setTimeout(() => child.kill(), 18_000);
    const lines = createInterface({ input: child.stdout });
    const send = (request: object) => child.stdin.write(JSON.stringify(request) + "\n");
    const notices: string[] = [];
    try {
      send({ type: "prompt", id: "view", message: "/ss-project" });
      for await (const line of lines) {
        const event = JSON.parse(line);
        assert.ok(!["agent_start", "turn_start", "tool_execution_start"].includes(event.type));
        if (event.type === "extension_ui_request") {
          if (event.method === "select") {
            assert.equal(selected, false);
            assert.equal(event.title, `Proyecto de esta carpeta · ${title}`);
            assert.deepEqual(event.options, ["1. Ver ficha"]);
            send({ type: "extension_ui_response", id: event.id, value: event.options[0] });
            selected = true;
          } else if (event.method === "notify") notices.push(event.message);
          else assert.ok(!["input", "editor", "confirm"].includes(event.method));
        }
        if (event.type === "response" && event.id === "view") {
          assert.equal(event.success, true); assert.equal(event.data?.disposition, "handled");
          completed = true;
          send({ type: "get_messages", id: "history" });
        }
        if (event.type === "response" && event.id === "history") {
          assert.equal(event.success, true); assert.deepEqual(event.data.messages, []);
          checked = true;
          child.stdin.end();
        }
      }
      assert.equal(await closed, 0, stderr);
      assert.ok(selected && completed && checked, stderr);
      assert.deepEqual(notices, [`Ficha · ${title} · Solo lectura\n\n${body.replaceAll("\r\n", "\n")}`]);
      for (const [file, before] of [[marker, binding], [doc, markdown], [note, noteText]]) assert.deepEqual(readFileSync(file), Buffer.from(before));
      assert.deepEqual(readdirSync(vault, { recursive: true }).sort(), tree);
      assert.deepEqual(readdirSync(work), [".brain.toml"]);
    } finally { clearTimeout(timer); lines.close(); child.stdin.end(); if (child.exitCode === null && child.signalCode === null) child.kill(); await closed; }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 4 }); }
});
