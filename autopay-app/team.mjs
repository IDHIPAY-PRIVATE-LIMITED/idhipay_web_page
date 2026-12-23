// The onboarding team's form: sign in, enter the merchant, show the QR, wait for the approval.
import { $, ask, connect, copyText, dayAndMonth, fillTerms, formAlert, longDate, make, onSubmit, pill, resetCopy, rupees, show } from './ui.mjs';
import qrcode from './qrcode.mjs';

const call = connect('/api/team', () => {
  stopWatching();
  $('sign-out').hidden = true;
  show('signin');
  formAlert($('signin'), 'Your sign-in has ended. Sign in again to carry on.');
});
let state;   // name, plans and dates from the server
let current; // the AutoPay on screen, kept for this tab because phones reload pages after a trip to WhatsApp
const remember = value => {
  current = value;
  try { value ? sessionStorage.setItem('autopay', JSON.stringify(value)) : sessionStorage.removeItem('autopay'); } catch { /* private mode */ }
};

/* ---------- open ---------- */
async function open() {
  try {
    state = await call('state');
  } catch (err) {
    if (err.error === 'signin') return formAlert($('signin'), ''); // a first visit is not a sign-in that ended
    $('closed-text').textContent = err.message;
    return show('closed');
  }
  $('sign-out').hidden = false;
  const mode = { missing: 'Easebuzz is not connected yet, so links cannot be created. Ask your admin.', test: 'Test mode: no real money is taken.' }[state.easebuzz];
  $('mode').textContent = mode || '';
  $('mode').hidden = !mode;
  if (!current) try { current = JSON.parse(sessionStorage.getItem('autopay')); } catch { /* private mode */ }
  current ? openApproval() : openForm();
}
$('closed-retry').onclick = open;

onSubmit($('signin'), async () => {
  await call('login', { phone: $('login-phone').value, pin: $('login-pin').value })
    .catch(err => { if (err.field) err.field = `login-${err.field}`; throw err; });
  $('login-pin').value = '';
  await open();
});
$('sign-out').onclick = async () => {
  stopWatching();
  remember(null);
  await call('logout').catch(() => {});
  location.reload();
};

/* ---------- form ---------- */
const chosen = () => state.plans.find(p => p.id === $('create').elements.plan?.value);

let pick; // the plan to choose when the form opens again
function openForm() {
  const before = pick || chosen()?.id;
  pick = null;
  $('plans').replaceChildren(...state.plans.map(p => make('label', { className: 'ap-option' },
    make('input', { type: 'radio', name: 'plan', value: p.id, checked: p.id === before || state.plans.length === 1 }),
    make('span', {}, make('b', {}, p.name), make('span', {}, `${rupees(p.amount / 100)} a month`)))));
  if (!state.plans.length) $('plans').append(make('p', { className: 'ap-option ap-hint' }, 'No plan is on yet. Ask your admin to set the amounts.'));
  showDeal();
  show('form');
  showRecent();
}
function showDeal() {
  const plan = chosen();
  $('deal-empty').hidden = Boolean(plan);
  $('deal-cancel').hidden = !plan;
  plan ? fillTerms($('deal'), state.dates, rupees(plan.amount / 100)) : $('deal').replaceChildren();
}
$('plans').addEventListener('change', showDeal);

async function showRecent() {
  const { autopays } = await call('mine').catch(() => ({ autopays: [] }));
  $('recent').hidden = !autopays.length;
  $('recent-list').replaceChildren(...autopays.map(a => make('li', {},
    make('div', {}, make('b', {}, a.business), make('span', {}, `${a.plan}, ${rupees(a.amount)} a month, ${dayAndMonth(a.created)}`)),
    pill(a.status))));
}

