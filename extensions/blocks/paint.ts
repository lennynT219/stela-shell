import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Color, Component } from "@earendil-works/pi-tui";
import { cardWords, FAMILIES, type Family, type Line, type Tool } from "./families.ts";
import { paintLeftRule } from "./left-rule.ts";
import { cardPalette, cardSurface, surfaceBackground, surfaceTitle, type CardSurface, type ColorTools } from "./palette.ts";

export interface Drawing extends ColorTools {
  visibleWidth(text: string): number;
  truncateToWidth(text: string, width: number, ellipsis?: string): string;
  wrapTextWithAnsi(text: string, width: number): string[];
  getCapabilities?(): { images: string | null };
  allocateImageId?: typeof import("@earendil-works/pi-tui").allocateImageId;
  getCellDimensions?: typeof import("@earendil-works/pi-tui").getCellDimensions;
  renderImage?: typeof import("@earendil-works/pi-tui").renderImage;
  cardIcon?(tool: Tool, fallback: string, ink: Color, margin?: number, cardWidth?: number): string;
  highlightCode?(code: string, language?: string): string[];
  getLanguageFromPath?(path: string): string | undefined;
}
export const empty: Component = { render: () => [], invalidate() {} };
export function titleIcon(draw: Drawing, family: Family, tool: Tool | undefined, ink: Color, margin?: number, width?: number) {
  const fallback = FAMILIES[family][0];
  return tool && draw.cardIcon ? draw.cardIcon(tool,fallback,ink,margin,width) : fallback;
}
export type CardLayout = "individual" | "group";
const SEP = " · ";
export const flag = (r: Line) => r.level === "error" ? "✗" : r.level === "warn" ? "!" : r.level === "pending" ? "…" : "";
// Bidi/control bytes in persisted messages/results are not terminal instructions. Keep paragraph structure in expanded text.
export function literal(s: string) { return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}]/gu,c => [...c].map(k => `\\u{${k.codePointAt(0)!.toString(16)}}`).join("")); }

