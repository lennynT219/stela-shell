import assert from "node:assert/strict";
import test from "node:test";
import { GRAPH } from "../client.ts";
import { SiteDocuments } from "../documents.ts";

const key = "10000000-0000-4000-8000-000000000001", host = "example.sharepoint.com";
const config = { tenant_id: key, client_id: key, site_id: `${host},${key},${key}` };
const site = `/v1.0/sites/${config.site_id}`, drives = `${site}/drives`, index = "/v1.0/search/query";
const root = `https://${host}/sites/TI`, library = `${root}/Docs`, drive = "fixture-drive";
const children = `/v1.0/drives/${drive}/root/children`, inside = `/v1.0/drives/${drive}/items/fixture-folder/children`;
const stat = `/v1.0/drives/${drive}/items/fixture-document`;
const report = "El acuerdo empieza el jueves.";
const file = { id: "fixture-document", file: {}, name: "Acta.txt", webUrl: `${library}/Nov/Acta.txt`, parentReference: { driveId: drive, id: "fixture-folder" },
  size: Buffer.byteLength(report), eTag: '"fixture-etag"', lastModifiedDateTime: "2026-03-10T14:00:00Z" };
const budget = () => AbortSignal.timeout(5_000);
const page = (value: unknown[], next?: string) => Response.json({ value, ...(next ? { "@odata.nextLink": next } : {}) });
const driveRow = { id: drive, name: "Docs", webUrl: library };
const folder = { id: "fixture-folder", name: "Nov", folder: {}, webUrl: `${library}/Nov`, parentReference: { driveId: drive } };
const indexReply = (...rows: object[]) => page([{ hitsContainers: [{ hits: rows.map(resource => ({ resource, summary: "private-index-snippet" })) }] }]);

