import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { SiteDocuments } from "../documents.ts";
import { docxText } from "../docx.ts";

const host = "example.sharepoint.com", graph = "https://graph.microsoft.com", secret = "private-download-fixture";
const c = { tenant_id: "10000000-0000-4000-8000-000000000001", client_id: "10000000-0000-4000-8000-000000000002",
  site_id: `${host},10000000-0000-4000-8000-000000000003,10000000-0000-4000-8000-000000000004` };
const grant = { token: "private-token-fixture", expiresAt: Date.now() + 600_000 };
const signal = () => AbortSignal.timeout(5_000);
const site = `/v1.0/sites/${c.site_id}/drives`;
const children = "/v1.0/drives/drive-A/root/children";
const item = "/v1.0/drives/drive-A/items/item-A";
const downloadPath = "/sites/demo/_layouts/15/download.aspx";
const article = "Acuerdo aprobado: sesión el jueves.\nResponsable: Secretaría.";
const cite = `https://${host}/sites/demo/Docs/Acta%20de%20Sesi%C3%B3n.md`;
const act = { id: "item-A", name: "Acta de Sesión.md", size: Buffer.byteLength(article), parentReference: { driveId: "drive-A" }, file: {}, webUrl: cite };
const folder = { id: "folder-A", name: "Noviembre", folder: {} };
const asFetch = (handler: (u: URL, init: RequestInit) => Response) => (async (input, init) => handler(new URL(String(input)), init ?? {})) as typeof fetch;
const page = (value: unknown[], next?: string) => Response.json({ value, ...(next ? { "@odata.nextLink": next } : {}) });

function fixture(text = article, redirect = `https://${host}${downloadPath}?token=${secret}`) {
  const calls: string[] = [], data = { ...act, size: Buffer.byteLength(text) };
  const docs = new SiteDocuments(c, grant, asFetch((url, init) => {
    assert.equal(init.method, "GET");
    calls.push(url.pathname);
    if (url.origin === graph) assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${grant.token}`);
    switch (url.pathname) {
      case site: return page([{ id: "drive-A", name: "Documentos" }]);
      case children: return page([folder, { id: "remote", name: "Acta Sesión.md", file: {}, remoteItem: { id: "elsewhere" } }]);
      case "/v1.0/drives/drive-A/items/folder-A/children": return url.searchParams.has("$skiptoken") ? page([data]) :
        page([{ id: "item-other", name: "Acta.pdf", file: {}, webUrl: `https://${host}/x?e=${secret}` }],
          `${graph}${url.pathname}?%24skiptoken=page2`);
      case item: return Response.json(data);
      case `${item}/content`:
        assert.equal(init.redirect, "manual");
        return new Response(null, { status: 302, headers: { location: redirect } });
      case downloadPath:
        assert.equal(url.host, host);
        assert.equal(init.redirect, "error");
        assert.equal(new Headers(init.headers).has("authorization"), false);
        assert.equal(new Headers(init.headers).has("cookie"), false);
        return new Response(text);
      default: return assert.fail("Unexpected request");
    }
  }));
  return { docs, calls };
}

test("bounded name/path search discovers a paginated direct file, then reads only that ref", async () => {
  const { docs, calls } = fixture();
  const search = await docs.search("noviembre sesion", signal());
  assert.equal(search.match, "name_and_path");
  assert.equal(search.scan_complete, true);
  assert.equal(search.files.length, 1);
  const [hit] = search.files;
  assert.match(hit.ref, /^[a-zA-Z0-9_-]{24}$/u);
  assert.equal(hit.path, "Documentos/Noviembre/Acta de Sesión.md");
  assert.equal(hit.url, cite);
  assert.equal(hit.readable, true);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(path => !path.endsWith("/content")));
  const read = await docs.read(hit.ref, signal());
  assert.equal(read.excerpt, article);
  assert.equal(read.url, cite);
  assert.equal(read.truncated, false);
  assert.deepEqual(calls.slice(-3), [item, `${item}/content`, downloadPath]);
  assert.doesNotMatch(JSON.stringify({ search, read }), /private-(?:download|token)-fixture|item-A|drive-A/);
  docs.clear();
  await assert.rejects(docs.read(hit.ref, signal()), /Referencia desconocida/);
  assert.equal(calls.length, 7);
});

