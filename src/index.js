import * as yt from './youtube.js';
import * as ig from './instagram.js';
import * as fb from './facebook.js';
import { tick, syncChannel, releaseMedia, ensureMetrics, ensureTrials } from './publisher.js';
import { nextSlots } from './slots.js';
import { json, HttpError, sign, safeEqual, seal, unseal } from './util.js';

const SESSION = 30 * 86400000;

const cookie = (req, name) => (req.headers.get('cookie') || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1];
const all = async (stmt) => (await stmt.all()).results;

async function channelById(env, id) {
  const c = await env.DB.prepare('SELECT * FROM channels WHERE id=?').bind(id).first();
  if (!c) throw new HttpError(404, 'Channel not found');
  return c;
}

const checkTime = (t) => {
  if (!Number.isFinite(t) || t < Date.now() + 15 * 60000) throw new HttpError(400, 'Pick a time at least 15 minutes from now.');
  if (t > Date.now() + 180 * 86400000) throw new HttpError(400, 'Pick a time within the next 6 months.');
};

// everything already published or queued on a channel, without counting a video twice
async function timeline(env, channelId) {
  const posts = await all(env.DB.prepare("SELECT publish_at AS at, external_id FROM posts WHERE channel_id=? AND status NOT IN ('failed','cancelled','uploading')").bind(channelId));
  await ensureMetrics(env);
  const history = await all(env.DB.prepare(`SELECT h.external_id, h.at, h.views, h.scheduled, m.likes, m.comments FROM history h
    LEFT JOIN metrics m ON m.channel_id=h.channel_id AND m.external_id=h.external_id WHERE h.channel_id=?`).bind(channelId));
  const ours = new Set(posts.map((p) => p.external_id).filter(Boolean));
  return { history, taken: [...posts.map((p) => p.at), ...history.filter((h) => !ours.has(h.external_id)).map((h) => h.at)] };
}

async function state(env) {
  const [brands, channels, posts] = await Promise.all([
    all(env.DB.prepare('SELECT * FROM brands ORDER BY id')),
    all(env.DB.prepare('SELECT id, brand_id, platform, name, per_day, synced_at, error FROM channels ORDER BY brand_id, platform')),
    all(env.DB.prepare(`SELECT id, channel_id, file_name, title, caption, publish_at, status, external_id, error FROM posts
      WHERE status != 'cancelled' AND (publish_at > ? OR status IN ('failed','check')) ORDER BY publish_at`).bind(Date.now() - 7 * 86400000)),
  ]);
  for (const c of channels) {
    const { taken, history } = await timeline(env, c.id);
    const future = taken.filter((t) => t > Date.now());
    c.queued = future.length;
    c.runs_out = future.length ? Math.max(...future) : null;
    c.past = history.filter((h) => !h.scheduled).length;
  }
  // videos scheduled directly in YouTube are read from the channel, so show them with the rest
  const studio = await all(env.DB.prepare(`SELECT channel_id, external_id, title, at AS publish_at FROM history
    WHERE scheduled=1 AND at > ? AND external_id NOT IN (SELECT external_id FROM posts WHERE external_id IS NOT NULL)`).bind(Date.now()));
  posts.push(...studio.map((s) => ({ ...s, id: null, status: 'handed' })));
  posts.sort((a, b) => a.publish_at - b.publish_at);
  return { brands, channels, posts };
}

async function suggest(env, items, held = []) {
  const offset = Number(env.TZ_OFFSET_MIN || 330);
  const wanted = {};
  for (const it of items) for (const c of it.channelIds) (wanted[c] ||= []).push(it.key);
  const out = [];
  const channels = [];
  for (const id of Object.keys(wanted)) channels.push(await channelById(env, Number(id)));
  channels.sort((a, b) => (a.platform === 'facebook') - (b.platform === 'facebook')); // Facebook follows Instagram
  for (const channel of channels) {
    let keys = wanted[channel.id];
    if (channel.platform === 'facebook') {
      keys = keys.filter((key) => {
        const twin = out.find((s) => s.key === key && s.platform === 'instagram' && s.brandId === channel.brand_id);
        if (twin) out.push({ key, channelId: channel.id, publishAt: twin.publishAt, reason: 'Same time as Instagram' });
        return !twin;
      });
    }
    const { taken, history } = await timeline(env, channel.id);
    taken.push(...held.filter((h) => h.channelId === channel.id).map((h) => h.at)); // planned on screen, not yet uploaded
    const slots = nextSlots({ count: keys.length, perDay: channel.per_day, taken, history, offsetMin: offset, now: Date.now(), platform: channel.platform });
    slots.forEach((s, i) => out.push({ key: keys[i], channelId: channel.id, platform: channel.platform, brandId: channel.brand_id, publishAt: s.at, reason: s.reason }));
  }
  return out;
}

