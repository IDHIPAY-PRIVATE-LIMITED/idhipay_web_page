import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { install, KEY, SALT } from './fakes.mjs';
import { autopayDates, todayIST } from '../autopay-app/dates.mjs';

let fake = install();
const adminApi = (await import('../api/admin.mjs')).default;
const teamApi = (await import('../api/team.mjs')).default;
const returnApi = (await import('../api/autopay-return.mjs')).default;
beforeEach(() => { fake = install(); });

const HOST = 'www.idhipay.com';
const post = async (api, body, { cookie = '', origin = `https://${HOST}`, type = 'application/json', ip = '1.1.1.1' } = {}) => {
  const res = await api.fetch(new Request(`https://${HOST}/api/x`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { host: HOST, 'content-type': type, 'x-real-ip': ip, ...(origin && { origin }), ...(cookie && { cookie }) },
  }));
  return { status: res.status, body: await res.json(), cookie: (res.headers.get('set-cookie') || '').split(';')[0], setCookie: res.headers.get('set-cookie') || '' };
};
const asAdmin = async () => (await post(adminApi, { action: 'login', password: 'a-long-test-password' })).cookie;
const PLANS = [{ id: 'soundbox', name: 'Sound box rental', amount: '125', active: true }, { id: 'subscription', name: 'Subscription', amount: '147.50', active: true }];
const setup = async (rules = { firstPayment: 'next', day: 0, months: 12 }) => {
  const admin = await asAdmin();
  assert.equal((await post(adminApi, { action: 'save', plans: PLANS, rules }, { cookie: admin })).status, 200);
  const added = (await post(adminApi, { action: 'add-person', name: 'Rahul Das', phone: '9876543210' }, { cookie: admin })).body;
  const team = (await post(teamApi, { action: 'login', phone: '9876543210', pin: added.pin })).cookie;
  return { admin, team, added };
};
const dates = (rules = {}) => autopayDates(todayIST(), { firstPayment: 'next', day: 0, months: 12, ...rules });
const SHOP = { action: 'create', business: "Anand's Kirana Store", phone: '9811122233', planId: 'soundbox', amount: 12500, dates: dates() };

/* ---------- dates ---------- */
test('dates: same date every month, from next month', () => {
  const d = autopayDates('2026-12-23', { firstPayment: 'next', day: 0, months: 12 });
  assert.deepEqual(d, { start: '2026-12-23', upfront: false, firstDebit: '2027-01-23', debits: 12, lastDebit: '2027-12-23', end: '2028-01-02' });
});
test('dates: first payment now leaves one monthly debit fewer', () => {
  const d = autopayDates('2026-12-23', { firstPayment: 'now', day: 10, months: 12 });
  assert.equal(d.upfront, true); assert.equal(d.debits, 11); assert.equal(d.firstDebit, '2027-01-10'); assert.equal(d.lastDebit, '2027-11-10');
  assert.equal(autopayDates('2026-12-23', { firstPayment: 'now', day: 5, months: 12 }).firstDebit, '2027-02-05', 'never twice within 15 days');
});
test('dates: every day of three years keeps Easebuzz rules', () => {
  for (let t = Date.parse('2026-01-01'); t < Date.parse('2029-01-01'); t += 864e5) {
    const today = new Date(t).toISOString().slice(0, 10);
    for (const day of [0, 1, 2, 15, 28]) for (const firstPayment of ['now', 'next']) {
      const d = autopayDates(today, { firstPayment, day, months: 12 });
      const gap = (Date.parse(d.firstDebit) - t) / 864e5;
      assert.ok(gap >= (firstPayment === 'now' ? 15 : 5) && gap <= 62, `${today} ${firstPayment} ${day}: ${gap}`);
      assert.ok(Number(d.firstDebit.slice(8)) <= 28 && (!day || Number(d.firstDebit.slice(8)) === day));
      const [y1, m1] = d.firstDebit.split('-').map(Number), [y2, m2] = d.lastDebit.split('-').map(Number);
      assert.equal((y2 - y1) * 12 + (m2 - m1) + 1, d.debits);
      assert.ok(d.end > d.lastDebit);
    }
  }
});

