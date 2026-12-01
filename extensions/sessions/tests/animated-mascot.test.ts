import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Tool } from "../../blocks/families.ts";
import { SLEEP, SPIN, THINK, WAKE } from "../mascot-sequence-art.ts";
import { FrameAlarm, MascotClock, framePNGs, type Frame } from "../mascot-sequences.ts";

const tools = Object.keys(SPIN) as Tool[];
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const sha = (s: string) => createHash("sha256").update(s, "base64").digest("hex");
const sig = (f: Frame, banded: boolean) => framePNGs(f,banded).map(sha).join(":");

test("first text wakes just once; clearing rearms sleep, work takes precedence, no stale wake at settlement", () => {
  const c = new MascotClock(), idle = c.at(100,false,false);
  assert.notEqual(c.at(1000,false,false).frame, idle.frame);
  c.firstText(1000);
  const one = c.at(1150,true,false); assert.equal(one.frame,c.at(1550,true,false).frame);
  const both = c.at(2100,true,false); assert.equal(both.frame,c.at(2890,true,false).frame);
  assert.notEqual(one.frame,both.frame); assert.notEqual(c.at(3110,true,false).frame,both.frame);
  assert.deepEqual(c.at(3500,true,false), { frame: "calm" });
  assert.deepEqual(c.at(3600,false,false).frame,idle.frame); c.firstText(3620);
  assert.equal(c.at(3650,true,true).frame, THINK[0][1]); assert.deepEqual(c.at(3700,true,false), { frame: "calm" });
  // Restored text alone is not a first key. Session/tree navigation cannot carry an old wake into it.
  c.firstText(4000); c.reset(); assert.deepEqual(c.at(4100,true,false), { frame: "calm" });
});

test("each tool inherits the running rotation, including nested handoff and return to Codemode", () => {
  const c = new MascotClock(); c.at(0,false,true);
  assert.equal(c.at(50,true,true,"codemode").frame,"codemode");
  for (const [i,tool] of tools.entries()) {
    const now = 50 + (i+1)*37.5, phase = (i+1)%20;
    assert.deepEqual(c.at(now,true,true,tool), { frame: phase ? SPIN[tool][phase-1] : tool, next: now+37.5 });
  }
  assert.equal(c.at(1200,true,true,"codemode").frame, SPIN.codemode[9]);
  assert.equal(c.at(1220,true,true).frame,THINK[0][1]);
  assert.equal(c.at(1720,true,true).frame,THINK.find(([t])=>t===500)![1]);
});

test("a hidden or unmounted portrait stops its redraw alarm; visible ticks do not rearm themselves", async () => {
  let paints=0; const a=new FrameAlarm(()=>{paints++;});
  const pause=()=>new Promise(resolve=>setTimeout(resolve,28));
  a.plan(performance.now()+10); a.plan(undefined); await pause(); assert.equal(paints,0);
  a.plan(performance.now()+6); await pause(); await pause(); assert.equal(paints,1);
  a.plan(performance.now()+10); a.dispose(); a.plan(performance.now()+5); await pause(); assert.equal(paints,1);
});

async function python(args: string[], source: Iterable<string>, timeout: number) {
  const child=spawn("python3",["-B",...args],{ stdio: ["pipe","pipe","pipe"],timeout, env:process.env });
  let out="", err=""; child.stdout.on("data",x=>{out+=x;}); child.stderr.on("data",x=>{err=(err+x).slice(-150000);});
  const [result, sent] = await Promise.allSettled([once(child,"close"),pipeline(Readable.from(source),child.stdin)]);
  if (result.status === "rejected") throw result.reason;
  if (result.value[0]!==0 && result.value[0]!==77) throw Error(`Fixture failed: ${result.value}; ${err.replace(/[a-zA-Z0-9+/=]{170,}/g,"[PNG]")}`);
  if (result.value[0]!==77 && sent.status === "rejected") throw sent.reason;
  return {status:result.value[0],out};
}

test("independent SVG key poses and all rotating atlas instruments match the decoded terminal art", {timeout: 80_000}, async t => {
  function* rows() {
    const row=(stage:string,tool:string,time:number,frame:Frame)=>JSON.stringify([stage,tool,time,framePNGs(frame,false)[0],framePNGs(frame,true)])+"\n";
    for (const [stage,steps] of [["sleep",SLEEP],["wake",WAKE],["think",THINK]] as const)
      for (const [ms,f] of steps) yield row(stage,"",ms,f);
    yield row("calm","",0,"calm");
    for (const tool of tools) for (const [i,f] of [tool,...SPIN[tool]].entries()) yield row("tool",tool,i,f);
  }
  try { const r=await python([fixture("animated-art.py")],rows(),70_000);
    if (r.status===77) return t.skip("Pillow or rsvg-convert unavailable"); assert.match(r.out,/23 fixed eye-blue glyphs/);
  } catch (e) { if ((e as NodeJS.ErrnoException).code==="ENOENT") return t.skip("Python unavailable"); throw e; }
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
for (const mode of ["fullscreen","regular"]) for (const scenario of ["base","calls","catalog","helper"]) {
  test(`Pi ${mode}: animated ${scenario}, live input and unchanged tool boundaries`,{skip: !cli||process.platform!=="linux",timeout:65_000},async()=>{
    const banded=mode==="regular", sum=(f:Frame)=>sig(f,banded);
    const steps=(s:typeof SLEEP)=>Object.fromEntries(s.map(([t,f])=>[t,sum(f)]));
    const relevant=scenario==="catalog"?tools:scenario==="calls"?["ss_knowledge_list","ss_web_search","ss_memory_read","codemode"] as Tool[]:[];
    const keys={calm:sum("calm"), sleep:steps(SLEEP), wake:steps(WAKE),think:steps(THINK),
      tools:Object.fromEntries(relevant.map(n=>[n,[n,...SPIN[n]].map(sum)]))};
    const r=await python([fixture("animated-mascot.py"),process.execPath,cli!,mode,scenario],[JSON.stringify(keys)],55_000);
    assert.match(r.out,/Verified animated/);
  });
}
