import type { AssistantMessageComponent, ExtensionAPI, ExtensionContext, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { Component, Container, Image, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { watchMarkdown, type BlockSpan, type TextBlock } from "./chat-action-content.ts";
import type { ChatBlockStyle, ChatBlockVariant } from "./chat-block-style.ts";
import { copyChatImage, MAX_IMAGE_BYTES, type ImageCopy } from "./chat-image-clipboard.ts";
import { actionInk, COPY_IMAGE, copyLabel, imageViewer, kittyColumns, plainClick, type CopyState, type PreviewImage } from "./chat-image-view.ts";

type Drawing = Pick<typeof import("@earendil-works/pi-tui"), "Container" | "Markdown" | "Image" | "allocateImageId" | "getImageDimensions" |
  "getCapabilities" | "visibleWidth" | "stripTerminalSequences" | "sliceByColumn" | "truncateToWidth" | "matchesKey">;
type Host = Pick<typeof import("@earendil-works/pi-coding-agent"), "AssistantMessageComponent" | "ToolExecutionComponent" | "copyToClipboard">;
type ImageAction = {kind: "image" | "zoom"; image: PreviewImage};
type Action = {kind: "reply" | "code" | "table"; text: string} | ImageAction;
interface ChildLines {
  children?: readonly Component[];
  parts?: readonly (readonly string[])[];
  entries?: readonly ({kind: "lines"; lines: readonly string[]} | {kind: "nested"; childLines: {height: number}})[];
}
interface Group { label: string; actions: Action[] }
interface Button { x: number; end: number; action: Action }
interface Row { line: string; native?: number; buttons?: Button[]; span?: BlockSpan }
interface Area extends Button { y: number; bottom: number }
interface Plan { rows: Row[]; group?: Group; areas?: Area[]; paint?: ChatBlockVariant["paint"] }
interface Source {
  before?(buttons: boolean): void;
  version?(): unknown;
  plan(lines: readonly string[], width: number, inline: boolean): Plan | undefined;
  dispose?(): void;
}
type Setter = (action: Action) => void;
type ReadStatus = (action: Action) => CopyState | undefined;
const labels: Record<Action["kind"], string> = {reply: "⧉ Copiar", code: "⧉ Copiar código", table: "⧉ Copiar tabla", image: COPY_IMAGE, zoom: "⤢ Ampliar"};
const caption = (action: Action) => labels[action.kind];
const copyWidth = (draw: Drawing, kind: Action["kind"]) => Math.max(draw.visibleWidth(labels[kind]), draw.visibleWidth("✓ Copiado"));
const plainRows = (lines: readonly string[]): Row[] => lines.map((line, native) => ({line, native}));
const closeLink = "\x1b]8;;\x07";

/** Pi 1.11 keeps nested child output unjoined; only direct Markdown leaves are observed. */
function childRowCounts(layout: ChildLines, total: number): number[] | undefined {
  if (!Array.isArray(layout.children)) return;
  const counts = Array.isArray(layout.entries) ? Array.from(layout.entries, entry => {
    if (entry?.kind === "lines" && Array.isArray(entry.lines)) return entry.lines.length;
    if (entry?.kind === "nested") return entry.childLines?.height;
    return undefined;
  }) : Array.isArray(layout.parts) ? Array.from(layout.parts, part => Array.isArray(part) ? part.length : undefined) : undefined;
  if (!counts || counts.length !== layout.children.length) return;
  let sum = 0;
  for (const count of counts) {
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 || count > total - sum) return;
    sum += count;
  }
  if (sum === total) return counts as number[];
}

function replySource(node: AssistantMessageComponent, draw: Drawing, variant: (buttons: boolean) => ChatBlockVariant | undefined): Source {
  let watches: NonNullable<ReturnType<typeof watchMarkdown>>[] = [];
  let message: object | undefined, slotsSeen: unknown;
  let whole = "", text: string[] = [], style: ChatBlockVariant | undefined;
  const clear = () => { for (const watch of watches) watch.detach(); watches = []; slotsSeen = undefined; };
  return {
    before(buttons) {
      const last = Reflect.get(node, "lastMessage");
      const selected = last?.role === "assistant" && Reflect.get(node, "isStreaming") === false &&
        (last.stopReason === "stop" || last.stopReason === "toolUse") ? last : undefined;
      if (message !== selected) {
        message = selected;
        const parts = Array.isArray(selected?.content) ? selected.content.filter((b: {type?: string; text?: unknown}) => b?.type === "text" && typeof b.text === "string").map((b: {text: string}) => b.text) : [];
        whole = parts.join(""); // Same part order as Pi, without trimming the stored source.
        text = parts.filter((s: string) => s.trim());
        clear();
      }
      if (!text.length) return;
      const nextStyle = variant(buttons);
      if (style !== nextStyle) { clear(); style = nextStyle; }
      // The native text slots are distinct from Markdown nested in the thinking mouse regions.
      const slots = Reflect.get(node, "markdownSlots"), body = Reflect.get(node, "contentContainer");
      if (!Array.isArray(slots) || node.children.length !== 1 || node.children[0] !== body || !(body instanceof draw.Container)) { clear(); return; }
      if (slotsSeen === slots) return;
      const parts = slots.filter(s => s?.kind === "text" && s.markdown instanceof draw.Markdown && body.children.includes(s.markdown));
      if (parts.length === text.length && watches.length === parts.length && watches.every((w, i) => w.markdown === parts[i].markdown && w.source === text[i])) {
        slotsSeen = slots; return;
      }
      clear(); slotsSeen = slots;
      if (parts.length === text.length) watches = parts.flatMap((s, i) => watchMarkdown(s.markdown, text[i], draw.stripTerminalSequences, style?.format) ?? []);
    },
    version: () => message,
    plan(lines, width, buttons) {
      if (!text.length || !lines.length) return;
      const reply: Action = {kind: "reply", text: whole};
      const group: Group = {label: reply.text.trim(), actions: [reply]};
      const rows = plainRows(lines);
      const blocks: TextBlock[] = [];
      const body = Reflect.get(node, "contentContainer"), layout = body && Reflect.get(body, "childLines") as ChildLines | undefined;
      const counts = watches.length && layout ? childRowCounts(layout, lines.length) : undefined;
      if (counts && layout?.children) {
        let at = 0;
        for (const [i, count] of counts.entries()) {
          const watch = watches.find(w => w.markdown === layout.children![i]);
          if (watch) {
            // Use the final native lines so reply gradients and native OSC markers remain in place.
            const {clean, blocks: local, spans} = watch.read(lines.slice(at, at + count));
            for (let y = 0; y < clean.length; y++) rows[at + y].line = clean[y];
            for (const [y,span] of spans) rows[at + y].span = span;
            for (const b of local) blocks.push({...b, row: b.row + at});
          }
          at += count;
        }
      } else if (watches.length) {
        // Unknown native layout: remove only our anchors and leave all blocks native.
        let clean: readonly string[] = lines;
        for (const watch of watches) clean = watch.strip(clean);
        clean.forEach((line, i) => { rows[i].line = line; });
      }
      const pad = Reflect.get(node, "outputPad"), right = width - (Number.isSafeInteger(pad) && pad >= 1 ? pad : 1);
      const extra = new Map<number, Row[]>();
      const position = (action: Action, end = right) => ({x: end - copyWidth(draw,action.kind), end, action});
      for (const b of blocks) {
        const action: Action = {kind: b.kind, text: b.text};
        group.actions.push(action);
        if (!buttons) continue;
        const row = rows[b.row], span = row.span;
        const start = span ? draw.visibleWidth(row.line.slice(0,span.at)) : 0;
        const end = span ? start + span.width - (span.tone === "c" ? 1 : 0) : right;
        const button = position(action, Math.min(right,end));
        if (button.x < Math.max(2,start)) continue;
        if (b.kind === "code" && draw.visibleWidth(draw.stripTerminalSequences(row.line).trimEnd()) + 1 <= button.x) row.buttons = [button];
        else { // Table action or a code header too long to share its existing row.
          // Reuse the adjacent reply edge. If the code's button needs its own
          // row, keep it inside the surface so it doesn't split the top inset.
          const edge = /^(?:\x1b\]133;[ABC]\x07)*(\x1b\[48[;:][\d;:]+m \x1b\[49m)/u.exec(row.line)?.[1] ?? "";
          const before = extra.get(b.row) ?? [];
          if (span?.tone === "c") {
            const left = edge + " ".repeat(Math.max(0,start - draw.visibleWidth(edge)));
            before.push({line: left, buttons: [button], span: {...span,at:left.length}});
          } else before.push({line: edge, buttons: [button]});
          extra.set(b.row, before);
        }
      }
      const footer = position(reply);
      const decorated = extra.size ? rows.flatMap((row, i) => [...extra.get(i) ?? [], row]) : rows;
      if (buttons && footer.x >= 2) decorated.push({line: "", buttons: [footer]});
      return {rows: decorated, group, paint: style?.paint};
    },
    dispose: clear,
  };
}

function toolSource(node: ToolExecutionComponent, draw: Drawing): Source {
  let lastResult: object | undefined;
  let sources: ({ copy: ImageAction; zoom: ImageAction } | undefined)[] = [];
  return {version: () => Reflect.get(node, "isPartial") === false ? Reflect.get(node, "result") : undefined,
    plan(lines, width, buttons) {
    const result = Reflect.get(node, "result");
    if (Reflect.get(node, "isPartial") !== false || !Array.isArray(result?.content) || result.isError) return;
    if (lastResult !== result) {
      lastResult = result;
      const name = Reflect.get(node, "toolName");
      const title = /^ss_images_(?:generate(?:_with_references)?|edit)$/u.test(name) && result.details?.status === "preview"
        ? /^Vista (\d{1,9}) · /u.exec(result.content.find((b: {type?: string}) => b?.type === "text")?.text ?? "")?.[1] : undefined;
      // Match Pi's native imageSources order, including any entries we cannot use.
      sources = result.content.filter((b: {type?: string; data?: unknown; mimeType?: unknown}) => b?.type === "image" && b.data && b.mimeType)
        .map((b: {data: unknown; mimeType: unknown}, i: number) => {
          if (typeof b.data !== "string" || b.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || typeof b.mimeType !== "string") return;
          const size = draw.getImageDimensions(b.data, b.mimeType);
          if (!size || size.widthPx <= 0 || size.heightPx <= 0 || size.widthPx > 8192 || size.heightPx > 8192 || size.widthPx * size.heightPx > 12_000_000) return;
          const image = {data: b.data, mimeType: b.mimeType, size, title: title && i === 0 ? `Vista ${title}` : `Imagen ${i + 1}`};
          return {copy: {kind: "image", image}, zoom: {kind: "zoom", image}};
        });
    }
    if (!sources.some(Boolean)) return;
    const graphics = draw.getCapabilities().images === "kitty" && Reflect.get(node, "showImages") === true;
    const group = {label: sources.find(b => b)?.copy.image.title ?? "Imagen", actions: sources.flatMap(b => b ? graphics ? [b.copy,b.zoom] : [b.copy] : [])};
    const rows = plainRows(lines);
    if (!buttons || !graphics || !lines.length) return {rows, group};
    const nativeImages: Image[] | undefined = Reflect.get(node, "imageComponents"), nativeSources = Reflect.get(node,"imageSources");
    const spacers: Component[] | undefined = Reflect.get(node, "imageSpacers");
    if (!Array.isArray(nativeImages) || !Array.isArray(nativeSources) || !Array.isArray(spacers) || nativeImages.length !== sources.length ||
        nativeSources.length !== nativeImages.length || spacers.length !== nativeImages.length || !nativeImages.every(i => i instanceof draw.Image) ||
        !spacers.every(i => typeof i?.render === "function")) return {rows, group};
    const insert = new Map<number, {row: Row; start: number; cols: number; zoom: Action}>();
    let at = lines.length;
    for (let i = nativeImages.length - 1; i >= 0; i--) {
      const naked = nativeImages[i].render(width), end = at, start = at - naked.length;
      if (start < 0 || !naked.every((line, y) => line === lines[start + y])) return {rows, group};
      at = start - spacers[i].render(width).length;
      const target = sources[i], cols = kittyColumns(naked), source = nativeSources[i];
      if (!target || cols === undefined || cols > width || source?.data !== target.copy.image.data || source.mimeType !== target.copy.image.mimeType) continue;
      let x = 1;
      const actions = [target.zoom, target.copy];
      const rowButtons = actions.map(action => {
        const button = {x, end: x + draw.visibleWidth(caption(action)), action}; x = button.end + 2; return button;
      });
      if (rowButtons.at(-1)!.end <= width) insert.set(end - 1, {row: {line:"",buttons: rowButtons}, start, cols, zoom: target.zoom});
      else insert.set(end - 1, {row: {line:""}, start, cols, zoom: target.zoom});
    }
    if (!insert.size) return {rows, group};
    let offset = 0;
    const areas: Area[] = [];
    const composed: Row[] = [];
    rows.forEach((row, i) => {
      composed.push(row);
      const placed = insert.get(i);
      if (!placed) return;
      areas.push({x: 0, end: placed.cols, y: placed.start + offset, bottom: i + 1 + offset, action: placed.zoom});
      if (placed.row.buttons) { composed.push(placed.row); offset++; }
    });
    return {rows: composed, group, areas};
  }};
}

function decorate(node: Component, source: Source, draw: Drawing, ctx: ExtensionContext, click: Setter, status: ReadStatus,
  inline: () => boolean) {
  if (!Object.isExtensible(node) || Object.hasOwn(node, "render") || Object.hasOwn(node, "handleMouse")) return;
  const original = node.render, mouse = node.handleMouse;
  let native: readonly string[] | undefined, w = -1, shown = false, version: unknown, layout: Plan | undefined;
  let controls: Action[] = [], rendered: readonly string[] | undefined, ink: ReturnType<ReadStatus>[] = [], lastTheme: unknown;
  function render(width: number) {
    const enabled = inline();
    source.before?.(enabled);
    const lines = original.call(node, width), key = source.version?.();
    if (lines !== native || w !== width || enabled !== shown || version !== key) {
      native = lines; shown = enabled; w = width; version = key;
      layout = source.plan(lines, width, enabled); rendered = undefined;
      controls = layout?.rows.flatMap(r => r.buttons?.map(b => b.action) ?? []) ?? [];
    }
    if (!layout) return lines;
    const theme = ctx.ui.theme;
    const states = controls.map(status);
    if (rendered && states.length === ink.length && states.every((s, i) => s === ink[i]) && theme === lastTheme) return rendered;
    lastTheme = theme; ink = states;
    const paint = layout.paint;
    return rendered = layout.rows.map(({line, buttons, span}) => {
      if (!buttons?.length) return span && paint ? paint(line,span,width) : line;
      let column = buttons[0].x;
      const before = line ? draw.sliceByColumn(line, 0, column, true) : "";
      let out = before + " ".repeat(Math.max(0, column - draw.visibleWidth(before))) + (line ? "\x1b[0m" + closeLink : "");
      for (const b of buttons) {
        const s = status(b.action), label = copyLabel(caption(b.action), s);
        out += " ".repeat(Math.max(0, b.x - column)) + actionInk(theme, label, s !== undefined) + " ".repeat(Math.max(0, b.end - b.x - draw.visibleWidth(label)));
        column = b.end;
      }
      return span && paint ? paint(out,span,width) : out;
    });
  }
  function handle(e: TuiMouseEvent) {
    if (layout && e.width === w && e.height === layout.rows.length) {
      if (shown && inline() && plainClick(e)) {
        const point = (b: Button) => e.x >= b.x && e.x < b.end;
        const hit = layout.rows[e.y]?.buttons?.find(point) ?? layout.areas?.find(a => e.y >= a.y && e.y < a.bottom && point(a));
        if (hit) { click(hit.action); return {handled: true}; }
      }
      const y = layout.rows[e.y]?.native;
      if (y === undefined) return;
      return mouse?.call(node, {...e, y, height: native!.length});
    }
    return mouse?.call(node, e);
  }
  Object.defineProperties(node, {render: {value: render, configurable: true, writable: true}, handleMouse: {value: handle, configurable: true, writable: true}});
  return {group: () => layout?.group, detach() {
    if (node.render === render) Reflect.deleteProperty(node, "render");
    if (node.handleMouse === handle) Reflect.deleteProperty(node, "handleMouse");
    source.dispose?.();
  }};
}

export function registerChatActions(pi: ExtensionAPI, host: Host, draw: Drawing,
  writeImage: typeof copyChatImage = copyChatImage, blockStyle?: ChatBlockStyle) {
  let mounted: {ctx: ExtensionContext; choose(ctx: ExtensionContext): Promise<void>; closeViewer(): void; dispose(): void} | undefined;
  const stop = () => { mounted?.dispose(); mounted = undefined; };
  pi.on("session_shutdown", stop);
  for (const event of ["session_before_switch", "session_before_tree", "session_before_fork"] as const) {
    pi.on(event, () => { mounted?.closeViewer(); });
  }
  pi.registerCommand("ss-chat-actions", {description: "Copiar una respuesta, tabla, código o imagen del chat; ampliar una imagen.",
    async handler(_args, ctx) {
      if (ctx.mode !== "tui" || !ctx.hasUI) return;
      if (mounted?.ctx.sessionManager === ctx.sessionManager) await mounted.choose(ctx);
      else ctx.ui.notify("Acciones del chat no disponibles en esta vista.", "warning");
    }});
  return function mount(tui: TUI, ctx: ExtensionContext) {
    stop();
    if (!host.AssistantMessageComponent || !host.ToolExecutionComponent || typeof host.copyToClipboard !== "function" ||
        !Array.isArray(tui.children) || tui.children.length !== 7) return;
    const document = tui.children[0];
    if (!(document instanceof draw.Container) || document.children.length !== 3 ||
        !document.children.every(child => Object.getPrototypeOf(child) === draw.Container.prototype)) return;
    const chat = document.children[2] as Container;
    if (!Object.isExtensible(chat) || Object.hasOwn(chat, "render") || chat.render !== draw.Container.prototype.render) return;
    const session = ctx.sessionManager.getSessionId(), original = chat.render, abort = new AbortController();
    const items = new WeakMap<Component, NonNullable<ReturnType<typeof decorate>>>();
    const alive = () => !abort.signal.aborted && ctx.sessionManager.getSessionId() === session;
    const inline = () => alive() && tui.mode === "fullscreen" && Reflect.get(tui, "mouseEnabled") !== false;
    const blockControls = {table: copyWidth(draw,"table"), code: copyWidth(draw,"code")};
    let viewer: (() => void) | undefined, opening = false, choosing = false;
    let feedback: {action: Action; state: CopyState} | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const status = (a: Action) => feedback?.action === a ? feedback.state : undefined;
    const copy = async (action: Action, report = false) => {
      if (!alive() || feedback?.state === "pending" || action.kind === "zoom") return;
      clearTimeout(timer);
      feedback = {action, state: "pending"}; tui.requestRender();
      let receipt: ImageCopy;
      try {
        if (action.kind === "image") receipt = await writeImage(action.image, abort.signal);
        else if ("text" in action) { await host.copyToClipboard(action.text); receipt = "copied"; }
        else receipt = "failed";
      } catch { receipt = "failed"; }
      if (!alive()) return;
      feedback = {action, state: receipt}; tui.requestRender();
      if (report) ctx.ui.notify(receipt === "copied" ? "Copiado" : receipt === "unavailable" ? "Portapapeles de imágenes no disponible aquí." : "No se pudo copiar.", receipt === "copied" ? "info" : "warning");
      timer = setTimeout(() => { feedback = undefined; if (alive()) tui.requestRender(); }, 1350);
      timer.unref();
    };
    const zoom = async (image: PreviewImage, copyAction: Action) => {
      if (!alive() || opening || tui.hasOverlay() || draw.getCapabilities().images !== "kitty") return;
      opening = true;
      try {
        await ctx.ui.custom<void>((hostUI, theme, keys, done) => {
          const close = () => { viewer = undefined; done(); };
          viewer = close;
          if (!alive()) close();
          return imageViewer(draw, hostUI, theme, keys, image, () => status(copyAction), () => { void copy(copyAction); }, close);
        }, {overlay: true, overlayOptions: {anchor: "center", width: "100%", margin: 1}});
      } catch { if (alive()) ctx.ui.notify("No se pudo abrir la vista ampliada.", "warning"); }
      finally { viewer = undefined; opening = false; }
    };
    const activate = (action: Action, report = false) => {
      if (!alive() || tui.hasOverlay()) return;
      if (action.kind === "zoom") void zoom(action.image, {kind:"image",image:action.image});
      else void copy(action, report);
    };
    function render(width: number) {
      for (const child of chat.children) {
        if (items.has(child)) continue;
        const source = child instanceof host.AssistantMessageComponent
          ? replySource(child, draw, buttons => blockStyle?.forTheme(ctx.ui.theme,buttons ? blockControls : undefined))
          : child instanceof host.ToolExecutionComponent ? toolSource(child, draw) : undefined;
        if (!source) continue;
        const active = decorate(child, source, draw, ctx, action => {
          if (chat.children.includes(child)) activate(action);
        }, status, inline);
        if (active) items.set(child, active);
      }
      return original.call(chat,width);
    }
    Object.defineProperty(chat, "render", {value: render, configurable: true, writable: true});
    const state = mounted = {ctx,
      async choose(command: ExtensionContext) {
        if (!alive() || opening || choosing || tui.hasOverlay()) return;
        const branch = ctx.sessionManager.getLeafId();
        const stillHere = () => alive() && ctx.sessionManager.getLeafId() === branch;
        const available = chat.children.flatMap(child => {
          const group = items.get(child)?.group(); return group ? [{child, group}] : [];
        });
        if (!available.length) { command.ui.notify("No hay respuestas ni imágenes para copiar en esta rama.", "info"); return; }
        choosing = true;
        try {
          const choices = available.map(({group}, i) => `${i + 1} · ${group.actions[0].kind === "reply" ? "Respuesta · " : ""}${draw.truncateToWidth(draw.stripTerminalSequences(group.label).replace(/[\p{Cc}]+/gu, " "), 48)}`);
          const pick = await command.ui.select("Contenido del chat", choices);
          const entry = pick ? available[choices.indexOf(pick)] : undefined;
          if (!stillHere() || !entry) return;
          const {child, group} = entry;
          const counts: Partial<Record<Action["kind"], number>> = {};
          const names = group.actions.map(action => {
            const n = counts[action.kind] = (counts[action.kind] ?? 0) + 1;
            return (action.kind === "reply" ? "⧉ Copiar respuesta" : caption(action)) + ("image" in action ? ` · ${action.image.title}` : action.kind !== "reply" ? ` ${n}` : "");
          });
          const answer = names.length === 1 ? names[0] : await command.ui.select("Acciones del chat", names);
          if (!stillHere() || !answer || !chat.children.includes(child)) return;
          const n = names.indexOf(answer), action = group.actions[n], current = items.get(child)?.group()?.actions[n];
          if (action && current?.kind === action.kind && ("text" in current ? "text" in action && action.text === current.text
            : "image" in action && action.image === current.image)) activate(current, true);
        } finally { choosing = false; }
      },
      closeViewer() { viewer?.(); },
      dispose() {
        if (abort.signal.aborted) return;
        abort.abort(); clearTimeout(timer); viewer?.();
        if (chat.render === render) Reflect.deleteProperty(chat, "render");
        for (const child of chat.children) items.get(child)?.detach();
      }};
    return () => { if (mounted === state) stop(); else state.dispose(); };
  };
}
