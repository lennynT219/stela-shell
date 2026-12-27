import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerSharePoint from "../../extensions/sharepoint/index.ts";

const allowed = new Set(["ss_sharepoint_search", "ss_sharepoint_read"]);
const status = "ss-sharepoint-chat";

// Explicit -e entry for a dedicated RPC child. Never included in the profile or Pi manifest.
export function install(pi: ExtensionAPI, deps: NonNullable<Parameters<typeof registerSharePoint>[1]>) {
  if (!process.connected || process.env.STELA_SUBAGENT_CHILD || process.env.PI_OFFLINE !== undefined) return;
  process.once("disconnect", () => process.exit(0));
  let report: ((value: string) => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "rpc" || !ctx.hasUI) return;
    report = value => ctx.ui.setStatus(status, value);
    report(!ctx.isProjectTrusted() ? "untrusted" : !ctx.model ? "model" : pi.getActiveTools().length ? "tools" : "ready");
  });
  // A human question is the only input command exposed by the HTTP bridge.
  pi.on("before_agent_start", event => {
    event.systemPromptOptions.selectedTools = event.systemPromptOptions.selectedTools.filter(name => allowed.has(name));
  });
  pi.on("tool_call", event => {
    if (!allowed.has(event.toolName)) return { block: true, reason: "Este chat solo admite consultas de SharePoint." };
  });
  registerSharePoint(pi, { ...deps, webPilot(connected) {
    const names = pi.getActiveTools();
    report?.(!connected ? "disconnected" : names.length === allowed.size && names.every(name => allowed.has(name)) ? "connected" : "tools");
  } });
}

export default async function pilot(pi: ExtensionAPI) {
  const { getAgentDir } = await import("@earendil-works/pi-coding-agent");
  install(pi, { profile: getAgentDir() });
}
