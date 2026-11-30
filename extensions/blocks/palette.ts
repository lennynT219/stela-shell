import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Color, OkhslChannels } from "@earendil-works/pi-tui";
import { FAMILIES, type Family } from "./families.ts";

export type ColorTools = Pick<typeof import("@earendil-works/pi-tui"), "colorToOkhsl" | "okhslColor" | "colorToRgb" | "foregroundAnsi">;
export type CardSurface = Family | "readGroup";
interface CardPalette {
  families: Record<Family, { fg: Color; bg: Color }>;
  readGroup: Color;
  details: Record<CardSurface, Color>;
  codeChildTitles: Partial<Record<Family, Color>>;
  text: Color; warning: Color; error: Color; added: Color;
}

// The approved dark/light fills. Indexed equivalents are chosen together so automatic
// quantization cannot merge cards with one another or with the sent message.
const FILLS = {
  readGroup: [0x174e5e, 0xcdeffb, 23, 159],
  files:     [0x2e4056, 0xc9d5e4, 60, 146],
  web:       [0x073d53, 0xaadaf2, 25, 117],
  sessions:  [0x2d5374, 0xc2e2ff, 26, 153],
  terminal:  [0x4c2e58, 0xe8cff2, 53, 225],
  other:     [0x44525b, 0xd4e1e9, 61, 152],
  code:      [0x192d51, 0xb0c3e5, 18, 110],
  knowledge: [0x3d4166, 0xc7cdfb, 55, 147],
  memory:    [0x382851, 0xcabde5, 54, 183],
  tasks:     [0x524d70, 0xe6e3ff, 97, 189],
  images:    [0x643f63, 0xe6b7e3, 96, 182],
} satisfies Record<CardSurface, [darkRgb: number, lightRgb: number, darkIndex: number, lightIndex: number]>;

// Keep titles distinct after xterm quantization. Some bright dark-mode fills
// need a near-white ink because the color cube has no light enough purple.
const INDEXED_INK = {
  files:     [159, 18, 195, 17],
  web:       [87, 23, 159, 17],
  sessions:  [123, 24, 195, 23],
  terminal:  [225, 90, 182, 60],
  other:     [195, 17, 255, 24],
  code:      [117, 19, 110, 18], // Keep detail blue distinct from glacier ink (152).
  knowledge: [153, 55, 146, 54],
  memory:    [189, 54, 183, 53],
  tasks:     [231, 56, 195, 55],
  images:    [255, 53, 195, 90],
} satisfies Record<Family, [darkTitle: number, lightTitle: number, darkDetail: number, lightDetail: number]>;
const READ_GROUP_INK = [152, 25] as const;

// Only the lighter indexed theme needs child-title alternatives on the deeper
// Codemode blue. Keep distinct inks without changing the standalone cards.
const LIGHT_INDEXED_CODE_CHILD_TITLES = {
  web: 20, sessions: 236, terminal: 233, knowledge: 235, tasks: 234,
} satisfies Partial<Record<Family, number>>;

export const cardSurface = (family: Family, grouped: boolean): CardSurface => grouped && family !== "code" ? "readGroup" : family;
export const surfaceBackground = (p: CardPalette, surface: CardSurface) => surface === "readGroup" ? p.readGroup : p.families[surface].bg;
export const surfaceTitle = (p: CardPalette, surface: CardSurface, family: Family): Color =>
  (surface === "code" ? p.codeChildTitles[family] : undefined) ?? p.families[family].fg;
function fill(surface: CardSurface, light: boolean, indexed: boolean): Color {
  const [darkRgb, lightRgb, darkIndex, lightIndex] = FILLS[surface];
  if (indexed) return { kind: "indexed", index: light ? lightIndex : darkIndex };
  const rgb = light ? lightRgb : darkRgb;
  return { kind: "rgb", r: rgb >>> 16, g: (rgb >>> 8) & 255, b: rgb & 255 };
}
// Pi replaces theme.colors on a theme or terminal-palette change. Do not cache ANSI strings by theme name.
const cache = new WeakMap<Theme["colors"], CardPalette>();

