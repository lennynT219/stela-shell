import { basename } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TaskClosure, TaskRow } from "../activity-events.ts";
import type { MemoryMark } from "../panel-observations.ts";
import type { PeerQuestion } from "./attention.ts";
import { quotaLines, type Quota } from "./codex-quota.ts";
import type { GitSummary } from "./git-summary.ts";
import type { Delivery } from "./panel-delivery.ts";

export interface PanelState {
  open:boolean; tasks:TaskRow[]; questions:PeerQuestion[]; launched?:number; lastClosed?:TaskClosure;
  name?:string; project?:string|null; memory?:MemoryMark; delivery?:Delivery; git?:GitSummary; quota?:Quota; capabilitiesExpanded?:boolean;
}
export interface PanelLine { text:string; key?:string; action?:()=>void; hit?:number; edge?:string }
export interface PanelDraw { truncateToWidth(s:string,n:number,ellipsis?:string):string; wrap?(s:string,n:number):string[]; width?(s:string):number; edge?(theme:Theme):(y:number,h:number)=>string }
export const taskLabels={queued:"En cola", running:"En curso", cancelling:"Cancelando", completed:"Terminada", failed:"Fallida", cancelled:"Cancelada"};
export const plain=(s:string)=>s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu," ").replace(/\s+/gu," ").trim().slice(0,240);
const disk="💾︎", file="📄︎⁺";
const marks:Record<MemoryMark,[string,string]>={unknown:["?","Memoria sin comprobar"],read:["📖︎","Memoria leída"],verified:["✓","Guardada y releída"],saved:[disk,"Guardada; relectura sin confirmar"],uncertain:["!","Intento de guardado sin confirmar"]};
const hues={dark:["#cbb1f4","#4dcfff","#fec90a","#efaad7","#9eafff"],light:["#674090","#006087","#755600","#903860","#46599d"]};
export function iconKey(s:PanelState) {
  return ["Brain · última observación", `Proyecto: ${s.project===undefined ? "Sin comprobar" : s.project===null ? "Sin proyecto" : plain(s.project)}`, marks[s.memory??"unknown"][1], "", "Git · archivos", `${disk} Cambios pendientes de commit`, `${file} Nuevos sin seguimiento`, "↑ Por enviar · ↓ Por recibir", "", "Memoria · leyenda", ...Object.values(marks).map(([icon,label])=>`${icon} ${label}`), "", "Son observaciones, no permisos ni comprobaciones de conexión."];
}
export function sectionPainter(theme:Theme,draw:PanelDraw) {
  const cells=draw.width ?? ((s:string)=>Array.from(s).length);
  const clip=(s:string,n:number)=>draw.truncateToWidth(s,Math.max(0,n),"…");
  const color=()=>!process.env.NO_COLOR && process.env.TERM!=="dumb";
  const fg=(role:Parameters<Theme["fg"]>[0],s:string)=>color()?theme.fg(role,s):s;
  const bold=(s:string)=>color()?theme.bold(s):s;
  const tint=(i:number,s:string)=>{
    if (!color()) return s;
    const hex=hues[theme.appearance==="light"?"light":"dark"][i];
    const rgb=parseInt(hex.slice(1),16);
    return theme.style(s,{fg:{kind:"rgb",r:rgb>>16,g:rgb>>8&255,b:rgb&255}});
  };
  let colors:Theme["colors"]|undefined, ramp:ReturnType<NonNullable<PanelDraw["edge"]>>|undefined;
  const blocks=(sections:PanelLine[][]):PanelLine[]=>{
    const on=color();
    if (on && draw.edge && (!ramp || colors!==theme.colors)) { colors=theme.colors; ramp=draw.edge(theme); }
    const out:PanelLine[]=[];
    for (const group of sections.filter(s=>s.length)) {
      if (out.length) out.push({text:""});
      group.forEach((l,i)=>out.push({...l,edge:on && ramp ? ramp(i,group.length) : " "}));
    }
    return out;
  };
  // Both the ellipsis and the hit range are computed in terminal cells, not UTF-16 units.
  const trailing=(left:string,right:string,n:number,key:string,action:()=>void):PanelLine=>{
    const tail=clip(right,n), at=Math.max(0,n-cells(tail)), lead=clip(left,Math.max(0,at-1));
    return {text:bold(lead)+" ".repeat(Math.max(0,at-cells(lead)))+(key==="close"?fg("muted",tail):tint(1,tail)),hit:at,key,action};
  };
  const heading=(s:string):PanelLine=>({text:bold(s)});
  const git=(g:GitSummary,n:number):PanelLine[]=>{
    const flags=[`↑${g.ahead??"—"}`,`↓${g.behind??"—"}`,...(g.tracked!==0?[`${g.tracked??"?"} ${disk}`]:[]),...(g.untracked!==0?[`${g.untracked??"?"} ${file}`]:[])];
    const rest=cells(flags.join(" "))+1, branch=clip(plain(g.branch),n-rest);
    const fields=[tint(0,branch),tint(1,flags[0]),tint(2,flags[1])];
    if (g.tracked!==0) fields.push(tint(3,`${g.tracked??"?"} ${disk}`));
    if (g.untracked!==0) fields.push(tint(4,`${g.untracked??"?"} ${file}`));
    const path=g.root.replace(/\\/gu,"/"), root=basename(path);
    return [heading(clip(!root || /^[A-Za-z]:\/?$/u.test(path) ? plain(path) : `…/${plain(root)}`,n)),{text:fields.filter(Boolean).join(" ")}];
  };
  const brain=(s:PanelState,n:number,showKey:()=>void):PanelLine=>{
    const mark=s.memory??"unknown", symbol=marks[mark][0], prefix="Brain ✦ ", suffix=` ✦ ${symbol}`;
    const label=s.project===undefined?"Sin comprobar":s.project===null?"Sin proyecto":plain(s.project);
    return {text:bold("Brain")+" ✦ "+clip(label,n-cells(prefix+suffix))+" ✦ "+(mark==="read"||mark==="verified"?tint(1,symbol):fg(mark==="unknown"?"muted":"warning",symbol)),key:"brain",action:showKey};
  };
  const checkRows=(delivery:Delivery,n:number):PanelLine[]=>{
    const {check,moreChecks}=delivery;
    const s=check ? "Según la respuesta: "+plain(check) : "Sin comprobación registrada";
    const lines=cells(s)<=n ? [s] : draw.wrap?.(s,n);
    // Don't clip a quoted check after its successes and accidentally hide a failure or omission.
    return (lines && lines.length<=2 && !moreChecks ? lines : [check ? "Comprobación comunicada · ver texto" : s]).map(l=>({text:fg("muted",l)}));
  };
  return { cells, clip, fg, bold, blocks, trailing, heading, git, brain, checkRows };
}

