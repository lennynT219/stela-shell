import { randomUUID } from "node:crypto";
import type { Markdown } from "@earendil-works/pi-tui";

export interface Token { type: string; raw: string; text?: string; lang?: string; tokens?: Token[]; header?: Cell[]; rows?: Cell[][]; align?: (string | null)[] }
interface Cell { text: string; tokens?: Token[] }
export interface TextBlock { kind: "code" | "table"; text: string; row: number }
export type BlockTone = "h" | "a" | "b" | "r" | "c"; // table header, stripes, rule; code surface
export interface BlockSpan { tone: BlockTone; at: number; width: number }
export interface FormattedBlock {
  width: number;
  actionRow?: number;
  rows: readonly {line: string; tone?: BlockTone}[];
}
export type BlockFormatter = (markdown: Markdown, token: Token, width: number, next: string | undefined, context: unknown,
  native: () => string[]) => FormattedBlock | undefined;
const normalize = (s: string) => s.replaceAll("\t", "   "); // Pi's pre-lexer expansion, not a clipboard conversion.
const lf = (s: string) => s.replace(/\r\n?/g, "\n");

const inline = (token: Token): string => {
  if (token.type === "br") return " ";
  if (token.type === "html" && token.raw.startsWith("<!--")) return "";
  return token.tokens?.length ? token.tokens.map(inline).join("") : token.text ?? token.raw;
};

/** Logical GFM cells, not columns or line wrapping from the terminal. */
export function tableText(token: Token) {
  const {header, rows} = token;
  if (!Array.isArray(header) || !header.length || !Array.isArray(rows)) return;
  return [header, ...rows].map(row => header.map((_, i) => {
    const c = row[i];
    return (c?.tokens?.length ? c.tokens.map(inline).join("") : c?.text ?? "").replace(/[\t\r\n]+/g, " ");
  }).join("\t")).join("\n");
}

function fence(raw: string) {
  const lines = lf(raw).split("\n");
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0]);
  if (!open) return;
  while (lines.length > 1 && !lines.at(-1)!.trim()) lines.pop();
  const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines.at(-1)!);
  if (lines.length > 1 && close && close[1][0] === open[1][0] && close[1].length >= open[1].length) return lines;
}

/** Match the native fenced token back to the exact physical body (with original CRLF, tabs
 * and blank lines). Only recognized Markdown container prefixes may be removed. When source
 * and render cannot be paired unambiguously, omit the action rather than copy the wrong block. */
