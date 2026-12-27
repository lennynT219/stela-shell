import assert from "node:assert/strict";
import test from "node:test";
import { GRAPH } from "../client.ts";
import { SiteDocuments } from "../documents.ts";

const guid = "10000000-0000-4000-8000-000000000001", host = "example.sharepoint.com";
const config = { tenant_id: guid, client_id: guid, site_id: `${host},${guid},${guid}` };
const grant = { token: "fixture-not-a-secret", expiresAt: Date.now() + 60_000 };
const indexed = { ...grant, indexed: true as const };
const site = `/v1.0/sites/${config.site_id}`;
const drives = `${site}/drives`;
const mainSearch = "/v1.0/search/query";
const root = `https://${host}/sites/demo`;
const library = { id: "drive-fixture", name: "Documentos", webUrl: `${root}/Shared%20Documents` };
const other = { id: "other-drive", name: "Varios", webUrl: `${root}/Varios` };
const code = "DEMO-42";
const librarySearch = (drive: string, text = code) => `/v1.0/drives/${drive}/root/search(q='${encodeURIComponent(text)}')`;
const siteInfo = () => Response.json({ id: config.site_id, webUrl: root });
const emptyIndex = () => Response.json({ value: [{ hitsContainers: [{ hits: [], moreResultsAvailable: false }] }] });
const page = (value: unknown[], next?: string) => Response.json({ value, ...(next ? { "@odata.nextLink": next } : {}) });
const asFetch = (fn: (url: URL, init: RequestInit) => Response | Promise<Response>) =>
  (async (input, init) => fn(new URL(String(input)), init!)) as typeof fetch;
const budget = () => AbortSignal.timeout(5_000);
const pdf = {
  id: "fixture-pdf", name: `${code}.pdf`, file: {}, webUrl: `${library.webUrl}/${code}.pdf`, parentReference: { driveId: library.id },
  "@microsoft.graph.downloadUrl": `https://${host}/_layouts/15/download.aspx?secret=fixture-private-value`,
};

