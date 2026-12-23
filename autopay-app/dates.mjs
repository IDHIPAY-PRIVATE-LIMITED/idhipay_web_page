// Payment dates of an AutoPay. The server uses this to create one, and the admin panel to show an example.
// Every date is a 'YYYY-MM-DD' string in Indian time.
const DAY = 864e5;
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const addMonths = (y, m, n) => {
  const t = y * 12 + (m - 1) + n;
  return [Math.floor(t / 12), (t % 12) + 1];
};
export const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
export const todayIST = (now = Date.now()) => new Date(now + 5.5 * 36e5).toISOString().slice(0, 10);

/* rules: { firstPayment: 'now' | 'next', day: 0 (same date as the approval) or 1 to 28, months }
   Easebuzz needs the first monthly payment at least 2 days after the approval, on day 1 to 28.
   Nobody pays twice within 15 days: after a payment at approval, a date that is too close is skipped. */
export function autopayDates(today, { firstPayment, day, months }) {
  const [y, m, d] = today.split('-').map(Number);
  const on = day || Math.min(d, 28);
  const upfront = firstPayment === 'now';
  let [ny, nm] = addMonths(y, m, 1);
  if (iso(ny, nm, on) < addDays(today, upfront ? 15 : 5)) [ny, nm] = addMonths(y, m, 2);
  const debits = upfront ? months - 1 : months;
  const [ly, lm] = addMonths(ny, nm, debits - 1);
  const lastDebit = iso(ly, lm, on);
  return {
    start: today,
    upfront,
    firstDebit: iso(ny, nm, on),
    debits,
    lastDebit,
    end: addDays(lastDebit, 10), // room for a payment that is tried again
  };
}
