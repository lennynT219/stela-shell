import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { delimiter, isAbsolute } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { activeState, REQUEST_TASKS, TASKS_EVENT, type TaskSignal } from "../activity-events.ts";
import { readCodexQuota, type ObservedQuota, type QuotaRead } from "./codex-quota.ts";
import { BRAIN_OBSERVED, readPanelPrincipal, type BrainSignal } from "../panel-observations.ts";
import { registerDeliveries, deliveryText, lastDelivery } from "./panel-delivery.ts";
import { capabilityLines } from "./capabilities.ts";
import { watchGit } from "./git-summary.ts";
import { activityView, type Drawing, type ViewState } from "./activity-view.ts";
import { herdrRoute, watchQuestions, type AttentionTransport, type PeerQuestion } from "./attention.ts";
import type { SessionTransport } from "./protocol.ts";

const exec = promisify(execFile);
const widgetKey = "ss-activity";

/** Pi 1.6 TuiBase exposes its current focus; the smaller extension TUI interface does not require it.
 * No text/keystrokes are inspected. An unknown host or generic custom view is never a question. */
function focusedDialog(tui: TUI | undefined, isNativeDialog: (c: Component) => boolean): Component | null {
  const component = (tui as (TUI & { getFocusedComponent?(): Component | null }) | undefined)?.getFocusedComponent?.();
  return component && isNativeDialog(component) ? component : null;
}

/** Check the exact foreground process and its *current* blocked status before handing the keyboard to Herdr. */
export function matchesTarget(q: PeerQuestion, data: unknown): boolean {
  const t = data as { address?: string; state?: string; foreground?: { pid: number }; status?: { state: string; app?: string; kind?: string } } | null;
  return !!q.route && !!t && t.address === q.route.address && t.state === "live" && t.foreground?.pid === q.route.pid &&
    t.status?.app === "pi" && t.status.state === "blocked" && (t.status.kind === "permission" || t.status.kind === "question");
}
function coreEnvironment() {
  const searchPath = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  if (!searchPath.length || !process.env.HC_TERMINAL_SOCKET) throw new Error("No local Herdr route");
  return { ...process.env, HC_SOCKET: process.env.HC_TERMINAL_SOCKET, PATH: searchPath.join(delimiter) };
}
async function checkTerminal(q: PeerQuestion, signal: AbortSignal): Promise<boolean> {
  const { stdout } = await exec("hc", ["get", q.route!.address, "--json"], { signal, env: coreEnvironment(), timeout: 1500, maxBuffer: 256 * 1024, windowsHide: true });
  return matchesTarget(q, JSON.parse(stdout)); // metadata only, never `hc read` or the user's keystrokes
}
async function attach(tui: TUI, address: string, signal: AbortSignal) {
  signal.throwIfAborted();
  tui.stop();
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("hc", ["attach", "--history", "0", address], { stdio: "inherit", env: coreEnvironment(), signal, shell: false });
      child.once("error", reject); child.once("exit", code => code === 0 ? resolve() : reject(new Error("Herdr attach ended")));
    });
  } finally { if (!signal.aborted) { tui.start(); tui.requestRender(true); } }
}
const QUOTA_PREVIEW_AGE = 5 * 60_000;
const quotaScope = (m: ExtensionContext["model"]) => [m?.provider,m?.api,m?.id,m?.baseUrl].join("\0");

