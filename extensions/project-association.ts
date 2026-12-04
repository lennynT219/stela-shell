import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Owner = Pick<ExtensionContext, "sessionManager" | "cwd">;
export interface AssociationClaim {
  valid(): boolean;
  finish(outcome: "not_applied" | "bound" | "uncertain"): void;
}
export interface AssociationScope { executable: string; environment: string; vaultScope: string | undefined }
interface ContextAccess {
  canRead(ctx: Owner, scope: AssociationScope): boolean;
  reserve(ctx: Owner, scope: AssociationScope): AssociationClaim | undefined;
}
// Trusted host-only bridge across independent Pi loader caches. Project status
// includes a private Memory baseline, even when no association is requested.
const key = Symbol.for("stela-shell.project-association.v2");
const host = globalThis as typeof globalThis & { [key]?: WeakMap<object, ContextAccess> };

export function registerProjectAssociation(owner: Owner, access: ContextAccess): () => void {
  if (!Object.hasOwn(host, key)) Object.defineProperty(host, key, { value: new WeakMap<object, ContextAccess>() });
  const map = host[key];
  if (!(map instanceof WeakMap)) throw new Error("Project association unavailable");
  map.set(owner.sessionManager, access);
  return () => { if (map.get(owner.sessionManager) === access) map.delete(owner.sessionManager); };
}

export function canReadProjectStatus(ctx: Owner, scope: AssociationScope) {
  return host[key]?.get(ctx.sessionManager)?.canRead(ctx, scope) === true;
}

export function reserveProjectAssociation(ctx: Owner, scope: AssociationScope) {
  return host[key]?.get(ctx.sessionManager)?.reserve(ctx, scope);
}
