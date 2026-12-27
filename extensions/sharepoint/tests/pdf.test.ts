import assert from "node:assert/strict";
import test from "node:test";
import { GRAPH } from "../client.ts";
import { SiteDocuments } from "../documents.ts";
import { localPdfReader, MAX_PDF } from "../pdf.ts";
import { samplePdf } from "./fixtures/sample-pdf.ts";

const guid = "10000000-0000-4000-8000-000000000001", host = "example.sharepoint.com";
const config = { tenant_id: guid, client_id: guid, site_id: `${host},${guid},${guid}` };
const site = `/v1.0/sites/${config.site_id}`, root = `https://${host}/sites/demo`, item = "/v1.0/drives/docs/items/one";
const budget = () => AbortSignal.timeout(10000);
const options = { skip: !process.allowedNodeEnvironmentFlags.has("--allow-net") && "Node lacks network permissions" };

function fixture(data: Buffer) {
  const seen: string[] = [];
  const state = { data, revoked: false, redirect: false, after: false, change: false };
  const file = { id: "one", parentReference: { driveId: "docs" }, name: "DEMO-42.pdf", file: { mimeType: "application/pdf" },
    size: data.length, webUrl: `${root}/Docs/DEMO-42.pdf`, eTag: "private-revision" };
  const reader = localPdfReader();
  assert.ok(reader);
  const docs = new SiteDocuments(config, { token: "private-credential", expiresAt: Date.now() + 60000, indexed: true }, async (input, init) => {
    const url = new URL(String(input));
    seen.push(url.pathname);
    if (url.origin === `https://${host}`) {
      assert.equal(init?.headers, undefined);
      assert.equal(init?.redirect, "error");
      assert.equal(url.search, "?private-signature");
      return new Response(state.data);
    }
    assert.equal(url.origin, GRAPH);
    if (url.pathname === site) return Response.json({ id: config.site_id, webUrl: root });
    if (url.pathname === "/v1.0/search/query") return Response.json({ value: [{ hitsContainers: [{ hits: [{ resource: file }] }] }] });
    if (url.pathname === `${site}/drives`) return Response.json({ value: [{ id: "docs" }] });
    if (url.pathname === item) {
      if (state.revoked && state.after) return new Response("private-details", { status: 403 });
      return Response.json(state.change && state.after ? { ...file, eTag: "another-revision" } : file);
    }
    if (url.pathname === `${item}/content`) {
      state.after = true;
      return state.redirect ? Response.redirect(`https://${host}/file?private-signature`, 302) : new Response(state.data);
    }
    return assert.fail("unexpected request");
  }, true, reader);
  async function search() {
    const result = await docs.search("DEMO-42", budget(), false, "filename", ["pdf"]);
    assert.equal(result.files[0].readable, true);
    return result.files[0].ref;
  }
  return { docs, state, file, seen, search };
}

test("the PDF reader stays unavailable when Node cannot restrict networking", () => {
  if (!process.allowedNodeEnvironmentFlags.has("--allow-net")) assert.equal(localPdfReader(), undefined);
  else assert.equal(typeof localPdfReader(), "function");
});

test("explicit PDF read uses current metadata twice, page numbers, a credential-free redirect and no automatic download", options, async () => {
  const f = fixture(samplePdf(["DEMO-42", "Revisión y aprobación."]));
  const ref = await f.search();
  f.state.redirect = true;
  const stat = await f.docs.read(ref, budget(), true);
  assert.equal(stat.readable, true);
  assert.deepEqual(f.seen, [site, "/v1.0/search/query", `${site}/drives`, item, item]);
  const result = await f.docs.read(ref, budget());
  assert.deepEqual(f.seen.slice(-4), [item, `${item}/content`, "/file", item]);
  assert.equal(result.scope, "pdf_page_text");
  assert.equal(result.status, "ok");
  assert.equal(result.untrusted_content, true);
  assert.equal(result.url, f.file.webUrl);
  assert.deepEqual(result.pages, [{ page: 1, text: "DEMO-42" }, { page: 2, text: "Revisión y aprobación." }]);
  assert.doesNotMatch(JSON.stringify(result), /private-|graph\.microsoft/u);
});

