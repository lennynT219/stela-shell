import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { registerChatActions } from "../chat-actions.ts";
import { createChatBlockStyle } from "../chat-block-style.ts";
import { mountChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const url = "https://example.com/azul";
const table = `| Imagen | Detalle | Ancho |\n| :--- | :---: | ---: |\n| A | Fondo azul | 480 |\n| B | [Morado con texto en dos líneas](${url}) | 240 |\n| C | Gris de reserva | 96 |`;
const tiny = "| 名 |\n| ---: |\n| 7 |";
const tsv = "Imagen\tDetalle\tAncho\nA\tFondo azul\t480\nB\tMorado con texto en dos líneas\t240\nC\tGris de reserva\t96";
const short = "\tconst x = 1;\r\n\r\n";
const longWord = "x".repeat(70), long = `// ${longWord}\n`;
const content = `${table}\n\n${tiny}\n\n\`\`\`ts\r\n${short}\`\`\`\n\n\`\`\`ts\n${long}\`\`\`\n\nFin.`;
const darkCodeFill = "2;37;34;55";

async function fixture(mode: "fullscreen" | "regular", {light = false, markdown = content} = {}) {
  const folder = dirname(cli!), dist = /[\\/]bundle$/u.test(folder) ? dirname(folder) : folder;
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const host = await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes = await import(pathToFileURL(join(dist,"modes/interactive/theme/theme.js")).href);
  const theme = themes.loadThemeFromPath(join(dist,"modes/interactive/theme",light ? "light.json" : "dark.json"), light ? "256color" : "truecolor");
  const env = {NO_COLOR:process.env.NO_COLOR, TERM:process.env.TERM};
  delete process.env.NO_COLOR;
  if (process.env.TERM === "dumb") delete process.env.TERM;
  ui.setCapabilityOverrides({images:null,trueColor:!light,hyperlinks:true});
  themes.setThemeInstance(theme);
  const style = createChatBlockStyle(ui), unpaint = mountChatColors(host,ui,() => theme,style.ink);
  const chat = new ui.Container(), doc = new ui.Container();
  for (const node of [new ui.Container(),new ui.Container(),chat]) doc.addChild(node);
  const tui = {mode,children:[doc,...Array.from({length:6},()=>new ui.Container())],requestRender(){},hasOverlay:()=>false} as unknown as TUI;
  const source = {role:"assistant",stopReason:"stop",content:[{type:"text",text:markdown}]} as AssistantMessage;
  const reply = new host.AssistantMessageComponent(source);
  chat.addChild(reply);
  const ctx = {sessionManager:{getSessionId:()=>"fixture"},ui:{theme}} as unknown as ExtensionContext;
  const copies: string[] = [];
  const pi = {on(){},registerCommand(){}} as unknown as ExtensionAPI;
  const detach = registerChatActions(pi,{...host,async copyToClipboard(s){copies.push(s);}},ui,undefined,style)(tui,ctx);
  assert.ok(detach && unpaint);
  function render(width: number) {
    const rows = chat.render(width), plain = rows.map(s=>ui.stripTerminalSequences(s).trimEnd());
    assert.ok(rows.every(s=>ui.visibleWidth(s)<=width&&!s.includes("ss-chat-")));
    return {rows,plain};
  }
  function bgAt(raw: string, col: number) {
    let active: string | undefined;
    for (const match of raw.matchAll(/\x1b\[([\d;]*)m/gu)) {
      if (ui.visibleWidth(raw.slice(0,match.index)) > col) break;
      if (match[1] === "49" || match[1] === "0" || !match[1]) active = undefined;
      else if (match[1].startsWith("48;")) active = match[1].slice(3);
    }
    return active;
  }
  function span(raw: string, width: number, bg: string, start = 2) {
    let end = start;
    while (end < width && bgAt(raw,end) === bg) end++;
    return end - start;
  }
  function click(x:number,y:number,width:number,height:number) {
    return reply.handleMouse({type:"click",button:"left",x,y,screenX:x,screenY:y,width,height,
      shift:false,alt:false,ctrl:false} satisfies TuiMouseEvent);
  }
  return {ui,source,render,span,click,copies,dispose(){detach();unpaint();ui.setCapabilityOverrides({});
    for (const [k,v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;}};
}

test("wide replies keep each table and code block at its own content width", {skip:!cli}, async()=>{
  const f = await fixture("fullscreen");
  try {
    // Table: 6 + 30 + 5 content cells, two 2-cell gaps and two 2-cell insets.
    // Tiny table: 14-cell button + one space. Short code: 10-cell title +
    // 15-cell button + three spacing cells. Long code: 2 + 3 + 70 + 1 cells.
    for (const width of [88,160]) {
      const {rows,plain} = f.render(width);
      const h = plain.findIndex(l=>l.includes("Imagen")), tinyHead = plain.findIndex(l=>l.includes("名"));
      const headers = plain.flatMap((l,i)=>l.includes("TypeScript")?[i]:[]);
      assert.equal(headers.length,2);
      assert.equal(f.span(rows[h],width,"2;41;71;96"),49);
      assert.equal(plain[h+1].trim().length,49);
      assert.equal(plain[h-1],"");
      assert.match(plain[h-2],/⧉ Copiar tabla$/u);
      assert.equal(f.ui.visibleWidth(plain[h-2]),2+49,"table copy ends at the table edge");
      assert.equal(f.span(rows[tinyHead],width,"2;41;71;96"),15);
      for (const [i,span] of [28,76].entries()) {
        const y = headers[i];
        assert.match(plain[y],/TypeScript +⧉ Copiar código/u);
        assert.equal(f.ui.visibleWidth(plain[y]),2 + span - 1,"code copy has a cell of inset at its own right edge");
        for (const row of rows.slice(y-1,y+(i===0?4:3))) assert.equal(f.span(row,width,darkCodeFill),span);
      }
    }
  } finally {f.dispose();}
});

test("narrow reflow keeps table rows, link targets and the exact copy at the new limits", {skip:!cli}, async()=>{
  const f = await fixture("fullscreen",{light:true});
  try {
    const wide = f.render(160);
    f.click(158,wide.plain.findIndex(l=>l.includes("Copiar tabla")),160,wide.rows.length);
    assert.deepEqual(f.copies,[],"the old window edge is no longer a hit target");
    const width = 38, {rows,plain} = f.render(width);
    const start = plain.findIndex(l=>l.includes("Morado")), after = plain.findIndex(l=>l.includes("Gris de reserva"));
    assert.ok(start>0);
    assert.equal(after-start,4,"two content rows, the lower inset and the next stripe's upper inset");
    assert.equal(plain[start-1],""); assert.equal(plain[start+2],"");
    for (let y=start-1; y<=start+2; y++) assert.equal(f.span(rows[y],width,"5;189"),35);
    for (const [offset,fragment] of ["Morado","en dos líneas"].entries()) {
      const y = start+offset, at = plain[y].indexOf(fragment);
      assert.ok(at>=0);
      assert.equal(f.ui.getOsc8LinkAtColumn(rows[y],at),url);
    }
    const head = plain.findIndex(l=>l.includes("Copiar código"));
    const longRows = plain.filter(l=>/^ *(?:\/\/(?: x*)?|x+)$/u.test(l));
    assert.ok(longRows.length > 1);
    assert.equal(longRows.map(l=>l.trim()).join("").replace(/\s/gu,""),"//"+longWord);
    const sheet = plain.findIndex(l=>l.includes("Copiar tabla"));
    for (const y of [sheet,head]) {
      const x = plain[y].indexOf("⧉");
      f.click(x,y,width,rows.length);
      await new Promise<void>(r=>setImmediate(r));
    }
    assert.deepEqual(f.copies,[tsv,short]);
    assert.equal(f.span(f.render(160).rows.find(l=>l.includes("Imagen"))!,160,"5;153"),49);
  } finally {f.dispose();}
});

test("regular mode does not reserve room for hidden copy buttons", {skip:!cli}, async()=>{
  const f = await fixture("regular");
  try {
    const {rows,plain} = f.render(160);
    assert.equal(f.span(rows[plain.findIndex(l=>l.includes("名"))],160,"2;41;71;96"),6,"one 2-cell CJK column and two insets");
    const header = plain.findIndex(l=>l.trim()==="TypeScript");
    assert.equal(f.span(rows[header],160,darkCodeFill),18,"12-cell statement, tab as three spaces, two-cell code indent, one-cell right inset");
    assert.ok(!plain.some(l=>l.includes("⧉")));
  } finally {f.dispose();}
});

test("Sonda keeps exactly one inset per end and copies only from its control, even on a separate row", {skip:!cli}, async()=>{
  const body = "\tlet n=42;\r\n\r\nn;\r\n";
  const markdown = `Antes.\n\n\`\`\`ts\r\n${body}\`\`\`\n\nDespués.`;
  const f = await fixture("fullscreen",{markdown});
  try {
    // At 88 columns: 10-cell title + 15-cell label + three spacing cells.
    // At 20: the label fits on its own with one inset on either side.
    for (const [width,span,separate] of [[88,28,false],[20,17,true]] as const) {
      const {rows,plain} = f.render(width);
      const header = plain.findIndex(l=>l.trimStart().startsWith("TypeScript"));
      const control = plain.findIndex(l=>l.includes("⧉ Copiar código"));
      assert.ok(header>0 && control>0,plain.join("\n"));
      assert.equal(control,header-Number(separate));
      const first = control-1, last = header+4;
      assert.deepEqual(plain.slice(header+1,last).map(l=>l.trim()),["let n=42;","","n;"]);
      assert.equal(plain[first],""); assert.equal(plain[last],"");
      assert.deepEqual(rows.flatMap((row,y)=>row.includes(`\x1b[48;${darkCodeFill}m`)?[y]:[]),
        Array.from({length:last-first+1},(_,i)=>first+i));
      for (const row of rows.slice(first,last+1)) {
        assert.equal(f.span(row,width,darkCodeFill),span);
        assert.equal(f.span(row,width,darkCodeFill,1),0);
      }
      assert.equal(f.ui.visibleWidth(plain[control]),2+span-1);
      const x = plain[control].indexOf("⧉"), before = f.copies.length;
      for (const y of [first,header+2,last]) f.click(x,y,width,rows.length);
      f.click(plain[header].indexOf("TypeScript"),header,width,rows.length);
      await new Promise<void>(r=>setImmediate(r));
      assert.equal(f.copies.length,before,"neither the blank rows nor the language label copy the block");
      f.click(x,control,width,rows.length);
      await new Promise<void>(r=>setImmediate(r));
      assert.deepEqual(f.copies.slice(before),[body]);
    }
    assert.deepEqual(f.source.content,[{type:"text",text:markdown}]);
  } finally {f.dispose();}
});
