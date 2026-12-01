import type { Color, Component, Markdown } from "@earendil-works/pi-tui";

type NativeRows = readonly string[];
type Host = typeof import("@earendil-works/pi-tui");
type Ramp = (row: number, height: number) => string;
const imageRow = (s: string) => s.includes("\x1b_G") || s.includes("\x1b]1337;File=");

/** Stretch the same three resolved accent colors from the first text row to the last. Never mix
 * with the chat background. Keep the exact palette indices on terminals with a limited gamut. */
export function replyGradient(ui: Pick<Host,"backgroundAnsi" | "mixColors">, mode: Parameters<Host["backgroundAnsi"]>[1], colors: readonly Color[]): Ramp {
  const cell = (c: Color) => ui.backgroundAnsi(c,mode) + " \x1b[49m";
  const anchors = colors.map(cell);
  return (y,height) => {
    if (height === 1) return anchors[1];
    const last = height-1;
    if (mode === "256color" || y === 0 || y === last) return anchors[Math.round(2*y/last)];
    const middle = Math.floor(height/2);
    if (y === middle) return anchors[1];
    const at = y < middle ? 0 : 1, t = at === 0 ? y/middle : (y-middle)/(last-middle);
    return cell(ui.mixColors(colors[at],colors[at+1],t,"srgb"));
  };
}

/** Reply Markdown only: thinking, diagnostics, images and the host's outer spacers do not count
 * toward the gradient. Blank text rows *between* paragraphs do, as do wrapped continuations. */
export function replyLayout(ui: Pick<Host,"Markdown" | "stripTerminalSequences">, nativeRender: Markdown["render"]) {
  type Extent = { count: number; first: number; last: number };
  const extents = new WeakMap<NativeRows,Extent>(); // Pi owns immutable row arrays, reused across frames.
  function measure(lines: NativeRows): Extent {
    const found = extents.get(lines);
    if (found) return found;
    let count = 0, first = -1, last = -1;
    for (const line of lines) {
      if (imageRow(line)) continue;
      if (ui.stripTerminalSequences(line).trim()) { if (first < 0) first = count; last = count; }
      count++;
    }
    const extent = { count, first, last }; extents.set(lines,extent); return extent;
  }
  const cache = new WeakMap<Markdown, { source: NativeRows; extra: number; offset: number; height: number; ramp: Ramp; rows: NativeRows }>();
  return (children: readonly Component[], width: number, pad: number, ramp: Ramp) => {
    const extra = Math.max(0,2-pad), parts = new Map<Markdown, NativeRows>();
    let count = 0, first = -1, last = -1;
    for (const block of children) {
      if (!(block instanceof ui.Markdown)) continue;
      const lines = nativeRender.call(block,width-extra), span = measure(lines);
      parts.set(block,lines);
      if (span.first >= 0) {
        if (first < 0) first = count+span.first;
        last = count+span.last;
      }
      count += span.count;
    }
    const height = first < 0 ? 0 : last-first+1;
    let offset = -first;
    for (const [block,source] of parts) {
      const start = offset, prev = cache.get(block);
      offset += measure(source).count;
      if (prev && prev.source === source && prev.extra === extra && prev.offset === start && prev.height === height && prev.ramp === ramp) {
        parts.set(block,prev.rows); continue;
      }
      let y = start;
      const rows = source.map(line => {
        if (imageRow(line)) return line;
        const row = y++, marked = row >= 0 && row < height;
        if (!extra && (!marked || (line && !line.startsWith(" ")))) return line;
        const cell = marked ? ramp(row,height) : " ";
        return extra ? cell + (extra === 2 ? " " : "") + line : cell + line.slice(1);
      });
      cache.set(block,{ source, extra, offset:start, height, ramp, rows }); parts.set(block,rows);
    }
    return parts;
  };
}
