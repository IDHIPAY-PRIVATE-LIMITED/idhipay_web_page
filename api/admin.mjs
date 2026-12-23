// Everything the AutoPay admin panel does. Page: /autopay-admin
import { hasStore, redis } from './_lib/store.mjs';
import { json, Problem, serve } from './_lib/http.mjs';
import { checkPassword, hashPin, hasPassword, ipOf, limit, newPin, passwordMark, passwordState, signedIn, signIn, signOut } from './_lib/auth.mjs';
import { loadSettings, loadTeam, newId, notEnglish, plain, readSettings, saveSettings, saveTeam } from './_lib/settings.mjs';
import { isOurId, listAutoPays, mode, stopAutoPay } from './_lib/easebuzz.mjs';
import { addDays, todayIST } from '../autopay-app/dates.mjs';

const COOKIE = 'idh_admin';
const ready = () => ({ store: hasStore(), password: passwordState() });

const admin = run => async (body, request) => {
  if (!hasStore() || !hasPassword()) throw new Problem(503, 'setup', 'The admin panel is not set up yet.');
  const session = await signedIn(request, COOKIE);
  if (session?.role !== 'admin' || session.mark !== passwordMark()) throw new Problem(401, 'signin', 'Sign in again.');
  return run(body);
};

const people = team => team.map(({ id, name, phone, active, addedAt }) => ({ id, name, phone, active, addedAt }));
const everything = async () => {
  const [settings, team] = await Promise.all([loadSettings(), loadTeam()]);
  return { settings, team: people(team), easebuzz: mode(), today: todayIST() };
};
const change = async (id, edit) => {
  const team = await loadTeam();
  const person = team.find(p => p.id === id);
  if (!person) throw new Problem(404, 'person', 'That person is no longer in the team.');
  const result = edit(person, team);
  await saveTeam(team);
  return json({ team: people(team), ...result });
};

const actions = {
  async login(body, request) {
    if (!hasStore() || !hasPassword()) throw new Problem(503, 'setup', 'The admin panel is not set up yet.');
    const clear = await limit(`admin:${ipOf(request)}`, 5, 900);
    if (!checkPassword(body.password)) throw new Problem(401, 'password', 'That password is not right.');
    await clear();
    return json({ ok: true }, 200, { 'set-cookie': await signIn(COOKIE, { role: 'admin', mark: passwordMark() }, 8) });
  },
  async logout(_, request) {
    return json({ ok: true }, 200, hasStore() ? { 'set-cookie': await signOut(request, COOKIE) } : {});
  },

  state: admin(async () => json(await everything())),
  save: admin(async body => {
    await saveSettings(readSettings(body));
    return json(await everything());
  }),

  'add-person': admin(async body => {
    const name = plain(body.name).slice(0, 40);
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    if (name.length < 2 || notEnglish(body.name)) throw new Problem(422, 'invalid', 'Enter the name in English letters.', { field: 'person-name' });
    if (!/^[6-9]\d{9}$/.test(phone)) throw new Problem(422, 'invalid', 'Enter a 10-digit mobile number.', { field: 'person-phone' });
    const team = await loadTeam();
    if (team.length >= 200) throw new Problem(422, 'invalid', 'The team list is full.', { field: 'person-name' });
    if (team.some(p => p.phone === phone)) throw new Problem(422, 'invalid', 'This number is already in the team.', { field: 'person-phone' });
    const pin = newPin();
    team.push({ id: newId(), name, phone, pin: hashPin(pin), active: true, addedAt: todayIST() });
    await saveTeam(team);
    return json({ team: people(team), name, phone, pin });
  }),
  'new-pin': admin(body => change(body.id, person => {
    const pin = newPin();
    person.pin = hashPin(pin); // signs this person out everywhere
    return { name: person.name, phone: person.phone, pin };
  })),
  'set-person': admin(body => change(body.id, person => { person.active = body.active === true; })),
  'remove-person': admin(body => change(body.id, (person, team) => { team.splice(team.indexOf(person), 1); })),

  // 90 days at a time, the most Easebuzz allows. "Show older" sends the day to end on.
  list: admin(async body => {
    const today = todayIST();
    const to = /^\d{4}-\d\d-\d\d$/.test(body.to) && body.to < today ? body.to : today;
    const from = addDays(to, -89);
    const [{ autopays, cut }, since] = await Promise.all([listAutoPays(from, to), redis('GET', 'autopay:since')]);
    return json({ from, to, autopays, cut, older: Boolean(since) && since < from });
  }),
  stop: admin(async body => {
    if (!isOurId(body.id)) throw new Problem(404, 'autopay', 'That AutoPay was not found.');
    await stopAutoPay(body.id);
    return json({ ok: true });
  }),
};

export default { fetch: serve(actions, async () => json(ready())) };
