import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Terminal } from "@earendil-works/pi-tui";
import { mountChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const withPi = { skip: !cli };
const ink = (line: string) => [...new Set(line.match(/\x1b\[38;[\d;]+m/gu))];
const body = (text: string, thinking?: string) => ({ role: "assistant", stopReason: "stop", content: [
  ...(thinking ? [{ type: "thinking", thinking }] : []), { type: "text", text },
] }) as AssistantMessage;

async function fixture() {
  const base = dirname(cli!), dist = /[\\/]bundle$/.test(base) ? dirname(base) : base;
  const themesPath = join(dist, "modes", "interactive", "theme");
  const host = await import(pathToFileURL(join(dist, "index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const themes = await import(pathToFileURL(join(themesPath, "theme.js")).href);
  const select = (name: "dark" | "light", mode: "truecolor" | "256color") => {
    ui.setCapabilityOverrides({ trueColor: mode === "truecolor", hyperlinks: true });
    themes.setThemeInstance(themes.loadThemeFromPath(join(themesPath, `${name}.json`), mode));
  };
  const find = (lines: readonly string[], text: string) => lines.find(line => ui.stripTerminalSequences(line).includes(text))!;
  const reply = (message: AssistantMessage) => new host.AssistantMessageComponent(message, false, undefined, undefined, 2);
  return { host, ui, select, find, reply, mount: () => mountChatColors(host, ui, () => themes.theme)! };
}

const eyes = ["\x1b[38;2;41;157;240m", "\x1b[38;2;77;207;255m", "\x1b[38;2;140;234;255m"];
const source = ["# Ficha de diseño", "", "## Dónde estamos", "", "Texto del cuerpo.", "", "### Qué sigue", "",
  "Comando: `/reload`", "", "> ## Encabezado citado", "", "```md", "## Dentro del bloque", "```"].join("\n");

test("Pi renders reply subheadings in the inline-code palette, with gold titles and unchanged native layout", withPi, async () => {
  const { host, ui, select, find, reply, mount } = await fixture();
  const message = body(source, "## Encabezado de pensamiento");
  try {
    for (const theme of ["dark", "light"] as const) for (const mode of ["truecolor", "256color"] as const) {
      select(theme, mode);
      const native = reply(message).render(38);
      const restore = mount();
      try {
        const view = reply(message), rows = view.render(38);
        const plain = (lines: readonly string[]) => lines.map(ui.stripTerminalSequences);
        assert.deepEqual(plain(rows), plain(native), "the accent uses existing padding; subtitles don't add rows or change text");
        const command = ink(find(rows, "Comando: /reload"));
        assert.equal(command.length, 3);
        if (theme === "dark" && mode === "truecolor") assert.deepEqual(command, eyes);
        assert.deepEqual(ink(find(rows, "Dónde estamos")), command);
        assert.deepEqual(new Set(ink(find(rows, "Qué sigue"))), new Set(command));
        const gold = ink(find(rows, "Ficha de diseño"));
        assert.equal(gold.length, 1);
        if (theme === "dark" && mode === "truecolor") assert.deepEqual(gold, ["\x1b[38;2;254;201;10m"]);
        for (const text of ["Ficha de diseño", "Texto del cuerpo.", "Encabezado citado", "Encabezado de pensamiento"]) {
          assert.ok(ink(find(rows, text)).every(ansi => !command.includes(ansi)), text);
        }
        assert.deepEqual(ink(find(rows, "Dentro del bloque")), ink(find(native, "Dentro del bloque")));
        const user = new host.UserMessageComponent(source).render(38);
        assert.deepEqual(ink(find(user, "Dónde estamos")), ink(find(user, "Ficha de diseño")));
        assert.equal(view.render(38), rows, "Pi still reuses an unchanged frame");
      } finally { restore(); }
    }
  } finally { ui.setCapabilityOverrides({}); }
});

test("a wrapped streaming subtitle keeps native typography, hyperlinks and the original Markdown on replay", withPi, async () => {
  const { ui, select, find, reply, mount } = await fixture();
  select("dark", "truecolor");
  const restore = mount();
  const url = "https://example.com/guia";
  const heading = "La próxima sección se reparte en varias filas 👩‍💻";
  const markdown = `${heading}\n------------------\n\n## [Guía de uso](${url}) y \`/reload\`\n\nTexto posterior.`;
  const message = body(markdown), view = reply(body("Primer texto"));
  const subtitleRows = (rows: readonly string[]) => rows.slice(rows.findIndex(line => ui.stripTerminalSequences(line).includes("La próxima")),
    rows.findIndex(line => ui.stripTerminalSequences(line).includes("Guía de uso"))).filter(line => ui.stripTerminalSequences(line).trim());
  try {
    view.updateContent(body(`## ${heading}`), true);
    const streamed = view.render(24);
    assert.ok(ink(find(streamed, "La próxima")).includes(eyes[0]));
    view.updateContent(message, false);
    for (const width of [24, 84, 38]) {
      const rows = view.render(width), wrapped = subtitleRows(rows);
      assert.equal(wrapped.map(line => ui.stripTerminalSequences(line).trim()).join(" "), heading);
      assert.equal(wrapped.length > 1, width < 60);
      assert.deepEqual(new Set(ink(wrapped.join("\n"))), new Set(eyes));
      assert.ok(rows.every(s => ui.visibleWidth(s) <= width));
      const link = find(rows,"Guía de uso");
      assert.equal(ui.getOsc8LinkAtColumn(link, 2), url);
      assert.equal(ui.getOsc8LinkAtColumn(link, 2 + ui.visibleWidth("Guía de uso")), undefined);
      assert.deepEqual(ink(find(rows,"Texto posterior.")), []);
      assert.deepEqual(reply(message).render(width), rows);
    }
    ui.setCapabilityOverrides({ trueColor: true, hyperlinks: false });
    assert.ok(find(reply(message).render(84), `Guía de uso (${url})`));
    assert.deepEqual(message.content, [{ type: "text", text: markdown }]);
  } finally { restore(); ui.setCapabilityOverrides({}); }
});

test("native fullscreen copy keeps the subtitle and body as plain text", withPi, async () => {
  const { ui, select, reply, mount } = await fixture();
  select("dark", "truecolor");
  const restore = mount();
  const noop = () => {};
  let input = (_key: string) => {}, copied = "";
  const terminal = { columns: 38, rows: 16, kittyProtocolActive: false,
    start(onInput: typeof input) { input = onInput; }, stop: noop, write: noop, moveBy: noop, hideCursor: noop,
    showCursor: noop, setTitle: noop, clearScreen: noop, clearLine: noop, clearFromCursor: noop,
    setProgress: noop, setProgramStatus: noop, async drainInput() {} } satisfies Terminal;
  const tui = new ui.TuiAltScreen(terminal, undefined, undefined, { copyOnSelect: false,
    copySelection: async value => { copied = value; return true; } });
  try {
    tui.setLayoutRoot(reply(body("# Ficha\n\n## Dónde estamos\n\nUsa `/reload`.")));
    tui.start(); tui.renderNow();
    const lines = tui.getScreenLines().map(ui.stripTerminalSequences);
    const start = lines.findIndex(s => s.includes("Dónde estamos")), end = lines.findIndex(s => s.includes("Usa /reload."));
    assert.ok(start >= 0 && end === start + 2);
    const x = lines[end].indexOf("Usa /reload.") + ui.visibleWidth("Usa /reload.") + 1;
    input(`\x1b[<0;1;${start+1}M`); input(`\x1b[<32;${x};${end+1}M`); input(`\x1b[<0;${x};${end+1}m`);
    tui.renderNow();
    assert.ok(await tui.copyActiveSelectionToClipboard());
    assert.equal(copied, "  Dónde estamos\n\n  Usa /reload.");
  } finally { tui.stop({ preserveScreen: true }); restore(); ui.setCapabilityOverrides({}); }
});