/* ---------- sign-in ---------- */
test('admin: wrong password, then a limit, and the cookie is locked down', async () => {
  assert.equal((await post(adminApi, { action: 'login', password: 'nope' })).status, 401);
  const ok = await post(adminApi, { action: 'login', password: 'a-long-test-password' });
  assert.match(ok.setCookie, /^idh_admin=[\w-]{43}; Path=\/api; Max-Age=28800; HttpOnly; Secure; SameSite=Strict$/);
  for (let i = 0; i < 5; i++) assert.equal((await post(adminApi, { action: 'login', password: 'x' }, { ip: '9.9.9.9' })).status, 401);
  assert.equal((await post(adminApi, { action: 'login', password: 'a-long-test-password' }, { ip: '9.9.9.9' })).status, 429);
});
test('admin: every action needs a sign-in, and a new password ends old sign-ins', async () => {
  for (const action of ['state', 'save', 'add-person', 'new-pin', 'set-person', 'remove-person', 'list', 'stop']) {
    assert.equal((await post(adminApi, { action })).status, 401, action);
    assert.equal((await post(adminApi, { action }, { cookie: `idh_admin=${'A'.repeat(43)}` })).status, 401, action);
  }
  const cookie = await asAdmin();
  assert.equal((await post(adminApi, { action: 'state' }, { cookie })).status, 200);
  process.env.ADMIN_PASSWORD = 'another-long-password';
  assert.equal((await post(adminApi, { action: 'state' }, { cookie })).status, 401);
});
test('a team sign-in cannot open the admin panel', async () => {
  const { team } = await setup();
  assert.equal((await post(adminApi, { action: 'state' }, { cookie: team.replace('idh_team', 'idh_admin') })).status, 401);
});
test('nothing opens with a short or missing admin password, or without storage', async () => {
  const ready = async () => (await adminApi.fetch(new Request(`https://${HOST}/api/admin`))).json();
  process.env.ADMIN_PASSWORD = 'short';
  assert.deepEqual(await ready(), { store: true, password: 'short' });
  assert.equal((await post(adminApi, { action: 'login', password: 'short' })).status, 503);
  delete process.env.ADMIN_PASSWORD;
  assert.equal((await post(adminApi, { action: 'login', password: '' })).status, 503);
  delete process.env.KV_REST_API_URL;
  assert.equal((await post(teamApi, { action: 'login', phone: '9876543210', pin: '123456' })).status, 503);
  assert.deepEqual(await ready(), { store: false, password: 'missing' });
});
test('other websites cannot post here', async () => {
  for (const origin of ['https://evil.example', 'https://idhipay.com.evil.example', null, 'null'])
    assert.equal((await post(adminApi, { action: 'login', password: 'a-long-test-password' }, { origin })).status, 403, String(origin));
  assert.equal((await post(adminApi, { action: 'login' }, { type: 'text/plain' })).status, 415);
  assert.equal((await post(adminApi, { action: 'constructor' })).status, 404);
});
test('team: 5 wrong PINs lock that number; a new PIN, switching off or removing ends the sign-in', async () => {
  const { admin, team, added } = await setup();
  const id = added.team[0].id;
  assert.equal((await post(teamApi, { action: 'state' }, { cookie: team })).body.name, 'Rahul Das');
  await post(adminApi, { action: 'set-person', id, active: false }, { cookie: admin });
  assert.equal((await post(teamApi, { action: 'state' }, { cookie: team })).status, 401);
  assert.equal((await post(teamApi, { action: 'login', phone: '9876543210', pin: added.pin })).status, 401);
  await post(adminApi, { action: 'set-person', id, active: true }, { cookie: admin });
  assert.equal((await post(teamApi, { action: 'state' }, { cookie: team })).status, 200);
  const fresh = (await post(adminApi, { action: 'new-pin', id }, { cookie: admin })).body;
  assert.match(fresh.pin, /^\d{6}$/);
  assert.equal((await post(teamApi, { action: 'state' }, { cookie: team })).status, 401);
  const wrongPin = fresh.pin === '000000' ? '111111' : '000000';
  await post(teamApi, { action: 'login', phone: '9876543210', pin: fresh.pin });
  for (let i = 0; i < 5; i++) assert.equal((await post(teamApi, { action: 'login', phone: '9876543210', pin: wrongPin }, { ip: `2.2.2.${i}` })).status, 401);
  assert.equal((await post(teamApi, { action: 'login', phone: '9876543210', pin: fresh.pin })).status, 429);
  await post(adminApi, { action: 'remove-person', id }, { cookie: admin });
  assert.equal((await post(adminApi, { action: 'state' }, { cookie: admin })).body.team.length, 0);
});
test('PINs and passwords are never stored or sent back', async () => {
  const { admin, added } = await setup();
  const stored = [...fake.db.values()].join(' ');
  assert.ok(!stored.includes(added.pin) && !stored.includes('a-long-test-password'));
  assert.ok(!JSON.stringify((await post(adminApi, { action: 'state' }, { cookie: admin })).body).includes('hash'));
});

