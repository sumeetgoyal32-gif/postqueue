import * as yt from './youtube.js';
import * as ig from './instagram.js';
import * as fb from './facebook.js';
import { tick, syncChannel, releaseMedia, ensureMetrics, ensureTrials } from './publisher.js';
import { nextSlots, slotOnDay, dayAllowed } from './slots.js';
import * as pairing from './pairs.js';
import * as mcp from './mcp.js';
import * as dm from './dm.js';
import { ensureExtras, setExtra, getExtra, usernames, cleanIgOpts, saveAlerts, go } from './extras.js';
import { json, HttpError, sign, safeEqual, seal, unseal } from './util.js';

const SESSION = 30 * 86400000;

const cookie = (req, name) => (req.headers.get('cookie') || '').match(new RegExp(`(?:^|; )${name}=([^;]+)`))?.[1];
const all = async (stmt) => (await stmt.all()).results;

async function channelById(env, id) {
  const c = await env.DB.prepare('SELECT * FROM channels WHERE id=?').bind(id).first();
  if (!c) throw new HttpError(404, 'Channel not found');
  return c;
}

// an account with no login: only used to keep its schedule on the calendar
const manual = (c) => String(c.external_id).startsWith('manual:');
const checkTime = (t) => {
  if (!Number.isFinite(t) || t < Date.now() + 15 * 60000) throw new HttpError(400, 'Pick a time at least 15 minutes from now.');
  if (t > Date.now() + 180 * 86400000) throw new HttpError(400, 'Pick a time within the next 6 months.');
};

// everything already published or queued on a channel, without counting a video twice
async function timeline(env, channelId) {
  await ensureExtras(env);
  // a Story share is not a second video, so it does not fill a slot
  const posts = await all(env.DB.prepare(`SELECT publish_at AS at, external_id FROM posts WHERE channel_id=? AND status NOT IN ('failed','cancelled','uploading')
    AND id NOT IN (SELECT post_id FROM post_extra WHERE story=1)`).bind(channelId));
  await ensureMetrics(env);
  const history = await all(env.DB.prepare(`SELECT h.external_id, h.at, h.views, h.scheduled, m.likes, m.comments FROM history h
    LEFT JOIN metrics m ON m.channel_id=h.channel_id AND m.external_id=h.external_id WHERE h.channel_id=?`).bind(channelId));
  const ours = new Set(posts.map((p) => p.external_id).filter(Boolean));
  return { history, taken: [...posts.map((p) => p.at), ...history.filter((h) => !ours.has(h.external_id)).map((h) => h.at)] };
}

// Stretches of 3 or more empty days between today and the last queued post.
function gaps(taken, offsetMin) {
  const DAY = 86400000;
  const local = (t) => Math.floor((t + offsetMin * 60000) / DAY);
  const today = local(Date.now());
  const days = [...new Set(taken.map(local))].sort((a, b) => a - b);
  const out = [];
  let prev = Math.max(...days.filter((d) => d < today), today - 1);
  for (const d of days.filter((x) => x >= today)) {
    if (d - prev - 1 >= 3) out.push({ from: (prev + 1) * DAY - offsetMin * 60000, days: d - prev - 1 });
    prev = d;
  }
  return out;
}

async function state(env) {
  const offset = Number(env.TZ_OFFSET_MIN || 330);
  const [brands, channels, posts] = await Promise.all([
    all(env.DB.prepare('SELECT * FROM brands ORDER BY id')),
    all(env.DB.prepare("SELECT id, brand_id, platform, name, per_day, synced_at, error, external_id LIKE 'manual:%' AS manual FROM channels ORDER BY brand_id, platform")),
    all(env.DB.prepare(`SELECT id, channel_id, file_name, title, caption, publish_at, status, external_id, error FROM posts
      WHERE status != 'cancelled' AND (publish_at > ? OR status IN ('failed','check')) ORDER BY publish_at`).bind(Date.now() - 7 * 86400000)),
  ]);
  for (const c of channels) {
    const { taken, history } = await timeline(env, c.id);
    const future = taken.filter((t) => t > Date.now());
    c.queued = future.length;
    c.runs_out = future.length ? Math.max(...future) : null;
    c.past = history.filter((h) => !h.scheduled).length;
    c.gaps = c.manual ? [] : gaps(taken, offset);
  }
  // videos scheduled directly in YouTube are read from the channel, so show them with the rest
  const studio = await all(env.DB.prepare(`SELECT channel_id, external_id, title, at AS publish_at FROM history
    WHERE scheduled=1 AND at > ? AND external_id NOT IN (SELECT external_id FROM posts WHERE external_id IS NOT NULL)`).bind(Date.now()));
  posts.push(...studio.map((s) => ({ ...s, id: null, status: 'handed' })));
  posts.sort((a, b) => a.publish_at - b.publish_at);
  await ensureExtras(env);
  const clicks = await all(env.DB.prepare('SELECT channel_id, SUM(n) AS n FROM clicks WHERE day>? GROUP BY channel_id').bind(new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)));
  for (const c of channels) c.clicks = clicks.find((x) => x.channel_id === c.id)?.n || 0;
  const alerts = !!(await env.DB.prepare("SELECT value FROM settings WHERE key='alert_url'").first())?.value;
  return { brands, channels, posts, alerts, claude: await mcp.hasKey(env) };
}

