import assert from "node:assert/strict";
import test from "node:test";
import { GRAPH } from "../client.ts";
import { SiteDocuments } from "../documents.ts";
import { citation, parseSharePointURL } from "../site-scope.ts";

const host = "example.sharepoint.com", root = `https://${host}/sites/demo`;
const raw = `${root}/Área  de prueba/Actas%20PDF/DEMO-42 uno.pdf`;
const encoded = `${root}/%C3%81rea%20%20de%20prueba/Actas%20PDF/DEMO-42%20uno.pdf`;

test("only citation paths accept literal ASCII spaces without double encoding", () => {
  assert.equal(citation(raw, host), encoded);
  assert.equal(citation(encoded, host), encoded);
  assert.equal(parseSharePointURL(raw, host), "invalid_format", "download redirects stay strict");
  for (const value of [` https://${host}/x`, `https://${host} /x`, `https://other.example.com/a b`,
    `https://user@${host}/a b`, `${raw}?key=value`, `${raw}#frag`, `${root}/_layouts/a b`, `${root}/:b:/a b`,
    `${root}/a\tb`, `${root}/a\nb`, `${root}/a\u00a0b`, `${root}/a\\b`, `${root}/a\0b`, `${root}/${"a ".repeat(130)}`]) {
    assert.equal(citation(value, host), undefined);
  }
});

const guid = "10000000-0000-4000-8000-000000000001";
const config = { tenant_id: guid, client_id: guid, site_id: `${host},${guid},${guid}` };
const site = `/v1.0/sites/${config.site_id}`, drives = `${site}/drives`, index = "/v1.0/search/query", stat = "/v1.0/drives/docs/items/item";
const file = { id: "item", parentReference: { driveId: "docs" }, name: "DEMO-42 uno.pdf", size: 10, file: {}, webUrl: raw };
function fixture(rows: object[], meta: object = file) {
  const seen: string[] = [];
  const docs = new SiteDocuments(config, { indexed: true, token: "fixture", expiresAt: Date.now() + 60000 }, async input => {
    const url = new URL(String(input));
    assert.equal(url.origin, GRAPH);
    seen.push(url.pathname);
    if (url.pathname === site) return Response.json({ id: config.site_id, webUrl: root });
    if (url.pathname === index) return Response.json({ value: [{ hitsContainers: [{ hits: rows.map(resource => ({ resource })) }] }] });
    if (url.pathname === drives) return Response.json({ value: [{ id: "docs" }] });
    if (url.pathname === stat) return Response.json(meta);
    return assert.fail("unexpected request");
  });
  return { docs, seen };
}

test("both index paths confirm spaced hits by ID in an allowed library and return only current metadata", async () => {
  for (const mode of [undefined, "filename"]) {
    const { docs, seen } = fixture([{ ...file, name: "old.pdf", webUrl: `${root}/Old title.pdf` },
      { ...file, id: "unrelated", parentReference: { driveId: "outside" } }, { ...file, id: "other", webUrl: `${root}2/a b.pdf` }]);
    const result = await docs.search("DEMO-42", AbortSignal.timeout(5000), false, mode);
    assert.deepEqual(seen, [site, index, drives, stat]);
    assert.deepEqual(result.files.map(row => [row.name, row.url]), [[file.name, encoded]]);
    assert.deepEqual(result.index_link_rejections, { unverified_site_path: 1 });
    assert.equal((await docs.read(result.files[0].ref, AbortSignal.timeout(5000), true)).url, encoded);
  }
});

test("current metadata must still identify the same file, library and site", async () => {
  for (const change of [{ id: "other" }, { parentReference: { driveId: "another" } }, { folder: {} },
    { webUrl: `${root}2/Other site.pdf` }, { webUrl: `${raw}?private=yes` }]) {
    const { docs, seen } = fixture([file], { ...file, ...change });
    const result = await docs.search("DEMO-42", AbortSignal.timeout(5000), false, "filename");
    assert.deepEqual(seen, [site, index, drives, stat]);
    assert.deepEqual(result.files, []);
    assert.equal(result.index_report?.verified, 0);
  }
});

test("a catalog continuation preserves format counts without another index call", async () => {
  let pages = 0, searches = 0;
  const docs = new SiteDocuments(config, { indexed: true, token: "fixture", expiresAt: Date.now() + 60000 }, async input => {
    const url = new URL(String(input));
    if (url.pathname === site) return Response.json({ id: config.site_id, webUrl: root });
    if (url.pathname === index) {
      searches++;
      const resource = { ...file, webUrl: `${root}/private\tname` };
      return Response.json({ value: [{ hitsContainers: [{ hits: [{ resource }] }] }] });
    }
    if (url.pathname === drives) return Response.json({ value: url.searchParams.get("$select") === "id,name" ? [{ id: "docs", name: "Docs" }] : [] });
    assert.equal(url.pathname, "/v1.0/drives/docs/root/children");
    return Response.json(++pages < 26 ? { value: [], "@odata.nextLink": `${GRAPH}${url.pathname}?page=${pages + 1}` } : { value: [file] });
  });
  const first = await docs.search("DEMO-42", AbortSignal.timeout(5000));
  assert.ok("can_continue" in first && first.can_continue);
  const last = await docs.search("DEMO-42", AbortSignal.timeout(5000));
  assert.deepEqual(last.index_invalid_format, { control_or_whitespace: 1 });
  assert.deepEqual(last.index_invalid_format, first.index_invalid_format);
  assert.equal(last.files[0].url, encoded);
  assert.equal(searches, 1);
});

test("format details count a single reason per rejected URL at index and metadata stages, never the value", async () => {
  const values = [12, "http://private.invalid", "https://", `https://${host} /private`, `${root}/private\\x`, `${root}/private\tx`, `${raw}?key=private`, `${raw}#private`];
  const { docs, seen } = fixture([file, ...values.map((webUrl, i) => ({ ...file, id: `row${i}`, webUrl }))],
    { ...file, webUrl: `${root}/private\nx` });
  const result = await docs.search("DEMO-42", AbortSignal.timeout(5000), false, "filename");
  assert.deepEqual(seen, [site, index, drives, stat]);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.index_link_rejections, { invalid_format: 7, query_parameters: 1, fragment_present: 1 });
  assert.deepEqual(result.index_invalid_format, { non_string: 1, https_prefix: 1, parse_error: 1, space_outside_path: 1, backslash: 1, control_or_whitespace: 2 });
  assert.doesNotMatch(JSON.stringify(result), /private|DEMO-42/u);
});
