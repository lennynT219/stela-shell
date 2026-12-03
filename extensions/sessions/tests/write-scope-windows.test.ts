import assert from "node:assert/strict";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { WINDOWS_SESSIONS_HELPER } from "../transport-windows.ts";
import { registerWriteScope } from "../write-scope.ts";
import { windowsDirectory, windowsTarget, withinWindows } from "../write-scope-windows.ts";

const windows = { skip: process.platform !== "win32" };
const native = { skip: windows.skip || !existsSync(WINDOWS_SESSIONS_HELPER) };

async function fixture(run: (f: { project: string; profile: string; other: string; root: string }) => unknown) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ss-write-windows-")));
  const [project, profile, other] = ["Trabajo", "Perfil", "Notas vecinas"].map(name => join(root, name));
  try {
    for (const dir of [project, profile, other]) mkdirSync(dir);
    await run({ project, profile, other, root });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function harness(project: string, profile: string) {
  const hooks = new Map<string, Function>();
  let revoke!: Function;
  registerWriteScope({
    on(name: string, handler: Function) { hooks.set(name, handler); },
    registerCommand(name: string, cmd: { handler: Function }) { assert.equal(name, "ss-permissions"); revoke = cmd.handler; },
  } as unknown as ExtensionAPI, () => profile);
  assert.ok(revoke);
  const answers: (string | undefined)[] = [], dialogs: { title: string; options: string[] }[] = [], notices: string[] = [];
  let duringDialog: (() => void) | undefined;
  const ctx = { cwd: project, mode: "tui", hasUI: true, ui: {
    async select(title: string, options: string[]) {
      dialogs.push({ title, options });
      const value = answers.shift();
      assert.ok(value === undefined || options.includes(value));
      duringDialog?.(); duringDialog = undefined;
      return value;
    },
    notify(value: string) { notices.push(value); },
  } };
  return { ctx, answers, dialogs, notices, change(fn: () => void) { duringDialog = fn; }, revoke: () => revoke("", ctx),
    async call(path: string, toolName = "write") {
      const event = { input: { path }, toolName };
      const result = await hooks.get("tool_call")!(event, ctx);
      return result?.block ? { reason: String(result.reason) } : { path: event.input.path };
    },
  };
}

const denied = (result: { reason?: string }) => assert.ok(result.reason, "the call must be blocked");

test("Windows resolves drive aliases and junction destinations to ordinary paths without merging distinct names", windows, () => fixture(({project,other}) => {
  const dir = join(project,"enlace"), file = join(other,"Revisión.txt");
  writeFileSync(file,"original"); symlinkSync(other,dir,"junction");
  const canonical = windowsDirectory(project).path;
  assert.equal(windowsTarget(project,"src/nuevo.md").path,join(canonical,"src","nuevo.md"));
  const viaLink = windowsTarget(project, "enlace/revisión.TXT");
  assert.equal(viaLink.path,file);
  assert.deepEqual(windowsTarget(project,"@"+pathToFileURL(file).href),viaLink);
  assert.deepEqual(windowsTarget(project,`/cygdrive/${file[0].toLowerCase()}/${file.slice(3).replaceAll("\\","/")}`),viaLink);
  assert.equal(withinWindows(canonical,viaLink.path),false);
  assert.equal(withinWindows("C:\\Área\\Trabajo","C:\\Área\\trabajo\\Nota.txt"),false);
  for (const invalid of ["C:relativa.txt","\\carpeta\\nota.txt","documento.txt.","carpeta \\nota.txt","dato.txt:otro","CON.txt"]) {
    assert.throws(() => windowsTarget(project,invalid),/Unverifiable Windows file location/u);
  }
  const otherName = join(project,"segundo-nombre.txt");
  // A multiply linked file has no single verified file-tool destination.
  linkSync(file, otherName);
  assert.throws(() => windowsTarget(project,"segundo-nombre.txt"),/Unverifiable Windows file location/u);
}));

test("Windows shows the resolved path, grants only once, and does not apply this gate to Bash or grant in RPC", native, () => fixture(async ({project,profile,other}) => {
  const h=harness(project,profile), target=join(other,"borrador.txt");
  symlinkSync(other,join(project,"enlace"),"junction");
  assert.deepEqual(await h.call("local.txt"),{path:join(project,"local.txt")});
  assert.deepEqual(await h.call(target,"bash"),{path:target});
  assert.equal(h.dialogs.length,0);
  denied(await h.call("enlace/borrador.txt"));
  assert.equal(h.dialogs.at(-1)?.title,`Escribir fuera del proyecto\n${target}`);
  assert.deepEqual(h.dialogs.at(-1)?.options,["Cancelar","Permitir una vez","Permitir y recordar"]);
  h.answers.push("Permitir una vez");
  assert.deepEqual(await h.call(target),{path:target});
  denied(await h.call(target));
  assert.equal(existsSync(join(profile,"ss-write-rules")),false);
  const n=h.dialogs.length; h.ctx.mode="rpc";
  denied(await h.call(target,"edit")); assert.equal(h.dialogs.length,n);
  assert.equal(existsSync(target),false); // the harness runs only preflight
}));

test("Windows remembers an exact file or a nonrecursive extension under the current folder and profile, and revokes exactly that rule", native, () => fixture(async ({root,project,profile,other}) => {
  const main=harness(project,profile), target=join(other,"ajustes.md"), second=join(other,"detalle.md");
  main.answers.push("Permitir y recordar",undefined); denied(await main.call(target));
  const base=join(profile,"ss-write-rules"); assert.equal(existsSync(base),false);
  main.answers.push("Permitir y recordar",`Archivo: ${target}`);
  assert.deepEqual(await main.call(target),{path:target});
  const scope=join(base,readdirSync(base)[0]), records=() => readdirSync(scope);
  const [exactId]=records(); assert.match(exactId,/^[a-f0-9]{64}\.json$/u);
  assert.equal(lstatSync(join(scope,exactId)).nlink,1);
  assert.deepEqual(JSON.parse(readFileSync(join(scope,exactId),"utf8")),{file:target});
  const restarted=harness(project,profile);
  assert.deepEqual(await restarted.call(target,"edit"),{path:target}); assert.equal(restarted.dialogs.length,0);
  denied(await restarted.call(second));
  const different=join(root,"Otro"); mkdirSync(different);
  denied(await harness(different,profile).call(target)); denied(await harness(project,different).call(target));
  const pattern=`Patrón: ${join(other,"*.md")}`;
  restarted.answers.push("Permitir y recordar",pattern);
  assert.deepEqual(await restarted.call(second),{path:second});
  assert.equal(records().length,2);
  denied(await restarted.call(join(other,"subcarpeta","detalle.md")));
  denied(await restarted.call(join(other,"detalle.txt")));
  main.answers.push(pattern); await main.revoke(); assert.equal(main.notices.at(-1),"Permiso revocado.");
  assert.deepEqual(records(),[exactId]);
  denied(await restarted.call(second)); assert.deepEqual(await restarted.call(target),{path:target});
  const before=main.dialogs.length; denied(await main.call(join(scope,exactId))); assert.equal(main.dialogs.length,before);
  main.answers.push(`Archivo: ${target}`); await main.revoke(); assert.deepEqual(records(),[]);
  denied(await restarted.call(target));
}));

test("Windows refuses changed locations and an unverified rule store without granting or repairing", native, () => fixture(async ({project,profile,other,root}) => {
  const h=harness(project,profile), linked=join(project,"enlace"), second=join(root,"Otra ubicación");
  mkdirSync(second); symlinkSync(other,linked,"junction");
  h.answers.push("Permitir una vez"); h.change(() => { unlinkSync(linked); symlinkSync(second,linked,"junction"); });
  denied(await h.call("enlace/nota.txt"));
  h.answers.push("Permitir y recordar"); h.change(() => { h.ctx.cwd=second; });
  denied(await h.call(join(other,"nota.txt"))); h.ctx.cwd=project;
  const base=join(profile,"ss-write-rules"); assert.equal(existsSync(base),false);
  // This fixture directory has ordinary inherited permissions, not the private DACL created by the helper.
  mkdirSync(base); const before=lstatSync(base,{bigint:true}); const n=h.dialogs.length;
  assert.match((await h.call(join(other,"nota.txt"))).reason??"",/No se pudieron verificar las reglas de Windows/u);
  await h.revoke(); assert.match(h.notices.at(-1)??"",/No se pudieron verificar las reglas de Windows/u);
  assert.equal(h.dialogs.length,n); assert.deepEqual(readdirSync(base),[]);
  assert.equal(lstatSync(base,{bigint:true}).ino,before.ino);
}));