test("empty or partial findings never read content, external/credential-bearing links are omitted", async () => {
  const { docs, calls } = fixture("text", `https://${host}.invalid/${downloadPath}?access_token=${secret}`);
  const { files } = await docs.search("acta", signal());
  assert.equal(files.length, 2);
  const pdf = files.find(x => x.name.endsWith(".pdf"));
  assert.equal(pdf?.readable, false);
  assert.equal(pdf?.url, undefined);
  await assert.rejects(docs.read("item-A", signal()), /Referencia desconocida/);
  const foreign = new SiteDocuments(c, grant, asFetch(() => assert.fail("Handles are not shared")));
  await assert.rejects(foreign.read(files[0].ref, signal()), /Referencia desconocida/);
  const before = calls.length;
  const brief = files.find(x => x.readable)!;
  await assert.rejects(docs.read(brief.ref, signal()), error => /fuera del dominio/.test(String(error)) && !String(error).includes(secret));
  assert.deepEqual(calls.slice(before), [item, `${item}/content`]);
  assert.equal((await docs.search("contenido no indexado", signal())).files.length, 0);
});

test("traversal caps requests and reports incomplete coverage instead of absence", async () => {
  let requests = 0;
  const docs = new SiteDocuments(c, grant, asFetch(url => {
    requests++;
    if (url.pathname === site) return page([{ id: "drive-A", name: "Documentos" }]);
    if (url.pathname === children) return page(Array.from({ length: 40 }, (_, i) => ({ id: `folder-${i}`, name: `Carpeta ${i}`, folder: {} })));
    return page([]);
  }));
  const results = await docs.search("Acta", signal());
  assert.deepEqual(results, { status: "partial", match: "name_and_path", scan_complete: false, more_matches: false, files: [] });
  assert.equal(requests, 30);
});

test("a folder page cap retains observed matches, without following a new resource", async () => {
  let pages = 0;
  const docs = new SiteDocuments(c, grant, asFetch(url => {
    if (url.pathname === site) return page([{ id: "drive-A", name: "Documentos" }]);
    assert.equal(url.pathname, children);
    pages++;
    return page(pages === 1 ? [act] : [], `${graph}${children}?%24skiptoken=${pages}`);
  }));
  const results = await docs.search("sesion", signal());
  assert.equal(results.scan_complete, false);
  assert.equal(results.status, "partial");
  assert.equal(results.files[0]?.name, act.name);
  assert.equal(pages, 25);
});

test("large valid text is truncated at a UTF-8 boundary; consent or destination errors remain distinct", async () => {
  const { docs } = fixture("漢".repeat(10_000));
  const result = await docs.read((await docs.search("sesión", signal())).files[0].ref, signal());
  assert.equal(result.status, "partial");
  assert.equal(result.truncated, true);
  assert.equal(result.excerpt, "漢".repeat(Math.floor((16 * 1024) / Buffer.byteLength("漢"))));
  const denied = new SiteDocuments(c, grant, asFetch(() => new Response("diagnóstico privado", { status: 403 })));
  await assert.rejects(denied.search("acta", signal()), error => String(error).includes("HTTP 403") && !String(error).includes("privado"));
});

// Independent small ZIP fixture: a deflated main XML member, with all ZIP fields set explicitly.
function docx(xml: string, expandedOverride?: number): Buffer {
  const name = Buffer.from("word/document.xml"), body = Buffer.from(xml), compressed = deflateRawSync(body);
  const expanded = expandedOverride ?? body.length, crc = crc32(body);
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(expanded, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(expanded, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, central, name, end]);
}

const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>Agenda &amp; sesión</w:t><w:tab/><w:t>jueves</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:del><w:r><w:t>RETIRADO</w:t></w:r></w:del><w:r><w:t>Secretaría 漢</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:altChunk><w:p><w:r><w:t>EXTERNO</w:t></w:r></w:p></w:altChunk></w:body></w:document>`;

test("reads a real deflated Word main document and rejects invalid or over-limit packages", async () => {
  assert.equal(await docxText(docx(xml)), "Agenda & sesión\tjueves\nSecretaría 漢\n");
  const data = docx(xml), word = { id: "item-A", name: "Agenda.docx", file: {}, size: data.length };
  const docs = new SiteDocuments(c, grant, asFetch(url => {
    if (url.pathname === site) return page([{ id: "drive-A", name: "Documentos" }]);
    if (url.pathname === children) return page([word]);
    if (url.pathname === item) return Response.json(word);
    if (url.pathname === `${item}/content`) return new Response(data);
    return assert.fail("Unexpected request");
  }));
  const result = await docs.read((await docs.search("Agenda", signal())).files[0].ref, signal());
  assert.equal(result.scope, "docx_main_body_text");
  assert.equal(result.excerpt, "Agenda & sesión\tjueves\nSecretaría 漢");
  for (const bad of [data.subarray(0, data.length - 1), docx(xml, 3 * 1024 * 1024), docx(xml, 20),
    docx(`<!DOCTYPE w:document [<!ENTITY xxe SYSTEM 'https://invalid.example/'>]>${xml}`),
    docx(xml.replace("<w:body>", "<w:body>" + "<w:p/>".repeat(50_001)))]) {
    await assert.rejects(docxText(bad), /DOCX/);
  }
});
