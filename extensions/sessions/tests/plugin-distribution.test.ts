import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { archiveLimit, hostTarget, pack } from "../../plugins/archive.ts";
import { catalogLimit, listing } from "../../plugins/catalog.ts";
import { download, type Sources } from "../../plugins/download.ts";
import { registerPlugins } from "../../plugins/index.ts";
import { inspect } from "../../plugins/package.ts";
import { PluginStore } from "../../plugins/store.ts";
import type { Hop } from "../../web/network.ts";

const catalog = "https://raw.githubusercontent.com/fixture/distributions/main/catalog.json";
const github = "https://github.com/fixture/demo/releases/download/v1/demo.ssplugin";
const redirect = "https://release-assets.githubusercontent.com/github-production-release-asset/1/demo?sig=SYNTHETIC_ONLY";
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const child = `import fs from 'node:fs';
const req=JSON.parse(fs.readFileSync(0,'utf8'));
fs.appendFileSync(req.projectDir+'/run',req.phase+'\\n');
console.log(JSON.stringify(req.phase==='preview'?{type:'review',summary:'Demo operation?',token:'demo'}:{type:'result',text:'ok'}));`;
function hop(bytes: Buffer, status = 200, headers: Record<string, string> = {}): Hop {
  const response: any = Readable.from([bytes]);
  response.statusCode = status; response.headers = headers;
  return { response, close: () => response.destroy() };
}
function workspace(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "ss-dist-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = (name: string) => { const p = join(home, name); mkdirSync(p, { mode: 0o700 }); return p; };
  const cwd = dir("project"), other = dir("other"), profile = dir("test-profile");
  const store = new PluginStore(profile, cwd);
  function build(version: string, actions: string[], id = "demo", publisher = "Fixture Lab") {
    const source = dir(`${id}-${version}-${publisher}`);
    const tools = actions.map(a => ({ name: `ss_${id}_${a}`, label: a, description: `Synthetic ${a}`,
      mode: a === "read" ? "query" : "review", parameters: { type: "object", additionalProperties: false, properties: {} } }));
    writeFileSync(join(source, "stela-plugin.json"), json({ api: 1, id, publisher, version, entry: "demo.mjs", command: `ss-${id}`,
      instructions: `FIXTURE_INSTRUCTIONS_${version}`, tools }));
    writeFileSync(join(source, "demo.mjs"), child);
    const pkg = inspect(source), bytes = pack(pkg), path = join(home, `${id}-${version}-${publisher}.ssplugin`);
    const entry = { ...listing(pkg.spec), channel: "official", url: github, sha256: createHash("sha256").update(bytes).digest("hex") };
    writeFileSync(path, bytes);
    return { pkg, bytes, path, entry };
  }
  const current = build("1.9.0", ["read", "edit"]), next = build("1.10.0", ["read", "export"]);
  const item = () => store.read().items[0];
  return { home, profile, cwd, other, store, current, next, build, item };
}

