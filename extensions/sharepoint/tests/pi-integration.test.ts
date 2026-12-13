import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { request as http } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { signIn } from "../client.ts";
import registerSharePoint from "../index.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;

test("Pi SDK: menu login opens scoped search and read in a human chat, without keeping credentials in the transcript",
  { skip: !cli, timeout: 20_000 }, async () => {
    const entry = resolve(cli!);
    const { createAgentSession, DefaultResourceLoader, SettingsManager, SessionManager, ModelRuntime } =
      await import(pathToFileURL(join(dirname(entry), "index.js")).href);
    let createStream: (() => { push(value: unknown): void; end(): void }) | undefined;
    for (const base of createRequire(entry).resolve.paths("@earendil-works/pi-ai") ?? []) {
      const module = pathToFileURL(join(base, "@earendil-works", "pi-ai", "dist", "index.js")).href;
      try { createStream = (await import(module)).createAssistantMessageEventStream; break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND" || !(error as Error).message.includes(join(base, "@earendil-works", "pi-ai", "dist", "index.js"))) throw error;
      }
    }
    assert.ok(createStream, "Cannot resolve the Pi distribution's ESM provider stream");
    const provider = "ss-sharepoint-fixture", graph = "https://graph.microsoft.com", auth = "https://login.microsoftonline.com";
    const key = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
    const config = { tenant_id: key(1), client_id: key(2), site_id: `example.sharepoint.com,${key(3)},${key(4)}` };
    const fact = "El comité aprobó una reunión el jueves.", file = { id: "file", name: "Acta académica.txt", size: Buffer.byteLength(fact), file: {} };
    const token = "sdk-fixture-token", code = "sdk-fixture-code", actions: string[] = [], notices: string[] = [], errors: unknown[] = [];
    const choices = ["Iniciar sesión con Microsoft", "Cerrar sesión"];
    let challenge: string | null = "", requests = 0;
    const fakeBrowser = async (u: URL) => {
      actions.push("browser"); assert.equal(u.origin, auth); assert.equal(u.searchParams.get("code_challenge_method"), "S256");
      challenge = u.searchParams.get("code_challenge");
      const uri = new URL(u.searchParams.get("redirect_uri")!);
      assert.equal(uri.hostname, "localhost");
      const qp = new URLSearchParams({ state: u.searchParams.get("state")!, code });
      const status = await new Promise((ok, no) => {
        http({ hostname: "127.0.0.1", port: uri.port, path: `/?${qp}`, headers: { host: uri.host }, agent: false }, res => {
          res.resume().on("end", () => ok(res.statusCode));
        }).on("error", no).setTimeout(3_000, function () { this.destroy(new Error("Loopback fixture timeout")); }).end();
      });
      assert.equal(status, 200); actions.push("callback");
    };
    const transport = (async (input, raw) => {
      const u = new URL(String(input)), init = raw!;
      if (u.origin === auth && u.pathname === `/${config.tenant_id}/oauth2/v2.0/token`) {
        const body = init.body as URLSearchParams;
        assert.equal(body.get("scope"), `${graph}/Sites.Selected`);
        assert.equal(body.get("code"), code);
        assert.equal(createHash("sha256").update(body.get("code_verifier")!).digest("base64url"), challenge);
        actions.push("token"); return Response.json({ access_token: token, expires_in: 3600, scope: "Sites.Selected", token_type: "Bearer" });
      }
      assert.equal(u.origin, graph); assert.equal(init.method, "GET");
      assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${token}`);
      if (u.pathname === `/v1.0/sites/${config.site_id}/drives`) { actions.push("drives"); return Response.json({ value: [{ id: "drive", name: "Documentos" }] }); }
      if (u.pathname === "/v1.0/drives/drive/root/children") { actions.push("children"); return Response.json({ value: [file] }); }
      if (u.pathname === "/v1.0/drives/drive/items/file") { actions.push("metadata"); return Response.json(file); }
      if (u.pathname === "/v1.0/drives/drive/items/file/content") { actions.push("content"); return new Response(fact); }
      return assert.fail("Unexpected Graph fixture route");
    }) as typeof fetch;
    const factory = (pi: ExtensionAPI) => {
      registerSharePoint(pi, { env: {}, config: async () => config, signIn: (c, _open, signal, fetch) => signIn(c, fakeBrowser, signal, fetch), request: transport });
      pi.registerProvider(provider, { baseUrl: "http://127.0.0.1:1/unused", api: "sharepoint-fixture-api", apiKey: "fixture-no-key",
        models: [{ id: "local", name: "Local", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 16000, maxTokens: 1000 }],
        streamSimple(model, context) {
          const stream = createStream!();
          const content: unknown[] = [];
          let reason = "toolUse";
          const last = context.messages.findLast(m => m.role === "toolResult");
          const payload = last?.content[0]?.type === "text" ? last.content[0].text : "";
          if (++requests === 1) content.push({ type: "toolCall", id: "search-fixture", name: "ss_sharepoint_search", arguments: { query: "acta academica" } });
          else if (requests === 2 && last && !last.isError) content.push({ type: "toolCall", id: "read-fixture", name: "ss_sharepoint_read", arguments: { ref: JSON.parse(payload).files[0].ref } });
          else { reason = "stop"; content.push({ type: "text", text: last && !last.isError ? JSON.parse(payload).excerpt : `Bloqueado: ${payload}` }); }
          const message = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: reason,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
          queueMicrotask(() => { stream.push({ type: "start", partial: message }); stream.push({ type: "done", reason, message }); stream.end(); });
          return stream as never;
        },
      });
    };
    const root = await mkdtemp(join(tmpdir(), "ss-sharepoint-sdk-"));
    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    settingsManager.setProjectTrusted(true);
    let session;
    try {
      const resourceLoader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true,
        noPromptTemplates: true, noContextFiles: true, extensionFactories: [factory] });
      await resourceLoader.reload();
      const modelRuntime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: join(root, "models.json") });
      ({ session } = await createAgentSession({ cwd: root, agentDir: root, modelRuntime, settingsManager, resourceLoader,
        sessionManager: SessionManager.inMemory(root), noTools: "builtin" }));
      await session.bindExtensions({ mode: "tui", onError: (error: unknown) => errors.push(error), uiContext: {
        async select(_title: string, options: string[], { signal }: { signal: AbortSignal }) {
          if (options[0] !== "Cancelar") return choices.shift();
          if (!signal.aborted) await new Promise<void>(ok => signal.addEventListener("abort", () => ok(), { once: true }));
        },
        async confirm(_title: string, body: string) { assert.match(body, /ss-sharepoint-fixture.*historial/); return true; },
        notify(info: string) { notices.push(info); },
      } });
      const models = await modelRuntime.getAvailable(provider);
      const model = models.find((value: { id: string }) => value.id === "local");
      assert.ok(model, "The fixture provider was not registered in Pi");
      await session.setModel(model);
      assert.deepEqual(session.getActiveToolNames(), []);
      await session.prompt("/ss-sharepoint");
      assert.deepEqual(actions, ["browser", "callback", "token"], JSON.stringify({ notes: notices, errors }));
      assert.equal(session.messages.filter((m: { role: string }) => m.role === "user").length, 0);
      assert.deepEqual(session.getActiveToolNames().sort(), ["ss_sharepoint_read", "ss_sharepoint_search"]);
      await session.prompt("Busca el acta académica y resume el acuerdo.", { source: "interactive" });
      assert.equal(session.getLastAssistantText(), fact);
      assert.deepEqual(actions, ["browser", "callback", "token", "drives", "children", "metadata", "content"]);
      assert.doesNotMatch(JSON.stringify(session.messages), /sdk-fixture-token|sdk-fixture-code/);
      await session.prompt("/ss-sharepoint");
      assert.match(notices.at(-1)!, /Sesión local cerrada/);
      assert.deepEqual(errors, []);
    } finally {
      session?.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
