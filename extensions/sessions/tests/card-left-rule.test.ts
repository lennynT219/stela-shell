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
import { cardPalette, surfaceBackground, type CardSurface } from "../../blocks/palette.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const withPi = { skip: !cli };
async function fixture() {
  const dir = dirname(cli!), dist = /[\\/]bundle$/.test(dir) ? dirname(dir) : dir;
  const themes = join(dist,"modes","interactive","theme");
  const { loadThemeFromPath } = await import(pathToFileURL(join(themes,"theme.js")).href);
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  return { ui, theme: (look: string, mode: string) => loadThemeFromPath(join(themes,look+".json"),mode) };
}
function withColor(noColor: string | undefined, term: string, run: () => void) {
  const prev = [process.env.NO_COLOR,process.env.TERM];
  const set = (k: string,v?: string) => { if (v === undefined) delete process.env[k]; else process.env[k]=v; };
  try { set("NO_COLOR",noColor); set("TERM",term); run(); } finally { set("NO_COLOR",prev[0]); set("TERM",prev[1]); }
}
const backgrounds = (s: string) => [...s.matchAll(/\x1b\[48;(?:2|5);[\d;]+m/gu)];
const rgb = (s: string) => s.slice("\x1b[48;2;".length,-1).split(";").map(Number);
const surfaces = [...Object.keys(FAMILIES),"readGroup"] as CardSurface[];

test("only column zero fades vertically on each RGB and indexed card; its text and solid fill stay put",withPi,async()=>{
  const { ui,theme }=await fixture();
  withColor(undefined,"xterm-256color",()=>{
    for (const look of ["dark","light"]) for (const mode of ["truecolor","256color"]) for (const width of [38,88]) {
      const t=theme(look,mode), palette=cardPalette(t,ui), heads=new Set<string>();
      for (const s of surfaces) {
        const row: Line={family:s==="readGroup"?"files":s,verb:"Acción",subject:"Objeto",notice:"",level:"ok"};
        const lines=paintCard(ui,t,[row],width,1,s==="readGroup"?"group":"individual");
        const fill=ui.backgroundAnsi(surfaceBackground(palette,s),t.getColorMode());
        const stops=lines.map(line=>{
          const bg=backgrounds(line);
          assert.equal(bg.at(-1)?.[0],fill,s);
          // If there are two backgrounds, the first colors exactly one ordinary space regardless of inset.
          assert.equal(ui.visibleWidth(line.slice(0,bg[0].index)),0);
          if (bg.length>1) { assert.equal(bg.length,2); assert.equal(ui.stripTerminalSequences(line.slice(0,bg[1].index))," "); }
          assert.equal(ui.visibleWidth(line),width); assert.ok(!line.includes("\x1b[9m"));
          return bg[0][0];
        });
        assert.notEqual(stops[0],fill,s); assert.equal(stops.at(-1),fill); heads.add(stops[0]);
        const title=ui.stripTerminalSequences(lines[1]);
        assert.ok(title.includes("Acción")); assert.equal(title.search(/\S/u),width===38?2:3);
        if (mode==="truecolor") {
          const base=rgb(fill), first=rgb(stops[0]);
          const sum=(v: number[])=>v.reduce((a,b)=>a+b,0);
          assert.ok(look==="light" ? sum(first)<sum(base) : sum(first)>sum(base),s);
          for (let y=0;y<lines.length;y++) {
            const t=(y/(lines.length-1))**1.22;
            assert.deepEqual(rgb(stops[y]),base.map((v,i)=>Math.round((1-t)*first[i]+t*v)),s);
          }
        }
      }
      if (mode==="truecolor") assert.equal(heads.size,surfaces.length);
    }
  });
});

test("one continuous edge spans the whole batch in either view, including wrapped results and intrinsic blank lines",withPi,async()=>{
  const { ui,theme }=await fixture(), t=theme("dark","truecolor"), width=38;
  const row: Line={family:"code",tool:"codemode",verb:"Codemode",subject:"2 acciones",notice:"Revisar resultados",level:"warn"};
  const calls=[{id:"1",name:"read",args:"{}",status:"ok"},{id:"2",name:"write",args:'{"path":"x"}',status:"error",error:"Permiso denegado"}];
  const result={content:[{type:"text",text:"Primera\n\nÚltima"}],details:{calls}}, children=batchLines(result.details,[],true);
  for (const open of [false,true]) {
    const render=()=>open ? expandedTool(ui,t,{name:"codemode",row,args:{code:"text(1)"},children,result,partial:false,pad:1,grouped:()=>true}).render(width)
      : paintCard(ui,t,[row,...children],width,1,"group");
    let plain: string[]=[]; withColor("1","xterm",()=>{ plain=render(); });
    withColor(undefined,"xterm",()=>{
      const lines=render(); assert.deepEqual(lines.map(ui.stripTerminalSequences),plain.map(ui.stripTerminalSequences));
      assert.match(lines.map(ui.stripTerminalSequences).join("\n"),/Permiso denegado/);
      for (const [y,line] of lines.entries()) {
        // The abyss-blue reference stroke, read top to bottom over the final height, never restarts at a child.
        const t=(y/(lines.length-1))**1.22;
        const expected=[129,167,234].map((v,i)=>Math.round(v+([25,44,77][i]-v)*t));
        assert.deepEqual(rgb(backgrounds(line)[0][0]),expected);
        if (y===lines.length-1) assert.equal(line,plain[y]);
        else {
          const first=backgrounds(plain[y])[0], x0=first.index+first[0].length;
          assert.equal(plain[y][x0]," ");
          // Compare every byte of the solid field, including the status ink, after its first padding space.
          assert.equal(line.slice(backgrounds(line)[1].index),plain[y].slice(0,x0)+plain[y].slice(x0+1));
        }
      }
    });
  }
});

test("notifications share the left edge; zero padding, unavailable color and hidden slots never borrow a text cell",withPi,async()=>{
  const { ui,theme }=await fixture(), t=theme("light","256color");
  const row: Line={family:"files",verb:"Leer",subject:"datos",notice:"",level:"pending"};
  for (const [noColor,term,width,pad] of [["1","xterm",38,1],[undefined,"dumb",88,1],[undefined,"xterm",7,1],[undefined,"xterm",38,0]] as const) withColor(noColor,term,()=>{
    const lines=paintCard(ui,t,[row],width,pad);
    assert.ok(lines.every(l=>backgrounds(l).length===1 && !l.includes("\x1b[9m")));
    assert.equal(ui.stripTerminalSequences(lines[0])," ".repeat(width));
    if (!pad) assert.ok(ui.stripTerminalSequences(lines[1]).startsWith("📄"));
  });
  withColor(undefined,"xterm",()=>{
    assert.deepEqual(paintCard(ui,t,[],88,1),[]);
    assert.deepEqual(paintCard(ui,t,[row],0,1),[]);
    const msg={role:"custom" as const,customType:"stela-session",display:true,timestamp:1,details:{fromName:"Diseño"},content:"Mensaje"};
    for (const expanded of [false,true]) {
      const lines=familyMessage("sessions",ui)(msg,{expanded,outputPad:1,keyText:()=>"",keyHint:()=>""},t)!.render(88);
      assert.notEqual(backgrounds(lines[0])[0][0],backgrounds(lines.at(-1)!)[0][0]);
      assert.equal(ui.stripTerminalSequences(lines[0])," ".repeat(88));
    }
  });
});
