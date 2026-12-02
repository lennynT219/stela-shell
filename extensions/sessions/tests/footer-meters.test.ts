import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { footerQuotaWindow, type Quota } from "../codex-quota.ts";
import { footerPlain, paintFooter } from "../footer-meter.ts";
import { layoutUsageFooter } from "../usage-footer.ts";

const cli=process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const count=(s:string)=>s.length;
const truncate=(s:string,n:number,end="…")=>n<=0 ? "" : s.length<=n ? s : s.slice(0,n-end.length)+end;
const quota: Quota={state:"ok",windows:[{kind:"Principal",minutes:10080,used:28},{kind:"Secundaria",minutes:300,used:64}]};
const fields={context:38,cost:"US$0.42",model:"gpt-5.6-luna",effort:"high",speed:"fast",quota};
const base="Ctx ███░░░░░ 38% · US$0.42  │  gpt-5.6-luna · high · fast";

test("the footer orders context, unchanged cost, model, effort and speed before the bare quota window", () => {
  const line=(width:number,inlineWidth=width-9, data=fields)=>
    footerPlain(layoutUsageFooter(data,{width,cells:count,truncate},inlineWidth));
  assert.equal(line(120),base+"  │  5h █████░░░ 64%");
  assert.equal(line(84),base+"  │  5h ███░ 64%", "the optional meter shrinks to keep the same row as the portrait");
  assert.equal(line(78),base, "no displacement or model shortening solely for quota");
  assert.equal(line(38),"Ctx ██░░ 38%·US$0.42 │ gpt-…·high·fast");
  for (let width=0;width<=120;width++) assert.ok(count(line(width))<=width,`exceeds ${width} cells`);
  assert.deepEqual(footerQuotaWindow(quota),{label:"5h",used:64});
  assert.deepEqual(footerQuotaWindow({state:"ok",windows:[{kind:"Secundaria",used:100}]}),{label:"Secundaria",used:100});
  assert.equal(footerQuotaWindow({state:"unavailable"}),undefined);
  assert.equal(footerPlain(layoutUsageFooter({cost:"US$0.42",model:"modelo"},{width:100,cells:count,truncate})),"Ctx — · US$0.42  │  modelo");
  assert.match(line(120,111,{...fields,context:0}),/^Ctx ░{8} 0% · US\$0\.42/u);
  assert.match(line(120,111,{...fields,context:104}),/^Ctx █{8} 104% · US\$0\.42/u);
});

test("the displayed thresholds paint both meters alike, with gray model, ordered effort and independent blue speed", {skip:!cli}, async t=>{
  const {NO_COLOR,TERM}=process.env;
  delete process.env.NO_COLOR;
  process.env.TERM="xterm-256color";
  t.after(()=>{
    if (NO_COLOR===undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR=NO_COLOR;
    if (TERM===undefined) delete process.env.TERM; else process.env.TERM=TERM;
  });
  const dist=dirname(cli!); const themeDir=join(/[\\/]bundle$/u.test(dist) ? dirname(dist):dist,"modes/interactive/theme");
  const {loadThemeFromPath}=await import(pathToFileURL(join(themeDir,"theme.js")).href);
  const ui=await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const space={width:120,cells:ui.visibleWidth,truncate:ui.truncateToWidth};
  for (const {name,mode,bands,gray,blue} of [
    {name:"dark",mode:"truecolor",bands:["2;41;157;240","2;120;139;255","2;173;118;232"],gray:"2;168;168;168",blue:"2;77;207;255"},
    {name:"dark",mode:"256color",bands:["5;39","5;105","5;141"],gray:"5;248",blue:"5;45"},
    {name:"light",mode:"truecolor",bands:["2;0;85;142","2;60;71;159","2;97;55;135"],gray:"2;95;95;95",blue:"2;0;101;139"},
    {name:"light",mode:"256color",bands:["5;19","5;56","5;54"],gray:"5;241",blue:"5;25"},
  ]) {
    const theme=loadThemeFromPath(join(themeDir,name+".json"),mode);
    for (const [context,filled,band] of [[49,4,0],[50,4,1],[69,6,1],[70,6,2]]) {
      const parts=layoutUsageFooter({...fields,context,quota:{state:"ok",windows:[{kind:"Principal",minutes:300,used:context}]}},space);
      const painted=paintFooter(parts,theme);
      const blocks=[...painted.matchAll(/\x1b\[38;([\d;]+)m█/gu)].map(m=>m[1]);
      assert.equal(blocks.length,filled*2);
      assert.equal(blocks[0],bands[band]);
      assert.deepEqual(blocks.slice(0,filled),blocks.slice(filled));
      assert.equal(new Set(blocks).size,3);
      assert.equal(ui.stripTerminalSequences(painted),footerPlain(parts));
      assert.ok(painted.includes(`\x1b[38;${gray}mgpt-5.6-luna`));
      assert.ok(painted.includes(`\x1b[38;${blue}mfast`));
      assert.ok(painted.includes(theme.fg("dim"," · US$0.42  │  ")));
    }
    const levels=new Set<string>();
    for (const effort of ["minimal","low","medium","high","xhigh","max"]) {
      const painted=paintFooter(layoutUsageFooter({...fields,effort},space),theme);
      const fg=new RegExp(`\\x1b\\[38;([\\d;]+)m${effort}\\x1b`,'u').exec(painted)?.[1];
      assert.ok(fg && fg!==gray,effort);
      levels.add(fg);
    }
    assert.equal(levels.size,6);
    assert.ok(paintFooter(layoutUsageFooter({...fields,effort:"off"},space),theme).includes(`\x1b[38;${gray}moff`));
  }
  const shorthand=layoutUsageFooter({...fields,model:"模型モデルの長い識別子"},{...space,width:38},29);
  assert.ok(ui.visibleWidth(footerPlain(shorthand))<=38);
  assert.match(footerPlain(shorthand),/38%.*US\$0\.42.*high·fast$/u);
  process.env.NO_COLOR="1";
  const theme=loadThemeFromPath(join(themeDir,"dark.json"),"truecolor");
  const parts=layoutUsageFooter(fields,space);
  assert.equal(paintFooter(parts,theme),footerPlain(parts));
  assert.doesNotMatch(paintFooter(parts,theme),/\x1b/u);
});

test("Linux Pi: meters keep their order, quota handoff and editor placement across 120, 84 and 38 columns", {
  skip:!cli || process.platform!=="linux", timeout:45_000,
},()=>{
  const fixture=fileURLToPath(new URL("./fixtures/footer-meters.py",import.meta.url));
  const run=spawnSync("python3",["-B",fixture,process.execPath,cli!],{encoding:"utf8",timeout:40_000});
  assert.ifError(run.error);
  assert.equal(run.status,0,(run.stdout+run.stderr).slice(0,5200));
  assert.match(run.stdout,/verified fullscreen and regular usage meters/u);
});
