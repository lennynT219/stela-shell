import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Markdown } from "@earendil-works/pi-tui";
import type { BlockFormatter, BlockSpan, BlockTone, FormattedBlock, Token } from "./chat-action-content.ts";

type Drawing = Pick<typeof import("@earendil-works/pi-tui"), "backgroundAnsi" | "foregroundAnsi" | "parseColor" | "indexedColor" |
  "visibleWidth" | "stripTerminalSequences" | "sliceByColumn" | "truncateToWidth" | "wrapTextWithAnsi">;
type Swatch = readonly [rgb: string, indexed: number];

// Approved RGB samples. Indexed approximations are picked separately so the two
// body stripes and the header don't quantize to the same color.
const tables = {
  dark: {h:["#294760",24], a:["#1E2632",234], b:["#2E3F54",237], rule:["#8195AA",110], text:["#DEE0E1",255], link:["#4DCFFF",123]},
  light:{h:["#CBDFF3",153], a:["#FBFDFF",231], b:["#DDE9F7",189], rule:["#63778E",60], text:["#3B3F41",237], link:["#006087",24]},
} as const;
const sonda = {
  dark: {fill:["#252237",235], text:["#E1E5F0",188], syntaxKeyword:["#4DCFFF",45], syntaxFunction:["#8CEAFF",123],
    syntaxType:["#CBB1F4",183], syntaxString:["#E6BD77",180], syntaxNumber:["#FEC90A",220], syntaxComment:["#9693AA",246],
    syntaxVariable:["#BAC1D5",146], syntaxOperator:["#A7A9BF",248], syntaxPunctuation:["#A7A9BF",248]},
  light:{fill:["#F7F4FC",255], text:["#282C3B",235], syntaxKeyword:["#006087",25], syntaxFunction:["#254C7A",24],
    syntaxType:["#674090",54], syntaxString:["#855002",94], syntaxNumber:["#765500",58], syntaxComment:["#69667D",241],
    syntaxVariable:["#49536A",239], syntaxOperator:["#59566E",240], syntaxPunctuation:["#59566E",240]},
} as const;

const resetFG = "\x1b[39m", resetBG = "\x1b[49m", closeLink = "\x1b]8;;\x07";
const trailingGap = (next: string | undefined) => next && next !== "space" ? [{line:""}] : [];
const total = (n: number[]) => n.reduce((a,b) => a + b, 0);
const label: Readonly<Record<string,string>> = {ts:"TypeScript",tsx:"TSX",typescript:"TypeScript", js:"JavaScript",jsx:"JSX",
  javascript:"JavaScript", py:"Python",python:"Python", sh:"Shell",bash:"Bash", json:"JSON", yaml:"YAML",yml:"YAML", sql:"SQL", html:"HTML",css:"CSS", md:"Markdown",markdown:"Markdown"};

function columnWidths(natural: number[], words: number[], budget: number) {
  const base = total(words) <= budget ? words : natural.map(() => 2);
  const remaining = budget - total(base), required = natural.map((n,i) => n - base[i]);
  const need = total(required);
  if (need <= remaining) { // Only surplus needed to fit the table action is distributed.
    const extra = remaining - need, each = Math.floor(extra / base.length), rest = extra % base.length;
    return natural.map((n,i) => n + each + (i < rest ? 1 : 0));
  }
  const sizes = base.map((n,i) => n + Math.floor(remaining * required[i] / need));
  let rest = budget - total(sizes);
  for (let i = 0; rest && i < sizes.length; i++) if (sizes[i] < natural[i]) { sizes[i]++; rest--; }
  return sizes;
}

