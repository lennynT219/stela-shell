import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerSharePoint from "../index.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const BROWSE = "ss_sharepoint_browse", READ = "ss_sharepoint_read", SEARCH = "ss_sharepoint_search";

test("Pi SDK: read-only connection enables browsing on demand, then cites one selected file", { skip: !cli, timeout: 20_000 }, async () => {
  const entry = resolve(cli!);
  const sdk = await import(pathToFileURL(join(dirname(entry), "index.js")).href);
  let createStream: (() => { push(value: unknown): void; end(): void }) | undefined;
  for (const base of createRequire(entry).resolve.paths("@earendil-works/pi-ai") ?? []) {
    const path = join(base, "@earendil-works", "pi-ai", "dist", "index.js");
    try { createStream = (await import(pathToFileURL(path).href)).createAssistantMessageEventStream; break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND" || !(error as Error).message.includes(path)) throw error;
    }
  }
  assert.ok(createStream, "Cannot resolve the installed Pi provider stream");
  const dir = await mkdtemp(join(tmpdir(), "ss-sharepoint-connector-"));
  const provider = "ss-connector-fixture", key = "10000000-0000-4000-8000-000000000001";
  const host = "example.sharepoint.com", config = { tenant_id: key, client_id: key, site_id: `${host},${key},${key}` };
  const graphSite = `/v1.0/sites/${config.site_id}`, root = `https://${host}/sites/demo`, drive = "fixture-library", item = "fixture-item";
  const fileLink = `${root}/Docs/Nov/Acuerdo.txt`, excerpt = "Vigencia: 10 de marzo de 2026.";
  const file = { id: item, file: {}, webUrl: fileLink, name: "Acuerdo.txt", size: Buffer.byteLength(excerpt), parentReference: { driveId: drive } };
  const token = "private-fixture-credential";
  const actions: string[] = [], errors: unknown[] = [], notices: string[] = [];
  const choices = ["Iniciar sesión con Microsoft", "Habilitar exploración en este chat", "Cerrar sesión"];
  let step = 0, session;
  const factory = (pi: ExtensionAPI) => {
    registerSharePoint(pi, { env: {}, config: async () => config, async signIn(_config, _open, _signal, _request, indexed) {
      assert.equal(indexed, false);
      return { token, expiresAt: Date.now() + 60_000 };
    }, request: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.equal(init?.method, "GET");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${token}`);
      actions.push(url.pathname);
      const page = (value: unknown[]) => Response.json({ value });
      if (url.pathname === graphSite) return Response.json({ id: config.site_id, webUrl: root, displayName: "Sitio de prueba" });
      if (url.pathname === `${graphSite}/drives`) return page([{ id: drive, name: "Documentos", webUrl: `${root}/Docs` }]);
      if (url.pathname === `/v1.0/drives/${drive}/root/children`) {
        return page([{ id: "folder", name: "Nov", folder: {}, webUrl: `${root}/Docs/Nov`, parentReference: { driveId: drive } }]);
      }
      if (url.pathname === `/v1.0/drives/${drive}/items/folder/children`) return page([file]);
      if (url.pathname === `/v1.0/drives/${drive}/items/${item}`) return Response.json(file);
      if (url.pathname === `/v1.0/drives/${drive}/items/${item}/content`) return new Response(excerpt);
      return assert.fail("Unexpected Graph request in the connector fixture");
    } });
    pi.registerProvider(provider, { baseUrl: "http://127.0.0.1:1/unused", api: "ss-fixture-connector-api", apiKey: "fixture",
      models: [{ id: "local", name: "Local", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 16_000, maxTokens: 1000 }],
      streamSimple(model, context) {
        const stream = createStream!(), last = context.messages.findLast(m => m.role === "toolResult");
        const sequence = ++step;
        const tool = (name: string, args: object) => ({ type: "toolCall", name, id: `fixture-${sequence}`, arguments: args });
        let payload: any;
        if (last) {
          assert.equal(last.isError, false);
          assert.equal(last.content[0]?.type, "text");
          payload = JSON.parse(last.content[0]?.type === "text" ? last.content[0].text : "");
        }
        const content = sequence === 1 ? [tool(BROWSE, {})] : sequence <= 4 ? [tool(BROWSE, { ref: payload.items[0].ref })] :
          sequence === 5 ? [tool(READ, { ref: payload.items[0].ref })] : [{ type: "text", text: `${payload.excerpt} [Fuente](${payload.url})` }];
        const reason = sequence < 6 ? "toolUse" : "stop";
        const message = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: reason,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
        queueMicrotask(() => { stream.push({ type: "start", partial: message }); stream.push({ type: "done", reason, message }); stream.end(); });
        return stream as never;
      },
    });
  };
  try {
    const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    settingsManager.setProjectTrusted(true);
    const loader = new sdk.DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true,
      noPromptTemplates: true, noContextFiles: true, extensionFactories: [factory] });
    await loader.reload();
    const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json") });
    ({ session } = await sdk.createAgentSession({ cwd: dir, agentDir: dir, modelRuntime, settingsManager, resourceLoader: loader,
      sessionManager: sdk.SessionManager.inMemory(dir), noTools: "builtin" }));
    await session.bindExtensions({ mode: "tui", onError: (error: unknown) => errors.push(error), uiContext: {
      async select(_title: string, options: string[], { signal }: { signal: AbortSignal }) {
        if (options[0] !== "Cancelar") { const next = choices.shift()!; assert.ok(options.includes(next)); return next; }
        if (!signal.aborted) await new Promise<void>(ok => signal.addEventListener("abort", () => ok(), { once: true }));
      },
      async confirm(_title: string, text: string) { assert.match(text, /ss-connector-fixture.*historial/); return true; },
      notify(text: string) { notices.push(text); },
    } });
    const model = (await modelRuntime.getAvailable(provider)).find((value: { id: string }) => value.id === "local");
    assert.ok(model);
    await session.setModel(model);
    assert.deepEqual(session.getActiveToolNames(), []);
    await session.prompt("/ss-sharepoint");
    assert.deepEqual(session.getActiveToolNames().sort(), [READ, SEARCH]);
    await session.prompt("/ss-sharepoint");
    assert.deepEqual(session.getActiveToolNames().sort(), [BROWSE, READ, SEARCH]);
    assert.deepEqual(actions, []);
    await session.prompt("Explora el sitio y cita el texto del acuerdo en la carpeta de noviembre.", { source: "interactive" });
    assert.equal(session.getLastAssistantText(), `${excerpt} [Fuente](${fileLink})`);
    assert.deepEqual(actions, [graphSite, `${graphSite}/drives`, `/v1.0/drives/${drive}/root/children`, `/v1.0/drives/${drive}/items/folder/children`,
      `/v1.0/drives/${drive}/items/${item}`, `/v1.0/drives/${drive}/items/${item}/content`]);
    assert.doesNotMatch(JSON.stringify(session.messages), /private-fixture-credential|fixture-library|fixture-item|graph\.microsoft/u);
    await session.prompt("/ss-sharepoint");
    assert.match(notices.at(-1)!, /Sesión local cerrada/);
    assert.deepEqual(errors, []);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
