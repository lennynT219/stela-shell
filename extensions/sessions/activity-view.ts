import type { Component, HStack, OverlayHandle, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { PeerQuestion } from "./attention.ts";
import type { TaskRow } from "../activity-events.ts";
import { iconKey, plain, sectionList, sectionPainter, taskLabels, type PanelDraw, type PanelLine, type PanelState } from "./panel-sections.ts";
export { plain } from "./panel-sections.ts";
export type ViewState = PanelState;
export interface ViewActions { toggle():void; question(q:PeerQuestion):void; canOpen(q:PeerQuestion):boolean; capabilities?():string[]; original?(id:string):string|undefined }
export interface Drawing extends PanelDraw { HStack:typeof HStack; matchesKey?:typeof import("@earendil-works/pi-tui").matchesKey }
type Host = TUI & {mode?:string; layoutRoot?:Component; setLayoutRoot?(c:Component):void; getFocusedComponent?():Component|null};
export const WIDE=112, RAIL=38;

export function activityView(tui:Host,theme:Theme,draw:Drawing,state:ViewState,actions:ViewActions) {
  let layout:{host:Host; base:Component; root:Component}|undefined, live=true;
  const p=sectionPainter(theme,draw);
  // This notice belongs to the editor, not the sectioned Panel; do not move it or borrow focus on render.
  function summary(width:number):PanelLine[] {
    const q=state.questions[0];
    if (q) {
      const direct=actions.canOpen(q), hint=direct?"[Ver pregunta · Alt+J]":"Responde en origen";
      const source=plain(q.name)||q.id.slice(0,8), room=width-"Sesión  necesita tu respuesta · ".length-hint.length;
      const compact=direct?"[Ver pregunta]":"Ver en origen";
      const text=room>=6?`Sesión ${draw.truncateToWidth(source,room)} necesita tu respuesta · ${hint}`:`${draw.truncateToWidth(source,Math.max(1,width-compact.length-3))} · ${compact}`;
      return [{text:p.fg("warning",text),key:`${q.id}:${q.token}`,action:direct?()=>actions.question(q):undefined}];
    }
    const n=state.tasks.length;
    return n&&!state.open?[{text:p.fg("accent",`${n} ${n===1?"tarea en curso":"tareas en curso"} · [Ver actividad · Alt+A]`),key:"toggle",action:actions.toggle}]:[];
  }
  type Detail={kind:"task"; task:TaskRow}|{kind:"delivery"; id:string; body:string}|{kind:"legend"};
  let detail:Detail|undefined, selected:string|undefined, offset=0, detailOffset=0, reveal=false;
  let lastRows:PanelLine[]=[], room=0, maxOffset=0;
  let cache:{detail:Detail;width:number;lines:string[]}|undefined, borrowed:Component|null=null;
  const release=()=>{
    const from=borrowed, focus=tui.getFocusedComponent?.();
    borrowed=null;
    if (!from || (focus!==rail && focus!==widget)) return false;
    tui.setFocus(from);
    return true;
  };
  const focusList=()=>{
    const from=tui.getFocusedComponent?.();
    if (!live || !state.open || wantSheet() || !from || typeof (from as {getExpandedText?:unknown}).getExpandedText!=="function") return;
    borrowed=from; tui.setFocus(isDocked()?rail:widget); tui.requestRender();
  };
  const defaultKey=()=>state.tasks[0]?.id ?? (state.delivery ? `delivery:${state.delivery.id}` : actions.capabilities?"capabilities":"brain");
  const open=(d:Detail,from:string)=>{ detail=d; selected=from; detailOffset=0; cache=undefined; focusList(); tui.requestRender(); };
  const back=()=>{ detail=undefined; cache=undefined; reveal=true; tui.requestRender(); };
  const toggleCaps=()=>{ if (!state.open || detail || !actions.capabilities) return;
    state.capabilitiesExpanded=!state.capabilitiesExpanded; selected="capabilities"; reveal=true; tui.requestRender(); };
  const showKey=()=>open({kind:"legend"},"brain");
  const handlers={...actions,toggleCaps,showKey,inspect:(id:string)=>{const task=state.tasks.find(t=>t.id===id); if(task) open({kind:"task",task},id);},
    openDelivery:(id:string)=>{const body=actions.original?.(id); if(body) open({kind:"delivery",id,body},`delivery:${id}`);} };
  const scroll=(delta:number,cycle=false)=>{
    if (!maxOffset || !delta) return;
    const from=detail?detailOffset:offset;
    const next=cycle && from>=maxOffset && delta>0 ? 0 : Math.max(0,Math.min(maxOffset,from+delta));
    if (detail) detailOffset=next;
    else {
      offset=next;
      const visible=lastRows.slice(1+offset,1+offset+room);
      if (!visible.some(l=>l.key===selected && l.action)) selected=visible.find(l=>l.key && l.action)?.key ?? "close";
    }
    reveal=false; tui.requestRender();
  };
  const pageRow=(at:number):PanelLine=>({text:`  [Más · ${at+1}–${Math.min(at+room,maxOffset+room)} de ${maxOffset+room}]`,key:`more:${at}`,action:()=>scroll(room,true)});
  function panel(width:number,whole:boolean):PanelLine[] {
    const n=Math.max(1,width-2), h=Math.max(3,whole?tui.terminal.rows:Math.floor(tui.terminal.rows/2));
    if (detail) {
      const d=detail, caption=d.kind==="task"?"Subagentes":d.kind==="delivery"?"Última entrega":"Leyenda del Panel";
      const head=p.blocks([[p.trailing(plain(state.name??"")||"Sesión sin nombre"," × ",n,"close",actions.toggle)],
        [{text:"← Volver · "+caption,key:"back",action:back}]]);
      if (!cache || cache.detail!==d || cache.width!==n || d.kind==="legend") {
        const lines=d.kind==="delivery"?d.body.split("\n"):d.kind==="legend"?iconKey(state):[
          plain(d.task.label),taskLabels[d.task.state],`Última acción: ${d.task.lastAction?plain(d.task.lastAction):"Sin acción observada"}`,
          `Objetivo: ${d.task.objective.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu," ").replace(/\s+/gu," ").trim()}`];
        cache={detail:d,width:n,lines:lines.flatMap(s=>s?(draw.wrap?.(s,n)??[s]):[""])};
      }
      const content=cache.lines, available=Math.max(1,h-head.length-1);
      room=Math.max(1,available-(content.length>available?1:0)); maxOffset=Math.max(0,content.length-room); detailOffset=Math.min(detailOffset,maxOffset);
      return [...head,{text:""},...content.slice(detailOffset,detailOffset+room).map(text=>({text:"  "+text})),...(maxOffset?[pageRow(detailOffset)]:[])];
    }
    const rows=sectionList(state,n,p,handlers); lastRows=rows;
    if (!selected || !rows.some(l=>l.key===selected && l.action)) selected=defaultKey();
    room=Math.max(1,h-2); maxOffset=rows.length>h ? rows.length-1-room : 0;
    if (!maxOffset) { offset=0; reveal=false; return rows; }
    if (reveal) {
      const i=rows.findIndex(l=>l.key===selected)-1;
      if (i>=0 && (i<offset || i>=offset+room || (selected==="capabilities" && state.capabilitiesExpanded))) offset=Math.max(0,Math.min(i,maxOffset));
      reveal=false;
    }
    offset=Math.max(0,Math.min(offset,maxOffset));
    const visible=[rows[0],...rows.slice(1+offset,1+offset+room),pageRow(offset)];
    if (!visible.some(l=>l.key===selected && l.action)) selected=visible.slice(1).find(l=>l.key && l.action && !l.key.startsWith("more:"))?.key ?? "close";
    return visible;
  }
  const keyInput=(data:string)=>{
    const key=(s:Parameters<NonNullable<Drawing["matchesKey"]>>[1])=>draw.matchesKey?.(data,s);
    if (key("alt+a")) actions.toggle();
    else if (key("alt+c")) toggleCaps();
    else if (key("escape") || (detail&&key("left"))) {
      if (detail) back();
      else if (release()) tui.requestRender();
      else actions.toggle();
    }
    else if (key("alt+j") && state.questions[0]) actions.question(state.questions[0]);
    else if (data==="?" && !detail) showKey();
    else if (key("pageDown") || key("right")) scroll(room,true);
    else if (key("pageUp")) scroll(-room);
    else if (detail) { if (key("up")||key("down")) scroll(key("down")?1:-1); else if(key("enter")) back(); }
    else if (key("up") || key("down")) {
      const choices=lastRows.filter(l=>l.action && l.key), at=choices.findIndex(l=>l.key===selected);
      selected=choices[Math.max(0,Math.min(choices.length-1,at+(key("up")?-1:1)))]?.key; reveal=true; tui.requestRender();
    } else if (key("enter")) lastRows.find(l=>l.key===selected)?.action?.();
  };
  function surface(source:(w:number)=>PanelLine[],inPanel:()=>boolean):Component {
    let painted:PanelLine[]=[], pressed:string|undefined;
    return { render(width) {
      painted=source(width);
      const focus=tui.getFocusedComponent?.(), browsing=focus===rail||focus===widget||focus===sheet;
      return painted.map(l=>draw.truncateToWidth((l.edge!==undefined ? l.edge+(browsing&&!detail&&l.key!==undefined&&l.key===selected?"›":" "):"")+l.text,width,"…"));
    },invalidate(){},handleInput:keyInput,handleMouse(e:TuiMouseEvent) {
      if (e.type==="wheel" && inPanel() && maxOffset) { scroll(e.wheelDelta??0); return {handled:true}; }
      if (e.button!=="left") return;
      const line=painted[e.y], inside=line && (line.hit===undefined || e.x>=line.hit+2);
      if (e.type==="press") pressed=inside?line.key:undefined;
      if (!inside || !line.action || !["click","press","release"].includes(e.type)) return;
      if (e.type==="click") { const same=pressed!==undefined && pressed===line.key; pressed=undefined; if (same) line.action(); }
      return {handled:true};
    }};
  }
  const rail=surface(w=>panel(w,true),()=>true);
  const renderer=()=>{
    // Pi keeps the facade but replaces the concrete renderer on a mode switch.
    const host=tui.valueOf() as Host;
    return host?.mode==="fullscreen" && typeof host.setLayoutRoot==="function" ? host : undefined;
  };
  const superseded=new WeakSet<Host>();
  const wantLayout=()=>live && state.open;
  const ownsLayout=()=>!!layout && layout.host===renderer() && layout.host.layoutRoot===layout.root;
  const isDocked=()=>ownsLayout() && tui.terminal.columns>=WIDE;
  const unmount=()=>{
    const mounted=layout; layout=undefined;
    if (mounted && mounted.host.layoutRoot===mounted.root) mounted.host.setLayoutRoot?.(mounted.base);
  };
  const syncLayout=()=>{
    const host=renderer();
    if (layout && !ownsLayout()) {
      // Don't wrap a third-party replacement again or unwrap a tree we no longer own.
      if (host===layout.host) superseded.add(host);
      unmount();
    }
    if (!wantLayout()) { unmount(); return; }
    const base=host?.layoutRoot;
    if (layout || !host || !base || typeof base.render!=="function" || superseded.has(host)) return;
    const root=new draw.HStack([{component:base,basis:0,grow:1,minSize:1},
      {component:rail,basis:RAIL,minSize:RAIL,shrink:0,visible:({width})=>live&&state.open&&width>=WIDE}],{gap:1});
    layout={host,base,root}; host.setLayoutRoot?.(root);
  };
  const layoutChanged=()=>{
    if (layout) return !wantLayout() || !ownsLayout();
    if (!wantLayout()) return false;
    const host=renderer();
    return !!host?.layoutRoot && !superseded.has(host);
  };
  const flat=surface(w=>panel(w,true),()=>true);
  let overlay:OverlayHandle|undefined, previousFocus:Component|null=null, scheduled=false;
  const sheet:Component={...flat,render(width){ const h=Math.max(1,tui.terminal.rows), lines=flat.render(width).slice(0,h); while (lines.length<h) lines.push(""); return lines; }};
  const closeSheet=()=>{ overlay?.hide(); overlay=undefined; previousFocus=null; };
  const wantSheet=()=>live && state.open && !isDocked() && (tui.terminal.columns<WIDE || tui.mode==="fullscreen");
  const syncSheet=()=>{
    if (!wantSheet()) { closeSheet(); return; }
    release(); const focus=tui.getFocusedComponent?.();
    if (overlay && focus!==sheet && focus!==previousFocus) closeSheet();
    if (!overlay && focus && typeof (focus as {getExpandedText?:unknown}).getExpandedText==="function") {
      previousFocus=focus;
      overlay=tui.showOverlay(sheet,{anchor:"top-left",width:"100%",maxHeight:"100%",margin:0,
        visible:()=>wantSheet() && (tui.getFocusedComponent?.()===previousFocus || tui.getFocusedComponent?.()===sheet)});
    }
  };
  const inline=()=>state.open && !isDocked() && !wantSheet();
  const widget=surface(w=>{
    if (live && !scheduled && (layoutChanged() || (state.open && (wantSheet()!==!!overlay || (overlay && tui.getFocusedComponent?.()!==sheet))))) {
      scheduled=true; queueMicrotask(()=>{
        scheduled=false;
        if (live) { syncLayout(); syncSheet(); }
      });
    }
    return inline()?panel(w,false):summary(w);
  },inline);
  return { widget, focusList,
    toggleCapabilitiesFromEditor(){ const from=tui.getFocusedComponent?.(); if (typeof (from as {getExpandedText?:unknown}|null)?.getExpandedText==="function") toggleCaps(); },
    updateDetail(rows:TaskRow[]) { if (detail?.kind==="task") { const id=detail.task.id, task=rows.find(t=>t.id===id); if (task) detail={kind:"task",task}; } },
    refresh(){
      if (!state.open) { release(); offset=detailOffset=0; detail=cache=selected=undefined; lastRows=[]; }
      syncLayout(); syncSheet(); tui.requestRender();
    },dispose(){live=false;closeSheet();release();unmount();cache=undefined;lastRows=[];},
  };
}
