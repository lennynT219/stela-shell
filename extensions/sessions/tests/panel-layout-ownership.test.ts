import assert from "node:assert/strict";
import { test } from "node:test";
import type { Component } from "@earendil-works/pi-tui";
import { activityView, type Drawing, type ViewState } from "../activity-view.ts";

// A layout token is enough here: these tests check ownership, not Pi's painting.
class Layout implements Component {
  readonly children: readonly { component: Component }[];
  constructor(children: Layout["children"]) { this.children = children; }
  render() { return []; }
  invalidate() {}
}

const surface = (text: string): Component => ({render: () => [text], invalidate() {}});

function renderer(mode: "fullscreen" | "regular") {
  const base = surface("Native chat");
  const writes: Component[] = [];
  const host = {mode, layoutRoot: base, setLayoutRoot(root: Component) { writes.push(root); this.layoutRoot = root; }};
  return {host, base, writes};
}

function fixture(initial: ReturnType<typeof renderer>["host"]) {
  let active = initial;
  const tui = {
    get mode() { return active.mode; },
    terminal: {columns: 120, rows: 30},
    valueOf: () => active,
    requestRender() {},
  } as unknown as Parameters<typeof activityView>[0];
  const theme = {fg: (_role: string, text: string) => text, bold: (text: string) => text} as Parameters<typeof activityView>[1];
  const state: ViewState = {open: false, name: "Prueba", tasks: [], questions: []};
  const view = activityView(tui, theme, {
    HStack: Layout as unknown as Drawing["HStack"], truncateToWidth: (s,w) => s.slice(0,w),
  }, state, {toggle() {}, question() {}, canOpen: () => false});
  return {
    view,
    show(open: boolean) { state.open = open; view.refresh(); },
    switchTo(next: typeof initial) { active = next; },
    async paint() { view.widget.render(tui.terminal.columns); await Promise.resolve(); },
  };
}

function installed(on: ReturnType<typeof renderer>) {
  const root = on.host.layoutRoot;
  assert.ok(root instanceof Layout);
  assert.equal(root.children[0].component, on.base, "the native layout remains inside the Panel layout");
  return root;
}

test("the Panel restores its own layouts on renderer changes, close and disposal", async t => {
  const first = renderer("fullscreen"), regular = renderer("regular"), fresh = renderer("fullscreen");
  const f = fixture(first.host);
  t.after(() => f.view.dispose());
  f.show(false);
  assert.equal(first.host.layoutRoot, first.base);
  assert.equal(first.writes.length, 0);
  f.show(true);
  const mounted = installed(first);
  f.view.refresh();
  assert.equal(first.host.layoutRoot, mounted);
  assert.equal(first.writes.length, 1);

  f.switchTo(regular.host);
  await f.paint();
  assert.equal(first.host.layoutRoot, first.base);
  assert.equal(regular.host.layoutRoot, regular.base);
  assert.equal(regular.writes.length, 0);
  f.switchTo(fresh.host);
  await f.paint();
  installed(fresh);
  f.show(false);
  assert.equal(fresh.host.layoutRoot, fresh.base);
  f.show(true);
  installed(fresh);
  f.view.dispose();
  assert.equal(fresh.host.layoutRoot, fresh.base);
});

test("a replacement by another extension survives reconciliation, toggling and disposal", async t => {
  const first = renderer("fullscreen"), fresh = renderer("fullscreen");
  const f = fixture(first.host);
  t.after(() => f.view.dispose());
  f.show(true);
  installed(first);
  const foreign = surface("Another extension");
  first.host.layoutRoot = foreign;
  await f.paint();
  assert.equal(first.host.layoutRoot, foreign);
  f.show(false);
  f.show(true);
  assert.equal(first.host.layoutRoot, foreign);
  assert.equal(first.writes.length, 1, "do not restore or remount on the superseded renderer");

  f.switchTo(fresh.host);
  await f.paint();
  installed(fresh);
  const replacement = surface("Replaced before shutdown");
  fresh.host.layoutRoot = replacement;
  f.view.dispose(); // Still holds its previous mount record, without another render.
  assert.equal(fresh.host.layoutRoot, replacement);
  assert.equal(fresh.writes.length, 1);
});
