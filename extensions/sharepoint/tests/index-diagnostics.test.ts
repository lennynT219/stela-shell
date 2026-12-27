import assert from "node:assert/strict";
import test from "node:test";
import { GRAPH } from "../client.ts";
import { SiteDocuments } from "../documents.ts";

const guid = "10000000-0000-4000-8000-000000000001", host = "example.sharepoint.com";
const config = { tenant_id: guid, client_id: guid, site_id: `${host},${guid},${guid}` };
const grant = { token: "fixture-auth-value", expiresAt: Date.now() + 60_000, indexed: true as const };
const site = `/v1.0/sites/${config.site_id}`, drives = `${site}/drives`, index = "/v1.0/search/query";
const root = `https://${host}/sites/lab`, library = `${root}/Documents`;
const drive = "fixture-drive", code = "DEMO-42";
const siteInfo = () => Response.json({ id: config.site_id, webUrl: root });
const page = (value: unknown[], next?: string) => Response.json({ value, ...(next ? { "@odata.nextLink": next } : {}) });
const reply = (hits: unknown[], flags = {}) => page([{ hitsContainers: [{ hits, ...flags }] }]);
const item = (id: string, more = {}) => ({ id, name: `${id}.pdf`, file: {}, webUrl: `${library}/${id}.pdf`, parentReference: { driveId: drive }, ...more });
const hit = (resource: object) => ({ resource, summary: "fixture-private-excerpt" });
const budget = () => AbortSignal.timeout(5_000);
const emptyReport = { received: 0, verified: 0, discarded: { link_with_query: 0, other_link: 0, other: 0 }, unchecked: 0, more_available: false, incomplete_response: false };

function fixture(respond: (url: URL) => Response) {
  const seen: string[] = [];
  const docs = new SiteDocuments(config, grant, (async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, GRAPH);
    assert.equal(init?.redirect, "error");
    assert.equal(init?.method, url.pathname === index ? "POST" : "GET");
    seen.push(url.pathname);
    return respond(url);
  }) as typeof fetch);
  return { docs, seen };
}

type SearchResult = Awaited<ReturnType<SiteDocuments["search"]>>;
function assertReport(result: SearchResult, report: object) {
  assert.ok("verified_site" in result);
  assert.equal(result.verified_site, root);
  assert.ok("index_report" in result);
  assert.deepEqual(result.index_report, report);
}

test("reports zero index hits only as observed in the scoped response", async () => {
  const { docs, seen } = fixture(url => {
    if (url.pathname === site) return siteInfo();
    if (url.pathname === index) return reply([], { total: 0, moreResultsAvailable: false });
    if (url.pathname === drives) return page([]);
    return assert.fail(`Unexpected request ${url.pathname}`);
  });
  const result = await docs.search(code, budget());
  assertReport(result, emptyReport);
  assert.deepEqual(result.files, []);
  assert.deepEqual(seen, [site, index, drives, drives]);
});

test("counts browser links with query parameters without following or exposing them", async () => {
  const { docs, seen } = fixture(url => {
    if (url.pathname === site) return siteInfo();
    if (url.pathname === index) return reply([
      hit(item("fixture-with-query", { webUrl: `${library}/Forms/AllItems.aspx?id=fixture-private-path&share=fixture-private-query` })),
      hit(item("fixture-without-link", { webUrl: undefined })),
      hit(item("fixture-outside", { webUrl: `${root}-sibling/fixture-outside.pdf` })),
    ]);
    if (url.pathname === drives) return page([]);
    return assert.fail(`Unexpected request ${url.pathname}`);
  });
  const result = await docs.search(code, budget());
  assertReport(result, { ...emptyReport, received: 3, discarded: { link_with_query: 1, other_link: 1, other: 1 } });
  assert.deepEqual(result.files, []);
  assert.doesNotMatch(JSON.stringify(result), /fixture-private|fixture-with-query|fixture-without-link|fixture-outside|Forms|\.aspx/u);
  assert.deepEqual(seen, [site, index, drives, drives]);
});

