import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ObservedQuota, Quota, QuotaRead } from "./codex-quota.ts";

export const QUOTA_REFRESH_MS = 5_000;
const MAX_SAMPLE_AGE = 5 * 60_000;
const LOADING = {state:"loading"} as const, UNAVAILABLE = {state:"unavailable"} as const;
export type QuotaSource = "pi" | "cli";
export type QuotaReader = (signal: AbortSignal, ctx: ExtensionContext, source: QuotaSource) => Promise<QuotaRead>;

export function quotaSource(ctx: ExtensionContext, panelOpen: boolean, offline = process.env.PI_OFFLINE !== undefined): QuotaSource | undefined {
  if (ctx.mode !== "tui" || offline) return;
  if (ctx.model?.provider === "openai-codex") return "pi";
  // The CLI does not attest Pi's effective login. Don't start it in the background for the footer.
  return panelOpen ? "cli" : undefined;
}

const modelKey = (m: ExtensionContext["model"]) => JSON.stringify([m?.provider,m?.api,m?.id,m?.baseUrl]);
type Status = Exclude<Quota,{state:"ok"}>;
type Sample = { quota: ObservedQuota["quota"]; expires: number; matchesLogin?: () => boolean };
interface Scope {
  ctx: ExtensionContext; manager: ExtensionContext["sessionManager"]; cwd: string;
  session: string; model: string; source: QuotaSource; status: Status;
  sample?: Sample; request?: AbortController; ticker?: NodeJS.Timeout; expiry?: NodeJS.Timeout;
}
const matches = (scope: Scope, ctx: ExtensionContext) => ctx.mode === "tui" && ctx.cwd === scope.cwd &&
  ctx.sessionManager === scope.manager && ctx.sessionManager.getSessionId() === scope.session && modelKey(ctx.model) === scope.model;
function matchesLogin(check: () => boolean) {
  try { return check(); } catch { return false; }
}

/** One timer and one active read per selected route in the owning TUI. Rendering
 * only projects a validated sample; it never resolves OAuth or makes a service request. */
export function createQuotaRefresh(read: QuotaReader, redraw: () => void) {
  let active: Scope | undefined;
  const current = (scope: Scope) => active === scope && matches(scope,scope.ctx);
  const clearSample = (scope: Scope) => {
    clearTimeout(scope.expiry); scope.expiry = undefined; scope.sample = undefined;
  };
  const stop = () => {
    const scope = active; active = undefined;
    if (!scope) return;
    clearInterval(scope.ticker); clearSample(scope); scope.request?.abort();
  };
  const usable = (scope: Scope) => {
    const sample = scope.sample;
    if (sample && (sample.expires <= Date.now() || (sample.matchesLogin && !matchesLogin(sample.matchesLogin)))) {
      clearSample(scope); return undefined;
    }
    return sample;
  };
  const publish = (scope: Scope, receipt: QuotaRead) => {
    clearSample(scope);
    scope.status = UNAVAILABLE;
    const observed = "quota" in receipt;
    const quota = observed ? receipt.quota : receipt;
    if (quota.state !== "ok") { scope.status = quota; return; }
    if (!quota.windows.length || (scope.source === "pi") !== observed) return;
    const check = observed ? () => receipt.matchesLogin() : undefined;
    if (check && !matchesLogin(check)) return;
    const now = Date.now(), expires = Math.min(now+MAX_SAMPLE_AGE,...quota.windows.map(w=>w.reset ? w.reset*1000 : Infinity));
    if (expires <= now) return;
    scope.sample = {quota,expires,matchesLogin:check};
    // Stop displaying the observation at the first reset, even with no input
    // or when the next scheduled refresh is still waiting on the network.
    scope.expiry = setTimeout(() => { if (current(scope)) { clearSample(scope); redraw(); } },expires-now);
    scope.expiry.unref();
  };
  const tick = (scope: Scope) => {
    if (!current(scope)) { if (active === scope) { stop(); redraw(); } return; }
    const hadSample = scope.sample;
    if (hadSample && !usable(scope)) redraw();
    if (scope.request) return; // Skip a tick if the bounded previous request hasn't finished.
    const request = scope.request = new AbortController();
    void (async () => {
      try {
        const result = await read(request.signal,scope.ctx,scope.source);
        if (!request.signal.aborted && current(scope)) publish(scope,result);
      } catch {
        if (!request.signal.aborted && current(scope)) publish(scope,UNAVAILABLE);
      } finally {
        if (active === scope) { scope.request = undefined; redraw(); }
      }
    })();
  };
  return {
    select(ctx: ExtensionContext, source: QuotaSource | undefined) {
      if (active && active.source === source && matches(active,ctx)) return;
      stop();
      if (!source || ctx.mode !== "tui") return;
      const manager = ctx.sessionManager;
      const scope: Scope = active = {ctx,manager,cwd:ctx.cwd,session:manager.getSessionId(),model:modelKey(ctx.model),source,status:LOADING};
      scope.ticker = setInterval(() => tick(scope),QUOTA_REFRESH_MS);
      scope.ticker.unref();
      tick(scope);
    },
    stop,
    panel(ctx: ExtensionContext): Quota {
      const scope = active;
      return scope && matches(scope,ctx) ? usable(scope)?.quota ?? scope.status : UNAVAILABLE;
    },
    footer(ctx: ExtensionContext): Quota | undefined {
      const scope = active;
      return scope?.source === "pi" && matches(scope,ctx) ? usable(scope)?.quota : undefined;
    },
  };
}