async function api(req, env, url) {
  const path = url.pathname.slice(5);
  const method = req.method;

  if (path === 'login' && method === 'POST') {
    const { password } = await req.json();
    if (!env.APP_PASSWORD || !env.APP_SECRET) throw new HttpError(500, 'Set the APP_PASSWORD and APP_SECRET secrets first.');
    if (!safeEqual(await sign(env, 'pw:' + password), await sign(env, 'pw:' + env.APP_PASSWORD))) {
      await new Promise((r) => setTimeout(r, 1500));
      throw new HttpError(401, 'Wrong password');
    }
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('origin', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(url.origin).run();
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    return json({ ok: true }, 200, { 'set-cookie': `s=${await seal(env, 'session', 'me', SESSION)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION / 1000}${secure}` });
  }

  if ((await unseal(env, 'session', cookie(req, 's'))) !== 'me') throw new HttpError(401, 'Sign in');
  if (method !== 'GET' && req.headers.get('x-app') !== '1') throw new HttpError(403, 'Bad request origin');

  if (path === 'state') return json(await state(env));

  if (path === 'analytics') {
    await ensureMetrics(env);
    return json(await all(env.DB.prepare(
      `SELECT h.channel_id, h.external_id, h.at, h.title, h.views, m.likes, m.comments, m.url FROM history h
       LEFT JOIN metrics m ON m.channel_id=h.channel_id AND m.external_id=h.external_id
       WHERE h.scheduled=0 ORDER BY h.at DESC LIMIT 1000`)));
  }

  // Gemini passthrough: the browser builds the request, the key never leaves the server
  if (path === 'ai' && method === 'POST') {
    if (!env.GEMINI_API_KEY) throw new HttpError(400, 'No Gemini key set');
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY }, body: req.body, duplex: 'half',
    });
    return new Response(res.body, { status: res.status, headers: { 'content-type': 'application/json' } });
  }

  if (path === 'suggest' && method === 'POST') {
    const { items, held } = await req.json();
    return json(await suggest(env, items, held));
  }

  if (path === 'youtube/session' && method === 'POST') {
    const v = await req.json();
    const channel = await channelById(env, v.channelId);
    checkTime(v.publishAt);
    const title = String(v.title || '').replace(/[<>]/g, '').trim().slice(0, 100);
    if (!title) throw new HttpError(400, 'YouTube needs a title');
    const description = String(v.description || '').replace(/[<>]/g, '').slice(0, 4900);
    const uploadUrl = await yt.startUpload(env, channel, url.origin, { ...v, title, description });
    const row = await env.DB.prepare("INSERT INTO posts (channel_id, file_name, title, caption, publish_at, status, updated_at) VALUES (?,?,?,?,?,'uploading',?)")
      .bind(channel.id, String(v.fileName || ''), title, description, v.publishAt, Date.now()).run();
    return json({ postId: row.meta.last_row_id, uploadUrl });
  }

  if (path === 'youtube/done' && method === 'POST') {
    const { postId, videoId, error } = await req.json();
    await env.DB.prepare("UPDATE posts SET status=?, external_id=?, error=?, updated_at=? WHERE id=? AND status='uploading'")
      .bind(videoId ? 'handed' : 'check', videoId || null, videoId ? null : String(error || 'Upload interrupted'), Date.now(), postId).run();
    return json({ ok: true });
  }

  if (path === 'media/start' && method === 'POST') {
    const { name, type } = await req.json();
    const ext = /\.mov$/i.test(name) ? 'mov' : 'mp4';
    const upload = await env.MEDIA.createMultipartUpload(`${crypto.randomUUID()}.${ext}`, {
      httpMetadata: { contentType: type || (ext === 'mov' ? 'video/quicktime' : 'video/mp4') },
    });
    return json({ key: upload.key, uploadId: upload.uploadId });
  }
  if (path === 'media/part' && method === 'PUT') {
    const q = url.searchParams;
    const upload = env.MEDIA.resumeMultipartUpload(q.get('key'), q.get('uploadId'));
    return json(await upload.uploadPart(Number(q.get('n')), req.body));
  }
  if (path === 'media/complete' && method === 'POST') {
    const { key, uploadId, parts } = await req.json();
    await env.MEDIA.resumeMultipartUpload(key, uploadId).complete(parts);
    return json({ key });
  }

  if (path === 'instagram/schedule' && method === 'POST') {
    const v = await req.json();
    const channel = await channelById(env, v.channelId);
    if (channel.platform === 'youtube') throw new HttpError(400, 'Not an Instagram or Facebook account');
    checkTime(v.publishAt);
    if (!(await env.MEDIA.head(v.key))) throw new HttpError(400, 'Video upload not found');
    const caption = String(v.caption || '').slice(0, 2200);
    const row = await env.DB.prepare("INSERT INTO posts (channel_id, file_name, title, caption, publish_at, status, media_key, updated_at) VALUES (?,?,?,?,?,'scheduled',?,?)")
      .bind(channel.id, String(v.fileName || ''), caption.split('\n')[0].slice(0, 100), caption, v.publishAt, v.key, Date.now()).run();
    if (v.trial && channel.platform === 'instagram') {
      await ensureTrials(env);
      await env.DB.prepare('INSERT OR REPLACE INTO trials (post_id) VALUES (?)').bind(row.meta.last_row_id).run();
    }
    return json({ ok: true });
  }

  if (path === 'instagram/connect' && method === 'POST') {
    return json(await ig.connect(env, await req.json()));
  }
  if (path === 'facebook/connect' && method === 'POST') {
    return json(await fb.connect(env, await req.json()));
  }

  // a marker for something scheduled inside another app; PostQueue never publishes it
  if (path === 'posts/external' && method === 'POST') {
    const v = await req.json();
    const channel = await channelById(env, v.channelId);
    if (!(v.publishAt > Date.now())) throw new HttpError(400, 'Pick a time in the future');
    await env.DB.prepare("INSERT INTO posts (channel_id, title, publish_at, status, updated_at) VALUES (?,?,?,'external',?)")
      .bind(channel.id, String(v.title || '').trim().slice(0, 100) || 'Scheduled elsewhere', v.publishAt, Date.now()).run();
    return json({ ok: true });
  }

  let m;
  if ((m = path.match(/^posts\/(\d+)\/(cancel|reschedule)$/)) && method === 'POST') {
    const post = await env.DB.prepare('SELECT p.*, c.platform FROM posts p LEFT JOIN channels c ON c.id=p.channel_id WHERE p.id=?').bind(m[1]).first();
    if (!post) throw new HttpError(404, 'Post not found');
    if (m[2] === 'cancel') {
      if (post.status === 'handed') throw new HttpError(400, 'This one is already on YouTube. Change or delete it in YouTube Studio.');
      if (['preparing', 'publishing', 'finishing'].includes(post.status)) throw new HttpError(409, 'Publishing right now; try again in a minute.');
      await env.DB.prepare("UPDATE posts SET status='cancelled', updated_at=? WHERE id=?").bind(Date.now(), post.id).run();
      await releaseMedia(env, post.media_key);
    } else {
      const { publishAt } = await req.json();
      checkTime(publishAt);
      if (post.platform === 'youtube' || !['scheduled', 'failed', 'check'].includes(post.status)) throw new HttpError(400, 'Only queued or failed Reels can be moved here.');
      if (!(await env.MEDIA.head(post.media_key))) throw new HttpError(400, 'The video file is gone. Upload it again.');
      await env.DB.prepare("UPDATE posts SET status='scheduled', publish_at=?, attempts=0, container_id=NULL, error=NULL, updated_at=? WHERE id=?")
        .bind(publishAt, Date.now(), post.id).run();
    }
    return json({ ok: true });
  }

  if ((m = path.match(/^channels\/(\d+)\/sync$/)) && method === 'POST') {
    return json({ count: await syncChannel(env, await channelById(env, m[1])) });
  }
  if ((m = path.match(/^channels\/(\d+)$/)) && method === 'PATCH') {
    const { per_day } = await req.json();
    await env.DB.prepare('UPDATE channels SET per_day=? WHERE id=?').bind(Math.min(3, Math.max(0.25, Number(per_day) || 1)), m[1]).run();
    return json({ ok: true });
  }
  if ((m = path.match(/^channels\/(\d+)$/)) && method === 'DELETE') {
    const busy = await env.DB.prepare(`SELECT COUNT(*) AS n FROM posts WHERE channel_id=? AND status IN ('scheduled','preparing','processing','publishing','finishing')`).bind(m[1]).first();
    if (busy.n) throw new HttpError(400, 'Cancel this account’s queued Reels first.');
    await ensureMetrics(env);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM history WHERE channel_id=?').bind(m[1]),
      env.DB.prepare('DELETE FROM metrics WHERE channel_id=?').bind(m[1]),
      env.DB.prepare('DELETE FROM channels WHERE id=?').bind(m[1]),
    ]);
    return json({ ok: true });
  }
  if (path === 'brands' && method === 'POST') {
    const b = await req.json();
    if (!String(b.name || '').trim()) throw new HttpError(400, 'Brand needs a name');
    if (b.id) await env.DB.prepare('UPDATE brands SET name=?, voice=?, link=? WHERE id=?').bind(b.name, b.voice || '', b.link || '', b.id).run();
    else await env.DB.prepare('INSERT INTO brands (name, voice, link) VALUES (?,?,?)').bind(b.name, b.voice || '', b.link || '').run();
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found');
}

