import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { compactionEditorRows, mountCompactionNotices } from "../compaction-notices.ts";
import { mountCompactionTranscript } from "../compaction-summary.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
async function runtime() {
  const require = createRequire(cli!);
  const base = dirname(cli!);
  const interactive = join(/[\\/]bundle$/u.test(base) ? dirname(base) : base, "modes/interactive");
  const ui = await import(pathToFileURL(require.resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const host = await import(pathToFileURL(join(interactive, "../../index.js")).href) as typeof import("@earendil-works/pi-coding-agent");
  const themes = await import(pathToFileURL(join(interactive, "theme/theme.js")).href);
  return {ui, host, interactive, themes, text: (rows: readonly string[]) => rows.map(s => ui.stripTerminalSequences(s).trim()).filter(Boolean).join("\n")};
}

test("the three compaction indicators retain the live spinner, configured cancel key and narrow layout", {skip: !cli}, async () => {
  const {ui, interactive, themes, text} = await runtime();
  const dark = themes.loadThemeFromPath(join(interactive, "theme/dark.json"), "truecolor");
  const light = themes.loadThemeFromPath(join(interactive, "theme/light.json"), "256color");
  const indicator = (label: string, kind = "compaction") => ({kind, message: label, renderSpinnerInBorder: () => "\x1b[31m⠦\x1b[39m"}) as unknown as Parameters<typeof compactionEditorRows>[0];
  const manual = indicator("Compacting context... (escape to cancel)");
  const auto = indicator("Auto-compacting... (f7 to cancel)");
  const recovery = indicator("Context overflow detected, Auto-compacting... (escape to cancel)");
  assert.equal(text(compactionEditorRows(manual, 0, 84, dark, ui, "escape")!), "⠦ Compactando contexto · Esc: cancelar");
  assert.equal(text(compactionEditorRows(auto, 0, 84, dark, ui, "f7")!), "⠦ Compactando contexto · Automática · F7: cancelar");
  assert.match(text(compactionEditorRows(recovery, 0, 100, dark, ui, "escape", true)!), /Recuperación · Esc: cancelar\nSi envías un mensaje, queda en cola\./u);
  const narrow = compactionEditorRows(recovery, 3, 38, light, ui, "ctrl+g", true)!;
  assert.ok(narrow.every(line => ui.visibleWidth(line) <= 38));
  assert.match(text(narrow), /Recuperación[\s\S]*Ctrl\+G: cancelar[\s\S]*↑ 3 más[\s\S]*queda en cola/u);
  assert.doesNotMatch(text(compactionEditorRows(manual, 0, 38, dark, ui)!), /cancelar/u);
  assert.equal(compactionEditorRows(indicator("unrecognized"), 0, 84, dark, ui), undefined);
  assert.equal(compactionEditorRows(indicator("Auto-compacting... (escape to cancel)", "retry"), 0, 84, dark, ui), undefined);
  const old = process.env.NO_COLOR;
  try {
    process.env.NO_COLOR = "1";
    assert.ok(compactionEditorRows(recovery, 0, 38, light, ui, "escape")!.every(line => !line.includes("\x1b")));
  } finally { if (old === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = old; }
});

test("native compaction notices distinguish cancellation, no work, failures and temporary blocks without changing lifecycle data", async () => {
  type Event = {type: string; reason?: string; aborted?: boolean; errorMessage?: string; willRetry?: boolean; result?: unknown};
  const manager = {getSessionId: () => "test"};
  class Native {
    isInitialized = true;
    sessionManager = manager;
    session = {isCompacting: true};
    compactionQueuedMessages: string[] = [];
    lines: [string, string][] = [];
    events: Event[] = [];
    showError(message: string) { this.lines.push(["error", message]); }
    showStatus(message: string) { this.lines.push(["neutral", message]); }
    showWarning(message: string) { this.lines.push(["warning", message]); }
    async handleEvent(event: Event) {
      this.events.push(event);
      if (event.aborted) {
        if (event.reason === "manual") this.showError("Compaction cancelled");
        else this.showStatus("Auto-compaction cancelled");
      } else if (event.errorMessage) {
        if (event.reason === "manual") this.showError(event.errorMessage);
        else this.lines.push(["error", event.errorMessage]);
      }
    }
  }
  const before = Native.prototype.handleEvent;
  const ctx = {mode: "tui", sessionManager: manager} as Parameters<typeof mountCompactionNotices>[1];
  const dispose = mountCompactionNotices(Native as unknown as Parameters<typeof mountCompactionNotices>[0], ctx);
  assert.ok(dispose);
  try {
    const current = new Native();
    const end = (reason: string, errorMessage?: string, aborted = false) => Object.freeze({type: "compaction_end", reason, errorMessage, aborted, willRetry: false});
    await current.handleEvent(end("manual", undefined, true));
    await current.handleEvent(end("threshold", undefined, true));
    await current.handleEvent(end("manual", "Compaction failed: Already compacted"));
    await current.handleEvent(end("manual", "Compaction failed: Nothing to compact (session too small)"));
    const failure = end("overflow", "Context overflow recovery failed: provider detail\nsecond line");
    await current.handleEvent(failure);
    assert.equal(failure.errorMessage, "Context overflow recovery failed: provider detail\nsecond line");
    assert.equal(current.events.at(-1)?.willRetry, false);
    await current.handleEvent(end("threshold", "Auto-compaction failed: Summarization failed: diagnostic"));
    await current.handleEvent(end("overflow", "Truncated response recovery failed after one compact-and-retry attempt."));
    current.showStatus("Queued message for after compaction");
    current.showWarning("Wait for compaction to finish before reloading.");
    current.showError("Wait for the current compaction or tree navigation to finish before navigating the session tree.");
    current.compactionQueuedMessages.push("original");
    current.showError("Failed to send queued messages: connection unavailable");
    current.showStatus("Session compacted 2 times");
    assert.deepEqual(current.compactionQueuedMessages, ["original"]);
    assert.deepEqual(current.lines, [
      ["neutral", "Compactación cancelada"], ["neutral", "Compactación cancelada"],
      ["neutral", "El contexto ya está compactado"], ["neutral", "No hay suficiente contexto para compactar"],
      ["error", "No se pudo recuperar el contexto: provider detail\nsecond line"],
      ["error", "No se pudo compactar el contexto: Falló la generación del resumen: diagnostic"],
      ["error", "No se pudo recuperar la respuesta truncada tras un intento de compactación y reintento."],
      ["neutral", "Mensaje en cola hasta que termine la compactación"],
      ["neutral", "Espera a que termine la compactación para recargar."],
      ["neutral", "Espera a que termine la compactación o la navegación en curso para seguir en el árbol de la sesión."],
      ["error", "No se pudieron enviar los mensajes en cola tras la compactación: connection unavailable"],
      ["neutral", "La sesión se compactó 2 veces"],
    ]);
    const other = new Native();
    other.sessionManager = {getSessionId: () => "other"};
    await other.handleEvent(failure);
    assert.equal(other.events[0], failure);
    assert.deepEqual(other.lines, [["error", failure.errorMessage]]);
    const successful = {...end("overflow"), result: {summary: "original"}, willRetry: true};
    await current.handleEvent(successful);
    assert.equal(current.events.at(-1), successful);
  } finally { dispose(); }
  assert.equal(Native.prototype.handleEvent, before);
});

test("only a native summary and its optional billed usage are localized, including expansion, invalidation and detach", {skip: !cli}, async () => {
  const {ui, host, interactive, themes, text} = await runtime();
  const {ThemedText} = await import(pathToFileURL(join(interactive, "components/themed-text.js")).href);
  themes.initTheme("dark");
  const {Container, Spacer} = ui;
  const slots = Array.from({length: 7}, () => new Container());
  const chat = new Container();
  for (const item of [new Container(), new Container(), chat]) slots[0].addChild(item);
  const message = Object.freeze({role: "compactionSummary" as const, tokensBefore: 8321, timestamp: 0,
    summary: "**Compacted from 8,321 tokens**\n\nTexto original · `Café`."});
  const summary = new host.CompactionSummaryMessageComponent(message);
  const usage = new ThemedText(() => "Compaction: 1.3k tokens billed (~$0.42)", 1, 0);
  const unrelated = new ThemedText(() => "Branch summary: 1 tokens billed", 1, 0);
  for (const item of [summary, new Spacer(1), usage, unrelated]) chat.addChild(item);
  const dispose = mountCompactionTranscript({children: slots} as any, host.CompactionSummaryMessageComponent, ui, () => themes.theme, () => "f4");
  assert.ok(dispose);
  try {
    const collapsed = text(chat.render(84));
    assert.match(collapsed, /Resumen de compactación\nContexto compactado · .* tokens antes · F4: ver resumen/u);
    assert.match(collapsed, /Uso de compactación: 1\.3k tokens facturados \(≈US\$0\.42\)/u);
    assert.match(collapsed, /Branch summary: 1 tokens billed/u);
    assert.doesNotMatch(collapsed, /Texto original/u);
    summary.setExpanded(true);
    chat.invalidate();
    const expanded = text(chat.render(84));
    assert.match(expanded, /Contexto compactado · .* tokens antes\nCompacted from 8,321 tokens\nTexto original · Café\./u);
    assert.equal(Reflect.get(summary, "message"), message);
    const second = new host.CompactionSummaryMessageComponent(message);
    chat.addChild(second);
    assert.match(text(second.render(84)), /Resumen de compactación/u);
    assert.equal(chat.children.filter(child => child === usage).length, 1);
    assert.ok(chat.render(38).every(line => ui.visibleWidth(line) <= 38));
  } finally { dispose(); }
  const native = text(chat.render(84));
  assert.match(native, /\[compaction\]/u);
  assert.match(native, /Compaction: 1\.3k tokens billed/u);
  assert.equal(chat.addChild, Container.prototype.addChild);
});
