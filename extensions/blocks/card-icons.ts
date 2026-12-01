import { randomBytes } from "node:crypto";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { COMPLETED_TITLES, FAMILIES, TOOLS } from "./families.ts";
import { CARD_ICON_MASKS, CARD_ICON_SIZE } from "./card-icon-art.ts";
import type { Drawing } from "./paint.ts";

type Art = keyof typeof CARD_ICON_MASKS;
const isArt = (s: string): s is Art => Object.hasOwn(CARD_ICON_MASKS,s);
const { widthPx: WIDTH, heightPx: HEIGHT } = CARD_ICON_SIZE;
const COLUMNS = 2, ROWS = 1;
const SETTINGS_KEY = "stela-card-icons";
const frameObservers = new WeakSet<object>();

/** Only our own always-zero-row widget can be ignored when docking the footer. */
export const isCardIconFrameObserver = (component: object): boolean => frameObservers.has(component);

function chunk(type: string, data: Buffer) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length); out.write(type,4,4,"ascii"); data.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4);
  return out;
}
const SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10]);
const END = chunk("IEND",Buffer.alloc(0));
const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH); header.writeUInt32BE(HEIGHT,4); header[8]=8; header[9]=6;
const HEADER = chunk("IHDR",header);

/** Fixed-size, checked-in coverage only. Tool content cannot supply art, paths, or terminal sequences. */
function tint(name: Art, rgb: string): string {
  const alpha = inflateSync(Buffer.from(CARD_ICON_MASKS[name],"base64"),{maxOutputLength:WIDTH*HEIGHT});
  const [r,g,b] = Buffer.from(rgb,"hex");
  const stride = WIDTH*4+1, pixels = Buffer.alloc(stride*HEIGHT);
  for (let y=0; y<HEIGHT; y++) for (let x=0; x<WIDTH; x++) {
    const p = y*stride+1+x*4;
    pixels[p]=r; pixels[p+1]=g; pixels[p+2]=b; pixels[p+3]=alpha[y*WIDTH+x];
  }
  return Buffer.concat([SIGNATURE,HEADER,chunk("IDAT",deflateSync(pixels)),END]).toString("base64");
}

// Pi 1.7's fullscreen viewport calls this final normalization step AFTER layout, overlays, search,
// selection and cursor extraction, but BEFORE frame diffing and Kitty placement management.
// An image emitted by a card component would instead make the whole title row non-text to Pi.
type Span = { start: number; end: number };
type MeasureSelection = (line: string, row: number, selection: unknown, minColumn?: number, maxColumn?: number) => Span;
type FullscreenFrame = TUI & {
  getSelectionColumns?: MeasureSelection;
  altScreenActive: boolean;
  imageProtocol: string | null;
  activeSearch?: unknown;
  hasActiveSelection(): boolean;
  getScreenLines(): string[];
  applyLineResets(lines: string[]): string[];
};
const fullscreen = (value: unknown): value is FullscreenFrame => {
  const t = value as Partial<FullscreenFrame> | undefined;
  return t?.mode === "fullscreen" && typeof t.altScreenActive === "boolean" &&
    typeof t.getScreenLines === "function" && typeof t.hasActiveSelection === "function" &&
    typeof t.applyLineResets === "function" && typeof t.hasOverlay === "function";
};

// Shadow only this renderer, never its prototype. Restore exactly its previous property on detach.
function replaceMethod<T extends FullscreenFrame, K extends keyof T>(host: T, key: K, replacement: T[K]) {
  const own = Object.getOwnPropertyDescriptor(host,key);
  if (own ? !(own.configurable && own.writable) : !Object.isExtensible(host)) return;
  Object.defineProperty(host,key,own ? {...own,value:replacement} : {configurable:true,writable:true,value:replacement});
  return () => {
    if (host[key] !== replacement) return;
    if (own) Object.defineProperty(host,key,own);
    else Reflect.deleteProperty(host,key);
  };
}

