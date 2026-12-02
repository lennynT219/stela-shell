import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { CustomEditor, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { registerPanelEditor } from "../panel-editor.ts";

type EditorFactory = NonNullable<Parameters<ExtensionContext["ui"]["setEditorComponent"]>[0]>;
const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const hint = "Escribe un mensaje…";

async function fixture(mode: "regular" | "fullscreen", kitty = false) {
  const base = dirname(cli!);
  const dist = /[\\/]bundle$/u.test(base) ? dirname(base) : base;
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const host = await import(pathToFileURL(join(dist, "index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes = await import(pathToFileURL(join(dist, "modes/interactive/theme/theme.js")).href);
  themes.initTheme("dark");
  const events = new Map<string, ((event: unknown, ctx: ExtensionContext) => unknown)[]>();
  let create: EditorFactory | undefined, toggles = 0, selecting = false, overlay = false;
  const pi = {
    on(name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) {
      events.set(name, [...events.get(name) ?? [], handler]);
    },
    getSettings: () => ({terminal: {showImages: kitty}}),
  } as unknown as ExtensionAPI;
  const ctx = {mode: "tui", isIdle: () => true, sessionManager: {getSessionId: () => "fixture"}, ui: {
    theme: themes.theme,
    getEditorComponent: () => undefined,
    setEditorComponent: (factory: EditorFactory) => { create = factory; },
    onTerminalInput: () => () => {},
  }} as unknown as ExtensionContext;
  const tui = {mode, terminal: {rows: 32, columns: 38}, requestRender() {}, hasOverlay: () => overlay,
    hasActiveSelection: () => selecting} as unknown as TUI;
  const draw = {...ui, getCapabilities: () => ({images: kitty ? "kitty" as const : null, trueColor: true, hyperlinks: true})};
  const clean = () => { for (const handler of events.get("session_shutdown") ?? []) handler({}, ctx); };
  registerPanelEditor(pi, host.CustomEditor, draw, () => { toggles++; });
  for (const handler of events.get("session_start") ?? []) await handler({}, ctx);
  assert.ok(create);
  const editor = create(tui, themes.getEditorTheme(), ui.getKeybindings()) as CustomEditor;
  editor.focused = true;
  editor.setPaddingX(0); // The native host applies its default to the extension after mounting.
  const cursor = (rows: readonly string[]) => {
    const y = rows.findIndex(row => row.includes(ui.CURSOR_MARKER));
    return {y, x: y < 0 ? undefined : ui.visibleWidth(rows[y].split(ui.CURSOR_MARKER)[0])};
  };
  const click = (x: number, y: number, width: number) => {
    const event = {x, y, width, screenX: x, screenY: y, height: editor.render(width).length, button: "left",
      shift: false, alt: false, ctrl: false} as const;
    editor.handleMouse({...event, type: "press"} as TuiMouseEvent);
    editor.handleMouse({...event, type: "click"} as TuiMouseEvent);
  };
  return {ui, editor, clean, click, cursor, toggles: () => toggles, selecting: (value: boolean) => { selecting = value; },
    overlay: (value: boolean) => { overlay = value; }, plain: (rows: readonly string[]) => rows.map(ui.stripTerminalSequences)};
}

test("the empty-editor hint is display only and leaves Pi's native cursor and Panel control in place", {skip: !cli}, async () => {
  const f = await fixture("fullscreen");
  const width = 38, render = (n = width) => f.editor.render(n), plain = (n = width) => f.plain(render(n));
  try {
    const empty = render(), {x, y} = f.cursor(empty), row = f.plain(empty)[y];
    assert.equal(x, 2);
    assert.ok(row.startsWith(`   ${hint}`));
    assert.ok(row.endsWith(" [Panel] "));
    assert.equal(f.editor.getExpandedText(), "");
    assert.ok(plain(22).some(line => line.includes("Escribe…") && !line.includes(hint)));
    assert.ok(plain(18).every(line => !line.includes("Escribe")));
    f.selecting(true); assert.ok(plain().every(line => !line.includes(hint))); f.selecting(false);
    f.overlay(true); assert.ok(plain().every(line => !line.includes(hint))); f.overlay(false);
    f.click(0, y, width); assert.equal(f.toggles(), 0);
    f.click(row.indexOf("[Panel]"), y, width); assert.equal(f.toggles(), 1);
    f.editor.handleInput(" ");
    assert.equal(f.editor.getText(), " ");
    assert.ok(plain().every(line => !line.includes(hint)));
    f.editor.handleInput("\x7f");
    assert.ok(plain().some(line => line.includes(hint)));
    const submitted: string[] = [];
    f.editor.onSubmit = text => submitted.push(text);
    const text = "Café y 漢字\nDos líneas";
    f.editor.handleInput(`\x1b[200~${text}\x1b[201~`);
    assert.equal(f.editor.getText(), text);
    assert.ok(plain().every(line => !line.includes(hint)));
    f.editor.handleInput("\r");
    assert.deepEqual(submitted, [text]);
    assert.ok(plain().some(line => line.includes(hint)));
  } finally { f.clean(); }
});

test("native padding preserves a blank right cell at the wrap threshold and honors a larger Pi setting", {skip: !cli}, async () => {
  const f = await fixture("regular");
  try {
    const width = 38;
    // Two cells per side, so a dense row has 34 cells for text. Pi may use one
    // right-padding cell for the cursor, but the outermost cell remains blank.
    const one = "x".repeat(34);
    f.editor.setText(one);
    const full = f.editor.render(width), caret = f.cursor(full);
    assert.equal(caret.x, 36);
    assert.equal(f.plain(full)[caret.y], `  ${one}  `);
    f.editor.handleInput("z");
    assert.equal(f.editor.getText(), one + "z");
    const rows = f.plain(f.editor.render(width));
    const first = rows.findIndex(row => row.startsWith(`  ${one}`));
    assert.ok(first >= 0 && rows[first + 1].startsWith("  z"));
    f.editor.setPaddingX(3);
    f.editor.setText("");
    assert.equal(f.cursor(f.editor.render(width)).x, 3);
  } finally { f.clean(); }
});

test("the empty hint and padded text do not move or shrink Stela in Kitty layouts", {skip: !cli}, async () => {
  for (const mode of ["fullscreen", "regular"] as const) {
    const f = await fixture(mode, true);
    const ui = f.ui, old = ui.getCapabilities(), geometry = ui.getCellDimensions();
    ui.setCapabilities({images: "kitty", trueColor: true, hyperlinks: true});
    ui.setCellDimensions({widthPx: 9, heightPx: 18});
    function placement(rows: readonly string[]) {
      return rows.flatMap((row, y) => {
        const i = row.indexOf("\x1b_G");
        return i < 0 ? [] : [{y, x: ui.visibleWidth(row.slice(0, i)),
          size: row.slice(i).match(/(?:^|,)c=(\d+),r=(\d+)/u)?.slice(1).map(Number)}];
      });
    }
    try {
      const width = 54, empty = f.editor.render(width), before = placement(empty);
      assert.ok(f.plain(empty).some(row => row.includes(hint)));
      assert.equal(f.cursor(empty).x, 2);
      assert.equal(before.length, mode === "fullscreen" ? 1 : 4);
      assert.ok(before.every(p => p.x === 45 && p.size?.join("x") === (mode === "fullscreen" ? "8x4" : "8x1")));
      f.editor.handleInput("x");
      assert.equal(f.editor.getText(), "x");
      assert.deepEqual(placement(f.editor.render(width)), before);
      f.click(46, before[0].y + 3, width);
      assert.equal(f.toggles(), 1);
      assert.equal(f.editor.getText(), "x");
    } finally { f.clean(); ui.setCapabilities(old); ui.setCellDimensions(geometry); }
  }
});