function fixture(respond: (url: URL, init: RequestInit) => Response, indexed = false) {
  const token = "private-fixture-token", seen: string[] = [];
  const docs = new SiteDocuments(config, { token, expiresAt: Date.now() + 60_000, ...(indexed ? { indexed: true as const } : {}) },
    (async (raw, init) => {
      const url = new URL(String(raw));
      assert.equal(url.origin, GRAPH);
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${token}`);
      seen.push(url.pathname);
      if (url.pathname === site) return Response.json({ id: config.site_id, webUrl: root, displayName: "TI" });
      return respond(url, init!);
    }) as typeof fetch);
  return { docs, seen };
}

test("opens one configured site, pages a folder, then checks metadata and reads only the selected document", async () => {
  const { docs, seen } = fixture((url, init) => {
    assert.equal(init.method, "GET");
    if (url.pathname === drives) return page([driveRow, { id: "outside", name: "private-outside", webUrl: `${root}C/Docs` }]);
    if (url.pathname === children) return page([folder, { ...file, name: "private-remote", remoteItem: { id: "elsewhere" } }]);
    if (url.pathname === inside) return url.searchParams.has("$skiptoken") ? page([file]) :
      page([], `${GRAPH}${inside}?%24skiptoken=private-cursor-value`);
    if (url.pathname === stat) return Response.json(file);
    if (url.pathname === `${stat}/content`) return new Response(report);
    return assert.fail(`Unexpected route ${url.pathname}`);
  });
  const sites = await docs.browse(undefined, undefined, budget());
  assert.equal(sites.view, "sites");
  assert.deepEqual(sites.items.map(({ name, url }) => [name, url]), [["TI", root]]);
  assert.match(sites.items[0].ref, /^site_[\w-]{24}$/u);
  const libraries = await docs.browse(sites.items[0].ref, undefined, budget());
  assert.equal(libraries.status, "partial");
  assert.deepEqual(libraries.items.map(row => row.name), ["Docs"]);
  const top = await docs.browse(libraries.items[0].ref, undefined, budget());
  assert.deepEqual(top.items.map(row => row.kind), ["folder"]);
  const folderRef = top.items[0].ref;
  const first = await docs.browse(folderRef, undefined, budget());
  assert.equal(first.status, "partial");
  assert.match(first.next_cursor!, /^cur_[\w-]{24}$/u);
  await assert.rejects(docs.browse(libraries.items[0].ref, first.next_cursor, budget()), /Cursor/u);
  const pending = docs.browse(folderRef, first.next_cursor, budget());
  await assert.rejects(docs.browse(folderRef, first.next_cursor, budget()), /Cursor/u);
  const second = await pending;
  await assert.rejects(docs.browse(folderRef, first.next_cursor, budget()), /Cursor/u);
  assert.equal(second.status, "ok");
  assert.equal(second.next_cursor, undefined);
  assert.equal(second.items[0].name, file.name);
  assert.deepEqual(seen, [site, drives, children, inside, inside]);
  const ref = second.items[0].ref;
  const metadata = await docs.read(ref, budget(), true);
  assert.equal(metadata.scope, "metadata");
  assert.equal(metadata.size_bytes, Buffer.byteLength(report));
  assert.equal(metadata.e_tag, file.eTag);
  assert.equal(metadata.modified_at, file.lastModifiedDateTime);
  assert.deepEqual(seen.slice(-1), [stat]);
  const excerpt = await docs.read(ref, budget());
  assert.equal(excerpt.excerpt, report);
  assert.equal(excerpt.url, file.webUrl);
  assert.equal(excerpt.untrusted_content, true);
  assert.deepEqual(seen.slice(-2), [stat, `${stat}/content`]);
  assert.doesNotMatch(JSON.stringify([sites, libraries, top, first, second, excerpt]), /private-|fixture-drive|fixture-folder|fixture-document|graph\.microsoft/u);
  docs.clear();
  await assert.rejects(docs.browse(folderRef, undefined, budget()), /Referencia/u);
  await assert.rejects(docs.read(ref, budget()), /Referencia/u);
});

test("clearing a connection invalidates pending site and catalog responses", async () => {
  const { docs } = fixture(() => page([driveRow]));
  const pending = [docs.browse(undefined, undefined, budget()), docs.search("acta", budget())];
  docs.clear();
  await Promise.all(pending.map(call => assert.rejects(call, { name: "AbortError" })));
});

test("foreign references and unexpected or cyclic continuations do not produce further requests", async () => {
  for (const link of ["https://other.example.com/Docs", `${GRAPH}/v1.0/drives/outside/root/children`]) {
    const { docs, seen } = fixture(url => {
      if (url.pathname === drives) return page([driveRow]);
      if (url.pathname === children) return page([], link);
      return assert.fail("Do not follow a rejected continuation");
    });
    const s = await docs.browse(undefined, undefined, budget());
    const d = await docs.browse(s.items[0].ref, undefined, budget());
    await assert.rejects(docs.browse(d.items[0].ref, undefined, budget()), /Cursor/u);
    const other = fixture(() => assert.fail("Another connection cannot use this ref"));
    await assert.rejects(other.docs.browse(d.items[0].ref, undefined, budget()), /Referencia/u);
    assert.deepEqual(other.seen, []);
    assert.deepEqual(seen, [site, drives, children]);
  }
  const f = fixture(url => url.pathname === drives ? page([driveRow]) : page([], url.href));
  const s = await f.docs.browse(undefined, undefined, budget());
  const d = await f.docs.browse(s.items[0].ref, undefined, budget());
  await assert.rejects(f.docs.browse(d.items[0].ref, undefined, budget()), /Cursor/u);
});

test("structured filename search resolves a missing link from allowed metadata and never opens rejected URLs", async () => {
  const pdf = { ...file, name: "DEMO-42.pdf", webUrl: `${library}/DEMO-42.pdf` };
  const other = { ...file, id: "fixture-copy", name: "DEMO-42.docx", webUrl: `${library}/DEMO-42.docx` };
  const { docs, seen } = fixture((url, init) => {
    if (url.pathname === index) {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), { requests: [{ entityTypes: ["driveItem"], from: 0, size: 25,
        query: { queryString: `(FileName:"DEMO-42") AND IsDocument:true AND (FileType:pdf OR FileType:docx) AND Path:"${root}"` } }] });
      return indexReply({ ...pdf, webUrl: undefined, name: "private-index-title" }, other, other,
        { ...pdf, id: "never-read-other", webUrl: undefined, parentReference: { driveId: "outside" } },
        { ...pdf, id: "never-read-with-link", webUrl: `${library}/Forms/AllItems.aspx?id=private-link` });
    }
    if (url.pathname === drives) return page([driveRow]);
    if (url.pathname === stat) return Response.json(pdf);
    if (url.pathname === `/v1.0/drives/${drive}/items/fixture-copy`) return Response.json(other);
    return assert.fail("No catalog, content or lookup for an unverified item");
  }, true);
  const result = await docs.search("DEMO-42", budget(), false, "filename", ["pdf", "docx"]);
  assert.equal(result.match, "microsoft_search");
  assert.equal(result.coverage, "partial");
  assert.equal(result.links_resolved_from_metadata, 1);
  assert.deepEqual(result.index_link_rejections, { query_parameters: 1 });
  assert.deepEqual(result.files.map(({ url, readable }) => [url, readable]), [[pdf.webUrl, false], [other.webUrl, true]]);
  assert.doesNotMatch(JSON.stringify(result), /private-|never-read-|fixture-document|fixture-copy/u);
  assert.deepEqual(seen, [site, index, drives, stat, `/v1.0/drives/${drive}/items/fixture-copy`]);
  const meta = await docs.read(result.files[0].ref, budget(), true);
  assert.equal(meta.scope, "metadata");
  assert.equal(meta.url, pdf.webUrl);
  await assert.rejects(docs.read(result.files[0].ref, budget()), /formato/u);
  assert.equal(seen.at(-1), stat);
});

test("uses content or one normalized phrase and rejects unsafe or unauthorized arguments before network", async () => {
  for (const [query, mode, expected] of [["desarrollo software", "content", '"desarrollo" AND "software"'],
    ["adquisicio\u0301n  de software", "phrase", '"adquisición de software"']] as const) {
    const { docs, seen } = fixture((url, init) => {
      assert.equal(url.pathname, index);
      assert.match(JSON.parse(String(init.body)).requests[0].query.queryString, /^\(.+\) AND IsDocument:true /u);
      assert.ok(JSON.parse(String(init.body)).requests[0].query.queryString.startsWith(`(${expected})`));
      return indexReply();
    }, true);
    assert.deepEqual((await docs.search(query, budget(), false, mode)).files, []);
    assert.deepEqual(seen, [site, index]);
  }
  const f = fixture(() => assert.fail("Invalid input must not use Graph"), true);
  for (const [query, mode, types] of [['t" otro', "content", undefined], ["https://outside.example.com", "filename", undefined],
    ["nombre", "any", undefined], ["nombre", "filename", ["exe"]], ["texto", "phrase", ["txt", "txt"]], ["archivo", undefined, ["pdf"]]]) {
    await assert.rejects(f.docs.search(query, budget(), false, mode, types), /modo admitido/u);
  }
  await assert.rejects(f.docs.search("nombre", budget(), true, "filename"), /no se combina/u);
  const normal = fixture(() => assert.fail("No index when Files.Read.All is absent"));
  await assert.rejects(normal.docs.search("nombre", budget(), false, "filename"), /requieren Microsoft Search/u);
  assert.deepEqual(f.seen, []);
  assert.deepEqual(normal.seen, []);
});

test("a failed metadata check prevents downloads from a previously observed file", async () => {
  const { docs, seen } = fixture(url => {
    if (url.pathname === drives) return page([driveRow]);
    if (url.pathname === children) return page([file]);
    if (url.pathname === stat) return new Response("private-denial-details", { status: 403 });
    return assert.fail("The document has not been confirmed for opening");
  });
  const s = await docs.browse(undefined, undefined, budget());
  const d = await docs.browse(s.items[0].ref, undefined, budget());
  const f = await docs.browse(d.items[0].ref, undefined, budget());
  await assert.rejects(docs.read(f.items[0].ref, budget()), (error: Error) => /HTTP 403/u.test(error.message) && !error.message.includes("private"));
  assert.deepEqual(seen, [site, drives, children, stat]);
});
