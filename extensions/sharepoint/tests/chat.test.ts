import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import registerSharePoint from "../index.ts";

const host = "example.sharepoint.com", graph = "https://graph.microsoft.com";
const config = { tenant_id: "10000000-0000-4000-8000-000000000001", client_id: "10000000-0000-4000-8000-000000000002",
  site_id: `${host},10000000-0000-4000-8000-000000000003,10000000-0000-4000-8000-000000000004` };
const grant = { token: "fixture-not-a-credential", expiresAt: Date.now() + 30_000 };
const search = "ss_sharepoint_search", read = "ss_sharepoint_read";
const message = "Busca el acta de noviembre y resúmela.", doc = "La reunión del jueves empieza a las 9.";
const model = { provider: "fixture-provider", id: "fixture-model", baseUrl: "http://127.0.0.1", api: "fixture-api" };
const login = "Iniciar sesión con Microsoft", logout = "Cerrar sesión";

function fixture(opts: { mode?: string; trusted?: boolean; env?: NodeJS.ProcessEnv; disabled?: boolean } = {}) {
  const handlers = new Map<string, (event: any, ctx: ExtensionContext) => unknown>();
  const commands = new Map<string, (args: string, ctx: ExtensionCommandContext) => Promise<void>>();
  const tools = new Map<string, ToolDefinition>();
  const choices: (string | undefined)[] = [], notices: string[] = [], confirms: string[] = [], authDialogs: string[] = [], paths: string[] = [];
  let accept = true, signIns = 0, reads = 0, currentConfig = config;
  let pending: ((url: URL, signal: AbortSignal) => Promise<Response> | undefined) | undefined;
  const mutable = { mode: opts.mode ?? "tui", hasUI: true, cwd: "/fixture", model,
    isProjectTrusted: () => opts.trusted !== false, isIdle: () => true, hasPendingMessages: () => false,
    sessionManager: { getSessionId: () => "fixture-session" },
    ui: {
      async select(title: string, values: string[], { signal, blockedKind }: { signal: AbortSignal; blockedKind?: string }) {
        if (values[0] !== "Cancelar") return choices.shift();
        if (blockedKind === "auth") authDialogs.push(title);
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      },
      async confirm(_title: string, prompt: string) { confirms.push(prompt); return accept; },
      notify(note: string) { notices.push(note); },
    },
  };
  const ctx = mutable as unknown as ExtensionCommandContext;
  const pi = { on: (name: string, handler: (event: any, ctx: ExtensionContext) => unknown) => handlers.set(name, handler),
    registerCommand(name: string, options: { handler: typeof commands extends Map<string, infer T> ? T : never }) { commands.set(name, options.handler); },
    registerTool(tool: ToolDefinition) { tools.set(tool.name, tool); },
    getActiveTools: () => opts.disabled ? [] : [...tools.keys()],
  } as unknown as ExtensionAPI;
  const emit = (name: string, data: Record<string,unknown> = {}) => handlers.get(name)?.({ type: name, ...data }, ctx);
  registerSharePoint(pi, { env: opts.env ?? {}, config: async () => { reads++; return currentConfig; },
    signIn: async (_config, _browser, signal) => { assert.equal(signal.aborted, false); signIns++; return grant; },
    request: (async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, graph);
      paths.push(url.pathname);
      const response = pending?.(url, init?.signal!);
      if (response) return response;
      if (url.pathname.includes("/sites/")) return Response.json({ value: [{ id: "drive-1", name: "Biblioteca" }] });
      const file = { id: "acta-1", name: "Acta de noviembre.txt", file: {}, size: Buffer.byteLength(doc) };
      if (url.pathname.endsWith("/children")) return Response.json({ value: [file] });
      return url.pathname.endsWith("/content") ? new Response(doc) : Response.json(file);
    }) as typeof fetch,
  });
  function turn(source = "interactive", messageType = "user", prompt = message) {
    emit("input", { source, text: message });
    emit("before_agent_start", { messageType, prompt });
  }
  return { ctx, mutable, handlers, choices, notices, confirms, authDialogs, paths, commands, tools, emit, turn,
    run: (args = "") => commands.get("ss-sharepoint")?.(args, ctx),
    invoke: (name: string, input: any) => tools.get(name)!.execute("fixture-call", input, undefined, undefined, ctx),
    deny: () => { accept = false; }, clear: () => emit("session_shutdown"), reads: () => reads, signIns: () => signIns,
    setConfig: (value: typeof config) => { currentConfig = value; }, intercept: (work: typeof pending) => { pending = work; } };
}

function resultText(result: Awaited<ReturnType<ReturnType<typeof fixture>["invoke"]>>): string {
  const value = result.content[0];
  assert.equal(value?.type, "text");
  return value.text;
}

