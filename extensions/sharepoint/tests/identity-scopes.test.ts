import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { signIn } from "../client.ts";

const id = "10000000-0000-4000-8000-000000000001";
const config = { tenant_id: id, client_id: id, site_id: `example.sharepoint.com,${id},${id}` };
const requested = "https://graph.microsoft.com/Sites.Selected";
const token = "fixture-access-token";

function exchange(scope: string) {
  return signIn(config, async url => {
    assert.equal(url.searchParams.get("scope"), requested);
    const redirect = new URL(url.searchParams.get("redirect_uri")!);
    const query = new URLSearchParams({ code: "fixture-code", state: url.searchParams.get("state")! });
    const status = await new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port: redirect.port, path: `/?${query}`, headers: { host: redirect.host }, agent: false },
        response => response.resume().on("end", () => resolve(response.statusCode))).on("error", reject).end();
    });
    assert.equal(status, 200);
  }, AbortSignal.timeout(5_000), async (url, init) => {
    assert.match(String(url), /\/token$/u);
    assert.equal(init?.method, "POST");
    assert.equal((init?.body as URLSearchParams).get("scope"), requested);
    return Response.json({ scope, token_type: "Bearer", access_token: token, expires_in: 3600, id_token: "fixture-id-token" });
  });
}

test("tolerates returned identity scopes alongside the required site scope without asking for them", async () => {
  const grant = await exchange("Sites.Selected User.Read profile openid email");
  assert.equal(grant.token, token);
  assert.deepEqual(Object.keys(grant).sort(), ["expiresAt", "token"]);
});

test("identity scopes cannot replace Sites.Selected or make other scopes acceptable", async () => {
  await assert.rejects(exchange("User.Read profile openid email"), /falta Sites\.Selected/u);
  await assert.rejects(exchange("Sites.Selected profile openid email offline_access https://graph.microsoft.com/Files.Read.All user.read https://unknown.example/profile private-fixture"),
    (error: Error) => {
      assert.match(error.message, /Alcances no admitidos: offline_access, Files\.Read\.All, User\.Read \(mayúsculas\/minúsculas distintas\), 2 sin identificar\./u);
      assert.doesNotMatch(error.message, /fixture|unknown\.example|user\.read/u);
      return true;
    });
});
