import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { REQUEST_TASKS, TASKS_EVENT, type TaskRow, type TaskSignal } from "../../activity-events.ts";
import { registerActivity } from "../activity.ts";
import type { Quota } from "../codex-quota.ts";
import { footerPlain } from "../footer-meter.ts";
import { layoutUsageFooter } from "../usage-footer.ts";

const space = (width: number) => ({width,cells:(s: string)=>s.length,
  truncate:(s: string,w: number,end="…")=>w<1 ? "" : s.length<=w ? s : s.slice(0,w-1)+end});
const usage = {context:38,cost:"US$0.42",model:"modelo",effort:"high",speed:"fast"};
const quota: Quota = {state:"ok",windows:[{kind:"Principal",minutes:300,used:64}]};
const fields = {...usage,quota};

test("the footer appends only active tasks after the existing usage and quota", () => {
  // Round independently: 38% of 8 cells fills 3; 64% of 8 fills 5.
  const core="Ctx ▬▬▬───── 38% · US$0.42  │  modelo · high · fast";
  const base=core+"  │  5h ▬▬▬▬▬─── 64%";
  for (const [taskCount,expected] of [[undefined,base],[0,base],[1,base+"  │  1 tarea"],[9,base+"  │  9 tareas"]] as const) {
    assert.equal(footerPlain(layoutUsageFooter({...fields,taskCount},space(120))),expected);
  }
  assert.equal(footerPlain(layoutUsageFooter({...usage,taskCount:2},space(120))),core+"  │  2 tareas");
});

test("the task label never shortens the fitted usage or quota, or moves the docked footer", () => {
  const line=(taskCount: number | undefined, width: number, inline=width)=>layoutUsageFooter({...fields,taskCount},space(width),inline);
  const full=line(undefined,120), used=footerPlain(full).length;
  assert.deepEqual(line(2,120,used+10),full,"a too-long suffix cannot move the footer to its own row");
  assert.equal(footerPlain(line(2,120,used+11)),footerPlain(full)+" │ 2 tareas");
  assert.deepEqual(line(2,used+10),full,"the quota band stays full width rather than making room for tasks");
  assert.deepEqual(line(2,38),line(undefined,38));
  assert.equal(footerPlain(line(2,120,35)),footerPlain(full)+"  │  2 tareas",
    "a footer already on its own row can use the rest of that row");
});

test("task events count beyond the Panel list cap and follow visibility and owning chat", () => {
  const events=new EventEmitter(), handlers=new Map<string,Function>();
  let id="one", requests=0, draws=0;
  let widget: {render(width:number):readonly string[]} | undefined;
  const host={mode:"regular",terminal:{columns:120,rows:60},requestRender(){draws++;}};
  const theme={bold:(s:string)=>s,fg:(_name:string,s:string)=>s,style:(s:string)=>s};
  const ctx={mode:"tui",cwd:join(tmpdir(),`ss-footer-tasks-${randomUUID()}`),
    sessionManager:{getSessionId:()=>id,getSessionName:()=>"Prueba",getBranch:()=>[]},
    ui:{setWidget(_name:string,make?:Function){widget=make?.(host,theme);}}} as unknown as ExtensionContext;
  events.on(REQUEST_TASKS,()=>requests++);
  const pi={on:(name:string,handler:Function)=>handlers.set(name,handler),events,registerCommand(){},registerShortcut(){},getActiveTools:()=>[]} as unknown as ExtensionAPI;
  const panel=registerActivity(pi,{truncateToWidth:space(120).truncate} as Parameters<typeof registerActivity>[1],()=>false,undefined,
    async()=>assert.fail("task updates must not read quota"),()=>undefined);
  const lifecycle=(name:string)=>handlers.get(name)!({},ctx);
  const rows=(states: TaskRow["state"][])=>states.map((state,i)=>({id:`task-${i}`,label:`Tarea ${i+1}`,objective:"Ejemplo local",state}));
  const update=(tasks:TaskRow[], session=id, manager=ctx.sessionManager)=>{
    let claimed=false;
    events.emit(TASKS_EVENT,{manager,id:session,tasks,launched:20,claim(){claimed=true;}} satisfies TaskSignal);
    return claimed;
  };
  try {
    lifecycle("session_start"); assert.equal(requests,1); assert.equal(panel.footerTasks(ctx),undefined);
    const active=rows(["queued","running","cancelling","running","running","queued","queued","queued","queued","completed","failed","cancelled"]);
    const before=draws;
    assert.ok(update(active)); assert.equal(panel.footerTasks(ctx),9); assert.ok(draws>before);
    assert.deepEqual(widget?.render(120),[],"no second task notice above the editor");
    assert.equal(update([],"different"),false);
    assert.equal(update([],id,{...ctx.sessionManager}),false);
    assert.equal(panel.footerTasks({...ctx,cwd:tmpdir()}),undefined);
    assert.equal(panel.footerTasks(ctx),9);
    panel.toggle(); assert.equal(panel.footerTasks(ctx),undefined);
    let screen=widget?.render(120).join("\n") ?? "";
    assert.match(screen,/Subagentes.*20 lanzados/u);
    assert.match(screen,/Tarea 8/u); assert.doesNotMatch(screen,/Tarea 9/u);
    assert.ok(update(rows(["running","completed"]))); assert.equal(panel.footerTasks(ctx),undefined);
    screen=widget?.render(120).join("\n") ?? "";
    assert.match(screen,/Tarea 1/u); assert.doesNotMatch(screen,/Tarea 2/u);
    panel.toggle(); assert.equal(panel.footerTasks(ctx),1);
    assert.ok(update(rows(["completed","cancelled"]))); assert.equal(panel.footerTasks(ctx),undefined);
    assert.ok(update(rows(["running"])));
    const oldId=id; id="two";
    assert.equal(panel.footerTasks(ctx),undefined);
    lifecycle("session_tree"); assert.equal(requests,2);
    assert.equal(update(active,oldId),false); assert.equal(panel.footerTasks(ctx),undefined);
    assert.ok(update(rows(["queued"]))); assert.equal(panel.footerTasks(ctx),1);
  } finally {lifecycle("session_shutdown");}
  assert.equal(panel.footerTasks(ctx),undefined);
});
