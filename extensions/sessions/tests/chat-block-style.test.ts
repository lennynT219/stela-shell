import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Terminal } from "@earendil-works/pi-tui";
import { registerChatActions } from "../chat-actions.ts";
import { createChatBlockStyle } from "../chat-block-style.ts";
import { mountChatColors } from "../chat-colors.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const withPi = {skip: !cli};
const url = "https://example.com/azul";
const table = `| Imagen | Detalle | Ancho |\n| :--- | :--- | ---: |\n| A | Fondo azul | 480 |\n| B | [Morado con texto en dos líneas](${url}) | 240 |\n| C | Gris de reserva | 96 |`;
const code = '// Medidas en píxeles\r\ntype Vista = { ancho: number };\r\n\r\nfunction etiqueta(vista: Vista) {\r\n\tconst ancho = vista.ancho;\r\n\treturn ancho >= 480 ? "Ancha" : "Mini";\r\n}\r\n';
const bare = '  const_literal = "Sin lenguaje";\n';
const content = `Prefacio con \`código en línea\`.\n\n${table}\n\n\`\`\`ts\r\n${code}\`\`\`\n\n\`\`\`\n${bare}\`\`\`\n\nFin del ejemplo.`;
const message = (text: string, more: AssistantMessage["content"] = []) => ({role:"assistant",stopReason:"stop",content:[...more,{type:"text",text}]} as AssistantMessage);
const regularInk = (hex: string) => [...Buffer.from(hex,"hex")].join(";");

