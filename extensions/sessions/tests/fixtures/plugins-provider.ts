import { createAssistantMessageEventStream, getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// No transport, accounts or real financial data. Inspect the *actual* declarations sent to a provider.
export default function fixture(pi: ExtensionAPI) {
  pi.registerCommand("fixture-loadout", {description: "Inspect active tools", async handler(_args, ctx) {
    const names = pi.getActiveTools();
    const state = names.includes("ss_sample_read") ? "on" : "off";
    ctx.ui.notify(`Loadout: ${state} / ${names.includes("read")} / ${names.includes("bash")}`, "info");
  }});
  pi.registerCommand("fixture-stop-bash", {description: "Simulate unrelated tool deactivation", async handler(_args, ctx) {
    pi.setActiveTools(pi.getActiveTools().filter(n => n !== "bash")); ctx.ui.notify("Bash suspended", "info");
  }});
  let count = 0;
  pi.registerProvider("plugin-fixture", {
    apiKey: "synthetic", api: "plugin-fixture", baseUrl: "http://127.0.0.1:1/not-used",
    models: [{ id: "local", name: "Local fixture", reasoning: false, input: ["text"], cost: { input:0,output:0,cacheRead:0,cacheWrite:0 }, contextWindow:32000, maxTokens:1024 }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const names = (context.tools ?? getCurrentTools(context.messages)).map(t => t.name);
        const on = names.includes("ss_sample_read");
        const prompt = context.systemPrompt ?? getCurrentSystemMessage(context.messages)?.content;
        const guided = JSON.stringify(prompt ?? "").includes("FIXTURE_PLUGIN_GUIDANCE");
        const last = context.messages.at(-1);
        const content: any[] = [];
        const run = last?.role === "user" && on && JSON.stringify(last.content).includes("Run example");
        const message: any = {role:"assistant",api:model.api,provider:model.provider,model:model.id,content,timestamp:Date.now(),stopReason:"pending",
          usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
        stream.push({type:"start",partial:message});
        if (run) {
          const toolCall = {type:"toolCall" as const,id:`sample-${++count}`,name:"ss_sample_read",arguments:{}};
          content.push(toolCall);
          stream.push({type:"toolcall_start",contentIndex:0,partial:message});
          stream.push({type:"toolcall_end",contentIndex:0,toolCall,partial:message});
        } else {
          const success = last?.role === "toolResult" && !last.isError && JSON.stringify(last.content).includes("synthetic-ok");
          const text = `Provider ${++count}: ${on}/${guided}/${success}`;
          content.push({type:"text",text});
          stream.push({type:"text_start",contentIndex:0,partial:message});
          stream.push({type:"text_delta",contentIndex:0,delta:text,partial:message});
          stream.push({type:"text_end",contentIndex:0,content:text,partial:message});
        }
        message.stopReason = run ? "toolUse" : "stop";
        stream.push({type:"done",reason:message.stopReason,message}); stream.end();
      });
      return stream;
    },
  });
}
