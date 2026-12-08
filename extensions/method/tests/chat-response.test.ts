import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import faroMethod from "../index.ts";

const method = readFileSync(new URL("../assets/method.md", import.meta.url), "utf8").trim();
const chat = readFileSync(new URL("../assets/chat-response.md", import.meta.url), "utf8").trim();
type PromptHandler = (event: { systemPrompt: string }) => { systemPrompt: string };

function promptHandler(helper: boolean): PromptHandler {
  const originalMarker = process.env.STELA_SUBAGENT_CHILD;
  const hooks: PromptHandler[] = [];
  try {
    if (helper) process.env.STELA_SUBAGENT_CHILD = "1";
    else delete process.env.STELA_SUBAGENT_CHILD;
    faroMethod({ on(event: string, handler: PromptHandler) {
      if (event === "before_agent_start") hooks.push(handler);
    } } as unknown as ExtensionAPI);
  } finally {
    if (originalMarker === undefined) delete process.env.STELA_SUBAGENT_CHILD;
    else process.env.STELA_SUBAGENT_CHILD = originalMarker;
  }
  assert.equal(hooks.length, 1);
  return hooks[0];
}

test("the primary prompt keeps the incoming instructions and FARO, then adds one separate chat convention on each turn", () => {
  const prompt = promptHandler(false);
  assert.match(chat, /^# StelaShell chat responses\r?\n/u);
  for (const base of ["Original system prompt", "New base from Pi"]) {
    assert.deepEqual(prompt(Object.freeze({ systemPrompt: base })), { systemPrompt: `${base}\n\n${method}\n\n${chat}` });
  }
});

test("a helper keeps FARO without the human-facing chat convention", () => {
  const prompt = promptHandler(true);
  assert.deepEqual(prompt({ systemPrompt: "Helper instructions" }), { systemPrompt: `Helper instructions\n\n${method}` });
});

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("native Pi sends the convention on three turns and preserves the provider text without a fixed template", { skip: !cli }, () => {
  const cases = [
    ["¿Qué abre Alt+A?", "Abre el Panel."],
    ["¿Azul o dorado para el Panel?", "**Recomiendo el azul** para el encabezado.\n\n- **Azul:** acompaña al chat.\n- **Dorado:** destaca más, pero compite con los avisos."],
    ["¿Quedó corregida la alineación?", "**Corregida la alineación.** Stela vuelve a quedar junto al pie.\n\n### Verificación\nPasaron las pruebas de alineación.\n\n**Pendiente:** la suite completa aún tiene fallos."],
  ];
  const root = mkdtempSync(join(tmpdir(), "ss-chat-pi-"));
  const log = join(root, "prompts.jsonl");
  const asset = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const base = "Synthetic base prompt for the isolated chat check.";
  try {
    const result = spawnSync(process.execPath, [resolve(cli!), "--offline", "--mode", "json", "--print", "--no-session",
      "--no-extensions", "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-approve", "--no-tools",
      "--extension", asset("../index.ts"), "--extension", asset("./fixtures/provider.ts"), "--system-prompt", base,
      "--model", "ss-chat-fixture/text", "--thinking", "off", ...cases.map(([input]) => input)], {
      cwd: root, encoding: "utf8", timeout: 25_000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, TMPDIR: root, USERPROFILE: root,
        PI_CODING_AGENT_DIR: join(root, "profile"), SS_CHAT_FIXTURE_PROMPTS: log, SS_CHAT_FIXTURE_REPLIES: JSON.stringify(cases) },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Failed to load extension|Extension error|Unhandled/u);
    const prompts = readFileSync(log, "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as string);
    assert.equal(prompts.length, cases.length);
    for (const prompt of prompts) {
      assert.ok(prompt.startsWith(base));
      assert.ok(prompt.endsWith(`\n\n${method}\n\n${chat}`));
      assert.equal(prompt.match(/^# StelaShell chat responses\r?$/gmu)?.length, 1);
    }
    const replies = result.stdout.trim().split("\n").map(line => JSON.parse(line))
      .filter(event => event.type === "message_end" && event.message.role === "assistant")
      .map(event => event.message.content.map((part: { text: string }) => part.text).join(""));
    assert.deepEqual(replies, cases.map(([, reply]) => reply));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
