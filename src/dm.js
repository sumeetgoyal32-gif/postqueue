// "Comment a word, get the link in your DMs". Meta sends a webhook when someone comments;
// a matching rule sends that person one private reply (and can reply publicly under the comment).
import { HttpError, safeEqual } from './util.js';
import { privateReply, publicReply } from './instagram.js';

const DAY = 86400000;
// The webhook secret is kept apart from META_APP_SECRET, which also signs every API call (appsecret_proof)
// and breaks them if it belongs to a different Meta app than the tokens.
export const hookSecret = (env) => env.META_WEBHOOK_APP_SECRET || env.META_APP_SECRET;
export const DAILY_CAP = 100; // private replies per account per rolling 24 hours

export async function ensureDm(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS dm_rules (id INTEGER PRIMARY KEY, channel_id INTEGER NOT NULL, keyword TEXT NOT NULL,
      media_id TEXT, message TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS dm_log (comment_id TEXT PRIMARY KEY, rule_id INTEGER, channel_id INTEGER NOT NULL,
      at INTEGER NOT NULL, status TEXT NOT NULL, error TEXT)`),
  ]);
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function hmac(secret, text) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

// whole-word, case-insensitive: "link", "LINK!" and "send me the link" all match "link"; "linking" does not
export function hasKeyword(text, keyword) {
  const words = String(text || '').toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  const wanted = String(keyword || '').toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean);
  if (!wanted.length) return false;
  for (let i = 0; i + wanted.length <= words.length; i++) if (wanted.every((w, j) => words[i + j] === w)) return true;
  return false;
}

// Meta calls this address. GET proves we own it; POST carries comments, signed with the app secret.
export async function webhook(req, env) {
  if (!env.META_WEBHOOK_VERIFY_TOKEN || !hookSecret(env)) throw new HttpError(503, 'Not set up');
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && safeEqual(url.searchParams.get('hub.verify_token') || '', env.META_WEBHOOK_VERIFY_TOKEN);
    return ok ? new Response(url.searchParams.get('hub.challenge') || '', { status: 200 }) : new Response('Forbidden', { status: 403 });
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Not allowed');
  const raw = await req.text();
  const given = (req.headers.get('x-hub-signature-256') || '').replace(/^sha256=/, '');
  if (!given || !safeEqual(given, await hmac(hookSecret(env), raw))) return new Response('Forbidden', { status: 403 });
  let body;
  try { body = JSON.parse(raw); } catch { return new Response('Bad request', { status: 400 }); }
  await ensureDm(env);
  let handled = 0;
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== 'comments' || handled >= 10) continue;
      handled += (await onComment(env, String(entry.id), change.value || {})) ? 1 : 0;
    }
  }
  return new Response('ok', { status: 200 }); // always answer fast; Meta retries on errors
}

async function onComment(env, accountId, c) {
  const commentId = String(c.id || '');
  const text = String(c.text || '');
  if (!commentId || !text || c.parent_id) return false; // top-level comments only: no loops, no reply chains
  if (c.from?.id && String(c.from.id) === accountId) return false; // never answer ourselves
  const channel = await env.DB.prepare("SELECT * FROM channels WHERE platform='instagram' AND external_id=?").bind(accountId).first();
  if (!channel) return false;
  const rules = (await env.DB.prepare('SELECT * FROM dm_rules WHERE channel_id=? AND enabled=1 ORDER BY id').bind(channel.id).all()).results;
  const mediaId = c.media?.id ? String(c.media.id) : null;
  const rule = rules.find((r) => hasKeyword(text, r.keyword) && (!r.media_id || r.media_id === mediaId));
  if (!rule) return false;
  // claim the comment first: a repeated webhook can never send a second message
  const claim = await env.DB.prepare("INSERT OR IGNORE INTO dm_log (comment_id, rule_id, channel_id, at, status) VALUES (?,?,?,?, 'sending')").bind(commentId, rule.id, channel.id, Date.now()).run();
  if (!claim.meta?.changes) return false;
  const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM dm_log WHERE channel_id=? AND status='sent' AND at>?").bind(channel.id, Date.now() - DAY).first();
  const set = (status, error = null) => env.DB.prepare('UPDATE dm_log SET status=?, error=? WHERE comment_id=?').bind(status, error, commentId).run();
  if (sent.n >= DAILY_CAP) { await set('skipped', `Daily limit of ${DAILY_CAP} messages reached`); return true; }
  try {
    await privateReply(env, channel, commentId, rule.message);
  } catch (e) {
    await set('failed', String(e.message).slice(0, 300)); // never retried by itself: the person may already have it
    return true;
  }
  await set('sent');
  if (rule.reply) await publicReply(env, channel, commentId, rule.reply).catch(() => {}); // optional extra; a failure here changes nothing
  return true;
}

// ---------- screens: rules and recent results ----------
export async function overview(env, origin) {
  await ensureDm(env);
  const rules = (await env.DB.prepare(`SELECT r.*, c.name AS account FROM dm_rules r JOIN channels c ON c.id=r.channel_id ORDER BY r.id`).all()).results;
  const log = (await env.DB.prepare(`SELECT l.comment_id, l.at, l.status, l.error, r.keyword, c.name AS account FROM dm_log l
    LEFT JOIN dm_rules r ON r.id=l.rule_id LEFT JOIN channels c ON c.id=l.channel_id ORDER BY l.at DESC LIMIT 20`).all()).results;
  const posts = (await env.DB.prepare(`SELECT h.channel_id, h.external_id, h.title, h.at FROM history h JOIN channels c ON c.id=h.channel_id
    WHERE c.platform='instagram' AND c.external_id NOT LIKE 'manual:%' AND h.scheduled=0 ORDER BY h.at DESC LIMIT 60`).all()).results;
  return {
    url: `${origin}/webhooks/instagram`,
    secrets: { verifyToken: !!env.META_WEBHOOK_VERIFY_TOKEN, appSecret: !!hookSecret(env) },
    cap: DAILY_CAP, rules, log, posts,
  };
}

export async function saveRule(env, v) {
  await ensureDm(env);
  const keyword = String(v.keyword || '').trim().slice(0, 40);
  const message = String(v.message || '').trim().slice(0, 900);
  const reply = String(v.reply || '').trim().slice(0, 300);
  if (!/[\p{L}\p{N}]/u.test(keyword)) throw new HttpError(400, 'Type the word people will comment, for example LINK');
  if (message.length < 5) throw new HttpError(400, 'Write the message people will receive');
  const channel = await env.DB.prepare("SELECT id FROM channels WHERE id=? AND platform='instagram' AND external_id NOT LIKE 'manual:%'").bind(v.channelId).first();
  if (!channel) throw new HttpError(400, 'Pick a connected Instagram account');
  const media = v.mediaId ? String(v.mediaId).replace(/\D/g, '') || null : null;
  const enabled = v.enabled === false ? 0 : 1;
  if (v.id) {
    const res = await env.DB.prepare('UPDATE dm_rules SET channel_id=?, keyword=?, media_id=?, message=?, reply=?, enabled=? WHERE id=?').bind(channel.id, keyword, media, message, reply, enabled, v.id).run();
    if (!res.meta?.changes) throw new HttpError(404, 'Rule not found');
    return { id: v.id };
  }
  const row = await env.DB.prepare('INSERT INTO dm_rules (channel_id, keyword, media_id, message, reply, enabled) VALUES (?,?,?,?,?,?)').bind(channel.id, keyword, media, message, reply, enabled).run();
  return { id: row.meta.last_row_id };
}

export async function deleteRule(env, id) {
  await ensureDm(env);
  await env.DB.prepare('DELETE FROM dm_rules WHERE id=?').bind(id).run();
}