async function fixture(options: {width?: number; mode?: "regular" | "fullscreen"; plain?: boolean} = {}) {
  const folder = dirname(cli!), dist = /[\\/]bundle$/u.test(folder) ? dirname(folder) : folder;
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const host = await import(pathToFileURL(join(dist,"index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes = await import(pathToFileURL(join(dist,"modes/interactive/theme/theme.js")).href);
  const noColor = process.env.NO_COLOR;
  if (options.plain) process.env.NO_COLOR = "1"; else delete process.env.NO_COLOR;
  let theme: Theme;
  const select = (appearance: "light" | "dark", color: "truecolor" | "256color") => {
    ui.setCapabilityOverrides({images:null,trueColor:color === "truecolor",hyperlinks:true});
    theme = themes.loadThemeFromPath(join(dist,"modes/interactive/theme",`${appearance}.json`),color); themes.setThemeInstance(theme);
  };
  select("dark","truecolor");
  const blockStyle = createChatBlockStyle(ui), off = options.plain ? undefined : mountChatColors(host,ui,() => theme,blockStyle.ink);
  const noop = () => {}; let input = (_data: string) => {};
  const term = {rows:60,columns:options.width ?? 38,kittyProtocolActive:false,start(f: typeof input){input=f;},stop:noop,write:noop,
    moveBy:noop,hideCursor:noop,showCursor:noop,setTitle:noop,clearScreen:noop,clearLine:noop,clearFromCursor:noop,setProgress:noop,setProgramStatus:noop,async drainInput(){}} satisfies Terminal;
  const textCopies: string[] = [], selections: string[] = [];
  const tui = options.mode === "regular" ? new ui.TuiMainScreen(term) : new ui.TuiAltScreen(term,undefined,undefined,{copyOnSelect:false,copySelection:async s=>{selections.push(s);return true;}});
  const doc = new ui.Container(), chat = new ui.Container(), draft = new ui.Text("Borrador Café 漢",0,0);
  for (const node of [doc,...Array.from({length:6},()=>new ui.Container())]) tui.addChild(node);
  for (const node of [new ui.Container(),new ui.Container(),chat]) doc.addChild(node);
  (tui.children[4] as InstanceType<typeof ui.Container>).addChild(draft); tui.setFocus(draft);
  if (tui instanceof ui.TuiAltScreen) tui.setLayoutRoot(new ui.VStack([
    {component:new ui.ScrollView(doc,{primary:true,follow:"none",scrollbar:"never"}),basis:0,grow:1},
    {component:draft,basis:1},
  ]));
  const ctx = {mode:"tui",hasUI:true,sessionManager:{getSessionId:()=>"fixture"},ui:{get theme(){return theme;},notify:noop}} as unknown as ExtensionContext;
  const pi = {on:noop,registerCommand:noop} as unknown as ExtensionAPI;
  const detach = registerChatActions(pi,{...host,async copyToClipboard(s){textCopies.push(s);}},ui,undefined,blockStyle)(tui,ctx);
  assert.ok(detach);
  tui.start();
  const rowText = (line: string) => ui.stripTerminalSequences(line).trimEnd();
  function screen(width?: number) {
    if (width) term.columns = width;
    tui.renderNow();
    const rows = tui instanceof ui.TuiAltScreen ? tui.getScreenLines() : tui.captureRenderState().previousLines;
    assert.ok(rows.every(s=>ui.visibleWidth(s) <= term.columns));
    assert.ok(!rows.some(s=>s.includes("ss-chat-")),"private row marks never reach the renderer output");
    return {rows, plain:rows.map(rowText)};
  }
  function resizeTheme(name: "light" | "dark", color: "truecolor" | "256color") { select(name,color); tui.invalidate(); }
  function mouse(b:number,x:number,y:number,release=false) {input(`\x1b[<${b};${x+1};${y+1}${release?"m":"M"}`);}
  function click(x:number,y:number) { mouse(0,x,y); mouse(0,x,y,true); }
  function bgAt(raw: string, col: number) {
    let active: string | undefined;
    for (const found of raw.matchAll(/\x1b\[([\d;]*)m/gu)) {
      if (ui.visibleWidth(raw.slice(0,found.index)) > col) break;
      if (found[1] === "0" || found[1] === "49" || !found[1]) active = undefined;
      else if (found[1].startsWith("48;")) active = found[1].slice(3);
    }
    return active;
  }
  return {ui,host,tui,chat,screen,draft,textCopies,selections,mouse,click,bgAt,resizeTheme,
    stop(){detach!();tui.stop({preserveScreen:true});off?.();ui.setCapabilityOverrides({});if (noColor === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR=noColor;}};
}

// Independent values from the accepted samples and the chosen distinct xterm fallbacks.
const palettes = [
  {theme:"dark",mode:"truecolor", t:["294760","1E2632","2E3F54","8195AA"], c:["252237","E1E5F0","4DCFFF","8CEAFF","CBB1F4","E6BD77","FEC90A","9693AA"]},
  {theme:"light",mode:"truecolor",t:["CBDFF3","FBFDFF","DDE9F7","63778E"], c:["F7F4FC","282C3B","006087","254C7A","674090","855002","765500","69667D"]},
  {theme:"dark",mode:"256color",t:[24,234,237,110],c:[235,188,45,123,183,180,220,246]},
  {theme:"light",mode:"256color",t:[153,231,189,60],c:[255,235,25,24,54,94,58,241]},
] as const;
const ansi = (value: string | number) => typeof value === "string" ? `2;${regularInk(value)}` : `5;${value}`;
const fg = (value: string|number) => `\x1b[38;${ansi(value)}m`;

function assertFill(f: Awaited<ReturnType<typeof fixture>>, row: string, span: number, swatch: string | number) {
  const paint = ansi(swatch);
  assert.notEqual(f.bgAt(row,1),paint,"leave the margin outside the block unpainted");
  for (let x=2; x<2+span; x++) assert.equal(f.bgAt(row,x),paint,`background at column ${x}: ${f.ui.stripTerminalSequences(row)}`);
  assert.notEqual(f.bgAt(row,2+span),paint,"the background ends with the block, not the chat");
}

test("table A keeps its palette, padding per logical row, alignment and OSC 8 at 38 and 88 columns",withPi,async()=>{
  const f = await fixture();
  f.chat.addChild(new f.host.AssistantMessageComponent(message(content)));
  try {
    for (const {theme,mode,t:[head,even,odd,rule]} of palettes) {
      f.resizeTheme(theme,mode);
      for (const width of [38,88,38]) {
        const {rows,plain} = f.screen(width);
        const h = plain.findIndex(l=>l.includes("Imagen") && l.includes("Ancho")), a = plain.findIndex(l=>l.includes("Fondo azul"));
        const b = plain.findIndex(l=>l.includes("Morado") && l.includes("240")), c = plain.findIndex(l=>l.includes("Gris de reserva"));
        // 6 + 30 + 5 content cells, two gaps of two and two insets of two.
        const span = Math.min(49,width-3), wrapped = width===38 ? 2 : 1;
        assert.ok(h>=2,plain.join("\n"));
        assert.deepEqual([a,b,c],[h+3,h+6,h+8+wrapped]);
        assert.equal(plain[h-2].trim(),"⧉ Copiar tabla");
        assert.equal(plain[h-1],"");
        assert.equal(plain[h+1].trim(),"─".repeat(span));
        assert.ok(rows[h+1].includes(fg(rule)));
        assert.doesNotMatch(plain.slice(h,c+2).join("\n"),/[┌┐│└┘├┤┼]/u);
        for (const y of [h-1,h]) assertFill(f,rows[y],span,head);
        assertFill(f,rows[h+1],span,even);
        assert.match(rows[h],/\x1b\[1m/u);
        for (const [start,height,tone] of [[a,1,even],[b,wrapped,odd],[c,1,even]] as const) {
          assert.equal(plain[start-1],"");
          assert.equal(plain[start+height],"");
          for (let y=start-1; y<=start+height; y++) assertFill(f,rows[y],span,tone);
        }
        assert.equal(f.bgAt(rows[c+2],2),undefined,"no extra margin at the foot of the table");
        for (let y=b; y<b+wrapped; y++) {
          const start = y===b ? plain[y].indexOf("Morado") : plain[y].search(/\S/u);
          assert.ok(start>=0,"the wrapped link has no intervening blank line");
          assert.equal(f.ui.getOsc8LinkAtColumn(rows[y],start),url);
        }
        for (const y of [h,a,b,c]) assert.equal(f.ui.visibleWidth(plain[y]),span,"the two right insets balance the two outer columns");
      }
    }
    f.resizeTheme("dark","truecolor");
    f.chat.clear();
    f.chat.addChild(new f.host.AssistantMessageComponent(message("| A | Una cabecera larga que se debe envolver | Z |\n| --- | :---: | ---: |\n| Uno | x | 1 |")));
    const wrappedHead = f.screen(38);
    const first = wrappedHead.plain.findIndex(l=>l.includes("Una cabecera")), separator = wrappedHead.plain.findIndex(l=>/^ *─+$/u.test(l));
    assert.ok(first>=2 && separator>first+1);
    assert.equal(wrappedHead.plain[first-1],"");
    for (let y=first-1; y<separator; y++) assertFill(f,wrappedHead.rows[y],35,"294760");
    assert.equal(wrappedHead.plain[separator+1],"");
    // Thirty-five inner cells minus four margin cells and four gap cells leaves 3+22+2.
    // The center is at the two outer cells, two inner cells, first column and gap, then ten spaces.
    assert.equal(wrappedHead.plain[separator+2].indexOf("x"),19);
  } finally {f.stop();}
});

test("Sonda uses Pi's grammar and approved inks, not the active theme's syntax or a recolored transcript",withPi,async()=>{
  const f = await fixture();
  f.chat.addChild(new f.host.AssistantMessageComponent(message(content,[{type:"thinking",thinking:"Pensamiento del modelo"}])));
  f.chat.addChild(new f.host.AssistantMessageComponent(message('```misterio\nconst desconocido = "Ignorar sintaxis";\n```')));
  f.chat.addChild(new f.host.UserMessageComponent("Ejemplo enviado:\n\n```ts\nconst enviado = 480;\n```"));
  try {
    for (const {theme,mode,c:[fill,neutral,keyword,fn,type,string,number,comment]} of palettes) {
      f.resizeTheme(theme,mode);
      for (const width of [38,88]) {
        const {rows,plain} = f.screen(width);
        const start = plain.findIndex(l=>l.includes("TypeScript")), end = plain.findIndex(l=>l.trim()==="}");
        assert.ok(start>0 && end>start,plain.join("\n"));
        // The longest line is 39 cells, plus Pi's two-cell indent, a three-cell tab and the right inset.
        const span = Math.min(45,width-3);
        assert.match(plain[start],/TypeScript +⧉ Copiar código/u);
        assert.doesNotMatch(plain.slice(start,end+2).join("\n"),/```/u);
        for (let y=start-1; y<=end+1; y++) {
          assertFill(f,rows[y],span,fill);
          assert.notEqual(f.bgAt(rows[y],0),ansi(fill),"the reply edge is not the code fill");
        }
        assert.equal(plain[start+3],"","a blank code row is still painted");
        const body = rows.slice(start+1,end+1).join("\n");
        for (const [ink, fragment] of [[keyword,"function"],[fn,"etiqueta"],[type,"number"],[string,'"Ancha"'],[number,"480"],[comment,"// Medidas"]] as const) {
          assert.ok(body.includes(fg(ink)+fragment),`${theme}/${mode} uses Sonda for ${fragment}`);
        }
        for (const [sample,label] of [["const_literal","Código"],["const desconocido","misterio"]]) {
          const noLanguage = plain.findIndex(l=>l.includes(sample));
          assert.ok(plain[noLanguage-1].includes(label) && rows[noLanguage].includes(fg(neutral)));
          assert.ok(!rows[noLanguage].includes(fg(keyword)));
        }
        assert.ok(plain.some(l=>l.trim()==="```ts"),"fences in a user message are left native");
        for (const y of ["Prefacio","Pensamiento","enviado"].map(s=>plain.findIndex(l=>l.includes(s)))) {
          assert.ok(y>=0); assert.notEqual(f.bgAt(rows[y],2),ansi(fill));
        }
      }
    }
  } finally {f.stop();}
});

test("physical selection and exact copy actions survive the table and code changes",withPi,async()=>{
  const f = await fixture();
  f.chat.addChild(new f.host.AssistantMessageComponent(message(content)));
  f.chat.addChild(new f.host.AssistantMessageComponent(message("Otra respuesta visible")));
  try {
    const base = f.screen();
    const at = (label: string, exact = false) => {
      const y = base.plain.findIndex(l=>exact?l.trim()===label:l.includes(label));
      assert.ok(y>=0,label); return {x:base.plain[y].indexOf(label),y};
    };
    const link = at("Morado"), block = at("⧉ Copiar código"), sheet = at("⧉ Copiar tabla"), reply = at("⧉ Copiar",true);
    f.mouse(0,link.x,link.y); f.mouse(32,link.x+5,link.y); f.mouse(0,link.x+5,link.y,true);
    assert.ok(await (f.tui as InstanceType<typeof f.ui.TuiAltScreen>).copyActiveSelectionToClipboard());
    assert.deepEqual(f.selections,["Morado"]);
    for (const {x,y} of [block,sheet,reply]) {
      f.click(x,y); await new Promise<void>(r=>setImmediate(r));
      const after = f.screen();
      assert.match(after.plain[y],/✓ Copiado/u);
      assert.equal(after.plain.findIndex(l=>l.includes("Otra respuesta visible")),base.plain.findIndex(l=>l.includes("Otra respuesta visible")));
      assert.equal(f.tui.getFocusedComponent(),f.draft);
    }
    assert.deepEqual(f.textCopies,[code,"Imagen\tDetalle\tAncho\nA\tFondo azul\t480\nB\tMorado con texto en dos líneas\t240\nC\tGris de reserva\t96",content]);
  } finally {f.stop();}
});

test("regular mode keeps the design without mouse buttons; monochrome and very narrow tables stay native",withPi,async()=>{
  for (const plain of [false,true]) {
    const f = await fixture({mode:"regular",plain});
    f.chat.addChild(new f.host.AssistantMessageComponent(message(content)));
    try {
      const base = f.screen(); assert.ok(base.plain.some(l=>l.trim()==="TypeScript"));
      assert.ok(base.plain.every(l=>!l.includes("⧉")));
      assert.equal(base.plain.some(l=>l.includes("┌─")),plain);
      if (plain) {
        const row = base.rows.find(l=>l.includes("Medidas"))!;
        assert.doesNotMatch(row,/\x1b\[(?:38|48)[;:]/u);
      }
      const cramped = f.screen(11);
      assert.ok(cramped.plain.some(l=>l.includes("Imagen")));
      assert.ok(cramped.rows.every(l=>!l.includes("48;2;41;71;96m")),"do not paint an unstable multi-column layout");
    } finally {f.stop();}
  }
});
