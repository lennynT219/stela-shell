import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Config } from "../client.ts";
import registerSharePoint from "../index.ts";

const uid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const site = (label: string): Config => ({ tenant_id: uid(1), client_id: uid(2), site_id: `${label}.sharepoint.com,${uid(3)},${uid(4)}` });

async function directories(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ss-sharepoint-profile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [profile, otherProfile, cwd, otherCwd] = ["profile A", "profile B", "workspace A", "workspace B"].map(name => join(root, name));
  for (const dir of [profile, otherProfile]) await mkdir(dir);
  for (const dir of [cwd, otherCwd]) {
    await mkdir(join(dir, ".stela-shell"), { recursive: true });
    await writeFile(join(dir, ".stela-shell", "sharepoint.json"), JSON.stringify(site("workspace")));
  }
  return { profile, otherProfile, cwd, otherCwd };
}

function menu(t: TestContext, profile: string, cwd: string) {
  const browser: Config[] = [], warnings: string[] = [], tools = new Map<string, ToolDefinition>();
  const events = new Map<string, (event: any, ctx: ExtensionCommandContext) => unknown>();
  let handler: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
  const ctx = {
    mode: "tui", hasUI: true, cwd,
    model: { provider: "fixture", id: "model", api: "fixture", baseUrl: "http://127.0.0.1:1" },
    sessionManager: { getSessionId: () => "chat" },
    isIdle: () => true, isProjectTrusted: () => true, hasPendingMessages: () => false,
    ui: {
      async select(_title: string, options: string[], { signal }: { signal: AbortSignal }) {
        if (options[0] !== "Cancelar") return "Iniciar sesión con Microsoft";
        if (!signal.aborted) await new Promise<void>(ok => signal.addEventListener("abort", () => ok(), { once: true }));
      },
      async confirm() { return true; },
      notify(note: string, severity: string) { if (severity === "warning") warnings.push(note); },
    },
  } as unknown as ExtensionCommandContext;
  const pi = {
    on(name: string, handle: (event: any, ctx: ExtensionCommandContext) => unknown) { events.set(name, handle); },
    registerCommand(name: string, command: { handler: NonNullable<typeof handler> }) { assert.equal(name, "ss-sharepoint"); handler = command.handler; },
    registerTool(tool: ToolDefinition) { tools.set(tool.name, tool); },
    getActiveTools: () => [...tools.keys()],
  } as unknown as ExtensionAPI;
  registerSharePoint(pi, { profile, env: {}, async signIn(config) {
    browser.push(config); return { token: "not-a-credential", expiresAt: Date.now() + 30_000 };
  }, request: async () => assert.fail("No Graph request expected") });
  const emit = (name: string, event = {}) => events.get(name)?.({ type: name, ...event }, ctx);
  t.after(() => { emit("session_shutdown"); });
  return { browser, warnings, run: () => handler!("", ctx), async search() {
    const prompt = "Busca el acta";
    emit("input", { source: "interactive", text: prompt });
    emit("before_agent_start", { messageType: "user", prompt });
    return tools.get("ss_sharepoint_search")!.execute("fixture-search", { query: "acta" }, undefined, undefined, ctx);
  } };
}

test("two working folders use the same profile file; a second profile selects only its own site", async t => {
  const { profile, otherProfile, cwd, otherCwd } = await directories(t);
  const a = site("first"), b = site("second");
  await writeFile(join(profile, "sharepoint.json"), JSON.stringify(a));
  await writeFile(join(otherProfile, "sharepoint.json"), JSON.stringify(b));
  for (const [path, work, expected] of [[profile, cwd, a], [profile, otherCwd, a], [otherProfile, cwd, b]] as const) {
    const f = menu(t, path, work);
    await f.run();
    assert.deepEqual(f.browser, [expected]);
    assert.deepEqual(f.warnings, []);
  }
});

test("missing and invalid profile files fail without falling back to the workspace", async t => {
  const { profile, cwd } = await directories(t);
  const f = menu(t, profile, cwd);
  await f.run();
  assert.match(f.warnings[0], /No se encontró sharepoint\.json en el perfil activo/);
  await writeFile(join(profile, "sharepoint.json"), '{ "access_token": "private-fixture" }');
  await f.run();
  assert.match(f.warnings[1], /No se pudo leer sharepoint\.json del perfil activo/);
  assert.doesNotMatch(f.warnings.join("\n"), /private-fixture/);
  assert.deepEqual(f.browser, []);
});

test("editing the active profile configuration invalidates an existing connection before Graph access", async t => {
  const { profile, cwd } = await directories(t);
  const path = join(profile, "sharepoint.json");
  await writeFile(path, JSON.stringify(site("first")));
  const f = menu(t, profile, cwd);
  await f.run();
  await writeFile(path, JSON.stringify(site("second")));
  const reply = await f.search();
  assert.equal(reply.isError, true);
  assert.match(JSON.stringify(reply.content), /La configuración de SharePoint cambió/);
  assert.deepEqual(f.browser, [site("first")]);
});
