const enc = new TextEncoder();
const dec = new TextDecoder();

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const b64 = (buf) => {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function sign(env, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// signed, expiring value: used for the session cookie and OAuth state
export async function seal(env, purpose, value, ttlMs) {
  const body = `${value}.${Date.now() + ttlMs}`;
  return `${body}.${await sign(env, purpose + ':' + body)}`;
}
export async function unseal(env, purpose, token) {
  const [value, exp, mac] = String(token || '').split('.');
  if (!mac || !safeEqual(mac, await sign(env, `${purpose}:${value}.${exp}`)) || Number(exp) < Date.now()) return null;
  return value;
}

async function aesKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('tokens:' + env.APP_SECRET));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encrypt(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(JSON.stringify(obj)));
  return `${b64(iv)}.${b64(data)}`;
}
export async function decrypt(env, text) {
  const [iv, data] = text.split('.');
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(env), unb64(data))));
}

// platform call that throws a readable error; err.api=true means the platform answered with a refusal
export async function call(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 200) }; }
  if (!res.ok) {
    const msg = body.error?.error_user_msg || body.error?.message || body.error_message || body.error_description || body.raw || res.statusText;
    const err = new Error(`${res.status}: ${msg}`);
    err.api = res.status < 500;
    throw err;
  }
  return body;
}
