import assert from "node:assert/strict";
import {test} from "node:test";
import type {ExtensionAPI, ExtensionCommandContext} from "@earendil-works/pi-coding-agent";
import type {ImageLogin, LoginStatus} from "../codex-login.ts";
import {registerImageLoginMenu} from "../login-menu.ts";
import {GENERATE} from "../session.ts";

const signIn = "Iniciar sesión con ChatGPT", check = "Comprobar sesión", back = "Volver al chat";
type Handler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(ok => { resolve = ok; });
  return {promise, resolve};
};
const cancelled = (signal: AbortSignal) => signal.aborted ? Promise.resolve() :
  new Promise<void>(ok => signal.addEventListener("abort", () => ok(), {once: true}));

function fixture(port: ImageLogin, options: {mode?: string; env?: NodeJS.ProcessEnv; trusted?: boolean; active?: boolean; idle?: boolean} = {}) {
  const views: {title: string; options: string[]; kind?: string}[] = [], notices: string[] = [];
  const events = new Map<string, () => void>(), commands = new Map<string, Handler>();
  const choices: ((signal: AbortSignal) => string|undefined|Promise<string|undefined>)[] = [];
  let opened = 0, active = options.active ?? true, dismiss: (() => void)|undefined;
  const draft = "Borrador sin enviar · café 漢\nsegunda línea";
  const ctx = {
    mode: options.mode ?? "tui", hasUI: true, cwd: "/fixture-project",
    isProjectTrusted: () => options.trusted ?? true, isIdle: () => options.idle ?? true, hasPendingMessages: () => false,
    sessionManager: {getLeafId: () => "leaf"},
    ui: {
      getEditorText: () => draft,
      select(title: string, labels: string[], {signal, blockedKind}: {signal: AbortSignal; blockedKind?: string}) {
        views.push({title, options: labels, kind: blockedKind});
        if (!title.includes("Comprobando sesión") && blockedKind !== "auth") return Promise.resolve(choices.shift()?.(signal));
        return new Promise<string|undefined>(resolve => {
          const finish = () => { signal.removeEventListener("abort", finish); dismiss = undefined; resolve(undefined); };
          dismiss = finish;
          if (signal.aborted) finish(); else signal.addEventListener("abort", finish, {once: true});
        });
      },
      notify(text: string) { notices.push(text); },
    },
  } as unknown as ExtensionCommandContext;
  const pi = {on: (name: string, handler: () => void) => events.set(name, handler),
    registerCommand(name: string, spec: {handler: Handler}) { commands.set(name, spec.handler); },
    getActiveTools: () => active ? [GENERATE] : [],
  } as unknown as ExtensionAPI;
  registerImageLoginMenu(pi, candidate => candidate === ctx, options.env ?? {}, cwd => {
    assert.equal(cwd, ctx.cwd); opened++; return port;
  });
  return {views, notices, draft, ctx, choices, opens: () => opened, registered: () => [...commands.keys()],
    run: (args = "") => commands.get("ss-images")?.(args, ctx), fire: (event: string) => events.get(event)?.(),
    cancelDialog: () => dismiss?.(), deactivate: () => { active = false; }};
}

test("the selected browser login is checked again before displaying success; navigation never dispatches an image", async () => {
  const calls: string[] = [];
  let status: LoginStatus = "signed_out";
  const f = fixture({
    async status() { calls.push("status"); return status; },
    async signIn(signal, current) {
      assert.equal(signal.aborted, false); assert.equal(current(), true);
      calls.push("browser"); status = "chatgpt"; return "exited";
    },
  });
  f.fire("session_start");
  assert.deepEqual(f.registered(), ["ss-images"]);
  assert.deepEqual(calls, []);
  f.choices.push(() => signIn, () => back);
  await f.run();
  assert.deepEqual(calls, ["status", "browser", "status"]);
  assert.deepEqual(f.views[1].options, [signIn, check, back]);
  assert.match(f.views[1].title, /Imágenes · Codex\nSin sesión detectada/);
  assert.match(f.views[2].title, /Completa el inicio de sesión\nen el navegador de ChatGPT/);
  assert.equal(f.views[2].kind, "auth");
  assert.deepEqual(f.views.at(-1)?.options, [check, back]);
  assert.match(f.views.at(-1)!.title, /Sesión de ChatGPT detectada/);
  assert.equal(f.ctx.ui.getEditorText(), f.draft);
  assert.deepEqual(f.notices, []);
});

