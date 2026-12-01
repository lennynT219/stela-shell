import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Terminal } from "@earendil-works/pi-tui";
import { batchLines } from "../../blocks/batches.ts";
import { expandedTool } from "../../blocks/expanded.ts";
import type { Line } from "../../blocks/families.ts";
import { paintCard } from "../../blocks/paint.ts";
import { mountChatColors } from "../chat-colors.ts";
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
function colorTerminal(t: TestContext) {
  for (const [key,value] of [["TERM","xterm-256color"],["NO_COLOR",""]]) {
    const previous=process.env[key]; process.env[key]=value;
    t.after(()=>{if(previous===undefined) delete process.env[key]; else process.env[key]=previous;});
  }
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
        assert.equal(view.render(38),lines,"same frame is reusable");
      }
    } finally {off();ui.setCapabilityOverrides({});}
  }
});

test("stream growth and resize rescale the same reply, without painting thought, diagnostics or a new box",withPi,async()=>{
  const {host,ui,select,mount}=await fixture();select("dark","truecolor");const off=mount(),view=new host.AssistantMessageComponent();
  const thought={type:"thinking" as const,thinking:"Pensamiento"};
  const a="Primera con palabras que se ajustan cuando el chat se estrecha.", b="Última frase sin recortar.";
  try {
    view.updateContent(msg([text("Inicio")]),true); assert.deepEqual(view.render(38).flatMap(l=>rail.exec(l)?.[1]??[]),["2;77;207;255"]);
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

test("compact cards start at their title, keep lateral margins and retain only the blank lines in the content",withPi,async t=>{
  colorTerminal(t);const {ui,select}=await fixture();
  const row:Line={family:"files",tool:"read",verb:"Leer",subject:"tema/colores.txt",level:"ok",notice:""};
  const saved:Line={family:"memory",tool:"ss_memory_save",verb:"Guardar",subject:"rev. 2",level:"ok",notice:"Guardada · verificada"};
  const result={content:[text("Primera\n\nÚltima\n")]};
  try {
    for (const [look,mode] of [["dark","truecolor"],["light","256color"]]) for (const [w,left] of [[38,2],[88,3]]) {
      const theme=select(look,mode), raw=paintCard(ui,theme,[row],w,1), plain=raw.map(ui.stripTerminalSequences);
      assert.deepEqual(plain.map(l=>l.trim()),["📄 Leer"+" ".repeat(w-2*left-ui.visibleWidth("📄 Leer")-1)+"▸",row.subject]);
      assert.equal(plain[0].search(/\S/u),left);assert.equal(ui.visibleWidth(plain[0].split("▸")[0]),w-left-1);
      assert.ok(plain.every(l=>ui.visibleWidth(l)===w));
      const group=paintCard(ui,theme,[{...row,groupCount:2,subject:"×2"}],w,1,"group");assert.equal(group.length,1);
      assert.match(ui.stripTerminalSequences(group[0]),/Leer ×2/);assert.ok(rail.test(group[0]),"a one-row card keeps its family edge");
      assert.deepEqual(paintCard(ui,theme,[],w,1,"group"),[]);
      const savedLines=paintCard(ui,theme,[saved],w,1).map(ui.stripTerminalSequences);assert.equal(savedLines.length,2);
      assert.match(savedLines[0],/Memoria guardada/);assert.match(savedLines[1],/Relectura confirmada · rev\. 2/);
      const open=expandedTool(ui,theme,{name:"read",row,args:{path:row.subject},result,partial:false,pad:1,grouped:()=>false}).render(w).map(l=>ui.stripTerminalSequences(l).trim());
      assert.match(open[0],/Leer.*▾/u);assert.notEqual(open[1],"");assert.deepEqual(open.slice(-4),["Primera","","Última",""]);
    }
  } finally {ui.setCapabilityOverrides({});}
});

test("one compact Codemode edge covers the denial and wrapped path, not a new frame per child",withPi,async t=>{
  colorTerminal(t);const {ui,select}=await fixture(), theme=select("dark","truecolor");
  const path="configuracion/temas/preferencias.local.json";
  const row:Line={family:"code",tool:"codemode",verb:"Codemode",subject:"2 acciones",notice:"Revisar resultados",level:"warn"};
  const calls=[{id:"1",name:"read",args:'{"path":"x"}',status:"ok"},{id:"2",name:"write",args:JSON.stringify({path}),status:"error",error:"Permiso denegado"}];
  const facts=calls.map(c=>({id:c.id,name:c.name,subject:JSON.parse(c.args).path,notice:c.error??"",level:c.error?"error":"ok",image:false}));
  const result={content:[text("Primera\n\nÚltima")],details:{calls,ssBlocks:{v:1,facts}}};
  try {
    for (const open of [false,true]) {
      const children=batchLines(result.details,[],open);
      const frame=open?expandedTool(ui,theme,{name:"codemode",row,args:{code:"text(1)"},result,children,partial:false,pad:1,grouped:()=>true}).render(38):paintCard(ui,theme,[row,...children],38,1,"group");
      const lines=frame.map(l=>ui.stripTerminalSequences(l).trim());
      assert.match(lines[0],/^<\/> Codemode/u);assert.ok(lines[1]);assert.ok(lines.some(l=>l.includes("Permiso denegado")));
      assert.equal(frame.filter(l=>l.includes("\x1b[48;2;129;167;234m ")).length,1);assert.match(frame.at(-1)!,/^\x1b\[48;2;25;44;77m/u);
      if(open) assert.deepEqual(lines.slice(-3),["Primera","","Última"]);else {assert.ok(lines.every(Boolean));assert.equal(lines.slice(-2).join(""),path);}
    }
  } finally {ui.setCapabilityOverrides({});}
});
