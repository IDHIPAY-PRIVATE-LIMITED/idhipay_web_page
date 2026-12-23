import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { env, readJSON, redis } from './store.mjs';
import { Problem } from './http.mjs';

export const sha256 = text => createHash('sha256').update(text).digest('hex');
const same = (a, b) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

/* ---------- admin password (ADMIN_PASSWORD in Vercel) ---------- */
export const MIN_PASSWORD = 12;
// 'short' is safe to show: nobody can sign in with a short password, so it opens nothing.
export const passwordState = () => {
  const { length } = env('ADMIN_PASSWORD');
  return !length ? 'missing' : length < MIN_PASSWORD ? 'short' : 'ok';
};
export const hasPassword = () => passwordState() === 'ok';
export const checkPassword = input => hasPassword() && same(String(input).trim(), env('ADMIN_PASSWORD'));
// Changing the password signs every admin out.
export const passwordMark = () => sha256(`mark:${env('ADMIN_PASSWORD')}`).slice(0, 16);

/* ---------- team PINs ---------- */
export const newPin = () => String(randomInt(0, 1e6)).padStart(6, '0');
export const hashPin = pin => {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: scryptSync(pin, salt, 32).toString('hex') };
};
const NOBODY = { salt: '00', hash: '00'.repeat(32) };
export const checkPin = (pin, stored) => { // takes as long for an unknown number as for a known one
  const { salt, hash } = stored || NOBODY;
  const ok = timingSafeEqual(scryptSync(String(pin), salt, 32), Buffer.from(hash, 'hex'));
  return Boolean(stored) && ok;
};

/* ---------- limits on wrong tries ---------- */
export const ipOf = request => request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
export async function limit(name, max, seconds) { // counts the try first, so parallel guesses cannot slip through
  const key = `autopay:try:${sha256(name).slice(0, 32)}`;
  await redis('SET', key, 0, 'EX', seconds, 'NX');
  if (await redis('INCR', key) > max) throw new Problem(429, 'wait', `Too many tries. Wait ${Math.round(seconds / 60)} minutes and try again.`);
  return () => redis('DEL', key);
}

/* ---------- sign-ins: a random token in an HttpOnly cookie, its hash in the store ---------- */
const cookie = (name, value, seconds) => `${name}=${value}; Path=/api; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`;
const tokenOf = (request, name) => {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{43})(?:;|$)`));
  return m ? m[1] : null;
};
const sessionKey = token => `autopay:session:${sha256(token)}`;

export async function signIn(name, data, hours) {
  const token = randomBytes(32).toString('base64url');
  await redis('SET', sessionKey(token), JSON.stringify(data), 'EX', hours * 3600);
  return cookie(name, token, hours * 3600);
}
export async function signedIn(request, name) {
  const token = tokenOf(request, name);
  return token ? readJSON(sessionKey(token)) : null;
}
export async function signOut(request, name) {
  const token = tokenOf(request, name);
  if (token) await redis('DEL', sessionKey(token));
  return cookie(name, '', 0);
}

/* ---------- a private label for "this merchant and plan", so no phone number is stored ---------- */
export async function merchantMark(phone, planId) {
  await redis('SET', 'autopay:pepper', randomBytes(32).toString('hex'), 'NX');
  return createHmac('sha256', await redis('GET', 'autopay:pepper')).update(`${phone}|${planId}`).digest('hex').slice(0, 40);
}