export function registerCardIcons(pi: ExtensionAPI, draw: Drawing): Drawing["cardIcon"] {
  const { allocateImageId, renderImage, getCellDimensions, getCapabilities } = draw;
  if (!allocateImageId || !renderImage || !getCellDimensions || !getCapabilities || process.env.NO_COLOR || process.env.TERM === "dumb") return;
  const prefix = `\x1b_ss-card:${randomBytes(8).toString("hex")}:`;
  const marker = new RegExp(`${prefix}([a-z_]+):([0-9a-f]{6}):(\\d+):(\\d+)\\x07`,"u");
  const markers = new RegExp(marker.source,"gu");
  const pngs = new Map<string,string>();
  let reference: TUI | undefined, host: FullscreenFrame | undefined, detach: (() => void) | undefined;

  const connect = (ref: TUI) => {
    // Pi's interactive facade retains its identity on a mode switch and forwards valueOf() to
    // the current renderer. Direct TUI instances return themselves. Never patch a prototype.
    const renderer: unknown = ref.valueOf();
    if (host && renderer === host) return;
    detach?.();
    if (!fullscreen(renderer) || getCapabilities().images !== "kitty") return;
    const original = renderer.applyLineResets;
    const measure = renderer.getSelectionColumns;
    let spans: Map<number,Span> | undefined;
    function observe(this: FullscreenFrame, ...args: Parameters<MeasureSelection>) {
      const span = measure!.apply(this,args);
      // Pi 1.7's paint pass supplies both clip columns and projects the selection into screen cells.
      // Clipboard reads omit the clip; their document coordinates must never be used to place a stamp.
      const [line,row,,left,right] = args;
      if (left !== undefined && right !== undefined && span.start < span.end && line.includes(prefix))
        (spans ??= new Map()).set(row,span);
      return span;
    }
    const placed: Array<{ key: string; sequence: string } | undefined> = [];
    function frame(this: FullscreenFrame, lines: string[]) {
      const selected = spans; spans = undefined; // consume only this frame, even on a text-only pass
      const text = original.call(this,lines);
      if (!text.some(line => line.includes(prefix))) return text;
      // The stop/export pass has no active alternate screen. Regular mode keeps native text scrollback.
      const graphics = this.altScreenActive && this.imageProtocol === "kitty" && getCapabilities!().images === "kitty" &&
        pi.getSettings().terminal?.showImages !== false && !this.hasOverlay() && !this.activeSearch &&
        (this.getSelectionColumns === observe || !this.hasActiveSelection());
      if (!graphics) return text.map(line => line.includes(prefix) ? line.replace(markers,"") : line);
      const { widthPx, heightPx } = getCellDimensions!(), width = this.terminal.columns;
      // At most one retained image per viewport row, even after scrolling long histories.
      placed.length=text.length;
      return text.map((line,y) => {
        if (!line.includes(prefix)) return line;
        const match = marker.exec(line);
        const name = match?.[1];
        if (!match || !name || !isArt(name) || line.includes("\x1b_G") || line.includes("\x1b]1337;File=")) return line.replace(markers,"");
        const rgb = match[2], [family,verb] = TOOLS[name];
        const icon = FAMILIES[family][0], before = line.slice(0,match.index), tail = line.slice(match.index+match[0].length);
        const plain = before+tail;
        // Clipping and composition can remove part of a label. In that case keep the original text.
        const completed = Object.hasOwn(COMPLETED_TITLES,name) ? COMPLETED_TITLES[name as keyof typeof COMPLETED_TITLES] : undefined;
        const hasLabel = tail.startsWith(`${icon} ${verb}`) || (completed !== undefined && tail.startsWith(`${icon} ${completed}`));
        if (tail.includes(prefix) || !hasLabel || draw.visibleWidth(icon) !== COLUMNS ||
            draw.visibleWidth(plain) > width) return plain.replace(markers,"");
        const x = draw.visibleWidth(before), left = x-Number(match[3]), range = selected?.get(y);
        // Select anywhere on this card's row, not necessarily its icon. A sidebar on the same row is separate.
        if (range && range.end > left && range.start < left+Number(match[4])) return plain;
        const column = x+1;
        const identity = `${name}:${rgb}`, key = `${identity}:${widthPx}:${heightPx}`;
        let stamp = placed[y];
        if (stamp?.key !== key) {
          let png = pngs.get(identity);
          if (!png) {
            png=tint(name,rgb);
            if (pngs.size >= 128) pngs.delete(pngs.keys().next().value!);
            pngs.set(identity,png);
          }
          // Distinct IDs for repeated tools on different visible rows. Pi owns cleanup/caching.
          const graphic = renderImage!(png,CARD_ICON_SIZE,{maxWidthCells:COLUMNS,maxHeightCells:ROWS,moveCursor:false,imageId:allocateImageId!()});
          if (graphic?.columns !== COLUMNS || graphic.rows !== ROWS) return plain;
          stamp = { key,sequence:graphic.sequence };
        }
        placed[y]=stamp;
        // Write the card fill across those cells first; clients that store pixels in the text grid
        // would otherwise erase the stamp. The original space after the glyph is the blank separator.
        return `${before}  ${tail.slice(icon.length)}\x1b[${column}G${stamp.sequence}`;
      });
    }
    const restoreFrame = replaceMethod(renderer,"applyLineResets",frame);
    if (!restoreFrame) return;
    const restoreSelection = typeof measure === "function" ? replaceMethod(renderer,"getSelectionColumns",observe) : undefined;
    host=renderer;
    detach=() => {
      detach=undefined; host=undefined; spans=undefined;
      restoreSelection?.(); restoreFrame();
      // Drop component caches that may still contain our invisible annotations.
      renderer.invalidate();
    };
  };

  const stop = () => { reference=undefined; detach?.(); };
  pi.on("session_start",(_e,ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget(SETTINGS_KEY,tui => {
      reference=tui; connect(tui);
      const observer = { render() { if (reference === tui) connect(tui); return []; }, invalidate() {}, dispose:stop };
      frameObservers.add(observer);
      return observer;
    },{placement:"belowEditor"});
  });
  pi.on("session_shutdown",stop);
  return (name, fallback, ink, margin=0, cardWidth) => {
    if (!reference || reference.mode !== "fullscreen" || !isArt(name)) return fallback;
    connect(reference);
    if (!host) return fallback;
    const {r,g,b}=draw.colorToRgb(ink); // Indexed themes use the same reference xterm RGB as Pi.
    // Carry cell geometry with the title: the final composed row may also contain a sidebar.
    return `${prefix}${name}:${Buffer.from([r,g,b]).toString("hex")}:${margin}:${cardWidth ?? reference.terminal.columns}\x07${fallback}`;
  };
}
