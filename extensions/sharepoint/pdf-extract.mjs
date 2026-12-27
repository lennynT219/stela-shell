// One restricted Node process per request. Only PDF bytes arrive on stdin; never a URL or grant.
import { pathToFileURL } from "node:url";

const [, , library, startPage, startOffset] = process.argv;
const first = Number(startPage), offset = Number(startOffset);
const MAX_BYTES = 12000, MAX_PAGES = 12, MAX_PAGE_TEXT = 500000;
// PDF.js may log warnings, some of which include document text. stdout is exclusively our protocol.
console.log = console.warn = console.info = () => {};

async function extract() {
  if (!process.permission || ["net", "fs.write", "child", "worker", "addons"].some(k => process.permission.has(k))) {
    return { error: "unavailable" };
  }
  const { getDocument } = await import(pathToFileURL(library).href);
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const data = new Uint8Array(Buffer.concat(chunks));
  const task = getDocument({ data, verbosity: 0, useWorkerFetch: false, useSystemFonts: false,
    enableXfa: false, disableFontFace: true, disableWorkerRendering: true, useWasm: false,
    disableAutoFetch: true, disableStream: true, stopAtErrors: true, maxImageSize: 0 });
  try {
    const pdf = await task.promise;
    const { info } = await pdf.getMetadata();
    if (info.EncryptFilterName !== null || await pdf.getPermissions() !== null) return { error: "protected" };
    const total = pdf.numPages;
    if (!Number.isSafeInteger(total) || first < 1 || first > total || total > 2000) return { error: "limit" };
    const pages = [];
    let remaining = MAX_BYTES;
    for (let n = first; n <= total; n++) {
      if (pages.length === MAX_PAGES || remaining < 4) return { total, pages, next: [n, 0] };
      const page = await pdf.getPage(n);
      let text = "";
      for await (const batch of page.streamTextContent({ includeMarkedContent: false })) {
        for (const item of batch.items) {
          if (typeof item.str !== "string") continue;
          text += item.str + (item.hasEOL ? "\n" : "");
          if (text.length > MAX_PAGE_TEXT) return { error: "limit" };
        }
      }
      page.cleanup();
      text = text.replace(/[\p{Cc}\p{Cf}]/gu, ch => ch === "\n" || ch === "\t" ? ch : " ").trim();
      const from = n === first ? offset : 0;
      if (from && from >= text.length) return { error: "changed" };
      const bytes = Buffer.from(text.slice(from));
      const part = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, remaining), { stream: bytes.length > remaining });
      pages.push({ page: n, text: part });
      if (bytes.length > remaining) return { total, pages, next: [n, from + part.length] };
      remaining -= bytes.length;
    }
    return { total, pages };
  } finally { await task.destroy(); }
}

let result;
try { result = await extract(); }
catch (error) { result = { error: error?.name === "PasswordException" ? "protected" : "failed" }; }
process.stdout.write(JSON.stringify(result));
