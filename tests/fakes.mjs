// Stand-ins for Upstash Redis and Easebuzz. The Easebuzz one enforces the rules in its docs, written
// here separately from the real client so that a mistake there makes a test fail.
import { createHash } from 'node:crypto';

export const KEY = 'TESTKEY123', SALT = 'TESTSALT99';
const sha512 = s => createHash('sha512').update(s).digest('hex');

export function install() {
  const db = new Map(), ttl = new Map(), mandates = new Map(), calls = [];
  const state = { db, ttl, mandates, calls, fail: null, autoStatus: 'requested', stopPath: 'status_update' };

  const redis = ([cmd, key, value, ...opt]) => {
    switch (cmd) {
      case 'GET': return db.get(key) ?? null;
      case 'SET': {
        if (opt.includes('NX') && db.has(key)) return null;
        db.set(key, String(value));
        if (opt.includes('EX')) ttl.set(key, Number(opt[opt.indexOf('EX') + 1]));
        return 'OK';
      }
      case 'DEL': return db.delete(key) ? 1 : 0;
      case 'INCR': db.set(key, String(Number(db.get(key) || 0) + 1)); return Number(db.get(key));
      case 'EXPIRE': ttl.set(key, Number(value)); return 1;
      default: throw new Error(`fake redis: ${cmd}`);
    }
  };

  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const no = message => reply(400, { success: false, message });
  const daysFromToday = d => Math.round((Date.parse(d) - Date.parse(new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10))) / 864e5);
  const NOTE = /^[a-zA-Z.0-9/\\,\s_#@\-=+&]*$/;

  const easebuzz = (method, url, headers, body) => {
    if (state.fail) return state.fail();
    if (headers.get('x-eb-merchant-key') !== KEY) return no('Invalid merchant key');
    const auth = headers.get('authorization');
    const path = url.pathname.replace('/autocollect', '');
    if (method === 'POST') { if (body.key !== KEY) return no('key missing in body'); } else if (url.searchParams.get('key') !== KEY) return no('key missing in query');

    if (method === 'POST' && path === '/v1/access-key/generate/') {
      if (auth !== sha512(`${KEY}|${body.amount}|${body.transaction_id}|${SALT}`)) return no('Hash mismatch');
      if (!/^[a-zA-Z0-9_|\-/]{1,40}$/.test(body.transaction_id)) return no('transaction_id');
      if (mandates.has(body.transaction_id)) return no('Duplicate transaction_id');
      const URLS = /^https?:\/\/(?:www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b(?:[-a-zA-Z0-9()@:%_+.~#?&/=]*)$/;
      if (!state.anyUrl && (!URLS.test(body.success_url) || !URLS.test(body.failure_url))) return no('success_url / failure_url');
      if (!['DEFAULT', 'SEAMLESS'].includes(body.request_type)) return no('request_type');
      if (typeof body.amount !== 'number' || body.amount < 1 || body.amount > 25000) return no('amount');
      if (!/^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$/.test(body.email)) return no('email');
      if (!/^[2-9]\d{9}$/.test(body.phone)) return no('phone');
      if (daysFromToday(body.start_date) < 0 || body.end_date < body.start_date) return no('dates');
      if (!['onetime', 'as_presented'].includes(body.frequency)) return no('frequency for UPI');
      if (!['EXACT', 'MAX'].includes(body.amount_rule)) return no('amount_rule');
      if (body.payment_modes.join() !== 'UPIAD') return no('payment_modes');
      if (body.upfront_presentment_amount > body.amount) return no('upfront amount');
      if (body.upfront_presentment_amount > 0 && daysFromToday(body.start_date) !== 0) return no('executionTime is not valid');
      for (let n = 1; n <= 7; n++) if (typeof body[`udf${n}`] !== 'string' || body[`udf${n}`].length > 255 || !NOTE.test(body[`udf${n}`])) return no(`udf${n}`);
      if (body.schedules.length !== 1) return no('schedules');
      const s = body.schedules[0];
      if (daysFromToday(s.start_date) < 2 || Number(s.start_date.slice(8)) > 28) return no('schedule start_date');
      if (s.frequency !== 'monthly' || s.debit_amount !== body.amount || !Number.isInteger(s.number_of_debits) || s.number_of_debits < 1) return no('schedule');
      mandates.set(body.transaction_id, { ...body, status: state.autoStatus, created_at: `${body.start_date} 12:00:00`, successful_number_of_debits: 0, collected_amount: 0 });
      return reply(200, { request_id: 'REQ-1', success: true, access_key: sha512(body.transaction_id).slice(0, 64) });
    }
    if (method === 'GET' && path === '/v1/mandate/') {
      const [a, b] = ['created_at_start', 'created_at_end'].map(k => url.searchParams.get(k));
      if (auth !== sha512(`${KEY}|${a}|${b}||${SALT}`)) return no('Hash mismatch');
      if ((Date.parse(b) - Date.parse(a)) / 864e5 > 90) return no('Date range more than 90 days');
      const size = Number(url.searchParams.get('pageSize')), page = Number(url.searchParams.get('current'));
      if (!(size >= 1 && size <= 100)) return no('pageSize');
      const other = { transaction_id: 'SOMETHING-ELSE', status: 'authorized', amount: 5, created_at: `${b} 10:00:00` };
      const all = [other, ...mandates.values()].filter(m => m.created_at.slice(0, 10) >= a && m.created_at.slice(0, 10) <= b)
        .map(m => ({ ...m, customer_phone: m.phone && `+91-${m.phone.slice(0, 2)}******${m.phone.slice(-2)}` }));
      return reply(200, { request_id: 'REQ-2', results: all.slice((page - 1) * size, page * size), pagination: { hasNext: page * size < all.length } });
    }
    const m = path.match(/^\/v1\/mandate\/([^/]+)\/(.*)$/);
    if (m && ['', state.stopPath].includes(m[2])) {
      if (auth !== sha512(`${KEY}|${m[1]}|${SALT}`)) return no('Hash mismatch');
      const found = mandates.get(m[1]);
      if (!found) return reply(404, { success: false, message: 'Mandate not found' });
      if (method === 'GET' && !m[2]) return reply(200, { request_id: 'REQ-3', data: found });
      if (method === 'POST' && m[2]) {
        if (body.status !== 'revoke' || !/^[A-Za-z0-9]+$/.test(body.remarks)) return no('status or remarks');
        found.status = 'revoking';
        return reply(200, { request_id: 'REQ-4', success: true, message: 'Mandate revoke request accepted successfully.', data: found });
      }
    }
    return reply(404, { detail: 'Not found' });
  };

  const real = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input), body = init.body ? JSON.parse(init.body) : null;
    if (url.host === 'fake-redis.test') return reply(200, { result: redis(body) });
    if (/(^|\.)easebuzz\.in$/.test(url.host)) {
      calls.push({ host: url.host, method: init.method, path: url.pathname, body });
      return easebuzz(init.method, url, new Headers(init.headers), body);
    }
    return real(input, init);
  };
  Object.assign(process.env, { KV_REST_API_URL: 'https://fake-redis.test', KV_REST_API_TOKEN: 't', ADMIN_PASSWORD: 'a-long-test-password', EASEBUZZ_KEY: KEY, EASEBUZZ_SALT: SALT });
  delete process.env.EASEBUZZ_MODE;
  return state;
}
