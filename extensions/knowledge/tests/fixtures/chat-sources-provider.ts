import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Scripted test calls against a disposable vault; no provider transport.
export default function provider(pi: ExtensionAPI) {
  let sequence = 0;
  pi.registerProvider("ss-chat-sources-fixture", {
    baseUrl: "http://127.0.0.1:1/unused", apiKey: "fixture-only", api: "ss-chat-sources-fixture-api",
    models: [{ id: "deterministic", name: "Offline sources fixture", reasoning: false, input: ["text"], contextWindow: 32000,
      maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const last = context.messages.findLastIndex(m => m.role === "user");
      const messageText = context.messages[last]?.content;
      const text = typeof messageText === "string" ? messageText : messageText?.find(block => block.type === "text")?.text;
      const results = context.messages.slice(last + 1).filter(m => m.role === "toolResult");
      const pair = text?.startsWith("Fixture: ") ? JSON.parse(text.slice(9))[results.length] : undefined;
      const block = pair ? { type: "toolCall" as const, id: `chat-source-${++sequence}`, name: `ss_knowledge_${pair[0]}`, arguments: pair[1] }
        : { type: "text" as const, text: "KNOWLEDGE_FIXTURE_DONE" };
      const message = { role: "assistant" as const, content: [block], api: model.api, model: model.id, provider: model.provider,
        timestamp: Date.now(), stopReason: pair ? "toolUse" as const : "stop" as const,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      stream.push({ type: "start", partial: message });
      if (block.type === "toolCall") {
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: block, partial: message });
      } else {
        stream.push({ type: "text_start", contentIndex: 0, partial: message });
        stream.push({ type: "text_end", contentIndex: 0, content: block.text, partial: message });
      }
      stream.push({ type: "done", reason: message.stopReason, message }); stream.end();
      return stream;
    },
  });
}
