import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { panelStatus, readGitSummary } from "../git-summary.ts";
import { DELIVERY_ENTRY, deliveryText, describeDelivery, lastDelivery, registerDeliveries } from "../panel-delivery.ts";
import { sectionList, sectionPainter, iconKey, type PanelState } from "../panel-sections.ts";
import { TaskQueue, validateAssignment } from "../../subagents/tasks.ts";

const quiet={toggle(){},inspect(){},question(){},canOpen:()=>false,toggleCaps(){},showKey(){},openDelivery(){},capabilities:()=>["✓ Web"]};
const theme={fg:(_r:string,s:string)=>s,bold:(s:string)=>s,style:(s:string)=>s} as any;
const painter=sectionPainter(theme,{truncateToWidth:(s,w)=>s.length>w?s.slice(0,Math.max(0,w-1))+"…":s,width:s=>s.length});
const text=(state:PanelState)=>sectionList(state,36,painter,quiet).map(l=>l.text.trim());

test("Panel: unknown, observed absence and evidence are independent; optional sections have no placeholder",()=>{
  const state:PanelState={open:true,tasks:[],questions:[],name:"nombre muy largo ".repeat(8)};
  assert.ok(text(state).includes("Subagentes"),"missing task signal is not an observed zero");
  state.launched=0;let rows=text(state);
  assert.deepEqual(rows.slice(1),["","Brain ✦ Sin comprobar ✦ ?","","Subagentes ✦ 0 lanzados","","▸ Capacidades"]);
  assert.match(rows[0],/…\s+×$/u);
  state.project=null; state.memory="read"; state.launched=2; state.lastClosed={id:"x",label:"Resultado largo ".repeat(8),state:"failed"};
  state.quota={state:"ok",windows:[{kind:"Principal",minutes:300,used:43}]}; state.delivery={id:"y",title:"Entrega",check:"una prueba falló"};
  state.tasks=[{id:"z",label:"Ajuste",objective:"...",state:"running"}]; state.git={root:"/repo/Real",branch:"main",ahead:"2",behind:"1",tracked:3,untracked:2};
  rows=text(state);
  assert.ok(rows.includes("…/Real"));assert.ok(rows.some(l=>/^main ↑2 ↓1 3 .* 2 /u.test(l)));
  assert.ok(rows.includes("Brain ✦ Sin proyecto ✦ 📖︎")); assert.ok(rows.includes("Según la respuesta: una prueba falló"));
  assert.ok(rows.includes("En curso ✦ Ajuste"));assert.match(rows.find(l=>l.startsWith("Último cierre:"))!,/… ✦ fallida$/u);
  assert.ok(rows.includes("Uso · Codex"));assert.match(rows.find(l=>l.includes("Reinicio"))!,/^Ventana\s+Usado\s+Reinicio$/u);
  assert.ok(!rows.join("\n").includes("verificada"));
  for (const [mark,what] of [["read","Memoria leída"],["verified","Guardada y releída"],["saved","Guardada; relectura sin confirmar"],["uncertain","Intento de guardado sin confirmar"]] as const) {
    assert.equal(iconKey({...state,memory:mark})[2],what);
  }
});

