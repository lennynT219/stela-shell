import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ObservedQuota, QuotaRead } from "../codex-quota.ts";
import { registerActivity } from "../activity.ts";
import { createQuotaRefresh, quotaSource, QUOTA_REFRESH_MS, type QuotaReader } from "../quota-refresh.ts";

const now=2_000_000_000_000;
const quota=(used:number,reset?:number): ObservedQuota["quota"]=>({state:"ok",windows:[{kind:"Principal",minutes:300,used,reset}]});
const wait=()=>new Promise<void>(resolve=>setImmediate(resolve));
function scope(cwd=tmpdir()) {
  const model={provider:"openai-codex",api:"openai-codex-responses",id:"fixture",baseUrl:"https://chatgpt.com/backend-api"};
  const ctx={mode:"tui",cwd,model,sessionManager:{getSessionId:()=>"fixture",getSessionName:()=>"Cuota de prueba",getBranch:()=>[]}};
  return {...ctx, model, get context() {return this as unknown as ExtensionContext;}};
}
function reader() {
  const calls: { signal:AbortSignal; source:"pi"|"cli"; resolve(r:QuotaRead):void; reject(e:Error):void }[]=[];
  const read:QuotaReader=(signal,_ctx,source)=>{
    const pending=Promise.withResolvers<QuotaRead>(); calls.push({signal,source,resolve:pending.resolve,reject:pending.reject});
    return pending.promise;
  };
  return {calls,read};
}

test("one startup reading feeds the footer and the open Panel; drawing, toggling and same-chat navigation do not restart polling",async t=>{
  t.mock.timers.enable({apis:["Date","setInterval","setTimeout"],now});
  // An absent cwd makes Git irrelevant to this quota/Panel fixture and avoids
  // holding a disposable directory open during a cancelled Windows Git read.
  const ctx=scope(join(tmpdir(),`ss-quota-activity-${randomUUID()}`)).context;
  const {calls,read}=reader(), events=new EventEmitter(), handlers=new Map<string,Function>();
  let widget: {render(width:number):readonly string[]}|undefined, draws=0;
  const host={mode:"regular",terminal:{columns:120,rows:48},requestRender(){draws++;}};
  const theme={bold:(s:string)=>s,fg:(_name:string,s:string)=>s,style:(s:string)=>s};
  Object.assign(ctx,{ui:{setWidget(_name:string,make?:Function){widget=make?.(host,theme);}}});
  const pi={on:(n:string,h:Function)=>handlers.set(n,h),events,registerCommand(){},registerShortcut(){},getActiveTools:()=>[]} as unknown as ExtensionAPI;
  const panel=registerActivity(pi,{truncateToWidth:(s,w)=>s.slice(0,w)} as any,()=>false,undefined,read,(c,open)=>quotaSource(c,open,false));
  const emit=(name:string)=>handlers.get(name)!({},ctx);
  const panelUsed=(used:number)=>widget?.render(120).some(s=>new RegExp(`5 h\\s+${used}%`).test(s));
  try {
    assert.equal(calls.length,0);
    emit("session_start"); assert.equal(calls.length,1); assert.equal(calls[0].source,"pi");
    assert.equal(panel.footerQuota(ctx),undefined); // no manufactured startup value
    calls[0].resolve({quota:quota(42),matchesLogin:()=>true}); await wait();
    assert.deepEqual(panel.footerQuota(ctx),quota(42));
    t.mock.timers.tick(QUOTA_REFRESH_MS-1); panel.toggle();
    assert.ok(panelUsed(42)); assert.equal(panel.footerQuota(ctx),undefined); assert.equal(calls.length,1);
    t.mock.timers.tick(1); assert.equal(calls.length,2); assert.ok(panelUsed(42));
    const before=draws;
    calls[1].resolve({quota:quota(51),matchesLogin:()=>true}); await wait();
    assert.ok(draws>before); assert.ok(panelUsed(51));
    panel.toggle(); assert.deepEqual(panel.footerQuota(ctx),quota(51)); assert.equal(calls.length,2);
    t.mock.timers.tick(QUOTA_REFRESH_MS-1); emit("session_tree"); assert.equal(calls.length,2);
    t.mock.timers.tick(1); assert.equal(calls.length,3);
    emit("session_shutdown"); assert.ok(calls[2].signal.aborted);
    calls[2].resolve({quota:quota(99),matchesLogin:()=>true}); await wait();
    t.mock.timers.tick(QUOTA_REFRESH_MS*2); assert.equal(calls.length,3); assert.equal(panel.footerQuota(ctx),undefined);
  } finally {emit("session_shutdown"); await wait();}
});

