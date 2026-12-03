import type { BashExecutionComponent, CustomEditor, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Container, TUI } from "@earendil-works/pi-tui";
import { editorKeyLabel, noticeInk } from "./editor-notice-style.ts";

type Drawing = Pick<typeof import("@earendil-works/pi-tui"), "Container" | "Spacer" | "TruncatedText" | "visibleWidth">;
type Host = { CustomEditor: typeof CustomEditor; BashExecutionComponent?: typeof BashExecutionComponent };
type NativeLayout = { width: number; children: Component[]; parts: (readonly string[])[]; lines: readonly string[] };

function nativeQueue(tui: TUI, host: Host, draw: Drawing): Container | undefined {
  // Pi 1.7 mounts these same seven containers in regular and fullscreen mode,
  // including when the fullscreen dock is composed next to StelaShell's Panel.
  const slots = tui.children;
  if (!Array.isArray(slots) || slots.length !== 7 || !slots.every(s => Object.getPrototypeOf(s) === draw.Container.prototype)) return;
  const [document, pending, , , editor] = slots as Container[];
  if (document.children.length === 3 && document.children.every(c => c instanceof draw.Container) &&
      editor.children.length === 1 && editor.children[0] instanceof host.CustomEditor) return pending;
}

function unwrapDim(value: string): string | undefined {
  if (!value.startsWith("\x1b")) return value;
  const start = /^\x1b\[[\d;:]+m/u.exec(value);
  if (!start) return;
  // Pi's system theme adds faint intensity after the foreground SGR and resets both together.
  // Peel only that matched outer wrapper; never normalize the queued message.
  const faint = "\x1b[2m", bodyStart = start[0].length;
  const dimmed = value.startsWith(faint, bodyStart);
  const end = dimmed ? "\x1b[22;39m" : "\x1b[39m";
  if (value.endsWith(end)) return value.slice(bodyStart + (dimmed ? faint.length : 0), -end.length);
}

function replacements(children: readonly Component[], draw: Drawing, host: Host, theme: Theme, width: number, key?: string) {
  const labels = new Map<number, string>();
  let section: "before" | "now" | "later" | "end" = "before";
  let messages = 0;
  for (const [i, child] of children.entries()) {
    // Pending shell displays are real siblings (including after the queue). Never translate their text.
    if (host.BashExecutionComponent && child instanceof host.BashExecutionComponent) {
      if (section !== "before" && section !== "end") return;
      continue;
    }
    if (section === "before" && Object.getPrototypeOf(child) === draw.Spacer.prototype && Reflect.get(child, "lines") === 1) {
      section = "now";
      continue;
    }
    if (section === "before" || section === "end" || Object.getPrototypeOf(child) !== draw.TruncatedText.prototype ||
        Reflect.get(child, "paddingX") !== 1 || Reflect.get(child, "paddingY") !== 0) return;
    const text: unknown = Reflect.get(child, "text"), raw = typeof text === "string" ? unwrapDim(text) : undefined;
    if (raw === undefined) return;
    const prefix = raw.startsWith("Steering: ") ? "Steering: " : raw.startsWith("Follow-up: ") ? "Follow-up: " : undefined;
    if (prefix) {
      const now = prefix === "Steering: ";
      if (now && section === "later") return;
      if (!now) section = "later";
      const preview = raw.slice(prefix.length).split("\n", 1)[0];
      labels.set(i, noticeInk(theme, "muted", "En cola · ") + noticeInk(theme, now ? "now" : "later", now ? "ahora: " : "después: ") + noticeInk(theme, "text", preview));
      messages++;
      continue;
    }
    if (!messages || !/^↳ [^\r\n]* to edit all queued messages$/u.test(raw)) return;
    // Show the first currently configured binding. If it is disabled, advertise no shortcut.
    let hint = "";
    if (key) {
      const label = `↳ ${editorKeyLabel(key)}: `;
      const action = ["traer todos al editor", "todos al editor"].find(s => draw.visibleWidth(label + s) <= width - 2);
      if (action) hint = noticeInk(theme, "text", label) + noticeInk(theme, "muted", action);
    }
    labels.set(i, hint);
    section = "end";
  }
  return section === "end" ? labels : undefined;
}

/** Pi has no public renderer for pending messages. Decorate only the verified
 * container instance, and never replace its children, queue data or cached layout. */
export function mountEditorQueue(tui: TUI, host: Host, draw: Drawing, theme: Theme, dequeueKey: () => string | undefined) {
  const queue = nativeQueue(tui, host, draw);
  if (!queue || Object.hasOwn(queue, "render") || queue.render !== draw.Container.prototype.render || !Object.isExtensible(queue)) return;
  const render = queue.render;
  function localized(this: Container, width: number) {
    const original = render.call(this, width);
    if (this !== queue || width < 3 || this.children.length < 3) return original;
    const layout = Reflect.get(this, "childLines") as NativeLayout | undefined;
    if (layout?.width !== width || layout.lines !== original || !Array.isArray(layout.children) || !Array.isArray(layout.parts) ||
        layout.children.length !== this.children.length || layout.parts.length !== this.children.length ||
        !this.children.every((child, i) => child === layout.children[i]) || !layout.parts.every(Array.isArray)) return original;
    const labels = replacements(this.children, draw, host, theme, width, dequeueKey());
    if (!labels) return original;
    const rows = original.slice();
    let y = 0;
    for (let i = 0; i < layout.parts.length; i++) {
      const text = labels.get(i), count = layout.parts[i].length;
      if (text !== undefined) {
        if (count !== 1 || y >= rows.length) return original;
        const line = new draw.TruncatedText(text, 1, 0).render(width);
        if (line.length !== 1 || draw.visibleWidth(line[0]) > width) return original;
        rows[y] = line[0];
      }
      y += count;
    }
    return y === original.length ? rows : original;
  }
  Object.defineProperty(queue, "render", { configurable: true, writable: true, value: localized });
  return () => { if (queue.render === localized) Reflect.deleteProperty(queue, "render"); };
}
