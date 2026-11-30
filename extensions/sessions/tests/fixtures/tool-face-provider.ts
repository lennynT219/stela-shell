// Disposable UI fixture: real Pi events, no external services. Catalog mode blocks every call before execution.
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { TOOLS, type Tool } from "../../../blocks/families.ts";

export default function fixture(pi: ExtensionAPI) {
  const file = `${process.env.SS_FIXTURE_SCREEN}.faces`;
  const note = (event: object) => appendFileSync(file, JSON.stringify(event) + "\n");
  const held = new Map<string, () => void>();
  function gate(slot: string, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const finish = () => {
        held.delete(slot); signal?.removeEventListener("abort", finish);
        if (signal?.aborted) reject(new Error("fixture aborted")); else resolve();
      };
      if (signal?.aborted) { finish(); return; }
      held.set(slot, finish); signal?.addEventListener("abort", finish, { once: true }); note({ wait: slot });
    });
  }
  const catalog = process.env.SS_FIXTURE_FACE_CATALOG === "1";
  const names = Object.keys(TOOLS) as Tool[];
  const order: string[] = catalog ? [...names] : ["root-A", "root-B", "outer-start", "child-A", "child-B", "outer-end"];
  pi.registerShortcut("f3", { description: "Release the next synthetic call", handler: () => {
    const slot = order[0]; if (slot && held.has(slot)) { order.shift(); held.get(slot)!(); }
  } });
  pi.on("tool_execution_start", e => { note({ start: e.toolCallId, name: e.toolName, parent: e.parentToolCallId }); });
  pi.on("tool_execution_end", e => { note({ end: e.toolCallId, error: e.isError }); });
  pi.on("agent_settled", e => { note({ settled: e.aborted }); });
  // Keep the real execution boundaries observable without delaying the production UI.
  pi.on("tool_call", async (e, ctx) => {
    if (catalog) { await gate(e.toolName, ctx.signal); return { block: true, reason: "Catalog fixture: no execution" }; }
    if (e.toolName === "codemode") await gate("outer-start", ctx.signal);
  });
  pi.on("tool_result", async (e, ctx) => { if (!catalog && e.toolName === "codemode") await gate("outer-end", ctx.signal); });
  // Use valid inputs for the tools already present in this disposable profile; stand-ins for the others.
  const native: Partial<Record<Tool, object>> = {
    read: { path: "sample.txt" }, edit: { path: "sample.txt", edits: [{ oldText: "synthetic reference", newText: "fixture" }] },
    write: { path: "sample.txt", content: "fixture" }, bash: { command: "true" }, codemode: { code: "text('fixture')" },
    ss_sessions_list: {}, ss_sessions_send: { to: "0".repeat(32), text: "fixture" },
    ss_tasks_delegate: { label: "check", objective: "check", references: ["sample.txt"], done_when: "done" },
    ss_tasks_cancel: { task_id: "fixture" },
  };
  for (const name of catalog ? names.filter(n => !Object.hasOwn(native, n)) : ["ss_memory_read", "ss_web_search", "ss_knowledge_list"]) {
    pi.registerTool({ name, label: name, description: "Synthetic gate only", executionMode: "parallel",
      parameters: { type: "object", required: ["slot"], properties: { slot: { type: "string" } } } as never,
      async execute(_id, args: { slot: string }, signal) {
        await gate(args.slot, signal);
        return { content: [{ type: "text", text: "fixture result" }], details: {}, isError: args.slot === "root-A" };
      } });
  }
  let turn = 0;
  pi.registerProvider("ss-faces", { api: "ss-face-fixture", baseUrl: "http://127.0.0.1:1/unused", apiKey: "fixture",
    models: [{ id: "faces", name: "Faces", reasoning: false, input: ["text"], contextWindow: 16000, maxTokens: 256,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const content: any[] = [];
        const tool = (id: string, name: string, args: object) => content.push({ type: "toolCall", id, name, arguments: args });
        ++turn;
        if (catalog) {
          const name = names[turn - 1];
          if (name) tool(`catalog-${turn}`, name, native[name] ?? { slot: name });
          else content.push({ type: "text", text: "FIN_ICONOS" });
        } else switch (turn) {
          case 1: tool("first", "ss_knowledge_list", { slot: "root-A" }); tool("second", "ss_web_search", { slot: "root-B" }); break;
          case 2: tool("script", "codemode", { code: `await Promise.all([tools.ss_memory_read({slot:'child-A'}), tools.ss_web_search({slot:'child-B'})]); text('OK')` }); break;
          case 4: tool("until-esc", "ss_memory_read", { slot: "cancel" }); break;
          default: content.push({ type: "text", text: "FIN_ICONOS" });
        }
        const stopReason = content[0].type === "text" ? "stop" : "toolUse";
        const message: any = { role: "assistant", content, api: model.api, provider: model.provider, model: model.id,
          timestamp: Date.now(), stopReason, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
        stream.push({ type: "start", partial: message });
        content.forEach((b, i) => {
          if (b.type === "toolCall") { stream.push({ type: "toolcall_start", contentIndex: i, partial: message });
            stream.push({ type: "toolcall_end", contentIndex: i, toolCall: b, partial: message }); }
          else { stream.push({ type: "text_start", contentIndex: i, partial: message });
            stream.push({ type: "text_delta", contentIndex: i, delta: b.text, partial: message });
            stream.push({ type: "text_end", contentIndex: i, content: b.text, partial: message }); }
        });
        stream.push({ type: "done", reason: stopReason, message }); stream.end();
      });
      return stream;
    },
  });
}
