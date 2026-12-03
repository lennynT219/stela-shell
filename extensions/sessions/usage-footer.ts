import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { isCardIconFrameObserver } from "../blocks/card-icons.ts";
import { footerQuotaWindow, type Quota } from "./codex-quota.ts";
import { footerMeter, footerPlain, footerText, paintFooter, type FooterPart, type MeterColors } from "./footer-meter.ts";

type FocusHost = TUI & { getFocusedComponent?(): Component | null };
export interface EditorCaption {
  attach(editor: Component, wantsCaption: () => boolean): void;
  line(editor: Component, width: number, inlineWidth?: number): string | undefined;
}

type Entry = ReturnType<ExtensionContext["sessionManager"]["getEntries"]>[number];

/** Same session scope and usage-bearing entry kinds as Pi's native footer, not just the active branch. */
export function recordedUSD(entries: readonly Entry[]): number | undefined {
  let sum = 0;
  for (const e of entries) {
    const usage = e.type === "usage" || e.type === "compaction" || e.type === "branch_summary" ? e.usage :
      e.type === "message" && (e.message.role === "assistant" || e.message.role === "toolResult") ? e.message.usage : undefined;
    if (!usage) continue;
    const dollars = usage.cost?.total;
    if (!Number.isFinite(dollars) || dollars < 0) return undefined;
    sum += dollars;
  }
  return Number.isFinite(sum) ? sum : undefined;
}

type Truncate = (text: string, width: number, ellipsis?: string) => string;
interface LineSpace { width: number; cells(text: string): number; truncate: Truncate }
const divider = "  │  ", dot = " · ";
const gaps = [[dot,divider,dot],[dot," │ ",dot],[dot," │ ","·"],["·"," │ ","·"]] as const;
const clip = (s: string, width: number, space: LineSpace) => space.truncate(s,width,"…").replaceAll("\x1b[0m","");
const measure = (parts: readonly FooterPart[], space: LineSpace) => space.cells(footerPlain(parts));
const optionalLimit = (used: number, width: number, inlineWidth: number) => used <= inlineWidth ? Math.min(inlineWidth,width) : width;
const separate = (details: readonly FooterPart[], separator: string) => details.flatMap(d=>[footerText(separator),d]);

function fitCore(context: readonly FooterPart[], cost: string, model: string, details: readonly FooterPart[],
  space: LineSpace, wideOnly = false, keepModel = false): FooterPart[] | undefined {
  const modelWidth = space.cells(model), contextWidth = measure(context,space);
  for (const [costGap,modelGap,detailGap] of wideOnly ? gaps.slice(0,1) : gaps) {
    const lead=footerText(costGap+cost+modelGap), tail=separate(details,detailGap);
    const room=space.width-contextWidth-space.cells(lead.text)-measure(tail,space);
    if (room >= (keepModel || modelGap===divider ? modelWidth : Math.min(modelWidth,5))) {
      return [...context,lead,footerText(room>=modelWidth ? model : clip(model,room,space),"model"),...tail];
    }
  }
}

function narrowCore(context: readonly FooterPart[], cost: string, model: string, details: readonly FooterPart[], space: LineSpace): FooterPart[] {
  if (space.width<=0) return [];
  const base=[...context,footerText(`·${cost}`)], tail=separate(details,"·");
  const room=space.width-measure([...base,footerText(" │ "),...tail],space);
  if (room>0) return [...base,footerText(" │ "),footerText(clip(model,room,space),"model"),...tail];
  if (room===0 && details.length) return [...base,footerText(" │ "),...tail.slice(1)];
  return [footerText(clip(footerPlain([...base,...tail]),space.width,space))];
}

export function formatUsageLine(context: string, cost: string, model: string, details: readonly string[],
  width: number, cells: LineSpace["cells"], truncate: Truncate): string {
  const parts=[footerText(context)], levels=details.map(s=>footerText(s)), space={width,cells,truncate};
  return footerPlain(fitCore(parts,cost,model,levels,space) ?? narrowCore(parts,cost,model,levels,space));
}

interface UsageFields {
  context?: number; cost: string; model: string; effort?: string; speed?: string; quota?: Quota; taskCount?: number;
}

