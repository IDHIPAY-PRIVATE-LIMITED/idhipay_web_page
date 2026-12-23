// Easebuzz Autocollect: UPI AutoPay mandates. https://docs.easebuzz.in/docs/8-autocollect-recurring-payment
import { createHash, randomBytes } from 'node:crypto';
import { Problem } from './http.mjs';
import { env } from './store.mjs';

const HOSTS = {
  live: { api: 'https://api.easebuzz.in/autocollect', pay: 'https://pay.easebuzz.in/pay/' },
  test: { api: 'https://sandboxapi.easebuzz.in/autocollect', pay: 'https://testpay.easebuzz.in/pay/' },
};
const PREFIX = 'IDH-';
const ID = /^IDH-\d{6}-[A-Z2-7]{12}$/;

// 'missing' until EASEBUZZ_KEY and EASEBUZZ_SALT are set. Real money only when EASEBUZZ_MODE says "live".
export const mode = () => {
  if (!env('EASEBUZZ_KEY') || !env('EASEBUZZ_SALT')) return 'missing';
  return env('EASEBUZZ_MODE').toLowerCase() === 'live' ? 'live' : 'test';
};
export const isOurId = id => typeof id === 'string' && ID.test(id);
export const newTransactionId = today => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return `${PREFIX}${today.replaceAll('-', '').slice(2)}-${Array.from(randomBytes(12), b => letters[b % 32]).join('')}`;
};

async function call(method, path, hashParts, { query, body } = {}) {
  if (mode() === 'missing') throw new Problem(503, 'easebuzz_missing', 'Easebuzz is not connected yet.');
  const key = env('EASEBUZZ_KEY');
  const search = query ? `?${new URLSearchParams({ key, ...query })}` : '';
  let res;
  try {
    res = await fetch(`${HOSTS[mode()].api}${path}${search}`, {
      method,
      headers: {
        accept: 'application/json',
        authorization: createHash('sha512').update([key, ...hashParts, env('EASEBUZZ_SALT')].join('|')).digest('hex'),
        'x-eb-merchant-key': key,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify({ key, ...body }) }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Problem(504, 'easebuzz_timeout', 'Easebuzz did not answer in time. Check the AutoPay list before you try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.success === false) {
    const said = [data?.message, data?.error?.message, data?.error?.description, data?.error_desc, data?.detail, data?.error, data?.description]
      .find(v => typeof v === 'string' && v.trim());
    console.error('easebuzz', method, path, res.status, data?.request_id || '', said || '');
    const problem = new Problem(502, 'easebuzz', said ? `Easebuzz said: ${said.slice(0, 200)}` : `Easebuzz could not do this (error ${res.status}).`);
    problem.http = res.status;
    throw problem;
  }
  return data;
}

/* One word for each Easebuzz status, for people. */
const WORDS = {
  active: ['authorized', 'success'],
  waiting: ['requested', 'initiated', 'in_process'],
  not_approved: ['failed', 'failure', 'rejected', 'bounced', 'dropped', 'expired', 'user_cancelled'],
  stopped: ['cancelling', 'cancelled', 'revoking', 'revoked'],
  paused: ['paused'],
  finished: ['completed'],
};
export const statusWord = raw => Object.keys(WORDS).find(w => WORDS[w].includes(String(raw).toLowerCase())) || 'unknown';

const summary = m => ({
  id: m.transaction_id,
  business: m.udf1 || '',
  plan: m.udf2 || '',
  by: m.udf3 || '',
  byId: m.udf6 || '',
  merchantId: m.udf4 || '',
  phone: String(m.customer_phone || '').replace(/^\+91-?/, ''), // Easebuzz masks it
  amount: Number(m.amount) || 0,
  status: statusWord(m.status),
  created: String(m.created_at || '').slice(0, 10),
  payments: Number(m.successful_number_of_debits) || 0,
  collected: Number(m.collected_amount) || 0,
});

export async function createAutoPay({ id, amount, email, phone, dates, notes, returnUrl }) {
  const data = await call('POST', '/v1/access-key/generate/', [amount, id], {
    body: {
      transaction_id: id,
      success_url: returnUrl,
      failure_url: returnUrl,
      request_type: 'DEFAULT',
      amount,
      email,
      phone,
      start_date: dates.start,
      end_date: dates.end,
      frequency: 'as_presented',
      amount_rule: 'EXACT',
      upfront_presentment_amount: dates.upfront ? amount : 0,
      mandate_atomicity: dates.upfront, // if the first payment fails, the AutoPay is not left active
      payment_modes: ['UPIAD'],
      block_fund: false,
      ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map(n => [`udf${n}`, notes[n - 1] || ''])),
      schedules: [{
        id: '1',
        start_date: dates.firstDebit,
        frequency: 'monthly',
        debit_amount: amount,
        number_of_debits: dates.debits,
        fetch_balance: false,
        force_presentment: false,
        auto_retry_presentment: true,
      }],
    },
  });
  if (!data.access_key) throw new Problem(502, 'easebuzz', 'Easebuzz did not send a payment link. Try again.');
  return HOSTS[mode()].pay + encodeURIComponent(data.access_key);
}

export async function getAutoPay(id) {
  const { data } = await call('GET', `/v1/mandate/${id}/`, [id], { query: {} });
  return summary(data || {});
}

const MAX_PAGES = 10; // 1,000 AutoPays
export async function listAutoPays(from, to) { // newest first
  const found = [];
  const done = cut => ({ autopays: found.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map(summary), cut });
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await call('GET', '/v1/mandate/', [from, to, ''], {
      query: { created_at_start: from, created_at_end: to, mandate_type: 'UPI', pageSize: '100', current: String(page) },
    });
    found.push(...(data.results || []).filter(m => String(m.transaction_id).startsWith(PREFIX)));
    if (!data.pagination?.hasNext) return done(false);
  }
  return done(true);
}

export async function stopAutoPay(id) {
  const ask = path => call('POST', path, [id], { body: { status: 'revoke', remarks: 'StoppedByIDHIPAY' } });
  const path = `/v1/mandate/${id}/status_update`;
  try {
    // The docs show this path without the final slash, but also say that every path needs one.
    await ask(path).catch(err => ([301, 307, 308, 404, 405].includes(err.http) ? ask(`${path}/`) : Promise.reject(err)));
  } catch (err) {
    // An error or a timeout can still have worked, so look before reporting it.
    const now = await getAutoPay(id).catch(() => null);
    if (now?.status !== 'stopped') throw err;
  }
}
