import type { Theme } from "@earendil-works/pi-coding-agent";

type NoticeTheme = Pick<Theme, "appearance" | "fg"> & Partial<Pick<Theme, "style" | "getColorMode">>;
const hues = {
  now:      { dark: 0x4dcfff, light: 0x006087, indexedDark: 45,  indexedLight: 25 },
  later:    { dark: 0xcbb1f4, light: 0x674090, indexedDark: 183, indexedLight: 54 },
  recovery: { dark: 0xf0c766, light: 0x715500, indexedDark: 222, indexedLight: 58 },
} as const;
type NoticeRole = keyof typeof hues | "muted" | "text";

export function noticeInk(theme: NoticeTheme, role: NoticeRole, text: string): string {
  if (!text || process.env.NO_COLOR || process.env.TERM === "dumb") return text;
  if (role === "text" || role === "muted") return theme.fg(role, text);
  if (!theme.style) return theme.fg(role === "now" ? "accent" : role === "recovery" ? "warning" : "muted", text);
  const hue = hues[role], light = theme.appearance === "light", rgb = light ? hue.light : hue.dark;
  return theme.style(text, { fg: theme.getColorMode?.() === "256color"
    ? { kind: "indexed", index: light ? hue.indexedLight : hue.indexedDark }
    : { kind: "rgb", r: rgb >> 16, g: rgb >> 8 & 255, b: rgb & 255 } });
}

export function editorKeyLabel(key: string): string {
  return key.split("+").map(part => {
    switch (part.toLowerCase()) {
      case "enter": case "return": return "Intro";
      case "up": return "↑";
      case "down": return "↓";
      case "left": return "←";
      case "right": return "→";
      case "escape": case "esc": return "Esc";
      case "pageup": return "RePág";
      case "pagedown": return "AvPág";
      case "space": return "Espacio";
      case "backspace": return "Retroceso";
      case "delete": return "Supr";
      case "home": return "Inicio";
      case "end": return "Fin";
      default: return part.charAt(0).toUpperCase() + part.slice(1);
    }
  }).join("+");
}

type NoticeDrawing = Pick<typeof import("@earendil-works/pi-tui"), "visibleWidth" | "stripTerminalSequences">;

/** Only the native top row of our own editor is passed here, never user text.
 * Keep diagnostic/overflow rows native and keep Pi's own spinner and cadence. */
export function editorNoticeRows(native: string | undefined, hints: readonly string[], width: number, theme: NoticeTheme, draw: NoticeDrawing): string[] {
  const status = native === undefined ? null : /^ *([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]) Working *(?:(↑ \d+ more) *)?$/u.exec(draw.stripTerminalSequences(native));
  const gutter = " ", gap = noticeInk(theme, "muted", " · ");
  const fits = (s: string) => draw.visibleWidth(s) <= width;
  const work = status ? gutter + noticeInk(theme, "now", `${status[1]} Trabajando`) : undefined;
  // Preserve Pi's overflow marker on the same row when it fits; otherwise leave the whole native row intact.
  const overflow = status?.[2] ? `    ${status[2]}` : "";
  const busy = work && fits(work + overflow) ? work + (overflow ? noticeInk(theme, "muted", overflow) : "") : native;
  if (!hints.length) return busy ? [busy] : [];
  const combined = hints.join(gap);
  if (busy && busy === work && fits(busy + gap + combined)) return [busy + gap + combined];
  const rows = busy ? [busy] : [];
  if (fits(gutter + combined)) rows.push(gutter + combined);
  else for (const hint of hints) if (fits(gutter + hint)) rows.push(gutter + hint);
  return rows;
}
