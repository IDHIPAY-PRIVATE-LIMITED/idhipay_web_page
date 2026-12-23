export class Problem extends Error {
  constructor(status, code, message, extra) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
});

export const hostOf = request => request.headers.get('x-forwarded-host') || request.headers.get('host') || new URL(request.url).host;

// Only our own pages may post here: same origin, JSON body, small size.
async function readBody(request) {
  let origin = null;
  try { origin = new URL(request.headers.get('origin')).host; } catch { /* missing or bad header */ }
  if (origin !== hostOf(request)) throw new Problem(403, 'origin', 'This request did not come from the IDHIPAY website.');
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) throw new Problem(415, 'type', 'Send JSON.');
  const text = await request.text();
  if (text.length > 20000) throw new Problem(413, 'size', 'That is too much data.');
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* falls through */ }
  throw new Problem(400, 'json', 'That request could not be read.');
}

/* One function per area. POST { action, ... } runs actions[action](body, request); GET runs get(request). */
export const serve = (actions, get) => async request => {
  try {
    if (request.method === 'GET' && get) return await get(request);
    if (request.method !== 'POST') throw new Problem(405, 'method', 'Not allowed.');
    const body = await readBody(request);
    const run = Object.hasOwn(actions, String(body.action)) ? actions[body.action] : null;
    if (!run) throw new Problem(404, 'action', 'Unknown action.');
    return await run(body, request);
  } catch (err) {
    if (err instanceof Problem) return json({ error: err.code, message: err.message, ...err.extra }, err.status);
    console.error('autopay', err.message);
    return json({ error: 'server', message: 'Something went wrong on our side. Try again in a minute.' }, 500);
  }
};
