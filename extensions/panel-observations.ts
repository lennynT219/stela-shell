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
