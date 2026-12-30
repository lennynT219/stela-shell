import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerPlugins } from "../../plugins/index.ts";
import { inspect } from "../../plugins/package.ts";
import { PluginStore } from "../../plugins/store.ts";
import { WINDOWS_JOB_HELPER } from "../../subagents/processes.ts";

const params = { type: "object", additionalProperties: false, properties: {} };
const tool = (name: string, mode = "query") => ({ name, mode, label: "Consulta", description: "Return a synthetic result.", parameters: params });
const spec = { api: 1, id: "example", publisher: "Synthetic third party", version: "1.2.3", entry: "main.mjs", command: "ss-example",
  tools: [tool("ss_example_read"), tool("ss_example_export", "review")], instructions: "SYNTHETIC_GUIDELINE" };
const executable = `import fs from 'node:fs';
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.mkdirSync(input.dataDir, {recursive:true});
fs.appendFileSync(input.dataDir + '/calls', JSON.stringify(input) + '\\n');
if (input.args.fail) process.exit(7);
console.log(JSON.stringify(input.phase === 'preview' ? {type:'review',summary:'Export synthetic SVG?',token:'single-use'} : {type:'result',text:'Result '+(input.config.unit ?? 'default')}));`;
const processCheck = { skip: process.platform === "win32" && !existsSync(WINDOWS_JOB_HELPER) };

function workspace(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "ss-plugins-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = (name: string) => { const dir = join(home, name); mkdirSync(dir, { mode: 0o700 }); return dir; };
  const profile = folder("profile"), cwd = folder("one"), other = folder("two"), source = folder("package with spaces");
  const describe = (data: unknown) => writeFileSync(join(source, "stela-plugin.json"), JSON.stringify(data));
  describe(spec); writeFileSync(join(source, "main.mjs"), executable);
  const store = new PluginStore(profile, cwd);
  const item = () => store.read().items[0];
  const calls = () => {
    const path = join(store.data(item()), "calls");
    return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
  };
  return { home, profile, cwd, other, source, describe, store, item, calls };
}
function harness(w: ReturnType<typeof workspace>, options: { cwd?: string; mode?: string; trust?: boolean; excluded?: string; defaults?: string[]; collision?: boolean } = {}) {
  const handlers = new Map<string, Function>(), commands = new Map<string, Function>(), tools = new Map<string, any>();
  const active = new Set(["read"]), notices: string[] = [], titles: string[] = [], choices: string[] = [], published: string[] = [];
  tools.set("read", {name:"read"}); tools.set("off", {name:"off"});
  if (options.collision) tools.set("ss_example_read", { name: "ss_example_read", parameters: {}, description: "not ours" });
  let config = "{}", beforeChoice: ((label: string) => void) | undefined;
  const ctx = { mode: options.mode ?? "tui", hasUI: true, isProjectTrusted: () => options.trust !== false, cwd: options.cwd ?? w.cwd,
    isIdle: () => true, hasPendingMessages: () => false, sessionManager: { getSessionId: () => "fixture" },
    ui: { notify: (message: string) => notices.push(message), input: async () => w.source, editor: async () => config,
      select: async (title: string, rows: string[], opts: any) => {
        titles.push(title);
        if (opts.blockedKind === "permission") assert.equal(rows[0], "Cancelar");
        if (title.includes("Instalar sin activar")) assert.ok(!rows.some(r => /oficial/iu.test(r)));
        const pick = choices.shift();
        if (!pick) return undefined;
        beforeChoice?.(pick);
        const match = rows.find(row => row.startsWith(pick));
        assert.ok(match, `${pick} absent in ${rows}`);
        return match;
      } },
  };
  const api = { on: (name: string, handler: Function) => handlers.set(name, handler),
    registerCommand(name: string, cmd: any) { commands.set(name, cmd.handler); },
    getCommands: () => Array.from(commands.keys(), name => ({ name })), getSettings: () => ({ defaultTools: options.defaults }),
    getActiveTools: () => [...active], getAllTools: () => [...tools.values()],
    setActiveTools(names: string[]) { active.clear(); for (const name of names) active.add(name); },
    registerTool(def: any) {
      published.push(def.name);
      active.add("off"); // mimic Pi's allowlist-driven reactivation on refresh
      if (def.name === options.excluded) return;
      tools.set(def.name, def);
      if (def.exposure === "hidden") active.delete(def.name); else active.add(def.name);
    } };
  registerPlugins(api as unknown as ExtensionAPI, w.profile);
  const emit = (name: string, event = {}) => handlers.get(name)?.(event, ctx);
  const start = () => emit("session_start");
  start();
  const command = (args = "") => commands.get("ss-plugins")!(args,ctx);
  const menu = async (...picks: string[]) => { choices.push(...picks); await command(); assert.deepEqual(choices, [], notices.at(-1)); };
  const turn = (source = "interactive") => {
    emit("input", { source, text: "demo" }); emit("before_agent_start", { messageType: "user", prompt: "demo" });
  };
  const call = (name: string, args = {}, fn = tools.get(name)) => fn.execute("id", args, undefined, undefined, ctx);
  return { menu, command, choices, emit, ctx, commands, titles, notices, tools, active, start, turn, call, published,
    config: (s: string) => { config = s; }, hook: (fn: (label: string) => void) => { beforeChoice = fn; },
    install: () => menu("Instalar desde carpeta", "Instalar como tercero"), enable: () => menu("example", "Activar…", "Activar en"),
    remember: () => menu("example", "Activar…", "Activar y"), disable: () => menu("example", "Desactivar", "Desactivar") };
}

