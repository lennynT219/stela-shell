import assert from 'node:assert/strict';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { install } from '../entry.ts';

export default async function fixture(pi: ExtensionAPI) {
  const { createAssistantMessageEventStream, getCurrentTools } = await import('@earendil-works/pi-ai');
  const uid = '10000000-0000-4000-8000-000000000001';
  const config = { tenant_id: uid, client_id: uid, site_id: `example.sharepoint.com,${uid},${uid}` };
  const root = 'https://example.sharepoint.com/sites/demo';
  const text = 'El acta fue aprobada el jueves.';
  const file = { name: 'Informe.txt', id: 'doc', file: {}, size: Buffer.byteLength(text), webUrl: `${root}/Docs/Informe.txt`, parentReference: { driveId: 'docs' } };
  let logins = 0;
  install(pi, { config: async () => config,
    async signIn(_c, _open, _signal, _request, indexed) {
      assert.equal(++logins, 1); assert.ok(indexed);
      return { token: 'fake-credential', indexed: true, expiresAt: Date.now() + 60000 };
    },
    async request(raw) {
      const url = new URL(String(raw));
      assert.equal(url.origin, 'https://graph.microsoft.com');
      if (url.pathname.endsWith('/query')) return Response.json({ value: [{ hitsContainers: [{ hits: [{ resource: file }] }] }] });
      if (url.pathname.endsWith('/drives')) return Response.json({ value: [{ id: 'docs', name: 'Docs' }] });
      if (url.pathname.endsWith('/content')) return new Response(text);
      if (url.pathname.endsWith('/items/doc')) return Response.json(file);
      if (url.pathname.endsWith(config.site_id)) return Response.json({ id: config.site_id, webUrl: root });
      return assert.fail('Unexpected endpoint');
    } });
  pi.registerProvider('pilot-local', { api: 'pilot-test-api', baseUrl: 'http://127.0.0.1:1/unused', apiKey: 'fixture',
    models: [{ id: 'fixture', name: 'Fixture', input: ['text'], reasoning: false, contextWindow: 32000, maxTokens: 1000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, ctx) {
      const stream = createAssistantMessageEventStream();
      const last = ctx.messages.at(-1)!;
      const turns = ctx.messages.filter(m => m.role === 'user').length;
      assert.deepEqual(getCurrentTools(ctx.messages).map(t => t.name).sort(), ['ss_sharepoint_read', 'ss_sharepoint_search']);
      const tool = (name: string, args: object) => ({ type: 'toolCall', name, id: `t-${turns}-${name}`, arguments: args });
      let block;
      if (last.role === 'user') block = tool('ss_sharepoint_search', { query: 'Informe', mode: 'filename' });
      else {
        assert.equal(last.role, 'toolResult'); assert.equal(last.isError, false);
        const data = JSON.parse(last.content[0].type === 'text' ? last.content[0].text : '');
        if (last.toolName === 'ss_sharepoint_search') block = tool('ss_sharepoint_read', { ref: data.files[0].ref });
        else {
          assert.equal(data.excerpt, text);
          block = { type: 'text', text: `${turns}. **${data.excerpt}** [Fuente](${data.url})\n<img src=x onerror=alert(1)>\u2028https://example.org` };
        }
      }
      const reason = block.type === 'toolCall' ? 'toolUse' : 'stop';
      const message = { role: 'assistant', content: [{ type: 'thinking', thinking: 'private-thinking' }, block],
        api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: reason,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      queueMicrotask(() => { stream.push({ type: 'start', partial: message } as never); stream.push({ type: 'done', reason, message } as never); stream.end(); });
      return stream;
    } });
}