function renderTable(draw: Drawing, markdown: Markdown, token: Token, width: number, next: string | undefined, context: unknown,
  actionWidth: number): FormattedBlock | undefined {
  const {header, rows} = token, n = header?.length ?? 0, inset = "  ", gap = "  ";
  const margins = inset.length * 2 + gap.length * (n - 1), budget = width - margins;
  if (!n || !Array.isArray(rows) || budget < 2*n) return; // Let Pi choose its native narrow fallback.
  const inline = Reflect.get(markdown,"renderInlineTokens"), wrap = Reflect.get(markdown,"wrapCellText");
  if (typeof inline !== "function" || typeof wrap !== "function") return;
  const natural = Array(n).fill(2) as number[], words = natural.slice();
  const cells = [header!, ...rows].map(row => natural.map((_, i) => {
    const text: string = inline.call(markdown, row[i]?.tokens ?? [], context);
    const plain = draw.stripTerminalSequences(text);
    for (const line of plain.split("\n")) {
      natural[i] = Math.max(natural[i], draw.visibleWidth(line));
      for (const word of line.split(/\s+/u)) words[i] = Math.max(words[i], Math.min(24, draw.visibleWidth(word)));
    }
    return text;
  }));
  // Leave the chat width as a ceiling, not a target. A short table only grows
  // past its cells and margins when its copy label fits and needs the space.
  const minimum = actionWidth && actionWidth + 1 <= width ? actionWidth + 1 : 0;
  const span = Math.min(width, Math.max(margins + total(natural), minimum));
  const sizes = columnWidths(natural, words, span - margins);
  const style = (context as {stylePrefix?: string} | undefined)?.stylePrefix;
  // The first row anchors the copy action, which stays above the painted inset.
  const out: {line: string; tone?: BlockTone}[] = [{line:"", tone:"h"}];
  for (const [i,row] of cells.entries()) {
    const parts = row.map((s,j) => wrap.call(markdown,s,sizes[j],style) as string[]);
    const height = Math.max(...parts.map(p => p.length));
    const tone: BlockTone = i === 0 ? "h" : i % 2 === 1 ? "a" : "b";
    const rowInset = {line:"", tone};
    if (i > 0) out.push(rowInset);
    for (let y = 0; y < height; y++) {
      const padded: string[] = [];
      for (let j = 0; j < n; j++) {
        const text = parts[j][y] ?? "";
        const spare = sizes[j] - draw.visibleWidth(text);
        if (spare < 0 || /[\r\n]/u.test(text)) return; // No partial painting or truncating cells.
        const align = token.align?.[j], before = align === "right" ? spare : align === "center" ? Math.floor(spare / 2) : 0;
        padded.push(" ".repeat(before) + text + (text.includes("\x1b]8;") ? closeLink : "") + " ".repeat(spare-before));
      }
      const body = inset + padded.join(gap) + inset;
      out.push({line: tone === "h" ? `\x1b[1m${body}\x1b[22m` : body, tone});
    }
    if (i === 0) out.push({line:"─".repeat(span), tone:"r"});
    if (i > 0 || cells.length === 1) out.push(rowInset);
  }
  return {width: span, rows: out.concat(trailingGap(next))};
}

export interface ChatBlockVariant {
  format: BlockFormatter;
  paint(line: string, span: BlockSpan, width: number): string;
}

/** One style scope shared by the existing chat theme adapter and the reply renderer.
 * Pi still classifies the tokens. No theme object, setting, tool or Markdown source changes. */
