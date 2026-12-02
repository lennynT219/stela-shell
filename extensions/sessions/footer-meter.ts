import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Color } from "@earendil-works/pi-tui";

export type TextInk = "dim" | "model" | "effort" | "speed";
export type FooterPart = { ink: TextInk; text: string } | { ink: "meter"; text: string; filled: number; percent: number };
export const footerText = (text: string, ink: TextInk = "dim"): FooterPart => ({text,ink});
export const footerPlain = (parts: readonly FooterPart[]) => parts.map(p=>p.text).join("");

export function footerMeter(percent: number, length: number): FooterPart {
  const filled = Math.round(length * Math.min(100,Math.max(0,percent)) / 100);
  return {ink:"meter",text:"█".repeat(filled)+"░".repeat(length-filled),filled,percent};
}

type Swatch = readonly [rgb: number, index: number];
interface Palette {
  track: Swatch;
  model: Swatch;
  speed: Swatch;
  meter: readonly (readonly Swatch[])[];
  effort: readonly Swatch[];
}
const efforts = ["minimal","low","medium","high","xhigh","max"];
const dark: Palette = {
  track:[0x858585,244], model:[0xA8A8A8,248], speed:[0x4DCFFF,45],
  meter:[
    [[0x299DF0,39],[0x4DCFFF,45],[0x8CEAFF,123]],
    [[0x788BFF,105],[0x959DFF,147],[0xB0B6FF,189]],
    [[0xAD76E8,141],[0xC695F3,177],[0xE1BAFA,225]],
  ],
  effort:[[0x57CEFF,81],[0x6BB8F7,75],[0x8B9BFF,105],[0xAD89F2,141],[0xC491F3,177],[0xDFACFA,219]],
};
const light: Palette = {
  track:[0x777777,243], model:[0x5F5F5F,241], speed:[0x00658B,25],
  meter:[
    [[0x00558E,19],[0x006087,25],[0x17688B,24]],
    [[0x3C479F,56],[0x4B53AE,60],[0x5B61B2,62]],
    [[0x613787,54],[0x7642A1,91],[0x8750A5,96]],
  ],
  effort:[[0x006D9C,25],[0x005789,24],[0x4656A8,61],[0x5A45A5,56],[0x6E4297,55],[0x7D368C,90]],
};

/** The same three bands and cell rounding apply to context and the observed quota. */
export function paintFooter(parts: readonly FooterPart[], theme?: Theme): string {
  if (!theme || typeof theme.style!=="function" || process.env.NO_COLOR || process.env.TERM==="dumb") return footerPlain(parts);
  const p = theme.appearance==="light" ? light : dark, indexed = theme.getColorMode()==="256color";
  const tint = (s: string, [rgb,index]: Swatch) => {
    if (!s) return "";
    const fg: Color = indexed ? {kind:"indexed",index} : {kind:"rgb",r:rgb>>16,g:rgb>>8&255,b:rgb&255};
    return theme.style(s,{fg});
  };
  return parts.map(part=>{
    if (part.ink!=="meter") {
      if (part.ink==="dim") return theme.fg("dim",part.text);
      const ink=part.ink==="speed" ? p.speed : part.ink==="effort" ? p.effort[efforts.indexOf(part.text)] ?? p.model : p.model;
      return tint(part.text,ink);
    }
    const stops=p.meter[part.percent<50 ? 0 : part.percent<70 ? 1 : 2];
    let result="";
    for (let at=0;at<part.filled;at++) {
      const index=part.filled===1 ? 1 : Math.round(2*at/(part.filled-1));
      result+=tint("█",stops[index]);
    }
    return result+tint(part.text.slice(part.filled),p.track);
  }).join("");
}
