import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { BatchLine } from "../../blocks/batches.ts";
import { expandedTool } from "../../blocks/expanded.ts";
import type { Family, Line } from "../../blocks/families.ts";
import { cardPalette } from "../../blocks/palette.ts";
import { paintCard } from "../../blocks/paint.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const appearances = ["dark", "light"] as const;
const modes = ["truecolor", "256color"] as const;
const families = ["files", "web", "sessions", "terminal", "other", "code", "knowledge", "memory", "tasks", "images"] as const satisfies readonly Family[];
const width = 72;
const colors = { fg: /\x1b\[38;(2|5);([\d;]+)m/g, bg: /\x1b\[48;(2|5);([\d;]+)m/g };

const row = (family: Family, verb: string, subject: string, level: Line["level"] = "ok", notice = ""): Line => ({ family, verb, subject, level, notice });

async function fixture() {
  const base = dirname(cli!);
  const dir = join(/[\\/]bundle$/.test(base) ? dirname(base) : base,"modes","interactive","theme");
  const { loadThemeFromPath } = await import(pathToFileURL(join(dir,"theme.js")).href);
  const draw = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const load = (name: typeof appearances[number], mode: typeof modes[number]) => loadThemeFromPath(join(dir,`${name}.json`),mode);
  return { draw, load };
}

// Inspect terminal SGR at the label itself, independent of the palette under test.
function sample(lines: readonly string[], label: string, channel: keyof typeof colors = "fg") {
  const line = lines.find(s => s.includes(label));
  assert.ok(line,`Could not find ${label}`);
  const color = [...line.slice(0,line.indexOf(label)).matchAll(colors[channel])].at(-1);
  assert.ok(color,`Could not find ${channel} on ${label}`);
  return color[0];
}
function channels(ansi: string) {
  const [,mode,value] = /^\x1b\[(?:38|48);(2|5);([\d;]+)m$/.exec(ansi)!;
  if (mode === "2") return value.split(";").map(Number);
  const n = Number(value);
  assert.ok(n >= 16 && n <= 255);
  if (n >= 232) return Array<number>(3).fill(8 + (n-232)*10);
  const levels = [0,95,135,175,215,255], i = n-16;
  return [levels[Math.floor(i/36)],levels[Math.floor(i/6)%6],levels[i%6]];
}
function contrast(a: string, b: string) {
  const lum = (s: string) => channels(s).map(n=>n/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
    .reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
  const [x,y] = [lum(a),lum(b)].sort((p,q)=>p-q);
  return (y+.05)/(x+.05);
}

test("card titles have distinct readable inks and ordinary text follows the blue or purple fill", { skip: !cli }, async () => {
  const { draw, load } = await fixture();
  for (const appearance of appearances) for (const mode of modes) {
    const theme = load(appearance,mode);
    const titles = new Set<string>(), details = new Set<string>();
    const hue = (value: string) => {
      const [r,g,b] = channels(value);
      return draw.colorToOklch(draw.rgbColor(r,g,b)).h;
    };
    for (const family of families) {
      const card = paintCard(draw,theme,[row(family,"ACCIÓN","DETALLE")],width,1);
      const title = sample(card,"ACCIÓN"), detail = sample(card,"DETALLE"), bg = sample(card,"ACCIÓN","bg");
      titles.add(title); details.add(detail);
      assert.notEqual(title,detail,`${appearance}/${mode} ${family}`);
      assert.ok(contrast(title,bg)>=4.5 && contrast(detail,bg)>=4.5,`${appearance}/${mode} ${family}`);
      if (mode === "truecolor") for (const ink of [title,detail]) {
        assert.ok(Math.abs(hue(ink)-hue(bg)) < 12,`${appearance} ${family} ink must follow the hue of the card`);
      }
    }
    assert.equal(titles.size,families.length);
    if (mode === "truecolor") assert.equal(details.size,families.length);
  }
});

test("titles keep their family across mixed blocks while detail, notices and diff ink keep their own roles", { skip: !cli }, async () => {
  const { draw, load } = await fixture();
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
      assert.ok(contrast(title,sample(card,"Leer","bg"))>=4.5);
    }
    assert.equal(sample(expanded,"Codemode"),sample(folded,"Codemode"));
    const detail = sample(expanded,"TESTIGO DE SALIDA");
    assert.equal(sample(folded,"hijo.txt"),detail);
    assert.ok(contrast(detail,sample(expanded,"TESTIGO DE SALIDA","bg"))>=4.5);
    const groupDetail = sample(grouped,"a.txt");
    assert.equal(sample(expandedRead,"TESTIGO DE SALIDA"),groupDetail);
    assert.ok(contrast(groupDetail,sample(grouped,"a.txt","bg"))>=4.5);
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
    const [r,g,b] = channels(added);
    assert.ok(g > r && g >= b,`${appearance}/${mode} additions retain their green ink`);
    assert.equal(sample(diff,"- anterior"),fg(p.error));
  }
});