/* ---------- settings ---------- */
test('settings: amounts and dates are checked', async () => {
  const cookie = await asAdmin();
  const save = (plans, rules = { firstPayment: 'next', day: 0, months: 12 }) => post(adminApi, { action: 'save', plans, rules }, { cookie });
  const plan = (amount, active = true) => [{ id: 'soundbox', name: 'Sound box rental', amount, active }];
  for (const amount of ['0', '0.99', '15000.01', '99999', '-5', '1e3', '12.345', 'abc', '']) {
    const r = await save(plan(amount));
    assert.equal(r.status, 422, `amount ${amount}`); assert.equal(r.body.field, 'plan-0-amount');
  }
  for (const [amount, paise] of [['1', 100], ['147.5', 14750], ['1180.10', 118010], ['15000', 1500000]]) assert.equal((await save(plan(amount))).body.settings.plans[0].amount, paise);
  assert.equal((await save(plan('', false))).status, 200);
  assert.equal((await save([...plan('10'), { name: 'sound box RENTAL', amount: '5', active: true }])).status, 422);
  for (const rules of [{ firstPayment: 'x', day: 0, months: 12 }, { firstPayment: 'now', day: 29, months: 12 }, { firstPayment: 'now', day: 1.5, months: 12 }, { firstPayment: 'now', day: 1, months: 1 }]) assert.equal((await save(plan('10'), rules)).status, 422);
});

