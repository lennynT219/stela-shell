import { realpathSync } from "node:fs";
import { browsePlugins, type BrowserDraw, type Navigation } from "./browser.ts";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { check, PluginError, type Manifest } from "./package.ts";
import { authorize, channels, folder, installFrom, installed, pagedReviews, replaceOrigin, reviewDistribution, updateOrigin, type Wrap } from "./distribution.ts";
import type { Sources } from "./download.ts";
import { PluginStore, settings, type Installation, type Snapshot } from "./store.ts";
import { PluginTools } from "./tools.ts";
import { invoke, type Invocation } from "./protocol.ts";

const session = "Activar en esta sesión", remember = "Activar y recordar en esta carpeta";
const configure = "Configurar", disable = "Desactivar y olvidar en esta carpeta", remove = "Desinstalar", back = "Volver";
const changed = "Cambió el contexto o el permiso del plugin. Abre /ss-plugins de nuevo.";
const trusted = (ctx: ExtensionContext) => ctx.mode === "tui" && ctx.hasUI && ctx.isProjectTrusted();
const idle = (ctx: ExtensionContext) => ctx.isIdle() && !ctx.hasPendingMessages();
const reason = (error: unknown) => error instanceof PluginError ? error.message : "No se pudo verificar la operación. Revisa el paquete y el perfil antes de repetirla.";

interface Active {
  item: Installation;
  spec: Manifest;
  lifetime: AbortController;
}

