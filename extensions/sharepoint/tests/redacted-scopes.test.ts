import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { signIn } from "../client.ts";

const id = "10000000-0000-4000-8000-000000000001";
const config = { tenant_id: id, client_id: id, site_id: `example.sharepoint.com,${id},${id}` };

test("rejected scopes show only known labels and counts, never unknown values or credentials", async () => {
  const login = signIn(config, async url => {
    const redirect = new URL(url.searchParams.get("redirect_uri")!);
    const query = new URLSearchParams({ code: "fixture-code", state: url.searchParams.get("state")! });
    const status = await new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port: redirect.port, path: `/?${query}`, headers: { host: redirect.host }, agent: false },
        res => res.resume().on("end", () => resolve(res.statusCode))).on("error", reject).end();
    });
    assert.equal(status, 200);
  }, AbortSignal.timeout(5_000), async (_url, init) => {
    assert.equal((init?.body as URLSearchParams).get("scope"), "https://graph.microsoft.com/Sites.Selected");
    return Response.json({ scope: "Sites.Selected User.Read openid https://graph.microsoft.com/Files.Read.All user.read https://unknown.example/profile private-fixture-123",
      token_type: "Bearer", access_token: "private-fixture-token", expires_in: 3600 });
  });
  await assert.rejects(login, (error: Error) => {
    assert.doesNotMatch(error.message, /openid/iu);
    assert.match(error.message, /Alcances no admitidos: Files\.Read\.All, User\.Read \(mayúsculas\/minúsculas distintas\), 2 sin identificar\./u);
    assert.doesNotMatch(error.message, /private-fixture|fixture-code|unknown\.example|user\.read/u);
    return true;
  });
});