function tui(w: ReturnType<typeof workspace>, cwd = w.cwd) {
  const visits: string[] = [], notices: string[] = [], titles: string[] = [], picks: string[] = [], inputs: string[] = [], errors: string[] = [];
  const handlers = new Map<string, Function>(), commands = new Map<string, Function>(), definitions = new Map<string, any>();
  const active = new Set(["read"]);
  const state = { trusted: true, idle: true, stop: false, onChoice: (_: string) => {}, duringDownload: () => {},
    directory: json({ catalog: 1, entries: [w.current.entry] }), asset: w.current.bytes };
  const env: NodeJS.ProcessEnv = { SS_PLUGINS_CATALOG: catalog };
  const sources: Sources = { env, resolve: async () => ["1.1.1.1"], open: async address => {
    visits.push(address.href);
    if (address.href === catalog) return hop(state.directory);
    if (address.href === github) return hop(Buffer.alloc(0), 302, { location: redirect });
    if (address.href !== redirect) throw Error("Unexpected address");
    state.duringDownload();
    return hop(state.asset);
  } };
  const ctx = { mode: "tui", hasUI: true, cwd, isProjectTrusted: () => state.trusted, isIdle: () => state.idle, hasPendingMessages: () => false,
    sessionManager: { getSessionId: () => "test-session" },
    ui: { notify: (s: string) => notices.push(s), input: async () => inputs.shift(), editor: async () => '{"unit":"fake"}',
      select: async (title: string, labels: string[], opts: any) => {
        titles.push(title);
        if (labels[0] === "Cancelar descarga") {
          if (state.stop || opts.signal.aborted) return;
          return new Promise(resolve => opts.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
        }
        if (opts.blockedKind === "permission" && labels[0] !== "Cancelar") errors.push("Not cancel by default");
        const pick = picks.shift();
        if (!pick) return;
        state.onChoice(pick);
        const choice = labels.find(l => l.startsWith(pick));
        if (!choice) errors.push(`${pick} not in ${labels.join(",")}`);
        return choice;
      } },
  };
  const api = { on: (n: string, fn: Function) => handlers.set(n, fn), registerCommand: (n: string, c: any) => commands.set(n, c.handler),
    getCommands: () => [...commands.keys()].map(name => ({ name })), getSettings: () => ({}),
    getActiveTools: () => [...active], getAllTools: () => [...definitions.values()],
    registerTool: (d: any) => { definitions.set(d.name, d); if (d.exposure === "hidden") active.delete(d.name); else active.add(d.name); },
    setActiveTools: (names: string[]) => { active.clear(); for (const n of names) active.add(n); } };
  registerPlugins(api as unknown as ExtensionAPI, w.profile, sources);
  const emit = (n: string, event = {}) => handlers.get(n)?.(event, ctx);
  emit("session_start");
  const menu = async (...labels: string[]) => {
    picks.push(...labels);
    await commands.get("ss-plugins")!("", ctx);
    assert.deepEqual(errors, [], notices.at(-1)); assert.deepEqual(picks, [], notices.at(-1));
  };
  return { env, state, visits, notices, titles, inputs, active, definitions, commands, ctx, picks, emit, menu,
    install: () => { inputs.push(w.current.path); return menu("Instalar…", "Instalar como tercero"); },
    remember: () => menu("demo", "Activar…", "Activar y recordar") };
}

test("plugin distribution: catalog and release requests are distinct decisions, with no implicit trust or startup requests", async t => {
  const w = workspace(t), f = tui(w);
  await f.menu("Volver"); await f.menu("Explorar", "Cancelar");
  assert.deepEqual(f.visits, []);
  await f.menu("Explorar", "Consultar", "demo", "Volver al catálogo", "Volver");
  assert.deepEqual(f.visits, [catalog]);
  await f.menu("Explorar", "Consultar", "demo", "Descargar", "Cancelar");
  assert.deepEqual(f.visits, [catalog, catalog, github, redirect]);
  assert.ok(!existsSync(w.store.root));
  await f.menu("Explorar", "Consultar", "demo", "Descargar", "Instalar como tercero");
  const item = w.item();
  assert.equal(item.origin, "Tercero"); assert.equal(item.source, github); assert.equal(item.digest, w.current.pkg.digest);
  assert.deepEqual(item.distribution, { target: hostTarget, sha256: w.current.entry.sha256, channel: "official", catalog });
  assert.deepEqual(f.visits, [catalog, catalog, github, redirect, catalog, github, redirect]);
  assert.ok(!w.store.read().raw.includes("SYNTHETIC_ONLY"));
  const authorization = f.titles.findLast(s => s.includes("Instalar sin activar"))!;
  for (const fragment of ["Autor declarado: Fixture Lab", "1.9.0", "API 1", hostTarget, "Sin sandbox", "no autenticado", "Tercero · catálogo", "ss_demo_edit (revisión)", github, catalog, w.current.entry.sha256]) {
    assert.ok(authorization.includes(fragment), fragment);
  }
  assert.deepEqual([...f.active], ["read"]); assert.equal(f.definitions.size, 0);
  assert.equal(tui(w).visits.length, 0); assert.ok(!existsSync(join(w.cwd, "run")));
  assert.doesNotMatch(authorization, /oficial/iu);
  await f.menu("Explorar", "Consultar", "demo", "Volver al catálogo", "Volver");
  assert.ok(f.titles.some(s => s.includes("Sin actualización")));
  assert.equal(f.visits.at(-1), catalog);
});

test("plugin distribution: URL alone, cancellation, offline local catalog and file, and mismatched releases", async t => {
  const w = workspace(t), f = tui(w);
  f.inputs.push(github); await f.menu("Instalar…", "Cancelar");
  assert.deepEqual(f.visits, []);
  f.state.stop = true; f.inputs.push(github); await f.menu("Instalar…", "Descargar");
  assert.ok(!existsSync(w.store.root)); assert.ok(!f.titles.some(x => x.includes("Instalar sin activar")));
  f.state.stop = false;
  for (const patch of [{ version: "2.0.0" }, { publisher: "Other" }, { sha256: "f".repeat(64) }, { tools: [] },
    { tools: w.current.entry.tools.map(tool => ({ ...tool, mode: "review" })) }]) {
    f.state.directory = json({ catalog: 1, entries: [{ ...w.current.entry, ...patch }] });
    await f.menu("Explorar", "Consultar", "demo", "Descargar"); assert.match(f.notices.at(-1)!, /no coincide/u);
    assert.ok(!existsSync(w.store.root));
  }
  const n = f.visits.length;
  f.env.PI_OFFLINE = "1";
  await f.menu("Explorar"); f.inputs.push(github); await f.menu("Instalar…"); assert.match(f.notices.at(-1)!, /Sin conexión/u);
  const local = join(w.home, "catalog.json");
  writeFileSync(local, json({ catalog: 1, entries: [w.current.entry] }));
  delete f.env.SS_PLUGINS_CATALOG;
  f.inputs.push(local); await f.menu("Explorar", "demo", "Volver al catálogo", "Volver");
  assert.ok(f.titles.some(x => x.includes("Sin conexión: solo lectura")));
  assert.equal(f.visits.length, n);
  const altered = Buffer.from(w.next.bytes); altered[altered.length - 2] ^= 1;
  writeFileSync(w.next.path, altered); f.inputs.push(w.next.path); await f.menu("Instalar…");
  assert.match(f.notices.at(-1)!, /alterado/u); assert.ok(!existsSync(w.store.root));
  await f.install(); assert.equal(w.item().digest, w.current.pkg.digest);
  assert.equal(f.visits.length, n);
  await f.menu("demo", "Desinstalar", "Desinstalar");
  delete f.env.PI_OFFLINE;
  f.inputs.push(github); await f.menu("Instalar…", "Descargar", "Ver ficha", "Cancelar");
  assert.equal(w.item(), undefined);
  f.inputs.push(github); await f.menu("Instalar…", "Descargar", "Instalar como tercero");
  assert.equal(w.item().digest, w.current.pkg.digest); assert.equal(w.item().distribution?.catalog, undefined);
  assert.equal(w.item().source, github); assert.deepEqual([...f.active], ["read"]);
});

test("plugin distribution: catalog update keeps grants and folder-specific settings/data and preserves other plugins", async t => {
  const w = workspace(t), f = tui(w);
  await f.install(); await f.menu("demo", "Configurar", "Guardar"); await f.remember();
  const extra = w.build("1.0.0", ["read"], "another"); f.inputs.push(extra.pkg.source);
  await f.menu("Instalar desde carpeta", "Instalar como tercero"); await f.menu("another", "Activar…", "Activar en");
  const second = tui(w, w.other); await second.remember();
  const old = w.item(), other = w.store.read().items[1], before = w.store.read().raw;
  const callback = f.definitions.get("ss_demo_read");
  const data = join(w.store.data(old), "example.db");
  mkdirSync(w.store.data(old), { recursive: true }); writeFileSync(data, "dummy database");
  f.state.asset = w.next.bytes;
  f.state.directory = json({ catalog: 1, entries: [w.next.entry, { ...w.current.entry, target: "unavailable-os" }] });
  const downloadUpdate = ["Explorar", "Consultar", "demo 1.9.0 → 1.10.0", "Descargar"];
  await f.menu(...downloadUpdate, "Cancelar"); await f.menu(...downloadUpdate, "Ver ficha", "Cancelar");
  assert.equal(w.store.read().raw, before); assert.ok(f.active.has("ss_demo_edit"));
  assert.ok(f.titles.some(x => x.includes("Se retira ss_demo_edit") && x.includes("Nueva: ss_demo_export") && x.includes("datos y ajustes existentes") && x.includes("ámbitos anteriores")));
  await f.menu(...downloadUpdate, "Actualizar");
  const updated = w.item();
  assert.notEqual(updated.instance, old.instance); assert.deepEqual(updated.preferences, old.preferences);
  assert.equal(updated.version, w.next.entry.version); assert.equal(updated.digest, w.next.pkg.digest);
  assert.equal(updated.origin, "Tercero"); assert.deepEqual(other, w.store.read().items[1]);
  const enabled = ["read", "ss_demo_export", "ss_demo_read"];
  assert.deepEqual([...f.active].sort(), [...enabled, "ss_another_read"].sort());
  assert.deepEqual([...tui(w).active].sort(), enabled);
  assert.deepEqual([...tui(w, w.other).active].sort(), enabled);
  assert.equal(f.definitions.get("ss_demo_edit").exposure, "hidden");
  assert.deepEqual(f.definitions.get("ss_demo_read").promptGuidelines, [w.next.pkg.spec.instructions]);
  assert.ok(!existsSync(w.store.code(old))); assert.equal(w.store.data(updated), w.store.data(old));
  assert.equal(readFileSync(data, "utf8"), "dummy database");
  assert.deepEqual(w.store.preference(updated)?.config, { unit: "fake" });
  const otherFolder = new PluginStore(w.profile, w.other);
  assert.notEqual(otherFolder.data(updated), w.store.data(updated));
  assert.deepEqual(otherFolder.preference(updated)?.config, {});
  assert.ok(!readdirSync(w.store.root).some(n => n.startsWith("settings-")));

  second.emit("before_agent_start", { messageType: "user", prompt: "test" });
  assert.deepEqual([...second.active].sort(), enabled);

  assert.ok(f.active.has("ss_demo_export") && !f.active.has("ss_demo_edit"));
  f.emit("input", { source: "interactive", text: "request" }); f.emit("before_agent_start", { messageType: "user", prompt: "request" });
  assert.equal((await callback.execute("stale", {}, undefined, undefined, f.ctx)).isError, true);
  assert.ok(!existsSync(join(w.cwd, "run"))); assert.deepEqual(readFileSync(w.current.path), w.current.bytes);
});

test("plugin distribution: no download for incompatible candidates or another publisher; stale context and registry fail closed", async t => {
  const w = workspace(t), f = tui(w); await f.install(); await f.remember();
  const old = w.store.read().raw;
  for (const patch of [{ api: 2 }, { target: "other-arch" }, { publisher: "Fake" }, { version: "1.8.9" }]) {
    f.state.directory = json({ catalog: 1, entries: [{ ...w.next.entry, ...patch }] });
    await f.menu("Explorar", "Consultar", "demo", "Volver al catálogo", "Volver");
  }
  assert.ok(f.visits.every(v => v === catalog));
  const alien = w.build("1.11.0", ["read"], "demo", "Fake"); f.inputs.push(alien.path);
  await f.menu("Instalar…"); assert.match(f.notices.at(-1)!, /mismo autor/u);
  f.state.asset = w.next.bytes; f.state.duringDownload = () => { f.state.trusted = false; };
  f.inputs.push(github); await f.menu("Instalar…", "Descargar");
  assert.equal(old, w.store.read().raw);
  f.state.trusted = true; f.state.duringDownload = () => {};
  f.state.onChoice = label => { if (label === "Actualizar") {
    const now = w.store.read(); w.store.change(now, now.items[0], false, { unit: "concurrent" });
  } };
  f.inputs.push(w.next.path); await f.menu("Instalar…", "Actualizar");
  assert.equal(w.item().version, "1.9.0"); assert.deepEqual(w.store.preference(w.item())?.config, { unit: "concurrent" });
  assert.deepEqual(readdirSync(w.store.root).sort(), [w.item().instance, "registry.json"].sort());
  const stale = w.store.read();
  const other = w.store.read(); w.store.change(other, other.items[0], false, {});
  assert.throws(() => w.store.update(stale, stale.items[0], w.next.pkg, "Tercero"));
  assert.equal(w.item().version, "1.9.0");
});

test("plugin distribution: failure after staging the copy discards only this attempt, keeping the previous grant and files", async t => {
  const w = workspace(t), f = tui(w); await f.install(); await f.remember();
  const base = w.store.read(), entries = readdirSync(w.store.root).sort();
  const altered = { ...w.next.pkg, files: new Map(w.next.pkg.files) };
  altered.files.set("demo.mjs", Buffer.from("not the reviewed bytes"));
  assert.throws(() => w.store.update(base, base.items[0], altered, "Tercero"), /cambió/u);
  assert.equal(w.store.read().raw, base.raw); assert.deepEqual(readdirSync(w.store.root).sort(), entries);
  assert.equal(w.store.verified(base.items[0]).version, "1.9.0");
  assert.ok(tui(w).active.has("ss_demo_read"));
  const note = join(w.store.code(w.item()), "unexpected-data"); writeFileSync(note, "do not remove");
  f.inputs.push(w.next.pkg.source);
  await f.menu("Instalar desde carpeta", "Actualizar");
  assert.equal(readFileSync(note, "utf8"), "do not remove"); assert.match(f.notices.at(-1)!, /Quedan archivos/u);
  assert.equal(w.item().version, "1.10.0");
  assert.deepEqual([...f.active].sort(), ["read", "ss_demo_export", "ss_demo_read"]);
});

test("plugin distribution: a stored foreign target cannot activate, but can be inspected and replaced by a compatible release", async t => {
  const w = workspace(t), f = tui(w); await f.install(); await f.menu("demo", "Configurar", "Guardar"); await f.remember();
  const registry = join(w.store.root, "registry.json");
  const saved = JSON.parse(readFileSync(registry, "utf8"));
  saved.items[0].distribution.target = `${process.platform}-foreign`;
  writeFileSync(registry, JSON.stringify(saved));
  const other = tui(w);
  assert.deepEqual([...other.active], ["read"]); assert.match(other.notices.at(-1)!, /no es compatible/u);
  assert.throws(() => w.store.verified(w.item())); assert.equal(w.store.inspectCopy(w.item()).version, "1.9.0");
  other.inputs.push(w.next.path);
  await other.menu("Instalar…", "Actualizar");
  assert.equal(w.store.verified(w.item()).version, "1.10.0"); assert.equal(w.item().distribution?.target, hostTarget);
  assert.deepEqual(w.item().preferences, saved.items[0].preferences);
  assert.deepEqual(w.store.preference(w.item())?.config, { unit: "fake" });
  assert.deepEqual([...other.active], ["read"]);
});

test("plugin distribution: a schema-only change is identified and both declarations are reviewable before authorizing", async t => {
  const w = workspace(t), f = tui(w); await f.install();
  const spec = w.next.pkg.spec;
  spec.tools[0].parameters = { type: "object", additionalProperties: false, properties: { preview: { type: "boolean", description: "Synthetic flag" } } };
  writeFileSync(join(w.next.pkg.source, "stela-plugin.json"), json(spec));
  f.inputs.push(w.next.pkg.source);
  const select = f.ctx.ui.select;
  f.ctx.ui.select = async (title, labels, opts) => {
    if (title.startsWith("Ficha · ")) f.picks.unshift(labels[0]);
    return select(title, labels, opts);
  };
  await f.menu("Instalar desde carpeta", "Ver ficha", "Cancelar");
  assert.ok(f.titles.some(title => title.includes("Cambia ss_demo_read: parámetros")));
  const pages = f.titles.filter(title => title.startsWith("Ficha · ") && title.includes("Parámetros de ss_demo_read:"));
  assert.equal(pages.length, 2); assert.match(pages[0], /"properties":\{\}/u); assert.match(pages[1], /Synthetic flag/u);
  assert.equal(w.item().version, "1.9.0");
});

test("plugin distribution: update from another TUI between preview and apply prevents stale effects", { skip: process.platform !== "linux" }, async t => {
  const w = workspace(t), f = tui(w); await f.install(); await f.remember();
  const command = f.commands.get("ss-demo")!, log = join(w.cwd, "run");
  f.state.onChoice = label => {
    if (label !== "Aplicar") return;
    const now = w.store.read(); w.store.update(now, now.items[0], w.next.pkg, "Tercero");
  };
  f.picks.push("Aplicar"); await command("operation", f.ctx);
  assert.equal(w.item().version, "1.10.0"); assert.deepEqual([...f.active], ["read"]);
  await command("operation", f.ctx);
  assert.equal(readFileSync(log, "utf8"), "preview\n");
});

test("plugin downloader: no network on rejected addresses/offline; one scoped asset hop, body caps and interruption", async () => {
  const hits: string[] = [], resolved: string[] = [];
  const deps: Sources = { env: {}, resolve: async host => { resolved.push(host); return ["1.1.1.1"]; },
    open: async value => { hits.push(value.href); return hop(Buffer.from("file")); } };
  const signal = new AbortController().signal;
  for (const invalid of [github + "?token=private", github + "#a", github.replace("github.com", "github.com.invalid"), github.replace("github.com", "user@github.com"),
    github.replace("https:", "http:"), github.replace("/v1/", "/../"), github.replace("/v1/", "/%2e/"), github.replace("/v1/", "/v1\\/"), redirect, "file:///tmp/a.ssplugin"]) {
    await assert.rejects(download(invalid, signal, deps));
  }
  for (const env of [{ PI_OFFLINE: "1" }, { HTTPS_PROXY: "proxy" }, { NODE_TLS_REJECT_UNAUTHORIZED: "0" }]) {
    await assert.rejects(download(github, signal, { ...deps, env }));
  }
  assert.deepEqual(resolved, []);
  await assert.rejects(download(github, signal, { ...deps, resolve: async () => ["1.1.1.1", "127.0.0.1"] }));
  assert.deepEqual(hits, []);
  for (const location of ["https://127.0.0.1/a", "https://release-assets.githubusercontent.com.invalid/file", github, "//example.org/", redirect + "#x"]) {
    await assert.rejects(download(github, signal, { ...deps, open: async () => hop(Buffer.alloc(0), 302, { location }) }), err => !String(err).includes("SYNTHETIC_ONLY"));
  }
  let count = 0;
  await assert.rejects(download(github, signal, { ...deps, open: async () => { count++; return hop(Buffer.alloc(0), 302, { location: redirect }); } }));
  assert.equal(count, 2);
  for (const reply of [hop(Buffer.alloc(0), 403), hop(Buffer.alloc(0), 206), hop(Buffer.alloc(0), 200, { "content-length": String(archiveLimit + 1) })]) {
    await assert.rejects(download(github, signal, { ...deps, open: async () => reply }));
  }
  await assert.rejects(download(catalog, signal, { ...deps, open: async () => hop(gzipSync(Buffer.alloc(catalogLimit + 1)), 200, { "content-encoding": "gzip" }) }));
  const large = Buffer.alloc(2 * 1024 * 1024 + 1, 97);
  assert.deepEqual(await download(github, signal, { ...deps, open: async () => hop(large) }), large);
  const controller = new AbortController(); let closed = false;
  const pending = download(github, controller.signal, { ...deps, open: async () => {
    const response: any = new Readable({ read() { this.push(Buffer.from("partial")); controller.abort(); } });
    response.statusCode = 200; response.headers = {};
    return { response, close: () => { closed = true; response.destroy(); } };
  } });
  await assert.rejects(pending); assert.equal(closed, true);
});