test("diagnoses a link rejected during metadata verification without changing accepted results", async () => {
  const verified = item("DEMO-42");
  const { docs, seen } = fixture(url => {
    if (url.pathname === site) return siteInfo();
    if (url.pathname === index) return reply([
      hit(item("fixture-no-facet", { file: undefined })), hit(verified), hit(verified),
      hit(item("fixture-invalid-library", { parentReference: { driveId: "not-in-site" } })),
      hit(item("fixture-denied-file", { file: undefined })),
    ]);
    if (url.pathname === drives) return page([{ id: drive }]);
    if (url.pathname === `/v1.0/drives/${drive}/items/fixture-no-facet`) {
      return Response.json(item("fixture-no-facet", { webUrl: `${library}/Forms/AllItems.aspx?id=fixture-private-metadata` }));
    }
    if (url.pathname === `/v1.0/drives/${drive}/items/fixture-denied-file`) return new Response("fixture-private-response", { status: 403 });
    return assert.fail(`Unexpected request ${url.pathname}`);
  });
  const result = await docs.search(code, budget());
  assert.equal(result.match, "microsoft_search");
  assertReport(result, { ...emptyReport, received: 5, verified: 1, discarded: { link_with_query: 1, other_link: 0, other: 3 } });
  assert.deepEqual(result.files.map(({ url, readable }) => [url, readable]), [[verified.webUrl, false]]);
  assert.doesNotMatch(JSON.stringify(result), /fixture-private-metadata|fixture-private-response|fixture-no-facet|not-in-site|fixture-denied-file|fixture-auth-value/u);
  assert.deepEqual(seen, [site, index, drives, `/v1.0/drives/${drive}/items/fixture-no-facet`, `/v1.0/drives/${drive}/items/fixture-denied-file`]);
});

test("does not count a bounded page or uninspected candidates as discarded", async () => {
  const hits = Array.from({ length: 11 }, (_, n) => hit(item(`file-${n}`)));
  const { docs, seen } = fixture(url => {
    if (url.pathname === site) return siteInfo();
    if (url.pathname === index) return reply(hits, { total: 12, moreResultsAvailable: true });
    if (url.pathname === drives) return page([{ id: drive }]);
    return assert.fail(`Unexpected request ${url.pathname}`);
  });
  const result = await docs.search(code, budget());
  assertReport(result, { ...emptyReport, received: 11, verified: 9, unchecked: 2, more_available: true });
  assert.equal(result.files.length, 8);
  assert.equal(result.more_matches, true);
  assert.deepEqual(seen, [site, index, drives]);
});

test("keeps incomplete index evidence distinct from an empty reply on catalog continuation", async () => {
  const child = `/v1.0/drives/${drive}/root/children`;
  let pages = 0;
  const { docs, seen } = fixture(url => {
    if (url.pathname === site) return siteInfo();
    if (url.pathname === index) return page([{ hitsContainers: [{ total: 3, moreResultsAvailable: true }] }]);
    if (url.pathname === drives) return url.searchParams.get("$select") === "id,webUrl" ? page([]) : page([{ id: drive, name: "Documents" }]);
    if (url.pathname === child) {
      pages++;
      return page([], pages < 26 ? `${GRAPH}${child}?page=${pages + 1}` : undefined);
    }
    return assert.fail(`Unexpected request ${url.pathname}`);
  });
  const first = await docs.search(code, budget());
  const last = await docs.search(code, budget());
  assert.ok("can_continue" in first && first.can_continue);
  assert.ok("can_continue" in last && !last.can_continue);
  for (const result of [first, last]) assertReport(result, { ...emptyReport, more_available: true, incomplete_response: true });
  assert.equal(pages, 26);
  assert.deepEqual(seen.filter(path => path !== child), [site, index, drives, drives]);
});

test("shows only a verified site and does not describe a timeout as zero hits", async () => {
  for (const timeout of [false, true]) {
    const { docs, seen } = fixture(url => {
      if (url.pathname === site) return timeout ? siteInfo() : Response.json({ id: "fixture-private-id", webUrl: `${root}/fixture-private-path` });
      if (url.pathname === index && timeout) throw new DOMException("fixture-private-message", "TimeoutError");
      if (url.pathname === drives) return page([]);
      return assert.fail(`Unexpected request ${url.pathname}`);
    });
    const result = await docs.search(code, budget());
    assert.equal("verified_site" in result ? result.verified_site : undefined, timeout ? root : undefined);
    assert.equal("index_report" in result, false);
    assert.deepEqual("index_issue" in result && result.index_issue, timeout ? { stage: "index_query", reason: "timeout" } :
      { stage: "site_verification", reason: "unverified_scope" });
    assert.doesNotMatch(JSON.stringify(result), /fixture-private/u);
    assert.deepEqual(seen, timeout ? [site, index, drives, drives] : [site, drives, drives]);
  }
});
