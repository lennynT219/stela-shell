import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { paintLeftRule } from "../../blocks/left-rule.ts";
import { footerQuotaWindow, type Quota } from "../codex-quota.ts";
import { footerMeter, footerPlain, paintFooter } from "../footer-meter.ts";
import { layoutUsageFooter } from "../usage-footer.ts";

const cli=process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const count=(s:string)=>s.length;
const truncate=(s:string,n:number,end="…")=>n<=0 ? "" : s.length<=n ? s : s.slice(0,n-end.length)+end;
const spaceAt=(width:number)=>({width,cells:count,truncate});
const quota: Quota={state:"ok",windows:[{kind:"Principal",minutes:10080,used:28},{kind:"Secundaria",minutes:300,used:64}]};
const fields={context:38,cost:"US$0.42",model:"gpt-5.6-luna",effort:"high",speed:"fast",quota};
const base="Ctx ▬▬▬───── 38% · US$0.42  │  gpt-5.6-luna · high · fast";

test("the footer keeps telemetry in order and fits quota without shortening the model or undocking", () => {
  const line=(width:number,data=fields)=>footerPlain(layoutUsageFooter(data,spaceAt(width),width-9));
  assert.equal(line(120),base+"  │  5h ▬▬▬▬▬─── 64%");
  assert.equal(line(84),base+"  │  5h ▬▬▬─ 64%");
  assert.equal(line(78),base+" │ 5h ▬─ 64%", "a two-cell quota meter fits exactly beside Stela");
  assert.equal(line(38),"Ctx ▬▬── 38%·US$0.42 │ gpt-…·high·fast");
  for (let width=0;width<=120;width++) assert.ok(count(line(width))<=width,`exceeds ${width} cells`);
  assert.deepEqual(footerQuotaWindow(quota),{label:"5h",used:64});
  assert.deepEqual(footerQuotaWindow({state:"ok",windows:[{kind:"Secundaria",used:100}]}),{label:"Secundaria",used:100});
  assert.equal(footerQuotaWindow({state:"unavailable"}),undefined);
  assert.equal(footerPlain(layoutUsageFooter({cost:"US$0.42",model:"modelo"},spaceAt(100))),"Ctx — · US$0.42  │  modelo");
  assert.match(line(120,{...fields,context:0}),/^Ctx ─{8} 0% · US\$0\.42/u);
  assert.match(line(120,{...fields,context:104}),/^Ctx ▬{8} 104% · US\$0\.42/u);

  const longUsage={context:55,cost:"US$123.45",model:"gpt-6.2-sol",effort:"max"};
  const withQuota=(width:number)=>layoutUsageFooter({...longUsage,quota},spaceAt(width),width-9);
  for (const width of [52,54,56,59,64,72,84,120]) {
    const core=layoutUsageFooter(longUsage,spaceAt(width)), parts=withQuota(width), text=footerPlain(parts);
    const limit=count(footerPlain(core))<=width-9 ? width-9 : width;
    assert.ok(count(text)<=limit,`${width}: ${text}`);
    assert.equal(parts.find(p=>p.ink==="model")?.text,core.find(p=>p.ink==="model")?.text);
    assert.match(text,/US\$123\.45.*5h [▬─]{2,8} 64%$/u);
    assert.equal(parts.filter(p=>p.ink==="meter").length,2);
  }
  // At 59 columns, both meters compact to two cells and use only the 50 free cells.
  assert.equal(footerPlain(withQuota(59)),"Ctx ▬─ 55%·US$123.45 │ gpt-6.2-sol·max │ 5h ▬─ 64%");
  const narrow=footerPlain(withQuota(38));
  assert.ok(count(narrow)<=38);
  assert.match(narrow,/55%.*US\$123\.45/u);
  assert.doesNotMatch(narrow,/64%|5h/u);
});

test("both meters round to whole cells and keep a distinct fill and track without color", () => {
  for (const length of [2,4,8]) for (const percent of [0,2,12,25,38,49,50,55,64,69,70,100,104]) {
    const filled=Math.floor((length*Math.min(percent,100)+50)/100);
    const text="▬".repeat(filled)+"─".repeat(length-filled);
    const meter=footerMeter(percent,length);
    assert.deepEqual(meter,{ink:"meter",text,filled,percent},`${percent}% of ${length} cells`);
    assert.equal(paintFooter([meter]),text);
  }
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
  assert.equal(ui.visibleWidth(footerMeter(64,8).text),8);
  for (const {name,mode,bands,track,gray,blue} of [
    {name:"dark",mode:"truecolor",bands:["2;77;207;255","2;149;157;255","2;198;149;243"],track:"2;133;133;133",gray:"2;168;168;168",blue:"2;77;207;255"},
    {name:"dark",mode:"256color",bands:["5;45","5;147","5;177"],track:"5;244",gray:"5;248",blue:"5;45"},
    {name:"light",mode:"truecolor",bands:["2;0;96;135","2;75;83;174","2;118;66;161"],track:"2;119;119;119",gray:"2;95;95;95",blue:"2;0;101;139"},
    {name:"light",mode:"256color",bands:["5;25","5;60","5;91"],track:"5;243",gray:"5;241",blue:"5;25"},
  ]) {
    const theme=loadThemeFromPath(join(themeDir,name+".json"),mode);
    for (const [context,filled,band] of [[49,4,0],[50,4,1],[69,6,1],[70,6,2]] as const) {
      const parts=layoutUsageFooter({...fields,context,quota:{state:"ok",windows:[{kind:"Principal",minutes:300,used:context}]}},space);
      const painted=paintFooter(parts,theme,ui);
      const stops=[...painted.matchAll(/\x1b\[38;([\d;]+)m▬/gu)].map(m=>m[1]);
      const end=bands[band], [kind,value,g,b]=end.split(";").map(Number);
      const fill=kind===5 ? {kind:"indexed" as const,index:value} : {kind:"rgb" as const,r:value,g,b};
      // Turn the tool card's edge sideways: each background cell is now a stroke's foreground.
      const edge=paintLeftRule(ui,theme,fill,Array<string>(filled).fill(" "),1)
        .map(row=>/^\x1b\[48;([\d;]+)m/u.exec(row)?.[1]);
      assert.equal(edge.at(-1),end);
      assert.notEqual(edge[0],end);
      assert.deepEqual(stops,[...edge,...edge]);
      assert.deepEqual([...painted.matchAll(/\x1b\[38;([\d;]+)m(─+)/gu)].map(m=>[m[1],m[2].length]),
        [[track,8-filled],[track,8-filled]]);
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
  process.env.NO_COLOR="1";
  const theme=loadThemeFromPath(join(themeDir,"dark.json"),"truecolor");
  const parts=layoutUsageFooter(fields,space), plain=paintFooter(parts,theme,ui);
  assert.equal(plain,footerPlain(parts));
  assert.doesNotMatch(plain,/\x1b/u);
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
