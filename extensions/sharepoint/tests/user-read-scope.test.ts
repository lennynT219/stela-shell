import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { signIn, type Config } from "../client.ts";

const config: Config = {
  tenant_id: "10000000-0000-4000-8000-000000000001",
  client_id: "10000000-0000-4000-8000-000000000002",
  site_id: "example.sharepoint.com,10000000-0000-4000-8000-000000000003,10000000-0000-4000-8000-000000000004",
};
const requestedScope = "https://graph.microsoft.com/Sites.Selected";
const token = "synthetic-access-token";

function exchange(scope: string) {
  return signIn(config, async url => {
    assert.match(url.pathname, /\/authorize$/u);
    assert.equal(url.searchParams.get("scope"), requestedScope);
    const redirect = new URL(url.searchParams.get("redirect_uri")!);
    const query = new URLSearchParams({ code: "synthetic-code", state: url.searchParams.get("state")! });
    const status = await new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port: redirect.port, path: `/?${query}`, headers: { host: redirect.host }, agent: false },
        res => res.resume().on("end", () => resolve(res.statusCode))).on("error", reject).end();
    });
    assert.equal(status, 200);
  }, AbortSignal.timeout(5_000), async (url, init) => {
    assert.match(String(url), /\/token$/u);
    assert.equal(init?.method, "POST");
    assert.equal((init?.body as URLSearchParams).get("scope"), requestedScope);
    return Response.json({ scope, token_type: "Bearer", access_token: token, expires_in: 3600 });
  });
}

test("accepts User.Read only as an existing companion to Sites.Selected, without requesting it", async () => {
  for (const scopes of ["Sites.Selected User.Read", `https://graph.microsoft.com/User.Read ${requestedScope}`]) {
    const grant = await exchange(scopes);
    assert.equal(grant.token, token);
    assert.deepEqual(Object.keys(grant).sort(), ["expiresAt", "token"]);
  }
});

test("User.Read does not replace Sites.Selected or allow other scopes or resources", async () => {
  await assert.rejects(exchange("User.Read"), /falta Sites\.Selected/u);
  for (const scope of ["Files.Read.All", "https://example.invalid/User.Read"]) {
    await assert.rejects(exchange(`Sites.Selected User.Read ${scope}`), /alcance delegado esperado/u);
  }
});
