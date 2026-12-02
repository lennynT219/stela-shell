import type { CustomEditor, ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import type { TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import type { EditorCaption } from "./usage-footer.ts";
import type { Frame } from "./mascot-sequences.ts";
import type { TurnHint } from "./turn-hint.ts";
import { compactionEditorRows } from "./compaction-notices.ts";
import { editorNoticeRows, noticeInk } from "./editor-notice-style.ts";
import { observeToolFaces } from "./mascot-tool-calls.ts";

type Paint = Pick<typeof import("@earendil-works/pi-tui"), "Image" | "getCapabilities" | "getCellDimensions" | "decodeKittyPrintable" | "colorToOkhsl" | "okhslColor" | "backgroundAnsi" | "stripTerminalSequences" | "visibleWidth" | "CURSOR_MARKER" | "renderFakeCursor">;

type EditorHost = TUI & { hasActiveSelection?(): boolean };

// Adopt the lightness of Pi's neutral panel, not the accent or the mascot's colors. Theme.colors
// changes with the palette, including late terminal replies. Never send a second color query.
const surfaces = new WeakMap<Theme["colors"], string>();
function surfaceInk(theme: Theme, draw: Paint) {
  const colors = theme.colors;
  let ink = surfaces.get(colors);
  if (ink === undefined) {
    const mode = theme.getColorMode();
    const l = theme.getBgAnsi("toolPendingBg") === "\x1b[49m" ? (theme.appearance === "light" ? .92 : .244) : draw.colorToOkhsl(colors.toolPendingBg).l;
    // In indexed color a slightly bluish gray can round up to a much brighter color cube entry.
    const bg = draw.okhslColor(273, mode === "256color" ? 0 : theme.appearance === "light" ? .08 : .14, l);
    ink = draw.backgroundAnsi(bg, mode);
    surfaces.set(colors, ink);
  }
  return ink;
}

const PORTRAIT_COLS = 8, PORTRAIT_ROWS = 4;
// Pi uses one right-padding cell for the cursor at the end of a full line.
const TEXT_INSET = 2;
const EMPTY_HINTS = ["Escribe un mensaje…", "Escribe…"];
const PANEL_LABEL = " [Panel] ";
// Eight graphics columns and the existing one-cell inset at the right edge.
const LANE = " ".repeat(PORTRAIT_COLS + 1);
type Control = { graphic: boolean; rows: number; marks: string[] };
type Hit = { x: number; y: number; rows: number };
type Layout = { width: number; draftWidth: number; hit?: Hit; draftY: number; count: number; menuY: number; nativeHeight: number };
function draftSurface(body: string[], width: number, control: Control | undefined,
  safeImageRow: (line: string) => boolean, selecting: boolean) {
  const gutter = control?.graphic ? LANE.length : PANEL_LABEL.length, blank = " ".repeat(width);
  const graphic = control?.graphic, rows = control?.rows ?? 0, spill = graphic && rows > 1 ? 1 : 0;
  // A Kitty line bypasses Pi's text normalization. Keep unusual text on its own
  // ordinary row rather than co-locating a stamp there or substituting smaller art.
  const overlap = rows - 1 - spill;
  const separate = graphic && overlap > 0 && body.slice(-overlap).some(s => !safeImageRow(s));
  const pad = separate ? rows - spill : Math.max(1, Math.ceil((rows - body.length - spill) / 2));
  const lines = [...Array<string>(pad).fill(blank), ...body, ...Array<string>(pad + spill).fill(blank)];
  let hit: Hit | undefined, bandOnSpill = false;
  if (control) {
    const roomForLabel = body.at(-1)?.endsWith(" ".repeat(gutter));
    const y = graphic ? lines.length - rows : pad + body.length - (roomForLabel ? 1 : 0);
    // During a selection or overlay Pi must be able to paint these text rows itself.
    if (!(graphic && selecting && y < pad + body.length)) {
      control.marks.forEach((mark, i) => { lines[y + i] = lines[y + i].slice(0, -gutter) + mark; });
      bandOnSpill = !!(spill && control.marks.length === rows);
      hit = { x: width - gutter, y, rows };
    }
  }
  return { lines, hit, pad, spill, bandOnSpill };
}

/** Dock the Panel button beside Pi's editor; Pi still owns the text, wrapping, cursor and history. */
export function registerPanelEditor(pi: ExtensionAPI, Base: typeof CustomEditor, draw: Paint, toggle: () => void,
  caption?: EditorCaption, turnHint?: TurnHint) {
  const mountToolFaces = observeToolFaces(pi);
  pi.on("session_start", async (_event, ctx) => {
    // Don't displace an independently installed editor; the shortcut and command remain available.
    if (ctx.mode !== "tui" || ctx.ui.getEditorComponent()) return;
    const imagesEnabled = pi.getSettings().terminal?.showImages !== false;
    const motion = imagesEnabled ? await import("./mascot-sequences.ts") : undefined;
    const useSurface = !process.env.NO_COLOR && process.env.TERM !== "dumb";
    ctx.ui.setEditorComponent((tui: EditorHost, theme, kb) => {
      const repaint = () => { if (draw.getCapabilities().images === "kitty") tui.requestRender(); };
      const clock = motion && new motion.MascotClock(), alarm = motion && new motion.FrameAlarm(repaint);
      let terminalText = false, offInput: (() => void) | undefined;
      const faces = motion && mountToolFaces(ctx, repaint, {
        reset: () => { clock?.reset(); alarm?.plan(); },
        dispose: () => { offInput?.(); alarm?.dispose(); },
      });
      const [cursorOpen, cursorClose] = draw.renderFakeCursor("\0").split("\0");
      // Image lines bypass Pi's terminal normalization. Keep tabs, Thai/Lao AM and
      // any non-editor control sequence on an ordinary text line.
      const safeImageRow = (line: string) => !/[\p{Cc}\u0e33\u0eb3]/u.test(
        line.replace(draw.CURSOR_MARKER, "").replace(cursorOpen, "").replace(cursorClose, ""));
      const icon = (png: string, rows: number) => new draw.Image(png, "image/png", { fallbackColor: s => s }, { maxWidthCells: PORTRAIT_COLS, maxHeightCells: rows });
      const editor = new class extends Base {
        private readonly art = new Map<Frame, Control>();
        private cellKey = "";
        setPaddingX(padding: number) {
          // Pi copies its settings into the custom editor at mount and on updates.
          super.setPaddingX(Number.isFinite(padding) ? Math.max(TEXT_INSET, padding) : TEXT_INSET);
        }
        handleInput(data: string) {
          const first = terminalText && !faces?.working && !this.getText().length;
          terminalText = false;
          super.handleInput(data); // Pi handles insertion, paste, navigation, IME and submit.
          if (first && this.getText().length) clock?.firstText(performance.now());
        }
        private portrait(frame: Frame): Control {
          const { widthPx, heightPx } = draw.getCellDimensions();
          const key = `${tui.mode}:${widthPx}:${heightPx}`;
          if (this.cellKey !== key) { this.cellKey = key; this.art.clear(); }
          const cached = this.art.get(frame);
          if (cached) { this.art.delete(frame); this.art.set(frame, cached); return cached; }
          // Pi's Image.render reserves two columns. In regular mode paint the four crops of this exact frame.
          const banded = tui.mode === "regular", parts = motion!.framePNGs(frame, banded);
          const render = (png: string, rows: number) => icon(png, rows).render(PORTRAIT_COLS + 2);
          const lines = banded ? parts.map(part => render(part, 1)[0]) : render(parts[0], PORTRAIT_ROWS);
          const control = { graphic: true, rows: lines.length, marks: (banded ? lines : [lines[0]]).map(line => line + LANE) };
          this.art.set(frame, control);
          if (this.art.size > 64) this.art.delete(this.art.keys().next().value!);
          return control;
        }
        private layout?: Layout;
        private pressedAt?: Hit;
        private bottom = "";
        private frameWidth?: number;
        private hiddenAbove = 0;
        private nativeIndicator?: Parameters<CustomEditor["setWorkingStatusIndicator"]>[0];
        setWorkingStatusIndicator(indicator: Parameters<CustomEditor["setWorkingStatusIndicator"]>[0]) {
          super.setWorkingStatusIndicator(indicator);
          this.nativeIndicator = indicator;
        }
        protected renderTopBorder(width:number, hidden:number) {
          this.hiddenAbove = hidden;
          return super.renderTopBorder(this.frameWidth ?? width, hidden);
        }
        protected renderBottomBorder(width:number, hidden:number) {
          this.bottom = super.renderBottomBorder(this.frameWidth ?? width, hidden);
          // In Editor.render every draft row is padded, even when empty. This placeholder
          // marks the native border before any completions; never match user-typed dashes.
          return "";
        }
        private nativeRows(width:number, frameWidth = width) {
          // Pi paints the two rules with borderColor, separately from the working indicator,
          // draft and completions. Blank only the strokes here; retain any row with actual status.
          const color = this.borderColor;
          this.frameWidth = frameWidth;
          this.borderColor = text => color(text.replaceAll("─", " "));
          try { return [...super.render(width)]; }
          finally { this.borderColor = color; this.frameWidth = undefined; }
        }
        render(width:number) {
          this.layout = undefined;
          const graphic = imagesEnabled && width >= 20 && draw.getCapabilities().images === "kitty";
          const gutter = graphic ? LANE : "", draftWidth = width - gutter.length;
          // The popup isn't beside Stela. Take its native full-width rows if open, then
          // leave Pi's *last* layout at the editable width for arrows, mouse and IME.
          let fullMenu: string[] | undefined;
          if (graphic && this.isShowingAutocomplete()) {
            const wide = this.nativeRows(width), end = wide.indexOf("", 1);
            if (end >= 0) fullMenu = wide.slice(end + 1);
          }
          const native = this.nativeRows(draftWidth, width), border = native.indexOf("", 1);
          const usage = caption?.line(this, width, draftWidth);
          if (border < 0) { alarm?.plan(); return usage === undefined ? native : [...native, usage]; }
          const visible = (line: string) => !!draw.stripTerminalSequences(line).trim();
          const compacting = this.nativeIndicator?.kind === "compaction";
          const compact = compacting ? compactionEditorRows(this.nativeIndicator, this.hiddenAbove, width, ctx.ui.theme, draw,
            kb.getKeys("app.interrupt")[0], tui.terminal.rows >= 18 && this.focused && !tui.hasOverlay() &&
              !this.disableSubmit && !this.isShowingAutocomplete()) : undefined;
          const head = compact ?? editorNoticeRows(visible(native[0]) ? native[0] : undefined,
            compacting ? [] : turnHint?.forEditor(ctx, tui, this) ?? [], width, ctx.ui.theme, draw);
          const tail = visible(this.bottom) ? [this.bottom] : [];
          const draft = native.slice(1, border).map(line => line + gutter), menu = fullMenu ?? native.slice(border + 1);
          const ink = useSurface ? surfaceInk(ctx.ui.theme, draw) : "";
          const moment = graphic && clock && clock.at(performance.now(), !faces?.working && this.getText().length > 0, !!faces?.working, faces?.visible);
          const control = moment ? this.portrait(moment.frame) : width >= 10 ?
            { graphic: false, rows: 1, marks: [ctx.ui.theme.fg("accent", PANEL_LABEL)] } : undefined;
          const covered = !!tui.hasActiveSelection?.() || tui.hasOverlay();
          const surface = draftSurface(draft, width, control, safeImageRow, covered);
          if (!covered && !this.disableSubmit && !this.isShowingAutocomplete() && draft.length === 1 && this.getText() === "") {
            const y = surface.pad;
            const inset = Math.min(this.getPaddingX(), Math.max(0, Math.floor((draftWidth - 1) / 2)));
            const right = Math.min(draftWidth, surface.hit?.y === y ? surface.hit.x : width);
            const hint = EMPTY_HINTS.find(s => draw.visibleWidth(s) <= right - 2 * inset - 1);
            // Keep Pi's real and drawn cursor, and only replace blank cells after it.
            // Do this after laying out Stela so the hint doesn't move the control.
            const prefix = " ".repeat(inset) + (this.focused ? draw.CURSOR_MARKER : "") + cursorOpen + " " + cursorClose;
            const cells = hint ? draw.visibleWidth(hint) : 0;
            const row = surface.lines[y];
            if (hint && row.startsWith(prefix + " ".repeat(cells))) {
              surface.lines[y] = prefix + noticeInk(ctx.ui.theme, "muted", hint) + row.slice(prefix.length + cells);
            }
          }
          alarm?.plan(moment && surface.hit && !covered ? moment.next : undefined);
          const body = surface.lines.map((line, i) => ink && i < surface.lines.length - surface.spill ? `${ink}${line}\x1b[49m` : line);
          let below: string[] = [];
          if (usage !== undefined) {
            // Same full-width footer string; don't truncate it again to make the mascot fit.
            const n = draw.visibleWidth(usage);
            if (surface.spill && !tail.length && !menu.length && n <= draftWidth &&
                (!surface.bandOnSpill || safeImageRow(draw.stripTerminalSequences(usage)))) {
              const end = body.length - 1;
              body[end] = surface.bandOnSpill ? usage + body[end].slice(n) : usage;
            } else below = [usage];
          }
          this.layout = { width, draftWidth, hit: surface.hit && { ...surface.hit, y: head.length + surface.hit.y },
            draftY: head.length + surface.pad, count: draft.length, menuY: head.length + body.length + tail.length, nativeHeight: native.length };
          return [...head, ...body, ...tail, ...menu, ...below];
        }
        handleMouse(e:TuiMouseEvent) {
          const layout = this.layout, press = this.pressedAt;
          if (e.type === "press" || e.type === "click") this.pressedAt = undefined;
          if (!layout || layout.width !== e.width) return super.handleMouse(e);
          const { hit, draftY, count, menuY, nativeHeight } = layout;
          if (hit && e.button === "left" && e.x >= hit.x && e.x < layout.width && e.y >= hit.y && e.y < hit.y + hit.rows) {
            if (e.type === "press") this.pressedAt = hit;
            if (e.type === "click" && press?.x === hit.x && press.y === hit.y && press.rows === hit.rows) toggle();
            return { handled: true };
          }
          // Pi expects a top rule before the draft and two rules before the suggestion list.
          const y = e.y >= menuY ? count + 2 + e.y - menuY : e.y - draftY + 1;
          if ((e.y >= draftY && e.y < draftY + count) || (e.y >= menuY && y < nativeHeight))
            return super.handleMouse({ ...e, y, width: e.y >= menuY ? layout.width : layout.draftWidth, height: nativeHeight });
          return e.type === "click" && e.button === "left" ? { handled: true, focus: true } : undefined;
        }
      }(tui,theme,kb,{embedWorkingStatus:true,paddingX:TEXT_INSET});
      // An extension can also call setEditorText/pasteToEditor. Only a foreground terminal dispatch
      // that actually inserts the first text wakes Stela. Never retain, modify or consume keystrokes.
      if (motion) offInput = ctx.ui.onTerminalInput(data => {
        if (!editor.focused || faces?.working || tui.hasOverlay() || draw.getCapabilities().images !== "kitty") return;
        terminalText = !!data && (data.includes("\x1b[201~") || !/[\p{Cc}]/u.test(data) ||
          draw.decodeKittyPrintable(data) !== undefined || /^\x1b\[27;[12];\d+~$/.test(data) ||
          kb.matches(data, "tui.input.newLine") || kb.matches(data, "tui.editor.yank"));
        if (terminalText && (["tui.editor.historyPrevious", "tui.editor.historyNext", "tui.editor.cursorUp", "tui.editor.cursorDown"] as const)
            .some(key => kb.matches(data, key))) terminalText = false;
        if (terminalText) queueMicrotask(() => { terminalText = false; });
      });
      turnHint?.attach(editor);
      caption?.attach(editor, () => imagesEnabled && draw.getCapabilities().images === "kitty" && !tui.hasOverlay() && !editor.isShowingAutocomplete());
      return editor;
    });
  });
}
