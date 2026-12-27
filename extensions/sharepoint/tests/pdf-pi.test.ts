import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import register from "../index.ts";
import { samplePdf } from "./fixtures/sample-pdf.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const skip = !cli || !process.allowedNodeEnvironmentFlags.has("--allow-net");

test("Pi SDK: one search and two bounded PDF reads cite the last page of the same revision", { skip, timeout: 25000 }, async () => {
  const entry = resolve(cli!);
  const sdk = await import(pathToFileURL(join(dirname(entry), "index.js")).href);
  let streamFactory;
  for (const base of createRequire(entry).resolve.paths("@earendil-works/pi-ai") ?? []) {
    const path = join(base, "@earendil-works", "pi-ai", "dist", "index.js");
    try { streamFactory = (await import(pathToFileURL(path).href)).createAssistantMessageEventStream; break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND" || !(error as Error).message.includes(path)) throw error;
    }
  }
  assert.ok(streamFactory);
  const dir = await mkdtemp(join(tmpdir(), "ss-pdf-sdk-"));
  const root = "https://example.sharepoint.com/sites/demo", id = "10000000-0000-4000-8000-000000000001";
  const config = { tenant_id: id, client_id: id, site_id: `example.sharepoint.com,${id},${id}` };
  const site = `/v1.0/sites/${config.site_id}`, meta = "/v1.0/drives/docs/items/doc";
  const pdf = samplePdf([...Array(12).fill("Inicio del expediente."), "Última aprobación."]);
  const file = { id: "doc", name: "Informe.pdf", webUrl: `${root}/Docs/Informe.pdf`, size: pdf.length,
    file: { mimeType: "application/pdf" }, eTag: "internal-version", parentReference: { driveId: "docs" } };
  const calls: string[] = [], errors: unknown[] = [];
  let session, step = 0, ref: string;
  const factory = (pi: ExtensionAPI) => {
    register(pi, { env: {}, config: async () => config,
      signIn: async () => ({ token: "internal-token", expiresAt: Date.now() + 60000, indexed: true }),
      request: async raw => {
        const url = new URL(String(raw));
        assert.equal(url.origin, "https://graph.microsoft.com");
        const p = url.pathname;
        calls.push(p);
        if (p === site) return Response.json({ id: config.site_id, webUrl: root });
        if (p === `${site}/drives`) return Response.json({ value: [{ id: "docs" }] });
        if (p === "/v1.0/search/query") return Response.json({ value: [{ hitsContainers: [{ hits: [{ resource: file }] }] }] });
        if (p === meta) return Response.json(file);
        if (p === `${meta}/content`) return new Response(pdf);
        return assert.fail("Unexpected call");
      } });
    pi.registerProvider("test-pdf", { api: "test-pdf-api", baseUrl: "http://127.0.0.1:1/unused", apiKey: "fixture",
      models: [{ id: "test", name: "Local", reasoning: false, input: ["text"], contextWindow: 32000, maxTokens: 1000,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
      streamSimple(model, ctx) {
        const stream = streamFactory(), n = ++step, last = ctx.messages.findLast(x => x.role === "toolResult");
        const data = last?.content[0].type === "text" ? JSON.parse(last.content[0].text) : null;
        if (n === 2) { assert.equal(data.files[0].readable, true); ref = data.files[0].ref; }
        if (n === 3) { assert.equal(data.pages.length, 12); assert.ok(data.next_cursor); }
        if (n === 4) { assert.equal(data.pages[0].page, 13); assert.equal(data.truncated, false); assert.equal(data.continued, true); }
        const reason = n < 4 ? "toolUse" : "stop";
        const content = n < 4 ? [{ type: "toolCall", id: `step-${n}`, name: n === 1 ? "ss_sharepoint_search" : "ss_sharepoint_read",
          arguments: n === 1 ? { query: "Informe", mode: "filename", types: ["pdf"] } : n === 2 ? { ref } : { ref, cursor: data.next_cursor } }] :
          [{ type: "text", text: `${data.pages[0].text} (p. ${data.pages[0].page}) ${data.url}` }];
        const message = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: reason,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
        queueMicrotask(() => { stream.push({ type: "start", partial: message }); stream.push({ type: "done", reason, message }); stream.end(); });
        return stream;
      } });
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
    await session.bindExtensions({ mode: "tui", onError: (e: unknown) => errors.push(e), uiContext: {
      async select(_title: string, opts: string[], { signal }: { signal: AbortSignal }) {
        if (opts[0] !== "Cancelar") return "Iniciar sesión con Microsoft Search";
        if (!signal.aborted) await new Promise<void>(ok => signal.addEventListener("abort", () => ok(), { once: true }));
      }, async confirm() { return true; }, notify() {},
    } });
    await session.setModel((await modelRuntime.getAvailable("test-pdf")).find((m: { id: string }) => m.id === "test"));
    await session.prompt("/ss-sharepoint");
    await session.prompt("Busca Informe.pdf y cita la última página.", { source: "interactive" });
    assert.deepEqual(errors, []);
    assert.equal(session.getLastAssistantText(), `Última aprobación. (p. 13) ${file.webUrl}`);
    assert.deepEqual(calls, [site, "/v1.0/search/query", `${site}/drives`, meta, meta, `${meta}/content`, meta, meta, `${meta}/content`, meta]);
    assert.doesNotMatch(JSON.stringify(session.messages), /internal-token|internal-version/u);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
