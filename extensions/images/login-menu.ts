import type {ExtensionAPI, ExtensionContext} from "@earendil-works/pi-coding-agent";
import {openImageLogin, type ImageLogin, type LoginStatus} from "./codex-login.ts";
import {EDIT, GENERATE, REFERENCE} from "./session.ts";

const TITLE = "Imágenes · Codex", SIGN_IN = "Iniciar sesión con ChatGPT", CHECK = "Comprobar sesión", BACK = "Volver al chat";
const labels: Record<LoginStatus,string> = {
  chatgpt: "Sesión de ChatGPT detectada",
  signed_out: "Sin sesión detectada",
  other: "Codex usa otro tipo de inicio de sesión",
  unavailable: "No se pudo comprobar la sesión",
  runtime_missing: "No se encontró el Codex incluido",
};

// Pi owns input focus and the cancellation keys. Completion dismisses only
// this dialog; dismissal by the user cancels and awaits the local process.
async function wait<T>(ui: ExtensionContext["ui"], scope: AbortSignal, title: string,
                       work: (signal: AbortSignal) => Promise<T>, auth = false): Promise<T|undefined> {
  const cancel = new AbortController(), finished = new AbortController();
  const operation = AbortSignal.any([scope, cancel.signal]);
  const dialog = ui.select(title, ["Cancelar la espera"], {
    signal: AbortSignal.any([operation, finished.signal]), ...(auth ? {blockedKind: "auth" as const} : {}),
  }).finally(() => { if (!finished.signal.aborted) cancel.abort(); });
  let result: T|undefined;
  const task = Promise.resolve().then(async () => {
    if (!operation.aborted) result = await work(operation);
  }).finally(() => finished.abort());
  const [completion, dismissal] = await Promise.allSettled([task, dialog]);
  if (dismissal.status === "rejected") throw dismissal.reason;
  if (completion.status === "rejected") throw completion.reason;
  return operation.aborted ? undefined : result;
}

export function registerImageLoginMenu(pi: ExtensionAPI, owns: (ctx: ExtensionContext) => boolean,
                                      env = process.env, open = openImageLogin) {
  if (env.STELA_SUBAGENT_CHILD) return;
  let pending: AbortController|undefined;
  const cancel = () => { pending?.abort(); };
  for (const event of ["session_start", "session_shutdown", "session_before_switch", "session_before_fork", "session_before_tree",
                       "session_before_compact", "agent_start"] as const) pi.on(event, cancel);
  pi.registerCommand("ss-images", {
    description: "Imágenes: iniciar sesión o comprobar la conexión de Codex con ChatGPT",
    async handler(args, ctx) {
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        if (ctx.hasUI) ctx.ui.notify("Abre /ss-images en la terminal interactiva de Pi.", "info");
        return;
      }
      if (args.trim()) { ctx.ui.notify("Usa /ss-images y elige en el menú.", "info"); return; }
      if (pending || !ctx.isIdle() || ctx.hasPendingMessages()) {
        ctx.ui.notify("Espera a que termine el trabajo activo antes de abrir Imágenes.", "info");
        return;
      }
      const available = () => pi.getActiveTools().some(name => name === GENERATE || name === EDIT || name === REFERENCE);
      if (!owns(ctx) || !ctx.isProjectTrusted() || !available()) {
        ctx.ui.notify("Imágenes requiere una carpeta aprobada en Pi y una herramienta de imágenes activa.", "warning");
        return;
      }
      const request = pending = new AbortController(), signal = request.signal;
      const leaf = ctx.sessionManager.getLeafId();
      const current = () => pending === request && !signal.aborted && owns(ctx) && ctx.isProjectTrusted() && available() &&
        ctx.isIdle() && !ctx.hasPendingMessages() && ctx.sessionManager.getLeafId() === leaf;
      const online = () => current() && env.PI_OFFLINE === undefined;
      let client: ImageLogin|undefined;
      const check = () => wait(ctx.ui, signal, `${TITLE}\nComprobando sesión de ChatGPT…`, async step => {
        if (!current()) return "unavailable" as const;
        try {
          client ??= open(ctx.cwd, env);
          return await client.status(step, current);
        } catch { return "unavailable" as const; }
      });
      try {
        let state = await check();
        while (state !== undefined && current()) {
          const canSignIn = state === "signed_out" && online() && !!client;
          const note = env.PI_OFFLINE !== undefined ? "\nSin conexión: no se iniciará sesión." : "";
          const choice = await ctx.ui.select(`${TITLE}\n${labels[state]}${note}`, [...(canSignIn ? [SIGN_IN] : []), CHECK, BACK], {signal});
          if (!current()) return;
          if (choice === CHECK) { state = await check(); continue; }
          if (choice !== SIGN_IN || !canSignIn || !online() || !client) return;

          const selected = client;
          const result = await wait(ctx.ui, signal, `${TITLE}\nCompleta el inicio de sesión\nen el navegador de ChatGPT.`,
            step => selected.signIn(step, online), true);
          if (!current()) return;
          if (result === undefined || result === "cancelled" || result === "timeout") {
            const text = result === "timeout" ? "Se agotó la espera." : "Espera cancelada.";
            ctx.ui.notify(`${text} Si ya autorizaste Codex, usa «Comprobar sesión» en /ss-images.`, "info");
            return;
          }
          state = await check();
          if (state !== undefined && state !== "chatgpt" && current()) {
            ctx.ui.notify(result === "not_started" ? "No se abrió el navegador. Revisa el estado de Codex." :
              "No se confirmó el inicio de sesión. No se reintentó.", "warning");
          }
        }
      } catch {
        if (current()) ctx.ui.notify("No se pudo completar la operación de Codex. No se reintentó.", "warning");
      } finally {
        request.abort();
        if (pending === request) pending = undefined;
      }
    },
  });
}
