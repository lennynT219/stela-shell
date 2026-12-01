import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { mountChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const accent = /(?:\x1b\[38;[\d;]+m━){3}\x1b\[39m /g;
const url = "https://example.com/stela";
const message = (content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop") =>
  ({ role: "assistant", stopReason, content }) as AssistantMessage;

async function fixture() {
  const base = dirname(cli!);
  const dist = /[\\/]bundle$/.test(base) ? dirname(base) : base;
  const themeDir = join(dist,"modes","interactive","theme");
  const host = await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes = await import(pathToFileURL(join(themeDir,"theme.js")).href);
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const select = (name: string, mode: string) => {
    ui.setCapabilityOverrides({ trueColor: mode === "truecolor", hyperlinks: true });
    themes.setThemeInstance(themes.loadThemeFromPath(join(themeDir,`${name}.json`),mode));
  };
  return { host, ui, theme: themes.theme, select };
}

test("a single horizontal accent keeps Pi's link, heading and surrounding layout", { skip: !cli }, async () => {
  const { host, ui, theme, select } = await fixture();
  const source = `# Inicio [guía](${url})\n\nSegundo párrafo.\n\n\`\`\`js\nconst ejemplo = 42;\n\`\`\``;
  const content = message([{ type: "text", text: source }]);
  for (const [name,mode,stops] of [
    ["dark","truecolor",["2;41;157;240","2;77;207;255","2;140;234;255"]],
    ["light","truecolor",["2;0;85;142","2;0;96;135","2;23;104;139"]],
    ["dark","256color",["5;39","5;45","5;123"]],
    ["light","256color",["5;19","5;25","5;24"]],
  ] as const) {
    select(name,mode);
    const unaccented = mountChatColors(host,ui)!;
    const reference = new host.AssistantMessageComponent(content).render(54);
    unaccented();
    const off = mountChatColors(host,ui,() => theme)!;
    try {
      const component = new host.AssistantMessageComponent(content);
      const screen = component.render(54);
      const matches = screen.join("\n").match(accent) ?? [];
      assert.deepEqual(matches,[stops.map(s => `\x1b[38;${s}m━`).join("") + "\x1b[39m "]);
      const row = screen.findIndex(line => ui.stripTerminalSequences(line).includes("Inicio guía"));
      const body = ui.stripTerminalSequences(screen[row]);
      assert.match(body.trimStart(),/^━━━ .*Inicio guía/u);
      const col = ui.visibleWidth(body.slice(0,body.indexOf("guía")));
      assert.equal(ui.getOsc8LinkAtColumn(screen[row],col),url);
      assert.equal(ui.getOsc8LinkAtColumn(screen[row],body.indexOf("━")),undefined);
      assert.deepEqual(screen.map(line => line.replace(accent,"").trimEnd()),reference.map(line => line.trimEnd()));
      assert.equal(component.render(54),screen);
      assert.equal(new host.AssistantMessageComponent(content).render(9).join("\n").match(accent),null);
      assert.equal(new host.UserMessageComponent(source).render(54).join("\n").match(accent),null);
      assert.equal(new ui.Markdown(source,1,0,host.getMarkdownTheme()).render(54).join("\n").match(accent),null);
      assert.equal(content.content[0].type === "text" && content.content[0].text,source);
    } finally { off(); ui.setCapabilityOverrides({}); }
  }
});

test("the first visible text gets the accent during streaming and after a narrow reflow", { skip: !cli }, async () => {
  const { host, ui, theme, select } = await fixture();
  select("dark","truecolor");
  const off = mountChatColors(host,ui,() => theme)!;
  const width = 22;
  const thinking = { type: "thinking", thinking: "Pensamiento de prueba" } as const;
  const tool = { type: "toolCall", id: "test-read", name: "read", arguments: { path: "sample.txt" } } as const;
  const text = "Inicio azul 👩‍💻 norte sur este oeste cerca lejos hasta el final.";
  const reply = new host.AssistantMessageComponent();
  const visible = (lines: readonly string[]) => lines.map(line => ui.stripTerminalSequences(line).trim());
  try {
    reply.updateContent(message([thinking,tool],"toolUse"),true);
    assert.equal(reply.render(width).join("\n").match(accent),null);
    const aborted = new host.AssistantMessageComponent(message([],"aborted"));
    assert.equal(aborted.render(width).join("\n").match(accent),null);
    reply.updateContent(message([thinking,{ type: "text", text: "<!-- invisible -->" },{ type: "text", text: "Inicio azul" }]),true);
    assert.deepEqual(visible(reply.render(width)).filter(line => line.includes("━")),["━━━ Inicio azul"]);
    const finished = message([thinking,{ type: "text", text },{ type: "text", text: "Otro bloque de texto." }]);
    reply.updateContent(finished,true);
    const full = reply.render(width);
    assert.equal(full.join("\n").match(accent)?.length,1);
    const painted = visible(full);
    const first = painted.findIndex(line => line.startsWith("━━━ Inicio"));
    assert.ok(first > 0 && painted.slice(0,first).join(" ").includes("Pensamiento de prueba"));
    const second = painted.findIndex(line => line.startsWith("Otro bloque"));
    assert.ok(second > first);
    assert.equal(painted.slice(first,second).filter(Boolean).join(" ").replace("━━━ ",""),text);
    assert.ok(full.every(line => ui.visibleWidth(line) <= width));
    reply.updateContent(finished,false);
    assert.deepEqual(reply.render(width),full);
    assert.deepEqual(new host.AssistantMessageComponent(finished).render(width),full);
    reply.setHideThinkingBlock(true);
    assert.equal(reply.render(width).join("\n").match(accent)?.length,1);
    assert.deepEqual(visible(reply.render(84)).filter(line => line.includes("━")),[`━━━ ${text}`]);
  } finally { off(); ui.setCapabilityOverrides({}); }
});
