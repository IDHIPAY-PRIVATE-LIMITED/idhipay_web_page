// The onboarding team's AutoPay form. Page: /autopay
import { hasStore, redis } from './_lib/store.mjs';
import { hostOf, json, Problem, serve } from './_lib/http.mjs';
import { checkPin, ipOf, limit, merchantMark, signedIn, signIn, signOut } from './_lib/auth.mjs';
import { loadSettings, loadTeam, notEnglish, plain } from './_lib/settings.mjs';
import { createAutoPay, getAutoPay, isOurId, listAutoPays, mode, newTransactionId } from './_lib/easebuzz.mjs';
import { addDays, autopayDates, todayIST } from '../autopay-app/dates.mjs';

const COOKIE = 'idh_team';
const NO_EMAIL = 'support@idhipay.com'; // Easebuzz needs an email; ours is used when the merchant has none

const member = run => async (body, request) => {
  if (!hasStore()) throw new Problem(503, 'setup', 'AutoPay is not set up yet. Ask your admin.');
  const session = await signedIn(request, COOKIE);
  const person = session && (await loadTeam()).find(p => p.id === session.id);
  // A new PIN or switching someone off ends their sign-in at once.
  if (!person?.active || person.pin.hash.slice(0, 16) !== session.pin) throw new Problem(401, 'signin', 'Sign in again.');
  return run(body, request, person);
};
const wrong = (field, message) => new Problem(422, 'invalid', message, { field });

const actions = {
  async login(body, request) {
    if (!hasStore()) throw new Problem(503, 'setup', 'AutoPay is not set up yet. Ask your admin.');
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    const pin = String(body.pin || '').trim();
    if (!/^[6-9]\d{9}$/.test(phone)) throw wrong('phone', 'Enter your 10-digit mobile number.');
    if (!/^\d{6}$/.test(pin)) throw wrong('pin', 'Enter your 6-digit PIN.');
    const clear = await limit(`team:${phone}`, 5, 900);
    await limit(`team-ip:${ipOf(request)}`, 30, 900);
    const person = (await loadTeam()).find(p => p.phone === phone);
    if (!checkPin(pin, person?.pin) || !person.active) throw new Problem(401, 'pin', 'That number and PIN do not match. Ask your admin for a new PIN if you forgot it.');
    await clear();
    return json({ ok: true }, 200, { 'set-cookie': await signIn(COOKIE, { id: person.id, pin: person.pin.hash.slice(0, 16) }, 12) });
  },
  async logout(_, request) {
    return json({ ok: true }, 200, hasStore() ? { 'set-cookie': await signOut(request, COOKIE) } : {});
  },

  state: member(async (_, __, person) => {
    const { plans, rules } = await loadSettings();
    return json({
      name: person.name,
      easebuzz: mode(),
      plans: plans.filter(p => p.active && p.amount).map(({ id, name, amount }) => ({ id, name, amount })),
      dates: autopayDates(todayIST(), rules),
    });
  }),

  create: member(async (body, request, person) => {
    const business = plain(body.business).slice(0, 80);
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    const email = String(body.email || '').trim();
    const merchantId = plain(body.merchantId).slice(0, 40);
    if (business.length < 2 || notEnglish(body.business)) throw wrong('business', 'Enter the business name in English letters.');
    if (!/^[6-9]\d{9}$/.test(phone)) throw wrong('phone', "Enter the merchant's 10-digit mobile number.");
    if (notEnglish(body.merchantId)) throw wrong('merchantId', 'Use English letters and numbers.');
    if (email && !/^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$/.test(email)) throw wrong('email', 'Check this email address, or leave it empty.');
    const { plans, rules } = await loadSettings();
    const plan = plans.find(p => p.id === body.planId && p.active && p.amount);
    if (!plan) throw wrong('planId', 'Choose a plan.');
    // The merchant must get exactly what was on the form, so an amount or date that changed since then goes back to them.
    const today = todayIST();
    const dates = autopayDates(today, rules);
    if (plan.amount !== body.amount || ['upfront', 'firstDebit', 'lastDebit'].some(k => body.dates?.[k] !== dates[k])) {
      throw new Problem(409, 'changed', 'The amount or dates have just changed. Check them with the merchant again.');
    }

    // Two active AutoPays for one plan would charge the merchant twice, so ask first.
    const lastKey = `autopay:last:${await merchantMark(phone, plan.id)}`;
    const last = await redis('GET', lastKey);
    const before = last && await getAutoPay(last).catch(() => null);
    if (['active', 'paused'].includes(before?.status) && body.again !== true) {
      throw new Problem(409, 'exists', 'This merchant already has AutoPay for this plan.', { plan: plan.name, since: before.created });
    }

    const id = newTransactionId(today);
    const link = await createAutoPay({
      id,
      amount: plan.amount / 100,
      email: email || NO_EMAIL,
      phone,
      dates,
      notes: [business, plan.name, person.name, merchantId, `${rules.months} months`, person.id],
      returnUrl: `https://${hostOf(request)}/api/autopay-return?t=${id}`,
    });
    await Promise.all([redis('SET', lastKey, id), redis('SET', 'autopay:since', today, 'NX')]);
    return json({ id, link, business, phone, plan: plan.name, amount: plan.amount, dates, earlier: before?.status === 'waiting' });
  }),

  status: member(async body => {
    if (!isOurId(body.id)) throw new Problem(404, 'autopay', 'That AutoPay was not found.');
    const { status } = await getAutoPay(body.id);
    return json({ status });
  }),
  mine: member(async (_, __, person) => {
    const today = todayIST();
    const { autopays } = await listAutoPays(addDays(today, -6), today);
    return json({
      autopays: autopays.filter(a => a.byId === person.id)
        .map(({ id, business, plan, amount, status, created }) => ({ id, business, plan, amount, status, created })),
    });
  }),
};

export default { fetch: serve(actions) };
