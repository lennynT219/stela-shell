import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Branch = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
export const DELIVERY_ENTRY = "stela-panel-delivery";
export interface Delivery { id: string; title: string; check?: string; moreChecks?: boolean }
const clean = (s:string) => s.replace(/\r\n?/g,"\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu,"");
function commentary(signature?: string) {
  if (!signature?.startsWith("{")) return false;
  try { const v=JSON.parse(signature); return v?.v===1 && v.phase==="commentary"; } catch { return false; }
}

/** The persisted message is the source. Neither the marker, a streaming event nor a tool result is a delivery body. */
export function deliveryText(branch: Branch, id: string): string | undefined {
  const entry=branch.findLast(e=>e.id===id);
  if (entry?.type!=="message" || entry.message.role!=="assistant") return;
  const m=entry.message;
  if (m.stopReason!=="stop" || m.content.some(b=>b.type==="toolCall")) return;
  const body=clean(m.content.flatMap(b=>b.type==="text" && !commentary(b.textSignature) ? [b.text] : []).join("\n\n"));
  return body.trim() ? body : undefined;
}

export function describeDelivery(id:string, body:string): Delivery {
  // A labelled statement is a quotation, NOT a test receipt. Never infer a green result
  // from tool success, a number in the text, or a heading or example inside a code fence.
  const lines=body.split("\n");
  const unstyle=(s:string)=>s.trim().replace(/^#{1,6}\s+/u,"").replace(/\*\*/gu,"").trim();
  const title=unstyle(lines.find(l=>l.trim()) ?? "").slice(0,240) || "Respuesta del chat";
  let fence="", section=false, paragraph=false, check:string|undefined, moreChecks=false;
  const report=(s:string)=>{ if (check || s.length>240) moreChecks=true; check??=s.slice(0,240); };
  for (const line of lines) {
    const f=/^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (f) { if (!fence) fence=f; else if (f.startsWith(fence)) fence=""; paragraph=false; continue; }
    if (fence || /^\s*>/u.test(line)) continue;
    if (!line.trim()) { paragraph=false; continue; }
    const s=unstyle(line).replace(/^[-*]\s+/u,"");
    const m=/^(?:comprobaci[oó]n(?:es)?|verificaci[oó]n|pruebas|checks?|verification|tests?)(?:\s*:\s*(.*)|\s*)$/iu.exec(s);
    if (m) { section=!m[1]; paragraph=!!m[1]; if (m[1]) report(m[1]); continue; }
    if (/^\s*#{1,6}\s/u.test(line)) { section=false; paragraph=false; }
    // Only quote explicit reports. A plan such as «voy a probar» is not a check.
    const explicit=/^(?:pasaron\s+\d+\s+pruebas?\b|no (?:ejecuté|se ejecutaron) (?:la suite|(?:las )?pruebas)\b|\d+ tests? (?:passed|failed)\b)/iu.test(s);
    if (section || paragraph || explicit) report(s);
  }
  return {id,title,...(check ? {check,...(moreChecks ? {moreChecks:true} : {})} : {})};
}

export function lastDelivery(branch: Branch): Delivery | undefined {
  const at=branch.findLastIndex(e=>e.type==="custom" && e.customType===DELIVERY_ENTRY);
  const mark=branch[at];
  if (mark?.type!=="custom") return;
  const id=(mark.data as {messageId?:unknown}|null)?.messageId;
  if (typeof id!=="string") return;
  const text=deliveryText(branch.slice(0,at),id);
  return text ? describeDelivery(id,text) : undefined;
}

/** Only record the ID of the last normal answer once the *whole run* settles. Never
 * promote an earlier step when a later continuation failed, timed out or was aborted. */
export function registerDeliveries(pi: ExtensionAPI, owns:(ctx:ExtensionContext)=>boolean, update:(d:Delivery)=>void) {
  let candidate:string|undefined;
  const reset=()=>{ candidate=undefined; };
  pi.on("agent_start",reset); pi.on("turn_start",reset);
  pi.on("turn_end",(e,ctx)=>{ candidate=owns(ctx) && e.outcome==="completed" ? e.messageEntryId : undefined; });
  pi.on("agent_settled",(e,ctx)=>{
    const id=candidate; reset();
    if (!id || e.aborted || !owns(ctx)) return;
    const body=deliveryText(ctx.sessionManager.getBranch(),id);
    if (!body) return;
    pi.appendEntry(DELIVERY_ENTRY,{messageId:id});
    update(describeDelivery(id,body));
  });
  return reset;
}