/* ---------- AutoPay ---------- */
test('create: what Easebuzz receives, and the link that comes back', async () => {
  const { team } = await setup({ firstPayment: 'now', day: 0, months: 12 });
  const r = await post(teamApi, { ...SHOP, merchantId: 'M-1001', dates: dates({ firstPayment: 'now' }) }, { cookie: team });
  assert.equal(r.status, 200, r.body.message);
  assert.match(r.body.link, /^https:\/\/testpay\.easebuzz\.in\/pay\/[0-9a-f]{64}$/);
  const { host, body } = fake.calls.at(-1);
  assert.equal(host, 'sandboxapi.easebuzz.in');
  assert.equal(body.amount, 125); assert.equal(body.upfront_presentment_amount, 125); assert.equal(body.mandate_atomicity, true);
  assert.equal(body.schedules[0].number_of_debits, 11);
  assert.deepEqual([body.udf1, body.udf2, body.udf3, body.udf4, body.udf5], ['Anands Kirana Store', 'Sound box rental', 'Rahul Das', 'M-1001', '12 months']);
  assert.equal(body.email, 'support@idhipay.com');
  assert.equal(body.success_url, `https://${HOST}/api/autopay-return?t=${r.body.id}`);
  assert.ok(!JSON.stringify(body).includes('TESTSALT99'));
});
test('create: paise amounts, and no first payment when it starts next month', async () => {
  const { team } = await setup();
  const r = await post(teamApi, { ...SHOP, planId: 'subscription', amount: 14750 }, { cookie: team });
  assert.equal(r.status, 200, r.body.message);
  const { body } = fake.calls.at(-1);
  assert.equal(body.amount, 147.5); assert.equal(body.upfront_presentment_amount, 0); assert.equal(body.schedules[0].number_of_debits, 12);
});
test('create: real money only when EASEBUZZ_MODE says live', async () => {
  const { team } = await setup();
  Object.assign(process.env, { EASEBUZZ_KEY: ` ${KEY}\n`, EASEBUZZ_SALT: `${SALT} ` }); // pasted with spaces
  for (const [m, host] of [['', 'sandboxapi.easebuzz.in'], ['prod', 'sandboxapi.easebuzz.in'], ['test', 'sandboxapi.easebuzz.in'], ['live', 'api.easebuzz.in'], ['Live ', 'api.easebuzz.in']]) {
    process.env.EASEBUZZ_MODE = m;
    assert.equal((await post(teamApi, { ...SHOP, again: true }, { cookie: team })).status, 200);
    assert.equal(fake.calls.at(-1).host, host, m);
  }
});
test('create: checks the form, and anything that changed since the merchant saw it', async () => {
  const { admin, team } = await setup();
  for (const [change, field] of [[{ business: 'अ' }, 'business'], [{ business: 'शर्मा Store' }, 'business'], [{ merchantId: 'क1' }, 'merchantId'], [{ phone: '12345' }, 'phone'], [{ email: 'x@' }, 'email'], [{ planId: 'nope' }, 'planId']]) {
    const r = await post(teamApi, { ...SHOP, ...change }, { cookie: team });
    assert.equal(r.status, 422); assert.equal(r.body.field, field);
  }
  const refused = async change => { const r = await post(teamApi, { ...SHOP, ...change }, { cookie: team }); assert.equal(r.status, 409); assert.equal(r.body.error, 'changed'); };
  await refused({ amount: 100 });
  await refused({ dates: undefined });
  await post(adminApi, { action: 'save', plans: PLANS, rules: { firstPayment: 'now', day: 0, months: 12 } }, { cookie: admin });
  await refused({});
  assert.equal(fake.mandates.size, 0);
});
test('create: warns before a second active AutoPay for the same merchant and plan', async () => {
  const { team } = await setup();
  const first = (await post(teamApi, SHOP, { cookie: team })).body;
  assert.equal(first.earlier, false);
  const again = await post(teamApi, SHOP, { cookie: team });
  assert.equal(again.status, 200, 'an unapproved one does not block'); assert.equal(again.body.earlier, true, 'but the team hears about the open link');
  const second = [...fake.mandates.keys()].at(-1);
  fake.mandates.get(second).status = 'authorized';
  const r = await post(teamApi, SHOP, { cookie: team });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'exists'); assert.equal(r.body.plan, 'Sound box rental'); assert.equal(r.body.since, todayIST());
  assert.equal((await post(teamApi, { ...SHOP, planId: 'subscription', amount: 14750 }, { cookie: team })).status, 200, 'another plan is fine');
  assert.equal((await post(teamApi, { ...SHOP, again: true }, { cookie: team })).status, 200);
  assert.notEqual(first.id, second);
  assert.ok(![...fake.db.entries()].flat().join(' ').includes('9811122233'), 'the merchant number is not stored');
});
test('status, list and stop: only our own AutoPays, in plain words', async () => {
  const { admin, team } = await setup();
  const { id } = (await post(teamApi, SHOP, { cookie: team })).body;
  const status = async () => (await post(teamApi, { action: 'status', id }, { cookie: team })).body.status;
  assert.equal(await status(), 'waiting');
  for (const [raw, word] of [['authorized', 'active'], ['initiated', 'waiting'], ['user_cancelled', 'not_approved'], ['expired', 'not_approved'], ['paused', 'paused'], ['completed', 'finished'], ['brand_new', 'unknown']]) {
    fake.mandates.get(id).status = raw; assert.equal(await status(), word, raw);
  }
  for (const bad of ['SOMETHING-ELSE', '../x', '', null, 'IDH-261223-aaaaaaaaaaaa']) {
    assert.equal((await post(teamApi, { action: 'status', id: bad }, { cookie: team })).status, 404);
    assert.equal((await post(adminApi, { action: 'stop', id: bad }, { cookie: admin })).status, 404);
  }
  const { autopays } = (await post(adminApi, { action: 'list' }, { cookie: admin })).body;
  assert.equal(autopays.length, 1); assert.equal(autopays[0].by, 'Rahul Das'); assert.equal(autopays[0].phone, '98******33');
  assert.equal((await post(adminApi, { action: 'stop', id }, { cookie: admin })).status, 200);
  assert.equal(await status(), 'stopped');
});
test('stop: works with either path in the docs, and after an answer that got lost', async () => {
  const { admin, team } = await setup();
  const make = async () => (await post(teamApi, { ...SHOP, again: true }, { cookie: team })).body.id;
  const stop = id => post(adminApi, { action: 'stop', id }, { cookie: admin });
  fake.stopPath = 'status_update/';
  assert.equal((await stop(await make())).status, 200);
  fake.stopPath = 'status_update';
  const id = await make();
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { const res = await real(url, init); if (init?.method === 'POST' && String(url).includes('status_update')) throw new Error('timeout'); return res; };
  assert.equal((await stop(id)).status, 200, 'it had worked');
  const other = await make();
  globalThis.fetch = async (url, init) => { if (init?.method === 'POST' && String(url).includes('status_update')) throw new Error('timeout'); return real(url, init); };
  assert.equal((await stop(other)).status, 504, 'it had not');
  globalThis.fetch = real;
});
test('list: every page is read, and older ones can be opened', async () => {
  const { admin, team } = await setup();
  await post(teamApi, SHOP, { cookie: team });
  const [first] = fake.mandates.values();
  for (let i = 0; i < 230; i++) fake.mandates.set(`x${i}`, { ...first, transaction_id: `IDH-261223-${String(i).padStart(12, 'A')}` });
  fake.mandates.set('old', { ...first, transaction_id: 'IDH-260701-OLDOLDOLDOLD', created_at: '2026-07-01 10:00:00' });
  fake.db.set('autopay:since', '2026-07-01');
  const now = (await post(adminApi, { action: 'list' }, { cookie: admin })).body;
  assert.equal(now.autopays.length, 231); assert.equal(now.cut, false); assert.equal(now.older, true);
  let seen = now, found = [];
  for (let i = 0; i < 12 && seen.older; i++) {
    seen = (await post(adminApi, { action: 'list', to: new Date(Date.parse(seen.from) - 864e5).toISOString().slice(0, 10) }, { cookie: admin })).body;
    found.push(...seen.autopays);
  }
  assert.deepEqual(found.map(a => a.id), ['IDH-260701-OLDOLDOLDOLD']); assert.equal(seen.older, false);
});
test('mine: a team member sees only their own', async () => {
  const { admin, team } = await setup();
  const other = (await post(adminApi, { action: 'add-person', name: 'Rahul Das', phone: '9876500000' }, { cookie: admin })).body;
  const otherTeam = (await post(teamApi, { action: 'login', phone: '9876500000', pin: other.pin })).cookie;
  await post(teamApi, SHOP, { cookie: team });
  assert.equal((await post(teamApi, { action: 'mine' }, { cookie: team })).body.autopays.length, 1);
  assert.equal((await post(teamApi, { action: 'mine' }, { cookie: otherTeam })).body.autopays.length, 0);
  assert.equal((await post(teamApi, { action: 'mine' })).status, 401);
});
test('when Easebuzz fails, its message is shown and no secret leaks', async () => {
  const { team } = await setup();
  fake.fail = () => new Response(JSON.stringify({ success: false, message: 'UPI Autopay is not enabled for this merchant' }), { status: 403 });
  const r = await post(teamApi, SHOP, { cookie: team });
  assert.equal(r.status, 502); assert.equal(r.body.message, 'Easebuzz said: UPI Autopay is not enabled for this merchant');
  fake.fail = () => new Response('<html>Bad gateway</html>', { status: 502 });
  assert.equal((await post(teamApi, SHOP, { cookie: team })).body.message, 'Easebuzz could not do this (error 502).');
  fake.fail = () => { throw new Error('socket'); };
  assert.equal((await post(teamApi, SHOP, { cookie: team })).status, 504);
  delete process.env.EASEBUZZ_SALT;
  const m = await post(teamApi, SHOP, { cookie: team });
  assert.equal(m.status, 503); assert.ok(!JSON.stringify(m.body).includes(KEY));
});

