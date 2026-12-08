import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { BatchLine } from "../../blocks/batches.ts";
import { expandedTool } from "../../blocks/expanded.ts";
import type { Family, Line } from "../../blocks/families.ts";
import { cardPalette, surfaceTitle } from "../../blocks/palette.ts";
import { paintCard } from "../../blocks/paint.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const appearances = ["dark", "light"] as const;
const modes = ["truecolor", "256color"] as const;
const families = ["files", "web", "sessions", "terminal", "other", "code", "knowledge", "memory", "tasks", "images"] as const satisfies readonly Family[];
const row = (family: Family, verb: string, subject = "", level: Line["level"] = "ok", notice = ""): Line => ({ family, verb, subject, level, notice });
const hex = (rgb: number[]) => `#${rgb.map(n => n.toString(16).padStart(2,"0")).join("").toUpperCase()}`;

// Decode the terminal output independently of the StelaShell palette and Pi's conversions.
function displayed(ansi: string, channel?: 38 | 48, mode?: typeof modes[number]) {
  const match = /^\x1b\[(38|48);(2|5);([\d;]+)m$/u.exec(ansi);
  assert.ok(match, JSON.stringify(ansi));
  const [, actualChannel, encoding, value] = match;
  if (channel !== undefined) assert.equal(Number(actualChannel), channel);
  if (mode !== undefined) assert.equal(encoding, mode === "256color" ? "5" : "2");
  if (encoding === "2") return value.split(";").map(Number);
  const n = Number(value);
  assert.ok(n >= 16 && n <= 255, `Expected an xterm color, got ${n}`);
  if (n >= 232) return Array<number>(3).fill(8 + 10*(n-232));
  const levels = [0,95,135,175,215,255], i = n-16;
  return [levels[Math.floor(i/36)],levels[Math.floor(i/6)%6],levels[i%6]];
}

// Read the effective ink at a label, not the nominal role on the theme object.
function sample(lines: readonly string[], label: string, channel: 38 | 48 = 38) {
  const line = lines.find(s => s.includes(label));
  assert.ok(line, `Could not find ${label}`);
  const color = [...line.slice(0, line.indexOf(label)).matchAll(new RegExp(`\\x1b\\[${channel};(?:2|5);[\\d;]+m`, "gu"))].at(-1);
  assert.ok(color, `Could not find ${channel} on ${label}`);
  return color[0];
}
const inkContrast = (fg: string, bg: string) => contrast(displayed(fg, 38), displayed(bg, 48));
function contrast(a: number[], b: number[]) {
  const lum = (v: number[]) => v.map(n=>n/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
    .reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
  const [x,y] = [lum(a),lum(b)].sort((p,q)=>p-q);
  return (y+.05)/(x+.05);
}
async function fixture() {
  const base = dirname(cli!);
  const dir = join(/[\\/]bundle$/.test(base)?dirname(base):base,"modes","interactive","theme");
  const { loadThemeFromPath } = await import(pathToFileURL(join(dir,"theme.js")).href);
  const draw = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const load = (appearance: typeof appearances[number], mode: typeof modes[number]) => loadThemeFromPath(join(dir,`${appearance}.json`),mode);
  return { draw, load };
}

test("eleven Stela card fills stay distinct and their inks stay readable in RGB and at 256 colors", { skip: !cli }, async () => {
  const { draw, load } = await fixture();
  for (const appearance of appearances) for (const mode of modes) {
    const theme = load(appearance,mode), p = cardPalette(theme,draw);
    const fills = [p.readGroup, ...families.map(f=>p.families[f].bg)].map(c=>displayed(draw.backgroundAnsi(c,mode),48,mode));
    const colors = fills.map(hex);
    assert.equal(new Set(colors).size,11);
    // Preserve separation from the existing sent-message card, which uses different indices.
    const sent = appearance === "dark" ? (mode === "truecolor" ? "#22333F" : "#005F87") : (mode === "truecolor" ? "#E3F7FF" : "#D7FFFF");
    assert.ok(!colors.includes(sent));
    if (mode === "256color") for (const bg of fills) {
      assert.ok(bg[2] >= bg[0] && bg[2] >= bg[1] && bg[2] > Math.min(bg[0],bg[1]),hex(bg));
    }
    const foreground = (c: typeof p.text) => displayed(draw.foregroundAnsi(c,mode),38,mode);
    for (const bg of fills) for (const ink of [p.text,p.warning,p.error]) {
      assert.ok(contrast(foreground(ink),bg)>=4.5,`${appearance}/${mode} ink on ${hex(bg)}`);
    }
    for (const f of families) for (const [surface,bg] of [[f,p.families[f].bg],["readGroup",p.readGroup],["code",p.families.code.bg]] as const) {
      assert.ok(contrast(foreground(surfaceTitle(p,surface,f)),displayed(draw.backgroundAnsi(bg,mode),48,mode))>=4.5,`${appearance}/${mode} ${f} title on ${surface}`);
    }
  }
});

test("Codemode and grouped reads retain their separate fills through expansion", { skip: !cli }, async () => {
  const { draw, load } = await fixture();
  const read = row("files","Leer","a.txt"), readGroup = { ...row("files","Leer","×2"), groupCount: 2 },
    webGroup = { ...row("web","Leer","×2"), groupCount: 2 };
  const child: BatchLine = { ...row("files","Leer","hijo.txt","error","Falló"), record:{name:"read",args:'{"path":"hijo.txt"}',error:"Detalle de prueba"} };
  const script = row("code","Codemode","1 acción","warn","Revisar resultados");
  const pending = row("code","Codemode","","pending","En curso");
  const output = { content: [{ type:"text",text:"Resultado sintético" }] };
  for (const appearance of appearances) for (const mode of modes) {
    const theme = load(appearance,mode), width = 38, palette = cardPalette(theme,draw);
    const [groupFill,codeFill,expectedFiles] = [palette.readGroup,palette.families.code.bg,palette.families.files.bg]
      .map(c=>displayed(draw.backgroundAnsi(c,mode),48,mode));
    const verify = (lines: readonly string[], expected: number[], includes: string) => {
      assert.ok(lines.length >= 3);
      assert.ok(lines.every(l=>draw.visibleWidth(l)===width));
      for (const line of lines) {
        // The first background can be the edge; the last paints the rest of the card.
        const bg = line.match(/\x1b\[48;(?:2|5);[\d;]+m/gu)?.at(-1);
        assert.ok(bg);
        assert.deepEqual(displayed(bg,48,mode),expected);
      }
      const plain = lines.map(draw.stripTerminalSequences);
      assert.equal(plain[0]," ".repeat(width));
      assert.equal(plain.at(-1)," ".repeat(width));
      assert.ok(plain.join("\n").includes(includes));
      return plain;
    };
    verify(paintCard(draw,theme,[pending],width,1,"group"),codeFill,"… En curso");
    verify(paintCard(draw,theme,[script,child],width,1,"group"),codeFill,"✗ Falló");
    const codemode = expandedTool(draw,theme,{name:"codemode",args:{code:"text('prueba')"},row:script,children:[child],result:output,partial:false,pad:1,grouped:()=>true});
    const detail = verify(codemode.render(width),codeFill,"Detalle de prueba");
    assert.match(detail.join("\n"),/Código[\s\S]+Salida[\s\S]+Resultado sintético/);
    for (const r of [readGroup,webGroup]) verify(paintCard(draw,theme,[r],width,1,"group"),groupFill,"Leer ×2");
    verify(paintCard(draw,theme,[read],width,1),expectedFiles,"a.txt");
    let grouped = true;
    const expandedRead = expandedTool(draw,theme,{name:"read",args:{path:"a.txt"},row:read,result:output,partial:false,pad:1,grouped:()=>grouped});
    const expanded = verify(expandedRead.render(width),groupFill,"Resultado sintético");
    grouped = false;
    assert.deepEqual(verify(expandedRead.render(width),expectedFiles,"Resultado sintético"),expanded);
  }
});

test("card titles have distinct readable inks and ordinary text follows the blue or purple fill", { skip: !cli }, async () => {
  const { draw, load } = await fixture(), width = 72;
  for (const appearance of appearances) for (const mode of modes) {
    const theme = load(appearance,mode);
    const titles = new Set<string>(), details = new Set<string>();
    const hue = (value: string) => {
      const [r,g,b] = displayed(value);
      return draw.colorToOklch(draw.rgbColor(r,g,b)).h;
    };
    for (const family of families) {
      const card = paintCard(draw,theme,[row(family,"ACCIÓN","DETALLE")],width,1);
      const title = sample(card,"ACCIÓN"), detail = sample(card,"DETALLE"), bg = sample(card,"ACCIÓN",48);
      titles.add(title); details.add(detail);
      assert.notEqual(title,detail,`${appearance}/${mode} ${family}`);
      assert.ok(inkContrast(title,bg)>=4.5 && inkContrast(detail,bg)>=4.5,`${appearance}/${mode} ${family}`);
      if (mode === "truecolor") for (const ink of [title,detail]) {
        assert.ok(Math.abs(hue(ink)-hue(bg)) < 12,`${appearance} ${family} ink must follow the hue of the card`);
      }
    }
    assert.equal(titles.size,families.length);
    if (mode === "truecolor") assert.equal(details.size,families.length);
  }
});

test("titles keep their family across mixed blocks while detail, notices and diff ink keep their own roles", { skip: !cli }, async () => {
  const { draw, load } = await fixture(), width = 72;
  const read = row("files","Leer","a.txt");
  const child: BatchLine = { ...row("files","Leer","hijo.txt"), record: {name:"read",args:'{"path":"hijo.txt"}'} };
  const script = row("code","Codemode","1 acción","warn","Revisar resultados");
  const pending = row("code","Codemode","","pending","En curso");
  const failure = row("files","Leer","ausente.txt","error","No encontrado");
  const result = {content:[{type:"text",text:"TESTIGO DE SALIDA"}]};
  for (const appearance of appearances) for (const mode of modes) {
    const theme = load(appearance,mode), p = cardPalette(theme,draw);
    const fg = (ink: typeof p.text) => draw.foregroundAnsi(ink,mode);
    const own = paintCard(draw,theme,[read],width,1);
    const grouped = paintCard(draw,theme,[read],width,1,"group");
    const folded = paintCard(draw,theme,[script,child],width,1,"group");
    const expanded = expandedTool(draw,theme,{name:"codemode",args:{code:"text('ejemplo')"},row:script,children:[child],result,partial:false,pad:1,grouped:()=>true}).render(width);
    const expandedRead = expandedTool(draw,theme,{name:"read",args:{path:"a.txt"},row:read,result,partial:false,pad:1,grouped:()=>true}).render(width);
    const title = sample(own,"Leer");
    for (const card of [grouped,folded,expanded,expandedRead]) {
      assert.equal(sample(card,"Leer"),title);
      assert.ok(inkContrast(title,sample(card,"Leer",48))>=4.5);
    }
    assert.equal(sample(expanded,"Codemode"),sample(folded,"Codemode"));
    const detail = sample(expanded,"TESTIGO DE SALIDA");
    assert.equal(sample(folded,"hijo.txt"),detail);
    assert.ok(inkContrast(detail,sample(expanded,"TESTIGO DE SALIDA",48))>=4.5);
    const groupDetail = sample(grouped,"a.txt");
    assert.equal(sample(expandedRead,"TESTIGO DE SALIDA"),groupDetail);
    assert.ok(inkContrast(groupDetail,sample(grouped,"a.txt",48))>=4.5);
    assert.notEqual(groupDetail,sample(own,"a.txt"));
    assert.notEqual(groupDetail,detail);
    for (const card of [folded,expanded]) assert.equal(sample(card,"! Revisar resultados"),fg(p.warning));
    assert.equal(sample(paintCard(draw,theme,[pending],width,1,"group"),"… En curso"),fg(p.text));
    const failed = expandedTool(draw,theme,{name:"read",args:{path:"ausente.txt"},row:failure,result,partial:false,failed:true,pad:1,grouped:()=>false}).render(width);
    for (const card of [paintCard(draw,theme,[failure],width,1),failed]) assert.equal(sample(card,"✗ No encontrado"),fg(p.error));
    const diff = expandedTool(draw,theme,{name:"edit",args:{path:"a.txt"},row:row("files","Editar","a.txt"),partial:false,pad:1,grouped:()=>false,
      result:{...result,details:{diff:"- anterior\n+ nuevo"}}}).render(width);
    const added = sample(diff,"+ nuevo");
    assert.equal(added,fg(p.added));
    assert.notEqual(added,fg(p.families.sessions.fg));
    const [r,g,b] = displayed(added, 38, mode);
    assert.ok(g > r && g >= b,`${appearance}/${mode} additions retain their green ink`);
    assert.equal(sample(diff,"- anterior"),fg(p.error));
  }
});