test("plugins: only a live, trusted TUI can consent; installation copies without discovery or execution", async t => {
  const w = workspace(t);
  for (const options of [{mode:"rpc"}, {mode:"print"}, {trust:false}]) {
    const f = harness(w, options); await f.command(); assert.equal(f.titles.length, 0);
  }
  const f = harness(w);
  await f.command("install " + w.source); assert.equal(f.titles.length, 0);
  await f.menu("Instalar desde carpeta", "Cancelar"); assert.ok(!existsSync(w.store.root));
  await f.install(); assert.equal(w.item().origin,"Tercero");
  assert.equal(w.item().source, inspect(w.source).source);
  assert.deepEqual(readdirSync(w.store.code(w.item())).sort(), ["main.mjs", "stela-plugin.json"]);
  await f.menu("example", "Activar…", "Cancelar");
  assert.ok(f.titles.some(s => s.includes("Sin sandbox")));
  assert.equal(f.tools.size, 2); assert.deepEqual([...f.active], ["read"]);
  assert.ok(!f.commands.has("ss-example")); assert.deepEqual(w.calls(), []);
  assert.ok(!harness(w).tools.has("ss_example_read"));
  assert.deepEqual(readdirSync(w.cwd), []);
});

test("plugins: chat scope expires, saved consent is exact-cwd only and withdrawal removes instructions and capability", async t => {
  const w = workspace(t), f = harness(w);
  await f.install(); await f.enable();
  assert.deepEqual([...f.active], ["read", "ss_example_read", "ss_example_export"]);
  const old = f.tools.get("ss_example_read");
  assert.equal(old.exposure, "model-only"); assert.deepEqual(old.promptGuidelines, [spec.instructions]);
  assert.ok(!harness(w).tools.has(old.name));
  f.emit("session_shutdown"); f.start(); assert.deepEqual([...f.active], ["read"]);
  await f.remember();
  assert.ok(!harness(w, { cwd: w.other }).tools.has(old.name));
  assert.ok(!harness(w, { trust: false }).tools.has(old.name));
  const next = harness(w);
  assert.ok(next.active.has(old.name)); assert.equal(w.calls().length, 0);
  await next.disable();
  assert.deepEqual([...next.active], ["read"]); assert.equal(next.tools.get(old.name).exposure, "hidden");
  assert.equal(next.tools.get(old.name).promptGuidelines, undefined);
  assert.ok(!harness(w).tools.has(old.name));
  f.turn(); assert.equal((await f.call(old.name, {}, old)).isError, true);
  assert.deepEqual([...f.active], ["read"]); assert.deepEqual(w.calls(), []);
});

