import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Image, ImageDimensions, KeybindingsManager, TUI } from "@earendil-works/pi-tui";
import type { ChatImage } from "./chat-image-clipboard.ts";
import { noticeInk } from "./editor-notice-style.ts";

export interface PreviewImage extends ChatImage { title: string; size: ImageDimensions }
export type CopyState = "pending" | "copied" | "unavailable" | "failed";
type Drawing = Pick<typeof import("@earendil-works/pi-tui"), "Image" | "allocateImageId" | "getCapabilities" | "truncateToWidth" | "visibleWidth" | "matchesKey">;

/** Bounds of a native, left-aligned Kitty Image (not the tool card, placeholder, or width limit). */
export function kittyColumns(rows: readonly string[]) {
  const first = /^\x1b_G([^;]+);/.exec(rows[0] ?? "");
  if (!first) return;
  const cols = /(?:^|,)c=([1-9]\d*)(?:,|$)/.exec(first[1]);
  const height = /(?:^|,)r=([1-9]\d*)(?:,|$)/.exec(first[1]);
  if (cols && height && Number(height[1]) === rows.length) return Number(cols[1]);
}

export const plainClick = (e: {type: string; button: string; alt: boolean; ctrl: boolean; shift: boolean}) =>
  e.type === "click" && e.button === "left" && !e.alt && !e.ctrl && !e.shift;

export function copyLabel(label: string, state?: CopyState) {
  switch (state) {
    case "pending": return "…";
    case "copied": return "✓ Copiado";
    case "unavailable": return label === "⧉ Copiar imagen" ? "No disponible" : "× Falló";
    case "failed": return "× Falló";
    default: return label;
  }
}
export const COPY_IMAGE = "⧉ Copiar imagen";

export function actionInk(theme: Theme, label: string, active = false) {
  if (active) return noticeInk(theme, "now", label);
  if (process.env.NO_COLOR || process.env.TERM === "dumb") return label;
  const light = theme.appearance === "light";
  return theme.style(label, {fg: theme.getColorMode() === "256color"
    ? {kind: "indexed", index: light ? 60 : 109}
    : {kind: "rgb", r: light ? 85 : 143, g: light ? 104 : 159, b: light ? 126 : 179}});
}

export function imageViewer(draw: Drawing, tui: TUI, theme: Theme, keys: KeybindingsManager, image: PreviewImage,
  state: () => CopyState | undefined, copy: () => void, done: () => void): Component {
  const id = draw.allocateImageId();
  let tile: Image | undefined, sizeKey = "";
  let closeX = -1, copyX = -1, copyY = -1, copyWidth = 0;
  const fit = (s: string, width: number) => draw.truncateToWidth(s, Math.max(0, width));
  const fill = (s: string, width: number) => {
    const row = s + " ".repeat(Math.max(0, width - draw.visibleWidth(s)));
    return process.env.NO_COLOR || process.env.TERM === "dumb" ? row : theme.bg("customMessageBg", row);
  };
  return {
    invalidate() { tile?.invalidate(); },
    handleInput(key) {
      if (draw.matchesKey(key, "escape") || keys.matches(key, "tui.select.cancel")) done();
      else if (keys.matches(key, "tui.select.confirm") || keys.matches(key, "app.message.copy")) copy();
    },
    handleMouse(e) {
      if (e.type === "wheel") return {handled: true, render: false};
      if (!plainClick(e)) return;
      if (e.y === 0 && e.x >= closeX && e.x < closeX + 1) { done(); return {handled: true}; }
      if (e.y === copyY && e.x >= copyX && e.x < copyX + copyWidth) { copy(); return {handled: true}; }
    },
    render(width) {
      closeX = Math.max(0, width - 2);
      const heading = fit(` ${image.title} · ${image.size.widthPx} × ${image.size.heightPx}`, Math.max(0, closeX - 1));
      const header = fill(heading + " ".repeat(Math.max(0, closeX - draw.visibleWidth(heading))) + actionInk(theme, "×", true), width);
      const height = tui.terminal.rows - 4; // Overlay margins, header and action row.
      let rows: readonly string[] = [];
      if (width >= 5 && height >= 1 && draw.getCapabilities().images === "kitty") {
        const key = `${width}:${height}`;
        if (key !== sizeKey) {
          sizeKey = key;
          tile = new draw.Image(image.data, image.mimeType, {fallbackColor: value => value},
            {maxWidthCells: width - 2, maxHeightCells: height, imageId: id}, image.size);
        }
        const parts = tile!.render(width), cols = kittyColumns(parts);
        if (cols !== undefined) {
          const left = Math.floor((width - cols) / 2);
          rows = [" ".repeat(Math.max(0, left)) + parts[0], ...parts.slice(1).map(() => fill("", width))];
        }
      }
      if (!rows.length && height >= 1) rows = [fill(fit(" Vista gráfica no disponible", width), width)];
      const raw = fit(copyLabel(COPY_IMAGE, state()), width), button = actionInk(theme, raw, true);
      copyX = Math.max(0, width - draw.visibleWidth(COPY_IMAGE) - 1);
      copyWidth = Math.min(width - copyX, draw.visibleWidth(COPY_IMAGE));
      copyY = rows.length + 1;
      const hint = copyX > 14 ? fit(" Esc: cerrar", copyX - 1) : "";
      const footer = fill(hint + " ".repeat(Math.max(0, copyX + copyWidth - draw.visibleWidth(hint) - draw.visibleWidth(button))) + button, width);
      return tui.terminal.rows >= 4 ? [header, ...rows, footer] : [header];
    },
  };
}