test("after a central-index failure, verifies the library and gives the PDF link without downloading", async () => {
  const seen: string[] = [];
  const docs = new SiteDocuments(config, indexed, asFetch((url, init) => {
    seen.push(url.pathname);
    assert.equal(url.origin, GRAPH);
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${indexed.token}`);
    if (url.pathname === site) return siteInfo();
    if (url.pathname === mainSearch) {
      assert.equal(init.method, "POST");
      assert.equal(JSON.parse(String(init.body)).requests[0].query.queryString, `"${code}" AND path:"${root}/"`);
      return new Response("fixture-private-value", { status: 403 });
    }
    if (url.pathname === drives) return page([library, { ...other, webUrl: `${root}-sibling/Varios` }]);
    if (url.pathname === librarySearch(library.id)) {
      assert.equal(init.method, "GET");
      return page([
        { ...pdf, id: "word", name: `${code} editable.docx`, webUrl: `${library.webUrl}/${code}%20editable.docx` }, pdf,
        { ...pdf, id: "remote", remoteItem: { id: "other" } },
        { ...pdf, id: "wrong-drive", parentReference: { driveId: other.id } },
        { ...pdf, id: "other-path", webUrl: `${library.webUrl}-out/Otro.pdf` },
        { ...pdf, id: "link-with-query", webUrl: `${pdf.webUrl}?secret=fixture-private-value` },
        { ...pdf, id: "folder", folder: {}, file: undefined },
      ]);
    }
    assert.fail(`Unexpected Graph operation: ${url.pathname}`);
  }));
  const result = await docs.search(code, budget());
  assert.equal(result.match, "library_search");
  assert.equal(result.scan_complete, false);
  assert.deepEqual("index_issue" in result && result.index_issue, { stage: "index_query", reason: "http_403" });
  assert.deepEqual(result.files.map(({ name, url, readable }) => [name, url, readable]), [
    [pdf.name, pdf.webUrl, false], [`${code} editable.docx`, `${library.webUrl}/${code}%20editable.docx`, true],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /fixture-private-value|fixture-not-a-secret|fixture-pdf|wrong-drive|drive-fixture/);
  assert.deepEqual(seen, [site, mainSearch, drives, librarySearch(library.id)]);
});

test("reports distinct fast-search failures and retains both diagnostics with the catalog cursor", async () => {
  for (const [failure, expected] of [
    ["site", { stage: "site_verification", reason: "unverified_scope" }],
    ["timeout", { stage: "index_query", reason: "timeout" }],
    ["bad-response", { stage: "index_query", reason: "invalid_response" }],
  ] as const) {
    let indexCalls = 0, fastLibraryCalls = 0, pages = 0;
    const child = `/v1.0/drives/${library.id}/root/children`;
    const docs = new SiteDocuments(config, indexed, asFetch(url => {
      if (url.pathname === site) {
        indexCalls++;
        return failure === "site" ? Response.json({ id: "unexpected-private-value", webUrl: root }) : siteInfo();
      }
      if (url.pathname === mainSearch) {
        if (failure === "timeout") throw new DOMException("unexpected-private-value", "TimeoutError");
        if (failure === "bad-response") return Response.json({ value: [{ unexpected: "unexpected-private-value" }] });
        assert.fail("No index query without site verification");
      }
      if (url.pathname === drives) return page([library]);
      if (url.pathname === librarySearch(library.id)) {
        fastLibraryCalls++;
        return new Response("unexpected-private-value", { status: 403 });
      }
      assert.equal(url.pathname, child);
      pages++;
      return pages === 26 ? page([pdf]) : page([], `${GRAPH}${child}?page=${pages + 1}`);
    }));
    const first = await docs.search(code, budget());
    assert.equal(first.match, "catalog_or_candidate_excerpt");
    assert.equal("can_continue" in first && first.can_continue, true);
    const last = await docs.search(code, budget());
    assert.equal(last.files[0]?.url, pdf.webUrl);
    assert.equal("can_continue" in last && last.can_continue, false);
    for (const result of [first, last]) {
      assert.deepEqual("index_issue" in result && result.index_issue, expected);
      assert.deepEqual("library_search" in result && result.library_search, {
        queried: 1, limited: true, issue: { stage: "library_query", reason: "http_403" },
      });
      assert.doesNotMatch(JSON.stringify(result), /unexpected-private-value/);
    }
    assert.deepEqual([indexCalls, fastLibraryCalls, pages], [1, 1, 26]);
  }
});

test("uses fast library search only with the indexed grant and not in catalog-only mode", async () => {
  for (const [selected, catalogOnly] of [[grant, false], [indexed, true]] as const) {
    const seen: string[] = [];
    const child = `/v1.0/drives/${library.id}/root/children`;
    const docs = new SiteDocuments(config, selected, asFetch(url => {
      seen.push(url.pathname);
      if (url.pathname === drives) return page([library]);
      if (url.pathname === child) return page([pdf]);
      assert.fail("Only catalog endpoints are authorized in this case");
    }));
    const result = await docs.search(code, budget(), catalogOnly);
    assert.equal(result.files[0]?.url, pdf.webUrl);
    assert.equal("library_search" in result, false);
    assert.deepEqual(seen, [drives, child]);
  }
});

test("stops on expired credentials or throttling from a library before any next query or catalog", async () => {
  for (const status of [401, 429]) {
    const seen: string[] = [];
    const docs = new SiteDocuments(config, indexed, asFetch(url => {
      seen.push(url.pathname);
      if (url.pathname === site) return siteInfo();
      if (url.pathname === mainSearch) return emptyIndex();
      if (url.pathname === drives) return page([library, other]);
      if (url.pathname === librarySearch(library.id)) return new Response(null, { status });
      assert.fail("No fallback after expired credentials or throttling");
    }));
    await assert.rejects(docs.search(code, budget()), new RegExp(`HTTP ${status}`));
    assert.deepEqual(seen, [site, mainSearch, drives, librarySearch(library.id)]);
  }
});

test("limits the library route to six libraries and does not follow a search or library continuation", async () => {
  const libraries = Array.from({ length: 8 }, (_, n) => ({ ...library, id: `fixture-${n}`, webUrl: `${root}/Docs${n}` }));
  const seen: string[] = [];
  const more = `${GRAPH}/v1.0/next-page-must-not-be-used`;
  const docs = new SiteDocuments(config, indexed, asFetch(url => {
    if (url.pathname === site) return siteInfo();
    if (url.pathname === mainSearch) return emptyIndex();
    if (url.pathname === drives) return page(libraries, more);
    const selected = libraries.find(d => librarySearch(d.id) === url.pathname);
    assert.ok(selected, "A new page or catalog endpoint must not be queried after a verified result");
    seen.push(selected.id);
    return selected === libraries[0] ? page([{ ...pdf, webUrl: `${selected.webUrl}/${pdf.name}`, parentReference: { driveId: selected.id } }], more) : page([]);
  }));
  const result = await docs.search(code, budget());
  assert.equal(result.match, "library_search");
  assert.equal(result.status, "partial");
  assert.equal(result.more_matches, true);
  assert.deepEqual("library_search" in result && result.library_search, { queried: 6, limited: true });
  assert.deepEqual(seen, ["fixture-0", "fixture-1", "fixture-2", "fixture-3", "fixture-4", "fixture-5"]);
});

test("parent cancellation during a library query discards a late result and starts no other route", async () => {
  const controller = new AbortController();
  const docs = new SiteDocuments(config, indexed, asFetch((url, init) => {
    if (url.pathname === site) return siteInfo();
    if (url.pathname === mainSearch) return emptyIndex();
    if (url.pathname === drives) return page([library, other]);
    if (url.pathname === librarySearch(library.id)) {
      controller.abort(new Error("fixture cancelled"));
      assert.equal(init.signal?.aborted, true);
      return page([pdf]);
    }
    assert.fail("No later operation after cancellation");
  }));
  await assert.rejects(docs.search(code, controller.signal), /fixture cancelled/u);
});
