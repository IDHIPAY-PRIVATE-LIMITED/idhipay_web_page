// The admin panel: plans and dates, team, and every AutoPay.
import { $, STATUS, ask, connect, copyText, fillTerms, formAlert, make, nth, onSubmit, pill, resetCopy, rupees, shortDate, show } from './ui.mjs';
import { addDays, autopayDates } from './dates.mjs';

const call = connect('/api/admin', () => {
  $('tabs').hidden = $('sign-out').hidden = true;
  show('signin');
  formAlert($('signin'), 'Your sign-in has ended. Sign in again to carry on.');
});
let state; // settings, team, easebuzz ('missing', 'test' or 'live') and today, from the server
const code = text => make('code', {}, text);
const step = (done, title, ...text) => make('li', done ? { 'data-done': '' } : {}, make('b', {}, title, make('span', { className: 'sr-only' }, done ? ' (done)' : ' (to do)')), make('span', {}, ...text));

/* ---------- open ---------- */
async function open() {
  try {
    state = await call('state');
  } catch (err) {
    if (err.error === 'signin') return formAlert($('signin'), ''); // a first visit is not a sign-in that ended
    if (err.error === 'setup') return showSetup();
    $('closed-text').textContent = err.message;
    $('closed-steps').replaceChildren();
    return show('closed');
  }
  $('tabs').hidden = $('sign-out').hidden = false;
  $('mode').hidden = state.easebuzz !== 'test';
  $('mode').replaceChildren('Test mode: no real money is taken. To go live, put your live Easebuzz key and salt in Vercel and set ', code('EASEBUZZ_MODE'), ' to live.');
  unsaved() ? changed() : fillSettings(); // changes on screen survive a sign-in that ended
  showPeople();
  route();
}
async function showSetup() {
  const ready = await fetch('/api/admin').then(r => r.json()).catch(() => ({}));
  $('closed-text').textContent = 'The admin panel opens after these two steps in Vercel. Redeploy the site when both are done.';
  $('closed-steps').replaceChildren(
    step(ready.store, 'Add storage', 'In Vercel, open Storage, choose Upstash for Redis (the free plan is enough) and connect it to this project.'),
    ready.password === 'short'
      ? step(false, 'Make the admin password longer', code('ADMIN_PASSWORD'), ' is in Vercel, but it has fewer than 12 characters. Change its value in Environment Variables.')
      : step(ready.password === 'ok', 'Set the admin password', 'In Environment Variables, add ', code('ADMIN_PASSWORD'), ' with at least 12 characters.'));
  show('closed');
}
$('closed-retry').onclick = open;

onSubmit($('signin'), async () => {
  if (!$('password').value) throw Object.assign(new Error('Enter the admin password.'), { field: 'password' });
  await call('login', { password: $('password').value });
  $('password').value = '';
  await open();
});
$('sign-out').onclick = async () => {
  await call('logout').catch(() => {});
  window.onbeforeunload = null;
  location.reload();
};

