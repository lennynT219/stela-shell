import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Display-only, process-local observations. No requests, receipts, document bytes or authority travel on this bus. */
export const BRAIN_OBSERVED = "stela:panel:brain-observed";
export type MemoryMark = "unknown" | "read" | "verified" | "saved" | "uncertain";
export type BrainObservation = { kind: "memory"; value: MemoryMark } | { kind: "project"; value: string | null | undefined };
export type BrainSignal = BrainObservation & { manager: ExtensionContext["sessionManager"]; session: string; cwd: string };
export function observeBrain(pi: ExtensionAPI, ctx: ExtensionContext, observation: BrainObservation) {
  if (ctx.mode !== "tui") return;
  try { pi.events?.emit(BRAIN_OBSERVED, { ...observation, manager: ctx.sessionManager, session: ctx.sessionManager.getSessionId(), cwd: ctx.cwd } satisfies BrainSignal); }
  catch { /* A missing or failing display must never change the outcome of a Brain operation. */ }
}

type PrincipalReader = (ctx: ExtensionContext, signal: AbortSignal) => Promise<string | null | undefined>;
// Trusted host callback across Pi's independent extension loaders, never a model tool or event-bus request.
const readersKey = Symbol.for("stela-shell.panel-principal-reader.v1");
const host = globalThis as typeof globalThis & { [readersKey]?: WeakMap<object, PrincipalReader> };
export function registerPanelPrincipalReader(ctx: ExtensionContext, read: PrincipalReader): () => void {
  if (!Object.hasOwn(host, readersKey)) Object.defineProperty(host, readersKey, {value: new WeakMap<object, PrincipalReader>()});
  const readers = host[readersKey]!;
  const manager = ctx.sessionManager;
  readers.set(manager, read);
  return () => { if (readers.get(manager) === read) readers.delete(manager); };
}
export async function readPanelPrincipal(ctx: ExtensionContext, signal: AbortSignal) {
  if (ctx.mode === "tui" && !signal.aborted) return host[readersKey]?.get(ctx.sessionManager)?.(ctx, signal);
}
