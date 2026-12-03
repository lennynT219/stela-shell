import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readPiCodexSpeeds } from "../codex-pi.ts";
import { registerSpeed } from "../codex-speed.ts";
import { stamp } from "../openai-speed.ts";

const fast = { id: "priority", name: "Fast" } as const;
const ultra = { id: "ultrafast", name: "Ultrafast" } as const;
const slug = "synthetic";
const rows = (...tiers: object[]) => Response.json({ models: [
  { slug, visibility: "list", service_tiers: tiers },
  { slug: `${slug}-other`, visibility: "list", service_tiers: [fast] },
] });

function fixture(provider: "openai" | "openai-codex", readCodex?: typeof readPiCodexSpeeds) {
  const codex = provider === "openai-codex";
  const baseUrl = codex ? "https://chatgpt.com/backend-api" : "https://api.openai.com/v1";
  const token = codex ? `fake.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url")}.fake` : "fixture-subscription";
  const grant = { type: "oauth", access: token, accountId: "fixture", scopes: ["chatgpt.tokens.use.direct"], expires: Date.now() + 60_000 };
  const notices: string[] = [];
  let command!: (args: string, ctx: ExtensionContext) => Promise<void>;
  let pick: string | undefined, selections = 0;
  const events: Record<string, Function> = {};
  const ctx = { mode: "tui", isIdle: () => true, sessionManager: { getSessionId: () => "fixture" },
    model: { provider, id: slug, api: codex ? "openai-codex-responses" : "openai-responses", baseUrl },
    modelRegistry: { isUsingOAuth: () => true, getProviderAuthStatus: () => ({ source: "stored" }), getRegisteredNativeProvider: () => undefined,
      getRegisteredProviderConfig: () => undefined, getApiKeyAndHeaders: async () => ({ ok: true, apiKey: grant.access }) },
    ui: { notify: (s: string) => { notices.push(s); }, select: async () => { selections++; return pick; } },
  };
  const context = ctx as unknown as ExtensionContext;
  const speed = registerSpeed({ on: (name: string, handler: Function) => { events[name] = handler; },
    registerCommand: (_name: string, options: { handler: typeof command }) => { command = options.handler; },
  } as unknown as ExtensionAPI, () => grant, readCodex);
  const payload = { model: slug, input: [], store: false, stream: true, ...(codex ? { include: ["reasoning.encrypted_content"] } : {}) };
  return { ctx, grant, notices, selections: () => selections, payload, status: () => speed(context), toggle: () => speed.toggleFast(context),
    menu: (label: string) => { pick = label; return command("", context); }, emit: (name: string, event = {}) => events[name](event, context),
    request: () => events.before_provider_request({ payload }, context), catalogUrl: baseUrl + (codex ? "/codex/models?client_version=0.171.0" : "/models"),
  };
}

for (const provider of ["openai", "openai-codex"] as const) {
  test(`${provider}: the Fast shortcut requests the advertised tier and switches off locally`, async t => {
    const f = fixture(provider);
    const tier = { ...fast, id: "offered-fast" };
    const get = t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      assert.equal(url, f.catalogUrl);
      assert.equal(opts.method, "GET");
      assert.equal(opts.redirect, "error");
      return rows(ultra, tier);
    });
    assert.equal(f.status(), undefined);
    await f.toggle();
    assert.equal(f.status(), "fast");
    assert.match(f.notices.at(-1)!, /Fast.*más cuota/u);
    assert.equal(f.selections(), 0);
    assert.equal(f.request(), undefined, "the shortcut by itself does not start a turn");
    f.emit("agent_start");
    await f.toggle();
    assert.match(f.notices.at(-1)!, /termine el turno/u);
    assert.deepEqual(await f.request(), { ...f.payload, service_tier: tier.id });
    f.emit("agent_end");
    await f.toggle();
    assert.equal(f.status(), undefined);
    assert.match(f.notices.at(-1)!, /Estándar/u);
    assert.equal(get.mock.calls.length, 1, "switching off does not read the catalog");
    f.emit("agent_start");
    assert.equal(f.request(), undefined);
  });
}

test("the shortcut cannot select Ultrafast, borrow another model's tier, or enable on an unavailable catalog or route", async t => {
  const f = fixture("openai");
  let response = () => rows(ultra);
  const get = t.mock.method(globalThis, "fetch", async () => response());
  await f.toggle();
  assert.equal(f.status(), undefined);
  assert.match(f.notices.at(-1)!, /no ofrece Fast/u);
  assert.equal(f.selections(), 0);
  await f.menu("Ultrafast");
  await f.toggle();
  assert.equal(f.status(), "ultrafast", "a still-advertised manual selection stays when Fast is absent");
  response = () => rows(ultra, fast);
  await f.toggle();
  assert.equal(f.status(), "fast");
  await f.toggle();
  response = () => new Response("private fixture response", { status: 403 });
  await f.toggle();
  assert.equal(f.status(), undefined);
  assert.match(f.notices.at(-1)!, /catálogo no disponible/u);
  assert.ok(f.notices.every(s => !s.includes("private fixture")));
  const calls = get.mock.calls.length;
  f.ctx.mode = "rpc";
  await f.toggle();
  f.ctx.mode = "tui";
  f.ctx.modelRegistry.isUsingOAuth = () => false;
  await f.toggle();
  assert.equal(get.mock.calls.length, calls);
});

test("a pending activation is not repeated and cannot outlive a new turn, model, session, or login", async () => {
  for (const change of ["agent_start", "model_select", "session_shutdown", "login"] as const) {
    const lookup = Promise.withResolvers<{ tiers: (typeof fast)[]; fingerprint: string }>();
    let calls = 0, signal: AbortSignal | undefined;
    const f = fixture("openai-codex", async (_ctx, _read, s) => { calls++; signal = s; return lookup.promise; });
    const fingerprint = stamp(f.grant.access);
    const pending = f.toggle();
    await f.toggle();
    assert.equal(calls, 1);
    if (change === "login") f.grant.access += "-changed";
    else f.emit(change);
    lookup.resolve({ tiers: [fast], fingerprint });
    await pending;
    assert.equal(f.status(), undefined, change);
    if (change === "login") assert.match(f.notices.at(-1)!, /cambió el inicio/u);
    else assert.ok(signal?.aborted, change);
  }
});
