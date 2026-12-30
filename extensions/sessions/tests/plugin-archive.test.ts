import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { archiveLimit, hostTarget, pack, readArchive, unpack } from "../../plugins/archive.ts";
import { catalogLimit, listing, matches, newer, readCatalog } from "../../plugins/catalog.ts";
import { inspect } from "../../plugins/package.ts";

const cli = fileURLToPath(new URL("../../../packaging/pack-plugin.mjs", import.meta.url));
const sha = (b: Buffer) => createHash("sha256").update(b).digest();
const json = (x: unknown) => Buffer.from(JSON.stringify(x));
const manifest = { api: 1, id: "demo", version: "1.0.0", publisher: "Synthetic", command: "ss-demo", tools: [], entry: "demo.mjs", files: ["app-bin"] };
const target = `${process.platform}-${process.arch}`;
const script = Buffer.from("import{writeFileSync}from'node:fs';writeFileSync('executed','not allowed');");
const binary = Buffer.from([0, 255, 10, 34, 0, 110]);

// Independent encoder for well-checksummed malformed inputs and a golden packer output.
function frame(bytes: Buffer) {
  const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}
function container(frames: Buffer[], machine = target) {
  const body = Buffer.concat([Buffer.from(machine + "\n"), ...frames]);
  return Buffer.concat([Buffer.from("SSPLUGIN/1\n"), sha(body), body]);
}
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ss-archive-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "carpeta á"), file = join(root, "demo.ssplugin");
  mkdirSync(dir);
  writeFileSync(join(dir, "stela-plugin.json"), json(manifest));
  writeFileSync(join(dir, "demo.mjs"), script);
  writeFileSync(join(dir, "app-bin"), binary);
  writeFileSync(join(dir, "private.sqlite"), "NOT FOR EXPORT");
  writeFileSync(join(dir, "settings.json"), "NOT FOR EXPORT");
  const run = (to: string) => spawnSync(process.execPath, ["--experimental-strip-types", cli, dir, to], {
    encoding: "utf8", cwd: root, env: { HOME: root, PI_CODING_AGENT_DIR: root, ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}) },
  });
  return { root, dir, file, run };
}

test("plugin archive: the standalone CLI exports exactly API 1 bytes, never runs code or replaces a destination", t => {
  const { root, dir, file, run } = fixture(t);
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  const bytes = readFileSync(file);
  assert.deepEqual(bytes, container([frame(json(manifest)), frame(script), frame(binary)]));
  assert.equal(bytes.includes("NOT FOR EXPORT"), false);
  const expected = inspect(dir);
  assert.deepEqual(pack(expected), bytes);
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(receipt, { path: file, files: ["stela-plugin.json", "demo.mjs", "app-bin"],
    listing: { api: 1, id: "demo", publisher: "Synthetic", version: "1.0.0", command: "ss-demo", target, tools: [], sha256: sha(bytes).toString("hex") } });
  for (const path of [file, file + "s"]) {
    if (path !== file) writeFileSync(path, bytes);
    const released = readArchive(path);
    assert.deepEqual(released.pkg.files, expected.files);
    assert.equal(released.pkg.digest, expected.digest);
    assert.equal(released.target, target);
  }
  writeFileSync(join(dir, "demo.mjs"), "changed");
  assert.equal(run(file).status, 1); assert.deepEqual(readFileSync(file), bytes);
  assert.equal(run(join(root, "wrong.ssplugins")).status, 1);
  assert.deepEqual(readdirSync(root).sort(), ["carpeta á", "demo.ssplugin", "demo.ssplugins"]);
  assert.equal(existsSync(join(dir, "executed")), false);
  if (process.platform !== "win32") {
    const link = join(root, "linked.ssplugin"); symlinkSync(file, link);
    assert.throws(() => readArchive(link));
  }
});

