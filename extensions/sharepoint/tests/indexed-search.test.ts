import assert from "node:assert/strict";
import { request as http } from "node:http";
import test from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import registerSharePoint from "../index.ts";
import { GRAPH, signIn } from "../client.ts";
import { SiteDocuments } from "../documents.ts";

const id = "10000000-0000-4000-8000-000000000001", host = "example.sharepoint.com";
const config = { tenant_id: id, client_id: id, site_id: `${host},${id},${id}` };
const token = "index-fixture-not-a-secret";
const grant = { token, expiresAt: Date.now() + 60_000, indexed: true as const };
const sitePath = `/v1.0/sites/${config.site_id}`, root = `https://${host}/sites/procedimientos`;
const metadata = { id: "documento", name: "PR-TI-09.txt", webUrl: `${root}/Docs/PR-TI-09.txt`, file: {}, size: 0 };
const scope = `${GRAPH}/Sites.Selected`, expanded = `${scope} ${GRAPH}/Files.Read.All`;
const page = (value: unknown[], next?: string) => Response.json({ value, ...(next ? { "@odata.nextLink": next } : {}) });
const asFetch = (fn: (url: URL, init: RequestInit) => Response) => (async (input, init) => fn(new URL(String(input)), init!)) as typeof fetch;
const timeout = () => AbortSignal.timeout(5_000);

test("expired authorization and throttling are errors, not catalog misses", async () => {
  for (const status of [401, 429]) {
    const seen: string[] = [];
    const docs = new SiteDocuments(config, grant, asFetch(url => {
      seen.push(url.pathname);
      if (url.pathname === sitePath) return Response.json({ id: config.site_id, webUrl: root });
      if (url.pathname === "/v1.0/search/query") return new Response(null, { status });
      return assert.fail("Does not fall back on 401 or 429");
    }));
    await assert.rejects(docs.search("desarrollo software", timeout()), new RegExp(`HTTP ${status}`));
    assert.deepEqual(seen, [sitePath, "/v1.0/search/query"]);
  }
});

function exchange(indexed: boolean, returned: string) {
  const wanted = indexed ? expanded : scope;
  return signIn(config, async authorize => {
    assert.equal(authorize.searchParams.get("scope"), wanted);
    const redirect = new URL(authorize.searchParams.get("redirect_uri")!);
    const qs = new URLSearchParams({ state: authorize.searchParams.get("state")!, code: "synthetic-code" });
    const status = await new Promise((resolve, reject) => http({ hostname: "127.0.0.1", port: redirect.port, path: `/?${qs}`, headers: { host: redirect.host }, agent: false },
      res => res.resume().on("end", () => resolve(res.statusCode))).on("error", reject).end());
    assert.equal(status, 200);
  }, timeout(), asFetch((url, init) => {
    assert.match(url.pathname, /\/token$/u);
    assert.equal((init.body as URLSearchParams).get("scope"), wanted);
    return Response.json({ access_token: token, scope: returned, token_type: "Bearer", expires_in: 3600 });
  }), indexed);
}

test("Microsoft Search menu selection discloses the broader grant before sign-in", async () => {
  const modes: boolean[] = [], prompts: string[] = [];
  let confirmed = false;
  let open!: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
  let shutdown!: () => void;
  const pi = { on(event: string, handler: () => void) { if (event === "session_shutdown") shutdown = handler; },
    registerCommand(_name: string, value: { handler: typeof open }) { open = value.handler; },
    registerTool() {}, getActiveTools: () => ["ss_sharepoint_search", "ss_sharepoint_read"],
  } as unknown as ExtensionAPI;
  const ctx = { mode: "tui", hasUI: true, cwd: "/fixture", sessionManager: { getSessionId: () => "fixture" },
    model: { provider: "fixture", id: "model", api: "test", baseUrl: "http://127.0.0.1:1" },
    isIdle: () => true, isProjectTrusted: () => true, hasPendingMessages: () => false,
    ui: { async confirm(_title: string, message: string) { prompts.push(message); return confirmed; }, notify() {},
      async select(_title: string, choices: string[], { signal }: { signal: AbortSignal }) {
        if (choices.includes("Iniciar sesión con Microsoft Search")) return "Iniciar sesión con Microsoft Search";
        if (!signal.aborted) await new Promise<void>(ok => signal.addEventListener("abort", () => ok(), { once: true }));
      } },
  } as unknown as ExtensionCommandContext;
  registerSharePoint(pi, { env: {}, config: async () => config, async signIn(_config, _browser, _signal, _request, indexed) {
    modes.push(indexed === true); return grant;
  } });
  try {
    await open("", ctx);
    assert.match(prompts[0], /Files\.Read\.All delegado.*todos los archivos visibles para tu cuenta/u);
    assert.deepEqual(modes, []);
    confirmed = true;
    await open("", ctx);
    assert.deepEqual(modes, [true]);
  } finally { shutdown(); }
});

test("only explicit indexed sign-in requests and accepts Files.Read.All; Sites.Selected remains required", async () => {
  assert.equal((await exchange(true, "Sites.Selected Files.Read.All openid")).indexed, true);
  assert.equal((await exchange(true, "Sites.Selected")).indexed, undefined);
  await assert.rejects(exchange(false, "Sites.Selected Files.Read.All"), /Files\.Read\.All/u);
  await assert.rejects(exchange(true, "Files.Read.All"), /falta Sites\.Selected/u);
  await assert.rejects(exchange(true, "Sites.Selected Files.Read.All Sites.Read.All"), /Sites\.Read\.All/u);
});

