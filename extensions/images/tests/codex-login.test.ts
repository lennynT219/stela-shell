import assert from "node:assert/strict";
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, watch, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {launchBrowserLogin, openImageLogin, readCodexLogin} from "../codex-login.ts";

const env: Record<string,string> = Object.fromEntries(["PATH", "SystemRoot", "WINDIR"].flatMap(k => process.env[k] ? [[k, process.env[k]!]] : []));
// Test stand-in for a local executable. No browser, network or credential file.
const fake = `
const fs = require("node:fs");
if (process.argv[2] === "status") {
  const [code, output] = JSON.parse(process.env.SS_FIXTURE_RECEIPT);
  process.stderr.write(output, () => { process.exitCode = code; });
} else if (process.argv.length === 2) {
  process.stdout.write("Synthetic private browser output; must never be visible.\\n");
  fs.writeFileSync("pid.tmp", String(process.pid));
  fs.renameSync("pid.tmp", "ready");
  setInterval(() => {}, 1000);
} else { process.exitCode = 9; }
`;

test("the Codex status subprocess correlates exit and reply and exposes no raw diagnostics", {timeout: 15_000}, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "ss-auth-receipts-"));
  try {
    writeFileSync(join(cwd, "login"), fake);
    const inspect = (code: number, output: string) => readCodexLogin(process.execPath, cwd,
      {...env, SS_FIXTURE_RECEIPT: JSON.stringify([code, output])}, AbortSignal.timeout(3000));
    assert.equal(await inspect(0, "Logged in using ChatGPT\r\n"), "chatgpt");
    assert.equal(await inspect(1, "Not logged in\n"), "signed_out");
    assert.equal(await inspect(0, "Logged in using an API key\n"), "other");
    assert.equal(await inspect(1, "PRIVATE_SESSION_DIAGNOSTIC"), "unavailable");
    assert.equal(await inspect(1, "Logged in using ChatGPT\n"), "unavailable");
    assert.equal(await inspect(0, "Logged in using ChatGPT\nNot logged in\n"), "unavailable");
    assert.equal(await readCodexLogin(join(cwd, "not-installed"), cwd, env, AbortSignal.timeout(3000)), "runtime_missing");
  } finally { rmSync(cwd, {recursive: true, force: true, maxRetries: 3}); }
});

test("aborting a browser login waits for the owned child to close", {timeout: 12_000}, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "ss-auth-cancel-"));
  const cancel = new AbortController();
  let task: ReturnType<typeof launchBrowserLogin>|undefined;
  try {
    writeFileSync(join(cwd, "login"), fake);
    const bound = AbortSignal.any([cancel.signal, AbortSignal.timeout(4500)]);
    const ready = new Promise<number|undefined>(resolve => {
      const finish = (pid?: number) => { watcher.close(); bound.removeEventListener("abort", abort); resolve(pid); };
      const abort = () => finish();
      const watcher = watch(cwd, (_event, name) => {
        if (name === "ready") {
          try { finish(Number(readFileSync(join(cwd, "ready"), "utf8"))); } catch { /* wait for the atomic receipt or abort */ }
        }
      });
      bound.addEventListener("abort", abort, {once: true});
    });
    task = launchBrowserLogin(process.execPath, cwd, env, bound);
    const pid = await Promise.race([ready, task.then(() => undefined)]);
    assert.ok(Number.isSafeInteger(pid) && pid! > 0, "the fixture started before Esc");
    process.kill(pid!, 0);
    cancel.abort();
    assert.equal(await task, "cancelled");
    assert.throws(() => process.kill(pid!, 0), {code: "ESRCH"});
  } finally { cancel.abort(); await task; rmSync(cwd, {recursive: true, force: true, maxRetries: 3}); }
});

test("bundled Codex checks an isolated home without login; absent or changed scope cannot write", {timeout: 16_000}, async () => {
  const root = mkdtempSync(join(tmpdir(), "ss-auth-home-"));
  try {
    const project = join(root, "project"), home = join(root, "codex"), user = join(root, "user"), local = join(root, "local"), app = join(root, "app");
    for (const path of [project, user, local, app]) mkdirSync(path);
    const scope: NodeJS.ProcessEnv = {...env, HOME: user, USERPROFILE: user, CODEX_HOME: home, APPDATA: app, LOCALAPPDATA: local,
      TMP: root, TEMP: root, TMPDIR: root, XDG_CONFIG_HOME: join(user, ".config")};
    const active = () => true, signal = AbortSignal.timeout(12_000);
    const absent = openImageLogin(project, scope);
    assert.equal(await absent.status(signal, active), "signed_out");
    assert.equal(await absent.signIn(signal, () => false), "not_started");
    assert.equal(existsSync(home), false);
    mkdirSync(home);
    const config = join(home, "config.toml"), bytes = Buffer.from('cli_auth_credentials_store = "file"\n');
    writeFileSync(config, bytes);
    const port = openImageLogin(project, scope);
    assert.equal(await port.status(signal, active), "signed_out");
    assert.deepEqual(readFileSync(config), bytes);
    assert.equal(existsSync(join(home, "auth.json")), false);
    scope.CODEX_HOME = join(root, "changed");
    assert.equal(await port.status(signal, active), "unavailable");
    assert.equal(await port.signIn(signal, active), "not_started");
    assert.equal(existsSync(scope.CODEX_HOME), false);
    assert.throws(() => openImageLogin(project, {...scope, CODEX_HOME: join(project, "credentials")}));
    assert.deepEqual(readdirSync(project), []);
  } finally { rmSync(root, {recursive: true, force: true, maxRetries: 4}); }
});
