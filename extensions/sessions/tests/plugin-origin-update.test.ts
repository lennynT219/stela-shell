import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { pack } from '../../plugins/archive.ts';
import { fetchRelease } from '../../plugins/download.ts';
import { registerPlugins } from '../../plugins/index.ts';
import { inspect } from '../../plugins/package.ts';
import { PluginStore } from '../../plugins/store.ts';

test('one origin review keeps active tools, code identity changes but folder data and preferences do not', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ss-plugin-origin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [cwd, profile, source, other] = ['work', 'profile', 'package', 'other'].map(n => join(root,n));
  for (const d of [cwd,profile,source,other]) mkdirSync(d);
  const archive = join(root, 'current.ssplugin');
  function build(version: string, mode: string) {
    writeFileSync(join(source,'main.mjs'), 'throw Error("not executed by manager");');
    writeFileSync(join(source,'stela-plugin.json'), JSON.stringify({api:1,id:'example',version,publisher:'Synthetic',entry:'main.mjs',tools:[{
      name:'ss_example_read',label:'Ejemplo',description:'Example tool',mode,parameters:{type:'object',properties:{},additionalProperties:false}}]}));
    writeFileSync(archive,pack(inspect(source)));
  }
  build('1.0.0','query');
  const store = new PluginStore(profile,cwd), otherStore = new PluginStore(profile,other);
  const handlers = new Map<string,Function>(), commands = new Map<string,Function>(), tools = new Map<string,any>();
  const active = new Set<string>(), titles: string[] = [];
  const pi = {on:(n:string,f:Function)=>handlers.set(n,f), registerCommand:(n:string,c:any)=>commands.set(n,c.handler),getSettings:()=>({}),
    registerTool:(d:any)=>{tools.set(d.name,d); if(d.exposure==='hidden')active.delete(d.name);else active.add(d.name);},
    getAllTools:()=>[...tools.values()],getActiveTools:()=>[...active],setActiveTools:(names:string[])=>{active.clear();for(const n of names)active.add(n);}};
  let picks:(string|undefined)[]=[];
  const ctx = {mode:'tui',hasUI:true,cwd,isProjectTrusted:()=>true,isIdle:()=>true,hasPendingMessages:()=>false,sessionManager:{getSessionId:()=> 'test'},
    ui:{input:async()=>archive,notify:()=>{},select:async(title:string,opts:string[])=>{titles.push(title);const pick=picks.shift(); if (!pick)return undefined;
      const selected=opts.find(s=>s.startsWith(pick)); assert.ok(selected,`${pick}: ${opts.join(', ')}`);return selected;}}};
  registerPlugins(pi as any,profile);
  handlers.get('session_start')!({},ctx);
  async function menu(...actions:(string|undefined)[]) {picks=actions;titles.length=0;await commands.get('ss-plugins')!('',ctx);assert.deepEqual(picks,[]);}
  await menu('Instalar…','Instalar como tercero','Activar…','Activar y recordar',undefined,undefined);
  assert.ok(active.has('ss_example_read'));
  let base=store.read();
  // Create another folder's saved preferences without altering the running folder's grant.
  otherStore.change(base,base.items[0],true,{unit:'fixture'});
  base=store.read();const old=base.items[0];
  mkdirSync(store.data(old),{recursive:true});writeFileSync(join(store.data(old),'marker'),'synthetic');
  build('1.1.0','review');
  await menu('example','Actualizar desde el origen','Cancelar',undefined,undefined);
  assert.equal(store.read().raw,base.raw);
  await menu('example','Actualizar desde el origen','Actualizar',undefined,undefined);
  assert.equal(titles.filter(s=>s.startsWith('Revisar actualización')).length,1);
  assert.match(titles.join('\n'),/query → review/);
  const now=store.read().items[0];assert.equal(now.version,'1.1.0');assert.notEqual(now.instance,old.instance);
  assert.equal(now.origin,'Tercero');assert.deepEqual(now.preferences,old.preferences);
  assert.equal(store.data(now),store.data(old));assert.equal(readFileSync(join(store.data(now),'marker'),'utf8'),'synthetic');
  assert.ok(active.has('ss_example_read'));
});

test('Pi TUI at 38 columns: install, activate and review a local update without leaving the plugin', {
  skip: process.platform !== 'linux' || !process.env.SS_TEST_PI_CLI, timeout: 30_000,
}, () => {
  const path = fileURLToPath(new URL('./fixtures/plugin-origin-update-tui.py',import.meta.url));
  const run = spawnSync('python3',['-B',path,process.execPath,process.env.SS_TEST_PI_CLI!],{encoding:'utf8',timeout:28_000});
  assert.ifError(run.error); assert.equal(run.status,0,run.stdout+run.stderr);
});

test('GitHub stable update uses the exact same repository and asset name', async () => {
  const repo='https://github.com/owner/repo/releases';
  const source=`${repo}/download/v1/test.ssplugin`, latest=`${repo}/latest/download/test.ssplugin`, next=`${repo}/download/v2/test.ssplugin`;
  const urls:string[]=[];
  const deps={env:{},resolve:async()=>['1.1.1.1'],open:async(url:URL)=>{
    urls.push(url.href);const response=Object.assign(Readable.from([Buffer.from('test')]),url.href===latest?
      {statusCode:302,headers:{location:next}}:{statusCode:200,headers:{}});return {response:response as any,close:()=>response.destroy()};}};
  const signal=new AbortController().signal;
  assert.deepEqual(await fetchRelease(source,signal,deps,true),{origin:next,bytes:Buffer.from('test')});
  assert.deepEqual(urls,[latest,next]);
  await assert.rejects(fetchRelease(source,signal,{...deps,open:async()=>{
    const response=Object.assign(Readable.from([]),{statusCode:302,headers:{location:next.replace('owner','another')}});
    return {response:response as any,close:()=>response.destroy()};}},true),/repositorio/u);
});
