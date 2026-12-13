import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request as http } from "node:http";
import test from "node:test";
import { listLibraries, parseConfig, signIn } from "../client.ts";
import extension from "../index.ts";

const scope = "https://graph.microsoft.com/Sites.Selected";
const config = {
  tenant_id: "10000000-0000-4000-8000-000000000001", client_id: "10000000-0000-4000-8000-000000000002",
  site_id: "example.sharepoint.com,10000000-0000-4000-8000-000000000003,10000000-0000-4000-8000-000000000004",
};
const token = "fixture-access-token", code = "fixture-code";
const grant = () => ({ token, expiresAt: Date.now() + 60_000 });
const auth = new URL(`https://login.microsoftonline.com/${config.tenant_id}/oauth2/v2.0/authorize`);
const signal = () => AbortSignal.timeout(5_000);
const stub = (fn: (url: string, init: RequestInit) => Response) => (async (input, init) => fn(String(input), init ?? {})) as typeof fetch;

function callback(uri: URL, params: URLSearchParams, host = uri.host): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http({ hostname: "127.0.0.1", port: uri.port, path: `/?${params}`, headers: { host }, agent: false }, res => {
      res.on("error", reject).resume().on("end", () => resolve(res.statusCode!));
    });
    req.on("error", reject).setTimeout(2_000, () => req.destroy(new Error("Callback timeout"))).end();
  });
}

test("config accepts only site and application identifiers, including Windows UTF-8 BOM", () => {
  assert.deepEqual(parseConfig(`\uFEFF${JSON.stringify(config)}`), config);
  for (const invalid of [{ ...config, client_secret: "fixture" }, { ...config, tenant_id: "common" },
    { ...config, client_id: null }, { ...config, site_id: config.site_id.replace(".sharepoint.com", ".example.com") }]) {
    assert.throws(() => parseConfig(JSON.stringify(invalid)));
  }
});

test("real loopback + S256 accepts a matching single callback and exchanges only the delegated scope", async () => {
  let challenge = "", state = "", redirect!: URL;
  const result = await signIn(config, async url => {
    assert.equal(url.origin + url.pathname, auth.href);
    assert.equal(url.searchParams.get("client_id"), config.client_id);
    assert.equal(url.searchParams.get("scope"), scope);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("response_type"), "code");
    challenge = url.searchParams.get("code_challenge")!;
    state = url.searchParams.get("state")!;
    redirect = new URL(url.searchParams.get("redirect_uri")!);
    assert.equal(redirect.hostname, "localhost");
    assert.equal(redirect.pathname, "/");
    assert.ok(redirect.port);
    assert.equal(await callback(redirect, new URLSearchParams({ code, state }), "other.invalid"), 404);
    assert.equal(await callback(redirect, new URLSearchParams({ code, state: `${state}x` })), 400);
    assert.equal(await callback(redirect, new URLSearchParams([["code", code], ["state", state], ["state", state]])), 400);
    assert.equal(await callback(redirect, new URLSearchParams({ code, state })), 200);
    assert.equal(await callback(redirect, new URLSearchParams({ code, state })), 404);
  }, signal(), stub((url, init) => {
    assert.equal(url, auth.href.replace(/authorize$/u, "token"));
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "POST");
    const body = init.body as URLSearchParams;
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("client_id"), config.client_id);
    assert.equal(body.get("code"), code);
    assert.equal(body.get("redirect_uri"), redirect.href);
    assert.equal(body.get("scope"), scope);
    assert.deepEqual([...body.keys()].sort(), ["client_id", "code", "code_verifier", "grant_type", "redirect_uri", "scope"]);
    assert.equal(createHash("sha256").update(body.get("code_verifier")!).digest("base64url"), challenge);
    assert.notEqual(body.get("code_verifier"), state);
    return Response.json({ access_token: token, scope: "Sites.Selected", expires_in: 3600, token_type: "Bearer", refresh_token: "discard" });
  }));
  assert.equal(result.token, token);
  assert.deepEqual(Object.keys(result).sort(), ["expiresAt", "token"]);
  assert.ok(result.expiresAt > Date.now());
  await assert.rejects(() => callback(redirect, new URLSearchParams({ code, state })), { code: "ECONNREFUSED" });
});

