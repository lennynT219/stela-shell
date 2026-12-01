import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname,join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";
import { mountChatColors,registerChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const withPi = {skip:!cli};
const cases = [ // The three resolved stops of the previous reply accent, not the card's fade-to-fill colors.
  ["dark","truecolor",["2;41;157;240","2;77;207;255","2;140;234;255"]],
  ["light","truecolor",["2;0;85;142","2;0;96;135","2;23;104;139"]],
  ["dark","256color",["5;39","5;45","5;123"]],
  ["light","256color",["5;19","5;25","5;24"]],
] as const;
const cells = (lines: readonly string[]) => lines.flatMap((line,y)=>[...line.matchAll(/\x1b\[48;([\d;]+)m \x1b\[49m/gu)].map(m=>({y,x:m.index,stop:m[1]})));
const text = (s: string) => ({type:"text" as const,text:s});
const msg = (content: AssistantMessage["content"],stopReason: AssistantMessage["stopReason"]="stop") => ({role:"assistant",stopReason,content}) as AssistantMessage;
const link="https://example.com/azul";
async function fixture() {
  const dir=dirname(cli!), dist=/[\\/]bundle$/.test(dir)?dirname(dir):dir, base=join(dist,"modes","interactive","theme");
  const host=await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes=await import(pathToFileURL(join(base,"theme.js")).href);
  const ui=await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const select=(look: string,mode: string)=>{ ui.setCapabilityOverrides({trueColor:mode==="truecolor",hyperlinks:true}); themes.setThemeInstance(themes.loadThemeFromPath(join(base,look+".json"),mode)); };
  const mount=()=>mountChatColors(host,ui,()=>themes.theme)!;
  return {host,ui,select,mount};
}

test("the unboxed left edge reuses the three former blues, with real Markdown, links and OSC 133 boundaries",withPi,async()=>{
  const {host,ui,select,mount}=await fixture();
  const source=`# Inicio\n\n[Lea la guía](${link}) con \`color\`.\n\n\`\`\`ts\nconst x = 42;\n\`\`\``;
  const message=msg([text(source)]);
  for (const [look,mode,stops] of cases) {
    select(look,mode); const off=mount();
    try {
      for (const pad of [0,1,2,4]) {
        const component=new host.AssistantMessageComponent(message,false,undefined,undefined,pad,[],"edge-fixture");
        const lines=component.render(54), decorated=cells(lines), plain=lines.map(ui.stripTerminalSequences);
        const first=plain.findIndex(s=>s.includes("Inicio")), third=first+2;
        assert.deepEqual(decorated.map(m=>m.stop),stops);
        assert.deepEqual(decorated.map(m=>m.y),[first,first+1,third]);
        for (const {x,y} of decorated) assert.equal(ui.visibleWidth(lines[y].slice(0,x)),0,"only column zero");
        const left=Math.max(2,pad);
        assert.equal(plain[first].indexOf("Inicio"),left); assert.equal(plain[third].indexOf("Lea la guía"),left);
        assert.equal(plain[first+1].trim(),""); assert.equal(ui.getOsc8LinkAtColumn(lines[third],left+1),link);
        assert.equal(ui.getOsc8LinkAtColumn(lines[third],0),undefined);
        assert.ok(lines[0].startsWith("\x1b]133;A")); assert.ok(lines.at(-1)?.includes("\x1b]133;C"));
        assert.equal(lines.join("").match(/\x1b\[48;/gu)?.length,3,"no reply-wide background");
        assert.doesNotMatch(plain.join(""),/𜴳|▬▬▬|━━━/u); assert.ok(plain.some(l=>l.includes("const x = 42;")));
        assert.ok(lines.every(l=>ui.visibleWidth(l)<=54)); assert.equal(component.render(54),lines);
      }
      assert.equal((message.content[0] as ReturnType<typeof text>).text,source);
      assert.deepEqual(cells(new host.UserMessageComponent(source).render(54)),[]);
      assert.deepEqual(cells(new ui.Markdown(source,1,0,host.getMarkdownTheme()).render(54)),[]);
    } finally {off();ui.setCapabilityOverrides({});}
  }
});

test("one short opening per assistant message: short streams, adjacent text blocks, hidden thought and replay",withPi,async()=>{
  const {host,ui,select,mount}=await fixture();select("dark","truecolor");const off=mount(),stops=cases[0][2];
  const thought={type:"thinking" as const,thinking:"Pensamiento privado de prueba"},call={type:"toolCall" as const,id:"r",name:"read",arguments:{path:"a"}};
  const comp=new host.AssistantMessageComponent();
  const render=(parts: AssistantMessage["content"],expected: readonly string[])=>{
    comp.updateContent(msg(parts),true);const rows=comp.render(38);assert.deepEqual(cells(rows).map(c=>c.stop),expected);return rows;
  };
  try {
    render([thought,call],[]);assert.deepEqual(cells(new host.AssistantMessageComponent(msg([],"aborted")).render(38)),[]);
    for (const parts of [[text("Una")],[thought,text("<!-- invisible -->"),text("Una")]]) {
      const rows=render(parts,[stops[1]]), marked=ui.stripTerminalSequences(rows[cells(rows)[0].y]);assert.equal(marked.trim(),"Una");
    }
    const two=render([text("Una"),text("Dos")],[stops[0],stops[2]]);assert.deepEqual(cells(two).map(c=>ui.stripTerminalSequences(two[c.y]).trim()),["Una","Dos"]);
    const parts=[thought,text("Una"),text("Dos\nTres\nCuatro"),text("Otro bloque")];
    const full=render(parts,stops);assert.deepEqual(cells(full).map(c=>ui.stripTerminalSequences(full[c.y]).trim()),["Una","Dos","Tres"]);
    assert.deepEqual(new host.AssistantMessageComponent(msg(parts)).render(38),full);
    comp.setHideThinkingBlock(true); assert.deepEqual(cells(comp.render(38)).map(c=>c.stop),stops);
    render([text("Antes"),thought,text("Después")],[stops[1]]);
    assert.deepEqual(cells(comp.render(9)),[]);assert.deepEqual(cells(comp.render(38)).map(c=>c.stop),[stops[1]]);
  } finally {off();ui.setCapabilityOverrides({});}
});

test("native reflow and fullscreen copy keep Unicode and content without rule characters",withPi,async()=>{
  const {host,ui,select,mount}=await fixture();select("dark","truecolor");const off=mount();
  const a="Texto 👩‍💻 一", b="Segunda línea", c="Tercera", message=msg([text([a,b,c].join("\n"))]);
  const noop=()=>{};let key=(_s:string)=>{},copied="";
  const term={columns:38,rows:14,kittyProtocolActive:false,start(onInput:typeof key){key=onInput;},stop:noop,write:noop,moveBy:noop,hideCursor:noop,showCursor:noop,setTitle:noop,clearScreen:noop,clearLine:noop,clearFromCursor:noop,setProgress:noop,setProgramStatus:noop,async drainInput(){}} satisfies Terminal;
  const tui=new ui.TuiAltScreen(term,undefined,undefined,{copyOnSelect:false,copySelection:async v=>{copied=v;return true;}});
  try {
    const reply=new host.AssistantMessageComponent(message);tui.setLayoutRoot(reply);tui.start();tui.renderNow();
    const lines=tui.getScreenLines(), row=lines.findIndex(l=>ui.stripTerminalSequences(l).includes(a));assert.ok(row>=0);
    const mouse=(button:number,x:number,y:number,up=false)=>key(`\x1b[<${button};${x+1};${y+1}${up?"m":"M"}`);
    mouse(0,0,row);mouse(32,2+ui.visibleWidth(c)-1,row+2);mouse(0,2+ui.visibleWidth(c)-1,row+2,true);
    tui.renderNow();assert.ok(await tui.copyActiveSelectionToClipboard());
    assert.deepEqual(copied.split("\n"),[a,b,c].map(s=>"  "+s));assert.doesNotMatch(copied,/\x1b|[▏━▬]/u);
    tui.resetTextSelection();
    const long="Texto 👩‍💻 一 que envuelve por palabras sin perder la última.";
    reply.updateContent(msg([text(long)]));
    for (const w of [18,84,38]) {
      const screen=reply.render(w);assert.ok(screen.every(l=>ui.visibleWidth(l)<=w));
      const words=screen.map(ui.stripTerminalSequences).map(l=>l.trim()).filter(Boolean);
      assert.equal(words.join(" "),long);assert.equal(cells(screen).length,Math.min(3,words.length));
    }
  } finally {tui.stop({preserveScreen:true});off();ui.setCapabilityOverrides({});}
});

test("the gated TUI decoration does not mount without color or in RPC",withPi,async()=>{
  const {host,ui}=await fixture();const events=new Map<string,Function>();
  const pi={on:(k:string,f:Function)=>events.set(k,f)} as unknown as ExtensionAPI;
  const prev=[process.env.NO_COLOR,process.env.TERM], restore=(k:string,v?:string)=>{if(v===undefined)delete process.env[k];else process.env[k]=v;};
  const old=ui.Markdown.prototype.render, native=host.AssistantMessageComponent.prototype.render;
  registerChatColors(pi,host,ui);
  try {
    for (const [mode,noColor,term] of [["tui","1","xterm"],["tui",undefined,"dumb"],["rpc",undefined,"xterm"]]) {
      restore("NO_COLOR",noColor);restore("TERM",term);events.get("session_start")!(undefined,{mode,ui:{}});
      assert.equal(ui.Markdown.prototype.render,old);assert.equal(host.AssistantMessageComponent.prototype.render,native);events.get("session_shutdown")!();
    }
  } finally {events.get("session_shutdown")!();restore("NO_COLOR",prev[0]);restore("TERM",prev[1]);}
});
