import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { mountEditorQueue } from "../editor-queue.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;

test("Pi's system theme relabels the faint queue rows without changing their contents", { skip: !cli }, async () => {
  const base = dirname(cli!), dist = /[\\/]bundle$/u.test(base) ? dirname(base) : base;
  const themes = await import(pathToFileURL(join(dist, "modes/interactive/theme/theme.js")).href);
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  themes.initTheme("system");
  const { theme } = themes, { Container, Spacer, TruncatedText } = ui;
  class Editor extends Container {}
  const slots = Array.from({ length: 7 }, () => new Container());
  const [document, queue, , , editor] = slots;
  for (let i = 0; i < 3; i++) document.addChild(new Container());
  editor.addChild(new Editor());
  const texts = ["Steering: café 漢\ntexto completo", "Follow-up: revisión final", "↳ F10 to edit all queued messages"];
  const wrapped = texts.map(text => theme.fg("dim", text));
  const rows = wrapped.map(text => new TruncatedText(text, 1, 0));
  queue.addChild(new Spacer(1));
  for (const row of rows) queue.addChild(row);

  const host = { CustomEditor: Editor } as unknown as Parameters<typeof mountEditorQueue>[1];
  const tui = { children: slots } as Parameters<typeof mountEditorQueue>[0];
  const detach = mountEditorQueue(tui, host, ui, theme, () => "f10");
  assert.ok(detach);
  try {
    const shown = queue.render(38);
    assert.deepEqual(shown.map(row => ui.stripTerminalSequences(row).trim()), [
      "", "En cola · ahora: café 漢", "En cola · después: revisión final", "↳ F10: traer todos al editor",
    ]);
    assert.ok(shown.every(row => ui.visibleWidth(row) <= 38));
    assert.deepEqual(rows.map(row => Reflect.get(row, "text")), wrapped);

    // A faint wrapper without the matching intensity reset is not Pi's native row.
    queue.removeChild(rows[2]);
    queue.addChild(new TruncatedText(`\x1b[39m\x1b[2m${texts[2]}\x1b[39m`, 1, 0));
    assert.equal(queue.render(38), Container.prototype.render.call(queue, 38));
  } finally { detach(); }
});