test("manual recheck distinguishes unknown from signed out; a CLI exit alone never certifies login", async () => {
  const replies: LoginStatus[] = ["unavailable", "signed_out", "unavailable"];
  let actions = 0;
  const f = fixture({
    async status() { return replies.shift()!; },
    async signIn() { actions++; return "exited"; },
  });
  f.choices.push(() => check, () => signIn, () => back);
  await f.run();
  assert.deepEqual(replies, []);
  assert.equal(actions, 1);
  assert.match(f.views[1].title, /No se pudo comprobar la sesión/);
  assert.deepEqual(f.views[1].options, [check, back]);
  assert.deepEqual(f.views[3].options, [signIn, check, back]);
  assert.match(f.views.at(-1)!.title, /No se pudo comprobar la sesión/);
  assert.match(f.notices.join("\n"), /No se confirmó el inicio de sesión/);
});

test("cancelling the login dialog stops its child before another menu, without retrying or assuming sign-out", {timeout: 3000}, async () => {
  const ready = deferred(), end = deferred(), aborting = deferred();
  let checks = 0, launches = 0;
  const f = fixture({
    async status() { checks++; return "signed_out"; },
    async signIn(signal) {
      launches++; ready.resolve(); await cancelled(signal); aborting.resolve();
      await end.promise; return "cancelled";
    },
  });
  f.choices.push(() => signIn);
  const call = f.run();
  try {
    await ready.promise;
    f.cancelDialog();
    await aborting.promise;
    await f.run();
    assert.equal(launches, 1);
    assert.equal(checks, 1);
    assert.match(f.notices[0], /Espera a que termine/);
  } finally { end.resolve(); await call; }
  assert.match(f.notices.at(-1)!, /Espera cancelada.*Si ya autorizaste/);
  assert.equal(f.ctx.ui.getEditorText(), f.draft);
});

test("navigation or loss of the active tool fences the login action and its late status", {timeout: 3000}, async () => {
  const started = deferred();
  let reads = 0, starts = 0;
  const f = fixture({
    async status() { reads++; return "signed_out"; },
    async signIn(signal) { starts++; started.resolve(); await cancelled(signal); return "exited"; },
  });
  f.choices.push(() => signIn);
  const menu = f.run();
  await started.promise;
  f.fire("session_before_tree");
  await menu;
  assert.equal(starts, 1); assert.equal(reads, 1);
  assert.deepEqual(f.notices, []);
  f.choices.push(() => { f.deactivate(); return signIn; });
  await f.run();
  assert.equal(starts, 1); assert.equal(reads, 2);
});

test("no command in helpers and no login via arguments, headless clients, untrusted folders, offline or other credentials", async () => {
  const denied: ImageLogin = {
    async status() { assert.fail("must not start status"); },
    async signIn() { assert.fail("must not start login"); },
  };
  assert.deepEqual(fixture(denied, {env: {STELA_SUBAGENT_CHILD: "1"}}).registered(), []);
  for (const f of [fixture(denied, {mode: "rpc"}), fixture(denied, {trusted: false}), fixture(denied, {active: false}), fixture(denied, {idle: false})]) {
    await f.run();
    assert.equal(f.opens(), 0);
    assert.deepEqual(f.views, []);
  }
  const args = fixture(denied);
  await args.run("--device-auth"); assert.equal(args.opens(), 0);
  for (const status of ["other", "runtime_missing", "chatgpt", "signed_out"] as const) {
    const f = fixture({...denied, async status() { return status; }}, status === "signed_out" ? {env: {PI_OFFLINE: "1"}} : {});
    f.choices.push(() => signIn); // even a fabricated choice must not be dispatched
    await f.run();
    assert.deepEqual(f.views[1].options, [check, back]);
    assert.equal(f.views.length, 2);
  }
});
