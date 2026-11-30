import type { ExtensionAPI, ExtensionContext, MessageUpdateEvent, ToolExecutionStartEvent } from "@earendil-works/pi-coding-agent";
import { known, type Tool } from "../blocks/families.ts";

type CallEvent = Pick<ToolExecutionStartEvent, "toolCallId" | "toolName" | "parentToolCallId">;
type Reply = Extract<MessageUpdateEvent["message"], { role: "assistant" }>;

/** Live presentation only. Track card IDs and output positions, not arguments, reasoning or replies. */
export class ToolFaces {
  private readonly cards = new Map<string, string>();
  private readonly output = new Set<number>();
  private streaming = false;
  visible: Tool | undefined;
  working = false;

  begin(reply: Reply) {
    this.streaming = true;
    this.output.clear();
    this.observeOutput(reply);
  }

  update(reply: Reply, update: MessageUpdateEvent["assistantMessageEvent"]) {
    if (!this.streaming) return;
    this.observeOutput(reply);
    if (update.type === "thinking_start" ||
        ((update.type === "thinking_delta" || update.type === "text_delta") && update.delta.trim())) {
      this.visible = undefined;
    }
    // Pi adds pending cards from this same snapshot, in content order. Later deltas of
    // those cards and their execution events must not displace a newer card.
    for (const block of reply.content) {
      if (block.type === "toolCall") this.start({ toolCallId: block.id, toolName: block.name });
    }
  }

  finish(reply: Reply) {
    if (this.streaming) this.observeOutput(reply);
    this.streaming = false;
    this.output.clear();
    if (reply.stopReason === "aborted" || reply.stopReason === "error") this.cards.clear();
  }

  private observeOutput(reply: Reply) {
    for (const [i, block] of reply.content.entries()) {
      if (this.output.has(i)) continue;
      if ((block.type === "text" && block.text.trim()) || (block.type === "thinking" && block.thinking.trim())) {
        this.output.add(i);
        this.visible = undefined;
      }
    }
  }

  start({ toolCallId: id, toolName: name, parentToolCallId }: CallEvent) {
    // Codemode represents its own card; nested calls never add an independent card.
    if (parentToolCallId !== undefined || this.cards.has(id)) return;
    this.cards.set(id, name);
    this.visible = known(name) ? name : undefined;
  }

  end({ toolCallId: id, toolName: name, parentToolCallId }: CallEvent) {
    if (parentToolCallId === undefined && this.cards.get(id) === name) this.cards.delete(id);
    // A result updates an existing card. Keep its face until new content takes over.
  }

  clear() {
    this.cards.clear(); this.output.clear(); this.streaming = false;
    this.visible = undefined; this.working = false;
  }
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
  pi.on("message_start", (e, ctx) => {
    const reply = e.message;
    if (reply.role === "assistant") change(ctx, faces => faces.begin(reply));
  });
  pi.on("message_update", (e, ctx) => {
    const reply = e.message;
    if (reply.role === "assistant") change(ctx, faces => faces.update(reply, e.assistantMessageEvent));
  });
  pi.on("message_end", (e, ctx) => {
    const reply = e.message;
    if (reply.role === "assistant") change(ctx, faces => faces.finish(reply));
  });
  // Pi also creates a card at execution start if no streaming update introduced it.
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
