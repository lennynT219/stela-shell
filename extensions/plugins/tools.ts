import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { check, type Manifest, type PluginTool } from "./package.ts";

const blocked = "Pi restringe una herramienta del plugin. No se activó el paquete.";
const conflict = "El nombre de un comando o herramienta ya está ocupado. No se reemplazó.";
const inactive = () => ({ isError: true, content: [{ type: "text" as const, text: "Plugin inactivo." }], details: {} });

// Plain CLI allowlists / exclusions are enforced by Pi's registry. Unlike those filters,
// negative modifiers are initial selections, so also respect them on late registration.
function permitted(pi: ExtensionAPI, name: string) {
  const defaults = pi.getSettings().defaultTools;
  if (defaults !== undefined && (!Array.isArray(defaults) || defaults.some(n => typeof n !== "string"))) return false;
  let allow = defaults === undefined || defaults.length > 0 &&
    (defaults.every(n => /^[+-]/u.test(n)) || defaults.includes(name));
  for (const item of defaults ?? []) {
    if (item === `-${name}`) allow = false;
    if (item === `+${name}`) allow = true;
  }
  for (const [i, arg] of process.argv.entries()) {
    if ((arg === "--tools" || arg === "-t") && process.argv[i + 1]?.split(",").some(x => x.trim() === `-${name}`)) return false;
  }
  return allow;
}

type Execute = (tool: PluginTool, args: unknown, ctx: ExtensionContext, signal?: AbortSignal) => ReturnType<ToolDefinition["execute"]>;
type Command = (args: string, ctx: ExtensionCommandContext) => Promise<void>;

/** Pi 1.10 supports late registration, not removal. Only replace our own exact slots. */
export class PluginTools {
  private readonly pi: ExtensionAPI;
  private readonly owned = new Map<string, object>();
  private readonly commands = new Set<string>();
  constructor(pi: ExtensionAPI) { this.pi = pi; }

  private publish(def: ToolDefinition) {
    const before = this.pi.getActiveTools();
    this.owned.set(def.name, def.parameters);
    try { this.pi.registerTool(def); }
    finally {
      // An explicit CLI allowlist can make Pi reactivate unrelated tools at *every* refresh.
      const after = this.pi.getActiveTools();
      const expected = before.filter(n => n !== def.name);
      if (def.exposure !== "hidden" && after.includes(def.name)) expected.push(def.name);
      if (after.length !== expected.length || after.some(n => !expected.includes(n))) this.pi.setActiveTools(expected);
    }
  }
  private available(name: string) {
    const info = this.pi.getAllTools().find(t => t.name === name);
    return info && info.parameters === this.owned.get(name) && info.exposure === "model-only" && this.pi.getActiveTools().includes(name);
  }
  ready(spec: Manifest) { return spec.tools.every(t => this.available(t.name)); }

  activate(spec: Manifest, execute: Execute, command: Command) {
    const all = this.pi.getAllTools();
    for (const { name } of spec.tools) {
      const previous = all.find(t => t.name === name);
      check(!previous || previous.exposure === "hidden" && previous.parameters === this.owned.get(name), conflict);
      check(permitted(this.pi, name), blocked);
    }
    const slash = spec.command;
    if (slash) {
      const existing = this.pi.getCommands().filter(c => c.name === slash || c.name.startsWith(`${slash}:`));
      check(!existing.length || this.commands.has(slash) && existing.length === 1 && existing[0].name === slash, conflict);
    }
    const registered: PluginTool[] = [];
    try {
      for (const tool of spec.tools) {
        registered.push(tool);
        this.publish({
          name: tool.name, label: tool.label, description: tool.description, parameters: tool.parameters as never,
          promptSnippet: tool.description, promptGuidelines: spec.instructions && tool === spec.tools[0] ? [spec.instructions] : undefined,
          exposure: "model-only", executionMode: "sequential",
          execute: (_id, args, signal, _update, ctx) => execute(tool, args, ctx, signal),
        });
        check(this.available(tool.name), blocked);
      }
      if (slash) {
        this.pi.registerCommand(slash, { description: "Abrir plugin local", handler: command });
        this.commands.add(slash);
      }
    } catch (error) {
      this.withdraw(registered);
      throw error;
    }
  }
  withdraw(tools: PluginTool[], command?: string) {
    if (command && this.commands.has(command)) {
      this.pi.registerCommand(command, { description: "Plugin inactivo", async handler(_args, ctx) {
        if (ctx.mode === "tui") ctx.ui.notify("Plugin inactivo. Usa /ss-plugins.", "warning");
      } });
    }
    for (const { name } of tools) {
      const info = this.pi.getAllTools().find(t => t.name === name);
      if (!info || info.parameters !== this.owned.get(name)) continue;
      this.publish({ name, label: "Inactivo", description: "Inactive", exposure: "hidden", defaultActive: false,
        parameters: { type: "object", properties: {}, additionalProperties: false } as never, async execute() { return inactive(); } });
    }
  }
}
