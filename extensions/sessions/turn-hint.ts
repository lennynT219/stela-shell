import type { CustomEditor, ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { editorKeyLabel, noticeInk } from "./editor-notice-style.ts";

type Action = "tui.input.submit" | "app.message.followUp";

/** Advise the currently focused editor, without owning its input or either queue. */
export function registerTurnHint(pi: ExtensionAPI, Editor: typeof CustomEditor, keys: (action: Action) => readonly string[],
  fit: (line: string, width: number) => string, mountSurfaces?: (tui: TUI, theme: Theme, ctx: ExtensionContext) => (() => void) | undefined) {
  const inline = new WeakSet<CustomEditor>();
  const hints = (ctx: ExtensionContext, theme: Theme, editor: Component | null | undefined) => {
    if (ctx.isIdle() || !(editor instanceof Editor) || editor.disableSubmit || editor.isShowingAutocomplete()) return [];
    // Don't expand pasted attachments or retain the draft. Commands and shell input have different submit semantics.
    const draft = editor.getText().trimStart();
    if (!draft || /^[!/]/u.test(draft)) return [];
    return ([["tui.input.submit", "ahora", "now"], ["app.message.followUp", "después", "later"]] as const).flatMap(([action, word, role]) => {
      const first = keys(action)[0];
      return first ? [noticeInk(theme, "text", `${editorKeyLabel(first)}: `) + noticeInk(theme, role, word)] : [];
    });
  };
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget("ss-turn-hint", (tui, theme) => {
      const dispose = mountSurfaces?.(tui, theme, ctx);
      return {
        dispose,
        invalidate() {},
        render(width) {
          const editor = tui.getFocusedComponent?.();
          if (editor instanceof Editor && inline.has(editor)) return [];
          const parts = hints(ctx, theme, editor);
          return parts.length ? [fit(parts.join(noticeInk(theme, "muted", " · ")), width)] : [];
        },
      };
    });
  });
  return {
    attach(editor: CustomEditor) { inline.add(editor); },
    forEditor(ctx: ExtensionContext, tui: TUI, editor: CustomEditor) {
      return tui.getFocusedComponent?.() === editor ? hints(ctx, ctx.ui.theme, editor) : [];
    },
  };
}

export type TurnHint = ReturnType<typeof registerTurnHint>;
