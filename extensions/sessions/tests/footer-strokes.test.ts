import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { footerMeter, footerPlain, paintFooter } from "../footer-meter.ts";
import { layoutUsageFooter } from "../usage-footer.ts";

const cli=process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const fields={context:55,cost:"US$123.45",model:"gpt-6.2-sol",effort:"max"};
const quota={state:"ok",windows:[{kind:"Principal",minutes:300,used:64}]} as const;
const usage={...fields,quota:{state:quota.state,windows:[...quota.windows]}};

test("Both meters draw centered strokes, round occupied cells and remain legible without color",()=>{
  for (const length of [2,4,8]) for (const pct of [0,12,25,38,49,50,55,64,69,70,100]) {
    const meter=footerMeter(pct,length);
    const expected=Math.floor((length*pct+50)/100);
    assert.equal(meter.text,"━".repeat(expected)+"─".repeat(length-expected));
    assert.equal(paintFooter([meter]),meter.text);
  }
  const theme={appearance:"dark",getColorMode:()=>"256color",fg:(_key:string,s:string)=>s,
    style:(s:string,options:{fg:{index:number}})=>`<${options.fg.index}>${s}`} as unknown as Theme;
  const prev=process.env.NO_COLOR, term=process.env.TERM;
  try {
    delete process.env.NO_COLOR; process.env.TERM="xterm-256color";
    const ink=(p:number)=>paintFooter([footerMeter(p,8)],theme);
    assert.match(ink(49),/^<39>━.*<244>────$/u); assert.match(ink(50),/^<105>━.*<244>────$/u);
    assert.match(ink(69),/^<105>━.*<244>──$/u); assert.match(ink(70),/^<141>━.*<244>──$/u);
    process.env.NO_COLOR="1"; assert.equal(ink(70),"━━━━━━──");
  } finally {
    if (prev===undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR=prev;
    if (term===undefined) delete process.env.TERM; else process.env.TERM=term;
  }
});

test("Pi widths: short bars make room for quota without shortening the selected model or leaving a docked row",{skip:!cli},async()=>{
  const {visibleWidth,truncateToWidth} = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const layout=(w:number)=>({width:w,cells:visibleWidth,truncate:truncateToWidth});
  const bars=(w:number,inlineWidth=w-9)=>layoutUsageFooter(usage,layout(w),inlineWidth);
  const parts=bars(84);
  assert.equal(footerPlain(parts),"Ctx ━━━━──── 55% · US$123.45  │  gpt-6.2-sol · max  │  5h ━━━━━─── 64%");
  for(const w of [52,54,56,64,72,84,120]) {
    const core=layoutUsageFooter(fields,layout(w)), line=bars(w);
    const text=footerPlain(line), base=footerPlain(core);
    assert.ok(visibleWidth(text)<=(visibleWidth(base)<=w-9 ? w-9 : w),`${w}: ${text}`);
    assert.equal(line.find(p=>p.ink==="model")?.text,core.find(p=>p.ink==="model")?.text);
    assert.match(text,/US\$123\.45/u); assert.match(text,/5h [━─]{2,8} 64%$/u);
    assert.equal(line.filter(p=>p.ink==="meter").length,2);
  }
  const narrow=footerPlain(bars(38)); assert.ok(visibleWidth(narrow)<=38); assert.ok(narrow.includes("55%"));
  assert.doesNotMatch(narrow,/64%|5h/u); // two meters and the required fields cannot fit
  assert.equal(visibleWidth(footerMeter(64,8).text),8);
});
