import type { CompactionSummaryMessageComponent, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Container, TUI } from "@earendil-works/pi-tui";
import { editorKeyLabel, noticeInk } from "./editor-notice-style.ts";

type Drawing = Pick<typeof import("@earendil-works/pi-tui"), "Container" | "Markdown" | "MouseRegion" | "Text" | "Spacer" | "stripTerminalSequences">;
type SummaryClass = typeof CompactionSummaryMessageComponent;
type Build = () => string;
type Transform = (markdown: string, width: number) => string;

function paintSummary(component: CompactionSummaryMessageComponent, theme: () => Theme, draw: Drawing, expandKey: () => string | undefined) {
  // Pi 1.7: one MouseRegion owns the label, gap and the collapsed or expanded body.
  const [region] = component.children;
  if (component.children.length !== 1 || !(region instanceof draw.MouseRegion)) return;
  const content = Reflect.get(region, "child");
  if (!(content instanceof draw.Container) || content.children.length !== 3) return;
  const [label, gap, body] = content.children;
  if (!(label instanceof draw.Text) || !(gap instanceof draw.Spacer)) return;
  const nativeLabel = Reflect.get(label, "text");
  if (typeof nativeLabel !== "string" || draw.stripTerminalSequences(nativeLabel) !== "[compaction]") return;
  const message = Reflect.get(component, "message");
  if (message?.role !== "compactionSummary" || !Number.isSafeInteger(message.tokensBefore) || message.tokensBefore < 0) return;
  const tokens = message.tokensBefore.toLocaleString();
  const header = `Contexto compactado · ${tokens} tokens antes`;
  if (body instanceof draw.Markdown && Reflect.get(component, "expanded") === true) {
    const options = Reflect.get(body, "options");
    const transform: Transform | undefined = options?.transform;
    const descriptor = options && Object.getOwnPropertyDescriptor(options, "transform");
    if (typeof transform !== "function" || !descriptor?.writable || Reflect.get(body, "text") !== message.summary) return;
    const prefix = `**Compacted from ${tokens} tokens**\n\n`;
    options.transform = (markdown: string, width: number) => {
      const displayed = transform.call(options, markdown, width);
      return displayed.startsWith(prefix) ? `**${header}**\n\n${displayed.slice(prefix.length)}` : displayed;
    };
    body.invalidate();
  } else if (body instanceof draw.Text && Reflect.get(component, "expanded") === false) {
    const raw = Reflect.get(body, "text");
    if (typeof raw !== "string") return;
    const native = draw.stripTerminalSequences(raw);
    if (!native.startsWith(`Compacted from ${tokens} tokens (`) || !native.endsWith(" to expand)")) return;
    const key = expandKey();
    body.setText(noticeInk(theme(), "text", header) + (key ? noticeInk(theme(), "muted", ` · ${editorKeyLabel(key)}: ver resumen`) : ""));
  } else return;
  label.setText(noticeInk(theme(), "now", "Resumen de compactación"));
}

function decorateSummary(component: CompactionSummaryMessageComponent, theme: () => Theme, draw: Drawing, expandKey: () => string | undefined) {
  const update = Reflect.get(component, "updateDisplay") as ((this: CompactionSummaryMessageComponent) => void) | undefined;
  if (typeof update !== "function" || Object.hasOwn(component, "updateDisplay") || !Object.isExtensible(component)) return;
  function localized(this: CompactionSummaryMessageComponent) {
    update!.call(this);
    if (this === component) paintSummary(component, theme, draw, expandKey);
  }
  Object.defineProperty(component, "updateDisplay", {configurable: true, writable: true, value: localized});
  paintSummary(component, theme, draw, expandKey);
  return () => {
    if (Reflect.get(component, "updateDisplay") !== localized) return;
    Reflect.deleteProperty(component, "updateDisplay");
    update.call(component);
  };
}

function decorateUsage(node: Component, theme: () => Theme, draw: Drawing) {
  // ThemedText is private. Only the adjacent, exactly recognized native cost notice
  // is localized. Its builder still owns enablement, token formatting and USD rounding.
  if (!(node instanceof draw.Text) || node.constructor.name !== "ThemedText" || Reflect.get(node, "paddingX") !== 1 || Reflect.get(node, "paddingY") !== 0) return;
  const d = Object.getOwnPropertyDescriptor(node, "build");
  if (!d?.writable || typeof d.value !== "function") return;
  const build: Build = d.value;
  function localized(this: Component) {
    const original = build.call(this);
    const parts = /^Compaction: (\d+(?:\.\d+)?[kM]?) tokens billed(?: \(~\$(\d+\.\d{2})\))?$/u.exec(draw.stripTerminalSequences(original));
    if (!parts) return original;
    return noticeInk(theme(), "muted", `Uso de compactación: ${parts[1]} tokens facturados${parts[2] ? ` (≈US$${parts[2]})` : ""}`);
  }
  Object.defineProperty(node, "build", {...d, value: localized});
  node.invalidate();
  return () => {
    if (Reflect.get(node, "build") !== localized) return;
    Object.defineProperty(node, "build", d);
    node.invalidate();
  };
}

/** Attach to Pi's actual chat container, not the composed terminal frame. This also
 * covers summaries Pi rendered before an extension bind on reload/session switch. */
export function mountCompactionTranscript(tui: TUI, Summary: SummaryClass | undefined, draw: Drawing, theme: () => Theme, expandKey: () => string | undefined) {
  if (!Summary || !Array.isArray(tui.children) || tui.children.length !== 7 ||
      !tui.children.every(child => child && Object.getPrototypeOf(child) === draw.Container.prototype)) return;
  const document = tui.children[0] as Container;
  if (document.children.length !== 3 || !document.children.every(child => child && Object.getPrototypeOf(child) === draw.Container.prototype)) return;
  const chat = document.children[2] as Container;
  if (Object.hasOwn(chat, "addChild") || chat.addChild !== draw.Container.prototype.addChild || !Object.isExtensible(chat)) return;
  const original = chat.addChild;
  const touched = new WeakMap<Component, () => void>();
  const decorate = (index: number) => {
    const node = chat.children[index];
    if (!node || touched.has(node)) return;
    const spacer = chat.children[index - 1], previous = chat.children[index - 2];
    const restore = node instanceof Summary ? decorateSummary(node, theme, draw, expandKey)
      : previous instanceof Summary && spacer instanceof draw.Spacer && Reflect.get(spacer, "lines") === 1 ? decorateUsage(node, theme, draw) : undefined;
    if (restore) touched.set(node, restore);
  };
  function add(this: Container, child: Component) {
    original.call(this, child);
    if (this === chat) decorate(chat.children.length - 1);
  }
  Object.defineProperty(chat, "addChild", {value: add, writable: true, configurable: true});
  chat.children.forEach((_, i) => decorate(i));
  return () => {
    if (chat.addChild === add) Reflect.deleteProperty(chat, "addChild");
    for (const node of chat.children) touched.get(node)?.();
  };
}
