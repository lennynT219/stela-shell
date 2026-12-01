import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { batchLines } from "../../blocks/batches.ts";
import { expandedTool } from "../../blocks/expanded.ts";
import { FAMILIES, type Line } from "../../blocks/families.ts";
import { familyMessage } from "../../blocks/index.ts";
import { paintCard } from "../../blocks/paint.ts";
import type { CardSurface } from "../../blocks/palette.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const withPi = { skip: !cli };
const strike = "\x1b[9m", endStrike = "\x1b[29m";
async function fixture() {
  const dir = dirname(cli!), dist = /[\\/]bundle$/.test(dir) ? dirname(dir) : dir;
  const themes = join(dist,"modes","interactive","theme");
  const { loadThemeFromPath } = await import(pathToFileURL(join(themes,"theme.js")).href);
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  return {ui, theme:(look: string,mode: string)=>loadThemeFromPath(join(themes,look+".json"),mode)};
}
function env(noColor: string | undefined, term: string, run: () => void) {
  const prev = [process.env.NO_COLOR,process.env.TERM];
  const set = (key: string, value?: string) => { if(value===undefined) delete process.env[key]; else process.env[key]=value; };
  try {set("NO_COLOR",noColor);set("TERM",term);run();} finally {set("NO_COLOR",prev[0]);set("TERM",prev[1]);}
}
const surfaces = [...Object.keys(FAMILIES),"readGroup"] as CardSurface[];
// The RGB heads were sampled from the dark/light browser mockup, independently of the renderer.
const heads: Record<CardSurface, readonly [string,string]> = {
  readGroup:["7cd8f2","0099cf"], files:["9db7d7","345c90"], web:["67d1ff","007fbd"], sessions:["98c1e5","006acc"],
  code:["81a7ea","1b4b9f"], other:["b2c1cc","366f94"], terminal:["c69dd7","8a14b8"], knowledge:["a9add6","001acc"],
  memory:["b198d9","4b259a"], tasks:["b9b4d3","1900da"], images:["d3abd3","9f1f96"],
};
const ink = (mode: string, values: string) => mode==="5" ? `index:${values}` : values.split(";").map(x=>Number(x).toString(16).padStart(2,"0")).join("");
function stops(run: string) {
  const colors: string[]=[]; let color="";
  for(const m of run.matchAll(/\x1b\[38;(2|5);([\d;]+)m|\x1b\[39m|( +)/gu)) {
    if(m[1])color=ink(m[1],m[2]); else if(m[3])colors.push(...Array<string>(m[3].length).fill(color)); else color="";
  }
  return colors;
}

test("the upper padding fades from each surface's own tint to its exact RGB or indexed fill",withPi,async()=>{
  const {ui,theme}=await fixture();
  env(undefined,"xterm-256color",()=>{
    for(const [index,look] of ["dark","light"].entries()) for(const mode of ["truecolor","256color"]) for(const width of [38,88]) {
      const t=theme(look,mode), length=width===38?8:12, margin=width===38?2:3;
      for(const surface of surfaces) {
        const row: Line={family:surface==="readGroup"?"files":surface,verb:"Acción",subject:"Detalle",notice:"",level:"ok"};
        const lines=paintCard(ui,t,[row],width,1,surface==="readGroup"?"group":"individual");
        const [before,rest]=lines[0].split(strike);assert.ok(rest,surface);
        const [run,after]=rest.split(endStrike);assert.notEqual(after,undefined);
        assert.deepEqual([before,run,after].map(ui.stripTerminalSequences),[" ".repeat(margin)," ".repeat(length)," ".repeat(width-margin-length)]);
        assert.ok(lines.slice(1).every(s=>!s.includes(strike)));assert.equal(ui.stripTerminalSequences(lines[0]),ui.stripTerminalSequences(lines.at(-1)!));
        const colors=stops(run), bg=/\x1b\[48;(2|5);([\d;]+)m/u.exec(before)!;
        assert.equal(colors.length,length);assert.equal(colors.at(-1),ink(bg[1],bg[2]));assert.notEqual(colors[0],colors.at(-1));
        if(mode==="truecolor") {assert.equal(colors[0],heads[surface][index]);assert.equal(new Set(colors).size,length);}
        else {assert.ok(colors.every(c=>c.startsWith("index:")));assert.ok(new Set(colors).size>=3);}
      }
    }
  });
});

test("a batch has one rule in either view, independent of its state, its children and its payload",withPi,async()=>{
  const {ui,theme}=await fixture(), t=theme("dark","truecolor");
  const row: Line={family:"code",tool:"codemode",verb:"Codemode",subject:"2 acciones",notice:"Revisar resultados",level:"warn"};
  const calls=[{id:"1",name:"read",args:"{}",status:"ok"},{id:"2",name:"write",args:'{"path":"x"}',status:"error",error:"Permiso denegado"}];
  const result={content:[{type:"text",text:"Primera\n\nÚltima"}],details:{calls}}, children=batchLines(result.details,[],true);
  env(undefined,"xterm-256color",()=>{
    const folded=paintCard(ui,t,[row,...children],88,1,"group");
    const opened=expandedTool(ui,t,{name:"codemode",row,args:{code:"text(1)"},children,result,partial:false,pad:1,grouped:()=>true}).render(88);
    assert.equal(opened[0],folded[0]);
    for(const lines of [folded,opened]) {assert.deepEqual(lines.filter(l=>l.includes(strike)),[folded[0]]);assert.match(lines.map(ui.stripTerminalSequences).join("\n"),/Permiso denegado/);}
    for(const level of ["ok","pending","error"] as const) assert.equal(paintCard(ui,t,[{...row,level}],88,1,"group")[0],folded[0]);
    assert.deepEqual(paintCard(ui,t,[],88,1),[]);
    // Peer notifications are cards too, but do not gain a synthetic tool title or another rule in their detail.
    const render=familyMessage("sessions",ui),msg={role:"custom" as const,customType:"stela-session",display:true,timestamp:1,details:{fromName:"Diseño"},content:"Hola"};
    for(const expanded of [false,true]) {
      const lines=render(msg,{expanded,outputPad:1,keyText:()=>"",keyHint:()=>""},t)!.render(88);
      assert.ok(lines[0].includes(strike));assert.ok(lines.slice(1).every(l=>!l.includes(strike)));
    }
    env("1","xterm-256color",()=>{const plain=paintCard(ui,t,[row,...children],88,1,"group");assert.deepEqual(folded.slice(1),plain.slice(1));assert.equal(folded.length,plain.length);assert.deepEqual(folded.map(ui.stripTerminalSequences),plain.map(ui.stripTerminalSequences));});
  });
});

test("no color or insufficient space keeps the existing edge, without a replacement character",withPi,async()=>{
  const {ui,theme}=await fixture(), t=theme("light","256color");
  const row: Line={family:"files",verb:"Leer",subject:"datos",notice:"",level:"ok"};
  for(const [noColor,term,width] of [["1","xterm",38],[undefined,"dumb",88],[undefined,"xterm",7]] as const) env(noColor,term,()=>{
    const lines=paintCard(ui,t,[row],width,1);assert.equal(lines[0],lines.at(-1));assert.ok(lines.every(l=>!l.includes(strike)));assert.equal(ui.stripTerminalSequences(lines[0])," ".repeat(width));
  });
});