// Videos go out in the order given. Each account keeps its own place in line, so a video
// that skips one account never leaves a hole there. A video on several accounts goes out
// on the same day (the first day every one of them can take it), each at its own best hour.
async function suggest(env, items, held = []) {
  const offset = Number(env.TZ_OFFSET_MIN || 330);
  const DAY = 86400000;
  const local = (t) => Math.floor((t + offset * 60000) / DAY);
  const ch = {};
  for (const id of new Set(items.flatMap((i) => i.channelIds))) {
    const channel = await channelById(env, Number(id));
    const { taken, history } = await timeline(env, channel.id);
    taken.push(...held.filter((h) => h.channelId === channel.id).map((h) => h.at)); // planned on screen, not yet uploaded
    ch[channel.id] = { channel, taken, history };
  }
  const out = [];
  const nextDay = {}; // per account: earliest day its next video may use
  const nextAt = {};  // per account posting several a day: earliest time
  const now = Date.now();
  for (const item of items) {
    const all = item.channelIds.map(Number);
    const ids = all.filter((id) => ch[id].channel.platform !== 'facebook');
    // matchAt: the video's twin on the other platform is already scheduled, so aim for that day (then the next free one)
    const match = Number.isFinite(item.matchAt) && item.matchAt > now ? item.matchAt : null;
    const first = match ? Math.max(local(now), local(match)) : Math.max(local(now), ...ids.map((id) => nextDay[id] || 0));
    for (let day = first; ids.length && day < (match ? first + 10 : local(now) + 400); day++) {
      const picks = [];
      const apart = match ? [match] : [];
      for (const id of ids) {
        const { channel, taken, history } = ch[id];
        if (!dayAllowed({ day, perDay: match ? 1 : channel.per_day, used: taken, offsetMin: offset })) break;
        const found = slotOnDay({ day, history, used: taken, offsetMin: offset, now: Math.max(now, nextAt[id] || 0), platform: channel.platform, apart });
        const slot = found && match ? { ...found, reason: `Same day as its video on the other platform. ${found.reason}` } : found;
        if (!slot) break;
        picks.push({ id, channel, slot });
        apart.push(slot.at);
      }
      if (picks.length < ids.length) continue;
      for (const { id, channel, slot } of picks) {
        ch[id].taken.push(slot.at);
        if (match) { /* a matched video takes its twin's day and does not move the others */ } else if (channel.per_day > 1) { nextDay[id] = day; nextAt[id] = slot.at; } else nextDay[id] = day + 1;
        out.push({ key: item.key, channelId: id, platform: channel.platform, brandId: channel.brand_id, publishAt: slot.at, reason: slot.reason });
      }
      break;
    }
    for (const id of all.filter((i) => ch[i].channel.platform === 'facebook')) { // Facebook follows Instagram
      const twin = out.find((s) => s.key === item.key && s.platform === 'instagram' && s.brandId === ch[id].channel.brand_id);
      if (twin) out.push({ key: item.key, channelId: id, platform: 'facebook', brandId: ch[id].channel.brand_id, publishAt: twin.publishAt, reason: 'Same time as Instagram' });
    }
  }
  return out;
}

