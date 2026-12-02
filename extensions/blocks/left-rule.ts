import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Color } from "@earendil-works/pi-tui";
import type { ColorTools } from "./palette.ts";

type RGB = ReturnType<ColorTools["colorToRgb"]>;

// Preserve the fill's HSL hue. The mockup uses a lighter, slightly richer version in dark mode,
// and a darker one in light mode. Achromatic fills remain achromatic.
function leadingTint(base: RGB, light: boolean): RGB {
  const hi = Math.max(base.r, base.g, base.b), lo = Math.min(base.r, base.g, base.b), delta = hi - lo;
  const l = (hi + lo) / 510, s = delta ? delta / (255 - Math.abs(hi + lo - 255)) : 0;
  const level = light ? l * .45 : l + (1 - l) * .64;
  const chroma = (1 - Math.abs(2 * level - 1)) * Math.min(1, s * 1.4);
  const channel = (v: number) => Math.round(255 * (level + (delta ? (v - lo) / delta - .5 : 0) * chroma));
  return { r: channel(base.r), g: channel(base.g), b: channel(base.b) };
}

/** Sample the edge from its leading tint towards the solid fill, along either axis. */
export function cardEdgeGradient(base: RGB, light: boolean): (at: number, last: number) => Color {
  const start = leadingTint(base, light);
  return (at, last) => {
    const t = last > 0 ? (at / last) ** 1.22 : 0;
    const mix = (key: keyof RGB) => Math.round(start[key] + (base[key] - start[key]) * t);
    return { kind: "rgb", r: mix("r"), g: mix("g"), b: mix("b") };
  };
}

/** Paint the final, wrapped card once. With a margin, column zero on every row is a literal space
 * owned by cardFrame, not part of a label, escape sequence or pictogram. */
export function paintLeftRule(ui: Pick<ColorTools, "colorToRgb">, theme: Theme, fill: Color, rows: string[], margin: number): string[] {
  const solid = (row: string) => theme.style(row, { bg: fill });
  const last = rows.length - 1;
  if (margin < 1 || last < 0 || process.env.NO_COLOR || process.env.TERM === "dumb") return rows.map(solid);

  const shade = cardEdgeGradient(ui.colorToRgb(fill), theme.appearance === "light");
  return rows.map((row, y) => {
    // The endpoint is the actual fill, including its exact index in a 256-color terminal.
    if (last > 0 && y === last) return solid(row);
    return theme.style(" ", { bg: shade(y, last) }) + solid(row.slice(1));
  });
}
