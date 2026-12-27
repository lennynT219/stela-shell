import assert from "node:assert/strict";
import test from "node:test";
import { GRAPH } from "../client.ts";
import { SiteDocuments } from "../documents.ts";

const guid = "10000000-0000-4000-8000-000000000001", host = "example.sharepoint.com";
const config = { tenant_id: guid, client_id: guid, site_id: `${host},${guid},${guid}` };
const grant = { token: "synthetic-private-grant", expiresAt: Date.now() + 60_000, indexed: true as const };
const site = `/v1.0/sites/${config.site_id}`, drives = `${site}/drives`, index = "/v1.0/search/query";
const root = `https://${host}/sites/demo`, library = `${root}/Documents`, drive = "fixture-drive";
const page = (value: unknown[], next?: string) => Response.json({ value, ...(next ? { "@odata.nextLink": next } : {}) });
const indexReply = (...resources: object[]) => page([{ hitsContainers: [{ hits: resources.map(resource => ({ resource })) }] }]);
const file = (id: string, webUrl: unknown) => ({ id, name: `${id}.pdf`, webUrl, file: {}, parentReference: { driveId: drive } });
const budget = () => AbortSignal.timeout(5_000);

function fixture(respond: (url: URL) => Response) {
  const seen: string[] = [];
  const docs = new SiteDocuments(config, grant, (async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, GRAPH);
    assert.equal(init?.redirect, "error");
    seen.push(url.pathname);
    if (url.pathname === site) return Response.json({ id: config.site_id, webUrl: root });
    return respond(url);
  }) as typeof fetch);
  return { docs, seen };
}

test("reports one fixed reason for each rejected index link without exposing values or adding requests", async () => {
  const values = [
    undefined, null, "",
    42, `http://${host}/synthetic-private-document`, "https://",
    `${library}/${"a".repeat(600)}.pdf`, `${library}/${"b".repeat(16_400)}.pdf`,
    "https://other.example.com/synthetic-private-document.pdf",
    `https://synthetic-private-user:synthetic-private-password@${host}/sites/demo/Document.pdf`,
    `${library}/Document.pdf#synthetic-private-fragment`,
    `${library}/Forms/AllItems.aspx?id=synthetic-private-query`,
    `https://${host}/sites/elsewhere/Forms/AllItems.aspx?id=synthetic-private-query`,
    `${root}/:b:/r/synthetic-private-document.pdf`,
    `${root}/_layouts/15/synthetic-private-document.aspx`,
    `${root}-other/Documents/synthetic-private-document.pdf`,
  ];
  const { docs, seen } = fixture(url => {
    if (url.pathname === index) return indexReply(...values.map((value, n) => file(`synthetic-private-item-${n}`, value)));
    if (url.pathname === drives) return page([]);
    return assert.fail("A rejected link must not trigger a metadata lookup or a download");
  });
  const result = await docs.search("DEMO-42", budget());
  assert.deepEqual(result.index_link_rejections, {
    missing_url: 3, invalid_format: 3, url_too_long: 2, origin_mismatch: 1, credentials_present: 1, fragment_present: 1,
    query_parameters: 2, sharing_path: 1, system_path: 1, unverified_site_path: 1,
  });
  assert.equal(result.index_report?.received, values.length);
  assert.deepEqual(result.index_report?.discarded, { link_with_query: 1, other_link: 14, other: 1 });
  assert.deepEqual(result.files, []);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private|other\.example\.com|AllItems\.aspx/u);
  assert.deepEqual(seen, [site, index, drives, drives]);
});

test("also reports link failures during existing metadata checks, preserving a verified PDF", async () => {
  const meta = `/v1.0/drives/${drive}/items`, link = `${library}/DEMO-42.pdf`;
  const { docs, seen } = fixture(url => {
    if (url.pathname === index) return indexReply(file("DEMO-42", link),
      { ...file("synthetic-private-first", `${library}/Before.pdf`), file: undefined },
      { ...file("synthetic-private-second", `${library}/Before-2.pdf`), file: undefined });
    if (url.pathname === drives) return page([{ id: drive }]);
    if (url.pathname === `${meta}/synthetic-private-first`) return Response.json(file("synthetic-private-first", undefined));
    if (url.pathname === `${meta}/synthetic-private-second`) {
      return Response.json(file("synthetic-private-second", `${root}/_api/synthetic-private-path`));
    }
    return assert.fail("Only existing verification calls are allowed");
  });
  const result = await docs.search("DEMO-42", budget());
  assert.equal(result.match, "microsoft_search");
  assert.deepEqual(result.index_link_rejections, { missing_url: 1, system_path: 1 });
  assert.equal(result.index_report?.verified, 1);
  assert.deepEqual(result.files.map(({ name, url, readable }) => ({ name, url, readable })), [{ name: "DEMO-42.pdf", url: link, readable: false }]);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private|Before/u);
  assert.deepEqual(seen, [site, index, drives, `${meta}/synthetic-private-first`, `${meta}/synthetic-private-second`]);
});

test("keeps the rejection breakdown when the catalog scan continues without re-querying the index", async () => {
  const child = `/v1.0/drives/${drive}/root/children`;
  let pages = 0;
  const { docs, seen } = fixture(url => {
    if (url.pathname === index) return indexReply(file("synthetic-private-item", undefined));
    if (url.pathname === drives) return page(url.searchParams.get("$select") === "id,webUrl" ? [] : [{ id: drive, name: "Documents" }]);
    if (url.pathname === child) {
      pages++;
      return page([], pages < 26 ? `${GRAPH}${child}?page=${pages + 1}` : undefined);
    }
    return assert.fail("Unexpected request in catalog continuation");
  });
  const first = await docs.search("DEMO-42", budget());
  const last = await docs.search("DEMO-42", budget());
  assert.ok("can_continue" in first && first.can_continue);
  assert.ok("can_continue" in last && !last.can_continue);
  assert.deepEqual(first.index_link_rejections, { missing_url: 1 });
  assert.deepEqual(last.index_link_rejections, first.index_link_rejections);
  assert.equal(pages, 26);
  assert.deepEqual(seen.filter(path => path !== child), [site, index, drives, drives]);
});