async function oauth(req, env, url) {
  const [, , platform, callback] = url.pathname.split('/');
  const provider = platform === 'youtube' ? yt : null;
  if (!provider) throw new HttpError(404, 'Not found');
  if ((await unseal(env, 'session', cookie(req, 's'))) !== 'me') return Response.redirect(url.origin + '/', 302);
  const redirect = `${url.origin}/auth/${platform}/callback`;
  if (!callback) {
    const brand = Number(url.searchParams.get('brand')) || 1;
    return Response.redirect(provider.authUrl(env, redirect, await seal(env, 'oauth', brand, 600000)), 302);
  }
  const brand = await unseal(env, 'oauth', url.searchParams.get('state'));
  const code = url.searchParams.get('code');
  if (!brand || !code) return Response.redirect(`${url.origin}/?error=${encodeURIComponent('Connection was cancelled or expired')}`, 302);
  try {
    await provider.connect(env, code.replace(/#_$/, ''), redirect, Number(brand));
    return Response.redirect(`${url.origin}/?connected=${platform}`, 302);
  } catch (e) {
    return Response.redirect(`${url.origin}/?error=${encodeURIComponent(e.message)}`, 302);
  }
}

// Instagram downloads the video from here using a signed, expiring link
async function media(req, env, url) {
  const key = url.pathname.slice(7);
  const exp = Number(url.searchParams.get('exp'));
  if (!(exp > Date.now()) || !safeEqual(url.searchParams.get('sig'), await sign(env, `media:${key}:${exp}`))) return new Response('Forbidden', { status: 403 });
  const object = await env.MEDIA.get(key, { range: req.headers });
  if (!object) return new Response('Not found', { status: 404 });
  const headers = new Headers({ 'accept-ranges': 'bytes' });
  object.writeHttpMetadata(headers);
  let status = 200;
  let length = object.size;
  if (req.headers.has('range') && object.range) {
    const offset = object.range.offset ?? object.size - object.range.suffix;
    length = object.range.length ?? object.size - offset;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    status = 206;
  }
  headers.set('content-length', String(length));
  return new Response(req.method === 'HEAD' ? null : object.body, { status, headers });
}

const PRIVACY = `<!doctype html><meta charset="utf-8"><title>PostQueue privacy</title><h1>Privacy</h1>
<p>PostQueue is a private tool used only by its owner to schedule videos to the owner's own YouTube channels, Instagram accounts and Facebook Pages.
It stores access tokens (encrypted), post details and view counts in the owner's own Cloudflare account, and shares them with no one.
Video files are deleted after publishing. Video content may be sent to the Google Gemini API to draft captions.
Access can be revoked at any time in Google, Instagram or Facebook account settings.</p>`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, env, url);
      if (url.pathname.startsWith('/auth/')) return await oauth(req, env, url);
      if (url.pathname.startsWith('/media/')) return await media(req, env, url);
      if (url.pathname === '/privacy') return new Response(PRIVACY, { headers: { 'content-type': 'text/html' } });
      return new Response('Not found', { status: 404 });
    } catch (e) {
      if (!e.status) console.error(e);
      return json({ error: e.message }, e.status || 500);
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(tick(env));
  },
};
