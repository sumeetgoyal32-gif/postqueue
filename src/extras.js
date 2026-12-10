// Everything that works with the logins already connected: per-post options, cover images,
// a check that YouTube really published, failure alerts and tracked bio links.
import * as yt from './youtube.js';
import { HttpError } from './util.js';

const MIN = 60000;
const DAY = 86400000;

// created on demand so an existing install needs no database step after updating
let upgraded = false;
export async function ensureExtras(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS post_extra (post_id INTEGER PRIMARY KEY, cover_ms INTEGER, thumb_key TEXT,
      collaborators TEXT, story INTEGER, checked INTEGER, alerted INTEGER, ig_opts TEXT)`),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS clicks (channel_id INTEGER NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (channel_id, day))'),
  ]);
  // installs made before extra Instagram options existed: add the column once
  if (!upgraded) {
    await env.DB.prepare('ALTER TABLE post_extra ADD COLUMN ig_opts TEXT').run().catch(() => {});
    upgraded = true;
  }
}

export async function setExtra(env, postId, fields) {
  const keys = Object.keys(fields);
  await env.DB.prepare(`INSERT INTO post_extra (post_id, ${keys.join(', ')}) VALUES (?, ${keys.map(() => '?').join(', ')})
    ON CONFLICT(post_id) DO UPDATE SET ${keys.map((k) => `${k}=excluded.${k}`).join(', ')}`)
    .bind(postId, ...keys.map((k) => fields[k])).run();
}

export const getExtra = async (env, postId) => (await env.DB.prepare('SELECT * FROM post_extra WHERE post_id=?').bind(postId).first()) || {};

export const usernames = (text) => String(text || '').split(/[,\s]+/).map((s) => s.replace(/^@/, '').trim()).filter((s) => /^[\w.]{1,30}$/.test(s)).slice(0, 3);

// usernames to tag, up to `max`
export const tagNames = (text, max = 10) => String(text || '').split(/[,\s]+/).map((s) => s.replace(/^@/, '').trim()).filter((s) => /^[\w.]{1,30}$/.test(s)).slice(0, max);

// optional Instagram extras, checked here so a typo cannot reach Meta
export function cleanIgOpts(v) {
  const o = {};
  const location = String(v.locationId || '').replace(/\D/g, '');
  if (location.length >= 5 && location.length <= 20) o.location = location;
  const tags = tagNames(v.userTags);
  if (tags.length) o.userTags = tags;
  const audio = String(v.audioName || '').replace(/[<>]/g, '').trim().slice(0, 100);
  if (audio) o.audioName = audio;
  if (v.aiLabel) o.ai = true;
  return Object.keys(o).length ? o : null;
}

const rows = async (stmt) => (await stmt.all()).results;
const channelOf = (env, id) => env.DB.prepare('SELECT * FROM channels WHERE id=?').bind(id).first();
const note = (env, id, error) => env.DB.prepare('UPDATE posts SET error=?, updated_at=? WHERE id=?').bind(error, Date.now(), id).run();

// a YouTube cover can only be set once YouTube has finished processing the video
async function covers(env, now) {
  const due = await rows(env.DB.prepare(`SELECT p.id, p.channel_id, p.external_id, p.publish_at, e.thumb_key FROM post_extra e
    JOIN posts p ON p.id=e.post_id WHERE e.thumb_key IS NOT NULL AND p.external_id IS NOT NULL AND p.status IN ('handed','published')
    ORDER BY p.publish_at LIMIT 2`));
  for (const post of due) {
    const done = async (error) => {
      if (error) await note(env, post.id, error);
      await env.MEDIA.delete(post.thumb_key);
      await setExtra(env, post.id, { thumb_key: null });
    };
    try {
      const channel = await channelOf(env, post.channel_id);
      const video = await yt.videoState(env, channel, post.external_id);
      if (video?.processingDetails?.processingStatus !== 'succeeded') {
        if (now - post.publish_at > DAY) await done('Cover not applied: YouTube never finished processing');
        continue;
      }
      const image = await env.MEDIA.get(post.thumb_key);
      if (!image) { await done(); continue; }
      await yt.setThumbnail(env, channel, post.external_id, image.body);
      await done();
    } catch (e) {
      if (e.api) await done(`Cover not applied (${e.message}). Custom covers need a verified channel.`);
    }
  }
}

// YouTube publishes by itself, so confirm that it actually did
async function verify(env, now) {
  const due = await rows(env.DB.prepare(`SELECT p.id, p.channel_id, p.external_id FROM posts p JOIN channels c ON c.id=p.channel_id
    LEFT JOIN post_extra e ON e.post_id=p.id WHERE c.platform='youtube' AND p.status='published' AND p.external_id IS NOT NULL
    AND p.publish_at<? AND p.publish_at>? AND e.checked IS NULL LIMIT 3`).bind(now - 10 * MIN, now - 2 * DAY));
  for (const post of due) {
    try {
      const video = await yt.videoState(env, await channelOf(env, post.channel_id), post.external_id);
      const s = video?.status;
      const problem = !s ? 'YouTube no longer has this video'
        : ['rejected', 'failed', 'deleted'].includes(s.uploadStatus) ? `YouTube ${s.uploadStatus} it: ${s.rejectionReason || s.failureReason || 'no reason given'}`
          : s.privacyStatus !== 'public' ? `Still ${s.privacyStatus} on YouTube after its publish time` : null;
      if (problem) await env.DB.prepare("UPDATE posts SET status='check', error=?, updated_at=? WHERE id=?").bind(problem, now, post.id).run();
      await setExtra(env, post.id, { checked: 1 });
    } catch (e) { console.error('check failed', e.message); }
  }
}

const setting = async (env, key) => (await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(key).first())?.value;
const saveSetting = (env, key, value) => env.DB.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, value).run();

// Discord and Slack want JSON; ntfy and most others take plain text
export async function send(url, text) {
  const host = new URL(url).hostname;
  const body = /discord(app)?\.com$/.test(host) ? { content: text } : /slack\.com$/.test(host) ? { text } : null;
  const res = await fetch(url, { method: 'POST', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : text });
  if (!res.ok) throw new HttpError(502, `The alert address answered ${res.status}`);
}

export async function saveAlerts(env, url) {
  url = String(url || '').trim();
  if (url) {
    if (!/^https:\/\//.test(url) || !URL.canParse(url)) throw new HttpError(400, 'Paste a full https:// address');
    await send(url, 'PostQueue alerts are on. You will hear from this if a post fails.');
    // only new problems from here on
    for (const p of await rows(env.DB.prepare("SELECT id FROM posts WHERE status IN ('failed','check')"))) await setExtra(env, p.id, { alerted: 1 });
  }
  await saveSetting(env, 'alert_url', url);
}

async function alerts(env, now) {
  const url = await setting(env, 'alert_url');
  if (!url) return;
  const bad = await rows(env.DB.prepare(`SELECT p.id, p.title, p.error, c.name FROM posts p LEFT JOIN channels c ON c.id=p.channel_id
    LEFT JOIN post_extra e ON e.post_id=p.id WHERE p.status IN ('failed','check') AND e.alerted IS NULL LIMIT 5`));
  if (bad.length) {
    await send(url, bad.map((p) => `PostQueue: "${p.title}" on ${p.name || 'a removed account'} needs you. ${p.error || ''}`).join('\n'));
    for (const p of bad) await setExtra(env, p.id, { alerted: 1 });
  }
  // once a day after 9am local time: accounts about to run out of videos
  const local = new Date(now + Number(env.TZ_OFFSET_MIN || 330) * MIN);
  const today = local.toISOString().slice(0, 10);
  if (local.getUTCHours() < 9 || (await setting(env, 'low_day')) === today) return;
  const low = await rows(env.DB.prepare(`SELECT name FROM channels c WHERE platform!='facebook'
    AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.channel_id=c.id AND p.publish_at>?1 AND p.status IN ('scheduled','processing','handed','external'))
    AND NOT EXISTS (SELECT 1 FROM history h WHERE h.channel_id=c.id AND h.scheduled=1 AND h.at>?1)`).bind(now + 2 * DAY));
  if (low.length) await send(url, `PostQueue: nothing queued beyond 2 days for ${low.map((c) => c.name).join(', ')}. Add videos.`);
  await saveSetting(env, 'low_day', today);
}

export async function chores(env, now, busy) {
  await ensureExtras(env);
  // when a Reel is being published, keep only the alert so the run stays inside the free plan's limits
  for (const job of busy ? [alerts] : [alerts, covers, verify]) {
    try { await job(env, now); } catch (e) { console.error(job.name, e.message); }
  }
}

// public redirect for a profile link: counts the visit, tags it, then sends the visitor to the brand's own link
export async function go(req, env, url) {
  const id = Number(url.pathname.split('/')[2]);
  const row = await env.DB.prepare('SELECT c.platform, c.name, b.link FROM channels c JOIN brands b ON b.id=c.brand_id WHERE c.id=?').bind(id || 0).first();
  if (!row?.link?.trim()) return new Response('Not found', { status: 404 });
  const target = new URL(/^https?:\/\//i.test(row.link.trim()) ? row.link.trim() : 'https://' + row.link.trim());
  for (const [k, v] of [['utm_source', row.platform], ['utm_medium', 'social'], ['utm_campaign', row.name]]) target.searchParams.set(k, v);
  if (req.method === 'GET' && !/bot|crawl|spider|preview|externalhit/i.test(req.headers.get('user-agent') || '')) {
    await ensureExtras(env);
    await env.DB.prepare('INSERT INTO clicks (channel_id, day, n) VALUES (?,?,1) ON CONFLICT(channel_id, day) DO UPDATE SET n=n+1')
      .bind(id, new Date().toISOString().slice(0, 10)).run();
  }
  return new Response(null, { status: 302, headers: { location: target.href, 'cache-control': 'no-store' } });
}
