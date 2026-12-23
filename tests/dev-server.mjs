// The AutoPay pages on this computer, with a pretend Easebuzz and storage: node tests/dev-server.mjs
// Admin password: a-long-test-password. POST /pretend { status } decides what the merchant does.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { install } from './fakes.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fake = install();
fake.anyUrl = true; // Easebuzz refuses localhost as a return address, the pretend one should not
const api = Object.fromEntries(await Promise.all(['admin', 'team', 'autopay-return'].map(async n => [n, (await import(`../api/${n}.mjs`)).default])));
const { headers: rules } = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const body = await new Promise(done => { const parts = []; req.on('data', p => parts.push(p)).on('end', () => done(Buffer.concat(parts))); });
  if (url.pathname === '/pretend') {
    const { status, env, reset } = JSON.parse(body);
    if (reset) { fake.db.clear(); fake.mandates.clear(); }
    if (status) for (const m of [...fake.mandates.values()].slice(-1)) m.status = status;
    if (env) for (const [k, v] of Object.entries(env)) v === null ? delete process.env[k] : (process.env[k] = v);
    return res.end(JSON.stringify([...fake.mandates.values()]));
  }
  const name = url.pathname.match(/^\/api\/([a-z-]+)$/)?.[1];
  if (api[name]) {
    const out = await api[name].fetch(new Request(url, { method: req.method, headers: req.headers, ...(req.method === 'POST' && { body }) }));
    res.writeHead(out.status, Object.fromEntries(out.headers));
    return res.end(Buffer.from(await out.arrayBuffer()));
  }
  const path = normalize(url.pathname === '/' ? '/index' : url.pathname);
  for (const file of [path, `${path}.html`]) {
    const data = await readFile(join(root, file)).catch(() => null);
    if (!data) continue;
    const extra = rules.filter(r => r.source === url.pathname).flatMap(r => r.headers.map(h => [h.key, h.value]));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', ...Object.fromEntries(extra) });
    return res.end(data);
  }
  res.writeHead(404).end('Not found');
}).listen(Number(process.env.PORT) || 3000, () => console.log(`http://localhost:${process.env.PORT || 3000}/autopay-admin`));
