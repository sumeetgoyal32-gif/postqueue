// Runs every minute: publishes due Reels and refreshes stats.
import * as ig from './instagram.js';
import * as yt from './youtube.js';
import * as fb from './facebook.js';
import { sign } from './util.js';
import { ensureExtras, getExtra, chores } from './extras.js';

const MIN = 60000;
const PREP = 10 * MIN;          // create the container this long before publish time
const TOO_LATE = 6 * 60 * MIN;  // never publish something this stale

export async function mediaUrl(env, origin, key) {
  const exp = Date.now() + 6 * 60 * MIN;
  return `${origin}/media/${key}?exp=${exp}&sig=${await sign(env, `media:${key}:${exp}`)}`;
}

const set = (env, id, fields) => {
  const keys = Object.keys(fields);
  return env.DB.prepare(`UPDATE posts SET ${keys.map((k) => k + '=?').join(', ')}, updated_at=? WHERE id=?`)
    .bind(...keys.map((k) => fields[k]), Date.now(), id).run();
};

// move a post from one state to another only if nobody else already did
const claim = async (env, id, from, to) =>
  (await env.DB.prepare('UPDATE posts SET status=?, updated_at=? WHERE id=? AND status=?').bind(to, Date.now(), id, from).run()).meta.changes === 1;

export async function releaseMedia(env, key) {
  if (!key) return;
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM posts WHERE media_key=? AND status NOT IN ('published','cancelled')").bind(key).first();
  if (!row.n) await env.MEDIA.delete(key);
}

async function step(env, post, now) {
  const channel = await env.DB.prepare('SELECT * FROM channels WHERE id=?').bind(post.channel_id).first();
  if (!channel) return set(env, post.id, { status: 'failed', error: 'Channel was disconnected' });
  const origin = (await env.DB.prepare("SELECT value FROM settings WHERE key='origin'").first())?.value;

  const facebook = channel.platform === 'facebook';
  if (post.status === 'scheduled') {
    if (now - post.publish_at > TOO_LATE) return set(env, post.id, { status: 'failed', error: 'Missed its time by over 6 hours. Pick a new time.' });
    if (!(await claim(env, post.id, 'scheduled', 'preparing'))) return;
    try {
      const url = await mediaUrl(env, origin, post.media_key);
      await ensureTrials(env);
      const trial = !!(await env.DB.prepare('SELECT post_id FROM trials WHERE post_id=?').bind(post.id).first());
      await ensureExtras(env);
      const extra = await getExtra(env, post.id);
      const extras = extra.ig_opts ? JSON.parse(extra.ig_opts) : null;
      const options = { trial, story: !!extra.story, coverMs: extra.cover_ms, collaborators: extra.collaborators ? JSON.parse(extra.collaborators) : [], extras };
      let id; let warning = null;
      if (facebook) id = await fb.createReel(env, channel, url);
      else {
        try { id = await ig.createReel(env, channel, url, post.caption, options); }
        catch (e) {
          // the optional extras (location, tags, audio name, AI label) must never stop a post: send it plain and say why
          if (!extras || !e.api) throw e;
          id = await ig.createReel(env, channel, url, post.caption, { ...options, extras: null });
          warning = `Posted without the extra options, Instagram refused them: ${e.message}`;
        }
      }
      await set(env, post.id, { status: 'processing', container_id: id, attempts: 0, error: warning });
    } catch (e) {
      const attempts = post.attempts + 1;
      await set(env, post.id, { status: attempts >= 5 ? 'failed' : 'scheduled', attempts, error: e.message });
    }
    return;
  }
  if (facebook) return stepFacebook(env, channel, post, now);

  // processing
  try {
    const s = await ig.containerStatus(env, channel, post.container_id);
    if (s.status_code === 'PUBLISHED') {
      await set(env, post.id, { status: 'published', error: null });
      return releaseMedia(env, post.media_key);
    }
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') {
      return set(env, post.id, { status: 'failed', error: `Instagram could not process the video: ${s.status || s.status_code}` });
    }
    if (s.status_code !== 'FINISHED') {
      if (now - post.publish_at > 60 * MIN) return set(env, post.id, { status: 'failed', error: 'Instagram was still processing after an hour' });
      return;
    }
    if (now < post.publish_at) return;
  } catch (e) {
    if (now - post.publish_at > 60 * MIN) await set(env, post.id, { status: 'failed', error: e.message });
    return;
  }
  if (!(await claim(env, post.id, 'processing', 'publishing'))) return;
  try {
    const id = await ig.publish(env, channel, post.container_id);
    await set(env, post.id, { status: 'published', external_id: id, error: null });
    await releaseMedia(env, post.media_key);
  } catch (e) {
    // a refusal is safe to retry by hand; a timeout may have posted, so never auto-retry it
    await set(env, post.id, { status: e.api ? 'failed' : 'check', error: e.message });
  }
}

