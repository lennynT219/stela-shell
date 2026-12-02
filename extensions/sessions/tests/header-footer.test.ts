import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { registerActivity } from "../activity.ts";
import { activityView, type ViewState } from "../activity-view.ts";
import { compactQuota, type ObservedQuota, type QuotaRead } from "../codex-quota.ts";
import { readGitBranch } from "../git-summary.ts";
import { liveHeader } from "../live-header.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;

test("a single padded dark header stays readable in light and dark Pi themes and prioritizes the working folder", {skip: !cli}, async t => {
  const {NO_COLOR,TERM} = process.env;
  delete process.env.NO_COLOR;
  process.env.TERM = "xterm-256color";
  t.after(() => {
    if (NO_COLOR === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = NO_COLOR;
    if (TERM === undefined) delete process.env.TERM; else process.env.TERM = TERM;
  });
  const base = dirname(cli!), dist = /[\\/]bundle$/u.test(base) ? dirname(base) : base;
  const dir = join(dist,"modes/interactive/theme");
  const themes = await import(pathToFileURL(join(dir,"theme.js")).href);
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const fixture = {folder:"Área",branch:"main",session:"Revisión de la barra de sesión"};
  for (const name of ["dark","light"]) {
    for (const [mode,back,ink] of [["truecolor","2;34;47;67","2;41;157;240"],["256color","5;236","5;39"]]) {
      const theme = themes.loadThemeFromPath(join(dir,name+".json"),mode);
      const h = liveHeader(theme,ui,()=>fixture);
      const [row] = h.render(84);
      assert.ok(row.startsWith(`\x1b[48;${back}m `));
      assert.ok(row.includes(`\x1b[38;${ink}m━`));
      assert.ok(row.endsWith(" \x1b[39;49m"));
      assert.equal(ui.visibleWidth(row),84);
      assert.match(ui.stripTerminalSequences(row),/^ ━━━ Área · Git main +Revisión de la barra de sesión $/u);
      assert.equal(ui.stripTerminalSequences(h.render(38)[0])," ━━━ Área · Git main   Revisión de l… ");
    }
  }
  process.env.NO_COLOR = "1";
  const h = liveHeader(themes.loadThemeFromPath(join(dir,"dark.json"),"truecolor"),ui,()=>({folder:"創作 📁 muy grande"}));
  assert.doesNotMatch(h.render(38)[0],/\x1b/u);
  assert.equal(h.render(38)[0].trim(),"━━━ 創作 📁 muy grande");
  for (let width=1;width<=38;width++) assert.equal(ui.visibleWidth(h.render(width)[0]),width);
});

test("the Git header follows only the fullscreen layout mounted by this view", {skip: !cli}, async () => {
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const base: Component = {render:()=>["Chat"],invalidate(){}};
  const fullscreen = () => ({mode:"fullscreen",layoutRoot:base,setLayoutRoot(root:Component){this.layoutRoot=root;}});
  const first = fullscreen(), fresh = fullscreen();
  let renderer: {mode:string} = first;
  const tui = {get mode() {return renderer.mode;},terminal:{rows:30,columns:84},valueOf:()=>renderer,requestRender(){}};
  const observations:boolean[] = [];
  const state:ViewState = {open:false,tasks:[],questions:[],folder:"Mi carpeta",branch:"main",name:"Revisión"};
  const view = activityView(tui as never, {} as never, {...ui,header:(_theme,fields)=>({render(){
    const {folder,branch,session}=fields(); return [[folder,branch,session].filter(Boolean).join("|")];
  },invalidate(){}})},state,{toggle(){},question(){},canOpen:()=>false,headerMounted:visible=>observations.push(visible)});
  view.refresh();
  assert.deepEqual(observations,[true]);
  assert.equal(first.layoutRoot.render(84)[0].trim(),"Mi carpeta|main|Revisión");
  renderer={mode:"regular"};
  view.widget.render(84); await Promise.resolve();
  assert.equal(first.layoutRoot,base);
  renderer=fresh;
  view.widget.render(84); await Promise.resolve();
  assert.notEqual(fresh.layoutRoot,base);
  const foreign={...base,render:()=>["Other extension"]};
  fresh.layoutRoot=foreign;
  view.widget.render(84); await Promise.resolve();
  view.refresh(); view.dispose();
  assert.equal(fresh.layoutRoot,foreign);
  assert.deepEqual(observations,[true,false,true,false]);
});

test("the HEAD-only branch probe handles an unborn branch, a subfolder and detached HEAD", async t => {
  const root = await mkdtemp(join(tmpdir(),"ss-header-git-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  const cwd = join(root,"repo"), child = join(cwd,"otras");
  await mkdir(child,{recursive:true});
  const env = {...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:join(root,"empty.gitconfig")};
  const git = (...args:string[]) => execFileSync("git",args,{cwd,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  const signal=new AbortController().signal;
  assert.equal(await readGitBranch(root,signal),undefined);
  git("init","-qb","local-work");
  assert.equal(await readGitBranch(child,signal),"local-work");
  git("-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--allow-empty","-qm","fixture");
  git("tag","local-work");
  assert.equal(await readGitBranch(child,signal),"local-work");
  const hash=git("rev-parse","HEAD");
  git("switch","--detach",hash);
  assert.equal(await readGitBranch(child,signal),`HEAD@${hash.slice(0,7)}`);
});

test("compact quota shows only a whole observed window and is lower priority than the rest of the footer", () => {
  const q={state:"ok",windows:[{kind:"Principal",used:0,minutes:300},{kind:"Secundaria",used:28,minutes:10080}]} as const;
  const value = {...q,windows:[...q.windows]}, cells = (s:string)=>s.length;
  assert.equal(compactQuota(value,27,cells),"Codex últ. 5h 0% · 7d 28%");
  assert.equal(compactQuota(value,17,cells),"Codex últ. 5h 0%");
  assert.equal(compactQuota(value,10,cells),"");
  assert.equal(compactQuota({state:"unavailable"},60,cells),"");
  assert.equal(compactQuota({state:"ok",windows:[{kind:"Secundaria",used:100}]},60,cells),"Codex últ. Secundaria 100%");
});

test("the cached quota crosses only the Panel toggle, not an abort, expiry, model or session change", async t => {
  const hooks = new Map<string,(e:unknown,ctx:ExtensionContext)=>void>();
  const pi = {on(name:string, fn:(e:unknown,ctx:ExtensionContext)=>void){hooks.set(name,fn);},events:{on(){},emit(){}},registerCommand(){},registerShortcut(){}} as unknown as ExtensionAPI;
  const terminal = {mode:"regular",terminal:{columns:120,rows:36},requestRender(){}};
  const ui = {setWidget(_name:string,factory?:(t:typeof terminal, theme:object)=>unknown){factory?.(terminal,{});}};
  const session = {getSessionId:()=>"one",getSessionName:()=>"Test",getBranch:()=>[]};
  const model = {id:"test",provider:"openai-codex",api:"openai-codex-responses",baseUrl:"https://chatgpt.com/backend-api"};
  const ctx = {mode:"tui",cwd:join(tmpdir(),"not-a-ss-activity-worktree","nosuch"),ui,model,sessionManager:session} as unknown as ExtensionContext;
  const pending:{resolve(q:QuotaRead):void; signal:AbortSignal}[] = [];
  const activity = registerActivity(pi,{HStack:class{} as never,truncateToWidth:(s,w)=>s.slice(0,w)},()=>false,
    undefined,signal=>new Promise(resolve=>pending.push({resolve,signal})));
  const emit = (name:string, e:unknown={}, c=ctx)=>hooks.get(name)!(e,c);
  t.after(()=>emit("session_shutdown"));
  let now=1_800_000_000_000, sameLogin=true;
  t.mock.method(Date,"now",()=>now);
  const q:ObservedQuota={quota:{state:"ok",windows:[{kind:"Principal",used:64,reset:now/1000+60}]},matchesLogin:()=>sameLogin};
  const read = async (i:number,result:QuotaRead=q) => {pending[i].resolve(result); await Promise.resolve();};
  emit("session_start");
  assert.equal(pending.length,0);
  activity.toggle(); await read(0);
  assert.equal(activity.footerQuota(ctx),undefined);
  activity.toggle(); assert.equal(activity.footerQuota(ctx),q.quota);
  activity.toggle(); activity.toggle();
  assert.equal(pending[1].signal.aborted,true);
  await read(1,{...q,quota:{state:"ok",windows:[{kind:"Principal",used:99}]}});
  assert.equal(activity.footerQuota(ctx),q.quota);
  now+=60_000;
  assert.equal(activity.footerQuota(ctx),undefined);
  now-=60_000;
  activity.toggle(); await read(2);
  sameLogin=false; activity.toggle(); assert.equal(activity.footerQuota(ctx),undefined);
  sameLogin=true;
  activity.toggle(); await read(3,q.quota); // The CLI has no reusable scope proof.
  activity.toggle(); assert.equal(activity.footerQuota(ctx),undefined);
  activity.toggle(); await read(4); activity.toggle();
  assert.equal(activity.footerQuota(ctx),q.quota);
  const other={...ctx,model:{...model,id:"other"}} as unknown as ExtensionContext;
  emit("model_select",{model:other.model,previousModel:ctx.model},other);
  assert.equal(activity.footerQuota(ctx),undefined);
  activity.toggle(); await read(5); activity.toggle();
  assert.equal(activity.footerQuota(ctx),q.quota);
  emit("session_start",{}, {...ctx,sessionManager:{...session,getSessionId:()=>"two"}} as unknown as ExtensionContext);
  assert.equal(activity.footerQuota(ctx),undefined);
  assert.equal(pending.length,6);
});

test("Linux Pi: the fixed header and compact footer lend information to the Panel without duplication", {
  skip: !cli || process.platform!=="linux", timeout:35_000,
}, () => {
  const path=fileURLToPath(new URL("./fixtures/header-footer.py",import.meta.url));
  const run=spawnSync("python3",["-B",path,process.execPath,cli!],{encoding:"utf8",timeout:30_000});
  assert.ifError(run.error);
  assert.equal(run.status,0,(run.stdout+run.stderr).slice(0,5000));
  assert.match(run.stdout,/only two explicit quota reads/);
});
