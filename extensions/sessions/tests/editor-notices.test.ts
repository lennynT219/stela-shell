import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { editorKeyLabel, editorNoticeRows, noticeInk } from "../editor-notice-style.ts";
import { mountEditorQueue } from "../editor-queue.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
async function fixture(look = "dark", mode = "truecolor") {
  const base = dirname(cli!);
  const themes = join(/[\\/]bundle$/u.test(base) ? dirname(base) : base, "modes/interactive/theme");
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const { loadThemeFromPath } = await import(pathToFileURL(join(themes, "theme.js")).href);
  const theme = loadThemeFromPath(join(themes, `${look}.json`), mode);
  return { ui, theme, plain: (rows: readonly string[]) => rows.map(s => ui.stripTerminalSequences(s).trimEnd()) };
}

test("the editor combines the native spinner and effective keys only when they fit; other statuses stay native", { skip: !cli }, async () => {
  const { ui, theme, plain } = await fixture();
  const status = "   ⠹ Working     ", parts = ["Intro: ahora", "Ctrl+Q: después"];
  assert.deepEqual(plain(editorNoticeRows(status, parts, 70, theme, ui)), [" ⠹ Trabajando · Intro: ahora · Ctrl+Q: después"]);
  assert.deepEqual(plain(editorNoticeRows(status, parts, 38, theme, ui)), [" ⠹ Trabajando", " Intro: ahora · Ctrl+Q: después"]);
  assert.deepEqual(plain(editorNoticeRows(status, [], 38, theme, ui)), [" ⠹ Trabajando"]);
  const compact = "   ⠹ Auto-compacting...     ", custom = "   ○ Checking...  ";
  assert.deepEqual(editorNoticeRows(compact, [], 38, theme, ui), [compact]);
  assert.deepEqual(editorNoticeRows(custom, [], 38, theme, ui), [custom]);
  assert.deepEqual(plain(editorNoticeRows("   ⠙ Working    ↑ 8 more ", [], 38, theme, ui)), [" ⠙ Trabajando    ↑ 8 more"]);
  assert.deepEqual(editorNoticeRows(undefined, [], 38, theme, ui), []);
  assert.equal(editorKeyLabel("alt+up"), "Alt+↑");
});

test("the two accents distinguish their roles in light/dark, RGB/indexed and without color", { skip: !cli }, async () => {
  const old = process.env.NO_COLOR;
  try {
    delete process.env.NO_COLOR;
    for (const [look, mode, now, later] of [
      ["dark", "truecolor", "38;2;77;207;255", "38;2;203;177;244"],
      ["light", "truecolor", "38;2;0;96;135", "38;2;103;64;144"],
      ["dark", "256color", "38;5;45", "38;5;183"], ["light", "256color", "38;5;25", "38;5;54"],
    ]) {
      const { theme } = await fixture(look, mode);
      assert.ok(noticeInk(theme, "now", "ahora").startsWith(`\x1b[${now}m`));
      assert.ok(noticeInk(theme, "later", "después").startsWith(`\x1b[${later}m`));
      process.env.NO_COLOR = "1";
      assert.equal(noticeInk(theme, "now", "ahora"), "ahora");
      assert.equal(noticeInk(theme, "later", "después"), "después");
      delete process.env.NO_COLOR;
    }
  } finally { if (old === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = old; }
});

test("only the verified native queue rows are relabelled before truncating; native layout, shell, draft and keys are not changed", { skip: !cli }, async () => {
  const { ui, theme, plain } = await fixture();
  const { Container, Spacer, TruncatedText } = ui;
  class Editor extends Container {}
  class Bash { render() { return ["Steering: shell output", "line 2"]; } invalidate() {} }
  const [document, queue, status, widgets, editor, lower, footer] = Array.from({length: 7}, () => new Container());
  for (let i = 0; i < 3; i++) document.addChild(new Container());
  editor.addChild(new Editor());
  const tui = {children: [document, queue, status, widgets, editor, lower, footer]};
  const native = (s: string) => new TruncatedText(theme.fg("dim", s), 1, 0);
  const message = native("Steering: café 漢字\ntexto completo");
  const after = native("Follow-up: revisión final de los resultados");
  const hint = native("↳ Alt+Q to edit all queued messages");
  const foreign = native("Steering: widget");
  widgets.addChild(foreign);
  for (const node of [new Bash(), new Spacer(1), message, after, hint, new Bash()]) queue.addChild(node);
  const raw = queue.render(38), kids = queue.children.slice(), source = Reflect.get(message, "text");
  let key: string | undefined = "alt+q";
  const host = {CustomEditor: Editor, BashExecutionComponent: Bash} as unknown as Parameters<typeof mountEditorQueue>[1];
  assert.equal(mountEditorQueue({children: [queue]} as any, host, ui, theme, () => key), undefined);
  const dispose = mountEditorQueue(tui as any, host, ui, theme, () => key);
  assert.ok(dispose);
  const rendered = queue.render(38), rows = plain(rendered);
  assert.equal(rendered.length, raw.length);
  assert.deepEqual(rows.slice(0, 3), ["Steering: shell output", "line 2", ""]);
  assert.equal(rows[3], " En cola · ahora: café 漢字");
  assert.match(rows[4], /^ En cola · después: revisión/u);
  assert.equal(rows[5], " ↳ Alt+Q: traer todos al editor");
  assert.deepEqual(rows.slice(6), ["Steering: shell output", "line 2"]);
  assert.ok(rendered.every(s => ui.visibleWidth(s) <= 38));
  assert.equal(plain(widgets.render(38))[0], " Steering: widget");
  assert.deepEqual(queue.children, kids);
  assert.equal(Reflect.get(message, "text"), source);
  assert.equal(Container.prototype.render.call(queue, 38), raw);
  key = "f7";
  assert.equal(plain(queue.render(38))[5], " ↳ F7: traer todos al editor");
  key = undefined;
  assert.equal(plain(queue.render(38))[5].trim(), "");
  queue.removeChild(hint);
  assert.equal(queue.render(38), Container.prototype.render.call(queue, 38));
  queue.children.splice(4, 0, hint);
  dispose();
  assert.equal(Object.hasOwn(queue, "render"), false);
  assert.deepEqual(plain(queue.render(38)), plain(raw));
});
