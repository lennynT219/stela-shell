import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Installation } from "./store.ts";

export type BrowserDraw = Pick<typeof import("@earendil-works/pi-tui"), "matchesKey" | "truncateToWidth" | "visibleWidth" | "wrapTextWithAnsi">;
export type Navigation = { query: string; selected?: string };
type Entry = { item: Installation; label: string; state: string };
type Sheet = { entry: Entry; status: string; actions: string[] };
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");

/** Only returns a menu choice. Permission and package review stay in the host selectors. */
export function browsePlugins(ctx: ExtensionContext, draw: BrowserDraw, nav: Navigation, entries: Entry[],
  commands: string[], signal: AbortSignal, sheet?: Sheet) {
  const { matchesKey, truncateToWidth: clip, visibleWidth, wrapTextWithAnsi: wrap } = draw;
  return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
    const close = () => done(undefined);
    signal.addEventListener("abort", close, { once: true });
    const accent = (s: string) => theme.fg("accent", s);
    const dim = (s: string) => theme.fg("dim", s);
    const filtered = () => entries.filter(({ item }) => fold(`${item.id} ${item.version} ${item.publisher}`).includes(fold(nav.query)));
    let shown = filtered(), action = 0, page = 1;
    let index = Math.max(0, shown.findIndex(e => e.item.id === (sheet?.entry.item.id ?? nav.selected)));
    if (sheet && !shown.includes(sheet.entry)) {
      nav.query = ""; shown = entries; index = shown.indexOf(sheet.entry);
    }
    const count = () => shown.length + (nav.query ? 0 : commands.length);
    function remember() { nav.selected = shown[index]?.item.id; }
    function search(value: string) {
      nav.query = [...clean(value)].slice(0, 64).join("");
      shown = filtered(); index = 0; remember();
    }
    function move(delta: number) {
      if (sheet) action = Math.max(0, Math.min(sheet.actions.length - 1, action + delta));
      else { index = Math.max(0, Math.min(count() - 1, index + delta)); remember(); }
    }
    function confirm() {
      if (sheet) return done(sheet.actions[action]);
      if (!count()) return;
      remember(); done(shown[index]?.label ?? commands[index - shown.length]);
    }
    return {
      invalidate() {},
      dispose() { signal.removeEventListener("abort", close); },
      handleInput(data: string) {
        if (signal.aborted) return;
        if (matchesKey(data, "escape") || keys.matches(data, "tui.select.cancel")) {
          if (sheet || !nav.query) return close();
          const id = nav.selected; search(""); index = Math.max(0, shown.findIndex(e => e.item.id === id)); remember();
        } else if (keys.matches(data, "tui.select.confirm")) return confirm();
        else if (keys.matches(data, "tui.select.up")) move(-1);
        else if (keys.matches(data, "tui.select.down")) move(1);
        else if (keys.matches(data, "tui.select.pageUp")) move(-page);
        else if (keys.matches(data, "tui.select.pageDown")) move(page);
        else if (sheet && matchesKey(data, "left")) return close();
        else if (!sheet && matchesKey(data, "right") && shown[index]) return confirm();
        else if (!sheet && matchesKey(data, "backspace")) search([...nav.query].slice(0, -1).join(""));
        else if (!sheet && data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~")) search(nav.query + data.slice(6, -6));
        else if (!sheet && /^[\p{L}\p{M}\p{N} ._@+-]+$/u.test(data)) search(nav.query + data);
        else return;
        tui.requestRender();
      },
      render(width: number) {
        if (signal.aborted || width < 1) return [];
        const wide = width >= 84;
        const left = wide ? Math.min(46, Math.floor(width * .43)) : width;
        const right = wide ? width - left - 3 : width;
        const height = Math.max(3, Math.min(20, tui.terminal.rows - 8));
        const current = sheet?.entry ?? shown[index];
        const head = accent(theme.bold(`Plugins · Terceros · Instalados: ${entries.length}`));
        const list = [nav.query ? `Buscar: ${nav.query}` : dim("Buscar: escribe para filtrar")];
        const size = Math.max(1, height - 1);
        const first = Math.max(0, Math.min(index - Math.floor(size / 2), count() - size));
        if (!count()) list.push(dim("Sin coincidencias"));
        for (let i = first; i < Math.min(count(), first + size); i++) {
          const e = shown[i];
          const label = e ? `${e.item.id} ${e.item.version} · ${e.state}` : commands[i - shown.length];
          list.push(i === index ? accent(`→ ${label}`) : `  ${label}`);
        }
        const detail: string[] = [];
        if (current) {
          const { item } = current;
          detail.push(accent(theme.bold(`${item.id} ${item.version} · Tercero`)), sheet?.status ?? current.state);
          if (!sheet || wide && height >= 14) {
            const origin = !item.distribution ? "Carpeta" : item.source.startsWith("https:") ? "GitHub Releases" : item.source.endsWith(".json") ? "Índice local" : "Archivo local";
            detail.push(dim(`Autor declarado: ${clean(item.publisher)}`), dim(`${origin} · ${item.distribution?.target ?? "local"}`));
          }
          if (sheet) {
            const lines = sheet.actions.map((a, i) => wrap(`${i === action ? "→" : " "} ${a}`, Math.max(1, right)).map(s => i === action ? accent(s) : s));
            const available = Math.max(1, height - detail.length);
            let start = action, used = lines[action].length;
            while (start && used + lines[start - 1].length <= available) used += lines[--start].length;
            detail.push(...lines.slice(start).flat().slice(0, available));
            page = Math.max(1, available - 1);
          } else detail.push("", dim("Intro: ver acciones"));
        } else if (count()) detail.push(accent(commands[index - shown.length]), dim("Intro: continuar"));
        if (!sheet) page = size;
        const lines = wide ? Array.from({ length: Math.max(list.length, detail.length) }, (_, i) => {
          const text = clip(list[i] ?? "", left);
          return text + " ".repeat(Math.max(0, left - visibleWidth(text))) + dim(" │ ") + (detail[i] ?? "");
        }) : sheet ? detail : list;
        const hint = sheet ? "↑↓ Elegir · Intro · Esc Volver" : `↑↓ · Intro · Esc ${nav.query ? "Limpiar" : "Cerrar"}`;
        return [head, ...lines, dim(hint)].map(line => clip(line, width));
      },
    };
  });
}
