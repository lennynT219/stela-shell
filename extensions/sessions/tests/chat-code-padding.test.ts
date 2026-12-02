import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { registerChatActions } from "../chat-actions.ts";
import { createChatBlockStyle } from "../chat-block-style.ts";
import { mountChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;

test("Sonda paints exactly one inset per end and keeps the copy action off the blank rows", {skip:!cli}, async () => {
  const folder = dirname(cli!), dist = /[\\/]bundle$/u.test(folder) ? dirname(folder) : folder;
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const host = await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes = await import(pathToFileURL(join(dist,"modes/interactive/theme/theme.js")).href);
  const theme = themes.loadThemeFromPath(join(dist,"modes/interactive/theme/dark.json"),"truecolor");
  const env = {NO_COLOR:process.env.NO_COLOR, TERM:process.env.TERM};
  delete process.env.NO_COLOR;
  if (process.env.TERM === "dumb") delete process.env.TERM;
  themes.setThemeInstance(theme);
  const style = createChatBlockStyle(ui), unpaint = mountChatColors(host,ui,() => theme,style.ink);
  const chat = new ui.Container(), doc = new ui.Container();
  for (const node of [new ui.Container(),new ui.Container(),chat]) doc.addChild(node);
  const tui = {mode:"fullscreen",children:[doc,...Array.from({length:6},()=>new ui.Container())],requestRender(){},hasOverlay:()=>false} as unknown as TUI;
  const body = "\tlet n=42;\r\n\r\nn;\r\n";
  const content = `Antes.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n\`\`\`ts\r\n${body}\`\`\`\n\nDespués.`;
  const message = {role:"assistant",stopReason:"stop",content:[{type:"text",text:content}]} as AssistantMessage;
  const reply = new host.AssistantMessageComponent(message);
  chat.addChild(reply);
  const pi = {on(){},registerCommand(){}} as unknown as ExtensionAPI;
  const ctx = {sessionManager:{getSessionId:()=>"fixture"},ui:{theme}} as unknown as ExtensionContext;
  const copies: string[] = [];
  const detach = registerChatActions(pi,{...host,async copyToClipboard(s){copies.push(s);}},ui,undefined,style)(tui,ctx);
  try {
    assert.ok(detach && unpaint);
    const fill = "\x1b[48;2;37;34;55m";
    function bgAt(row: string, column: number) {
      let active = "";
      for (const m of row.matchAll(/\x1b\[([\d;]*)m/gu)) {
        if (ui.visibleWidth(row.slice(0,m.index)) > column) break;
        if (m[1] === "0" || m[1] === "49" || !m[1]) active = "";
        else if (m[1].startsWith("48;")) active = m[0];
      }
      return active;
    }
    // Width is unchanged: language + copy label + three spacing cells, or the
    // available 17 content cells when the control needs its own row.
    for (const [width,span,separate] of [[88,28,false],[20,17,true]] as const) {
      const rows = chat.render(width), plain = rows.map(l=>ui.stripTerminalSequences(l).trim());
      const header = plain.findIndex(l=>l.startsWith("TypeScript"));
      const control = plain.findIndex(l=>l.includes("Copiar código"));
      const first = Math.min(header,control)-1, last = plain.indexOf("n;")+1;
      assert.ok(header>=0 && control===header-Number(separate));
      assert.equal(last,header+4); // two code lines and the original blank between them
      assert.equal(plain[first],""); assert.equal(plain[last],""); assert.equal(plain[header+2],"");
      assert.deepEqual(rows.flatMap((l,y)=>l.includes(fill)?[y]:[]),Array.from({length:last-first+1},(_,i)=>first+i));
      for (const row of rows.slice(first,last+1)) {
        assert.equal(bgAt(row,2),fill); assert.equal(bgAt(row,1+span),fill);
        assert.notEqual(bgAt(row,2+span),fill);
      }
      const tableRows = rows.filter(l=>/\x1b\[48;2;(?:41;71;96|30;38;50)m/u.test(l));
      assert.equal(tableRows.length,3,"header, rule and body only; the table gains no inset");
      assert.ok(rows.every(l=>ui.visibleWidth(l)<=width && !l.includes("ss-chat-")));
      const x = ui.stripTerminalSequences(rows[control]).indexOf("⧉");
      const click = (y: number) => reply.handleMouse({type:"click",button:"left",x,y,screenX:x,screenY:y,
        width,height:rows.length,shift:false,ctrl:false,alt:false});
      const before = copies.length;
      click(first); click(last);
      assert.equal(copies.length,before);
      click(control); await new Promise<void>(r=>setImmediate(r));
      assert.equal(copies.length,before+1); assert.equal(copies.at(-1),body);
    }
    assert.deepEqual(message.content,[{type:"text",text:content}]);
  } finally {
    detach?.(); unpaint?.();
    for (const [k,v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
