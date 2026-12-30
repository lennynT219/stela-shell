import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pack, readArchive, readLocalRelease } from '../../plugins/archive.ts';
import { inspect } from '../../plugins/package.ts';
import { reviewDistribution, replaceOrigin, updateOrigin } from '../../plugins/distribution.ts';
import { PluginStore } from '../../plugins/store.ts';

test('adopt identical local release pointer and review the next version without changing origin', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ss-pointer-'));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const [cwd, profile, release, source] = ['project','profile','releases','source'].map(s=>join(root,s));
  for (const d of [cwd,profile,release,source]) mkdirSync(d);
  const pointer=join(release,'latest.json');
  const publish=(version:string)=>{
    const dir=join(release,'v'+version); mkdirSync(dir);
    writeFileSync(join(source,'main.mjs'),'throw Error("not executed");');
    writeFileSync(join(source,'stela-plugin.json'),JSON.stringify({api:1,id:'sample',publisher:'Fixture',version,entry:'main.mjs',command:'ss-sample',tools:[]}));
    const path=join(dir,'finance.ssplugin');writeFileSync(path,pack(inspect(source)));
    writeFileSync(pointer,JSON.stringify({version,file:`v${version}/finance.ssplugin`}));return path;
  };
  const oldFile=publish('1.0.0'), original=readArchive(oldFile), store=new PluginStore(profile,cwd);
  store.install(store.read(),original.pkg,'Tercero',{target:original.target,sha256:original.sha256});
  let base=store.read(); store.change(base,base.items[0],true,{test:true}); base=store.read();
  const dialogs:string[]=[];
  let answer='Adoptar origen';
  const dialog={ui:{input:async()=>pointer,notify(){}},signal:new AbortController().signal,sources:{env:{PI_OFFLINE:'1'}},valid(){},
    select:async(_title:string,options:string[])=>{dialogs.push(...options);return options.find(s=>s===answer);}} as unknown as Parameters<typeof reviewDistribution>[0];
  const adoption=await reviewDistribution(dialog,replaceOrigin,store,base,base.items[0]);
  assert.ok(adoption?.adopt && adoption.distribution);
  store.adoptOrigin(base,base.items[0],adoption.pkg,adoption.distribution);
  const previous=base.items[0];base=store.read(); const current=base.items[0];
  assert.equal(current.instance,previous.instance);assert.deepEqual(current.preferences,previous.preferences);assert.equal(current.source,pointer);
  await assert.doesNotReject(async()=>assert.equal(await reviewDistribution(dialog,updateOrigin,store,base,current),undefined));
  publish('1.1.0'); answer='Cancelar';
  assert.equal(await reviewDistribution(dialog,updateOrigin,store,base,current),undefined);assert.equal(store.read().raw,base.raw);
  answer='Actualizar';dialogs.length=0;
  const updated=await reviewDistribution(dialog,updateOrigin,store,base,current);
  assert.ok(updated && !updated.adopt);assert.equal(updated.pkg.source,pointer);assert.equal(dialogs.filter(x=>x==='Actualizar').length,1);
  const {item}=store.update(base,current,updated.pkg,'Tercero',updated.distribution);
  assert.equal(item.version,'1.1.0');assert.equal(item.source,pointer);assert.equal(store.data(item),store.data(current));assert.deepEqual(item.preferences,current.preferences);
  for (const file of ['../finance.ssplugin','v1/../finance.ssplugin','https://example.org/finance.ssplugin','missing/finance.ssplugin','v1.1.0/finance.ssplugin']) {
    writeFileSync(pointer,JSON.stringify({file,version:'2.0.0'})); assert.throws(()=>readLocalRelease(pointer));
  }
  if (process.platform!=='win32') {
    symlinkSync(root,join(release,'escape'));writeFileSync(pointer,JSON.stringify({file:'escape/releases/escape/finance.ssplugin',version:'1.1.0'}));
    writeFileSync(join(root,'finance.ssplugin'),pack(inspect(source)));writeFileSync(pointer,JSON.stringify({file:'escape/finance.ssplugin',version:'1.1.0'}));
    assert.throws(()=>readLocalRelease(pointer),/fuera/u);
  }
});