// Lines up reels that are already queued with the same video's YouTube post: same day, a different hour.
// YouTube posts already live on YouTube stay put; only queued Reels (and their Stories) move.
async function replan(env, apply) {
  await ensureExtras(env);
  const offset = Number(env.TZ_OFFSET_MIN || 330);
  const DAY = 86400000;
  const local = (t) => Math.floor((t + offset * 60000) / DAY);
  const now = Date.now();
  const rows = await all(env.DB.prepare(`SELECT p.id, p.channel_id, p.file_name, p.title, p.caption, p.publish_at, p.status, p.media_key, c.platform, c.brand_id, c.name,
      COALESCE((SELECT story FROM post_extra x WHERE x.post_id=p.id), 0) AS story
    FROM posts p JOIN channels c ON c.id=p.channel_id
    WHERE p.publish_at > ? AND p.status IN ('scheduled','handed') AND c.external_id NOT LIKE 'manual:%' AND p.file_name IS NOT NULL ORDER BY p.publish_at`).bind(now + 20 * 60000));
  const anchors = rows.filter((r) => r.platform === 'youtube' && r.status === 'handed');
  const reels = rows.filter((r) => r.platform === 'instagram' && r.status === 'scheduled' && !r.story && r.media_key);
  const taken = {};
  const moves = [];
  const usedAnchor = new Set();
  const pairs = [];
  for (const p of reels) {
    const a = anchors.filter((x) => x.brand_id === p.brand_id && x.file_name === p.file_name && !usedAnchor.has(x.id))
      .sort((x, y) => Math.abs(x.publish_at - p.publish_at) - Math.abs(y.publish_at - p.publish_at))[0];
    if (a) { usedAnchor.add(a.id); pairs.push({ p, a }); }
  }
  pairs.sort((x, y) => x.a.publish_at - y.a.publish_at);
  const shown = (r) => (r.title || r.caption || r.file_name || '').slice(0, 80);
  for (const { p, a } of pairs) {
    const t = (taken[p.channel_id] ||= await timeline(env, p.channel_id));
    const i = t.taken.indexOf(p.publish_at);
    if (i >= 0) t.taken.splice(i, 1); // this post is about to move, so it does not block its own day
    const sameDay = local(p.publish_at) === local(a.publish_at) && Math.abs(p.publish_at - a.publish_at) >= 2 * 3600000;
    let slot = sameDay ? { at: p.publish_at, reason: 'Already on the same day, at a different hour' } : null;
    for (let day = local(a.publish_at); !slot && day < local(a.publish_at) + 7; day++) {
      if (!dayAllowed({ day, perDay: 1, used: t.taken, offsetMin: offset })) continue;
      slot = slotOnDay({ day, history: t.history, used: t.taken, offsetMin: offset, now, platform: 'instagram', apart: [a.publish_at] });
    }
    if (!slot) { t.taken.push(p.publish_at); continue; }
    t.taken.push(slot.at);
    if (slot.at !== p.publish_at) moves.push({ id: p.id, channelId: p.channel_id, channel: p.name, title: shown(p), from: p.publish_at, to: slot.at, reason: slot.reason, withTitle: shown(a), withAt: a.publish_at });
  }
  if (!apply) return { moves, paired: pairs.length };
  let done = 0;
  for (const m of moves) {
    checkTime(m.to);
    const res = await env.DB.prepare("UPDATE posts SET publish_at=?, attempts=0, container_id=NULL, error=NULL, updated_at=? WHERE id=? AND status='scheduled' AND publish_at=?").bind(m.to, Date.now(), m.id, m.from).run();
    if (!res.meta?.changes) continue;
    const post = rows.find((r) => r.id === m.id);
    await env.DB.prepare(`UPDATE posts SET publish_at=?, updated_at=? WHERE channel_id=? AND media_key=? AND publish_at=? AND status='scheduled'
      AND id IN (SELECT post_id FROM post_extra WHERE story=1)`).bind(m.to, Date.now(), m.channelId, post.media_key, m.from).run();
    done++;
  }
  return { moved: done, moves };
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

  if (path === 'pairs' && method === 'GET') return json(await pairing.pairs(env));
  if (path === 'pairs/link' && method === 'POST') { const v = await req.json(); await pairing.setLink(env, 'link', v.a, v.b); return json({ ok: true }); }
  if (path === 'pairs/skip' && method === 'POST') { const v = await req.json(); await pairing.setLink(env, 'skip', v.key); return json({ ok: true }); }
  if (path === 'pairs/unlink' && method === 'POST') { const v = await req.json(); await pairing.unlink(env, v.a, v.b); return json({ ok: true }); }

  if (path === 'replan' && method === 'POST') {
    const { apply } = await req.json();
    return json(await replan(env, !!apply));
  }

  if (path === 'suggest' && method === 'POST') {
    const { items, held } = await req.json();
    return json(await suggest(env, items, held));
  }

  if (path === 'youtube/session' && method === 'POST') {
    const v = await req.json();
    const channel = await channelById(env, v.channelId);
    if (manual(channel)) throw new HttpError(400, 'This account is manual only. Connect it to post from here.');
    checkTime(v.publishAt);
    const title = String(v.title || '').replace(/[<>]/g, '').trim().slice(0, 100);
    if (!title) throw new HttpError(400, 'YouTube needs a title');
    const description = String(v.description || '').replace(/[<>]/g, '').slice(0, 4900);
    const uploadUrl = await yt.startUpload(env, channel, url.origin, { ...v, title, description });
    const row = await env.DB.prepare("INSERT INTO posts (channel_id, file_name, title, caption, publish_at, status, updated_at) VALUES (?,?,?,?,?,'uploading',?)")
      .bind(channel.id, String(v.fileName || ''), title, description, v.publishAt, Date.now()).run();
    if (v.pairWith) await pairing.setLink(env, 'link', 'p' + row.meta.last_row_id, v.pairWith);
    return json({ postId: row.meta.last_row_id, uploadUrl });
  }

  if (path === 'youtube/cover' && method === 'PUT') {
    const postId = Number(url.searchParams.get('postId'));
    const post = await env.DB.prepare("SELECT p.id FROM posts p JOIN channels c ON c.id=p.channel_id WHERE p.id=? AND c.platform='youtube'").bind(postId).first();
    if (!post) throw new HttpError(404, 'Post not found');
    const image = await req.arrayBuffer();
    if (!image.byteLength || image.byteLength > 2e6) throw new HttpError(400, 'Cover image must be under 2 MB');
    const key = `cover-${crypto.randomUUID()}.jpg`;
    await env.MEDIA.put(key, image, { httpMetadata: { contentType: 'image/jpeg' } });
    await ensureExtras(env);
    await setExtra(env, postId, { thumb_key: key });
    return json({ ok: true });
  }

  if (path === 'claude-key' && method === 'POST') return json({ key: await mcp.createKey(env) });
  if (path === 'claude-key' && method === 'DELETE') { await mcp.revokeKey(env); return json({ ok: true }); }

  if (path === 'alerts' && method === 'POST') {
    await ensureExtras(env);
    await saveAlerts(env, (await req.json()).url);
    return json({ ok: true });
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
    if (manual(channel)) throw new HttpError(400, 'This account is manual only. Connect it to post from here.');
    checkTime(v.publishAt);
    if (!(await env.MEDIA.head(v.key))) throw new HttpError(400, 'Video upload not found');
    const caption = String(v.caption || '').slice(0, 2200);
    const row = await env.DB.prepare("INSERT INTO posts (channel_id, file_name, title, caption, publish_at, status, media_key, updated_at) VALUES (?,?,?,?,?,'scheduled',?,?)")
      .bind(channel.id, String(v.fileName || ''), caption.split('\n')[0].slice(0, 100), caption, v.publishAt, v.key, Date.now()).run();
    if (v.pairWith) await pairing.setLink(env, 'link', v.pairWith, 'p' + row.meta.last_row_id);
    if (v.trial && channel.platform === 'instagram') {
      await ensureTrials(env);
      await env.DB.prepare('INSERT OR REPLACE INTO trials (post_id) VALUES (?)').bind(row.meta.last_row_id).run();
    }
    if (channel.platform === 'instagram') {
      await ensureExtras(env);
      const collaborators = usernames(v.collaborators);
      const coverMs = Number.isFinite(v.coverMs) ? Math.max(0, Math.round(v.coverMs)) : null;
      const opts = cleanIgOpts(v);
      await setExtra(env, row.meta.last_row_id, { cover_ms: coverMs, collaborators: collaborators.length ? JSON.stringify(collaborators) : null, ig_opts: opts ? JSON.stringify(opts) : null });
      if (v.story) {
        const story = await env.DB.prepare("INSERT INTO posts (channel_id, file_name, title, publish_at, status, media_key, updated_at) VALUES (?,?,?,?,'scheduled',?,?)")
          .bind(channel.id, String(v.fileName || ''), `Story: ${caption.split('\n')[0]}`.slice(0, 100), v.publishAt, v.key, Date.now()).run();
        await setExtra(env, story.meta.last_row_id, { story: 1 });
      }
    }
    return json({ ok: true });
  }

  if (path === 'instagram/connect' && method === 'POST') {
    return json(await ig.connect(env, await req.json()));
  }
  if (path === 'instagram/check' && method === 'POST') return json(await ig.check(env, (await req.json()).token));
  if (path === 'facebook/connect' && method === 'POST') {
    return json(await fb.connect(env, await req.json()));
  }

  // a marker for something scheduled inside another app; PostQueue never publishes it
  if (path === 'posts/external' && method === 'POST') {
    const v = await req.json();
    const channel = await channelById(env, v.channelId);
    const list = Array.isArray(v.items) ? v.items : [{ publishAt: v.publishAt, title: v.title }];
    if (!list.length || list.length > 60) throw new HttpError(400, 'Add between 1 and 60 posts at a time');
    for (const it of list) if (!(it.publishAt > Date.now())) throw new HttpError(400, 'Every post needs a time in the future');
    const existing = await all(env.DB.prepare("SELECT publish_at FROM posts WHERE channel_id=? AND status NOT IN ('cancelled','failed','uploading')").bind(channel.id));
    const times = existing.map((p) => p.publish_at);
    let added = 0;
    for (const it of list) {
      if (times.some((t) => Math.abs(t - it.publishAt) < 15 * 60000)) continue; // already on the calendar
      await env.DB.prepare("INSERT INTO posts (channel_id, title, publish_at, status, updated_at) VALUES (?,?,?,'external',?)")
        .bind(channel.id, String(it.title || '').trim().slice(0, 100) || 'Scheduled elsewhere', it.publishAt, Date.now()).run();
      times.push(it.publishAt); added++;
    }
    return json({ added, skipped: list.length - added });
  }

  if (path === 'dm' && method === 'GET') return json(await dm.overview(env, url.origin));
  if (path === 'dm/rule' && method === 'POST') return json(await dm.saveRule(env, await req.json()));
  if (path === 'dm/rule/delete' && method === 'POST') { await dm.deleteRule(env, (await req.json()).id); return json({ ok: true }); }

  if (path === 'channels/manual' && method === 'POST') {
    const v = await req.json();
    const name = String(v.name || '').replace(/[<>]/g, '').trim().slice(0, 60);
    if (!name || !['instagram', 'youtube'].includes(v.platform)) throw new HttpError(400, 'Give it a name and pick Instagram or YouTube');
    const brand = await env.DB.prepare('SELECT id FROM brands WHERE id=?').bind(v.brandId).first();
    if (!brand) throw new HttpError(404, 'Brand not found');
    const row = await env.DB.prepare("INSERT INTO channels (brand_id, platform, external_id, name, tokens, expires_at) VALUES (?,?,?,?,'',4102444800000)")
      .bind(brand.id, v.platform, `manual:${crypto.randomUUID().slice(0, 8)}`, name).run();
    return json({ id: row.meta.last_row_id });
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
      await ensureExtras(env);
      const extra = await getExtra(env, post.id);
      if (extra.thumb_key) { await env.MEDIA.delete(extra.thumb_key); await setExtra(env, post.id, { thumb_key: null }); }
      // dropping a Reel also drops its Story share
      if (!extra.story && post.media_key) {
        await env.DB.prepare(`UPDATE posts SET status='cancelled', updated_at=? WHERE channel_id=? AND media_key=? AND publish_at=? AND status='scheduled'
          AND id IN (SELECT post_id FROM post_extra WHERE story=1)`).bind(Date.now(), post.channel_id, post.media_key, post.publish_at).run();
        await releaseMedia(env, post.media_key);
      }
    } else {
      const { publishAt } = await req.json();
      checkTime(publishAt);
      if (post.platform === 'youtube' || !['scheduled', 'failed', 'check'].includes(post.status)) throw new HttpError(400, 'Only queued or failed Reels can be moved here.');
      if (!(await env.MEDIA.head(post.media_key))) throw new HttpError(400, 'The video file is gone. Upload it again.');
      await env.DB.prepare("UPDATE posts SET status='scheduled', publish_at=?, attempts=0, container_id=NULL, error=NULL, updated_at=? WHERE id=?")
        .bind(publishAt, Date.now(), post.id).run();
      await ensureExtras(env);
      await setExtra(env, post.id, { alerted: null });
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
      env.DB.prepare("DELETE FROM posts WHERE channel_id=? AND status IN ('external','published') AND channel_id IN (SELECT id FROM channels WHERE external_id LIKE 'manual:%')").bind(m[1]),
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
      if (url.pathname === '/webhooks/instagram') return await dm.webhook(req, env);
      if (url.pathname.startsWith('/media/')) return await media(req, env, url);
      if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) return await mcp.handle(req, env, url, { state, timeline, nextSlots, ensureMetrics });
      if (url.pathname.startsWith('/go/')) return await go(req, env, url);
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
