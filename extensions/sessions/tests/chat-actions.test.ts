import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { deflateSync, crc32 } from "node:zlib";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";
import { registerChatActions } from "../chat-actions.ts";
import { watchMarkdown } from "../chat-action-content.ts";
import { imageWriter } from "../chat-image-clipboard.ts";
import { mountChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const withPi = {skip: !cli};
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const code = '\tconst saludo = "Café 漢 👩‍💻";  \r\n\r\n';
const table = "| Parte | Dato |\n| :--- | ---: |\n| Café \\| té | **23** |\n| [Guía](https://example.com) | `x() y` |\n| Final | |";
const tsv = "Parte\tDato\nCafé | té\t23\nGuía\tx() y\nFinal\t";
async function runtime(mode = "truecolor", name = "dark") {
  const base = dirname(cli!), dist = /[\\/]bundle$/u.test(base) ? dirname(base) : base;
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const host = await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes = await import(pathToFileURL(join(dist,"modes/interactive/theme/theme.js")).href);
  const theme = themes.loadThemeFromPath(join(dist,"modes/interactive/theme",`${name}.json`), mode);
  themes.setThemeInstance(theme);
  return {ui, host, theme};
}
const message = (text: string, stopReason: AssistantMessage["stopReason"] = "stop") => ({role:"assistant",stopReason,content:[{type:"text",text}]} as AssistantMessage);

function png(rgb: [number,number,number], width = 24, height = 16) {
  const chunk = (name: string, data: Buffer) => {
    const head = Buffer.alloc(8), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); head.write(name,4);
    tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(name),data]))); return Buffer.concat([head,data,tail]);
  };
  const h = Buffer.alloc(13), data = Buffer.alloc(height*(1+width*3));
  h.writeUInt32BE(width); h.writeUInt32BE(height,4); h.set([8,2,0,0,0],8);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(rgb, y*(1+width*3)+1+x*3);
  return {type:"image" as const,mimeType:"image/png",data:Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),chunk("IHDR",h),chunk("IDAT",deflateSync(data)),chunk("IEND",Buffer.alloc(0))]).toString("base64")};
}

