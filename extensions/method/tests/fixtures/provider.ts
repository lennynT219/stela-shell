// Offline fixture: record the effective prompt and return the supplied samples, not model judgments.
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function provider(pi: ExtensionAPI) {
  const log = process.env.SS_CHAT_FIXTURE_PROMPTS!;
  const replies = new Map<string, string>(JSON.parse(process.env.SS_CHAT_FIXTURE_REPLIES!));
  pi.registerProvider("ss-chat-fixture", {
    baseUrl: "http://127.0.0.1:1/unused", apiKey: "local-fixture", api: "ss-chat-fixture-api",
    models: [{ id: "text", name: "Chat fixture", reasoning: false, input: ["text"], contextWindow: 32000,
      maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const systemPrompt = context.messages.find(message => message.role === "system")?.content ??
        (context as { systemPrompt?: string }).systemPrompt ?? null;
      appendFileSync(log, JSON.stringify(systemPrompt) + "\n");
      const input = context.messages.flatMap(message => message.role !== "user" ? [] :
        typeof message.content === "string" ? [message.content] :
          message.content.flatMap(part => part.type === "text" ? [part.text] : [])).findLast(text => replies.has(text));
      const text = input === undefined ? "Unexpected fixture input" : replies.get(input)!;
      const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text }], api: model.api,
        provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: "stop",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      stream.push({ type: "done", reason: "stop", message });
      stream.end();
      return stream;
    },
  });
}