test("slow reads skip ticks; both views reject a changed grant or a passed window reset without starting a read",async t=>{
  t.mock.timers.enable({apis:["Date","setInterval","setTimeout"],now});
  const ctx=scope().context, {calls,read}=reader(); let stamp=1, draws=0;
  const feed=createQuotaRefresh(read,()=>{draws++;});
  const observed=(n:number,reset?:number)=>{const seen=stamp;return {quota:quota(n,reset),matchesLogin:()=>stamp===seen};};
  try {
    feed.select(ctx,"pi"); calls[0].resolve(observed(64)); await wait();
    t.mock.timers.tick(QUOTA_REFRESH_MS*2); assert.equal(calls.length,2,"tick #2 found the prior read active");
    assert.equal(feed.panel(ctx).state,"ok"); assert.equal(feed.footer(ctx)?.state,"ok");
    const late=observed(71); stamp++;
    assert.equal(feed.footer(ctx),undefined); assert.equal(feed.panel(ctx).state,"unavailable");
    calls[1].resolve(late); await wait(); assert.equal(feed.panel(ctx).state,"unavailable"); assert.equal(calls.length,2);
    t.mock.timers.tick(QUOTA_REFRESH_MS);
    const reset=Date.now()/1000+2;
    calls[2].resolve({quota:{state:"ok",windows:[...quota(33).windows,{kind:"Secundaria",used:20,reset}]},matchesLogin:()=>true}); await wait();
    assert.equal(feed.footer(ctx)?.state,"ok");
    t.mock.timers.tick(1_999); assert.equal(feed.panel(ctx).state,"ok"); const before=draws;
    t.mock.timers.tick(1); assert.equal(feed.footer(ctx),undefined); assert.equal(feed.panel(ctx).state,"unavailable"); assert.ok(draws>before); assert.equal(calls.length,3);
    t.mock.timers.tick(3_000); calls[3].reject(Error("synthetic backend failure")); await wait();
    assert.equal(feed.panel(ctx).state,"unavailable"); assert.equal(calls.length,4,"no immediate retry or fallback");
  } finally {feed.stop();}
});

test("the active model and chat fence late receipts; CLI and offline reads cannot seed a footer",async t=>{
  t.mock.timers.enable({apis:["Date","setInterval","setTimeout"],now});
  const f=scope(), ctx=f.context, {calls,read}=reader(), feed=createQuotaRefresh(read,()=>{});
  try {
    assert.equal(quotaSource(ctx,false,true),undefined); assert.equal(quotaSource(ctx,true,true),undefined);
    feed.select(ctx,quotaSource(ctx,false,true)); t.mock.timers.tick(QUOTA_REFRESH_MS); assert.equal(calls.length,0);
    feed.select(ctx,quotaSource(ctx,false,false)); assert.equal(calls[0].source,"pi");
    f.model.id="switch"; feed.select(ctx,quotaSource(ctx,false,false)); assert.ok(calls[0].signal.aborted);
    calls[0].resolve({quota:quota(99),matchesLogin:()=>true}); await wait();
    assert.equal(feed.panel(ctx).state,"loading"); assert.equal(feed.footer(ctx),undefined);
    calls[1].resolve(quota(31)); await wait();
    assert.equal(feed.panel(ctx).state,"unavailable","native route requires an attested receipt, not a raw quota");
    f.model.provider="openai";
    assert.equal(quotaSource(ctx,false,false),undefined);feed.select(ctx,quotaSource(ctx,true,false)); assert.equal(calls[2].source,"cli");
    calls[2].resolve(quota(28)); await wait(); assert.deepEqual(feed.panel(ctx),quota(28)); assert.equal(feed.footer(ctx),undefined);
    t.mock.timers.tick(QUOTA_REFRESH_MS); assert.equal(calls[3].source,"cli");
    feed.select(ctx,quotaSource(ctx,false,false)); assert.ok(calls[3].signal.aborted); calls[3].resolve(quota(12)); await wait();
    const newChat=scope(f.cwd).context;
    assert.equal(feed.footer(newChat),undefined); feed.select(newChat,quotaSource(newChat,false,false));
    calls[4].resolve({quota:quota(33),matchesLogin:()=>true}); await wait();
    assert.equal(feed.footer(ctx),undefined); assert.deepEqual(feed.footer(newChat),quota(33));
    const rpc={...newChat,mode:"rpc"} as ExtensionContext;
    assert.equal(quotaSource(rpc,true,false),undefined); feed.select(rpc,"pi"); t.mock.timers.tick(QUOTA_REFRESH_MS);assert.equal(calls.length,5);
  } finally {feed.stop();}
});