async function stepFacebook(env, channel, post, now) {
  const late = now - post.publish_at > 60 * MIN;
  try {
    const s = await fb.videoStatus(env, channel, post.container_id);
    const phases = [s.uploading_phase, s.processing_phase, s.publishing_phase];
    const broken = phases.find((p) => p?.status === 'error');
    if (broken || s.video_status === 'error') {
      return set(env, post.id, { status: 'failed', error: `Facebook could not process the video: ${broken?.error?.message || s.video_status}` });
    }
    if (post.status === 'finishing') {
      if (s.publishing_phase?.status === 'complete') {
        await set(env, post.id, { status: 'published', error: null });
        return releaseMedia(env, post.media_key);
      }
      if (late) await set(env, post.id, { status: 'check', error: 'Sent to Facebook but not confirmed after an hour' });
      return;
    }
    if (s.uploading_phase?.status !== 'complete') {
      if (late) await set(env, post.id, { status: 'failed', error: 'Facebook was still fetching the video after an hour' });
      return;
    }
  } catch (e) {
    if (late) await set(env, post.id, { status: post.status === 'finishing' ? 'check' : 'failed', error: e.message });
    return;
  }
  if (now < post.publish_at || !(await claim(env, post.id, 'processing', 'publishing'))) return;
  try {
    await fb.publish(env, channel, post.container_id, post.caption);
    await set(env, post.id, { status: 'finishing', external_id: post.container_id, error: null });
  } catch (e) {
    await set(env, post.id, { status: e.api ? 'failed' : 'check', error: e.message });
  }
}

// created on demand so an existing install needs no database step after updating
export const ensureMetrics = (env) => env.DB.prepare(
  'CREATE TABLE IF NOT EXISTS metrics (channel_id INTEGER NOT NULL, external_id TEXT NOT NULL, likes INTEGER, comments INTEGER, url TEXT, PRIMARY KEY (channel_id, external_id))'
).run();

export const ensureTrials = (env) => env.DB.prepare('CREATE TABLE IF NOT EXISTS trials (post_id INTEGER PRIMARY KEY)').run();

export async function syncChannel(env, channel) {
  if (String(channel.external_id).startsWith('manual:')) return 0;
  await ensureMetrics(env);
  const rows = await { youtube: yt, instagram: ig, facebook: fb }[channel.platform].history(env, channel);
  const stmts = [env.DB.prepare('DELETE FROM history WHERE channel_id=? AND scheduled=1').bind(channel.id)];
  for (const r of rows) {
    stmts.push(env.DB.prepare(
      `INSERT INTO history (channel_id, external_id, at, views, scheduled, title) VALUES (?,?,?,?,?,?)
       ON CONFLICT(channel_id, external_id) DO UPDATE SET at=excluded.at, views=excluded.views, scheduled=excluded.scheduled, title=excluded.title`
    ).bind(channel.id, r.id, r.at, r.views, r.scheduled, r.title));
    stmts.push(env.DB.prepare('INSERT OR REPLACE INTO metrics (channel_id, external_id, likes, comments, url) VALUES (?,?,?,?,?)')
      .bind(channel.id, r.id, r.likes ?? null, r.comments ?? null, r.url ?? null));
  }
  stmts.push(env.DB.prepare('UPDATE channels SET synced_at=?, error=? WHERE id=?').bind(Date.now(), rows.warning || null, channel.id));
  await env.DB.batch(stmts);
  return rows.length;
}

export async function tick(env, now = Date.now()) {
  // anything stuck mid-call (worker died) is surfaced, not repeated
  await env.DB.prepare("UPDATE posts SET status='check', error='Interrupted while publishing' WHERE status='publishing' AND updated_at<?").bind(now - 10 * MIN).run();
  await env.DB.prepare("UPDATE posts SET status='scheduled' WHERE status='preparing' AND updated_at<?").bind(now - 10 * MIN).run();
  await env.DB.prepare("UPDATE posts SET status='published' WHERE status='handed' AND publish_at<?").bind(now).run(); // YouTube publishes these itself
  // once its time passes, the real post is read from the account and the marker is dropped
  // a manual account has no login to read from, so its past posts stay as a record instead
  await env.DB.prepare("UPDATE posts SET status='published' WHERE status='external' AND publish_at<? AND channel_id IN (SELECT id FROM channels WHERE external_id LIKE 'manual:%')").bind(now).run();
  await env.DB.prepare("UPDATE posts SET status='cancelled' WHERE status='external' AND publish_at<?").bind(now).run();

  const { results } = await env.DB.prepare(
    `SELECT * FROM posts WHERE status IN ('processing','finishing') OR (status='scheduled' AND publish_at<=?) ORDER BY publish_at LIMIT 6`
  ).bind(now + PREP).all();
  for (const post of results) await step(env, post, now);
  await chores(env, now, results.length > 0);
  if (results.length) return; // stay inside the free plan's per-run request limit

  const channel = await env.DB.prepare("SELECT * FROM channels WHERE synced_at<? AND external_id NOT LIKE 'manual:%' ORDER BY synced_at LIMIT 1").bind(now - 12 * 60 * MIN).first();
  if (!channel) return;
  try {
    await syncChannel(env, channel);
  } catch (e) {
    await env.DB.prepare('UPDATE channels SET synced_at=?, error=? WHERE id=?').bind(now, e.message, channel.id).run();
  }
}
