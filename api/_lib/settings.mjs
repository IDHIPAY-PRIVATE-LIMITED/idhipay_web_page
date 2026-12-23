import { randomBytes } from 'node:crypto';
import { readJSON, writeJSON } from './store.mjs';
import { Problem } from './http.mjs';

export const MAX_AMOUNT = 15000; // rupees: above this, UPI asks the merchant for the PIN every month
export const MONTHS = [6, 12, 24, 36, 60];

export const DEFAULTS = {
  plans: [
    { id: 'soundbox', name: 'Sound box rental', amount: null, active: false },
    { id: 'subscription', name: 'Subscription', amount: null, active: false },
  ],
  rules: { firstPayment: 'next', day: 0, months: 12 },
  updatedAt: null,
};

export const newId = () => randomBytes(6).toString('hex');
export const loadSettings = async () => (await readJSON('autopay:settings')) || structuredClone(DEFAULTS);
export const loadTeam = async () => (await readJSON('autopay:team')) || [];
export const saveTeam = team => writeJSON('autopay:team', team);

// Easebuzz accepts only these characters in its note fields. Accents are dropped (Café becomes Cafe).
const unaccented = text => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '');
export const plain = text => unaccented(text).replace(/['\u2019]/g, '').replace(/[^a-zA-Z0-9.,/\\_#@\-=+&\s]/g, ' ').replace(/\s+/g, ' ').trim();
export const notEnglish = text => /(?![a-zA-Z])\p{L}/u.test(unaccented(text));

const bad = (field, message) => new Problem(422, 'invalid', message, { field });

export function readSettings(input) {
  if (!Array.isArray(input.plans) || input.plans.length > 12) throw bad('plans', 'Keep between 0 and 12 plans.');
  const names = new Set();
  const plans = input.plans.map((p, i) => {
    const name = plain(p?.name).slice(0, 40);
    if (name.length < 2 || notEnglish(p?.name)) throw bad(`plan-${i}-name`, 'Give this plan a name in English letters.');
    if (names.has(name.toLowerCase())) throw bad(`plan-${i}-name`, 'Another plan already has this name.');
    names.add(name.toLowerCase());
    const active = p.active === true;
    let amount = null; // paise
    if (p.amount !== null && p.amount !== undefined && String(p.amount).trim() !== '') {
      const text = String(p.amount).trim();
      amount = /^\d{1,5}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : NaN;
      if (!(amount >= 100 && amount <= MAX_AMOUNT * 100)) throw bad(`plan-${i}-amount`, 'Enter an amount from ₹1 to ₹15,000.');
    }
    if (active && amount === null) throw bad(`plan-${i}-amount`, 'Set the amount before you turn this plan on.');
    return { id: /^[a-z0-9]{4,20}$/.test(p.id || '') ? p.id : newId(), name, amount, active };
  });
  if (new Set(plans.map(p => p.id)).size !== plans.length) throw bad('plans', 'Two plans have the same ID. Reload the page.');
  const r = input.rules || {};
  if (!['now', 'next'].includes(r.firstPayment)) throw bad('firstPayment', 'Choose when the first payment is taken.');
  if (!Number.isInteger(r.day) || r.day < 0 || r.day > 28) throw bad('day', 'Choose a date from 1 to 28.');
  if (!MONTHS.includes(r.months)) throw bad('months', 'Choose how long AutoPay runs.');
  return { plans, rules: { firstPayment: r.firstPayment, day: r.day, months: r.months }, updatedAt: new Date().toISOString() };
}
export const saveSettings = settings => writeJSON('autopay:settings', settings);