function route() {
  const tab = ['autopays', 'plans', 'team'].find(t => location.hash === `#${t}`) || 'autopays';
  for (const a of $('tabs').children) a.hash === `#${tab}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  show(tab);
  if (tab === 'autopays') openList();
}
window.addEventListener('hashchange', () => { if (state && !$('tabs').hidden) route(); });

/* ---------- plans and dates ---------- */
const form = $('settings');
let savedForm = '';
const onScreen = () => JSON.stringify([readPlans(), readRules()]);
const unsaved = () => Boolean(savedForm) && onScreen() !== savedForm;

function planRow(plan, i) { // plan.amount is the text in the box, in rupees
  const id = `plan-${i}`;
  const row = make('div', { className: 'ap-plan' },
    make('div', { className: 'ap-field' },
      make('label', { htmlFor: `${id}-name` }, 'Plan name'),
      make('input', { id: `${id}-name`, type: 'text', value: plan.name, maxLength: 40, autocomplete: 'off', 'aria-describedby': `${id}-name-error` }),
      make('p', { className: 'ap-error', id: `${id}-name-error` })),
    make('div', { className: 'ap-field' },
      make('label', { htmlFor: `${id}-amount` }, 'Amount'),
      make('div', { className: 'ap-money' }, make('span', { 'aria-hidden': 'true' }, '₹'),
        make('input', { id: `${id}-amount`, type: 'text', inputMode: 'decimal', autocomplete: 'off', value: plan.amount, 'aria-describedby': `${id}-amount-error` })),
      make('p', { className: 'ap-error', id: `${id}-amount-error` })),
    make('label', { className: 'ap-switch' },
      make('input', { type: 'checkbox', role: 'switch', checked: plan.active, 'aria-label': `${plan.name || 'New plan'}: on` }), 'On'),
    make('button', { className: 'ap-quiet', type: 'button', 'aria-label': `Remove ${plan.name || 'this plan'}`, onclick: () => { drawPlans(readPlans().filter((_, n) => n !== i)); changed(); } }, 'Remove'));
  row.dataset.id = plan.id || '';
  return row;
}
const drawPlans = plans => $('plan-rows').replaceChildren(...plans.map(planRow));
const readPlans = () => [...$('plan-rows').children].map(row => {
  const [name, amount, active] = row.querySelectorAll('input');
  return { id: row.dataset.id, name: name.value, amount: amount.value.replace(/[₹,\s]/g, ''), active: active.checked };
});
const readRules = () => ({ firstPayment: form.elements.firstPayment.value, day: Number($('day').value), months: Number($('months').value) });

$('day').append(make('option', { value: 0 }, 'Same as approval'), ...Array.from({ length: 28 }, (_, i) => make('option', { value: i + 1 }, `${nth(i + 1)} of the month`)));

function fillSettings() {
  const { plans, rules } = state.settings;
  drawPlans(plans.map(p => ({ ...p, amount: p.amount === null ? '' : (p.amount / 100).toFixed(p.amount % 100 ? 2 : 0) })));
  form.elements.firstPayment.value = rules.firstPayment;
  $('day').value = rules.day;
  $('months').value = rules.months;
  savedForm = onScreen();
  changed();
}
// Shows what the settings on screen would mean for a merchant who approves today.
function changed() {
  const rules = readRules();
  const plan = readPlans().find(p => p.active && Number(p.amount) > 0) || readPlans().find(p => Number(p.amount) > 0);
  fillTerms($('example'), autopayDates(state.today, rules), plan ? rupees(Number(plan.amount)) : 'Not set');
  $('example-note').textContent = [
    rules.firstPayment === 'now' && rules.day ? 'After a payment on approval, the next one is always at least 15 days later.' : '',
    rules.day ? '' : 'For approvals on the 29th, 30th or 31st, payments are taken on the 28th.',
  ].join(' ').trim();
  $('saved').textContent = unsaved() ? 'You have changes that are not saved.' : state.settings.updatedAt ? 'Everything is saved.' : '';
  window.onbeforeunload = unsaved() ? e => e.preventDefault() : null;
}
form.addEventListener('input', changed);
$('add-plan').onclick = () => {
  drawPlans([...readPlans(), { id: '', name: '', amount: '', active: true }]);
  changed();
  $(`plan-${$('plan-rows').children.length - 1}-name`).focus();
};
onSubmit(form, async () => {
  state = { ...state, ...await call('save', { plans: readPlans(), rules: readRules() }) };
  fillSettings();
});

/* ---------- team ---------- */
$('form-link').textContent = `${location.host.replace(/^www\./, '')}/autopay`;

function showPeople() {
  $('people-empty').hidden = state.team.length > 0;
  $('people').hidden = !state.team.length;
  $('people').replaceChildren(...state.team.map(p => {
    const act = (label, run, props = {}) => make('button', { className: 'ap-quiet', type: 'button', 'aria-label': `${label}: ${p.name}`, onclick: e => press(e.currentTarget, run), ...props }, label);
    return make('li', {},
      make('div', {}, make('b', {}, p.name), make('span', {}, `${p.phone}. Added ${shortDate(p.addedAt)}${p.active ? '' : '. Cannot sign in'}`)),
      make('div', { className: 'ap-actions' },
        act('New PIN', async () => {
          if (await ask({ title: `New PIN for ${p.name}?`, text: 'The old PIN stops working and they are signed out.', yes: 'Make a new PIN', no: 'Keep the old PIN' })) showPin(await call('new-pin', { id: p.id }));
        }),
        act(p.active ? 'Switch off' : 'Switch on', async () => { state.team = (await call('set-person', { id: p.id, active: !p.active })).team; showPeople(); }),
        act('Remove', async () => {
          if (!await ask({ title: `Remove ${p.name}?`, text: 'They can no longer open the form. The AutoPays they set up carry on.', yes: 'Remove', no: 'Keep', danger: true })) return;
          state.team = (await call('remove-person', { id: p.id })).team;
          showPeople();
        }, { 'data-danger': '' })));
  }));
}
async function press(button, run) {
  button.setAttribute('aria-busy', 'true');
  try { await run(); } catch (err) { if (err.error !== 'signin') await ask({ title: 'That did not work', text: err.message, no: 'Close' }); } finally { button.removeAttribute('aria-busy'); }
}
function showPin({ team, name, phone, pin }) {
  state.team = team;
  showPeople();
  $('pin-title').textContent = `PIN for ${name}`;
  $('pin-code').textContent = `${pin.slice(0, 3)} ${pin.slice(3)}`;
  resetCopy($('pin-copy'));
  $('pin-copy').onclick = e => copyText(e.currentTarget, `IDHIPAY AutoPay form: ${location.origin}/autopay\nMobile number: ${phone}\nPIN: ${pin}\nDo not share this PIN with anyone.`);
  $('pin').hidden = false;
  $('pin').focus();
  $('pin').scrollIntoView({ block: 'center' });
}
onSubmit($('add-person'), async () => {
  showPin(await call('add-person', { name: $('person-name').value, phone: $('person-phone').value }));
  $('add-person').reset();
});

/* ---------- AutoPays ---------- */
let loaded; // { from, older, cut, autopays }

function showReady() {
  const amounts = state.settings.plans.some(p => p.active && p.amount), people = state.team.some(p => p.active), easebuzz = state.easebuzz !== 'missing';
  $('ready').hidden = amounts && people && easebuzz;
  $('ready-steps').replaceChildren(
    step(amounts, 'Set the amounts', make('a', { href: '#plans' }, 'Plans and dates'), ': enter each monthly amount and switch the plan on.'),
    step(people, 'Add the team', make('a', { href: '#team' }, 'Team'), ': each person gets a PIN for the form.'),
    step(easebuzz, 'Connect Easebuzz', ...(easebuzz ? [`Connected${state.easebuzz === 'test' ? ' in test mode' : ''}.`] : ['In Vercel, add ', code('EASEBUZZ_KEY'), ' and ', code('EASEBUZZ_SALT'), ', then redeploy the site.'])));
}
async function openList() {
  showReady();
  $('list-area').hidden = true;
  $('list-error').hidden = true;
  if (state.easebuzz === 'missing') return;
  loaded = null;
  $('list-area').hidden = false;
  $('list-summary').textContent = 'Getting the list from Easebuzz';
  $('list-filters').hidden = $('list-table').hidden = $('list-empty').hidden = $('list-older').hidden = true;
  await loadList();
}
async function loadList(to) {
  try {
    const part = await call('list', { to });
    loaded = { ...part, cut: part.cut || loaded?.cut, autopays: [...(loaded?.autopays || []), ...part.autopays] };
    drawList();
  } catch (err) {
    if (err.error === 'signin') return;
    if (!loaded) $('list-area').hidden = true;
    $('list-error').textContent = err.message;
    $('list-error').hidden = false;
  }
}
$('list-older').onclick = e => press(e.currentTarget, () => loadList(addDays(loaded.from, -1)));

$('only').append(make('option', { value: '' }, 'All'), ...Object.entries(STATUS).map(([value, text]) => make('option', { value }, text)));
$('find').oninput = $('only').oninput = () => drawList();

function drawList() {
  const all = loaded.autopays, active = all.filter(a => a.status === 'active'), waiting = all.filter(a => a.status === 'waiting').length;
  const words = $('find').value.toLowerCase().trim(), only = $('only').value;
  const some = all.filter(a => (!only || a.status === only) && `${a.business} ${a.merchantId} ${a.by} ${a.phone} ${a.plan}`.toLowerCase().includes(words));
  $('list-summary').textContent = all.length
    ? `${active.length} active, ${rupees(active.reduce((sum, a) => sum + Math.round(a.amount * 100), 0) / 100)} every month. ${waiting ? `${waiting} waiting. ` : ''}Set up since ${shortDate(loaded.from)}.${loaded.cut ? ' This is only a part: the Easebuzz dashboard has the full list.' : ''}`
    : '';
  $('list-filters').hidden = !all.length;
  $('list-table').hidden = !some.length;
  $('list-empty').hidden = some.length > 0 || (!all.length && !$('ready').hidden);
  $('list-empty').textContent = all.length ? 'Nothing matches. Change the search or the status.' : `No AutoPay has been set up since ${shortDate(loaded.from)}. New ones appear here as soon as the team creates them.`;
  $('list-older').hidden = !loaded.older;
  $('list-rows').replaceChildren(...some.map(a => make('tr', {},
    make('td', {}, make('b', {}, a.business || a.id), make('span', {}, [a.phone, a.merchantId].filter(Boolean).join(', '))),
    make('td', {}, `${rupees(a.amount)} a month `, make('span', {}, a.plan)),
    make('td', {}, pill(a.status)),
    make('td', {}, a.payments ? `${rupees(a.collected)} in ${a.payments} ${a.payments === 1 ? 'payment' : 'payments'}` : 'No payment yet'),
    make('td', {}, a.created ? shortDate(a.created) : '', make('span', {}, a.by ? ` by ${a.by}` : '')),
    make('td', {}, ...(['active', 'paused'].includes(a.status) ? [make('button', { className: 'ap-quiet', type: 'button', 'data-danger': '', 'aria-label': `Stop AutoPay for ${a.business}`, onclick: e => press(e.currentTarget, () => stop(a)) }, 'Stop')] : [])))));
}
async function stop(a) {
  const yes = await ask({
    title: `Stop AutoPay for ${a.business}?`,
    text: `${rupees(a.amount)} a month for ${a.plan} is no longer taken. To start again, the merchant has to approve a new AutoPay.`,
    yes: 'Stop AutoPay', no: 'Keep it', danger: true,
  });
  if (!yes) return;
  await call('stop', { id: a.id });
  a.status = 'stopped';
  drawList();
}

open();
