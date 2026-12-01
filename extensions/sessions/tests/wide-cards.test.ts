import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Component, Terminal } from "@earendil-works/pi-tui";
import { registerBlocks } from "../../blocks/index.ts";

const cli=process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const onlyWithPi={skip:!cli};
async function host() {
  const dir=dirname(cli!), dist=/[\\/]bundle$/.test(dir) ? dirname(dir) : dir;
  const base=join(dist,"modes","interactive","theme");
  const {loadThemeFromPath}=await import(pathToFileURL(join(base,"theme.js")).href);
  const ui=await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const theme=(name: string, mode="truecolor")=>loadThemeFromPath(join(base,name+".json"),mode);
  const events=new Map<string,Function[]>(); let resolver: Function;
  registerBlocks({registerToolRenderer(r: Function){resolver=r;}, on(k: string,f: Function){events.set(k,[...events.get(k)??[],f]);},getSettings:()=>({})} as unknown as ExtensionAPI,ui);
  const row=(name: string,args: unknown,result: unknown,open=false,id=name) => {
    const renderer=resolver(name,()=>undefined), ctx={args,toolCallId:id,state:{},isPartial:false,isError:false,expanded:open,showImages:true,outputPad:1,invalidate(){}};
    return renderer.renderResult(result,{isPartial:false,expanded:open},current,ctx) as Component;
  };
  let current=theme("dark");
  return {ui,theme:(name: string,mode?: string)=>current=theme(name,mode),row,events,tool:(name: string)=>resolver(name,()=>undefined)};
}
const text=(s: string)=>({type:"text",text:s});
const path="src/interfaz/tarjetas/espaciado.ts", deniedPath="configuracion/temas/preferencias.local.json";
const args={path,edits:[{oldText:"margen = 1",newText:"margen = 3"}]};
const edit={content:[text("Edición aplicada.")],details:{diff:"- margen = 1\n+ margen = 3"}};
const memory=(details: object)=>({content:[text(JSON.stringify(details))],details});

test("wide cards: symmetric margins, adjacent detail, full path and recorded diff before input",onlyWithPi,async()=>{
  const f=await host();
  for (const [width,margin] of [[88,3],[38,2]]) for (const [look,mode] of [["dark","truecolor"],["light","256color"]]) {
    f.theme(look,mode);
    for (const open of [false,true]) {
      const lines=f.row("edit",args,edit,open).render(width).map(f.ui.stripTerminalSequences);
      const mark=open?"▾":"▸";
      assert.ok(lines.every(l=>f.ui.visibleWidth(l)===width));
      assert.equal(lines[0]," ".repeat(width));assert.equal(lines.at(-1),lines[0]);
      assert.equal(lines[1].indexOf("📄"),margin);assert.ok(lines[1].includes("Archivo editado"));
      assert.equal(f.ui.visibleWidth(lines[1].split(mark)[0]),width-margin-1);
      const target=width===88?[path]:["src/interfaz/tarjetas/","espaciado.ts"];
      assert.deepEqual(lines.slice(2,2+target.length).map(s=>s.trimEnd()),target.map(s=>" ".repeat(margin+3)+s));
      assert.ok(lines.slice(2,-1).every(l=>l.trim()),"no extra spacers inside the detail");
      if (!open) assert.equal(lines.length,3+target.length);
      else assert.deepEqual(lines.slice(2+target.length,6+target.length).map(s=>s.trim()),["Cambios aplicados","- margen = 1","+ margen = 3","Entrada · edit"]);
    }
    const live=f.row("edit",args,{...edit,details:{status:"denied"},isError:true},true).render(width).map(f.ui.stripTerminalSequences).join("\n");
    assert.ok(!live.includes("Archivo editado")&&!live.includes("Cambios aplicados"));
    const missing=f.row("edit",args,{content:[],details:{}}).render(width).map(f.ui.stripTerminalSequences).join("\n");
    assert.ok(missing.includes("Sin detalle del resultado")&&!missing.includes("Archivo editado"));
  }
});

