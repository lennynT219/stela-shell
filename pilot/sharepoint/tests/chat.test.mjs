import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '../server.mjs';
import { startPi } from '../pi.mjs';

export async function demo() {
  const dir = await mkdtemp(join(tmpdir(), 'stela-pilot-'));
  const env = { HOME: dir, USERPROFILE: dir, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    TEMP: dir, TMP: dir, PI_SKIP_VERSION_CHECK: '1' };
  const pi = await startPi({ cli: process.env.SS_TEST_PI_CLI, cwd: dir, profile: dir, env,
    entry: join(import.meta.dirname, 'fixture.ts'), model: 'pilot-local/fixture' });
  const server = await serve(pi);
  return { url: server.url, async close() { server.close(); await rm(dir, { recursive: true, force: true, maxRetries: 4 }); } };
}

if (import.meta.main) test('Browser JSON → Pi RPC → SharePoint tools: consent, one-use link, two questions, no arbitrary RPC', { timeout: 40000 }, async t => {
  const server = await demo(); t.after(server.close);
  const { origin, hash } = new URL(server.url);
  const post = (body, key, from = origin) => fetch(`${origin}/api`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: from, Authorization: `Bearer ${key}` } });
  assert.equal((await post({ action: 'open' }, hash.slice(1), 'https://example.org')).status, 403);
  const landing = await fetch(origin);
  assert.match(landing.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.ok(!(await landing.text()).includes(hash.slice(1)));
  const { session } = await (await post({ action: 'open' }, hash.slice(1))).json(); assert.ok(session);
  assert.equal((await post({ action: 'open' }, hash.slice(1))).status, 403);
  assert.equal((await post({ action: 'ask', message: 'Hola' }, 'wrong')).status, 403);
  assert.equal((await post({ action: 'bash', command: 'echo no' }, session)).status, 400);
  const call = async body => (await post(body, session)).json();
  const ask = message => call({ action: 'ask', message });
  assert.equal((await ask('antes')).connected, false);
  for (const confirmed of [false, true]) {
    const menu = (await call({ action: 'connect' })).dialog;
    const choice = menu.choices.find(label => label.endsWith('Search'));
    assert.ok(choice);
    assert.ok((await call({ action: 'reply', key: 'wrong', choice })).error);
    const consent = (await call({ action: 'reply', key: menu.key, choice })).dialog;
    assert.match(consent.message, /Files.Read.All.*pilot-local/);
    const result = await call({ action: 'reply', key: consent.key, confirmed });
    assert.equal(result.connected, confirmed, JSON.stringify(result));
  }
  for (const input of ['/ss-sharepoint', ' !echo hola', '@file', ' ', 'x'.repeat(4001)]) assert.ok((await ask(input)).error);
  for (const n of [1, 2]) {
    const data = await ask('Busca el informe\ny dime cuándo se aprobó.');
    assert.ok(data.answer?.startsWith(`${n}. **El acta fue aprobada el jueves.`), JSON.stringify(data));
    assert.ok(data.answer.includes('\u2028'));
    assert.deepEqual(data.sources, ['https://example.sharepoint.com/sites/demo/Docs/Informe.txt']);
    assert.doesNotMatch(JSON.stringify(data), /private-thinking|fake-credential|toolResult/);
  }
  assert.equal((await call({ action: 'close' })).closed, true);
});
