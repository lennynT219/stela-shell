import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { signIn } from "../client.ts";

const config = { tenant_id: "10000000-0000-4000-8000-000000000001", client_id: "10000000-0000-4000-8000-000000000002",
  site_id: "example.sharepoint.com,10000000-0000-4000-8000-000000000003,10000000-0000-4000-8000-000000000004" };
const token = "synthetic-access-token";
const good = { scope: "Sites.Selected", token_type: "Bearer", access_token: token, expires_in: 3600 };

function exchange(overrides: Record<string, unknown>) {
  return signIn(config, async url => {
    const redirect = new URL(url.searchParams.get("redirect_uri")!);
    const query = new URLSearchParams({ code: "synthetic-code", state: url.searchParams.get("state")! });
    const status = await new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port: redirect.port, path: `/?${query}`, headers: { host: redirect.host }, agent: false },
        res => res.resume().on("end", () => resolve(res.statusCode))).on("error", reject).end();
    });
    assert.equal(status, 200);
  }, AbortSignal.timeout(5_000), async () => Response.json({ ...good, ...overrides }));
}

test("token diagnostics distinguish the failing check without returning any response values", async () => {
  for (const [override, expected] of [
    [{ scope: undefined }, /no indicó el alcance delegado/],
    [{ scope: "synthetic-private-scope" }, /falta Sites\.Selected/],
    [{ scope: "Sites.Selected synthetic-private-scope" }, /permisos además de Sites\.Selected/],
    [{ token_type: "synthetic-private-type" }, /tipo Bearer/],
    [{ access_token: "synthetic private invalid token" }, /formato no admitido/],
    [{ expires_in: "synthetic-private-expiry" }, /plazo de validez/],
  ] as const) {
    await assert.rejects(exchange(override), (error: Error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /synthetic/);
      return true;
    });
  }
  for (const scope of ["Sites.Selected", "https://graph.microsoft.com/Sites.Selected"]) {
    assert.equal((await exchange({ scope })).token, token);
  }
});