test("a batch has one frame and triangle; verified groups, full denial and target survive reflow",onlyWithPi,async()=>{
  const f=await host();
  const calls=[{id:"a",name:"read",status:"ok",args:'{"path":"a"}'},{id:"b",name:"read",status:"ok",args:'{"path":"b"}'},
    {id:"c",name:"write",status:"error",args:JSON.stringify({path:deniedPath}),error:"Permiso denegado"}];
  const facts=calls.map(c=>({id:c.id,name:c.name,subject:JSON.parse(c.args).path,notice:c.error??"",level:c.error?"error":"ok",image:false}));
  const result={content:[text("primera\n\nsegunda\n")],details:{calls,ssBlocks:{v:1,facts}}};
  for (const width of [88,38]) {
    const show=(open: boolean)=>f.row("codemode",{code:"text(x)"},result,open).render(width).map(f.ui.stripTerminalSequences);
    const raw=show(false), lines=raw.map(s=>s.trim());
    assert.ok(raw.every(l=>f.ui.visibleWidth(l)===width));
    assert.equal(lines.filter(s=>s.includes("▸")).length,1);assert.match(lines[1],/^<\/> Codemode · 3 acciones/);
    assert.equal(lines[0],"");assert.equal(lines.at(-1),"");assert.ok(lines.slice(1,-1).every(Boolean));
    const r=lines.indexOf("📄 Leer ×2"), w=r+1;
    assert.ok(r>=2);assert.match(lines[w],/^📄 Escribir archivo/);
    const issue=lines.findIndex(l=>l.includes("✗ Permiso denegado"));assert.equal(issue,width===88?w:w+1);
    assert.equal(lines.slice(issue+1,-1).join(""),deniedPath);assert.ok(!lines.join("").includes("…"));
    const opened=show(true).map(l=>l.trim());
    assert.equal(opened.filter(l=>l.includes("▾")).length,1);
    assert.equal(opened.filter(l=>l.includes("Leer · read")).length,2);
    assert.equal(opened[0],"");assert.ok(opened[2],"the first detail follows the title");
    const i=opened.indexOf("primera");
    assert.deepEqual(opened.slice(i),["primera","","segunda","",""],"keep both payload blanks and the separate bottom margin");
  }
});

test("call/result hand-off and hidden read followers add no empty frame or misleading edit headline",onlyWithPi,async()=>{
  const f=await host(), theme=f.theme("dark"), editView=f.tool("edit");
  const ctx={args,toolCallId:"edit",state:{},expanded:false,isPartial:true,isError:false,showImages:true,outputPad:1,invalidate(){}};
  const render=(c: Component)=>c.render(38).map(f.ui.stripTerminalSequences).join("\n");
  const call=editView.renderCall(args,theme,ctx);assert.match(render(call),/Pendiente/);assert.doesNotMatch(render(call),/Archivo editado|▸/);
  const partial=editView.renderResult(edit,{isPartial:true,expanded:false},theme,ctx);
  assert.deepEqual(call.render(38),[]);assert.match(render(partial),/En curso/);assert.match(render(partial),/▸/);assert.doesNotMatch(render(partial),/Archivo editado/);
  assert.match(render(editView.renderResult(edit,{isPartial:false,expanded:false},theme,{...ctx,isPartial:false})),/Archivo editado/);
  const manager={getSessionId:()=>"x",getBranch:()=>[{type:"message",message:{role:"assistant",content:["a","b"].map(id=>({type:"toolCall",id,name:"read"}))}}]};
  for(const fn of f.events.get("session_start")??[])fn(undefined,{mode:"tui",sessionManager:manager,ui:{setWidget(){}}});
  const result={content:[text("texto")]}, a=f.row("read",{path:"uno"},result,false,"a"), b=f.row("read",{path:"dos"},result,false,"b");
  assert.deepEqual(b.render(38),[]);assert.equal(a.render(38).length,3);assert.match(render(a),/Leer ×2/);
});