/** Stela's card colors; semantic notices and recorded diff marks retain their own inks. */
export function cardPalette(theme: Theme, ui: ColorTools): CardPalette {
  const colors = theme.colors;
  const previous = cache.get(colors);
  if (previous) return previous;
  const light = theme.appearance === "light", mode = theme.getColorMode(), indexed = mode === "256color";
  const unspecified = theme.getBgAnsi("toolSuccessBg") === "\x1b[49m";
  const accent = unspecified ? (light ? {s:.60,l:.46} : {s:.50,l:.67}) : ui.colorToOkhsl(colors.accent);
  const roles = Object.keys(FAMILIES) as Family[];
  const surfaces = Object.fromEntries(roles.map(f => [f,fill(f,light,indexed)])) as Record<Family, Color>;
  const readGroup = fill("readGroup",light,indexed);

  // Adjust lettering only when necessary, without brightening the panels. In indexed mode measure Pi's
  // actual quantized xterm color (not the requested RGB). A terminal can still redefine its palette.
  const displayed = (c: Color) => {
    const index = mode === "256color" ? /^\x1b\[38;5;(\d+)m$/.exec(ui.foregroundAnsi(c,mode)) : null;
    return ui.colorToRgb(index ? {kind:"indexed",index:Number(index[1])} : c);
  };
  const luminance = (c: Color) => {
    const {r,g,b} = displayed(c);
    const linear = (v: number) => { const n = v/255; return n<=.04045 ? n/12.92 : ((n+.055)/1.055)**2.4; };
    return .2126*linear(r) + .7152*linear(g) + .0722*linear(b);
  };
  const bases = Object.fromEntries(roles.map(f => [f,luminance(surfaces[f])])) as Record<Family,number>;
  const readable = (seed: OkhslChannels, on: number[]) => {
    let {h,s,l} = seed;
    // Choose the better endpoint even for a custom theme with a middle-gray panel.
    const end = (1.05/(Math.max(...on)+.05) >= (Math.min(...on)+.05)/.05) ? 1 : 0;
    for (;;) {
      const color = ui.okhslColor(h,s,l), ink = luminance(color);
      if (l === end || on.every(bg => (Math.max(ink,bg)+.05)/(Math.min(ink,bg)+.05) >= 4.5)) return color;
      l = end === 1 ? Math.min(1,l+.015) : Math.max(0,l-.015);
    }
  };
  const groupBase = luminance(readGroup);
  const indexedInk = (onDark: number, onLight: number): Color => ({ kind: "indexed", index: light ? onLight : onDark });
  const detail = (h: number, base: number) => readable({h,s:.31,l:light?.37:.81},[base]);
  const families = Object.fromEntries(roles.map(f => {
    const [darkTitle,lightTitle] = INDEXED_INK[f];
    return [f,{
      bg: surfaces[f],
      fg: indexed ? indexedInk(darkTitle,lightTitle)
        : readable({h:FAMILIES[f][1],s:f==="other"?.48:.67,l:light?.32:.80},[bases[f],bases.code,groupBase]),
    }];
  })) as CardPalette["families"];
  const details = {
    ...Object.fromEntries(roles.map(f => {
      const [, , darkDetail,lightDetail] = INDEXED_INK[f];
      return [f,indexed ? indexedInk(darkDetail,lightDetail) : detail(FAMILIES[f][1],bases[f])];
    })) as Record<Family,Color>,
    readGroup: indexed ? indexedInk(...READ_GROUP_INK) : detail(221,groupBase),
  };
  const all = [...Object.values(bases),groupBase];
  const ink = (token: "toolOutput" | "warning" | "error", fallback: OkhslChannels) => readable(unspecified ? fallback : ui.colorToOkhsl(colors[token]),all);
  const codeChildTitles = light && indexed ? Object.fromEntries(Object.entries(LIGHT_INDEXED_CODE_CHILD_TITLES)
    .map(([family,index]) => [family,{ kind:"indexed", index } as const])) : {};
  const result = { families, readGroup, details, codeChildTitles, text: ink("toolOutput",{h:229,s:.06,l:accent.l}),
    warning: ink("warning",{h:83,s:.85,l:accent.l}), error: ink("error",{h:20,s:.72,l:accent.l}),
    // Keep the established green and its contrast references, including mulberry (now Terminal).
    added: readable({...accent,h:158},[bases.sessions,bases.terminal,groupBase]) };
  cache.set(colors,result);
  return result;
}
