import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const cli=process.env.SS_TEST_PI_CLI;
test('Pi TUI: a single colored Git row in the open panel; no notice or repo setup elsewhere', {skip:!cli||process.platform!=='linux',timeout:45000}, async()=>{
  const {stdout}=await promisify(execFile)('python3',['-B',fileURLToPath(new URL('./fixtures/git-summary-tui.py',import.meta.url)),process.execPath,cli!],{timeout:40000});
  assert.match(stdout,/Git rail verified/);
});