const BOXES = ['business', 'phone', 'email', 'merchantId'];
async function create(again) {
  const plan = chosen();
  const typed = Object.fromEntries(BOXES.map(id => [id, $(id).value.trim()]));
  const made = await call('create', { planId: plan?.id, amount: plan?.amount, dates: state.dates, again, ...typed });
  remember({ ...made, typed: { ...typed, planId: plan.id } });
  openApproval();
}
onSubmit($('create'), async () => {
  try {
    await create(false);
  } catch (err) {
    if (err.error === 'changed') { // by the admin, or because a new day has started
      state = await call('state');
      openForm();
    }
    if (err.error !== 'exists') throw err;
    const yes = await ask({
      title: 'This merchant already has AutoPay',
      text: `${err.plan} has been active for this number since ${longDate(err.since)}. With a second one they pay twice every month. That is right only if they have, for example, a second sound box.`,
      yes: 'Create a second one',
      no: 'Go back',
      danger: true,
    });
    if (yes) await create(true);
  }
});

/* ---------- approval ---------- */
function drawQR(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${n + 8} ${n + 8}`); // the white edge of 4 squares is part of the code
  svg.setAttribute('shape-rendering', 'crispEdges');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  $('qr').replaceChildren(svg);
}

function openApproval() {
  const amount = current.amount / 100;
  $('approve-title').textContent = current.typed.business;
  $('plate-amount').textContent = `${rupees(amount)} every month`;
  $('plate-plan').textContent = current.plan;
  drawQR(current.link);
  const text = `Namaste, this is ${state.name} from IDHIPAY. Please approve AutoPay of ${rupees(amount)} a month for ${current.plan} today: ${current.link}\n\nYou enter your UPI PIN once. You can cancel any time in your UPI app.`;
  $('whatsapp').href = `https://wa.me/91${current.phone}?text=${encodeURIComponent(text)}`;
  fillTerms($('approve-terms'), current.dates);
  resetCopy($('copy'));
  show('approve');
  setStatus(current.status || 'waiting');
  if (!current.status) watch();
}

const SAY = {
  waiting: ['Waiting for the merchant', () => (current.earlier ? 'An earlier link for this merchant is still open. Ask them to use only this one.' : 'This page updates by itself when they approve.')],
  active: ['AutoPay is active', () => 'The merchant has approved. Nothing more to do.'],
  not_approved: ['The merchant did not approve', () => 'They declined, or the link ran out. No AutoPay was set up.'],
  stopped: ['This AutoPay was stopped', () => 'No payments will be taken.'],
  paused: ['The merchant has paused this AutoPay', () => 'Payments start again when they resume it in their UPI app.'],
  finished: ['This AutoPay has finished', () => 'All payments were taken.'],
};
function setStatus(status) {
  $('plate').dataset.status = status;
  $('approve-status').textContent = SAY[status][0];
  $('approve-detail').textContent = SAY[status][1]();
  $('approve-how').hidden = status !== 'waiting';
  $('approve-terms').hidden = status !== 'active';
  $('retry').hidden = status !== 'not_approved';
  $('another').className = { waiting: 'ap-quiet', not_approved: 'btn btn-ghost' }[status] || 'btn';
}

// Asks for the status every 5 seconds, then every 15 after 5 minutes, and only while the page is on screen.
let timer, since;
const stopWatching = () => clearTimeout(timer);
function watch() {
  stopWatching();
  since = Date.now();
  look();
}
async function look() {
  const { id } = current;
  try {
    const { status } = await call('status', { id });
    if (current?.id !== id) return;
    if (SAY[status] && status !== 'waiting') {
      remember({ ...current, status });
      return setStatus(status);
    }
    $('approve-detail').textContent = SAY.waiting[1]();
  } catch (err) {
    if (err.error === 'signin' || current?.id !== id) return;
    $('approve-detail').textContent = `${err.message} This page keeps checking.`;
  }
  if (!document.hidden) timer = setTimeout(look, Date.now() - since < 3e5 ? 5000 : 15000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && current && !current.status && !$('view-approve').hidden) watch(); });

$('copy').onclick = e => copyText(e.currentTarget, current.link);
// Back to the form, empty or with the same details. Plans are fetched again, in case the admin changed them.
function leave(typed = {}) {
  stopWatching();
  remember(null);
  if (!typed.phone) $('create').reset();
  for (const id of BOXES) $(id).value = typed[id] || '';
  pick = typed.planId;
  $('more').open = Boolean(typed.email || typed.merchantId);
  open();
}
$('another').onclick = () => leave();
$('retry').onclick = () => leave(current.typed);

open();