/* ---------- the page the merchant lands on ---------- */
test('return page: ignores what the browser posts and asks Easebuzz', async () => {
  const { team } = await setup();
  const { id } = (await post(teamApi, SHOP, { cookie: team })).body;
  const url = `https://${HOST}/api/autopay-return?t=${id}`;
  const posted = await returnApi.fetch(new Request(url, { method: 'POST', body: 'status=success', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://testpay.easebuzz.in' } }));
  assert.equal(posted.status, 303); assert.equal(posted.headers.get('location'), `/api/autopay-return?t=${id}`);
  const see = async () => (await returnApi.fetch(new Request(url))).text();
  assert.match(await see(), /waiting for your bank/); assert.match(await see(), /return\.mjs/);
  fake.mandates.get(id).status = 'authorized'; fake.mandates.get(id).udf2 = '<script>x</script>';
  const html = await see();
  assert.ok(!html.includes('<script')); assert.match(html, /AutoPay is set up/); assert.match(html, /₹125/); assert.match(html, /&#60;script&#62;x/);
  fake.mandates.get(id).status = 'rejected'; assert.match(await see(), /was not approved/);
  fake.mandates.get(id).status = 'revoked'; assert.match(await see(), /has stopped/);
  assert.equal((await returnApi.fetch(new Request(`https://${HOST}/api/autopay-return?t=//evil`))).headers.get('location'), '/');
});