test("plugins: fail closed on filtered tools, name collisions, lost selection and config changes", async t => {
  const w = workspace(t), f = harness(w);
  await f.install(); await f.remember();
  for (const restriction of [{excluded:"ss_example_export"}, {defaults:["-ss_example_read"]}, {defaults:["read"]}, {collision:true}]) {
    const next = harness(w, restriction);
    assert.deepEqual([...next.active], ["read"]); assert.ok(!next.commands.has("ss-example"));
    if (restriction.collision) assert.equal(next.tools.get("ss_example_read").description, "not ours");
    if (restriction.excluded) assert.deepEqual(next.published, ["ss_example_read", "ss_example_export", "ss_example_read"]);
  }
  f.active.delete("ss_example_export"); f.turn(); assert.deepEqual([...f.active], ["read"]);
  const next = harness(w); next.config('{"unit":"synthetic"}');
  await next.menu("example", "Configurar", "Guardar");
  assert.deepEqual([...next.active], ["read"]); assert.equal(w.store.preference(w.item())?.remember, false);
  assert.deepEqual(w.store.preference(w.item())?.config, { unit: "synthetic" });
  assert.deepEqual(w.calls(), []);
});

test("plugins: reject authority fields, traversal, malformed schemas, races and modified copies", async t => {
  const w = workspace(t);
  for (const patch of [{activate:true}, {official:true}, {entry:"../main.mjs"}, {files:["Main.mjs"]}, {id:"sessions"},
    {publisher:"\u001b[0m"}, {command:"ss-project"}, {tools:[tool("read")]}, {tools:[{...tool("ss_example_run"), parameters:{...params,$ref:"x"}}]}]) {
    w.describe({...spec,...patch}); assert.throws(() => inspect(w.source));
  }
  if (process.platform !== "win32") {
    symlinkSync(join(w.source, "main.mjs"), join(w.source, "alias.mjs"));
    w.describe({...spec,entry:"alias.mjs"}); assert.throws(() => inspect(w.source));
  }
  w.describe(spec);
  const f = harness(w); await f.install();
  assert.throws(() => new PluginStore(w.profile, w.store.root));
  assert.throws(() => new PluginStore(w.profile, w.home));
  const stale = w.store.read(); await f.remember();
  assert.throws(() => w.store.change(stale, stale.items[0], false));
  const path = join(w.store.code(w.item()), "main.mjs");
  writeFileSync(path, "throw Error('modified')");
  assert.ok(!harness(w).active.has("ss_example_read"));
  f.turn(); assert.equal((await f.call("ss_example_read")).isError, true);
  assert.deepEqual([...f.active], ["read"]);
  await f.menu("example", "Desinstalar", "Desinstalar");
  assert.equal(w.item(), undefined); assert.ok(existsSync(path)); assert.match(f.notices.at(-1)!, /Quedan archivos/u);
});