async function surface({width = 38, rows = 48, mode = "fullscreen", graphics = false} = {}) {
  const {ui,host,theme} = await runtime();
  ui.setCapabilities({images:graphics?"kitty":null,trueColor:true,hyperlinks:true});
  ui.setCellDimensions({widthPx:9,heightPx:18});
  const decolor = mountChatColors(host,ui,()=>theme);
  const noop=()=>{}; let key=(_s:string)=>{}, resize=()=>{};
  const term={columns:width,rows,kittyProtocolActive:false,start(onInput:typeof key,onResize:typeof resize){key=onInput;resize=onResize;},stop:noop,write:noop,
    moveBy:noop,hideCursor:noop,showCursor:noop,setTitle:noop,clearScreen:noop,clearLine:noop,clearFromCursor:noop,setProgress:noop,setProgramStatus:noop,async drainInput(){}} satisfies Terminal;
  const textCopies: string[] = [], imageCopies: string[] = [], visibleCopies: string[] = [];
  let failure = false, leaf = "a"; const selected: (string | undefined)[] = [];
  const tui = mode === "fullscreen" ? new ui.TuiAltScreen(term,undefined,undefined,{copyOnSelect:false,copySelection:async s=>{visibleCopies.push(s);return true;}}) : new ui.TuiMainScreen(term);
  const [doc,queue,status,widgets,draft,below,footer] = Array.from({length:7},()=>new ui.Container());
  for (const root of [doc,queue,status,widgets,draft,below,footer]) tui.addChild(root);
  const chat=new ui.Container(); for (const root of [new ui.Container(),new ui.Container(),chat]) doc.addChild(root);
  const scratch=new ui.Text("Borrador sin enviar",0,0); draft.addChild(scratch); tui.setFocus(scratch);
  const scroll=new ui.ScrollView(doc,{follow:"none",primary:true,scrollbar:"never"});
  if (tui instanceof ui.TuiAltScreen) tui.setLayoutRoot(new ui.VStack([{component:scroll,basis:0,grow:1},{component:draft,basis:1}]));
  let overlay: ReturnType<typeof tui.showOverlay> | undefined;
  let command: (args: string, ctx: ExtensionContext)=>Promise<void>;
  const ctx={mode:"tui",hasUI:true,sessionManager:{getSessionId:()=>"session",getLeafId:()=>leaf},ui:{theme,notify:noop,
    async select(_t:string,options:string[]) {const choice=selected.shift();return choice&&options.find(o=>o.includes(choice));},
    custom(factory:Function,options:{overlay:boolean;overlayOptions:object;blocked?:unknown}) {assert.equal(options.overlay,true);assert.equal(options.blocked,undefined);return new Promise(resolve=>{
      const done=()=>{overlay?.hide();overlay=undefined;resolve(undefined);};
      const keys={matches:(value:string,a:string)=>value==="\r"&&a==="tui.select.confirm"};
      overlay=tui.showOverlay(factory(tui,theme,keys,done),options.overlayOptions);
    });}
  }} as unknown as ExtensionContext;
  const pi={on:noop,registerCommand(name:string,c:{handler:typeof command}){assert.equal(name,"ss-chat-actions");command=c.handler;}} as unknown as ExtensionAPI;
  const mount=registerChatActions(pi,{...host,async copyToClipboard(s){textCopies.push(s);}},ui,async image=>{imageCopies.push(image.data);return failure?"unavailable":"copied";});
  const detach=mount(tui,ctx);
  assert.ok(detach);
  tui.start();
  function screen() {
    tui.renderNow();
    return tui instanceof ui.TuiAltScreen ? tui.getScreenLines() : tui.captureRenderState().previousLines;
  }
  function mouse(button:number,x:number,y:number,up=false){key(`\x1b[<${button};${x+1};${y+1}${up?"m":"M"}`);}
  function click(x:number,y:number){mouse(0,x,y);mouse(0,x,y,true);}
  function find(label:string, i=0) {
    const hits=screen().flatMap((line,y)=>{const l=ui.stripTerminalSequences(line), at=l.indexOf(label);return at<0?[]:[{x:ui.visibleWidth(l.slice(0,at)),y}];});
    assert.ok(hits[i],label+" | "+screen().map(ui.stripTerminalSequences).filter(l=>l.trim()).join("\n")); return hits[i];
  }
  return {ui,host,term,tui,chat,scratch,scroll,ctx,screen,find,mouse,click,textCopies,imageCopies,visibleCopies,getOverlay:()=>overlay,fail:()=>{failure=true;},key:(s:string)=>key(s),
    pick:async (...choices:string[])=>{selected.push(...choices);await command!("",ctx);},
    resize(w:number,h:number){term.columns=w;term.rows=h;resize();},
    stop(){detach!();tui.stop({preserveScreen:true});decolor?.();ui.resetCapabilitiesCache();},
    leave(){leaf="new";},
  };
}

test("native parsed fences resolve to exact source, including literal tabs and repeated render-equivalent blocks",withPi,async()=>{
  const {ui,host}=await runtime();
  const source="``` ts\r\n"+code+"```\r\n\r\n``` ts\r\n"+code.replace("\t","   ")+"```\r\n\r\n> ```\n>   dos 👩‍💻\n> ```\n\n"+table;
  // Pi's normal transcript applies a Markdown transformer before lexer input (including Mermaid's EOL normalization).
  const md=new ui.Markdown(source,1,0,host.getMarkdownTheme(),undefined,{transform: text => text.replace(/\r\n/g,"\n")});
  const native=md.render(38), observer=watchMarkdown(md,source,ui.stripTerminalSequences)!;
  try {
    for (const w of [38,88,38]) {
      const {blocks,clean}=observer.read(md.render(w));
      assert.deepEqual(blocks.map(({kind,text})=>[kind,text]),[["code",code],["code",code.replace("\t","   ")],["code","  dos 👩‍💻\n"],["table",tsv]]);
      if(w===38)assert.deepEqual(clean,native);
      assert.ok(!clean.some(l=>l.includes("ss-chat-")));
    }
  } finally {observer.detach();}
  assert.deepEqual(md.render(38),native);
  for (const [text, transform] of [["```\nfoo", undefined], ["````\n```\nfoo\n```\n````\n\n```\nfoo\n```",undefined], ["```\nantes\n```",(s:string)=>s.replace("antes","después")]] as const) {
    const md=new ui.Markdown(text,1,0,host.getMarkdownTheme(),undefined,{transform});
    const observer=watchMarkdown(md,text,ui.stripTerminalSequences)!;
    const {clean,blocks}=observer.read(md.render(38));observer.detach();
    assert.deepEqual(clean,md.render(38));
    assert.ok(!blocks.some(b=>b.text==="foo\n"||b.text==="después\n"),"unclosed, ambiguous or transformed blocks cannot copy an unproven original");
  }
});

