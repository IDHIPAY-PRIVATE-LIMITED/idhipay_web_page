// Settings, team and sign-ins live in Upstash Redis (Vercel > Storage), over its REST API.
// Merchant details are never stored here: Easebuzz keeps the AutoPay records.
export const env = name => (process.env[name] || '').trim(); // a pasted value can end with a space
const url = () => env('KV_REST_API_URL') || env('UPSTASH_REDIS_REST_URL');
const token = () => env('KV_REST_API_TOKEN') || env('UPSTASH_REDIS_REST_TOKEN');

export const hasStore = () => Boolean(url() && token());

export async function redis(...command) {
  const res = await fetch(url(), {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(8000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(`store ${command[0]}: ${body.error || res.status}`);
  return body.result;
}

export const readJSON = async key => {
  const v = await redis('GET', key);
  return v ? JSON.parse(v) : null;
};
export const writeJSON = (key, value) => redis('SET', key, JSON.stringify(value));