test("the single menu authorizes one chat; search then read supplies evidence for a natural-language question", async t => {
  const f = fixture(); t.after(f.clear);
  assert.deepEqual([...f.commands.keys()], ["ss-sharepoint"]);
  assert.deepEqual([...f.tools], []);
  assert.equal(f.reads(), 0);
  f.choices.push(login);
  await f.run();
  assert.equal(f.signIns(), 1);
  assert.deepEqual(f.paths, []);
  assert.equal(f.authDialogs.length, 1);
  assert.match(f.confirms[0], /fixture-provider.*Pi puede conservarlos/);
  assert.equal(f.tools.get(search)?.exposure, "model-only");
  assert.equal(f.tools.get(read)?.exposure, "model-only");
  f.turn();
  const results = JSON.parse(resultText(await f.invoke(search, { query: "acta noviembre" })));
  const content = JSON.parse(resultText(await f.invoke(read, { ref: results.files[0].ref })));
  assert.equal(content.excerpt, doc);
  assert.doesNotMatch(JSON.stringify([results, content, f.notices]), /fixture-not-a-credential/);
  assert.equal(f.paths.filter(path => path.endsWith("/content")).length, 1);
  f.emit("agent_settled");
  assert.match(resultText(await f.invoke(read, { ref: results.files[0].ref })), /pregunta directa/);
  f.choices.push(logout); await f.run();
  f.turn();
  assert.match(resultText(await f.invoke(search, { query: "acta" })), /conectado/);
  assert.match(f.notices.at(-1)!, /Sesión local cerrada.*no borra el historial/);
});

test("no Microsoft access on decline, wrong mode, untrusted or offline; none is installed for helpers", async t => {
  const disabled = [fixture({ mode: "rpc" }), fixture({ trusted: false }), fixture({ env: { PI_OFFLINE: "1" } }),
    fixture({ env: { STELA_SUBAGENT_CHILD: "1" } })];
  for (const f of disabled) {
    t.after(f.clear);
    f.choices.push(login); await f.run();
    assert.equal(f.reads(), 0); assert.equal(f.signIns(), 0); assert.equal(f.tools.size, 0);
  }
  assert.equal(disabled.at(-1)?.commands.size, 0);
  const f = fixture(); t.after(f.clear);
  f.deny(); f.choices.push(login); await f.run();
  assert.equal(f.signIns(), 0); assert.equal(f.tools.size, 0);
  assert.equal(f.confirms.length, 1);
});

test("peer or synthetic runs, other models, other chat and disabled tools cannot use an existing login", async t => {
  const f = fixture(); t.after(f.clear);
  f.choices.push(login); await f.run();
  for (const activity of [() => f.turn("extension"), () => f.turn("rpc"), () => f.turn("interactive", "custom"),
    () => f.turn("interactive", "user", "different prompt"), () => { f.turn(); f.emit("context", { messages: [{ role: "custom", customType: "stela-peer-message" }] }); },
    () => { f.turn(); f.emit("input", { source: "interactive", text: "queued", streamingBehavior: "followUp" }); },
    () => { f.turn(); f.emit("model_select", { model: { ...model, provider: "other" } }); }]) {
    activity();
    assert.match(resultText(await f.invoke(search, { query: "acta" })), /pregunta directa/);
    assert.deepEqual(f.paths, []);
  }
  f.choices.push(login); await f.run();
  f.emit("session_before_switch"); f.turn();
  assert.match(resultText(await f.invoke(search, { query: "acta" })), /conectado/);
  const inactive = fixture({ disabled: true }); t.after(inactive.clear);
  inactive.choices.push(login); await inactive.run(); inactive.turn();
  assert.match(resultText(await inactive.invoke(search, { query: "acta" })), /pregunta directa/);
  assert.deepEqual(inactive.paths, []);
  assert.match(inactive.notices.at(-1)!, /Pi no habilitó/);
});

test("config changes prevent new requests and logout or navigation discards a late reply", async t => {
  const f = fixture(); t.after(f.clear);
  f.choices.push(login); await f.run(); f.turn();
  f.setConfig({ ...config, client_id: "10000000-0000-4000-8000-000000000005" });
  assert.match(resultText(await f.invoke(search, { query: "acta" })), /canceló|cambió/);
  assert.deepEqual(f.paths, []);
  f.choices.push(login); await f.run(); f.turn();
  let begun!: () => void, reply!: (response: Response) => void, observed: AbortSignal | undefined;
  const started = new Promise<void>(resolve => { begun = resolve; });
  f.intercept(async (_url, signal) => { observed = signal; begun(); return new Promise<Response>(resolve => { reply = resolve; }); });
  const call = f.invoke(search, { query: "acta" });
  await started;
  f.emit("session_before_tree");
  assert.equal(observed?.aborted, true);
  reply(Response.json({ value: [{ id: "late", name: "Debe quedar privado" }] }));
  assert.doesNotMatch(resultText(await call), /Debe quedar privado/);
  assert.equal(f.paths.length, 1);
});
