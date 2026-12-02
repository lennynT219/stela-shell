import type { CustomEditor, ExtensionAPI, ExtensionContext, InteractiveMode, Theme } from "@earendil-works/pi-coding-agent";
import { editorKeyLabel, noticeInk } from "./editor-notice-style.ts";

type Indicator = Parameters<CustomEditor["setWorkingStatusIndicator"]>[0];
type Drawing = Pick<typeof import("@earendil-works/pi-tui"), "visibleWidth" | "stripTerminalSequences">;
const reasons = ["manual", "threshold", "overflow"] as const;
type Reason = typeof reasons[number];
const queueHelp = "Si envías un mensaje, queda en cola.";

/** Adapt the native compaction indicator in our editor, not a line of user text.
 * Pi still owns its spinner, lifetime, Escape action and queue. */
export function compactionEditorRows(indicator: Indicator, hidden: number, width: number, theme: Theme, draw: Drawing, cancelKey?: string, showHelp = false) {
  if (indicator?.kind !== "compaction" || typeof indicator.renderSpinnerInBorder !== "function") return;
  const message = Reflect.get(indicator, "message");
  const match = typeof message === "string" && /^(Compacting context|Auto-compacting|Context overflow detected, Auto-compacting)\.\.\. \([^\r\n]* to cancel\)$/u.exec(message);
  if (!match) return;
  const reason = match[1] === "Compacting context" ? "manual" : match[1] === "Auto-compacting" ? "threshold" : "overflow";
  const spinner = draw.stripTerminalSequences(indicator.renderSpinnerInBorder(3)).trim();
  if (!/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]$/u.test(spinner)) return;
  const gutter = " ", gap = noticeInk(theme, "muted", " · ");
  const fits = (s: string) => draw.visibleWidth(s) <= width;
  const verb = [`${spinner} Compactando contexto`, `${spinner} Compactando`].find(s => fits(gutter + s));
  if (!verb) return;
  const rows = [gutter + noticeInk(theme, "now", verb)];
  const add = (text: string) => {
    if (!text || !fits(gutter + text)) return;
    const last = rows.at(-1)!;
    if (fits(last + gap + text)) rows[rows.length - 1] = last + gap + text;
    else rows.push(gutter + text);
  };
  if (reason === "threshold") add(noticeInk(theme, "muted", "Automática"));
  if (reason === "overflow") add(noticeInk(theme, "recovery", "Recuperación"));
  if (cancelKey) add(noticeInk(theme, "text", editorKeyLabel(cancelKey)) + noticeInk(theme, "muted", ": cancelar"));
  if (hidden > 0) add(noticeInk(theme, "muted", `↑ ${hidden} más`));
  // Pi also uses the overflow indicator for a truncated response; the label
  // identifies recovery, not proof that the context window actually filled.
  if (showHelp && fits(gutter + queueHelp)) rows.push(gutter + noticeInk(theme, "muted", queueHelp));
  return rows;
}

type Mode = {
  sessionManager: ExtensionContext["sessionManager"];
  session?: { isCompacting: boolean };
  isInitialized?: boolean;
  compactionQueuedMessages?: unknown[];
};
type UiEvent = { type: string; reason?: Reason; aborted?: boolean; result?: unknown; errorMessage?: string };
type Notify = (this: Mode, message: string) => unknown;
type Handle = (this: Mode, event: UiEvent) => unknown;
type Methods = { showError: Notify; showWarning: Notify; showStatus: Notify; handleEvent: Handle };
const cancelled = "Compactación cancelada";
const nothing = new Map([
  ["Compaction failed: Already compacted", "El contexto ya está compactado"],
  ["Compaction failed: Nothing to compact (session too small)", "No hay suficiente contexto para compactar"],
]);
const nativeFailure = {
  manual: "Compaction failed: ", threshold: "Auto-compaction failed: ", overflow: "Context overflow recovery failed: ",
};

function failure(reason: Reason, message: string) {
  if (reason === "overflow") {
    if (message === "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.") {
      return "No se pudo recuperar el contexto tras un intento de compactación y reintento. Reduce el contexto o elige un modelo con mayor capacidad.";
    }
    if (message === "Truncated response recovery failed after one compact-and-retry attempt.") {
      return "No se pudo recuperar la respuesta truncada tras un intento de compactación y reintento.";
    }
  }
  const prefix = nativeFailure[reason];
  let detail = message.startsWith(prefix) ? message.slice(prefix.length) : message;
  // Translate Pi's own nested diagnostic prefix, not the provider's free text.
  const summaryFailure = "Summarization failed: ";
  if (detail.startsWith(summaryFailure)) detail = "Falló la generación del resumen: " + detail.slice(summaryFailure.length);
  const title = reason === "overflow" ? "No se pudo recuperar el contexto" : "No se pudo compactar el contexto";
  return detail ? `${title}: ${detail}` : title;
}