test("plugin archive: reject truncation, tampering, wrong ABI, oversized frames, undeclared bytes and unsafe names, even when resealed", t => {
  const { dir, file } = fixture(t);
  assert.equal(archiveLimit, 11 + 32 + 33 + 14 * 4 + 65536 + 67108864);
  const frames = [frame(json(manifest)), frame(script), frame(binary)];
  const bytes = container(frames);
  assert.equal(hostTarget, target);
  const altered = Buffer.from(bytes); altered[altered.length - 1] ^= 1;
  for (const data of [Buffer.alloc(0), bytes.subarray(0, -1), Buffer.concat([bytes, binary]), altered,
    container(frames, "other-arch"), container([...frames, frame(binary)]), container(frames.slice(0, -1)),
    container([frames[0], Buffer.alloc(4, 255)]), container([frame(Buffer.alloc(65537, 32))]),
    container([frame(Buffer.from([255, 255]))]), container([frames[0], frame(Buffer.alloc(0)), frames[2]])]) {
    assert.throws(() => unpack(data, file));
  }
  for (const patch of [{ api: 2 }, { id: "plugins" }, { entry: "../test" }, { entry: "\\target" }, { files: ["nul.txt"] },
    { files: ["STELA-PLUGIN.json"] }, { files: ["Demo.mjs"] }, { files: ["/etc/passwd"] }, { files: ["bad\u0000"] },
    { files: Array.from({ length: 13 }, (_, i) => `x${i}`) }, { publisher: "X\u001b[0m" }, { install: "npm run install" }, { official: true }]) {
    const descriptor = json({ ...manifest, ...patch });
    assert.throws(() => unpack(container([frame(descriptor), ...frames.slice(1)]), file));
    writeFileSync(join(dir, "stela-plugin.json"), descriptor);
    assert.throws(() => inspect(dir));
  }
  for (const version of ["01.0.0", "1.0.0-rc..1"]) {
    const descriptor = json({ ...manifest, version });
    writeFileSync(join(dir, "stela-plugin.json"), descriptor);
    assert.throws(() => pack(inspect(dir)), /Versión/u);
    assert.throws(() => unpack(container([frame(descriptor), ...frames.slice(1)]), file), /Versión/u);
  }
  assert.equal(existsSync(file), false);
});

test("plugin catalog: bounded, declarative, one current release per ID and target; authenticating fields are not accepted", t => {
  const { dir } = fixture(t), pkg = inspect(dir);
  const entry = { ...listing(pkg.spec), channel: "official", url: "https://github.com/fixture/demo/releases/download/v1/demo.ssplugin", sha256: sha(pack(pkg)).toString("hex") };
  const catalog = (...entries: unknown[]) => json({ catalog: 1, entries });
  const [first, incompatible] = readCatalog(catalog(entry, { ...entry, api: 2, target: "other-arch" }));
  matches(first, pkg.spec);
  assert.throws(() => matches(incompatible, pkg.spec));
  assert.equal(catalogLimit, 524288);
  for (const bytes of [json({ catalog: 2, entries: [] }), catalog(entry, entry), Buffer.alloc(524289),
    catalog(...Array.from({ length: 257 }, (_, i) => ({ ...entry, id: `demo${i}`, command: `ss-demo${i}` })))]) {
    assert.throws(() => readCatalog(bytes));
  }
  for (const patch of [{ verified: true }, { version: "01.2.0" }, { channel: "trusted" }, { publisher: "A\nB" }, { summary: "a\u202eb" }, { sha256: "0" },
    { command: "ss-sessions" }, { tools: [{ name: "ss_other_read", mode: "review" }] }, { url: "https://example.invalid/bundle.ssplugin" }]) {
    assert.throws(() => readCatalog(catalog({ ...entry, ...patch })));
  }
});

test("plugin updates: precedence uses complete numbers and ordered prereleases, not string order or floating point", () => {
  const ordered = ["0.9.10", "1.0.0-alpha", "1.0.0-alpha.2", "1.0.0-alpha.10", "1.0.0-beta", "1.0.0", "1.9.9", "1.10.0", "9007199254740992.0.0", "9007199254740993.0.0"];
  for (const [i, a] of ordered.entries()) for (const [j, b] of ordered.entries()) assert.equal(newer(a, b), i > j, `${a} vs ${b}`);
  for (const ambiguous of ["2.01.0", "2.0.0-1..1", "2.0.0-01", "2.0.0+build", "v2"]) assert.equal(newer(ambiguous, "1.0.0"), false);
});

const pi = process.env.SS_TEST_PI_CLI ?? process.env.STELA_TEST_PI_CLI;
test("plugin archive: offline Pi TUI, local updates, withdrawal, reactivation, transfer cancellation and narrow release review", {
  skip: process.platform !== "linux" || !pi, timeout: 90_000,
}, () => {
  const scenario = fileURLToPath(new URL("./fixtures/plugin-distribution-tui.py", import.meta.url));
  const run = spawnSync("python3", ["-B", scenario, process.execPath, pi!], { encoding: "utf8", timeout: 80_000 });
  assert.ifError(run.error); assert.equal(run.status, 0, run.stdout + run.stderr);
});