test("Git from a subfolder: branch states, binary and unique file counts, unchanged index",async()=>{
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),"ss-panel-paths-"))),sub=join(root,"sub"); mkdirSync(sub);
  const git=(...args:string[])=>execFileSync("git",["-c","user.name=Fixture","-c","user.email=t@example.invalid","-c","commit.gpgsign=false",...args],{cwd:root});
  const sample=()=>readGitSummary(sub,AbortSignal.timeout(10000));
  try {
    assert.equal(await sample(),undefined);
    git("init","-q","-b","main");writeFileSync(join(sub,"old file"),"one\n");git("add",".");
    writeFileSync(join(sub,"new A"),"untracked");
    const unborn=await sample();
    assert.deepEqual([unborn?.branch,unborn?.ahead,unborn?.behind,unborn?.tracked,unborn?.untracked],["main",undefined,undefined,1,1]);

    const binary=join(sub,"binary");
    writeFileSync(binary,Buffer.from([0,1,2]));git("add","sub/binary");git("commit","-qm","baseline");
    git("branch","upstream");git("branch","--set-upstream-to=upstream");
    writeFileSync(binary,Buffer.from([0,1,2,3]));
    const aligned=await sample();
    assert.deepEqual([aligned?.branch,aligned?.ahead,aligned?.behind,aligned?.tracked,aligned?.untracked],["main","0","0",1,1]);

    git("switch","-q","upstream");git("commit","--allow-empty","-qm","upstream");git("switch","-q","main");
    for (const label of ["one","two"]) git("commit","--allow-empty","-qm",label);
    git("mv","sub/old file","renamed file");writeFileSync(join(root,"renamed file"),"one\ntwo\n");
    writeFileSync(join(root,"next"),"stage");git("add","next");writeFileSync(join(root,"next"),"not staged");
    writeFileSync(join(sub,"new B"),"untracked");
    const index=join(root,".git","index"), before=readFileSync(index);
    const g=await sample(); assert.equal(g?.root.replaceAll("\\","/").toLowerCase(),root.replaceAll("\\","/").toLowerCase());
    // Binary, rename, and staged/unstaged file count once each; new files share one directory.
    assert.deepEqual([g?.branch,g?.ahead,g?.behind,g?.tracked,g?.untracked],["main","2","1",3,2]);assert.deepEqual(readFileSync(index),before);
    git("update-ref","-d","refs/heads/upstream");
    const lost=await sample(); assert.deepEqual([lost?.branch,lost?.ahead,lost?.behind],["main",undefined,undefined]);
    git("checkout","--detach","-q");
    assert.equal((await sample())?.branch,`HEAD@${git("rev-parse","HEAD").toString("utf8").trim().slice(0,7)}`);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("Git porcelain -z keeps an opaque rename source and deduplicates a deleted/recreated path",()=>{
  const head="# branch.oid (initial)\0# branch.head main\0";
  const input=head+"2 R. N... a b c d e R100 dest\0? fake\nsource\0"+"1 D. N... a b c d e same\npath\0? same\npath\0? new\0";
  const g=panelStatus("/",Buffer.from(input),true);assert.deepEqual([g?.tracked,g?.untracked],[2,1]);
  assert.equal(panelStatus("/",Buffer.from(head),false)?.tracked,undefined);assert.equal(panelStatus("/",Buffer.from(input.slice(0,-1)),true),undefined);
});

const message=(id:string,reason:string,blocks:any[]=[])=>({type:"message",id,message:{role:"assistant",stopReason:reason,content:blocks}} as any);
test("Only an original terminal reply on this branch survives settlement and replay; never quote reasoning, progress or tool calls",()=>{
  const callbacks:Record<string,Function>={},marks:any[]=[],updates:string[]=[],branch:any[]=[];
  const manager={getBranch:()=>branch},ctx={sessionManager:manager},pi={on:(key:string,fn:Function)=>{callbacks[key]=fn;},appendEntry:(name:string,data:any)=>{const e={type:"custom",customType:name,data};marks.push(e);branch.push(e);}};
  const reset=registerDeliveries(pi as any,c=>c.sessionManager===(manager as any),d=>updates.push(d.title));
  const turn=(id:string,reason:string,blocks:any[])=>{callbacks.turn_start({},ctx); branch.push(message(id,reason,blocks)); callbacks.turn_end({messageEntryId:id,outcome:"completed"},ctx);};
  const t=(s:string)=>({type:"text",text:s});
  turn("a","stop",[t("Avance antes de una continuación")]);turn("b","aborted",[t("Respuesta interrumpida")]);callbacks.agent_settled({aborted:true},ctx);
  for (const [reason,blocks] of [["length",[t("Cortado")]],["stop",[t("Texto"),{type:"toolCall"}]],["stop",[{...t("Solo progreso"),textSignature:'{"v":1,"phase":"commentary"}'}]]] as const) {
    turn("bad",reason,[...blocks]);callbacks.agent_settled({aborted:false},ctx);
  }
  assert.equal(marks.length,0);
  const body="# Guía\n\nComprobación: dos casos pasaron, uno falló.";
  turn("ok","stop",[{type:"thinking",thinking:"private"},{...t("parcial"),textSignature:'{"v":1,"phase":"commentary"}'},t(body)]);
  assert.equal(lastDelivery(branch),undefined);callbacks.agent_settled({aborted:false},ctx);
  assert.deepEqual(updates,["Guía"]);assert.deepEqual(marks[0],{type:"custom",customType:DELIVERY_ENTRY,data:{messageId:"ok"}});
  assert.equal(deliveryText(branch,"ok"),body);assert.equal(lastDelivery(branch)?.check,"dos casos pasaron, uno falló.");
  assert.equal(lastDelivery([marks[0]] as any),undefined);assert.equal(lastDelivery(branch.slice(0,-1)),undefined);
  assert.equal(describeDelivery("x","```\nChecks: passed\n```\nSin datos").check,undefined);
  assert.equal(describeDelivery("x","Pasaron 4 pruebas de integración.").check,"Pasaron 4 pruebas de integración.");
  const mixed=describeDelivery("x","## Pruebas\n\n- Primera: pasó\n- Segunda: falló");
  assert.equal(mixed.moreChecks,true);assert.ok(text({open:true,tasks:[],questions:[],delivery:mixed}).includes("Comprobación comunicada · ver texto"));
  turn("late","stop",[t("old")]);reset();callbacks.agent_settled({aborted:false},ctx);assert.equal(marks.length,1);
});

test("Last observed task closure uses completion order, not admission order or whether results were acknowledged",async()=>{
  const q=new TaskQueue(1), base={objective:"Check",references:["fixture"],done_when:"Done"};
  let finish!:()=>void, notify!:()=>void; const started=new Promise<void>(r=>{notify=r;});
  const enqueue=(label:string)=>q.enqueue(validateAssignment({...base,label,objective:label}),label,()=>new Promise(resolve=>{notify();finish=()=>resolve({status:"completed",output:"evidence",error:"",trace:[],diagnostics:"",truncated:false});})).task.id;
  const first=enqueue("First"),second=enqueue("Second");await started;q.cancel(second);
  assert.deepEqual(q.lastClosed,{id:second,label:"Second",state:"cancelled"});finish();await q.waitForIdle();q.markDelivered([second]);
  assert.deepEqual(q.lastClosed,{id:first,label:"First",state:"completed"});
});