/** Fit usage and quota exactly as if the task count were not present. */
function layoutUsageAndQuota(fields: UsageFields, space: LineSpace, inlineWidth: number): FooterPart[] {
  const { context, cost, model, effort, speed }=fields;
  const pct=context===undefined ? "—" : `${context}%`, plain=[footerText(`Ctx ${pct}`)];
  const details=[...(effort ? [footerText(effort,"effort")] : []),...(speed ? [footerText(speed,"speed")] : [])];
  const contextParts = (size: number) => context!==undefined && size ? [footerText("Ctx "),footerMeter(context,size),footerText(" "+pct)] : plain;
  const fitted = (size: number, wideOnly = false) => fitCore(contextParts(size),cost,model,details,space,wideOnly);
  const core=fitted(8,true) ?? (context===undefined ? undefined : fitted(4) ?? fitted(2)) ?? fitted(0);
  if (!core) return narrowCore(plain,cost,model,details,space);
  const window=footerQuotaWindow(fields.quota);
  if (!window) return core;
  const used=measure(core,space), limit=optionalLimit(used,space.width,inlineWidth);
  const end = footerText(` ${window.used}%`);
  const group = (gap: string, size: number) => [footerText(gap+window.label+" "),footerMeter(window.used,size),end];
  for (const parts of [group(divider,8),group(divider,4),group(" │ ",4),group(" │ ",2)]) {
    if (used+measure(parts,space)<=limit) return [...core,...parts];
  }
  // Spend padding and unused meter cells before hiding the value. Keep exactly
  // the same model label and a docked row's bound beside Stela.
  const label = core.find(p=>p.ink==="model")?.text;
  const meter = core.find(p=>p.ink==="meter")?.text.length ?? 0;
  if (!label) return core;
  for (const size of meter ? [8,4,2].filter(n=>n<=meter) : [0]) for (const length of [4,2]) {
    const parts = group(" │ ",length), available = limit-measure(parts,space);
    const compact = fitCore(contextParts(size),cost,label,details,{...space,width:available},false,true);
    if (compact) return [...compact,...parts];
  }
  return core;
}

export function layoutUsageFooter(fields: UsageFields, space: LineSpace, inlineWidth = space.width): FooterPart[] {
  const parts=layoutUsageAndQuota(fields,space,inlineWidth), n=fields.taskCount;
  if (n===undefined || !Number.isSafeInteger(n) || n<1) return parts;
  const used=measure(parts,space), room=optionalLimit(used,space.width,inlineWidth)-used;
  // Never shorten quota or move an already docked footer to fit the counter.
  const label=`${n} ${n===1 ? "tarea" : "tareas"}`;
  for (const gap of [divider," │ "]) {
    const suffix=gap+label;
    if (space.cells(suffix)<=room) return [...parts,footerText(suffix)];
  }
  return parts;
}

export function registerUsageFooter(pi: ExtensionAPI, truncate: Truncate,
  requestedSpeed: (ctx: ExtensionContext) => string | undefined = () => undefined,
  cells: (text: string) => number = text => text.length,
  observedQuota: (ctx: ExtensionContext) => Quota | undefined = () => undefined, meterColors?: MeterColors,
  activeTasks: (ctx: ExtensionContext) => number | undefined = () => undefined): EditorCaption {
  // The editor and native footer are different Pi components. Let one owner draw the line,
  // never bleed graphics into a sibling. Both ask the same focus predicate, in any render order.
  const editors = new WeakMap<Component, () => boolean>();
  let mounted: { host: FocusHost; footer: Component; format(width: number, inlineWidth?: number): string } | undefined;
  const owner = (host: FocusHost, footer: Component) => {
    const focus = host.getFocusedComponent?.();
    if (!focus || !editors.get(focus)?.()) return undefined;
    // Pi mounts editor / belowEditor widgets / footer in both modes. The card
    // observer renders no rows; any other widget must keep its place before the footer.
    const [input, widgets, end] = host.children.slice(-3).map(c => (c as { children?: Component[] }).children);
    return input?.length === 1 && input[0] === focus && widgets?.every(isCardIconFrameObserver) &&
      end?.length === 1 && end[0] === footer ? focus : undefined;
  };
  pi.on("session_start", (_e, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setFooter((host, theme) => {
      let key: string | undefined, context: number | undefined, amount = "";
      const format = (width: number, inlineWidth = width) => {
        const sm = ctx.sessionManager, model = ctx.model;
        const next = JSON.stringify([sm.getSessionId(), sm.getLeafId(), model?.provider, model?.id, model?.contextWindow]);
        if (key !== next) {
          const pct = ctx.getContextUsage()?.percent, cost = recordedUSD(sm.getEntries());
          context = typeof pct === "number" && Number.isFinite(pct) && pct >= 0 ? Math.round(pct) : undefined;
          amount = cost === undefined ? "—" : `US$${cost.toFixed(2)}`;
          key = next;
        }
        const id = model?.id.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu," ").trim() || "—";
        // Read the effective level on every render: changing it doesn't require a new message.
        const fields = {context,cost:amount,model:id,effort:model?.reasoning ? ctx.thinkingLevel ?? "—" : undefined,
          speed:requestedSpeed(ctx),quota:observedQuota(ctx),taskCount:activeTasks(ctx)};
        return paintFooter(layoutUsageFooter(fields,{width,cells,truncate},inlineWidth),theme,meterColors);
      };
      const footer: Component & { dispose(): void } = {
        invalidate() { key = undefined; },
        render(width) { return owner(host, footer) ? [] : [format(width)]; },
        dispose() { if (mounted?.footer === footer) mounted = undefined; },
      };
      mounted = { host, format, footer };
      return footer;
    });
  });
  return {
    attach(editor, wantsCaption) { editors.set(editor, wantsCaption); },
    line(editor, width, inlineWidth) { return mounted && owner(mounted.host, mounted.footer) === editor ? mounted.format(width,inlineWidth) : undefined; },
  };
}
