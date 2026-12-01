import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { activityView, type ViewState } from "../activity-view.ts";
import { panelReplyEdge } from "../chat-colors.ts";

const cli=process.env.SS_TEST_PI_CLI??process.env.STELA_TEST_PI_CLI;
async function fixture(look:string,mode:"truecolor"|"256color",rows=40) {
  const base=dirname(cli!),dist=/[\\/]bundle$/u.test(base)?dirname(base):base;
  const dir=join(dist,"modes/interactive/theme");
  const ui=await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  const themes=await import(pathToFileURL(join(dir,"theme.js")).href);
  const theme=themes.loadThemeFromPath(join(dir,`${look}.json`),mode);
  let sheet:any, focus:any={getExpandedText:()=>"borrador"},opens=0,closes=0,questions=0;
  const editor=focus, state:ViewState={open:true,name:"Luz 漢字 ".repeat(10),tasks:[],launched:0,project:"Órbita",memory:"read",questions:[{id:"q",name:"Origen",token:"t",route:null}],
    git:{root:"/repo/Taller",branch:"rama-muy-larga-".repeat(6),ahead:"1",behind:"2",tracked:2,untracked:3},delivery:{id:"answer",title:"Resultado",check:"Una pasó; otra falló."},
    quota:{state:"ok",windows:[{kind:"Principal",used:64,minutes:300},{kind:"Secundaria",used:28,minutes:10080}]}};
  const host={mode:"fullscreen",terminal:{rows,columns:38},getFocusedComponent:()=>focus,requestRender(){},setFocus:(c:any)=>{focus=c;},
    showOverlay:(c:any)=>{sheet=c;focus=c;return {hide(){focus=editor;}};}};
  const view=activityView(host as any,theme,{HStack:ui.HStack,truncateToWidth:ui.truncateToWidth,width:ui.visibleWidth,wrap:ui.wrapTextWithAnsi,matchesKey:ui.matchesKey,edge:t=>panelReplyEdge(t,ui)},state,{
    toggle(){closes++;state.open=false;view.refresh();},question:()=>{questions++;},canOpen:()=>true,
    original(id){assert.equal(id,"answer");opens++;return "Mensaje original\n\nSegunda línea";},capabilities:()=>["✓ Web","  Imágenes","  Memoria","  Conocimiento","  Codemode"]});
  view.refresh();
  return {ui,state,view,frame:()=>sheet.render(38) as string[],key:(s:string)=>sheet.handleInput(s),mouse:(type:string,x:number,y:number)=>sheet.handleMouse({type,button:"left",x,y}),counts:()=>({opens,closes,questions,restored:focus===editor})};
}

test("Every native Panel block uses the reply gradient with one unpainted separator, including attention and single-line blocks",{skip:!cli},async()=>{
  const old=process.env.NO_COLOR; delete process.env.NO_COLOR;
  try {
    for(const look of ["dark","light"]) for(const mode of ["truecolor","256color"] as const) {
      const f=await fixture(look,mode),raw=f.frame(),rows=raw.map(f.ui.stripTerminalSequences);
      // Header, repo, Brain, attention, delivery, subagents, quota and folded capabilities (in that order).
      const spans=[1,2,1,2,4,1,4,1];let y=0;
      const rgb=look==="dark"?[[41,157,240],[77,207,255],[140,234,255]]:[[0,85,142],[0,96,135],[23,104,139]], idx=look==="dark"?[39,45,123]:[19,25,24];
      for(const n of spans){
        for(let i=0;i<n;i++,y++) {
          const j=n===1?1:Math.round(2*i/(n-1));const m=Math.floor(n/2),k=i<m?0:1;
          const t=n===1?0:i<m?i/m:(i-m)/Math.max(1,n-1-m);
          const expected=n===1?rgb[1]:i===n-1?rgb[2]:rgb[k].map((v,c)=>Math.round(v+(rgb[k+1][c]-v)*t));
          const sgr=mode==="256color"?`5;${idx[j]}`:`2;${expected.join(";")}`;
          assert.ok(raw[y].startsWith(`\x1b[48;${sgr}m \x1b[49m`),`${look}/${mode} row ${y}: ${JSON.stringify(raw[y])}`);
          assert.ok(f.ui.visibleWidth(raw[y])<=38);
        }
        assert.equal(raw[y++],"");
      }
      assert.ok(rows[0].includes("…"));assert.match(rows[0],/ × $/u);assert.equal(f.ui.visibleWidth(rows[0]),38);
      assert.ok(rows.some(l=>l.includes("↑1 ↓2 2 💾︎ 3 📄︎⁺")));f.view.dispose();
    }
    process.env.NO_COLOR="1";const f=await fixture("dark","truecolor");
    assert.ok(f.frame().every(l=>!l.includes("\x1b[48;")&&!l.includes("\x1b[38;")));
    assert.ok(f.frame().some(l=>l.includes("Brain ✦ Órbita ✦ 📖︎")));f.view.dispose();
  } finally {if(old===undefined) delete process.env.NO_COLOR;else process.env.NO_COLOR=old;}
});

test("Only the × closes; a stale press cannot open another delivery or question. Reversible, keyboard-reachable views",{skip:!cli},async()=>{
  const f=await fixture("dark","truecolor"), rows=()=>f.frame().map(f.ui.stripTerminalSequences);
  const click=(x:number,y:number)=>{f.mouse("press",x,y);f.mouse("click",x,y);};
  const delivery=rows().findIndex(l=>l.includes("[Ver entrega]")), question=rows().findIndex(l=>l.includes("[Ver pregunta]"));
  click(4,0); assert.equal(f.counts().closes,0);click(4,delivery);assert.equal(f.counts().opens,0);
  f.mouse("press",30,delivery);f.state.delivery!.id="other";rows();f.mouse("click",30,delivery);assert.equal(f.counts().opens,0);
  f.state.delivery!.id="answer";rows();f.mouse("press",6,question);f.state.questions[0].token="new";rows();f.mouse("click",6,question);assert.equal(f.counts().questions,0);
  click(30,delivery);assert.ok(rows().some(l=>l.includes("Mensaje original")));assert.equal(f.counts().opens,1);
  f.key("\x1b");assert.ok(rows().some(l=>l.includes("[Ver entrega]")));f.key("?");assert.ok(rows().some(l=>l.includes("sin seguimiento")));
  f.key("\x1b");rows();click(36,0);assert.deepEqual(f.counts(),{opens:1,questions:0,closes:1,restored:true});f.view.dispose();
});

test("A short screen keeps the close button, pages to expanded capabilities and preserves the underlying row actions",{skip:!cli},async()=>{
  const f=await fixture("light","256color",9), rows=()=>f.frame().map(f.ui.stripTerminalSequences);
  assert.equal(rows().length,9);assert.ok(rows().at(-1)?.includes("[Más"));f.key("\x1bc");
  const open=rows();assert.equal(open.length,9);assert.ok(open[0].includes("×"));assert.ok(open.some(l=>l.includes("▾ Capacidades")));assert.ok(open.some(l=>l.includes("Codemode")));
  f.key("\x1b[6~");assert.ok(rows().some(l=>l.includes("…/Taller")));f.key("\x1b");assert.ok(f.counts().restored);f.view.dispose();
});