test("long text spans calls without splitting UTF-8; cursors are one use and tied to that ref", options, async () => {
  const text = Array.from({ length: 70 }, () => "á".repeat(100)).join("\n");
  const f = fixture(samplePdf([text, "Fin"]));
  const ref = await f.search(), other = await f.search();
  const a = await f.docs.read(ref, budget());
  assert.equal(a.status, "partial");
  assert.equal(a.truncated, true);
  assert.ok(Buffer.byteLength(a.pages[0].text) <= 12000);
  assert.match(a.next_cursor, /^[\w-]{24}$/u);
  const count = f.seen.length;
  await assert.rejects(f.docs.read(other, budget(), false, a.next_cursor), /Cursor/u);
  await assert.rejects(f.docs.read(ref, budget(), true, a.next_cursor), /Cursor/u);
  assert.equal(f.seen.length, count);
  const pending = f.docs.read(ref, budget(), false, a.next_cursor);
  await assert.rejects(f.docs.read(ref, budget(), false, a.next_cursor), /Cursor/u);
  const b = await pending;
  assert.equal(b.continued, true);
  assert.equal(b.truncated, false);
  assert.equal(b.pages[0].page, 1);
  assert.equal(a.pages[0].text + b.pages[0].text, text);
  assert.deepEqual(b.pages[1], { page: 2, text: "Fin" });
});

test("a changed revision or revoked access after extraction releases no text", options, async () => {
  for (const key of ["change", "revoked"] as const) {
    const f = fixture(samplePdf(["private-text"]));
    const ref = await f.search();
    f.state[key] = true;
    await assert.rejects(f.docs.read(ref, budget()), (error: Error) => !error.message.includes("private-") &&
      (key === "change" ? /DOCUMENT_CHANGED/u : /HTTP 403/u).test(error.message));
    assert.deepEqual(f.seen.slice(-3), [item, `${item}/content`, item]);
  }
});

test("page limit and byte fingerprint prevent joining two different downloads even with the same eTag", options, async () => {
  const f = fixture(samplePdf(Array(13).fill("A")));
  const ref = await f.search();
  const result = await f.docs.read(ref, budget());
  assert.equal(result.pages.length, 12);
  assert.equal(result.total_pages, 13);
  f.state.data = samplePdf(Array(13).fill("B"));
  await assert.rejects(f.docs.read(ref, budget(), false, result.next_cursor), /DOCUMENT_CHANGED/u);
});

test("pages without extractable text do not stand in for a complete document", options, async () => {
  for (const lines of [[""], ["", "Segunda"]]) {
    const f = fixture(samplePdf(lines));
    const result = await f.docs.read(await f.search(), budget());
    assert.equal(result.status, lines.length === 1 ? "empty" : "partial");
    assert.deepEqual(result.pages_without_text, [1]);
    assert.equal(result.notice, "OCR_REQUIRED");
  }
});

test("protected, invalid, oversized and cancelled PDFs fail closed", options, async () => {
  const read = localPdfReader()!;
  await assert.rejects(read(samplePdf(["private"], true), [1, 0], budget()), /POLICY_BLOCKED/u);
  await assert.rejects(read(Buffer.from("%PDF-1.4\nprivate"), [1, 0], budget()), /EXTRACTION_FAILED/u);
  await assert.rejects(read(Buffer.from("not a PDF"), [1, 0], budget()), /EXTRACTION_FAILED/u);
  const f = fixture(samplePdf(["private"]));
  const ref = await f.search();
  f.file.size = MAX_PDF + 1;
  await assert.rejects(f.docs.read(ref, budget()), /TOO_LARGE/u);
  f.file.size = f.state.data.length;
  f.file.eTag = "";
  await assert.rejects(f.docs.read(ref, budget()), /DOCUMENT_CHANGED/u);
  assert.equal(f.seen.includes(`${item}/content`), false);
  const controller = new AbortController();
  const pending = read(f.state.data, [1, 0], controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