/** There is deliberately no installer tool, settings hook, manifest autoload or raw Pi extension loader. */
export function registerPlugins(pi: ExtensionAPI, profile: string, sources: Sources = {}, wrap?: Wrap, draw?: BrowserDraw) {
  if (process.env.STELA_SUBAGENT_CHILD) return;
  const tools = new PluginTools(pi);
  const live = new Map<string, Active>();
  let owner: { store: PluginStore; manager: ExtensionContext["sessionManager"]; id: string } | undefined;
  let unavailable = changed;
  let dialog: AbortController | undefined;
  let input: string | undefined, turn: AbortController | undefined;
  function endTurn() {
    turn?.abort(); turn = undefined; input = undefined;
  }

  function context(ctx: ExtensionContext) {
    check(trusted(ctx), "Plugins requiere la TUI y una carpeta de confianza.");
    check(owner, unavailable);
    check(owner.manager === ctx.sessionManager && owner.id === ctx.sessionManager.getSessionId() &&
      realpathSync(ctx.cwd) === owner.store.cwd, changed);
    return owner.store;
  }
  function drop(active: Active) {
    if (live.get(active.item.id) !== active) return;
    live.delete(active.item.id);
    active.lifetime.abort();
    tools.withdraw(active.spec.tools, active.spec.command);
  }
  function reset() {
    dialog?.abort(); dialog = undefined;
    owner = undefined; unavailable = changed; endTurn();
    for (const active of live.values()) drop(active);
  }
  function verify(active: Active, ctx: ExtensionContext, snapshot?: Snapshot) {
    const store = context(ctx);
    const { item, spec } = active;
    const now = (snapshot ?? store.read()).items.find(i => i.instance === item.instance);
    check(live.get(item.id) === active && now && now.digest === item.digest && now.id === item.id &&
      JSON.stringify(store.preference(now)) === JSON.stringify(store.preference(item)) && tools.ready(spec), changed);
    return store;
  }
  function reconcile(ctx: ExtensionContext, snapshot?: Snapshot) {
    for (const active of [...live.values()]) {
      try { verify(active, ctx, snapshot); } catch {
        drop(active);
        try {
          const store = context(ctx);
          const now = (snapshot ?? store.read()).items.find(item => item.id === active.item.id);
          if (!now || now.instance === active.item.instance || now.dataInstance !== (active.item.dataInstance ?? active.item.instance) ||
            JSON.stringify(store.preference(now)) !== JSON.stringify(store.preference(active.item))) continue;
          activate(store, now);
        } catch { /* An incompatible or filtered replacement remains inactive. */ }
      }
    }
  }
  async function dispatch(active: Active, call: Invocation, ctx: ExtensionContext, cancel?: AbortSignal) {
    const root = call.kind === "tool" ? turn : undefined;
    const signal = AbortSignal.any([active.lifetime.signal, ...(cancel ? [cancel] : []), ...(root ? [root.signal] : [])]);
    const current = () => {
      signal.throwIfAborted();
      check(call.kind === "command" ? idle(ctx) : root && turn === root, "Este plugin requiere una petición directa en el chat.");
      try {
        const store = verify(active, ctx);
        const { item } = active;
        const spec = store.verified(item);
        return { root: store.code(item), entry: spec.entry, projectDir: store.cwd, dataDir: store.data(item), config: store.preference(item)?.config ?? {} };
      } catch (error) { drop(active); throw error; }
    };
    try { return await invoke(call, current, ctx, signal); }
    catch (error) { return { text: reason(error), failed: true }; }
  }
  async function open(active: Active, args: string, ctx: ExtensionCommandContext) {
    if (ctx.mode !== "tui" || !ctx.hasUI || dialog || !idle(ctx) || !active.spec.command) return;
    const operation = dialog = new AbortController();
    try {
      const result = await dispatch(active, { kind: "command", name: active.spec.command, args, mode: "review" }, ctx, operation.signal);
      if (!operation.signal.aborted) ctx.ui.notify(result.text, result.failed ? "warning" : "info");
    } finally { if (dialog === operation) dialog = undefined; }
  }
  function activate(store: PluginStore, item: Installation, base?: Snapshot) {
    const spec = store.verified(item);
    const active: Active = { item, spec, lifetime: new AbortController() };
    tools.activate(spec, async (tool, args, ctx, signal) => {
      const result = await dispatch(active, { kind: "tool", name: tool.name, mode: tool.mode, args }, ctx, signal);
      return { content: [{ type: "text", text: result.text }], isError: result.failed, details: { plugin: item.id } };
    }, (args, ctx) => open(active, args, ctx));
    live.set(item.id, active);
    try { if (base) active.item = store.change(base, item, true); }
    catch (error) { drop(active); throw error; }
  }

  pi.on("session_shutdown", reset);
  pi.on("session_start", (_event, ctx) => {
    reset();
    if (!trusted(ctx)) return;
    try {
      const store = new PluginStore(profile, ctx.cwd);
      owner = { store, manager: ctx.sessionManager, id: ctx.sessionManager.getSessionId() };
      for (const item of store.read().items) {
        if (!store.preference(item)?.remember) continue;
        try { activate(store, item); }
        catch (error) { ctx.ui.notify(`${item.id} inactivo. ${reason(error)}`, "warning"); }
      }
    } catch (error) {
      unavailable = reason(error);
      if (owner) ctx.ui.notify(unavailable, "warning");
    }
  });
  pi.on("input", event => {
    endTurn();
    if (live.size && event.source === "interactive" && !event.streamingBehavior) input = event.text;
  });
  pi.on("before_agent_start", (event, ctx) => {
    const direct = event.messageType === "user" && input !== undefined && event.prompt === input;
    endTurn();
    dialog?.abort();
    reconcile(ctx);
    if (direct && live.size) turn = new AbortController();
  });
  pi.on("context", event => {
    if (!turn) return;
    const root = event.messages.findLast(m => m.role === "user" || m.role === "custom" && m.customType === "stela-peer-message");
    if (root?.role === "custom") endTurn();
  });
  pi.on("agent_end", endTurn);

  pi.registerCommand("ss-plugins", { description: "Plugins: catálogo, instalación, actualizaciones, configuración y activación", async handler(args, ctx) {
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    if (args.trim()) return ctx.ui.notify("Usa /ss-plugins sin argumentos y elige en el menú.", "info");
    if (dialog || !idle(ctx)) return ctx.ui.notify("Espera a que termine el trabajo del chat.", "warning");
    const operation = dialog = new AbortController(), signal = operation.signal;
    try {
      const store = context(ctx);
      let focused: string | undefined;
      const nav: Navigation = { query: "" };
      for (;;) {
      if (signal.aborted || !idle(ctx) || context(ctx) !== store) return;
      const base = store.read();
      reconcile(ctx, base);
      const valid = () => {
        signal.throwIfAborted();
        check(idle(ctx) && context(ctx) === store && base.raw === store.read().raw, changed);
      };
      const select = pagedReviews(async (title, options, permission) => {
        const choice = await ctx.ui.select(title, options, { signal, ...(permission ? { blockedKind: "permission" as const } : {}) });
        valid();
        return choice && options.includes(choice) ? choice : undefined;
      }, wrap);
      const confirm = async (title: string, action: string) => await select(title, ["Cancelar", action], true) === action;
      const entries = base.items.map(item => {
        const saved = store.preference(item)?.remember;
        const state = live.has(item.id) ? (saved ? "Activo · carpeta" : "Activo · sesión") : (saved ? "Inactivo · revisar permiso" : "Inactivo");
        return { item, state, label: `${item.id} ${item.version} · ${state} · Tercero` };
      });
      const rows = entries.map(e => e.label);
      const commands = [installFrom, folder, channels[2], back];
      const browser = draw && ctx.ui.custom ? draw : undefined;
      const index = base.items.findIndex(item => item.id === focused);
      const choice = index >= 0 ? rows[index] : browser ? await browsePlugins(ctx, browser, nav, entries, commands, signal)
        : await select(`Plugins · Terceros · Instalados: ${rows.length}`, [...rows, ...commands]);
      valid();
      if (!choice || choice === back) return;
      async function applyDistribution(choice: string, expected?: Installation) {
        let reviewed: Awaited<ReturnType<typeof reviewDistribution>>;
        try {
          reviewed = await reviewDistribution({ ui: ctx.ui, signal, valid, select, sources }, choice, store, base, expected);
        } catch (error) {
          valid();
          ctx.ui.notify(reason(error), "warning");
          return;
        }
        if (!reviewed) return;
        valid();
        const { pkg, distribution, trust, old, adopt } = reviewed;
        if (adopt && old && distribution) {
          store.adoptOrigin(base, old, pkg, distribution);
          ctx.ui.notify("Origen actualizado. La instalación no cambió.", "info");
          return old.id;
        }
        if (!old) {
          store.install(base, pkg, trust, distribution);
          ctx.ui.notify(`${pkg.spec.id} instalado e inactivo.`, "info");
          return pkg.spec.id;
        }
        const active = live.get(old.id);
        const { clean, item } = store.update(base, old, pkg, trust, distribution);
        if (active) drop(active);
        let status = "inactivo aquí";
        if (active) {
          try { activate(store, item); status = "activo aquí"; }
          catch (error) { ctx.ui.notify(`No se pudo mantener activo. ${reason(error)}`, "warning"); }
        }
        ctx.ui.notify(`${item.id} ${item.version} actualizado · ${status}.${clean ? "" : ` Quedan archivos en ${store.code(old)}.`}`, clean ? "info" : "warning");
        return item.id;
      }
      if (choice === installFrom || choice === folder || channels.includes(choice)) {
        focused = await applyDistribution(choice);
        continue;
      }

      const item = base.items[rows.indexOf(choice)];
      focused = nav.selected = item.id;
      const active = live.get(item.id), pref = store.preference(item);
      const launch = active?.spec.command ? `Abrir /${active.spec.command}` : undefined;
      const scopes = [...(!active ? [session] : []), ...(!active || !pref?.remember ? [remember] : [])];
      const activation = "Activar…";
      const state = active ? pref?.remember ? "Activo en esta carpeta" : "Activo en este chat" : "Inactivo";
      const actions = [...(launch ? [launch] : []), ...(scopes.length ? [activation] : []), updateOrigin,
        configure, ...(active || pref?.remember ? [disable] : []), "Detalles", replaceOrigin, remove, back];
      const action = browser ? await browsePlugins(ctx, browser, nav, entries, commands, signal,
        { entry: entries[base.items.indexOf(item)], status: state, actions })
        : await select(`${item.id} ${item.version} · Tercero\n${state}`, actions);
      valid();
      if (!action || action === back) { focused = undefined; continue; }
      if (action === "Detalles") { await select(installed(item), [back]); continue; }
      if (action === updateOrigin || action === replaceOrigin) { await applyDistribution(action, item); continue; }
      if (active && action === launch) {
        dialog = undefined;
        return await open(active, "", ctx);
      }
      if (action === remove) {
        if (!await confirm(`Desinstalar ${item.id} de este perfil\nSe retiran el paquete, los ajustes y permisos de todas las carpetas. Se conservan los datos y el origen.`, remove)) continue;
        if (active) drop(active);
        const clean = store.uninstall(base, item);
        ctx.ui.notify(clean ? "Plugin desinstalado. Datos conservados." : `Registro retirado. Quedan archivos en ${store.code(item)}. Datos conservados.`, clean ? "info" : "warning");
        focused = nav.selected = undefined;
        nav.query = "";
        continue;
      }
      if (action === configure) {
        const edit = await ctx.ui.editor(`Configurar ${item.id} · JSON sin secretos`, JSON.stringify(pref?.config ?? {}, null, 2));
        valid();
        if (edit === undefined) continue;
        let config: unknown;
        try { config = JSON.parse(edit); } catch { throw new PluginError("Configuración JSON inválida."); }
        settings(config);
        if (!await confirm(`Guardar ajustes de ${item.id} en el perfil para ${store.cwd}\nSe desactiva en esta carpeta hasta una nueva autorización.`, "Guardar ajustes")) continue;
        store.change(base, item, false, config);
        if (active) drop(active);
        ctx.ui.notify("Ajustes guardados. Plugin inactivo.", "info");
        continue;
      }
      if (action === disable) {
        if (!await confirm(`Desactivar ${item.id} aquí y retirar el permiso recordado de esta carpeta.`, "Desactivar")) continue;
        if (active) drop(active);
        if (pref?.remember) store.change(base, item, false);
        ctx.ui.notify("Plugin inactivo. /reload retira las entradas de menú residuales.", "info");
        continue;
      }
      const spec = store.verified(item);
      const chosenScope = await authorize(select, item, spec, `Esta sesión o futuras visitas a ${store.cwd}.`, scopes);
      if (!chosenScope || !scopes.includes(chosenScope)) continue;
      const scope = chosenScope === remember ? `En esta carpeta y al volver: ${store.cwd}` : "Solo este chat hasta salir, cambiar de chat o recargar";
      valid();
      if (active) {
        verify(active, ctx, base);
        active.item = store.change(base, item, true);
      } else activate(store, item, chosenScope === remember ? base : undefined);
      ctx.ui.notify(`${item.id} activo. ${scope}. Las herramientas ya están disponibles.`, "info");
      }
    } catch (error) {
      if (!signal.aborted) ctx.ui.notify(reason(error), "warning");
    } finally { if (dialog === operation) dialog = undefined; }
  } });
}