test("fullscreen clicks copy the exact older reply, fenced body and TSV; drag and live state stay native",withPi,async()=>{
  const f=await surface();
  const raw=" Primera respuesta con [enlace](https://example.com).\r\n\r\n```ts\r\n"+code+"```\n\n"+table+"\n";
  const earlier=message(raw), last=message("Última respuesta.");
  const reply=new f.host.AssistantMessageComponent(earlier), newer=new f.host.AssistantMessageComponent(last), user=new f.host.UserMessageComponent("Mensaje de la persona");
  const streaming=new f.host.AssistantMessageComponent();streaming.updateContent(message("```\nfragmento\n```"),true);
  f.chat.addChild(user);f.chat.addChild(reply);f.chat.addChild(newer);f.chat.addChild(streaming);
  try {
    const frame=f.screen(); const base=frame.map(f.ui.stripTerminalSequences);
    assert.equal(base.filter(l=>l.trim()==="⧉ Copiar").length,2);
    assert.match(base.find(l=>l.includes("⧉ Copiar código"))??"",/```ts/);
    const tableControl=base.findIndex(l=>l.includes("⧉ Copiar tabla")), tableStart=base.findIndex(l=>l.includes("┌─"));
    assert.equal(tableControl+1,tableStart);
    const edge=/^\x1b\[48;[\d;]+m \x1b\[49m/u;
    assert.ok(edge.test(frame[tableStart]));
    assert.equal(edge.exec(frame[tableControl])?.[0],edge.exec(frame[tableStart])?.[0]);
    assert.ok(!frame.some(r=>r.includes("ss-chat-")));
    const body=f.find('const saludo'), oldFooter=f.find('⧉ Copiar', 2);
    f.mouse(0,body.x,body.y);f.mouse(32,body.x+4,body.y);f.mouse(0,body.x+4,body.y,true);
    assert.ok(await (f.tui as InstanceType<typeof f.ui.TuiAltScreen>).copyActiveSelectionToClipboard());
    assert.deepEqual(f.visibleCopies,["const"]);assert.deepEqual(f.textCopies,[]);
    for (const [b,expected] of [[f.find("⧉ Copiar código"),code],[f.find("⧉ Copiar tabla"),tsv],[oldFooter,raw]] as const) {
      f.click(b.x+1,b.y);await tick();
      assert.equal(f.textCopies.at(-1),expected);
      const after=f.screen().map(f.ui.stripTerminalSequences);
      assert.equal(after[b.y].includes("✓ Copiado"),true); assert.equal(after.length,base.length);
      assert.equal(after.findIndex(l=>l.includes("Última respuesta")),base.findIndex(l=>l.includes("Última respuesta")));
      assert.equal(f.tui.getFocusedComponent(),f.scratch);
    }
    assert.deepEqual(f.textCopies,[code,tsv,raw]);
    assert.equal((earlier.content[0] as {text:string}).text,raw);
  } finally {f.stop();}
});

test("regular mode renders no dead mouse targets; its command chooses a specific reply or sub-block",withPi,async()=>{
  const f=await surface({mode:"regular"});
  try {
    f.chat.addChild(new f.host.AssistantMessageComponent(message("Primera\n\n```\nx()\n```\n\n"+table)));
    f.chat.addChild(new f.host.AssistantMessageComponent(message("Segunda")));
    assert.ok(f.screen().every(l=>!l.includes("Copiar")&&!l.includes("ss-chat-")));
    await f.pick("Primera","Copiar código");await tick();
    await f.pick("Primera","Copiar tabla");await tick();
    await f.pick("Segunda");await tick();
    assert.deepEqual(f.textCopies,["x()\n",tsv,"Segunda"]);
  } finally {f.stop();}
});

test("native image hit area, copy, centered overlay, resize and close are scoped to the selected attachment",withPi,async()=>{
  const f=await surface({width:88,rows:58,graphics:true});
  const tiles=[png([41,157,240]),png([254,201,10],20,30)];
  const record={content:tiles,details:{status:"preview"}};
  const renderer = {name:"read",renderShell:"self" as const,renderCall:()=>new f.ui.Text("Leer adjuntos",1,0)};
  const tool=new f.host.ToolExecutionComponent("read","fixture-image",{path:"fixture"},{imageWidthCells:14},renderer,f.tui);
  tool.updateResult(record,false);f.chat.addChild(tool);
  try {
    const placed=()=>f.screen().flatMap((line,y)=>line.includes("\x1b_G")?[{line,y}]:[]);
    const small=placed();assert.equal(small.length,2);assert.ok(small[1].line.includes(tiles[1].data));
    // Clicking a cell right of the image does not open anything; actual pixels do.
    f.click(19,small[1].y);await tick();assert.equal(f.getOverlay(),undefined);
    const startScroll=f.scroll.scrollTop;
    f.click(1,small[1].y);await tick();
    const header=f.find("Imagen 2 · 20 × 30"), copy=f.find("⧉ Copiar imagen",0);
    assert.ok(f.getOverlay());assert.ok(placed().some(p=>p.y>header.y&&p.line.includes(tiles[1].data)&&!p.line.includes("c=14,")));
    f.key("\r");await tick();assert.deepEqual(f.imageCopies,[tiles[1].data]);
    f.resize(38,35);assert.ok(f.find("Imagen 2 · 20 × 30"));
    f.key("\x1b");await tick();assert.equal(f.getOverlay(),undefined);assert.equal(f.tui.getFocusedComponent(),f.scratch);assert.equal(f.scroll.scrollTop,startScroll);
    f.resize(88,58);f.fail();const first=f.find("⧉ Copiar imagen");f.click(first.x,first.y);await tick();
    assert.deepEqual(f.imageCopies,[tiles[1].data,tiles[0].data]);assert.ok(f.find("No disponible"));
    const title=f.find("Leer adjuntos");f.click(title.x,title.y);assert.equal(Reflect.get(tool,"expanded"),true,"the card still owns its click area");
    const link=f.find("⤢ Ampliar");f.click(link.x,link.y);await tick();
    const top=f.find("Imagen 1 · 24 × 16").y, line=f.ui.stripTerminalSequences(f.screen()[top]);
    f.click(f.ui.visibleWidth(line.slice(0,line.lastIndexOf("×"))),top);await tick();
    assert.equal(f.getOverlay(),undefined);assert.equal(f.tui.getFocusedComponent(),f.scratch);
    assert.deepEqual(Reflect.get(tool,"result"),record);assert.ok(copy);
  } finally {f.stop();}
});

test("image clipboard selects only fixed platform routes, and does not pretend OSC 52 can copy a PNG",()=>{
  const windows=imageWriter("win32",{SystemRoot:"C:\\Windows"},"image/png");
  assert.ok(windows);assert.equal(windows.encoding,"base64");assert.match(windows.bin,/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/u);
  assert.ok(windows.args.includes("-STA"));
  assert.match(Buffer.from(windows.args.at(-1)!,"base64").toString("utf16le"),/Clipboard\]::SetDataObject\(\$formats, \$true/u);
  assert.deepEqual(imageWriter("linux",{WAYLAND_DISPLAY:"wayland-test",DISPLAY:":0"},"image/png"),{bin:"wl-copy",args:["--type","image/png"],encoding:"binary"});
  assert.deepEqual(imageWriter("linux",{DISPLAY:":0"},"image/webp"),{bin:"xclip",args:["-selection","clipboard","-t","image/webp","-i"],encoding:"binary"});
  assert.equal(imageWriter("linux",{WAYLAND_DISPLAY:"wayland-test",SSH_CONNECTION:"fixture"},"image/png"),undefined);
  assert.equal(imageWriter("win32",{SystemRoot:"C:\\Windows",PI_CLIPBOARD_OSC52:"1"},"image/png"),undefined);
  assert.equal(imageWriter("win32",{SystemRoot:"C:\\Windows"},"image/webp"),undefined);
  assert.equal(imageWriter("linux",{DISPLAY:":0"},"text/html"),undefined);
});
