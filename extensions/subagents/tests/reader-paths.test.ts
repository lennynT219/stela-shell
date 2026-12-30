import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { registerSubagents } from "../index.ts";
import { CHILD_MARKER, CHILD_SCOPE, makeScope, pathInScope } from "../runner.ts";

test("helper references and calls require the same unambiguous first spelling", t => {
  const cwd = mkdtempSync(join(tmpdir(), "ss-reader-"));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  for (const file of ["sample", "@sample", "two words", "two\u00a0words", "~"]) writeFileSync(join(cwd, file), file);
  const plain = makeScope(["sample", "two words"], cwd, ["read"]);
  const literal = makeScope(["./@sample"], cwd, ["read"]);
  assert.equal(literal.roots[0].path, realpathSync(join(cwd, "@sample")));
  for (const name of ["./@sample", join(cwd, "@sample")]) {
    assert.equal(pathInScope(name, cwd, plain), false);
    assert.equal(pathInScope(name, cwd, literal), true);
  }
  assert.equal(pathInScope("sample", cwd, literal), false);
  assert.equal(pathInScope("two words", cwd, plain), true);
  const directory = makeScope(["."], cwd, ["ls"]);
  for (const name of ["", "@sample", "~", "~/sample", "file:///sample", "two\u00a0words", "two\u202fwords"]) {
    assert.throws(() => makeScope([name], cwd, ["read"]), /explicit filesystem path/);
    assert.equal(pathInScope(name, cwd, directory), false);
  }
  const hooks = new Map();
  registerSubagents({on: (name: string, fn: unknown) => hooks.set(name, fn), appendEntry() {},
    getAllTools: () => [{name:"ls", sourceInfo:{source:"builtin", path:"builtin:ls"}}]} as never,
    {env:{[CHILD_MARKER]:"1", [CHILD_SCOPE]:JSON.stringify(directory)}});
  const call = (input: object) => hooks.get("tool_call")({toolName:"ls",input}, {cwd});
  assert.equal(call({path:"."}), undefined);
  assert.equal(call({}).block, true);
});
