import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Color } from "@earendil-works/pi-tui";
import { expandedTool } from "../../blocks/expanded.ts";
import { cardPalette } from "../../blocks/palette.ts";
import { paintCard } from "../../blocks/paint.ts";
import { mountChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const fixture = async () => {
  const require = createRequire(cli!);
  const base = dirname(cli!);
  const dist = /[\\/]bundle$/.test(base) ? dirname(base) : base;
  const themeDir = join(dist,"modes","interactive","theme");
  // Keep the components and the theme proxy in the same (unbundled) Pi module graph.
  const host = await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const { theme, loadThemeFromPath, setThemeInstance, setTerminalColors, initTheme } = await import(pathToFileURL(join(themeDir,"theme.js")).href);
  const ui = await import(pathToFileURL(require.resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  return { host, ui, theme, loadTheme: (name: string, mode: string) => loadThemeFromPath(join(themeDir,`${name}.json`),mode), setThemeInstance, setTerminalColors, initTheme };
};
const ink = (lines: string) => [...new Set(lines.match(/\x1b\[38;[\d;]+m/g))];
const displayed = (ansi: string, ui: Awaited<ReturnType<typeof fixture>>["ui"]) => {
  const [,mode,body] = /^\x1b\[(?:38|48);(2|5);([\d;]+)m$/.exec(ansi)!;
  const nums = body.split(";").map(Number);
  return ui.colorToRgb(mode === "5" ? ui.indexedColor(nums[0]) : ui.rgbColor(nums[0],nums[1],nums[2]));
};
function contrast(a: {r:number;g:number;b:number}, b: typeof a) {
  const f = (c: number) => (c /= 255) <= .04045 ? c / 12.92 : ((c+.055)/1.055)**2.4;
  const lum = ({r,g,b}: typeof a) => .2126*f(r)+.7152*f(g)+.0722*f(b);
  const x=lum(a), y=lum(b);
  return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}

const markdown = ["# Encabezado de prueba", "", "`código-👩‍💻-prueba` después.", "", "[Enlace de prueba](https://example.com/color-test)",
  "", "```js", "const fenced = 42;", "```"].join("\n");

test("Pi native chat: yellow headings, blue gradients and a soft gold sent panel, without replacing the theme", {skip:!cli}, async () => {
  const { host, ui, theme, loadTheme, setThemeInstance } = await fixture();
  ui.setCapabilityOverrides({ hyperlinks:true });
  const native = () => [new host.UserMessageComponent(markdown),new host.AssistantMessageComponent({
    role:"assistant",stopReason:"stop",content:[{type:"text",text:markdown}],
  } as AssistantMessage)];
  const render = (w: number) => native().map(component => component.render(w));
  const get = (lines: string[], content: string) => lines.find(line => ui.stripTerminalSequences(line).includes(content))!;
  const off = mountChatColors(host,ui); assert.ok(off);
  try {
    for (const name of ["dark","light"]) for (const mode of ["truecolor","256color"]) {
      setThemeInstance(loadTheme(name,mode));
      const original = theme.getBgAnsi("userMessageBg");
      const outside = new ui.Markdown(markdown,1,0,host.getMarkdownTheme()).render(84);
      for (const width of [38,84]) {
        const lines = render(width);
        const sent = get(lines[0],"Encabezado de prueba"), reply = get(lines[1],"Encabezado de prueba");
        const fill = /^\x1b\[48;[\d;]+m/.exec(sent)?.[0]; assert.ok(fill); assert.notEqual(fill,original);
        assert.doesNotMatch(reply,/\x1b\[48;/);
        const surfaces = [displayed(fill,ui), ui.colorToRgb(ui.parseColor(name === "light" ? "#FFFFFF" : "#1B1C22"))];
        assert.equal(ink(sent)[0],ink(reply)[0]);
        const heading = displayed(ink(reply)[0],ui); assert.ok(heading.r >= heading.g && heading.g > heading.b);
        for (const [i, painted] of lines.entries()) {
          const link = get(painted,"Enlace de prueba"), code = get(painted,"código-👩‍💻-prueba");
          const urlStart = "\x1b]8;;https://example.com/color-test\x1b\\", urlEnd = "\x1b]8;;\x1b\\";
          assert.ok(link.includes(urlStart) && link.includes(urlEnd));
          const linkInk = ink(link.split(urlStart)[1].split(urlEnd)[0]);
          const codeInk = ink(code.split("\x1b[39m")[0]);
          // A user line may also begin with the unchanged body-ink prefix.
          assert.deepEqual(linkInk.slice(-3),codeInk.slice(-3));
          assert.equal(codeInk.slice(-3).length,3);
          for (const fg of codeInk.slice(-3)) {
            const rgb=displayed(fg,ui); assert.ok(rgb.b > rgb.r && rgb.b >= rgb.g);
            assert.ok(contrast(rgb,surfaces[i]) >= 4.5, `insufficient ${mode} contrast`);
          }
          assert.ok(contrast(heading,surfaces[i]) >= 4.5);
          assert.deepEqual(ink(get(painted,"const fenced = 42;")), ink(get(outside,"const fenced = 42;")));
          assert.ok(painted.every(s => ui.visibleWidth(s) <= width));
        }
      }
      assert.equal(theme.getBgAnsi("userMessageBg"),original);
      assert.ok(get(outside,"Encabezado de prueba").includes(theme.getFgAnsi("mdHeading")));
    }
  } finally { off(); ui.setCapabilityOverrides({}); }
  assert.ok(get(render(84)[0],"Encabezado de prueba").includes(theme.getBgAnsi("userMessageBg")));
});

test("system theme: use Pi's current palette across terminal appearance changes", {skip:!cli}, async () => {
  const {host, ui, theme, setTerminalColors, initTheme} = await fixture();
  const off = mountChatColors(host,ui); assert.ok(off);
  try {
    for (const [background, foreground] of [["#454555","#F4F0FA"],["#CAC5BD","#29313E"]]) for (const trueColor of [true,false]) {
      ui.setCapabilityOverrides({trueColor,hyperlinks:true});
      const surface = ui.colorToRgb(ui.parseColor(background));
      setTerminalColors({background:surface,foreground:ui.colorToRgb(ui.parseColor(foreground))}); initTheme("system");
      const message = new host.AssistantMessageComponent({role:"assistant",stopReason:"stop",content:[{type:"text",text:markdown}]} as AssistantMessage);
      const screen = message.render(38);
      assert.equal(theme.name,"system");
      const representative = screen.filter(line => /Encabezado de prueba|código-👩‍💻-prueba|Enlace de prueba/.test(ui.stripTerminalSequences(line)));
      assert.equal(representative.length,3);
      for (const ansi of ink(representative.join("\n"))) assert.ok(contrast(surface,displayed(ansi,ui)) >= 4.5);
    }
  } finally { off(); ui.setCapabilityOverrides({}); setTerminalColors({}); }
});

test("Codemode and grouped reads share the #5B7BE3 tint, distinct from their individual families", {skip:!cli}, async () => {
  const { ui, loadTheme } = await fixture();
  const base = ui.colorToOkhsl(ui.parseColor("#5B7BE3"));
  for (const name of ["dark","light"]) for (const mode of ["truecolor","256color"] as const) {
    const theme = loadTheme(name,mode), palette=cardPalette(theme,ui), color=palette.families.code.bg;
    const bg = (value: Color) => ui.backgroundAnsi(value,mode);
    const group=bg(color);
    if (mode === "truecolor") {
      const native = ui.colorToOkhsl(theme.colors.toolSuccessBg);
      assert.deepEqual(ui.colorToRgb(color),ui.colorToRgb(ui.okhslColor(base.h,native.s,native.l)));
    }
    const rgb=displayed(group,ui); assert.ok(rgb.b > rgb.g && rgb.b > rgb.r);
    for (const [family, style] of Object.entries(palette.families)) {
      if (family !== "code") assert.notEqual(group,bg(style.bg));
      for (const fg of [style.fg,palette.text,palette.warning,palette.error]) {
        const painted=displayed(ui.foregroundAnsi(fg,mode),ui);
        assert.ok(contrast(painted,rgb) >= 4.5 && contrast(painted,displayed(bg(style.bg),ui)) >= 4.5);
      }
    }
    for (const row of [{ family:"code",verb:"Codemode",subject:"",level:"error",notice:"Falló" },
      { family:"files",verb:"Leer",subject:"×2",level:"ok",notice:"" }] as const) {
      assert.ok(paintCard(ui,theme,[row],38,1,"group").every(line => line.startsWith(group)));
      const name=row.family === "code" ? "codemode" : "read";
      const expanded=expandedTool(ui,theme,{name,args:{},row,result:{content:[{type:"text",text:"SINTÉTICO"}]},pad:1,grouped:()=>true}).render(38);
      assert.ok(expanded.every(line => line.startsWith(group)) && expanded.some(line=>line.includes("SINTÉTICO")));
    }
  }
});