export function createChatBlockStyle(draw: Drawing) {
  let ink: ReadonlyMap<ThemeColor,string> | undefined;
  const scoped = <T>(colors: ReadonlyMap<ThemeColor,string>, render: () => T) => {
    const previous = ink; ink = colors;
    try { return render(); } finally { ink = previous; }
  };
  const variants = new Map<string,ChatBlockVariant>();
  function forTheme(theme: Theme, actions?: Readonly<{table: number; code: number}>): ChatBlockVariant {
    const mode = theme.getColorMode(), appearance = theme.appearance === "light" ? "light" : "dark";
    const color = !process.env.NO_COLOR && process.env.TERM !== "dumb";
    const tableAction = actions?.table ?? 0, codeAction = actions?.code ?? 0;
    const key = `${color ? `${appearance}:${mode}` : "plain"}:${tableAction}:${codeAction}`, old = variants.get(key);
    if (old) return old;
    const table = tables[appearance], code = sonda[appearance];
    const pick = ([rgb,index]: Swatch) => mode === "256color" ? draw.indexedColor(index) : draw.parseColor(rgb);
    const fg = (s: Swatch) => draw.foregroundAnsi(pick(s),mode), bg = (s: Swatch) => draw.backgroundAnsi(pick(s),mode);
    const codeInk = new Map<ThemeColor,string>(), cellInk = new Map<ThemeColor,string>();
    if (color) {
      for (const [role, swatch] of Object.entries(code)) if (role !== "fill") codeInk.set(role as ThemeColor, fg(swatch));
      codeInk.set("mdCodeBlock", fg(code.text));
      codeInk.set("muted", fg(code.syntaxComment));
      // Filled rows have a different background from prose. Keep in-cell links and
      // inline code readable there; OSC 8 and Pi's inline formatting stay intact.
      for (const role of ["mdCode","mdLink","mdLinkUrl"] as const) cellInk.set(role,fg(table.link));
    }
    const blue = color ? codeInk.get("syntaxKeyword")! : "";
    const coats = color ? {
      h: [bg(table.h),fg(table.text)], a: [bg(table.a),fg(table.text)], b: [bg(table.b),fg(table.text)],
      r: [bg(table.a),fg(table.rule)], c: [bg(code.fill),fg(code.text)],
    } : undefined;
    const variant: ChatBlockVariant = {
      format(markdown, token, width, next, context, native) {
        if (!Number.isSafeInteger(width) || width < 8) return;
        if (token.type === "table") return color ? scoped(cellInk, () => renderTable(draw,markdown,token,width,next,context,tableAction)) : undefined;
        if (token.type !== "code") return;
        const original = scoped(codeInk,native), end = original.length - trailingGap(next).length - 1;
        const fence = "```";
        if (end < 2 || draw.stripTerminalSequences(original[0]) !== fence + (token.lang ?? "") || draw.stripTerminalSequences(original[end]) !== fence) {
          return {width, rows: original.map(line => ({line}))}; // Unknown rendering: do not remove anything.
        }
        const info = token.lang?.trim().split(/\s+/u,1)[0] ?? "";
        const language = /^[\w+#.-]{1,48}$/u.test(info) ? info : "";
        const lower = language.toLowerCase();
        const title = draw.truncateToWidth(Object.hasOwn(label,lower) ? label[lower] : language || "Código", width - 1);
        const titleWidth = draw.visibleWidth(title), lines = original.slice(1,end);
        const longest = lines.reduce((max,line) => Math.max(max,draw.visibleWidth(line)), 0);
        const shared = titleWidth + codeAction + 3; // insets and gap on the same row
        // When the title and button cannot share a row, the copy action can still
        // fit above the header without forcing the block to use more columns.
        const controls = codeAction && codeAction + 2 <= width ? shared <= width ? shared : codeAction + 2 : 0;
        const span = Math.min(width, Math.max(longest + 1, titleWidth + 2, controls));
        const body = lines.flatMap(line => draw.wrapTextWithAnsi(color ? line : draw.stripTerminalSequences(line),span));
        // Keep the one-row insets inside the code surface, not in the Markdown
        // gap. The copy action still belongs to the header after the top inset.
        const tone = "c" as const, inset = {line:"",tone};
        return {width: span, actionRow: 1, rows: [inset, {line: ` ${blue}${title}${color ? resetFG : ""}`, tone},
          ...body.map(line => ({line,tone})), inset, ...trailingGap(next)]};
      },
      paint(line, span, width) {
        const coat = coats?.[span.tone];
        if (!coat) return line;
        const left = line.slice(0,span.at), rest = line.slice(span.at), room = span.width;
        const limit = width - draw.visibleWidth(left), used = draw.visibleWidth(rest);
        if (room <= 0 || room > limit || used > limit) return line;
        // Only native empty padding can follow a block's extent. Don't clip a
        // neighboring glyph or paint the OSC/ANSI prefix that owns the reply edge.
        if (used > room && draw.stripTerminalSequences(draw.sliceByColumn(rest,room,used-room,true)).trim()) return line;
        const body = used <= room ? rest : draw.sliceByColumn(rest,0,room,true);
        const [fill,text] = coat;
        const styled = body.replace(/\x1b\[(?:0?|49|39|22;39|22;23;24;25;27;28;29;39)m/gu, s =>
          s + (s === resetBG ? fill : s === "\x1b[m" || s === "\x1b[0m" ? fill + text : text));
        return left + fill + text + styled + " ".repeat(Math.max(0,room - draw.visibleWidth(body))) + resetFG + resetBG + " ".repeat(Math.max(0,used-room));
      },
    };
    variants.set(key,variant);
    return variant;
  }
  return {forTheme, ink(role: ThemeColor, text: string) {
    const color = ink?.get(role);
    return color === undefined ? undefined : color + text + resetFG;
  }};
}
export type ChatBlockStyle = ReturnType<typeof createChatBlockStyle>;
