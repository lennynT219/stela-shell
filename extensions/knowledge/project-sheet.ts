import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, KeybindingsManager, TUI } from "@earendil-works/pi-tui";

type Draw = Pick<typeof import("@earendil-works/pi-tui"), "Text" | "matchesKey" | "truncateToWidth">;

export function projectSheetView({ Text, matchesKey, truncateToWidth }: Draw, heading: string, content: string, valid: () => boolean, signal: AbortSignal) {
  return (tui: TUI, theme: Theme, keys: KeybindingsManager, done: (value: void) => void): Component & { dispose(): void } => {
    const document = new Text(content, 1, 0);
    let first = 0, last = 0, page = 1;
    const close = () => done(undefined);
    if (!valid()) close();
    else signal.addEventListener("abort", close, { once: true });
    const scroll = (lines: number) => {
      const next = Math.max(0, Math.min(last, first + lines));
      if (first !== next) { first = next; tui.requestRender(); }
    };
    return {
      render(width) {
        if (!valid() || width < 1) return [];
        const lines = document.render(width);
        page = Math.max(1, Math.min(22, Math.floor(tui.terminal.rows / 2) - 2));
        last = Math.max(0, lines.length - page);
        first = Math.min(last, first);
        const position = last ? ` · ${first + 1}–${Math.min(lines.length, first + page)}/${lines.length}` : "";
        return [theme.fg("accent", theme.bold(heading)), ...lines.slice(first, first + page),
          theme.fg("dim", `Solo lectura · Esc: cerrar${position}`)].map(line => truncateToWidth(line, width));
      },
      handleInput(data) {
        if (!valid() || matchesKey(data, "escape") || keys.matches(data, "tui.select.cancel") || keys.matches(data, "tui.select.confirm")) return close();
        if (keys.matches(data, "tui.select.up")) scroll(-1);
        else if (keys.matches(data, "tui.select.down")) scroll(1);
        else if (keys.matches(data, "tui.select.pageUp")) scroll(-page);
        else if (keys.matches(data, "tui.select.pageDown")) scroll(page);
      },
      handleMouse(event) {
        if (event.type === "wheel" && valid() && last) {
          scroll(Math.trunc(event.wheelDelta ?? 0));
          return { handled: true };
        }
      },
      invalidate: () => document.invalidate(),
      dispose: () => signal.removeEventListener("abort", close),
    };
  };
}

export async function showProjectSheet(ctx: ExtensionContext, title: string, body: string, current: () => boolean, signal: AbortSignal) {
  const valid = () => !signal.aborted && current();
  if (!valid()) return;
  // Display only the body, as inert text. Do not interpret terminal sequences,
  // follow links, or put this document in the chat/editor or a session entry.
  const text = body.replace(/\r\n?|[\u2028\u2029]/gu, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");
  const content = text.trim() ? text : "La ficha aún no tiene contenido.";
  const heading = `Ficha · ${title}`;
  if (ctx.mode !== "tui") {
    ctx.ui.notify(`${heading} · Solo lectura\n\n${content}`, "info");
    return;
  }

  const draw = await import("@earendil-works/pi-tui");
  if (!valid()) return;
  await ctx.ui.custom<void>(projectSheetView(draw, heading, content, valid, signal));
}