/** Folded and expanded cards share one frame. Pi owns the separate gap between tools. */
export function cardFrame(draw: Drawing, theme: Theme, surface: CardSurface, width: number, pad: number) {
  const p = cardPalette(theme,draw), bg = surfaceBackground(p,surface), detail = p.details[surface];
  // Respect outputPad=0 and leave room for actual text when the Panel makes the chat very narrow.
  const margin = pad > 0 ? Math.min(4, pad + (width >= 64 ? 2 : width >= 32 ? 1 : 0), Math.floor(width/8)) : 0;
  const room = Math.max(1,width - 2*margin), inset = Math.min(3,Math.max(0,room-12));
  const size = draw.visibleWidth;
  const solid = (row: string) => theme.style(row,{bg});
  const soft = (s: string) => s ? theme.style(s,{fg:detail}) : "";
  const action = (family: Family, label: string, tool?: Tool) => {
    const fg = surfaceTitle(p,surface,family);
    return theme.style([titleIcon(draw,family,tool,fg,margin,width),label].filter(Boolean).join(" "),{fg,bold:true});
  };
  const notice = (r: Line) => {
    const s = [flag(r),r.notice].filter(Boolean).join(" ");
    return s ? theme.style(s,{fg:r.level === "error" ? p.error : r.level === "warn" ? p.warning : p.text}) : "";
  };
  function lines(styled: string, indent = 0, expanded?: boolean): string[] {
    const glyph = expanded ? "▾" : "▸";
    const mark = expanded !== undefined && room >= 12 && size(glyph) === 1 ? glyph : "";
    const available = Math.max(1,room-indent-(mark ? 2 : 0));
    const wrapped = size(styled) <= available ? [styled] : draw.wrapTextWithAnsi(styled,available);
    return wrapped.map((part,i) => {
      // Only Pi's own styles/highlighting can contribute SGR. A syntax reset must not punch a hole in the fill.
      const text = draw.truncateToWidth(part,available,"…").replace(/\x1b\[(?:0|49)?m/gu,"\x1b[22;23;24;39m");
      const triangle = i === 0 ? mark : "";
      return " ".repeat(margin+indent) + text + " ".repeat(Math.max(0,room-indent-size(text)-triangle.length)) +
        soft(triangle) + " ".repeat(margin);
    });
  }
  function subject(r: Pick<Line,"family" | "subject">): string[] {
    if (!r.subject) return [];
    if (r.family !== "files" || size(r.subject) <= room-inset) return lines(soft(r.subject),inset);
    // Prefer a pathname boundary without losing a separator or making up an ellipsis. Pi wraps long components.
    const parts: string[] = []; let current = "";
    for (const part of r.subject.split(/(?<=[/\\])/u)) {
      if (current && size(current+part) > room-inset) { parts.push(current); current = ""; }
      current += part;
    }
    if (current) parts.push(current);
    return parts.flatMap(s => lines(soft(s),inset));
  }
  function finish(rows: string[]) {
    if (!rows.length) return [];
    const blank = " ".repeat(width);
    return paintLeftRule(draw,theme,bg,[blank,...rows,blank],margin);
  }
  return {p, room, inset, size, soft, action, notice, lines, subject, finish, solid};
}
type Frame = ReturnType<typeof cardFrame>;

/** Don't turn a cramped folded viewport into a column of individual letters or cut a qualified receipt into success. */
function narrowLine(f: Frame, r: Line): string[] {
  const mark=flag(r), full=f.notice(r) || f.action(r.family,r.verb,r.tool);
  if (f.size(full)<=f.room) return f.lines(full);
  if (!mark) return f.lines(f.soft(f.room>=11 ? "Ver detalle" : "…"));
  const hint=r.level === "error" ? "Ver error" : r.level === "warn" ? "Ver aviso" : "En curso";
  return f.lines(f.notice({...r,notice:f.size(mark+" "+hint)<=f.room ? hint : ""}));
}
function childLines(f: Frame, row: Line): string[] {
  const r=cardWords(row);
  if (f.room<12) return narrowLine(f,r);
  const title=f.action(r.family,r.verb,r.tool), state=f.notice(r);
  // Members are detail, not new cards. Put a whole notice next to its action if it fits; otherwise
  // start it underneath. The target stays visible even at 38 columns, with no spacer before the next child.
  if (state) {
    const same = title+"  "+state;
    const head = f.size(same)<=f.room ? f.lines(same) : [...f.lines(title),...f.lines(state,f.inset)];
    return [...head,...f.subject(r)];
  }
  const joined = title+(r.subject ? f.soft((r.groupCount || /^[→×]/u.test(r.subject) ? " " : SEP)+r.subject) : "");
  return f.size(joined)<=f.room ? f.lines(joined) : [...f.lines(title),...f.subject(r)];
}

function rootLines(f: Frame, rows: readonly Line[], expanded?: boolean): string[] {
  if (f.room<12 && !expanded) return rows.flatMap(row=>narrowLine(f,cardWords(row)));
  const [root,...children]=rows, r=cardWords(root), script=r.family === "code";
  const inTitle=script || !!r.groupCount;
  let title=f.action(r.family,r.verb,r.tool)+(inTitle && r.subject ? f.soft((r.groupCount ? " " : SEP)+r.subject) : "");
  const body: string[]=[];
  const state=f.notice(r);
  if (script && state && (!r.subject || f.size(title+SEP+state)+2<=f.room)) title+=f.soft(SEP)+state;
  else if (state) {
    // Qualifiers (unconfirmed, paused, denied, etc.) are text, never inferred from the color or the title.
    const pair=r.subject && !inTitle ? f.soft(r.subject+SEP)+state : "";
    if (pair && f.size(pair)<=f.room-f.inset) body.push(...f.lines(pair,f.inset));
    else { body.push(...f.lines(state,f.inset)); if (!inTitle) body.push(...f.subject(r)); }
  } else if (!inTitle) body.push(...f.subject(r));
  for (const child of children) body.push(...childLines(f,child));
  return f.lines(title,0,expanded).concat(body);
}

/** One action or group member, without a card-level edge. */
export function paint(draw: Drawing, theme: Theme, row: Line, width: number, pad = 0, layout: CardLayout = "individual", expanded = false,
  surface: CardSurface = cardSurface(row.family,layout === "group")): string[] {
  if (width < 1) return [];
  const f=cardFrame(draw,theme,surface,width,pad);
  const rows = layout === "group" && row.family !== "code" ? childLines(f,row) : rootLines(f,[row],expanded);
  return rows.map(f.solid);
}
export function paintCard(draw: Drawing, theme: Theme, rows: readonly Line[], width: number, pad: number,
  layout: CardLayout = "individual", expanded = false, disclosure = true): string[] {
  if (width < 1 || !rows.length) return [];
  const f=cardFrame(draw,theme,cardSurface(rows[0].family,layout === "group"),width,pad);
  return f.finish(rootLines(f,rows,disclosure ? expanded : undefined));
}

export const lineBlock = (draw: Drawing, theme: Theme, row: Line, pad = 0): Component => ({
  render: w => paintCard(draw,theme,[row],w,pad,"individual",false,false), invalidate() {},
});
