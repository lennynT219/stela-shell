import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sourcePrincipal } from "../project-commands.ts";
import { chatSourcesPreferences, sourcesPreference } from "../sources.ts";

const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
const source = "33333333-3333-4333-8333-333333333333";
const started = "2026-01-01T00:00:00.000Z";

function fixture(use: (profile: string, cwd: string) => void) {
  const profile = mkdtempSync(join(tmpdir(), "ss-chat-sources-"));
  try { const cwd = join(profile, "work"); mkdirSync(cwd); use(profile, cwd); }
  finally { rmSync(profile, { recursive: true, force: true }); }
}

function chat(cwd: string, id: string, file?: string) {
  return { cwd, sessionManager: { getSessionId: () => id, getSessionFile: () => file,
    getHeader: () => ({ timestamp: started }) } } as Parameters<ReturnType<typeof chatSourcesPreferences>>[1];
}

test("chat sources persist only for the same chat, profile, folder and config; linked preferences stay separate", () => fixture((profile, cwd) => {
  const file = join(profile, "chat.jsonl"), original = chat(cwd, a, file), vault = "brain-config";
  const linked = sourcesPreference(profile, cwd, b, vault);
  linked.commit([source]);
  const preference = chatSourcesPreferences();
  const first = preference(profile, original, vault);
  assert.deepEqual(first.ids, []);
  first.commit([b]);
  assert.equal(first.valid(), false);
  assert.throws(() => first.commit([source]), /changed/);
  const reopened = chatSourcesPreferences();
  const same = reopened(profile, chat(cwd, a, file), vault);
  assert.deepEqual(same.ids, [b]);
  assert.deepEqual(reopened(profile, chat(cwd, b, file), vault).ids, [], "new ID");
  assert.deepEqual(reopened(profile, chat(cwd, a, join(profile, "copy.jsonl")), vault).ids, [], "copied ID, different file");
  assert.deepEqual(reopened(profile, original, "different-config").ids, []);
  const other = join(profile, "other"); mkdirSync(other);
  assert.deepEqual(reopened(other, original, vault).ids, []);
  assert.deepEqual(reopened(profile, chat(other, a, file), vault).ids, []);
  assert.throws(() => same.commit([b, b]), /changed/);
  same.commit([]);
  assert.deepEqual(reopened(profile, original, vault).ids, []);
  assert.deepEqual(sourcesPreference(profile, cwd, b, vault).ids, [source]);
  const files = readdirSync(profile).filter(p => p.endsWith(".json"));
  assert.deepEqual(files.map(p => JSON.parse(readFileSync(join(profile, p), "utf8")) as string[])
    .sort((x, y) => x.length - y.length), [[], [source]], "only source UUIDs are persisted");
}));

test("a no-session chat can consult while open without saving a profile preference", () => fixture((profile, cwd) => {
  const preference = chatSourcesPreferences(), original = chat(cwd, a);
  preference(profile, original, "vault").commit([source]);
  assert.deepEqual(preference(profile, original, "vault").ids, [source]);
  assert.deepEqual(preference(profile, chat(cwd, a), "vault").ids, []);
  assert.deepEqual(readdirSync(profile), ["work"]);
}));

test("missing or failed binding checks cannot enable consultation; only confirmed Brain absence can", async () => {
  const signal = new AbortController().signal;
  for (const [notes, project, trusted, expected, probes] of [
    ["unbound", "unbound", true, null, 1], ["unbound", "unbound", false, undefined, 0],
    ["unbound", "found", true, undefined, 1], ["unbound", "unsupported", true, undefined, 1],
    ["unbound", "conflict", true, undefined, 1], ["unavailable", "unbound", true, undefined, 0],
    ["denied", "unbound", true, undefined, 0], ["listed", "unbound", true, a, 0],
  ] as const) {
    let checks = 0;
    assert.equal(await sourcePrincipal({ valid: () => true, async call(op, args) {
      assert.equal(op, "list"); assert.deepEqual(args, {}); return notes === "listed" ? { status: notes, project_id: a } : { status: notes };
    } }, { valid: () => true, authority: { executable: "fixture", environment: "[]", vaultScope: "fixture" },
      async call(op, args) { assert.equal(op, "principal_title"); assert.deepEqual(args, {}); checks++; return { status: project }; },
    }, signal, () => true, () => trusted), expected);
    assert.equal(checks, probes);
  }
});