function codeBodies(source: string, groups: Map<number, { lines: string[]; count: number }>) {
  const result = new Map<number, string[]>();
  const lines = source.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g)?.map(s => {
    const eol = /\r\n?$|\n$/.exec(s)?.[0] ?? "", raw = s.slice(0, s.length - eol.length);
    return {raw, eol, normal: normalize(raw)};
  }) ?? [];
  const starts = new Map<string, number[]>();
  for (let i = 0; i < lines.length; i++) {
    const found = /^(?:(?: *> ?)|(?: *(?:[-+*]|\d{1,9}[.)]) +))* *(?<opener>`{3,}.*|~{3,}.*)$/u.exec(lines[i].normal)?.groups?.opener;
    if (!found) continue;
    const index = starts.get(found);
    if (index) index.push(i); else starts.set(found, [i]);
  }
  let budget = 200_000;
  for (const [id, group] of groups) {
    const bodies: string[] = [];
    for (const start of starts.get(group.lines[0].trimStart()) ?? []) {
      if (start + group.lines.length > lines.length) continue;
      const body: string[] = [];
      let valid = true;
      for (let i = 0; i < group.lines.length; i++) {
        if (--budget < 0) return result;
        const row = lines[start + i], wanted = group.lines[i];
        const offset = row.normal.length - wanted.length;
        // The possible list marker is checked at the opening by the start index above.
        if (offset < 0 || !row.normal.endsWith(wanted) || (i > 0 && !/^(?: *> ?)* *$/u.test(row.normal.slice(0, offset)))) {
          valid = false; break;
        }
        if (i > 0 && i < group.lines.length - 1) {
          let at = 0, col = 0;
          while (col < offset) col += row.raw[at++] === "\t" ? 3 : 1;
          if (col !== offset) { valid = false; break; } // Do not invent part of a tab.
          body.push(row.raw.slice(at) + row.eol);
        }
      }
      if (valid) bodies.push(body.join(""));
      if (bodies.length > group.count) break;
    }
    if (bodies.length === group.count) result.set(id, bodies);
  }
  return result;
}

type RenderToken = (this: Markdown, token: Token, width: number, next?: string, context?: unknown) => string[];

/** Zero-width anchors follow the real Pi Markdown parser through wrapping, lists and quotes.
 * They're private to one verified reply component and are stripped before it leaves render(). */
export function watchMarkdown(markdown: Markdown, source: string, strip: (text: string) => string, format?: BlockFormatter) {
  const render = Reflect.get(markdown, "renderToken") as RenderToken | undefined;
  if (typeof render !== "function" || Object.hasOwn(markdown, "renderToken") || !Object.isExtensible(markdown) ||
      Reflect.get(markdown, "text") !== source.trim()) return;
  const original = source.trim(), normalized = lf(normalize(original));
  const prefix = `\x1b_ss-chat-${randomUUID()}:`;
  const marker = new RegExp(`${prefix}([habrc]?)(\\d+)\x07`, "gu");
  if (strip(`${prefix}0\x07`) !== "") return;
  const ids = new Map<string, number>();
  const data: ({kind: "code"; lines: string[]} | {kind: "table"; text: string})[] = [];
  function tagged(this: Markdown, token: Token, width: number, next?: string, context?: unknown) {
    const native = () => render!.call(this, token, width, next, context);
    const lines = token.type === "code" ? fence(token.raw) : undefined;
    if (!lines && token.type !== "table") return native();
    const key = `${token.type}:${lines ? lines.join("\n") : token.raw}`;
    let id = ids.get(key);
    if (id === undefined) {
      const text = token.type === "table" ? tableText(token) : undefined;
      if (!lines && text === undefined) return native();
      id = data.length;
      ids.set(key, id);
      data.push(lines ? {kind: "code", lines} : {kind: "table", text: text!});
    }
    const styled = format?.(this, token, width, next, context, native);
    // Pi may reuse the same token for identical blocks. The copy anchor identifies its
    // logical content; separate row marks carry the visual extent through native padding.
    if (styled?.rows.length) return styled.rows.map(({line, tone}, i) => (i === (styled.actionRow ?? 0) ? `${prefix}${id}\x07` : "") +
      (tone ? `${prefix}${tone}${styled.width}\x07` : "") + line);
    const rows = native();
    return rows.length ? [`${prefix}${id}\x07${rows[0]}`, ...rows.slice(1)] : rows;
  }
  Object.defineProperty(markdown, "renderToken", { value: tagged, configurable: true, writable: true });
  markdown.invalidate();
  return {
    markdown, source,
    strip: (rows: readonly string[]) => rows.map(line => line.replace(marker, "")),
    read(rows: readonly string[]) {
      const hits: { id: number; row: number }[] = [], spans = new Map<number, BlockSpan>();
      const clean = rows.map((line, row) => {
        let removed = 0;
        return line.replace(marker, (mark, tone: BlockTone | "", value, offset: number) => {
          if (tone) spans.set(row, {tone, at: offset - removed, width: Number(value)});
          else hits.push({id: Number(value), row});
          removed += mark.length;
          return "";
        });
      });
      const blocks: TextBlock[] = [];
      const parsed = Reflect.get(markdown, "cachedTokens")?.deref()?.source;
      // Pi's Mermaid transformer can normalize EOLs even without a diagram. That
      // must not change the bytes we extract from the actual reply.
      if (!hits.length || typeof parsed !== "string" || lf(parsed) !== normalized) return {clean, blocks, spans};
      const groups = new Map<number, {lines: string[]; count: number}>();
      for (const {id} of hits) {
        const block = data[id];
        if (block?.kind !== "code") continue;
        const group = groups.get(id);
        if (group) group.count++; else groups.set(id, {lines: block.lines, count: 1});
      }
      const bodies = groups.size ? codeBodies(original, groups) : new Map<number, string[]>(), index = new Map<number, number>();
      for (const {id, row} of hits) {
        const block = data[id];
        if (block?.kind === "table") blocks.push({kind: "table", text: block.text, row});
        else if (block?.kind === "code") {
          const i = index.get(id) ?? 0, text = bodies.get(id)?.[i];
          index.set(id, i + 1);
          if (text !== undefined) blocks.push({kind: "code", text, row});
        }
      }
      return {clean, blocks, spans};
    },
    detach() {
      if (Reflect.get(markdown, "renderToken") !== tagged) return;
      Reflect.deleteProperty(markdown, "renderToken");
      markdown.invalidate();
    },
  };
}