export function registerActivity(pi: ExtensionAPI, drawing: Drawing, isNativeDialog: (c: Component) => boolean, dependencies = { route: herdrRoute, check: checkTerminal, attach }, readQuota: (signal: AbortSignal, ctx: ExtensionContext) => Promise<QuotaRead> = readCodexQuota) {
  let owner: ExtensionContext | undefined, session = "", host: TUI | undefined;
  let view: ReturnType<typeof activityView> | undefined, watching: ReturnType<typeof watchQuestions> | undefined;
  let lifetime = new AbortController(), jumping = false;
  const state: ViewState = { open: false, tasks: [], questions: [] };
  const owns = (ctx: ExtensionContext) => ctx.mode === "tui" && owner?.sessionManager === ctx.sessionManager && owner.cwd === ctx.cwd && session === ctx.sessionManager.getSessionId();
  const resetDelivery = registerDeliveries(pi,owns,d => { state.delivery=d; if (state.open) host?.requestRender(); });
  let stopGit: (() => void) | undefined;
  const clearGit = () => { stopGit?.(); stopGit = undefined; state.git = undefined; };
  let projectChecked = false, projectRequest: AbortController | undefined;
  const cancelProject = () => { projectRequest?.abort(); projectRequest = undefined; };
  const loadProject = () => {
    const ctx = owner;
    if (!ctx || projectChecked) return;
    projectChecked = true;
    const request = projectRequest = new AbortController();
    const settle = (title?: string | null) => {
      if (request !== projectRequest || !owns(ctx)) return;
      projectRequest = undefined;
      if (title === undefined) return;
      state.project = title;
      if (state.open) host?.requestRender();
    };
    void readPanelPrincipal(ctx, request.signal).then(settle, () => settle());
  };
  let quotaRequest: AbortController | undefined, quotaTimer: NodeJS.Timeout | undefined;
  let recentQuota: { result: ObservedQuota; scope: string; expires: number } | undefined;
  const stopQuotaTimer = () => { clearTimeout(quotaTimer); quotaTimer = undefined; };
  const forgetQuota = () => { stopQuotaTimer(); recentQuota = undefined; };
  const cancelQuota = () => { quotaRequest?.abort(); quotaRequest = undefined; state.quota = undefined; };
  const freshQuota = (ctx: ExtensionContext) => recentQuota && owns(ctx) && recentQuota.expires > Date.now() &&
    recentQuota.scope === quotaScope(ctx.model) ? recentQuota : undefined;
  const validateQuota = (ctx: ExtensionContext) => {
    const snapshot = freshQuota(ctx);
    try { if (snapshot?.result.matchesLogin()) return snapshot; } catch { /* no identity established */ }
    forgetQuota(); return undefined;
  };
  const watchClosedQuota = () => {
    const ctx = owner;
    if (!ctx || state.open || !recentQuota) return;
    const snapshot = validateQuota(ctx);
    if (!snapshot) { host?.requestRender(); return; }
    // Only a local credential comparison while this short-lived reading is reusable.
    // Never resolve/refresh OAuth or ask Codex to update the footer.
    quotaTimer = setTimeout(watchClosedQuota,Math.max(1,Math.min(5_000,snapshot.expires-Date.now())));
    quotaTimer.unref();
  };
  const loadQuota = () => {
    const ctx = owner;
    if (!ctx) return;
    const scope = quotaScope(ctx.model), request = quotaRequest = new AbortController();
    state.quota = validateQuota(ctx)?.result.quota ?? {state:"loading"};
    const settle = (result: QuotaRead) => {
      if (request !== quotaRequest || !state.open || !owns(ctx)) return;
      quotaRequest = undefined;
      if ("quota" in result) {
        if (scope === quotaScope(ctx.model)) {
          state.quota = result.quota;
          const expires = Math.min(Date.now()+QUOTA_PREVIEW_AGE,...result.quota.windows.map(w=>w.reset ? w.reset*1000 : Infinity));
          recentQuota = {result,scope,expires};
        } else { state.quota = {state:"unavailable"}; forgetQuota(); }
      } else { state.quota = result; forgetQuota(); }
      host?.requestRender();
    };
    void readQuota(request.signal, ctx).then(settle, () => settle({state:"unavailable"}));
  };
  const toggle = () => {
    if (!view || !owner) return;
    clearGit(); cancelQuota(); stopQuotaTimer(); state.open = !state.open;
    if (state.open) { loadProject(); loadQuota(); }
    else watchClosedQuota();
    view.refresh();
    if (state.open) stopGit = watchGit(owner.cwd, row => { state.git = row; host?.requestRender(); });
  };
  let displayRoute: ReturnType<typeof herdrRoute> = null;
  const canOpen = (q: PeerQuestion, r = displayRoute) => !!r && !!q.route && q.route.core === r.core && q.route.address !== r.address;
  const question = async (q?: PeerQuestion) => {
    const source = watching, ui = owner?.ui, tui = host, signal = lifetime.signal;
    if (!q || !source || !tui || !ui || jumping || signal.aborted) return;
    const same = () => !signal.aborted && source === watching && state.questions.some(p => p.id === q.id && p.token === q.token);
    if (!canOpen(q, dependencies.route())) { ui.notify("Consulta la pregunta en la terminal de origen; no hay una ruta local compatible.", "info"); return; }
    jumping = true;
    try {
      if (!same() || !await dependencies.check(q, signal) || !await source.current(q) || !same() || !canOpen(q, dependencies.route())) throw new Error("No current route");
      await dependencies.attach(tui, q.route!.address, signal);
    } catch { if (!signal.aborted) ui.notify("No se pudo verificar o abrir la terminal de esa pregunta. No se envió ninguna respuesta.", "warning"); }
    finally { if (lifetime.signal === signal) jumping = false; }
  };
  const stopPeers = () => { const old = watching; watching = undefined; old?.close(); };
  const stop = () => {
    lifetime.abort(); resetDelivery(); stopPeers(); clearGit(); cancelQuota(); forgetQuota(); cancelProject(); projectChecked = false; view?.dispose();
    owner?.ui.setWidget(widgetKey, undefined); owner = undefined; host = view = undefined;
    state.name = state.delivery = state.lastClosed = state.memory = state.project = undefined;
    state.open = false; state.capabilitiesExpanded = false; state.tasks = []; state.launched = undefined; state.questions = []; jumping = false; session = "";
  };
  const start = (_event: unknown, ctx: ExtensionContext) => {
    stop(); if (ctx.mode !== "tui") return;
    owner = ctx; session = ctx.sessionManager.getSessionId(); lifetime = new AbortController(); displayRoute = dependencies.route();
    state.name = ctx.sessionManager.getSessionName(); state.delivery = lastDelivery(ctx.sessionManager.getBranch());
    ctx.ui.setWidget(widgetKey, (tui, theme) => {
      view?.dispose(); host = tui; view = activityView(tui, theme, drawing, state, {
        toggle, question, canOpen, capabilities: () => capabilityLines(pi.getActiveTools(), ""),
        original: id => owns(ctx) && state.delivery?.id===id ? deliveryText(ctx.sessionManager.getBranch(),id) : undefined,
      });
      view.refresh();
      const widget = view.widget;
      return { ...widget, render(width) { watching?.sync(); return widget.render(width); } };
    });
    pi.events.emit(REQUEST_TASKS, undefined);
  };
  pi.events.on(TASKS_EVENT, (data: unknown) => {
    const e = data as TaskSignal;
    if (!e || !owner || e.manager !== owner.sessionManager || e.id !== session || !Array.isArray(e.tasks) || typeof e.claim !== "function") return;
    if (!Number.isSafeInteger(e.launched) || e.launched < 0) return;
    const rows = e.tasks.filter(t => t && typeof t.id === "string" && typeof t.label === "string" && typeof t.objective === "string" &&
      (t.lastAction === undefined || typeof t.lastAction === "string") && (activeState(t.state) || ["completed","failed","cancelled"].includes(t.state)));
    state.launched = e.launched;
    const c=e.lastClosed;
    state.lastClosed=c && typeof c.label==="string" && typeof c.id==="string" && ["completed","failed","cancelled"].includes(c.state)
      ? {id:c.id,label:c.label,state:c.state} : undefined;
    state.tasks = rows.filter(t => activeState(t.state)).slice(0, 8);
    view?.updateDetail(rows);
    e.claim(); view?.refresh();
  });
  pi.events.on(BRAIN_OBSERVED,(data:unknown)=>{
    const b=data as BrainSignal;
    if (!owner || !b || b.manager!==owner.sessionManager || b.session!==session || b.cwd!==owner.cwd) return;
    if (b.kind==="project" && (b.value==null || typeof b.value==="string")) {
      cancelProject(); projectChecked = true; state.project=b.value;
    } else if (b.kind==="memory" && ["unknown","read","saved","verified","uncertain"].includes(b.value)) state.memory=b.value;
    else return;
    if (state.open) host?.requestRender();
  });
  pi.on("session_info_changed",(_e,ctx)=>{ if (owns(ctx)) { state.name=ctx.sessionManager.getSessionName(); if (state.open) host?.requestRender(); } });
  pi.on("session_start", start); pi.on("session_tree", start); pi.on("session_shutdown", stop);
  pi.on("model_select", (e, ctx) => {
    if (!owns(ctx)) return;
    forgetQuota();
    if (state.open && (e.model.provider === "openai-codex" || e.previousModel?.provider === "openai-codex")) {
      cancelQuota(); loadQuota();
    }
    host?.requestRender();
  });
  pi.registerCommand("ss-activity", { description: "Abrir o cerrar el Panel de la sesión. Con el Panel enfocado, ? muestra la leyenda de Git y Brain.", handler: async (_args, ctx) => { if (owns(ctx)) toggle(); } });
  pi.registerShortcut("alt+a", { description: "Abrir o cerrar el Panel", handler: async ctx => { if (owns(ctx)) toggle(); } });
  pi.registerShortcut("alt+o", { description: "Enfocar el Panel abierto · Esc vuelve al editor", handler: async ctx => {
    if (owns(ctx)) view?.focusList();
  } });
  pi.registerShortcut("alt+c", { description: "Plegar o desplegar Capacidades en el Panel abierto", handler: async ctx => {
    if (owns(ctx)) view?.toggleCapabilitiesFromEditor();
  } });
  pi.registerShortcut("alt+j", { description: "Ver la pregunta pendiente en la sesión de origen", handler: async ctx => { if (owns(ctx)) await question(state.questions[0]); } });
  return {
    toggle,
    footerQuota: (ctx: ExtensionContext) => state.open ? undefined : freshQuota(ctx)?.result.quota,
    active: (ctx: ExtensionContext) => owns(ctx) && !!view,
    bind(ctx: ExtensionContext, transport: SessionTransport) {
      stopPeers(); if (!owns(ctx) || !transport.questionFor) return;
      watching = watchQuestions(transport as AttentionTransport, qs => { state.questions = qs; view?.refresh(); },
        dependencies.route, () => focusedDialog(host, isNativeDialog));
    },
    unbind: stopPeers,
  };
}
