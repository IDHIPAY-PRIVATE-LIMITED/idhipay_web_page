// Easebuzz sends the merchant's browser here after the approval page, with a POST that we do not trust:
// the result on screen always comes from asking Easebuzz ourselves.
import { getAutoPay, isOurId } from './_lib/easebuzz.mjs';

const TEXT = {
  active: ['AutoPay is set up', m => `Your ${m.plan} payment of ₹${m.amount.toLocaleString('en-IN', { minimumFractionDigits: m.amount % 1 ? 2 : 0 })} is now collected automatically every month. You get a reminder before each payment.`],
  waiting: ['We are waiting for your bank', () => 'This can take a few minutes. The IDHIPAY team member with you will see the result.'],
  not_approved: ['AutoPay was not approved', () => 'No AutoPay was set up. Ask the IDHIPAY team member with you for a new link to try again.'],
  paused: ['This AutoPay is paused', () => 'Payments start again when you resume it in your UPI app.'],
  stopped: ['This AutoPay has stopped', () => 'No more payments are taken.'],
  finished: ['This AutoPay has finished', () => 'All its payments were taken.'],
};
const page = (status, m) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${TEXT[status][0]} | IDHIPAY</title>
<link rel="icon" href="/autopay-app/tile.svg" type="image/svg+xml">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anek+Latin:wdth,wght@75..125,300..800&display=swap">
<link rel="stylesheet" href="/page.css">
<link rel="stylesheet" href="/autopay-app/style.css">
${status === 'waiting' ? '<script type="module" src="/autopay-app/return.mjs"></script>\n' : ''}</head>
<body class="ap">
<main class="wrap ap-result" data-status="${status}" aria-live="polite">
  <img src="/autopay-app/tile.svg" width="56" height="56" alt="IDHIPAY">
  <h1 class="ap-title">${TEXT[status][0]}</h1>
  <p>${TEXT[status][1](m)}</p>
  <p class="ap-hint">You can pause or cancel AutoPay any time in your UPI app. Questions? Call <a href="tel:18002024627">1800 202 4627</a>.</p>
</main>
</body>
</html>`;
const escape = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export default {
  async fetch(request) {
    const id = new URL(request.url).searchParams.get('t');
    if (!isOurId(id)) return new Response(null, { status: 303, headers: { location: '/' } });
    if (request.method !== 'GET') return new Response(null, { status: 303, headers: { location: `/api/autopay-return?t=${id}` } });
    let found = { status: 'waiting', plan: '', amount: 0 };
    try { found = await getAutoPay(id); } catch { /* shown as waiting */ }
    return new Response(page(TEXT[found.status] ? found.status : 'waiting', { ...found, plan: escape(found.plan) }), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'x-robots-tag': 'noindex',
      },
    });
  },
};
