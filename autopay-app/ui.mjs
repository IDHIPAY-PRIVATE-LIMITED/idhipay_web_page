// Helpers shared by the AutoPay form (team.mjs) and the admin panel (admin.mjs).
export const $ = id => document.getElementById(id);

// make('p', { className: 'ap-hint' }, 'Text', otherElement): text is always added as text, never as HTML.
export function make(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes('-') ? el.setAttribute(k, v) : (el[k] = v);
  el.append(...children);
  return el;
}

/* ---------- talking to the server ---------- */
export const connect = (url, onSignedOut) => async (action, data = {}) => {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...data, action }) });
  } catch {
    throw Object.assign(new Error('No internet connection. Check it and try again.'), { error: 'offline' });
  }
  const body = await res.json().catch(() => ({}));
  if (res.ok) return body;
  if (body.error === 'signin') onSignedOut();
  throw Object.assign(new Error(body.message || 'Something went wrong. Try again in a minute.'), body);
};

/* ---------- words ---------- */
export const rupees = n => '₹' + n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const asDate = (month, year) => d => new Date(`${d}T00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month, year, timeZone: 'UTC' }).replace(/ /g, '\u00A0'); // a date stays on one line
export const longDate = asDate('long', 'numeric');
export const shortDate = asDate('short', 'numeric');
export const dayAndMonth = asDate('short');
export const nth = n => n + (n > 3 && n < 21 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
export const STATUS = { active: 'Active', waiting: 'Waiting', not_approved: 'Not approved', paused: 'Paused', stopped: 'Stopped', finished: 'Finished', unknown: 'Check in Easebuzz' };
export const pill = status => make('span', { className: 'ap-pill', 'data-status': status }, STATUS[status] || STATUS.unknown);

// What the merchant agrees to. amount is text and can be left out, d comes from autopayDates().
export function fillTerms(dl, d, amount) {
  const day = nth(Number(d.firstDebit.slice(8)));
  const count = d.debits + (d.upfront ? 1 : 0);
  dl.classList.toggle('ap-has-amount', Boolean(amount));
  dl.replaceChildren(...[
    ...(amount ? [['Every month', amount]] : []),
    ['First payment', d.upfront ? 'On approval, today' : longDate(d.firstDebit)],
    ['After that', d.upfront ? `${longDate(d.firstDebit)}, then the ${day} of every month` : `The ${day} of every month`],
    ['Last payment', longDate(d.lastDebit), make('span', {}, `${count} payments in all`)],
  ].map(([k, ...v]) => make('div', {}, make('dt', {}, k), make('dd', {}, ...v))));
}

/* ---------- views and forms ---------- */
export function show(name, { focus = true } = {}) {
  $('loading').hidden = true;
  for (const view of document.querySelectorAll('.ap-view')) view.hidden = view.id !== `view-${name}`;
  if (!focus) return;
  window.scrollTo(0, 0);
  $(`view-${name}`).querySelector('h1').focus({ preventScroll: true });
}

export function fieldError(id, message) {
  $(`${id}-error`).textContent = message;
  const input = $(id);
  if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}

const alertIn = form => form.querySelector('[role="alert"]');
export function formAlert(form, message) {
  alertIn(form).textContent = message;
  alertIn(form).hidden = !message;
}

// Runs a form once per press. A problem with one field is shown under that field, any other above the button.
export function onSubmit(form, run) {
  const button = form.querySelector('[type="submit"]');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (button.getAttribute('aria-busy') === 'true') return;
    formAlert(form, '');
    for (const p of form.querySelectorAll('.ap-error')) if (p.textContent) fieldError(p.id.replace(/-error$/, ''), '');
    button.setAttribute('aria-busy', 'true');
    try {
      await run();
    } catch (err) {
      if (err.field && $(`${err.field}-error`)) {
        fieldError(err.field, err.message);
        const field = $(err.field);
        field.closest('details')?.setAttribute('open', '');
        (field.matches('fieldset') ? field.querySelector('input') : field).focus();
      } else if (err.error !== 'signin') {
        formAlert(form, err.message);
      }
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  form.addEventListener('input', e => {
    const id = e.target.type === 'radio' ? e.target.closest('fieldset').id : e.target.id;
    if (id && $(`${id}-error`)?.textContent) fieldError(id, '');
  });
  for (const box of form.querySelectorAll('.ap-phone input')) { // a pasted +91 98111 22233 becomes 9811122233
    box.addEventListener('change', () => { const digits = box.value.replace(/\D/g, ''); if (digits.length > 10) box.value = digits.slice(-10); });
  }
}

// Puts the button's own words back, for when what it copies has changed.
export function resetCopy(button) {
  clearTimeout(button.timer);
  button.textContent = button.dataset.label ||= button.textContent;
}
export async function copyText(button, text) {
  resetCopy(button);
  try {
    await navigator.clipboard.writeText(text);
  } catch { // older browsers
    const box = make('textarea', { value: text, readOnly: true, className: 'sr-only' });
    document.body.append(box);
    box.select();
    document.execCommand('copy');
    box.remove();
    button.focus();
  }
  button.textContent = 'Copied';
  button.timer = setTimeout(resetCopy, 2000, button);
}

// Asks a yes or no question, or just tells something when there is no yes. Resolves to true only for yes.
export function ask({ title, text, yes, no, danger }) {
  return new Promise(resolve => {
    const dialog = make('dialog', { className: 'ap-dialog', 'aria-labelledby': 'ask-title' },
      make('h2', { className: 'ap-h2', id: 'ask-title' }, title),
      make('p', {}, text),
      make('div', { className: 'ap-actions' },
        ...(yes ? [make('button', { className: 'btn', type: 'button', onclick: () => dialog.close('yes'), ...(danger && { 'data-danger': '' }) }, yes)] : []),
        make('button', { className: 'btn btn-ghost', type: 'button', autofocus: true, onclick: () => dialog.close() }, no)));
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'yes'); });
    document.body.append(dialog);
    dialog.showModal();
  });
}
