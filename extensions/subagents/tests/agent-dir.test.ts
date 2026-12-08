import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolveLaunch } from "../runner.ts";

const cli = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
const exec = promisify(execFile);

test("launch takes the resolved parent profile, not the original --agent-dir argument", t => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), "ss-agent-dir-")));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const executable = join(profile, process.platform === "win32" ? "pi.exe" : "pi");
  const parent = [executable, "pi", "--agent-dir", "first", "--no-context-files", "--agent-dir", "../resolved profile"];
  const launch = resolveLaunch([...parent, "--", "--agent-dir"], executable, profile);
  assert.equal(launch.agentDir, profile);
  assert.deepEqual(launch.resourceArgs, ["--no-context-files"]);
  const ordinary = resolveLaunch([executable, "pi", "--", "--agent-dir"], executable, profile);
  assert.equal(ordinary.agentDir, undefined);
  for (const invalid of ["", "relative", join(profile, "missing")]) {
    assert.throws(() => resolveLaunch(parent, executable, invalid), /effective Pi profile/);
  }
  assert.throws(() => resolveLaunch([...parent, "--agent-dir"], executable, profile), /Missing parent option value: --agent-dir/);
  assert.throws(() => resolveLaunch([...parent, "--unknown-policy"], executable, profile), /Cannot safely inherit parent option --unknown-policy/);
});

test("native launch resolution preserves explicit policy resources and refuses unknown policy flags", { skip: !cli }, () => {
  const provider = fileURLToPath(new URL("./fixtures/provider.ts", import.meta.url));
  const launch = resolveLaunch([process.execPath, cli!, "--extension", provider, "--no-extensions", "--system-prompt", "policy text", "--model", "fixture/model", "--ss-tasks-concurrency", "5"], process.execPath);
  assert.deepEqual(launch.resourceArgs, ["--extension", provider, "--no-extensions", "--system-prompt", "policy text"]);
  assert.throws(() => resolveLaunch([process.execPath, cli!, "--unknown-policy", "strict"], process.execPath), /Cannot safely inherit/);
  assert.throws(() => resolveLaunch([process.execPath, cli!, "--extension", "npm:unknown"], process.execPath), /remote package flags/);
});

for (const action of ["read", "permission-denied"] as const) {
  test(`native Pi with --agent-dir keeps its profile and permissions: ${action}`, { skip: !cli, timeout: 30_000 }, async t => {
    const directory = dirname(cli!), dist = basename(directory) === "bundle" ? dirname(directory) : directory;
    const { version } = JSON.parse(readFileSync(join(dist,"..","package.json"),"utf8"));
    const [major, minor] = String(version).split(".").map(Number);
    if (major === 1 && minor < 8) { t.skip("Pi before 1.8 does not support --agent-dir"); return; }
    const root = mkdtempSync(join(tmpdir(), "ss-agent-dir-pi-"));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
    const profile = join(root, "perfil de prueba"), decoy = join(root, "perfil anterior"), cwd = join(root, "project");
    const home = join(root, "home"), app = join(home, "app"), local = join(home, "local");
    for (const dir of [profile, decoy, cwd, app, local]) mkdirSync(dir, { recursive: true });
    const provider = fileURLToPath(new URL("./fixtures/provider.ts", import.meta.url));
    const extension = fileURLToPath(new URL("../index.ts", import.meta.url));
    // Only the selected profile registers this model; neither CLI nor the other profile supplies it.
    writeFileSync(join(profile,"settings.json"),JSON.stringify({ extensions: [provider] }));
    const source = "SS_FIXTURE_SELECTED_PROFILE\n";
    writeFileSync(join(cwd,"source.txt"),source);
    const child = exec(process.execPath, [cli!, "--agent-dir", relative(cwd,profile), "--offline", "--mode", "json",
      "--no-session", "--no-mcp", "--no-approve", "--no-skills", "--no-prompt-templates", "--no-context-files",
      "--extension", extension, "--tools", "read,ss_tasks_delegate", "--model", "ss-fixture/deterministic",
      "--thinking", "off", "Resolve the fixture assignment"], {
      cwd, timeout: 25_000, maxBuffer: 2 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: root, ...(process.platform === "win32" ? {
        SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, USERPROFILE: home, APPDATA: app, LOCALAPPDATA: local, TEMP: root, TMP: root,
      } : {}), PI_CODING_AGENT_DIR: decoy, PI_OFFLINE: "1", NO_UPDATE_NOTIFIER: "1", SS_FIXTURE_ACTION: action },
    });
    child.child.stdin?.end();
    const { stdout, stderr } = await child;
    assert.doesNotMatch(stderr, /Failed to load extension|Extension error/);
    const events = stdout.trim().split("\n").map(line => JSON.parse(line));
    const admit = events.filter(e => e.type === "tool_execution_end" && e.toolName === "ss_tasks_delegate");
    assert.equal(admit.length,1);
    assert.equal(admit[0].isError,false,JSON.stringify(admit[0].result));
    const delivery = events.filter(e => e.type === "entry_appended" && e.entry?.customType === "stela-subagent-result");
    assert.equal(delivery.length,1);
    assert.equal(delivery[0].entry.details.taskId,admit[0].result.details.taskId);
    const body = String(delivery[0].entry.content);
    if (action === "read") {
      assert.equal(delivery[0].entry.details.state,"completed",body);
      assert.ok(body.includes(source.trim()));
    } else {
      assert.equal(delivery[0].entry.details.state,"failed",body);
      assert.doesNotMatch(body,/SS_FIXTURE_SELECTED_PROFILE/u);
    }
    assert.deepEqual(readdirSync(cwd),["source.txt"]);
    assert.equal(readFileSync(join(cwd,"source.txt"),"utf8"),source);
    assert.deepEqual(readdirSync(decoy),[]);
  });
}
