import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Color } from "@earendil-works/pi-tui";
import { cardEdgeGradient } from "../blocks/left-rule.ts";

export type MeterColors = Pick<typeof import("@earendil-works/pi-tui"), "colorToRgb">;
export type TextInk = "dim" | "model" | "effort" | "speed";
export type FooterPart = { ink: TextInk; text: string } | { ink: "meter"; text: string; filled: number; percent: number };
export const footerText = (text: string, ink: TextInk = "dim"): FooterPart => ({text,ink});
export const footerPlain = (parts: readonly FooterPart[]) => parts.map(p=>p.text).join("");

// A continuous, centered band: the card edge turned sideways without filling the whole row.
// The slimmer track keeps the extent legible even without color.
const fill = "▬", track = "─";
export function footerMeter(percent: number, length: number): FooterPart {
  const filled = Math.round(length * Math.min(100,Math.max(0,percent)) / 100);
  return {ink:"meter",text:fill.repeat(filled)+track.repeat(length-filled),filled,percent};
}

type Swatch = readonly [rgb: number, index: number];
interface Palette {
  track: Swatch;
  model: Swatch;
  speed: Swatch;
  meter: readonly Swatch[];
  effort: readonly Swatch[];
}
const efforts = ["minimal","low","medium","high","xhigh","max"];
const dark: Palette = {
  track:[0x858585,244], model:[0xA8A8A8,248], speed:[0x4DCFFF,45],
  meter:[[0x4DCFFF,45],[0x959DFF,147],[0xC695F3,177]],
  effort:[[0x57CEFF,81],[0x6BB8F7,75],[0x8B9BFF,105],[0xAD89F2,141],[0xC491F3,177],[0xDFACFA,219]],
};
const light: Palette = {
  track:[0x777777,243], model:[0x5F5F5F,241], speed:[0x00658B,25],
  meter:[[0x006087,25],[0x4B53AE,60],[0x7642A1,91]],
  effort:[[0x006D9C,25],[0x005789,24],[0x4656A8,61],[0x5A45A5,56],[0x6E4297,55],[0x7D368C,90]],
};

const rgbColor = (rgb: number) => ({kind:"rgb" as const,r:rgb>>16,g:rgb>>8&255,b:rgb&255});

/** Context and quota use the card-edge fade for their filled extent. */
export function paintFooter(parts: readonly FooterPart[], theme?: Theme, draw?: MeterColors): string {
  if (!theme || typeof theme.style!=="function" || process.env.NO_COLOR || process.env.TERM==="dumb") return footerPlain(parts);
  const isLight = theme.appearance==="light", p = isLight ? light : dark, indexed = theme.getColorMode()==="256color";
  const inkColor = ([rgb,index]: Swatch): Color => indexed ? {kind:"indexed",index} : rgbColor(rgb);
  const tint = (s: string, swatch: Swatch) => s ? theme.style(s,{fg:inkColor(swatch)}) : "";
  return parts.map(part=>{
    if (part.ink!=="meter") {
      if (part.ink==="dim") return theme.fg("dim",part.text);
      const ink=part.ink==="speed" ? p.speed : part.ink==="effort" ? p.effort[efforts.indexOf(part.text)] ?? p.model : p.model;
      return tint(part.text,ink);
    }
    const swatch=p.meter[part.percent<50 ? 0 : part.percent<70 ? 1 : 2], end=inkColor(swatch);
    const shade=cardEdgeGradient(draw?.colorToRgb(end) ?? rgbColor(swatch[0]),isLight);
    const last=part.filled-1;
    let result="";
    for (let at=0;at<part.filled;at++) result+=theme.style(fill,{fg:last>0 && at===last ? end : shade(at,last)});
    return result+tint(part.text.slice(part.filled),p.track);
  }).join("");
}
