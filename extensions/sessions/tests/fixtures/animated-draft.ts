import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Distinguish Pi editor API calls from the first text physically delivered to the foreground editor.
export default function fixture(pi: ExtensionAPI) {
  pi.registerShortcut("f4", { description: "Paste a synthetic draft via the UI API", handler: ctx => { ctx.ui.pasteToEditor("restaurado"); } });
}