test("denied or cancelled callback does not exchange code; broader token is rejected", async () => {
  const never = stub(() => assert.fail("No token request expected"));
  await assert.rejects(signIn(config, async url => {
    await callback(new URL(url.searchParams.get("redirect_uri")!), new URLSearchParams({ error: "access_denied", state: url.searchParams.get("state")! }));
  }, signal(), never), /no completó la autorización/u);
  const stop = new AbortController();
  let redirect!: URL;
  await assert.rejects(signIn(config, async url => {
    redirect = new URL(url.searchParams.get("redirect_uri")!);
    stop.abort();
  }, stop.signal, never), { name: "AbortError" });
  await assert.rejects(() => callback(redirect, new URLSearchParams()), { code: "ECONNREFUSED" });
  await assert.rejects(signIn(config, async url => {
    await callback(new URL(url.searchParams.get("redirect_uri")!), new URLSearchParams({ code, state: url.searchParams.get("state")! }));
  }, signal(), stub(() => Response.json({ access_token: token, scope: "Sites.Selected Files.Read.All", expires_in: 3600, token_type: "Bearer" }))), /alcance delegado esperado/u);
});

test("lists successive pages only for the configured site and returns display names only", async () => {
  const root = `https://graph.microsoft.com/v1.0/sites/${config.site_id}/drives`;
  const next = root.replaceAll(",", "%2C") + "?$skiptoken=fixture";
  let calls = 0;
  const names = await listLibraries(config, grant(), signal(), stub((url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${token}`);
    if (++calls === 1) {
      assert.equal(new URL(url).origin + new URL(url).pathname, root);
      assert.equal(new URL(url).searchParams.get("$select"), "name");
      return Response.json({ value: [{ name: "Publicaciones", webUrl: "never shown" }], "@odata.nextLink": next });
    }
    assert.equal(url, next);
    return Response.json({ value: [{ name: "Documentación\n\u001b" }] });
  }));
  assert.deepEqual(names, ["Publicaciones", "Documentación"]);
  assert.equal(calls, 2);
});

test("does not follow another destination, change site, reattempt denial, or use an expired token", async () => {
  let calls = 0;
  for (const next of ["https://graph.microsoft.com.evil.example/v1.0/sites/x/drives", "https://graph.microsoft.com/v1.0/sites/x/drives"]) {
    await assert.rejects(listLibraries(config, grant(), signal(), stub(() => {
      calls++;
      return Response.json({ value: [], "@odata.nextLink": next });
    })), /paginación inesperada/u);
  }
  await assert.rejects(listLibraries(config, grant(), signal(), stub(() => {
    calls++;
    return new Response("private provider diagnostic", { status: 403 });
  })), error => (error as Error).message.includes("HTTP 403") && !(error as Error).message.includes("private"));
  await assert.rejects(listLibraries(config, { token, expiresAt: 0 }, signal(), stub(() => assert.fail())), /expiró/u);
  assert.equal(calls, 3);
});

test("extension registers only three commands and declines RPC before reading config or showing UI", async () => {
  type Handler = (args: string, ctx: unknown) => Promise<void>;
  const commands = new Map<string, Handler>();
  extension({ on() {}, registerCommand(name: string, value: {handler: Handler}) { commands.set(name, value.handler); } } as never);
  assert.deepEqual([...commands.keys()], ["ss-sharepoint-login", "ss-sharepoint-drives", "ss-sharepoint-logout"]);
  for (const handler of commands.values()) await handler("", { hasUI: true, mode: "rpc", get cwd() { assert.fail("RPC should not read config"); } });
});
