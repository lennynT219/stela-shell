import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import registerSharePoint from "../index.ts";

const id = "10000000-0000-4000-8000-000000000001";
const config = { tenant_id: id, client_id: id, site_id: `example.sharepoint.com,${id},${id}` };
const search = "ss_sharepoint_search", read = "ss_sharepoint_read";
const login = "Iniciar sesión con Microsoft";

async function connected(t: TestContext) {
  const events = new Map<string, (event: any, ctx: ExtensionCommandContext) => unknown>();
  const tools = new Map<string, ToolDefinition>();
  let menu!: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
  const state = { choice: login, logins: 0, calls: 0, trusted: true, active: true, ttl: 60000, config: async () => config,
    reply: async (_url: string): Promise<Response> => Response.json({ value: [] }) };
  const ctx = { mode: "tui", hasUI: true, cwd: "/demo", model: { provider: "fixture", id: "fixture" },
    isIdle: () => true, isProjectTrusted: () => state.trusted, hasPendingMessages: () => false,
    sessionManager: { getSessionId: () => "demo" },
    ui: { async confirm() { return true; }, notify() {},
      async select(_title: string, choices: string[], { signal }: { signal: AbortSignal }) {
        if (choices[0] !== "Cancelar") { assert.ok(choices.includes(state.choice)); return state.choice; }
        if (!signal.aborted) await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
      } },
  } as unknown as ExtensionCommandContext;
  const pi = { on: (name: string, fn: (event: any, ctx: ExtensionCommandContext) => unknown) => events.set(name, fn),
    registerCommand: (_name: string, cmd: { handler: typeof menu }) => { menu = cmd.handler; },
    registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool), getActiveTools: () => state.active ? [...tools.keys()] : [],
  } as unknown as ExtensionAPI;
  registerSharePoint(pi, { env: {}, config: () => state.config(), async signIn() {
    state.logins++; return { token: "private-fixture", expiresAt: Date.now() + state.ttl };
  }, async request(url) { state.calls++; return state.reply(String(url)); } });
  const emit = (name: string, data = {}) => events.get(name)!({ type: name, ...data }, ctx);
  t.after(() => { emit("session_shutdown"); });
  const ask = () => {
    const prompt = "Busca el informe en SharePoint";
    emit("input", { source: "interactive", text: prompt });
    emit("before_agent_start", { messageType: "user", prompt });
  };
  const run = async (choice: string) => { state.choice = choice; await menu("", ctx); };
  const call = async (name = search, args: object = { query: "informe" }, context = ctx) => {
    const result = await tools.get(name)!.execute("fixture", args, undefined, undefined, context);
    const value = result.content[0];
    assert.equal(value.type, "text");
    assert.doesNotMatch(value.text, /private-fixture/u);
    return value.text;
  };
  await run(login); ask();
  return { state, ctx, emit, ask, run, call };
}

const noLogin = /\/ss-sharepoint|inicia(?:r)? sesión|venció|caducó/iu;

test("ending the question blocks late reads but the next direct question reuses the connection and reference", async t => {
  const { state, emit, ask, call } = await connected(t);
  const file = { id: "doc", name: "Informe.txt", file: {}, size: 4 };
  state.reply = async url => url.includes("/sites/") ? Response.json({ value: [{ id: "docs", name: "Docs" }] }) :
    url.includes("/children") ? Response.json({ value: [file] }) : url.includes("/content") ? new Response("Dato") : Response.json(file);
  const { ref } = JSON.parse(await call()).files[0];
  const calls = state.calls;
  for (const event of ["agent_end", "agent_before_settle", "agent_settled"]) {
    emit(event);
    const message = await call(read, { ref });
    assert.match(message, /pregunta directa/u);
    assert.doesNotMatch(message, noLogin);
    assert.equal(state.calls, calls);
    ask();
  }
  assert.equal(JSON.parse(await call(read, { ref })).excerpt, "Dato");
  assert.equal(state.logins, 1);
});

test("permissions, trust, queued input and the question budget are not login failures", async t => {
  const { state, call, emit, ask } = await connected(t);
  state.active = false;
  assert.match(await call(), /herramienta.*Pi|Pi.*herramienta/u);
  assert.doesNotMatch(await call(), noLogin);
  state.active = true; state.trusted = false;
  assert.doesNotMatch(await call(), noLogin);
  state.trusted = true;
  emit("input", { source: "interactive", text: "después", streamingBehavior: "followUp" });
  assert.doesNotMatch(await call(), noLogin);
  assert.equal(state.calls, 0);
  ask(); await call(); await call();
  const limit = await call();
  assert.match(limit, /límite.*pregunta/u); assert.doesNotMatch(limit, noLogin);
  assert.equal(state.logins, 1);
});

test("model, navigation, local logout and an unverified profile have distinct explanations", async t => {
  const { state, call, emit, ask, run } = await connected(t);
  emit("model_select", { model: { id: "other" } });
  assert.match(await call(), /modelo.*\/ss-sharepoint/iu);
  await run(login); ask(); emit("session_before_tree");
  assert.match(await call(), /navegación|contexto|rama/iu);
  await run(login); ask(); await run("Cerrar sesión");
  assert.match(await call(), /cerró|cerrada/iu);
  await run(login); ask(); state.config = async () => { throw Error("private-fixture"); };
  assert.match(await call(), /no se pudo verificar la configuración/iu);
  assert.equal(state.calls, 0);
});

test("expiry is reported both before and after the local expiry timer runs", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const { call, state } = await connected(t);
  t.mock.timers.setTime(1000 + state.ttl);
  assert.match(await call(), /(?:venció|caducó|expiró).*\/ss-sharepoint/iu);
  t.mock.timers.tick(1);
  assert.match(await call(), /(?:venció|caducó|expiró).*\/ss-sharepoint/iu);
  assert.equal(state.calls, 0);
});

test("only a Graph 401 invalidates the login, not a 403 or 429", async t => {
  const { call, state, ask } = await connected(t);
  for (const status of [403, 429, 401]) {
    ask(); state.reply = async () => new Response("private-fixture", { status });
    const result = await call();
    assert.match(result, new RegExp(`HTTP ${status}`));
    if (status !== 401) assert.doesNotMatch(result, noLogin);
    else assert.match(result, /\/ss-sharepoint/u);
  }
  const calls = state.calls; ask();
  assert.match(await call(), /401.*\/ss-sharepoint/u);
  assert.equal(state.calls, calls);
  assert.equal(state.logins, 1);
});

test("a stale response cannot ask for login or disclose content after a new question or connection", async t => {
  const { state, emit, ask, call, run } = await connected(t);
  for (const replace of [false, true]) {
    const started = Promise.withResolvers<void>(), reply = Promise.withResolvers<Response>();
    state.reply = async () => { started.resolve(); return reply.promise; };
    const pending = call(); await started.promise;
    emit("agent_end");
    if (replace) { await run("Cerrar sesión"); await run(login); }
    ask(); reply.resolve(replace ? new Response(null, { status: 401 }) : Response.json({ value: [{ id: "late", name: "private-fixture" }] }));
    const message = await pending;
    assert.doesNotMatch(message, noLogin);
    assert.match(message, /pregunta|anterior/iu);
    state.reply = async () => Response.json({ value: [] });
    assert.deepEqual(JSON.parse(await call()).files, []);
    ask();
  }
  assert.equal(state.logins, 2);
});
