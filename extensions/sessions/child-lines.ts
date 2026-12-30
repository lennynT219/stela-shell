import type { Component } from "@earendil-works/pi-tui";

export interface ChildLines {
  children?: readonly Component[];
  parts?: readonly (readonly string[])[];
  entries?: readonly ({kind: "lines"; lines: readonly string[]} | {kind: "nested"; childLines: {height: number}})[];
}

/** Accept flat (Pi 1.10) or nested (1.11+) layouts only when every output row is accounted for. */
export function childRowCounts(layout: ChildLines, total: number): number[] | undefined {
  if (!Array.isArray(layout.children)) return;
  const counts = Array.isArray(layout.entries) ? Array.from(layout.entries, entry => {
    if (entry?.kind === "lines" && Array.isArray(entry.lines)) return entry.lines.length;
    if (entry?.kind === "nested") return entry.childLines?.height;
    return undefined;
  }) : Array.isArray(layout.parts) ? Array.from(layout.parts, part => Array.isArray(part) ? part.length : undefined) : undefined;
  if (!counts || counts.length !== layout.children.length) return;
  let sum = 0;
  for (const count of counts) {
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 || count > total - sum) return;
    sum += count;
  }
  if (sum === total) return counts as number[];
}
