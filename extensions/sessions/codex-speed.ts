import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hasCodexOAuth, readPiCodexSpeeds, sameCodexLogin, sameEffectiveCodexLogin } from "./codex-pi.ts";
import { directRoute, readDirectSpeeds, sameEffectiveLogin, sameLogin, type ReadCredential } from "./openai-speed.ts";
import { record, type Tier } from "./speed-tiers.ts";

const STANDARD = "Estándar";
type Scope = { session: string; provider: "openai" | "openai-codex"; model: string };
type Choice = Scope & { tier: Tier; fingerprint: string };

// Pi replaces extension instances on /reload, but retains the same session manager.
// This one-use handoff is process-local, not session history, profile settings, or a grant for other chats.
const reloadKey = Symbol.for("stela-shell.speed-reload.v1");
const host = globalThis as typeof globalThis & { [reloadKey]?: WeakMap<object, { cwd: string; expiresAt: number; choice: Choice }> };
function reloadChoices() {
  if (!Object.hasOwn(host, reloadKey)) Object.defineProperty(host, reloadKey, { value: new WeakMap() });
  return host[reloadKey] instanceof WeakMap ? host[reloadKey] : undefined;
}

function nativeProvider(ctx: ExtensionContext) {
  if (hasCodexOAuth(ctx)) return "openai-codex";
  if (directRoute(ctx)) return "openai";
}

