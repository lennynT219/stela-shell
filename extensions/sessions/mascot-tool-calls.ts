import type { ExtensionAPI, ExtensionContext, ToolExecutionStartEvent } from "@earendil-works/pi-coding-agent";
import { known, type Tool } from "../blocks/families.ts";

type CallEvent = Pick<ToolExecutionStartEvent, "toolCallId" | "toolName" | "parentToolCallId">;
type Call = { id: string; name: string; parent?: Call; children: Set<Call> };

/** Live presentation only. Order is Pi's start order; IDs are opaque. Never retain inputs or results. */
export class ToolFaces {
  private readonly live = new Map<string, Call>();
  private readonly roots = new Set<Call>();
  working = false;

  get visible(): Tool | undefined {
    let call = this.roots.values().next().value;
    while (call?.name === "codemode" && call.children.size) call = call.children.values().next().value;
    return call && known(call.name) ? call.name : undefined;
  }

  start({ toolCallId: id, toolName: name, parentToolCallId }: CallEvent) {
    if (this.live.has(id)) return;
    const parent = parentToolCallId === undefined ? undefined : this.live.get(parentToolCallId);
    // Never promote an orphan or a call made by some other extension to an independent root.
    if (parentToolCallId !== undefined && parent?.name !== "codemode") return;
    const call: Call = { id, name, parent, children: new Set() };
    this.live.set(id, call);
    (parent?.children ?? this.roots).add(call);
  }

  end({ toolCallId: id, toolName, parentToolCallId }: CallEvent) {
    const call = this.live.get(id);
    if (!call || call.name !== toolName || call.parent?.id !== parentToolCallId) return;
    (call.parent?.children ?? this.roots).delete(call);
    // A cancelled parent may finish before its children. Late completions cannot resurrect it.
    const pending = [call];
    while (pending.length) {
      const next = pending.pop()!;
      this.live.delete(next.id);
      for (const child of next.children) pending.push(child);
    }
  }

  clear() { this.live.clear(); this.roots.clear(); this.working = false; }
}

/** Mount only for SS's graphical editor. Nothing is reconstructed from old transcript or tool cards. */
export function observeToolFaces(pi: ExtensionAPI) {
  type Hooks = { reset?: () => void; dispose?: () => void };
  let mounted: { manager: ExtensionContext["sessionManager"]; id: string; faces: ToolFaces; repaint: () => void; hooks: Hooks } | undefined;
  const change = (ctx: ExtensionContext, update: (faces: ToolFaces) => void, reset = false) => {
    const m = mounted;
    if (!m || ctx.mode !== "tui" || m.manager !== ctx.sessionManager || m.id !== ctx.sessionManager.getSessionId()) return;
    const before = m.faces.visible, working = m.faces.working;
    update(m.faces);
    if (reset) m.hooks.reset?.();
    if (m.faces.visible !== before || m.faces.working !== working || reset) m.repaint();
  };
  pi.on("tool_execution_start", (e, ctx) => change(ctx, faces => faces.start(e)));
  pi.on("tool_execution_end", (e, ctx) => change(ctx, faces => faces.end(e)));
  pi.on("agent_start", (_e, ctx) => change(ctx, faces => { faces.working = true; }));
  // Retries and helper continuations may follow agent_end. Only settlement releases the work face.
  pi.on("agent_settled", (_e, ctx) => change(ctx, faces => faces.clear()));
  pi.on("session_tree", (_e, ctx) => change(ctx, faces => { faces.clear(); faces.working = ctx.isIdle?.() === false; }, true));
  const unmount = () => { mounted?.hooks.dispose?.(); mounted?.faces.clear(); mounted = undefined; };
  pi.on("session_shutdown", unmount);
  pi.on("session_start", unmount);
  return (ctx: ExtensionContext, repaint: () => void, hooks: Hooks = {}) => {
    unmount();
    const faces = new ToolFaces(); faces.working = ctx.isIdle?.() === false;
    mounted = { manager: ctx.sessionManager, id: ctx.sessionManager.getSessionId(), faces, repaint, hooks };
    return faces;
  };
}