test("qualified Memory and delivery receipts never become a positive heading just because there is a result",onlyWithPi,async()=>{
  const f=await host(), render=(tool: string,result: unknown,wide=38)=>f.row(tool,{},result).render(wide).map(f.ui.stripTerminalSequences).map(s=>s.trim());
  const saved=render("ss_memory_save",memory({status:"saved",read_back:"confirmed",revision:"12"}));
  assert.match(saved[1],/Memoria guardada/);assert.equal(saved[2],"Relectura confirmada · rev. 12");
  for (const data of [{status:"saved",read_back:"unavailable",scope_changed:true,write_paused:true},{status:"save_unconfirmed",write_paused:true}]) {
    const lines=render("ss_memory_save",memory(data));assert.match(lines[1],/Guardar memoria/);assert.ok(!lines.join("").includes("Memoria guardada"));
    const rest=lines.slice(2,-1).join(" ").trim();assert.match(rest,/Escritura pausada/);
    assert.match(rest,data.status==="saved"?/relectura no confirmada/:/Guardado sin confirmar/);
    for (const width of [1,7,22]) {
      const narrow=render("ss_memory_save",memory(data),width).join(" ");
      assert.match(narrow,/!/);assert.doesNotMatch(narrow,/Memoria guardada/);
    }
  }
  const sent=render("ss_sessions_send",{content:[text("ack")],details:{status:"accepted",peerName:"Diseño"}}).join(" ");
  assert.match(sent,/Aceptado para entrega/);assert.match(sent,/→ Diseño/);assert.doesNotMatch(sent,/Entregado|Leído/);
});

test("Pi fullscreen draws the original two-cell stamps for the new result headlines at both margins",onlyWithPi,async()=>{
  const f=await host(),ui=f.ui;ui.setCapabilities({images:"kitty",trueColor:true,hyperlinks:true});
  const noop=()=>{};const terminal={columns:38,rows:26,kittyProtocolActive:false,start:noop,stop:noop,moveBy:noop,hideCursor:noop,showCursor:noop,
    write:noop,setTitle:noop,clearScreen:noop,clearLine:noop,clearFromCursor:noop,setProgress:noop,setProgramStatus:noop,async drainInput(){}} satisfies Terminal;
  const tui=new ui.TuiAltScreen(terminal);let widget: (Component & {dispose?():void})|undefined;
  const ctx={mode:"tui",sessionManager:{getSessionId:()=>"test",getBranch:()=>[]},ui:{setWidget(_s: string,make: Function){widget=make(tui);}}};
  try {
    for(const fn of f.events.get("session_start")??[])fn(undefined,ctx);
    let open=false;const examples=()=>[f.row("edit",args,edit,open),f.row("write",{path:"a"},{content:[text("Escrito")]},open),
      f.row("ss_memory_save",{},memory({status:"saved",read_back:"confirmed"}),open)];
    tui.addChild({render:w=>examples().flatMap(c=>c.render(w)),invalidate(){}});if(widget)tui.addChild(widget);tui.start();
    for (const width of [38,88]) for(open of [false,true]) {
      terminal.columns=width;terminal.rows=80;tui.requestRender();tui.renderNow();
      const screen=tui.getScreenLines();
      const pngs=new Set<string>();
      for(const title of ["Archivo editado","Archivo escrito","Memoria guardada"]) {
        const line=screen.find(s=>s.includes(title));assert.ok(line,title);
        const stamp=/\x1b\[(\d+)G\x1b_Ga=T,[^;]*,c=2,r=1,[^;]+;([A-Za-z0-9+/=]+)\x1b\\/u.exec(line);
        assert.ok(stamp,title);assert.equal(Number(stamp[1]),width===38?3:4);assert.equal(ui.getPngDimensions(stamp[2])?.widthPx,77);pngs.add(stamp[2]);
        assert.equal(ui.visibleWidth(line),width);assert.ok(ui.stripTerminalSequences(line).startsWith(" ".repeat((width===38?2:3)+3)+title));
      }
      assert.equal(pngs.size,3);
    }
  } finally { tui.stop({preserveScreen:true});widget?.dispose?.();ui.resetCapabilitiesCache(); }
});