/** Pi 1.7 has lifecycle events, but no formatter hook for its notices. Adapt only
 * the initialized interactive owner's native UI calls; never return a decision
 * from a compaction hook or hand the translated event back to the engine. */
export function mountCompactionNotices(Interactive: typeof InteractiveMode | undefined, ctx: ExtensionContext) {
  if (ctx.mode !== "tui" || !Interactive) return;
  const proto = Interactive.prototype as unknown as Methods;
  const descriptors = new Map<keyof Methods, PropertyDescriptor>();
  for (const key of ["showError", "showWarning", "showStatus", "handleEvent"] as const) {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (!d?.writable || typeof d.value !== "function") return;
    descriptors.set(key, d);
  }
  const {showError, showWarning, showStatus, handleEvent} = proto;
  const manager = ctx.sessionManager, sessionId = manager.getSessionId();
  let live = true;
  const owns = (mode: Mode) => live && mode.isInitialized === true && mode.sessionManager === manager && manager.getSessionId() === sessionId;
  const neutral = new WeakMap<Mode, {from: string; to: string}>();
  const replacements: Methods = {
    handleEvent(event) {
      if (!owns(this) || event.type !== "compaction_end" || !event.reason || !reasons.includes(event.reason)) return handleEvent.call(this, event);
      const raw = event.errorMessage;
      // For the initialized renderer, Pi dispatches this part of compaction_end
      // synchronously, before its asynchronous queue continuation. Keep the scope
      // open just for that dispatch, not for the lifetime of the promise.
      const plain = event.reason === "manual" ? (event.aborted ? {from: "Compaction cancelled", to: cancelled}
        : typeof raw === "string" && !event.result && nothing.has(raw) ? {from: raw, to: nothing.get(raw)!} : undefined) : undefined;
      if (plain) {
        neutral.set(this, plain);
        try { return handleEvent.call(this, event); }
        finally { neutral.delete(this); }
      }
      if (!event.aborted && !event.result && typeof raw === "string" && raw) {
        return handleEvent.call(this, {...event, errorMessage: failure(event.reason, raw)});
      }
      return handleEvent.call(this, event);
    },
    showError(message) {
      if (owns(this)) {
        const plain = neutral.get(this);
        if (plain?.from === message) return showStatus.call(this, plain.to);
        if (message === "Wait for the current compaction or tree navigation to finish before navigating the session tree.") {
          return showStatus.call(this, "Espera a que termine la compactación o la navegación en curso para seguir en el árbol de la sesión.");
        }
        if (message === "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.") {
          return showStatus.call(this, "Espera a que termine la compactación para volver a enviar el mensaje.");
        }
        const queueError = this.compactionQueuedMessages?.length && /^Failed to send queued (messages?): ([\s\S]*)$/u.exec(message);
        if (queueError) {
          const title = queueError[1] === "messages" ? "No se pudieron enviar los mensajes en cola" : "No se pudo enviar el mensaje en cola";
          return showError.call(this, `${title} tras la compactación: ${queueError[2]}`);
        }
      }
      return showError.call(this, message);
    },
    showWarning(message) {
      if (owns(this) && this.session?.isCompacting && message === "Wait for compaction to finish before reloading.") {
        return showStatus.call(this, "Espera a que termine la compactación para recargar.");
      }
      return showWarning.call(this, message);
    },
    showStatus(message) {
      if (owns(this)) {
        if (message === "Queued message for after compaction" && this.session?.isCompacting) {
          return showStatus.call(this, "Mensaje en cola hasta que termine la compactación");
        }
        if (message === "Auto-compaction cancelled") return showStatus.call(this, cancelled);
        const count = /^Session compacted ([1-9]\d*) (time|times)$/u.exec(message);
        if (count) return showStatus.call(this, `La sesión se compactó ${count[1]} ${count[1] === "1" ? "vez" : "veces"}`);
      }
      return showStatus.call(this, message);
    },
  };
  for (const [key, d] of descriptors) Object.defineProperty(proto, key, {...d, value: replacements[key]});
  return () => {
    live = false;
    for (const [key, d] of descriptors) if (proto[key] === replacements[key]) Object.defineProperty(proto, key, d);
  };
}

export function registerCompactionNotices(pi: ExtensionAPI, Interactive: typeof InteractiveMode | undefined) {
  let detach: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => { detach?.(); detach = mountCompactionNotices(Interactive, ctx); });
  pi.on("session_shutdown", () => { detach?.(); detach = undefined; });
}