test("plugins: real child query and review use stdin, cancel by default, retain data and source across uninstall", processCheck, async t => {
  const w = workspace(t), f = harness(w);
  await f.install(); f.config('{"unit":"demo"}'); await f.menu("example", "Configurar", "Guardar"); await f.enable();
  const original = w.item();
  assert.deepEqual(w.calls(), []);
  f.turn("extension"); assert.equal((await f.call("ss_example_read")).isError, true); assert.deepEqual(w.calls(), []);
  f.turn(); f.emit("input", {source:"interactive", streamingBehavior:"steer", text:"next"});
  assert.equal((await f.call("ss_example_read")).isError, true);
  f.turn(); f.emit("context", {messages:[{role:"custom",customType:"stela-peer-message"}]});
  assert.equal((await f.call("ss_example_read")).isError, true); assert.deepEqual(w.calls(), []);
  f.turn(); const result = await f.call("ss_example_read");
  assert.equal(result.content[0].text, "Result demo");
  assert.equal((await f.call("ss_example_read", {fail:true})).isError, true);
  f.choices.push("Cancelar");
  assert.equal((await f.call("ss_example_export", {token:"not approval", phase:"apply"})).isError,true);
  assert.deepEqual(w.calls().map(r => r.phase), ["query","query","preview"]);
  f.choices.push("Aplicar");
  assert.equal((await f.call("ss_example_export")).isError,false);
  const [preview, apply] = w.calls().slice(-2);
  assert.deepEqual(apply, {...preview,phase:"apply",token:"single-use"});
  const data = join(w.store.data(original), "calls"), bytes = readFileSync(data);
  await f.menu("example", "Desinstalar", "Desinstalar");
  assert.ok(!existsSync(w.store.code(original))); assert.equal(w.store.read().items.length, 0);
  assert.deepEqual(readFileSync(data), bytes); assert.equal(inspect(w.source).digest, original.digest);
  assert.deepEqual([...f.active], ["read"]);
});

test("plugins: revoke in another TUI between preview and approval; a captured command cannot launch after withdrawal", processCheck, async t => {
  const w = workspace(t), f = harness(w);
  await f.install(); await f.remember();
  const command = f.commands.get("ss-example")!;
  f.hook(label => { if (label === "Aplicar") { const s = w.store.read(); w.store.change(s, s.items[0], false); } });
  f.choices.push("Aplicar"); await command("demo", f.ctx);
  assert.deepEqual(w.calls().map(r => r.phase), ["preview"]);
  await command("demo", f.ctx);
  assert.equal(w.calls().length, 1); assert.deepEqual([...f.active], ["read"]);
});

test("plugins: two independent packages, third-party provenance and separate record / SVG approvals", { skip: process.platform !== "linux" }, async t => {
  const w = workspace(t), f = harness(w);
  await f.install(); await f.enable();
  const names = ["record", "svg", "one", "two", "three", "four", "five", "six", "seven"];
  const tools = names.map((action, i) => tool(`ss_ledger_${action}`, i < 2 ? "review" : "query"));
  w.describe({...spec,id:"ledger",command:"ss-ledger",entry:"example",tools});
  writeFileSync(join(w.source,"example"), `#!${process.execPath}\n${executable}`);
  await f.menu("Instalar desde carpeta", "Instalar como tercero");
  const item = w.store.read().items[1];
  assert.equal(item.origin,"Tercero");
  assert.equal(f.active.size, 3);
  await f.menu("ledger", "Activar…", "Activar y");
  assert.equal(f.active.size, 12); assert.ok(f.commands.has("ss-ledger"));
  f.turn(); f.choices.push("Aplicar", "Cancelar");
  assert.equal((await f.call("ss_ledger_record")).isError, false);
  assert.equal((await f.call("ss_ledger_svg")).isError, true);
  const records = readFileSync(join(w.store.data(item), "calls"),"utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(records.map(r => [r.name,r.phase]), [["ss_ledger_record","preview"],["ss_ledger_record","apply"],["ss_ledger_svg","preview"]]);
  await f.menu("ledger", "Desactivar", "Desactivar");
  assert.deepEqual([...f.active], ["read","ss_example_read","ss_example_export"]);
  assert.equal((await f.call("ss_example_read")).content[0].text, "Result default");
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("plugins: Pi TUI, real activation, prompt, provider call, withdrawal, restart and CLI filters", {
  skip: !cli || process.platform !== "linux", timeout: 90_000,
}, () => {
  const fixture = fileURLToPath(new URL("./fixtures/plugins-tui.py", import.meta.url));
  const run = spawnSync("python3", ["-B", fixture, process.execPath, cli!], {encoding:"utf8", timeout:80_000});
  assert.ifError(run.error); assert.equal(run.status,0,run.stdout + run.stderr);
});
