import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Terminal } from "@earendil-works/pi-tui";
import { CARD_ICON_MASKS, CARD_ICON_SIZE } from "../../blocks/card-icon-art.ts";
import { registerCardIcons } from "../../blocks/card-icons.ts";
import { batchLines } from "../../blocks/batches.ts";
import { expandedTool } from "../../blocks/expanded.ts";
import { FAMILIES, TOOLS, type Tool } from "../../blocks/families.ts";
import { paintCard, type Drawing } from "../../blocks/paint.ts";
import { action } from "../../blocks/summary.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const tools = Object.keys(TOOLS) as Tool[];
const art = Object.keys(CARD_ICON_MASKS) as (keyof typeof CARD_ICON_MASKS)[];
const marker = "\x1b_ss-card:";
const deletion = "\x1b_Ga=d,d=a,q=2\x1b\\";
const wireStamp = /\x1b\[(\d+)G\x1b_G(a=T,[^;]+);([A-Za-z0-9+/=]+)\x1b\\/u;
const { widthPx: w, heightPx: h } = CARD_ICON_SIZE;
const mask = (name: typeof art[number]) => inflateSync(Buffer.from(CARD_ICON_MASKS[name],"base64"),{maxOutputLength:w*h});

test("each atlas tool has its own artwork except the two retained text signs", () => {
  assert.deepEqual(art.sort(),tools.filter(name=>name!=="bash" && name!=="codemode").sort());
  assert.equal(new Set(Object.values(CARD_ICON_MASKS)).size,21);
  for (const name of art) {
    const alpha = mask(name);
    assert.equal(alpha.length,w*h,name);
    assert.ok(alpha.includes(0) && alpha.includes(255),name);
  }
});

async function fixture() {
  const dist = /[\\/]bundle$/.test(dirname(cli!)) ? dirname(dirname(cli!)) : dirname(cli!);
  const interactive = join(dist,"modes","interactive");
  const { loadThemeFromPath } = await import(pathToFileURL(join(interactive,"theme","theme.js")).href);
  const { createInteractiveTuiReference } = await import(pathToFileURL(join(interactive,"tui-renderer.js")).href);
  const draw = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const load = (appearance: string, mode: string) => loadThemeFromPath(join(interactive,"theme",`${appearance}.json`),mode) as Theme;
  return { draw, load, createInteractiveTuiReference };
}
function recording(columns: number, rows: number) {
  const output: string[] = [];
  let input = (_value: string) => {};
  const noop = () => {};
  const terminal = {columns,rows,kittyProtocolActive:false,moveBy:noop,hideCursor:noop,showCursor:noop,
    stop:noop,start(onInput: typeof input) { input=onInput; }, write(data: string) { output.push(data); },
    setTitle:noop,clearScreen:noop,clearLine:noop,clearFromCursor:noop,setProgress:noop,setProgramStatus:noop,async drainInput() {} } satisfies Terminal;
  return {terminal,output,key:(data:string)=>input(data)};
}
function mount(tui: unknown, draw: Drawing) {
  const events = new Map<string,((...v: unknown[])=>void)>();
  let widget: Component & { dispose?(): void };
  let showImages = true;
  const pi = {on(name: string, handler: (...v: unknown[])=>void) { events.set(name,handler); },getSettings:()=>({terminal:{showImages}})} as unknown as ExtensionAPI;
  const cardIcon = registerCardIcons(pi,draw);
  events.get("session_start")!(undefined,{mode:"tui",ui:{setWidget(_key: string, make: (t:unknown)=>typeof widget) { widget=make(tui); }}});
  return { draw:{...draw,cardIcon}, widget:widget!, hideImages:()=>{showImages=false;}, showImages:()=>{showImages=true;} };
}
function pngPixels(data: string) {
  const png = Buffer.from(data,"base64"), chunks: Buffer[] = [];
  assert.equal(png.readUInt32BE(16),w); assert.equal(png.readUInt32BE(20),h);
  for (let i=8;i<png.length;) {
    const n = png.readUInt32BE(i);
    if (png.toString("ascii",i+4,i+8)==="IDAT") chunks.push(png.subarray(i+8,i+8+n));
    i+=12+n;
  }
  return inflateSync(Buffer.concat(chunks));
}
function ansiRgb(line: string, verb: string) {
  const last = [...line.slice(0,line.indexOf(verb)).matchAll(/\x1b\[38;(2|5);([\d;]+)m/g)].at(-1);
  assert.ok(last,verb);
  if (last[1]==="2") return last[2].split(";").map(Number);
  const index=Number(last[2]), v=index-16, steps=[0,95,135,175,215,255];
  assert.ok(index>=16 && index<=255);
  return index>=232 ? Array<number>(3).fill(8+(index-232)*10) : [steps[Math.floor(v/36)],steps[Math.floor(v/6)%6],steps[v%6]];
}

test("real Pi viewport paints all atlas icons in their title inks in both card views", {skip:!cli}, async () => {
  const {draw,load} = await fixture();
  draw.setCapabilities({images:"kitty",trueColor:true,hyperlinks:true});
  try {
    for (const appearance of ["dark","light"]) for (const mode of ["truecolor","256color"]) for (const open of [false,true]) {
      const theme=load(appearance,mode), {terminal,output}=recording(38,145), tui=new draw.TuiAltScreen(terminal);
      const mounted=mount(tui,draw);
      const render = (d: Drawing, name: Tool, width: number) => open
        ? expandedTool(d,theme,{name,row:action(name,{}),args:{},partial:false,pad:1,grouped:()=>false}).render(width)
        : paintCard(d,theme,[action(name,{})],width,1);
      const plain = tools.flatMap(name=>render(draw,name,terminal.columns));
      tui.addChild({render: width=>tools.flatMap(name=>render(mounted.draw,name,width)),invalidate() {}});
      const attached = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+xde0AAAAASUVORK5CYII=";
      tui.addChild(new draw.Image(attached,"image/png",{fallbackColor:s=>s},{maxWidthCells:2,maxHeightCells:1}));
      tui.addChild(mounted.widget); tui.start();
      try {
        tui.renderNow();
        const frame = tui.getScreenLines();
        assert.ok(frame.join("").indexOf(marker)===-1);
        const ids = new Set<string>();
        let y=0;
        tools.forEach(name => {
          const [family,verb]=TOOLS[name], sign=FAMILIES[family][0];
          const count=render(draw,name,terminal.columns).length, expected=plain.slice(y,y+count), live=frame.slice(y,y+count);
          const decorated=live[1].match(wireStamp);
          const shown=live.map(draw.stripTerminalSequences);
          const wanted=expected.map(draw.stripTerminalSequences);
          if (name==="bash" || name==="codemode") assert.equal(decorated,null);
          else {
            assert.ok(decorated,`${appearance} ${mode} ${open} ${name}: ${JSON.stringify(shown)}`);
            assert.equal(Number(decorated[1]),2); // one card inset, then two cells of art, then a literal space
            assert.match(decorated[2],/,C=1,c=2,r=1,i=\d+$/u);
            const rgb=ansiRgb(expected[1],verb), raw=pngPixels(decorated[3]), alpha=mask(name);
            for (let p=0;p<alpha.length;p++) {
              const i=Math.floor(p/w)*(w*4+1)+1+(p%w)*4;
              assert.equal(raw[i+3],alpha[p],`${name} coverage`);
              if (raw[i+3]>0) assert.deepEqual([...raw.subarray(i,i+3)],rgb,`${name} ink`);
            }
            const id=decorated[2].split(",i=")[1]; assert.ok(!ids.has(id)); ids.add(id);
            assert.ok(live[1].startsWith(expected[1].replace(sign,"  ")),`${name} title and fill SGR`);
            wanted[1]=wanted[1].replace(sign,"  ");
            assert.ok(shown[1].startsWith(`    ${verb}`));
          }
          assert.deepEqual(shown,wanted);
          assert.equal(draw.visibleWidth(live[1]),terminal.columns);
          y+=count;
        });
        assert.equal(ids.size,21);
        assert.ok(frame.slice(y).some(line=>line.includes(attached)),"Pi still draws the result attachment");
        assert.ok(output.some(data=>data.includes("\x1b_Ga=T,") && !data.includes(marker)));
      } finally { tui.stop({preserveScreen:true}); mounted.widget.dispose?.(); }
    }
  } finally { draw.resetCapabilitiesCache(); }
});

test("viewport scrolling, folding, overlays, search, selection and settings keep Pi's text and graphics lifecycle", {skip:!cli}, async () => {
  const {draw,load,createInteractiveTuiReference}=await fixture();
  draw.setCapabilities({images:"kitty",trueColor:true,hyperlinks:true});
  const {terminal,output,key}=recording(84,15), theme=load("light","256color");
  let copied="";
  const tui=new draw.TuiAltScreen(terminal,undefined,undefined,{copySelection:async text=>{copied=text;return true;},copyOnSelect:false});
  let active=tui;
  const mounted=mount(createInteractiveTuiReference(()=>active),draw);
  const names=["ss_knowledge_rename","edit","read","read","bash"] as const;
  const result={content:[{type:"text",text:"PRUEBA DE SALIDA"}]};
  const children=batchLines({calls:names.map((name,i)=>({id:`test/${i}`,name,args:"{}",status:"error",error:"Permiso denegado"}))},[],true);
  let expanded=false;
  const batch={render(width: number) {
    const row=action("codemode",{}); row.subject=`${children.length} acciones`;
    return expanded
      ? expandedTool(mounted.draw,theme,{name:"codemode",row,args:{code:"text('prueba')"},result,children,partial:false,pad:1,grouped:()=>true}).render(width)
      : paintCard(mounted.draw,theme,[row,...children],width,1,"group");
  },invalidate() {}};
  const doc=new draw.Container();
  doc.addChild(batch);
  doc.addChild(new draw.Text(Array.from({length:28},(_,i)=>`HISTORIAL ${i}`).join("\n"),0,0));
  const chat = new draw.ScrollView(doc,{follow:"end",primary:true,scrollbar:"always"});
  const rail = new draw.Text("PANEL FIJO",0,0);
  tui.setLayoutRoot(new draw.VStack([
    {component:new draw.HStack([{component:chat,basis:0,grow:1},{component:rail,basis:21}],{gap:1}), basis:0,grow:1},
    {component:new draw.Text("BORRADOR 送信",0,0),basis:1,shrink:0}, {component:mounted.widget}
  ]));
  tui.start();
  const render = () => { tui.renderNow(); return tui.getScreenLines(); };
  const clear = () => output.splice(0);
  const issued = () => output.join("");
  const check = (lines: string[]) => {
    assert.equal(lines.join("").includes(marker),false);
    assert.ok(lines.some(l=>l.includes("PANEL FIJO")),JSON.stringify(lines.map(draw.stripTerminalSequences)));
    assert.ok(lines.some(l=>l.includes("BORRADOR 送信")));
    assert.ok(lines.every(l=>draw.visibleWidth(l)<=terminal.columns));
    assert.ok(lines.some(l=>l.includes("│") || l.includes("┃")));
  };
  try {
    assert.ok(!render().some(l=>l.includes("\x1b_Ga=T")));
    tui.scrollToTop(); let frame=render(); check(frame);
    assert.equal(frame.filter(l=>wireStamp.test(l)).length,4);
    assert.match(frame.join("\n"),/>_ Ejecutar/);
    assert.match(frame.join("\n"),/Permiso denegado/);
    assert.notEqual(frame.filter(l=>wireStamp.test(l)).at(-1)?.match(wireStamp)?.[2],frame.filter(l=>wireStamp.test(l)).at(-2)?.match(wireStamp)?.[2]);
    clear(); tui.scrollToBottom(); assert.ok(!render().some(l=>l.includes("\x1b_Ga=T"))); assert.ok(issued().includes(deletion));
    tui.scrollToTop(); clear(); render(); assert.ok(issued().includes("\x1b_Ga=p,")); // Native cached placement after view-only scroll.

    const dialog=tui.showOverlay(new draw.Text("DIALOGO NATIVO",0,0),{width:21,anchor:"top-right"});
    frame=render(); assert.ok(frame.some(l=>l.includes("DIALOGO NATIVO"))); assert.ok(frame.some(l=>l.includes("📚 Renombrar"))); assert.ok(!frame.some(l=>wireStamp.test(l)));
    dialog.hide(); assert.ok(render().some(l=>wireStamp.test(l)));
    frame=render(); const y=frame.findIndex(l=>l.includes("Renombrar"))+1;
    key(`\x1b[<0;2;${y}M`); key(`\x1b[<32;16;${y}M`); key(`\x1b[<0;16;${y}m`);
    frame=render(); assert.ok(await tui.copyActiveSelectionToClipboard());
    assert.match(copied,/📚 Renombrar/); assert.doesNotMatch(copied,/\x1b/);
    assert.ok(frame.some(l=>l.includes("\x1b[7m"))); assert.ok(!frame.some(l=>wireStamp.test(l)));
    tui.resetTextSelection(); assert.ok(render().some(l=>wireStamp.test(l)));
    key("\x1b[102;6u"); // Ctrl+Shift+F, the standalone Pi viewport's default.
    for (const c of "Renombrar") key(c);
    frame=render(); assert.ok(!frame.some(l=>wireStamp.test(l)));
    assert.ok(frame.some(l=>l.includes("\x1b[1;7m") && l.includes("Renombrar")));
    key("\x1b"); tui.scrollToTop(); assert.ok(render().some(l=>wireStamp.test(l)));

    expanded=true; tui.requestRender(); frame=render(); check(frame);
    assert.ok(frame.some(l=>l.includes("Renombrar") && l.includes("ss_knowledge_rename") && wireStamp.test(l)));
    assert.equal(frame.filter(l=>l.includes("Renombrar")).length,1);
    mounted.hideImages(); tui.requestRender(); assert.ok(!render().some(l=>wireStamp.test(l)));
    mounted.showImages(); tui.requestRender(); assert.ok(render().some(l=>wireStamp.test(l)));
    terminal.columns=50; tui.requestRender(); frame=render(); check(frame); assert.ok(frame.some(l=>wireStamp.test(l)));
    // Exercise the native transcript-writing path on a document that renders all rows.
    tui.setLayoutRoot(doc);
    clear(); tui.stop();
    const textRestore=issued().split("\x1b[?1049l").at(-1)!;
    assert.ok(issued().includes("\x1b_Ga=d,d=A,")); assert.ok(draw.stripTerminalSequences(textRestore).includes("📚 Renombrar"),JSON.stringify(draw.stripTerminalSequences(textRestore).slice(0,1800)));
    assert.ok(!textRestore.includes("\x1b_Ga=T,")); assert.ok(!textRestore.includes(marker));
    // Pi swaps renderers without recreating extension components. The regular renderer stays native text.
    const regular=new draw.TuiMainScreen(terminal);
    active=regular as unknown as typeof active;
    regular.addChild(batch); regular.addChild(mounted.widget); regular.start();
    try { clear(); regular.renderNow(); assert.ok(issued().includes("📚 Renombrar")); assert.ok(!issued().includes(marker)); assert.ok(!issued().includes("\x1b_Ga=T,")); }
    finally { regular.stop(); }
  } finally { tui.stop({preserveScreen:true}); mounted.widget.dispose?.(); draw.resetCapabilitiesCache(); }
});
