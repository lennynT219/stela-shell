import { crc32, inflateRawSync } from "node:zlib";
import { PilotError } from "./client.ts";

const XML_LIMIT = 2 * 1024 * 1024;
const DOC = Buffer.from("word/document.xml");
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT_WORD = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const invalid = () => new PilotError("No se pudo leer el DOCX: paquete no válido, protegido o fuera del límite.");

/** Read one ZIP member, without extracting to disk or using paths supplied by the ZIP. */
function mainDocument(zip: Buffer): Buffer {
  let end = zip.length - 22;
  const earliest = Math.max(0, end - 65535);
  for (; end >= earliest; end--) {
    if (zip.readUInt32LE(end) === 0x06054b50 && end + 22 + zip.readUInt16LE(end + 20) === zip.length) break;
  }
  if (end < earliest || zip.readUInt32LE(end + 4) !== 0) throw invalid();
  const count = zip.readUInt16LE(end + 10), first = zip.readUInt32LE(end + 16);
  if (count < 1 || count > 2000 || count !== zip.readUInt16LE(end + 8) || first + zip.readUInt32LE(end + 12) !== end) throw invalid();
  let found: Buffer | undefined;
  let row = first;
  for (let i = 0; i < count; i++) {
    if (row + 46 > end || zip.readUInt32LE(row) !== 0x02014b50) throw invalid();
    const length = zip.readUInt16LE(row + 28), startName = row + 46;
    const next = startName + length + zip.readUInt16LE(row + 30) + zip.readUInt16LE(row + 32);
    if (next > end) throw invalid();
    if (zip.subarray(startName, startName + length).equals(DOC)) {
      if (found || zip.readUInt16LE(row + 34) !== 0) throw invalid();
      const flags = zip.readUInt16LE(row + 8), method = zip.readUInt16LE(row + 10);
      const stored = zip.readUInt32LE(row + 20), expanded = zip.readUInt32LE(row + 24), header = zip.readUInt32LE(row + 42);
      if ((flags & ~0x080e) !== 0 || (method !== 0 && method !== 8) || !expanded || expanded > XML_LIMIT ||
          header + 30 > first || zip.readUInt32LE(header) !== 0x04034b50 ||
          zip.readUInt16LE(header + 6) !== flags || zip.readUInt16LE(header + 8) !== method ||
          zip.readUInt16LE(header + 26) !== DOC.length || !zip.subarray(header + 30, header + 30 + DOC.length).equals(DOC)) throw invalid();
      const data = header + 30 + DOC.length + zip.readUInt16LE(header + 28);
      if (data + stored > first || (method === 0 && stored !== expanded)) throw invalid();
      const member = zip.subarray(data, data + stored);
      found = method === 0 ? member : inflateRawSync(member, { maxOutputLength: expanded });
      if (found.length !== expanded || crc32(found) !== zip.readUInt32LE(row + 16)) throw invalid();
    }
    row = next;
  }
  if (row !== end || !found) throw invalid();
  return found;
}

/** Main body text only. No external relationships, entities, images, macros or previews. */
export async function docxText(zip: Buffer): Promise<string> {
  try {
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(mainDocument(zip));
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(xml)) throw invalid();
    let markup = 0;
    for (let i = xml.indexOf("<"); i !== -1; i = xml.indexOf("<", i + 1)) {
      if (++markup > 50_000) throw invalid();
    }
    // LinkeDOM is already pinned for Web. XML is parsed as data; no renderer or browser runs here.
    const { DOMParser } = await import("linkedom");
    const root = new DOMParser().parseFromString(xml, "text/xml").documentElement;
    const prefix = root?.nodeName.match(/^([a-zA-Z_][\w.-]*:)?document$/u)?.[1];
    if (!root || !/^(?:[a-zA-Z_][\w.-]*:)?document$/u.test(root.nodeName)) throw invalid();
    const namespace = root.getAttribute(prefix ? `xmlns:${prefix.slice(0, -1)}` : "xmlns");
    if (namespace !== WORD && namespace !== STRICT_WORD) throw invalid();
    const tag = (name: string) => (prefix ?? "") + name;
    let body = root.firstElementChild;
    while (body && body.nodeName !== tag("body")) body = body.nextElementSibling;
    if (!body) throw invalid();
    const chunks: string[] = [];
    let node: ChildNode | null = body.firstChild;
    // Walk iteratively and don't recurse into excluded XML subtrees.
    while (node) {
      const name = node.nodeName;
      const excluded = ["del", "moveFrom", "drawing", "pict", "object", "txbxContent", "altChunk"].some(value => name === tag(value));
      if (name === tag("t")) {
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.nodeType === 3 || child.nodeType === 4) chunks.push(child.nodeValue ?? "");
        }
      } else if (name === tag("tab")) chunks.push("\t");
      else if (name === tag("br") || name === tag("cr")) chunks.push("\n");
      else if (!excluded && node.firstChild) { node = node.firstChild; continue; }
      for (;;) {
        if (node.nodeName === tag("p")) chunks.push("\n");
        if (node.nextSibling) { node = node.nextSibling; break; }
        const parent: ParentNode | null = node.parentNode;
        if (!parent || parent === body) { node = null; break; }
        node = parent as ChildNode;
      }
    }
    return chunks.join("");
  } catch { throw invalid(); }
}