/** A speed choice is local to this chat and model, with a bounded recheck on /reload. */
export function registerSpeed(pi: ExtensionAPI, credential: ReadCredential, readCodex = readPiCodexSpeeds) {
  let choice: Choice | undefined;
  let pending: AbortController | undefined, running = false;
  const reset = () => { pending?.abort(); pending = undefined; choice = undefined; };
  const matches = (ctx: ExtensionContext, value: Scope) => ctx.mode === "tui" && value.session === ctx.sessionManager.getSessionId() &&
    value.model === ctx.model?.id && value.provider === nativeProvider(ctx);
  const active = (ctx: ExtensionContext) => choice && matches(ctx, choice) ? choice : undefined;
  const sameGrant = (ctx: ExtensionContext, value: Choice) =>
    (value.provider === "openai-codex" ? sameCodexLogin : sameLogin)(ctx, credential, value.fingerprint);
  const discover = (ctx: ExtensionContext, provider: Scope["provider"], signal: AbortSignal) =>
    (provider === "openai-codex" ? readCodex : readDirectSpeeds)(ctx, credential, signal);
  type Discovery = Awaited<ReturnType<typeof discover>>;

  const scopeForSelection = (ctx: ExtensionContext): Scope | undefined => {
    const provider = nativeProvider(ctx), model = ctx.model?.id;
    if (!provider || !model) { ctx.ui.notify("Elige un modelo de OpenAI con login de ChatGPT o de OpenAI Codex para cambiar la velocidad.", "info"); return; }
    if (running || !ctx.isIdle()) { ctx.ui.notify("Espera a que termine el turno para cambiar la velocidad.", "info"); return; }
    return { session: ctx.sessionManager.getSessionId(), provider, model };
  };
  const current = (ctx: ExtensionContext, scope: Scope, request: AbortController) =>
    pending === request && !request.signal.aborted && !running && matches(ctx, scope) && ctx.isIdle();
  const reconcile = (ctx: ExtensionContext, discovery: Discovery) => {
    const prior = active(ctx);
    if (prior && (prior.fingerprint !== discovery?.fingerprint ||
        !discovery?.tiers?.some(t => t.id === prior.tier.id && t.name === prior.tier.name))) choice = undefined;
  };

  // Pi can still be resolving OAuth when discovery is cancelled. Bound the wait
  // and discard late results without starting a second lookup.
  const boundedDiscovery = (ctx: ExtensionContext, provider: Scope["provider"], signal: AbortSignal) =>
    new Promise<Discovery>(resolve => {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      if (bounded.aborted) { resolve(undefined); return; }
      const stop = () => resolve(undefined);
      bounded.addEventListener("abort", stop, { once: true });
      void discover(ctx, provider, bounded).then(result => resolve(bounded.aborted ? undefined : result), stop)
        .finally(() => bounded.removeEventListener("abort", stop));
    });

  async function toggleFast(ctx: ExtensionContext) {
    if (ctx.mode !== "tui" || pending) return;
    const scope = scopeForSelection(ctx);
    if (!scope) return;
    if (active(ctx)?.tier.name === "Fast") {
      choice = undefined;
      ctx.ui.notify(`Velocidad solicitada: ${STANDARD}.`, "info");
      return;
    }
    const request = pending = new AbortController();
    try {
      const discovery = await boundedDiscovery(ctx, scope.provider, request.signal);
      if (!current(ctx, scope, request)) return;
      reconcile(ctx, discovery);
      const tier = discovery?.tiers?.find(t => t.name === "Fast");
      if (!discovery?.tiers) { ctx.ui.notify("No se pudo comprobar Fast: catálogo no disponible.", "warning"); return; }
      if (!tier) { ctx.ui.notify("El modelo actual no ofrece Fast.", "info"); return; }
      const selected = { ...scope, tier, fingerprint: discovery.fingerprint };
      if (!sameGrant(ctx, selected)) {
        choice = undefined;
        ctx.ui.notify("No se activó Fast: cambió el inicio de sesión.", "warning");
        return;
      }
      choice = selected;
      ctx.ui.notify("Velocidad solicitada: Fast. Puede consumir más cuota.", "info");
    } finally { if (pending === request) pending = undefined; }
  }

  pi.on("session_shutdown", (event, ctx) => {
    if (ctx.mode === "tui") {
      const carry = reloadChoices(), selected = active(ctx);
      carry?.delete(ctx.sessionManager);
      if (event.reason === "reload" && selected) {
        carry?.set(ctx.sessionManager, { cwd: ctx.cwd, expiresAt: performance.now() + 60_000, choice: selected });
      }
    }
    reset(); running = false;
  });
  pi.on("session_start", async (event, ctx) => {
    if (ctx.mode !== "tui") return;
    const carry = reloadChoices(), handoff = carry?.get(ctx.sessionManager);
    carry?.delete(ctx.sessionManager); // Never interpret persisted entries as a speed choice.
    if (event.reason !== "reload" || !handoff || handoff.cwd !== ctx.cwd || handoff.expiresAt <= performance.now()) return;
    const saved = handoff.choice;
    if (!matches(ctx, saved) || !sameGrant(ctx, saved)) return;
    const request = pending = new AbortController();
    try {
      const result = await boundedDiscovery(ctx, saved.provider, request.signal);
      if (!request.signal.aborted && pending === request && !running && result?.fingerprint === saved.fingerprint &&
          result.tiers?.some(t => t.id === saved.tier.id && t.name === saved.tier.name) && matches(ctx, saved) && sameGrant(ctx, saved)) {
        choice = saved;
      }
    } finally { if (pending === request) pending = undefined; }
  });
  pi.on("model_select", () => reset());
  pi.on("agent_start", () => { running = true; pending?.abort(); });
  pi.on("agent_end", () => { running = false; });

  pi.registerCommand("ss-speed", {
    description: "Elegir la velocidad del modelo actual en OpenAI con ChatGPT o Codex",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") return;
      if (args.trim()) { ctx.ui.notify("Usa /ss-speed y elige en el menú.", "info"); return; }
      const scope = scopeForSelection(ctx);
      if (!scope) return;
      pending?.abort(); const request = pending = new AbortController();
      try {
        const discovery = await discover(ctx, scope.provider, request.signal);
        if (!current(ctx, scope, request)) return;
        reconcile(ctx, discovery);
        const tiers = discovery?.tiers;
        const names = (tiers ?? []).map(t => t.name);
        const note = !tiers ? "Catálogo no disponible" : !tiers.length ? "Sin velocidad adicional anunciada" : "Mayor velocidad puede consumir más cuota";
        const pick = await ctx.ui.select(`Velocidad · ${active(ctx)?.tier.name ?? STANDARD} · ${note}`, [STANDARD, ...names], {signal: request.signal});
        if (!current(ctx, scope, request) || !pick) return;
        const tier = tiers?.find(t => t.name === pick);
        const selected = tier && discovery ? { ...scope, tier, fingerprint: discovery.fingerprint } : undefined;
        if (pick === STANDARD) choice = undefined;
        else if (selected && sameGrant(ctx, selected)) choice = selected;
        else { choice = undefined; return; }
        ctx.ui.notify(`Velocidad solicitada: ${pick}.`, "info");
      } finally { if (pending === request) pending = undefined; }
    }
  });

  pi.on("before_provider_request", (event, ctx) => {
    const selected = active(ctx), body = event.payload;
    // Pi exposes the body, not an independent transport identity. Direct Responses need not include reasoning.
    if (!running || !selected || !record(body) || body.model !== selected.model || body.stream !== true || body.store !== false ||
        !Array.isArray(body.input) || (body.prompt_cache_key != null && body.prompt_cache_key !== selected.session) || body.service_tier != null) return;
    if (selected.provider === "openai-codex" && (!Array.isArray(body.include) || !body.include.includes("reasoning.encrypted_content"))) return;
    const verify = selected.provider === "openai-codex" ? sameEffectiveCodexLogin : sameEffectiveLogin;
    return verify(ctx, credential, selected.fingerprint).then(matches => {
      if (choice !== selected) return; // Another menu or model selection won during auth resolution.
      if (!matches || !running || active(ctx) !== selected) { choice = undefined; return; }
      return { ...body, service_tier: selected.tier.id };
    });
  });
  return Object.assign((ctx: ExtensionContext) => active(ctx)?.tier.name.toLowerCase(), { toggleFast });
}
