import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";
import { mountChatColors, registerChatColors } from "../chat-colors.ts";
import { replyLayout } from "../reply-edge.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const withPi = { skip: !cli };
const text = (s: string) => ({ type: "text" as const, text:s });
const msg = (content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"]="stop") => ({role:"assistant",content,stopReason}) as AssistantMessage;
const url = "https://example.com/azul";
const rail = /\x1b\[48;([\d;]+)m \x1b\[49m/u;
async function fixture() {
  const dir=dirname(cli!), dist=/[\\/]bundle$/.test(dir)?dirname(dir):dir, base=join(dist,"modes","interactive","theme");
  const host=await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes=await import(pathToFileURL(join(base,"theme.js")).href);
  const ui=await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const select=(name:string,mode:string)=>{
    ui.setCapabilityOverrides({trueColor:mode==="truecolor",hyperlinks:true});
    const theme=themes.loadThemeFromPath(join(base,name+".json"),mode);themes.setThemeInstance(theme);return theme;
  };
  return {host,ui,select,mount:()=>mountChatColors(host,ui,()=>themes.theme)!};
}

test("one full-height gradient spans seven visual rows, including a paragraph gap and consecutive Markdown blocks",withPi,async()=>{
  const {host,ui,select,mount}=await fixture();
  const m=msg([text("Primera\nSegunda\n\nCentro"),text(`Quinta\nSexta\n[Última](${url})`)]);
  // Reference values sampled at thirds on either side of the existing middle stop, not from the renderer.
  const cases=[
    ["dark","truecolor",["2;41;157;240","2;53;174;245","2;65;190;250","2;77;207;255","2;98;216;255","2;119;225;255","2;140;234;255"]],
    ["light","truecolor",["2;0;85;142","2;0;89;140","2;0;92;137","2;0;96;135","2;8;99;136","2;15;101;138","2;23;104;139"]],
    ["dark","256color",["5;39","5;39","5;45","5;45","5;45","5;123","5;123"]],
    ["light","256color",["5;19","5;19","5;25","5;25","5;25","5;24","5;24"]],
  ] as const;
  for (const [name,mode,expected] of cases) {
    select(name,mode); const off=mount();
    try {
      for (const pad of [0,1,3]) {
        const view=new host.AssistantMessageComponent(m,false,undefined,undefined,pad), lines=view.render(38);
        const rows=lines.filter(l=>rail.test(l));
        assert.deepEqual(rows.map(s=>ui.stripTerminalSequences(s).trim()),["Primera","Segunda","","Centro","Quinta","Sexta","Última"]);
        assert.deepEqual(rows.map(l=>rail.exec(l)![1]),expected);
        for (const l of rows) {assert.equal(ui.visibleWidth(l.slice(0,rail.exec(l)!.index)),0);assert.equal(l.match(/\x1b\[48;/gu)?.length,1);}
        assert.equal(ui.getOsc8LinkAtColumn(rows.at(-1)!,Math.max(pad,2)),url);
        assert.equal(ui.getOsc8LinkAtColumn(rows.at(-1)!,0),undefined);
        assert.equal(lines.join("").match(/\x1b\[48;/gu)?.length,rows.length,"the sidebar is the only reply background");
        assert.equal(view.render(38),lines,"same frame is reusable");
      }
      assert.ok(!new host.UserMessageComponent("Texto enviado").render(38).some(l=>rail.test(l)));
      assert.ok(!new ui.Markdown("Fuera de una respuesta",1,0,host.getMarkdownTheme()).render(38).some(l=>rail.test(l)));
    } finally {off();ui.setCapabilityOverrides({});}
  }
});

test("stream growth and resize rescale the same reply, without painting thought, diagnostics or a new box",withPi,async()=>{
  const {host,ui,select,mount}=await fixture();select("dark","truecolor");const off=mount(),view=new host.AssistantMessageComponent();
  const thought={type:"thinking" as const,thinking:"Pensamiento"};
  const a="Primera con palabras que se ajustan cuando el chat se estrecha.", b="Última frase sin recortar.";
  try {
    const call={type:"toolCall" as const,id:"r",name:"read",arguments:{path:"a"}};
    view.updateContent(msg([thought,call],"toolUse"),true);
    assert.ok(!view.render(38).some(l=>rail.test(l)));
    assert.ok(!new host.AssistantMessageComponent(msg([],"aborted")).render(38).some(l=>rail.test(l)));
    view.updateContent(msg([thought,text("<!-- invisible -->"),text("Inicio")]),true);
    const first=view.render(38).filter(l=>rail.test(l));
    assert.deepEqual(first.map(l=>ui.stripTerminalSequences(l).trim()),["Inicio"]);
    assert.deepEqual(first.map(l=>rail.exec(l)![1]),["2;77;207;255"]);
    view.updateContent(msg([text("Inicio"),text("Fin")]),true);assert.deepEqual(view.render(38).flatMap(l=>rail.exec(l)?.[1]??[]),["2;41;157;240","2;140;234;255"]);
    const complete=msg([text(a),thought,text(b)],"length"); view.updateContent(complete,false);
    for(const w of [24,80,32]) {
      const lines=view.render(w),marked=lines.filter(l=>rail.test(l));
      assert.ok(lines.every(l=>ui.visibleWidth(l)<=w));
      assert.equal(marked.map(l=>ui.stripTerminalSequences(l).trim()).join(" "),a+" "+b);
      assert.equal(rail.exec(marked[0])?.[1],"2;41;157;240");assert.equal(rail.exec(marked.at(-1)!)?.[1],"2;140;234;255");
      assert.ok(lines.some(l=>ui.stripTerminalSequences(l).includes("Pensamiento")) && lines.some(l=>ui.stripTerminalSequences(l).includes("truncated")));
      assert.deepEqual(new host.AssistantMessageComponent(complete).render(w),lines);
    }
    const visible=view.render(38).filter(l=>rail.test(l));
    view.setHideThinkingBlock(true);
    assert.deepEqual(view.render(38).filter(l=>rail.test(l)),visible);
    const image="\x1b_Ga=T,f=100;AA==\x1b\\", chunk=new ui.Markdown("sample",1,0,host.getMarkdownTheme());
    const source=["   "," A",image,"  "," B","   "];
    const paint=replyLayout(ui,()=>source), cell=(y:number,h:number)=>`<${y}/${h}>`;
    const parts=paint([chunk],30,2,cell);
    assert.deepEqual(parts.get(chunk),["   ","<0/3>A",image,"<1/3> ","<2/3>B","   "]);
    assert.deepEqual(source,["   "," A",image,"  "," B","   "],"native rows are immutable");
    assert.deepEqual(view.render(9).filter(l=>rail.test(l)),[]);
  } finally {off();ui.setCapabilityOverrides({});}
});

test("native fullscreen copy spans marked paragraphs without copying a border or changing the source",withPi,async()=>{
  const {host,ui,select,mount}=await fixture();select("dark","truecolor");const off=mount();
  const source=`Uno 👩‍💻\nDos\n\n[Guía](${url})\nCinco\n一 fin`, message=msg([text(source)]);
  const noop=()=>{};let key=(_s:string)=>{},copied="";
  const term={columns:38,rows:16,kittyProtocolActive:false,start(onInput:typeof key){key=onInput;},stop:noop,write:noop,moveBy:noop,hideCursor:noop,showCursor:noop,setTitle:noop,clearScreen:noop,clearLine:noop,clearFromCursor:noop,setProgress:noop,setProgramStatus:noop,async drainInput(){}} satisfies Terminal;
  const tui=new ui.TuiAltScreen(term,undefined,undefined,{copyOnSelect:false,copySelection:async value=>{copied=value;return true;}});
  try {
    const reply=new host.AssistantMessageComponent(message,false,undefined,undefined,1,[],"compact-reply");
    tui.setLayoutRoot(reply);tui.start();tui.renderNow();
    const rendered=reply.render(38);assert.ok(rendered[0].startsWith("\x1b]133;A") && rendered.at(-1)?.includes("\x1b]133;C"));
    const rows=tui.getScreenLines(), first=rows.findIndex(s=>ui.stripTerminalSequences(s).includes("Uno"));
    assert.ok(first>=0);assert.equal(rows.filter(s=>rail.test(s)).length,6);
    const mouse=(b:number,x:number,y:number,up=false)=>key(`\x1b[<${b};${x+1};${y+1}${up?"m":"M"}`);
    const end=1+ui.visibleWidth("一 fin");mouse(0,0,first);mouse(32,end,first+5);mouse(0,end,first+5,true);
    tui.renderNow();assert.ok(await tui.copyActiveSelectionToClipboard());
    assert.equal(copied,"  Uno 👩‍💻\n  Dos\n\n  Guía\n  Cinco\n  一 fin");
    assert.equal((message.content[0] as ReturnType<typeof text>).text,source);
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
