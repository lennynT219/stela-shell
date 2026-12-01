import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Component, Terminal } from "@earendil-works/pi-tui";
import { registerCardIcons } from "../../blocks/card-icons.ts";
import { paintCard } from "../../blocks/paint.ts";
import { action, outcome } from "../../blocks/summary.ts";

const cli=process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const stamp=/\x1b_Ga=T,[^;]*,c=2,r=1,i=\d+;/u;
const titles=["Leer","Archivo editado","Memoria guardada"] as const;
const reply="Una respuesta con texto seleccionable.";
const path="docs/guia.txt";

// Use Pi's real fullscreen layout, mouse selection, clipboard and Kitty frame. No system clipboard or provider.
for (const layout of ["screen","scrolled chat","unavailable row hook"]) test(`card pictograms follow native selection: ${layout}`,{skip:!cli},async()=>{
  const scrollable=layout==="scrolled chat";
  const ui=await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const dir=dirname(cli!), dist=/[\\/]bundle$/.test(dir)?dirname(dir):dir;
  const base=join(dist,"modes","interactive","theme"), {loadThemeFromPath}=await import(pathToFileURL(join(base,"theme.js")).href);
  const theme=loadThemeFromPath(join(base,"dark.json"),"truecolor");
  ui.setCapabilities({images:"kitty",trueColor:true,hyperlinks:true});
  const noop=()=>{};let key=(_s:string)=>{},copied="";
  const terminal={columns:scrollable?88:38,rows:28,kittyProtocolActive:false,start(onInput:typeof key){key=onInput;},stop:noop,write:noop,
    moveBy:noop,hideCursor:noop,showCursor:noop,setTitle:noop,clearScreen:noop,clearLine:noop,clearFromCursor:noop,setProgress:noop,setProgramStatus:noop,async drainInput(){}} satisfies Terminal;
  const tui=new ui.TuiAltScreen(terminal,undefined,undefined,{copyOnSelect:false,copySelection:async s=>{copied=s;return true;}});
  const nativeColumns=Reflect.get(tui,"getSelectionColumns"), nativeFrame=Reflect.get(tui,"applyLineResets");
  if(layout==="unavailable row hook")Object.defineProperty(tui,"getSelectionColumns",{configurable:true,writable:false,value:nativeColumns});
  let start:Function, widget:(Component & {dispose?():void})|undefined;
  const pi={on(event:string,fn:Function){if(event==="session_start")start=fn;},getSettings:()=>({})} as unknown as ExtensionAPI;
  const draw={...ui,cardIcon:registerCardIcons(pi,ui)};
  const doc=new ui.Container(), preamble=scrollable?7:0;
  const rows=[action("read",{path}),outcome("edit",action("edit",{path:"otro.ts"}),{content:[],details:{diff:"-1\n+2"}}),
    outcome("ss_memory_save",action("ss_memory_save",{}),{content:[],details:{status:"saved",read_back:"confirmed"}})];
  if(preamble)doc.addChild(new ui.Text("antes\n".repeat(preamble-1)+"antes",0,0));
  doc.addChild({render:w=>rows.flatMap(r=>paintCard(draw,theme,[r],w,1)),invalidate:noop});
  doc.addChild(new ui.Text(reply+"\nSegunda línea.",0,0));
  if(scrollable)doc.addChild(new ui.Text("después\n".repeat(35),0,0));
  const scroll=new ui.ScrollView(doc,{follow:"none",primary:true,scrollbar:"always"});
  try {
    start!(undefined,{mode:"tui",ui:{setWidget(_key:string,make:(t:typeof tui)=>typeof widget){widget=make(tui);}}});
    if(scrollable){
      // A separate inverse-video rail is not evidence that a chat title is selected.
      const rail={render:()=>Array<string>(terminal.rows).fill("\x1b[7mRAIL\x1b[27m"),invalidate:noop};
      tui.setLayoutRoot(new ui.VStack([{component:new ui.Text("Cabecera fija",0,0),basis:1},
        {component:new ui.HStack([{component:scroll,basis:0,grow:1},{component:rail,basis:4}],{gap:1}),basis:0,grow:1},
        {component:new ui.Text("Borrador fijo",0,0),basis:1}]));
    } else tui.setLayoutRoot(doc);
    tui.start();tui.renderNow();
    if(scrollable){scroll.scrollTo(preamble);tui.requestRender();}
    const frame=()=>{tui.renderNow();return tui.getScreenLines();};
    let lines=frame();
    const line=(word:string)=>{const y=lines.findIndex(l=>ui.stripTerminalSequences(l).includes(word));assert.notEqual(y,-1,word);return y;};
    const expectStamps=(a:boolean,b:boolean,c:boolean)=>{
      lines=frame();assert.deepEqual(titles.map(t=>stamp.test(lines[line(t)])),[a,b,c]);
      assert.ok(lines.every(l=>!l.includes("\x1b_ss-card:"))); // no private annotations in the frame
    };
    const mouse=(b:number,x:number,y:number,release=false)=>key(`\x1b[<${b};${x};${y+1}${release?"m":"M"}`);
    const drag=(from:string,to:string,startX:number,endX:number)=>{mouse(0,startX,line(from));mouse(32,endX,line(to));};
    const clear=()=>{tui.resetTextSelection();expectStamps(true,true,true);};
    expectStamps(true,true,true);
    drag(reply,reply,1,reply.length);
    if(layout==="unavailable row hook"){
      expectStamps(false,false,false);mouse(0,reply.length,line(reply),true);
      assert.ok(await tui.copyActiveSelectionToClipboard());assert.equal(copied,reply);clear();return;
    }
    expectStamps(true,true,true);mouse(0,reply.length,line(reply),true);
    assert.ok(await tui.copyActiveSelectionToClipboard());assert.equal(copied,reply);
    clear();drag(path,path,7,20);mouse(0,20,line(path),true);expectStamps(true,true,true);assert.ok(tui.hasActiveSelection());
    if(scrollable){
      // The rail and the chat share a screen row, but the painted columns are disjoint.
      clear();drag(titles[2],titles[2],terminal.columns-3,terminal.columns);mouse(0,terminal.columns,line(titles[2]),true);
      expectStamps(true,true,true);assert.ok(await tui.copyActiveSelectionToClipboard());assert.equal(copied,"RAIL");
    }
    clear();drag(titles[2],titles[2],12,19);mouse(0,19,line(titles[2]),true);expectStamps(true,true,false);
    assert.ok(ui.stripTerminalSequences(lines[line(titles[2])]).includes("🧠 Memoria guardada"));
    // Backward range including two headings. The read row stays graphical even after the scroll offset changes.
    clear();drag(titles[2],titles[1],27,2);expectStamps(true,false,false);mouse(0,2,line(titles[1]),true);
    if(scrollable){
      scroll.scrollBy(-2);tui.requestRender();expectStamps(true,false,false);
      terminal.columns=60;tui.requestRender();expectStamps(true,false,false);
    }
    assert.ok(await tui.copyActiveSelectionToClipboard());assert.match(copied,/📄 Archivo editado/);assert.match(copied,/🧠 Memoria guardada/);assert.doesNotMatch(copied,/\x1b|Cabecera fija|Borrador fijo/);
    clear();
    if(scrollable){
      key("\x1b[102;6u");for(const s of "Memoria")key(s);expectStamps(false,false,false);key("\x1b");
      scroll.scrollTo(preamble);tui.requestRender();expectStamps(true,true,true);
    }
    const dialog=tui.showOverlay(new ui.Text("Aviso",0,0),{width:6,anchor:"bottom-right"});
    expectStamps(false,false,false);dialog.hide();expectStamps(true,true,true);
  } finally {
    tui.stop({preserveScreen:true});widget?.dispose?.();ui.resetCapabilitiesCache();
    assert.equal(Reflect.get(tui,"getSelectionColumns"),nativeColumns);assert.equal(Reflect.get(tui,"applyLineResets"),nativeFrame);
  }
});