interface Actions { toggle():void; inspect(id:string):void; question(q:PeerQuestion):void; canOpen(q:PeerQuestion):boolean;
  toggleCaps():void; showKey():void; openDelivery(id:string):void; capabilities?():string[] }
export function sectionList(s:PanelState,n:number,p:ReturnType<typeof sectionPainter>,a:Actions):PanelLine[] {
  const sections:PanelLine[][]=[[p.trailing(plain(s.name??"")||"Sesión sin nombre"," × ",n,"close",a.toggle)]];
  if (s.git) sections.push(p.git(s.git,n));
  sections.push([p.brain(s,n,a.showKey)]);
  if (s.questions.length) sections.push([p.heading("Atención"),...s.questions.map(q=>{
    const direct=a.canOpen(q), action=direct?"[Ver pregunta]":"Ver en origen";
    return {text:p.fg("warning",action)+" · "+plain(q.name||q.id.slice(0,8)),key:`question:${q.id}:${q.token}`,action:direct?()=>a.question(q):undefined};
  })]);
  const d=s.delivery;
  if (d) sections.push([p.trailing("Última entrega","[Ver entrega]",n,`delivery:${d.id}`,()=>a.openDelivery(d.id)),
    {text:plain(d.title)},...p.checkRows(d,n)]);
  const count=s.launched;
  const tasks:PanelLine[]=[{text:p.bold("Subagentes")+(count===undefined?"":p.fg("muted",` ✦ ${count} ${count===1?"lanzado":"lanzados"}`))}];
  for (const t of s.tasks) tasks.push({text:p.fg("muted",taskLabels[t.state]+" ✦ ")+plain(t.label),key:t.id,action:()=>a.inspect(t.id)});
  if (s.lastClosed) {
    const last=s.lastClosed, prefix="Último cierre: ", end=taskLabels[last.state].toLocaleLowerCase("es");
    tasks.push({text:p.fg("muted",prefix)+p.clip(plain(last.label),n-p.cells(prefix+" ✦ "+end))+" ✦ "+p.fg(last.state==="failed"?"error":"muted",end)});
  }
  sections.push(tasks);
  const quota = s.quota;
  if (quota) sections.push([p.heading("Uso · Codex"),...quotaLines(quota,undefined,"Ventana").map(text=>({text:p.fg("muted",text.replace(/^Codex · /u,""))}))]);
  if (a.capabilities) sections.push([{text:p.bold(`${s.capabilitiesExpanded?"▾":"▸"} Capacidades`),key:"capabilities",action:a.toggleCaps},
    ...(s.capabilitiesExpanded?a.capabilities().map(text=>({text:p.fg("muted",text)})):[])]);
  return p.blocks(sections);
}