test("index comes first; only scoped hits in a verified site library become readable references", async () => {
  const seen: string[] = [];
  const hit = (resource: object, summary = "<c0>Desarrollo</c0> o adquisición de software") => ({ resource, summary });
  const docs = new SiteDocuments(config, grant, asFetch((url, init) => {
    seen.push(url.pathname);
    assert.equal(init.redirect, "error");
    if (url.pathname === sitePath) return Response.json({ id: config.site_id, webUrl: root });
    if (url.pathname === "/v1.0/search/query") {
      assert.equal(init.method, "POST");
      const query = JSON.parse(String(init.body)).requests[0];
      assert.equal(query.query.queryString, `"desarrollo" AND "software" AND path:"${root}/"`);
      assert.deepEqual(query.entityTypes, ["driveItem"]);
      return page([{ hitsContainers: [{ moreResultsAvailable: false, hits: [
        hit({ id: "externo", name: "Fuera de sitio", webUrl: `${root}-otro/externo.txt`, parentReference: { driveId: "drive" } }, "no divulgar"),
        hit({ ...metadata, id: "otra-biblioteca", parentReference: { driveId: "externa" } }, "no divulgar"),
        // The real Search response can omit the file facet and return a display title as the name.
        hit({ id: metadata.id, name: "Procedimiento", webUrl: metadata.webUrl, parentReference: { driveId: "drive" } }),
      ] }] }]);
    }
    if (url.pathname === `${sitePath}/drives`) return page([{ id: "drive" }]);
    if (url.pathname === "/v1.0/drives/drive/items/documento") return Response.json(metadata);
    return assert.fail(`Unexpected route: ${url.pathname}`);
  }));
  const result = await docs.search("desarrollo software", timeout());
  assert.equal(result.match, "microsoft_search");
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].name, metadata.name);
  assert.equal(result.files[0].readable, true);
  assert.match(result.files[0].evidence!, /Desarrollo.*adquisición de software/u);
  assert.doesNotMatch(JSON.stringify(result), /no divulgar|externo|otra-biblioteca/);
  assert.deepEqual(seen, [sitePath, "/v1.0/search/query", `${sitePath}/drives`, "/v1.0/drives/drive/items/documento"]);
});

test("index denial falls back and resumes past 1,600 without restarting, finding a metadata title", async () => {
  let indexCalls = 0, pages = 0;
  const children = "/v1.0/drives/drive/root/children";
  const docs = new SiteDocuments(config, grant, asFetch(url => {
    if (url.pathname === sitePath) return Response.json({ id: config.site_id, webUrl: root });
    if (url.pathname === "/v1.0/search/query") { indexCalls++; return new Response(null, { status: 403 }); }
    if (url.pathname === `${sitePath}/drives`) return page([{ id: "drive", name: "Documentos" }]);
    assert.equal(url.pathname, children);
    const n = Number(url.searchParams.get("page") ?? 1);
    assert.equal(n, ++pages);
    if (n === 27) return page([{ ...metadata, description: "Procedimiento de desarrollo o adquisición de software" }]);
    return page(Array.from({ length: 100 }, (_, i) => ({ id: `f-${n}-${i}`, name: `Registro ${i}.txt`, file: {} })), `${GRAPH}${children}?page=${n + 1}`);
  }));
  const first = await docs.search("desarrollo adquisición software", timeout());
  assert.equal(first.status, "partial");
  assert.equal(first.files.length, 0);
  assert.equal("can_continue" in first && first.can_continue, true);
  const last = await docs.search("desarrollo adquisición software", timeout());
  assert.equal(last.files[0].name, metadata.name);
  assert.equal(last.scan_complete, true);
  assert.equal(pages, 27);
  assert.equal(indexCalls, 1);
});

test("no indexed or catalog match falls back to reading a relevant candidate, not unrelated documents", async () => {
  const text = "PROCEDIMIENTO DE DESARROLLO O ADQUISICIÓN DE SOFTWARE", read: string[] = [];
  const file = { ...metadata, size: Buffer.byteLength(text) };
  const docs = new SiteDocuments(config, grant, asFetch(url => {
    if (url.pathname === sitePath) return Response.json({ id: config.site_id, webUrl: root });
    if (url.pathname === "/v1.0/search/query") return page([{ hitsContainers: [{ hits: [] }] }]);
    if (url.pathname === `${sitePath}/drives`) return page([{ id: "denied", name: "Biblioteca restringida" }, { id: "drive", name: "Documentos software" }, { id: "another", name: "Varios" }]);
    if (url.pathname === "/v1.0/drives/denied/root/children") return new Response(null, { status: 403 });
    if (url.pathname === "/v1.0/drives/drive/root/children") return page([file]);
    if (url.pathname === "/v1.0/drives/another/root/children") return page([{ id: "otro", name: "Control.txt", file: {} }]);
    read.push(url.pathname);
    if (url.pathname === "/v1.0/drives/drive/items/documento") return Response.json(file);
    if (url.pathname === "/v1.0/drives/drive/items/documento/content") return new Response(text);
    return assert.fail("Out of scope");
  }));
  const result = await docs.search("desarrollo adquisición software", timeout());
  assert.equal(result.files[0].evidence, text);
  assert.equal(result.scan_complete, false, "A denied library is not exhaustive coverage");
  assert.equal(read.length, 2);
  assert.ok(read.every(path => path.includes("/items/documento")));
});
