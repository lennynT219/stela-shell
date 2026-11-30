import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { Tool } from "../blocks/families.ts";
import { FRAMES, SLEEP, SPIN, THINK, TILE_COUNT, TILE_DATA, WAKE } from "./mascot-sequence-art.ts";
import { PANEL_BANDS, PANEL_PNG } from "./mascot-static-art.ts";
import { TOOL_TILES } from "./mascot-tool-art.ts";

export type Frame = number | Tool | "calm";
type Kind = "sleep" | "wake" | "calm" | "think" | "tool";
type Moment = { frame: Frame; next?: number };

function sample(steps: readonly (readonly [number, number])[], elapsed: number, duration: number, now: number): Moment {
  const pos = elapsed % duration;
  const i = steps.findLastIndex(([at]) => at <= pos);
  return { frame: steps[i][1], next: now + (steps[i + 1]?.[0] ?? duration) - pos };
}

/** Drive intervals by a monotonic clock, never by the number of renders or tool updates. */
export class MascotClock {
  private kind?: Kind;
  private since = 0;
  private wokeAt?: number;

  firstText(now: number) { this.wokeAt = now; }
  reset() { this.kind = undefined; this.wokeAt = undefined; }

  at(now: number, draft: boolean, working: boolean, tool?: Tool): Moment {
    if (!draft || working || tool || (this.wokeAt !== undefined && now - this.wokeAt >= 2500)) this.wokeAt = undefined;
    const kind: Kind = tool ? "tool" : working ? "think" : !draft ? "sleep" : this.wokeAt !== undefined ? "wake" : "calm";
    if (kind !== this.kind) { this.kind = kind; this.since = now; }
    const elapsed = Math.max(0, now - this.since);
    switch (kind) {
      case "calm": return { frame: "calm" };
      case "wake": return sample(WAKE, Math.max(0, now - this.wokeAt!), 2500, now);
      case "sleep": return sample(SLEEP, elapsed, 3200, now);
      case "think": return sample(THINK, elapsed, 2000, now);
      case "tool": {
        // Only the sign changes at a handoff, not the rotation phase.
        const poses = SPIN[tool!], pos = elapsed % 750, count = poses.length + 1;
        const i = Math.floor(pos * count / 750);
        return { frame: i === 0 ? tool! : poses[i - 1], next: now + (i + 1) * 750 / count - pos };
      }
    }
  }
}

/** Re-arm only from an actual visible render. A hidden/replaced editor cannot start a timer loop. */
export class FrameAlarm {
  private at?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  private readonly repaint: () => void;
  constructor(repaint: () => void) { this.repaint = repaint; }
  plan(next?: number) {
    if (this.disposed || this.at === next || (next !== undefined && this.at !== undefined && Math.abs(this.at-next) < 0.5)) return;
    clearTimeout(this.timer); this.at = next; this.timer = undefined;
    if (next === undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined; this.at = undefined;
      if (!this.disposed) this.repaint();
    }, Math.max(1, Math.ceil(next - performance.now())));
    this.timer.unref();
  }
  dispose() { this.plan(undefined); this.disposed = true; }
}

// Trusted build-time artwork only. No file access, image decoder or SVG execution in the editor.
const SIZE = 144, TILE = 18, SIDE = 8, ROW_BYTES = SIZE * 4 + 1;
const sig = Buffer.from([137,80,78,71,13,10,26,10]);
let bank: Buffer | undefined;
function chunk(name: string, bytes: Buffer) {
  const out = Buffer.allocUnsafe(bytes.length + 12);
  out.writeUInt32BE(bytes.length); out.write(name, 4, 4, "ascii"); bytes.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)), out.length - 4); return out;
}
const end = chunk("IEND", Buffer.alloc(0));
function png(rows: Buffer, height: number) {
  const header = Buffer.alloc(13); header.writeUInt32BE(SIZE); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([sig, chunk("IHDR", header), chunk("IDAT", deflateSync(rows, { level: 3 })), end]).toString("base64");
}

/** The four crops and the full PNG use precisely the same RGBA tiles and framing. */
export function framePNGs(frame: Frame, banded: boolean): readonly string[] {
  if (frame === "calm") return banded ? PANEL_BANDS : [PANEL_PNG];
  if (typeof frame === "string") {
    const [full, a, b] = TOOL_TILES[frame]; return banded ? [PANEL_BANDS[0], a, b, PANEL_BANDS[3]] : [full];
  }
  const grid = FRAMES[frame];
  bank ??= inflateSync(Buffer.from(TILE_DATA, "base64"), { maxOutputLength: TILE_COUNT * TILE * TILE * 4 });
  const rows = Buffer.allocUnsafe(SIZE * ROW_BYTES);
  for (let y = 0; y < SIZE; y++) {
    const start = y * ROW_BYTES + 1; rows[start - 1] = 1; // PNG Sub filter; each scanline independent.
    for (let x = 0; x < SIDE; x++) {
      const src = (grid[Math.floor(y / TILE) * SIDE + x] * TILE + y % TILE) * TILE * 4;
      bank.copy(rows, start + x * TILE * 4, src, src + TILE * 4);
    }
    for (let j = SIZE*4 - 1; j >= 4; j--) rows[start+j] -= rows[start+j-4];
  }
  if (!banded) return [png(rows, SIZE)];
  const h = SIZE / 4;
  return [0,1,2,3].map(i => png(rows.subarray(i*h*ROW_BYTES, (i+1)*h*ROW_BYTES), h));
}
