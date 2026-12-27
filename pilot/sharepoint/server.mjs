import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { startPi } from './pi.mjs';

export async function serve(pi) {
  const assets = new Map();
  for (const [url, path, type] of [
    ['/', './index.html', 'text/html; charset=utf-8'], ['/chat.css', './chat.css', 'text/css'],
    ['/chat.js', './chat.js', 'text/javascript'], ['/stela.svg', '../../media/images/stela-luz-de-sonda.svg', 'image/svg+xml'],
  ]) assets.set(url, { type, bytes: await readFile(new URL(path, import.meta.url)) });
  const key = () => randomBytes(32).toString('base64url');
  let launch = key(), session, host;
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 15000 }, async (req, res) => {
    const json = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.headers.host !== host) return json(403, {});
    const asset = assets.get(req.url);
    if (req.method === 'GET' && asset) {
      res.writeHead(200, { 'Content-Type': asset.type }); res.end(asset.bytes); return;
    }
    if (req.method !== 'POST' || req.url !== '/api' || req.headers.origin !== `http://${host}` ||
        req.headers['content-type'] !== 'application/json') return json(403, {});
    const token = req.headers.authorization;
    const first = !!launch && token === `Bearer ${launch}`;
    if (!first && (!session || token !== `Bearer ${session}`)) return json(403, {});
    let data;
    try {
      let size = 0; const parts = [];
      for await (const part of req) {
        size += part.length;
        if (size > 32768) return json(413, {});
        parts.push(part);
      }
      data = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (!data || typeof data.action !== 'string' || Array.isArray(data)) return json(400, {});
    } catch { return json(400, {}); }
    if (first) {
      if (data.action !== 'open' || !launch) return json(403, {});
      launch = undefined; session = key();
      return json(200, { session });
    }
    if (!session || token !== `Bearer ${session}`) return json(403, {});
    if (data.action === 'close') {
      session = undefined;
      json(200, { closed: true });
      close(); return;
    }
    if (!['state', 'ask', 'connect', 'reply', 'cancel'].includes(data.action)) return json(400, {});
    try { json(200, await pi.request(data)); }
    catch { json(500, { error: 'No se pudo completar la solicitud.' }); }
  });
  const close = () => { session = launch = undefined; pi.stop(); server.close(); };
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  host = `127.0.0.1:${server.address().port}`;
  return { url: `http://${host}/#${launch}`, close };
}

if (import.meta.main) {
  let pi;
  try {
    pi = await startPi();
    const chat = await serve(pi);
    console.log(`Stela · SharePoint\nAbre este enlace privado una sola vez en este equipo:\n${chat.url}\nCierra el chat o pulsa Ctrl+C para terminar.`);
    process.once('SIGINT', chat.close); process.once('SIGTERM', chat.close);
  } catch (error) {
    pi?.stop();
    console.error(error.code ? 'No se pudo abrir el piloto. Revisa SS_PI_CLI, el perfil y los archivos del piloto.' : error.message);
    process.exitCode = 1;
  }
}
