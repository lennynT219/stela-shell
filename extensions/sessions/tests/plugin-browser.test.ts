import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('plugin browser: filter, resize, return to selection and recover from missing origin in Pi', {
  skip: process.platform !== 'linux' || !process.env.SS_TEST_PI_CLI, timeout: 30_000,
}, () => {
  const fixture = fileURLToPath(new URL('./fixtures/plugin-browser.py', import.meta.url));
  const run = spawnSync('python3', ['-B', fixture, process.execPath, process.env.SS_TEST_PI_CLI!], { encoding: 'utf8', timeout: 28_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
