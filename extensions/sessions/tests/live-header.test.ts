import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Component } from "@earendil-works/pi-tui";
import { activityView, type ViewState } from "../activity-view.ts";
import { liveHeader } from "../live-header.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const brand = "━━━ StelaShell";

async function fixture() {
  const base = dirname(cli!), dist = /[\\/]bundle$/u.test(base) ? dirname(base) : base;
  const dir = join(dist, "modes/interactive/theme");
  const themes = await import(pathToFileURL(join(dir,"theme.js")).href);
  const ui = await import(pathToFileURL(createRequire(cli!).resolve("@earendil-works/pi-tui")).href) as typeof import("@earendil-works/pi-tui");
  return { ui, theme: (name: string, mode: string) => themes.loadThemeFromPath(join(dir, name + ".json"), mode) };
}

test("the one-row header fits changing session names and shares the theme's eye blues without adding a background", {skip: !cli}, async t => {
  const previous = process.env.NO_COLOR, term = process.env.TERM;
  delete process.env.NO_COLOR;
  process.env.TERM = "xterm-256color";
  t.after(() => {
    if (previous === undefined) delete process.env.NO_COLOR; else process.env.NO_COLOR = previous;
    if (term === undefined) delete process.env.TERM; else process.env.TERM = term;
  });
  const { ui, theme } = await fixture();
  const expected = [
    ["dark", "truecolor", ["2;41;157;240", "2;77;207;255", "2;140;234;255"]],
    ["light", "256color", ["5;19", "5;25", "5;24"]],
  ] as const;
  for (const [name, mode, stops] of expected) {
    let title: string | undefined = "Diseño del encabezado de sesión";
    const header = liveHeader(theme(name,mode),ui,()=>title);
    const [wide] = header.render(84);
    const [narrow] = header.render(38);
    assert.deepEqual([...wide.matchAll(/\x1b\[38;([\d;]+)m━/gu)].map(m=>m[1]),stops);
    assert.equal(ui.stripTerminalSequences(wide),brand+" ".repeat(39)+title);
    assert.equal(ui.stripTerminalSequences(narrow),brand+"   Diseño del encabezad…");
    assert.doesNotMatch(wide,/\x1b\[48;/u);
    title = "Sesión 漢字 larga y 🐈 que ocupa más de una fila";
    assert.equal(ui.visibleWidth(header.render(38)[0]),38);
    title = undefined;
    assert.equal(ui.stripTerminalSequences(header.render(38)[0]),brand);
    assert.ok(ui.visibleWidth(header.render(9)[0])<=9);
  }
  process.env.NO_COLOR = "1";
  assert.deepEqual(liveHeader(theme("dark","truecolor"),ui,()=>undefined).render(38),[brand]);
});

test("the header follows the active fullscreen renderer and only restores a layout it owns", {skip: !cli}, async () => {
  const { ui, theme } = await fixture();
  const base: Component = {render:()=>["Pi startup and chat"],invalidate(){}};
  const fullscreen = () => ({mode:"fullscreen",layoutRoot:base,setLayoutRoot(root: Component) { this.layoutRoot=root; }});
  const first = fullscreen(), fresh = fullscreen();
  const regular = {mode:"regular"};
  let renderer: typeof regular = first;
  const tui = {get mode() {return renderer.mode;}, terminal:{rows:30,columns:80}, valueOf:()=>renderer, requestRender(){}};
  const state: ViewState = {name:"Prueba",open:false,tasks:[],questions:[]};
  const view = activityView(tui as never,theme("dark","truecolor"),{
    HStack:ui.HStack, VStack:ui.VStack, truncateToWidth:ui.truncateToWidth,
    header:(t,name)=>liveHeader(t,ui,name),
  },state,{toggle(){},question(){},canOpen:()=>false});
  view.refresh();
  assert.notEqual(first.layoutRoot,base);
  assert.equal(first.layoutRoot.render(80).filter(line=>line.includes("StelaShell")).length,1);
  renderer=regular;
  view.widget.render(80); await Promise.resolve();
  assert.equal(first.layoutRoot,base);
  renderer=fresh;
  view.widget.render(80); await Promise.resolve();
  assert.notEqual(fresh.layoutRoot,base);
  const foreign={...base,render:()=>["Other layout"]};
  fresh.layoutRoot=foreign;
  view.widget.render(80); await Promise.resolve();
  view.refresh(); view.dispose();
  assert.equal(fresh.layoutRoot,foreign);
});

test("Linux Pi: the live header stays fixed across scroll, rename, resize and Panel transitions", {
  skip: !cli || process.platform !== "linux", timeout: 30_000,
}, () => {
  const fixture = fileURLToPath(new URL("./fixtures/live-header.py", import.meta.url));
  const run = spawnSync("python3", ["-B", fixture, process.execPath, cli!], {encoding:"utf8", timeout:25_000});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout,/verified fixed header/);
});
