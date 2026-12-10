// End-to-end against the real Worker code, with an in-memory database, bucket and fake platforms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { tick, mediaUrl } from '../src/publisher.js';
import { nextSlots } from '../src/slots.js';
import { match } from '../src/pairs.js';
import { busyDays, nextFreeDay, review, tidy, dayKey } from '../public/insights.js';
import { allowedDays, checkVideo } from '../public/strategy.js';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const make = (sql, args = []) => ({
    bind: (...a) => make(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
  });
  return { prepare: (sql) => make(sql), batch: async (list) => { for (const s of list) await s.run(); }, raw: db };
}

function r2() {
  const files = new Map(); const parts = new Map();
  const upload = (key, uploadId) => ({
    key, uploadId,
    uploadPart: async (n, body) => { parts.set(`${uploadId}:${n}`, new Uint8Array(await new Response(body).arrayBuffer())); return { partNumber: n, etag: 'e' + n }; },
    complete: async (list) => files.set(key, Buffer.concat(list.map((p) => parts.get(`${uploadId}:${p.partNumber}`)))),
  });
  return {
    files,
    createMultipartUpload: async (key) => upload(key, 'u-' + key),
    resumeMultipartUpload: upload,
    head: async (key) => (files.has(key) ? {} : null),
    put: async (key, body) => files.set(key, Buffer.from(body)),
    get: async (key) => (files.has(key) ? { size: files.get(key).length, body: files.get(key), writeHttpMetadata: () => {} } : null),
    delete: async (key) => files.delete(key),
  };
}

const calls = [];
let publishFails = null;
let dmFails = false;
let refuseExtras = false;
let videoNow = { status: { uploadStatus: 'processed', privacyStatus: 'public' }, processingDetails: { processingStatus: 'succeeded' } };
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  calls.push({ url, init });
  const ok = (body, headers) => new Response(JSON.stringify(body), { status: 200, headers });
  if (url.includes('oauth2.googleapis.com/token')) return ok({ access_token: 'ya', refresh_token: 'yr', expires_in: 3600 });
  if (url.includes('/channels?part=snippet')) return ok({ items: [{ id: 'UC1', snippet: { title: 'Demo Channel' } }] });
  if (url.includes('/upload/youtube/v3/videos')) return ok({}, { location: 'https://upload.example/session' });
  if (url.includes('/me/assigned_instagram_accounts')) return ok({ data: [{ id: '123', username: 'demo_account' }, { id: '456', username: 'other' }] });
  if (url.endsWith('/123/media')) {
    if (refuseExtras && String(init.body).includes('location_id')) return new Response(JSON.stringify({ error: { message: 'Invalid location id' } }), { status: 400 });
    return ok({ id: 'container1' });
  }
  if (url.includes('/container1?fields=status_code')) return ok({ status_code: 'FINISHED' });
  if (url.endsWith('/123/media_publish')) {
    if (publishFails === 'timeout') throw new Error('network timeout');
    return ok({ id: 'media1' });
  }
  if (url.includes('/channels?part=contentDetails')) return ok({ items: [{ contentDetails: { relatedPlaylists: { uploads: 'UP' } } }] });
  if (url.includes('/playlistItems?')) return ok({ items: [{ contentDetails: { videoId: 'old1' } }] });
  if (url.includes('/videos?part=snippet,statistics')) return ok({ items: [{ id: 'old1', status: { privacyStatus: 'public' }, snippet: { title: 'Old one', publishedAt: '2026-11-01T10:00:00Z' }, statistics: { viewCount: '900', likeCount: '40', commentCount: '3' } }] });
  if (url.includes('/videos?part=status,processingDetails')) return ok({ items: [videoNow] });
  if (url.includes('/thumbnails/set')) return ok({});
  if (url.startsWith('https://ntfy.sh/')) return ok({});
  if (url.includes('/me/accounts?')) return ok({ data: [{ id: '777', name: 'Demo Page', access_token: 'page-secret-token' }] });
  if (url.endsWith('/777/video_reels')) {
    return String(init.body).includes('upload_phase=start')
      ? ok({ video_id: 'v9', upload_url: 'https://rupload.facebook.com/video-upload/v26.0/v9' })
      : ok({ success: true });
  }
  if (url.startsWith('https://rupload.facebook.com/')) return ok({ success: true });
  if (url.endsWith('/123/messages')) {
    if (dmFails) return new Response(JSON.stringify({ error: { message: 'Not allowed to message this user' } }), { status: 400 });
    return ok({ recipient_id: 'u1', message_id: 'm1' });
  }
  if (url.endsWith('/c100/replies')) return ok({ id: 'r1' });
  if (url.includes('/v9?fields=status')) {
    const finished = calls.some((c) => String(c.init.body).includes('upload_phase=finish'));
    return ok({ status: { uploading_phase: { status: 'complete' }, publishing_phase: { status: finished ? 'complete' : 'not_started' } } });
  }
  throw new Error('unexpected call ' + url);
};

const env = { DB: d1(), MEDIA: r2(), APP_PASSWORD: 'pw', APP_SECRET: 's'.repeat(40), TZ_OFFSET_MIN: '330' };
const ORIGIN = 'https://pq.example.workers.dev';
let session = '';
const req = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const res = await worker.fetch(new Request(ORIGIN + path, {
    method, redirect: 'manual', duplex: 'half',
    headers: { cookie: session, 'x-app': '1', ...headers },
    body: body && !(body instanceof Uint8Array) ? JSON.stringify(body) : body,
  }), env);
  return res;
};
const jsonReq = async (path, opts) => { const r = await req(path, opts); const b = await r.json(); assert.equal(r.status, 200, JSON.stringify(b)); return b; };

async function connect(platform, brand) {
  const start = await req(`/auth/${platform}?brand=${brand}`);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const done = await req(`/auth/${platform}/callback?code=abc&state=${encodeURIComponent(state)}`);
  assert.match(done.headers.get('location'), /connected=/);
}

const HOUR = 3600000;
const post = () => env.DB.raw.prepare("SELECT * FROM posts WHERE channel_id=2 ORDER BY id DESC").get();

async function queueReel(at, extra = {}) {
  const { key, uploadId } = await jsonReq('/api/media/start', { method: 'POST', body: { name: 'a.mp4', type: 'video/mp4' } });
  const part = await jsonReq(`/api/media/part?key=${key}&uploadId=${uploadId}&n=1`, { method: 'PUT', body: new Uint8Array([1, 2, 3]) });
  await jsonReq('/api/media/complete', { method: 'POST', body: { key, uploadId, parts: [part] } });
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key, caption: 'Hello\nworld', publishAt: at, fileName: 'a.mp4', ...extra } });
  return key;
}

test('locked until signed in', async () => {
  assert.equal((await req('/api/state')).status, 401);
  assert.equal((await req('/api/login', { method: 'POST', body: { password: 'nope' } })).status, 401);
  const res = await req('/api/login', { method: 'POST', body: { password: 'pw' } });
  assert.equal(res.status, 200);
  session = res.headers.get('set-cookie').split(';')[0];
  assert.equal((await req('/api/state')).status, 200);
});

test('connects accounts and keeps tokens encrypted and private', async () => {
  await connect('youtube', 1);
  const several = await req('/api/instagram/connect', { method: 'POST', body: { brandId: 1, token: 'EAA-secret-token-value-123456' } });
  assert.equal(several.status, 400);
  await jsonReq('/api/instagram/connect', { method: 'POST', body: { brandId: 1, token: 'EAA-secret-token-value-123456', username: '@demo_account' } });
  const stored = env.DB.raw.prepare('SELECT tokens FROM channels').all().map((r) => r.tokens).join();
  assert.ok(!stored.includes('EAA-secret') && !stored.includes('access_token') && !stored.includes('refresh_token'));
  const state = await jsonReq('/api/state');
  assert.equal(state.channels.length, 2);
  assert.ok(state.channels.every((c) => !('tokens' in c)));
});

test('YouTube upload is private with a publish time', async () => {
  const at = Date.now() + 5 * HOUR;
  const r = await jsonReq('/api/youtube/session', { method: 'POST', body: { channelId: 1, title: 'T', description: 'D', publishAt: at, size: 10, type: 'video/mp4' } });
  assert.equal(r.uploadUrl, 'https://upload.example/session');
  const sent = JSON.parse(calls.findLast((c) => c.url.includes('/upload/youtube')).init.body);
  assert.equal(sent.status.privacyStatus, 'private');
  assert.equal(sent.status.publishAt, new Date(at).toISOString());
  await jsonReq('/api/youtube/done', { method: 'POST', body: { postId: r.postId, videoId: 'vid1' } });
  assert.equal(env.DB.raw.prepare('SELECT status FROM posts WHERE id=?').get(r.postId).status, 'handed');
});

test('Reel waits for its time, publishes once, then deletes the file', async () => {
  const at = Date.now() + HOUR;
  const key = await queueReel(at);
  await tick(env, at - HOUR / 2);
  assert.equal(post().status, 'scheduled');
  await tick(env, at - 5 * 60000);
  assert.equal(post().status, 'processing');
  await tick(env, at - 60000);
  assert.equal(post().status, 'processing');
  await tick(env, at + 1000);
  assert.equal(post().status, 'published');
  await tick(env, at + 61000);
  assert.equal(calls.filter((c) => c.url.endsWith('/media_publish')).length, 1);
  assert.ok(!env.MEDIA.files.has(key));
});

test('a publish timeout is never retried automatically', async () => {
  const at = Date.now() + HOUR;
  await queueReel(at);
  publishFails = 'timeout';
  await tick(env, at - 60000);
  await tick(env, at + 1000);
  assert.equal(post().status, 'check');
  const before = calls.filter((c) => c.url.endsWith('/media_publish')).length;
  await tick(env, at + 61000);
  assert.equal(calls.filter((c) => c.url.endsWith('/media_publish')).length, before);
  publishFails = null;
});

test('a badly late Reel is not published', async () => {
  const at = Date.now() + HOUR;
  await queueReel(at);
  await tick(env, at + 7 * HOUR);
  assert.equal(post().status, 'failed');
});

test('video links are signed', async () => {
  env.MEDIA.files.set('x.mp4', Buffer.from('abc'));
  const good = await mediaUrl(env, ORIGIN, 'x.mp4');
  assert.equal((await worker.fetch(new Request(good), env)).status, 200);
  assert.equal((await worker.fetch(new Request(good.replace('x.mp4', 'y.mp4')), env)).status, 403);
  assert.equal((await worker.fetch(new Request(ORIGIN + '/media/x.mp4'), env)).status, 403);
});

test('slot picker: respects daily limit, gap and lead time', () => {
  const now = Date.UTC(2026, 11, 8, 11, 0);
  const one = nextSlots({ count: 5, perDay: 1, taken: [], history: [], offsetMin: 330, now });
  const days = one.map((s) => Math.floor((s.at + 330 * 60000) / 86400000));
  assert.equal(new Set(days).size, 5);
  assert.ok(one.every((s) => s.at >= now + 30 * 60000));
  const alt = nextSlots({ count: 3, perDay: 0.5, taken: [], history: [], offsetMin: 330, now });
  const d = alt.map((s) => Math.floor((s.at + 330 * 60000) / 86400000));
  assert.deepEqual([d[1] - d[0], d[2] - d[1]], [2, 2]);
  const two = nextSlots({ count: 4, perDay: 2, taken: [], history: [], offsetMin: 330, now });
  const sorted = two.map((s) => s.at).sort((a, b) => a - b);
  assert.ok(sorted.every((t, i) => !i || t - sorted[i - 1] >= 3 * 3600000));
});

test('slot picker learns from the channel’s own results', () => {
  const now = Date.UTC(2026, 11, 8, 0, 30); // 6 am IST, so 9 am is still ahead
  const at = (daysAgo, hourIst) => Date.UTC(2026, 11, 8 - daysAgo, hourIst, 0) - 330 * 60000;
  const history = [];
  for (let i = 3; i < 15; i++) history.push({ at: at(i, 9), views: 5000 }, { at: at(i, 20), views: 200 });
  const [first] = nextSlots({ count: 1, perDay: 1, taken: [], history, offsetMin: 330, now });
  assert.equal(new Date(first.at + 330 * 60000).getUTCHours(), 9);
});

test('planned-but-not-uploaded times are not handed out twice', async () => {
  const a = await jsonReq('/api/suggest', { method: 'POST', body: { items: [{ key: 'a', channelIds: [1] }] } });
  const b = await jsonReq('/api/suggest', { method: 'POST', body: { items: [{ key: 'b', channelIds: [1] }], held: [{ channelId: 1, at: a[0].publishAt }] } });
  assert.notEqual(a[0].publishAt, b[0].publishAt);
});

test('Facebook Page: same time as Instagram, publishes once at that time', async () => {
  await jsonReq('/api/facebook/connect', { method: 'POST', body: { brandId: 1, token: 'EAA-secret-token-value-123456' } });
  const fbId = env.DB.raw.prepare("SELECT id, tokens FROM channels WHERE platform='facebook'").get();
  assert.ok(!fbId.tokens.includes('page-secret'));
  const slots = await jsonReq('/api/suggest', { method: 'POST', body: { items: [{ key: 'v', channelIds: [fbId.id, 2] }] } });
  assert.equal(slots.length, 2);
  assert.equal(slots[0].publishAt, slots[1].publishAt);

  const at = Date.now() + HOUR;
  const key = await queueReel(Date.now() + 9 * 24 * HOUR); // keeps the file in storage via a later Instagram post
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: fbId.id, key, caption: 'Hi', publishAt: at, fileName: 'a.mp4' } });
  const row = () => env.DB.raw.prepare('SELECT * FROM posts WHERE channel_id=? ORDER BY id DESC').get(fbId.id);
  const finishes = () => calls.filter((c) => String(c.init.body).includes('upload_phase=finish')).length;
  await tick(env, at - 5 * 60000);
  assert.equal(row().status, 'processing');
  await tick(env, at - 60000);
  assert.equal(finishes(), 0);
  await tick(env, at + 1000);
  assert.equal(row().status, 'finishing');
  await tick(env, at + 61000);
  assert.equal(row().status, 'published');
  await tick(env, at + 121000);
  assert.equal(finishes(), 1);
});

test('analytics: stats are read per account and survive a re-sync', async () => {
  await jsonReq('/api/channels/1/sync', { method: 'POST', body: {} });
  await jsonReq('/api/channels/1/sync', { method: 'POST', body: {} });
  const rows = (await jsonReq('/api/analytics')).filter((r) => r.channel_id === 1);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].views, rows[0].likes, rows[0].comments], [900, 40, 3]);
  assert.equal(rows[0].url, 'https://www.youtube.com/shorts/old1');
});

test('posts scheduled elsewhere show up, hold their time and are never published', async () => {
  const at = Date.now() + 30 * HOUR;
  await jsonReq('/api/posts/external', { method: 'POST', body: { channelId: 2, publishAt: at, title: 'From the app' } });
  env.DB.raw.prepare("INSERT INTO history (channel_id, external_id, at, views, scheduled, title) VALUES (1,'studio1',?,NULL,1,'From Studio')").run(at);
  const state = await jsonReq('/api/state');
  assert.ok(state.posts.some((p) => p.status === 'external' && p.title === 'From the app'));
  assert.ok(state.posts.some((p) => p.status === 'handed' && p.title === 'From Studio'));
  const before = calls.length;
  await tick(env, at + 1000);
  assert.equal(env.DB.raw.prepare("SELECT status FROM posts WHERE title='From the app'").get().status, 'cancelled');
  assert.ok(!calls.slice(before).some((c) => c.url.endsWith('/media_publish') && String(c.init.body).includes('From the app')));
});

test('calendar finds the first day with nothing on it', () => {
  const now = new Date(2026, 11, 8, 10).getTime();
  const at = (d) => new Date(2026, 11, d, 19).getTime();
  const days = busyDays(1, [{ channel_id: 1, publish_at: at(9), status: 'scheduled' }, { channel_id: 1, publish_at: at(10), status: 'failed' }], [{ channel_id: 1, at: at(8) }, { channel_id: 2, at: at(10) }]);
  assert.equal(dayKey(nextFreeDay(days, now)), dayKey(at(10)));
});

test('manager ranks posts and times, and learns from likes without views', () => {
  const now = new Date(2026, 11, 28).getTime();
  const rows = [...Array(10)].map((_, i) => ({ at: new Date(2026, 11, i + 1, i < 5 ? 19 : 10).getTime(), views: null, likes: i < 5 ? 100 : 10, comments: 0, title: 't' + i }));
  const r = review(rows, now);
  assert.equal(r.measure, 'likes and comments');
  assert.equal(r.times[0].name, 'Evening');
  assert.ok(r.winners.length === 0 || r.winners[0].score === 100);
  const [slot] = nextSlots({ count: 1, perDay: 1, taken: [], history: rows.map((x) => ({ ...x, at: x.at })), offsetMin: 330, now });
  assert.ok(slot.at > now);
});

test('captions are cleaned of dashes, stars and extra hashtags', () => {
  assert.equal(tidy('**Look** — here #a #b #c #d #e #f'), 'Look, here #a #b #c #d #e');
});

test('weekly plans keep to their count and spacing', () => {
  const now = Date.UTC(2026, 11, 8, 0, 0);
  for (const platform of ['instagram', 'youtube']) {
    const slots = nextSlots({ count: 12, perDay: 3 / 7, taken: [], history: [], offsetMin: 330, now, platform });
    const days = slots.map((s) => Math.floor((s.at + 330 * 60000) / 86400000));
    assert.equal(new Set(days).size, 12);
    for (let i = 1; i < days.length; i++) assert.ok(days[i] - days[i - 1] >= 2 && days[i] - days[i - 1] <= 3, platform + days);
    for (const d of days) assert.ok(days.filter((x) => x >= d && x < d + 7).length <= 3, platform + days);
  }
  assert.equal(allowedDays(0.5, 'youtube'), null);
  assert.equal(checkVideo({ seconds: 200, width: 1920, height: 1080 }, []).length, 2);
});

test('the plan tries different good hours instead of repeating one', () => {
  const now = Date.UTC(2026, 11, 8, 0, 0);
  const slots = nextSlots({ count: 12, perDay: 1, taken: [], history: [], offsetMin: 330, now, platform: 'youtube' });
  const hours = slots.map((s) => new Date(s.at + 330 * 60000).getUTCHours());
  assert.ok(new Set(hours).size >= 4, hours.join());
  assert.ok(slots.some((s) => /^Testing /.test(s.reason)));
});

test('a trial reel is sent to Instagram as one', async () => {
  const at = Date.now() + HOUR;
  const key = await queueReel(Date.now() + 20 * 24 * HOUR);
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key, caption: 'Trial', publishAt: at, trial: true } });
  const before = calls.length;
  await tick(env, at - 60000);
  const sent = calls.slice(before).filter((c) => c.url.endsWith('/123/media')).map((c) => String(c.init.body));
  assert.ok(sent.some((b) => b.includes('trial_params')));
});

test('cover, collaborator and Story reach Instagram', async () => {
  const at = Date.now() + 40 * 24 * HOUR;
  const key = await queueReel(Date.now() + 39 * 24 * HOUR);
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key, caption: 'Extra', publishAt: at, coverMs: 2400, collaborators: '@friend.one, bad name!', story: true } });
  const before = calls.length;
  await tick(env, at - 60000);
  const sent = calls.slice(before).filter((c) => c.url.endsWith('/123/media')).map((c) => new URLSearchParams(String(c.init.body)));
  const reel = sent.find((p) => p.get('caption') === 'Extra');
  assert.equal(reel.get('thumb_offset'), '2400');
  assert.deepEqual(JSON.parse(reel.get('collaborators')), ['friend.one', 'bad']);
  assert.ok(sent.some((p) => p.get('media_type') === 'STORIES' && !p.get('caption')));
});

test('a Story share takes no slot and is dropped with its Reel', async () => {
  const at = Date.now() + 50 * 24 * HOUR;
  const key = await queueReel(Date.now() + 49 * 24 * HOUR);
  const queued = (await jsonReq('/api/state')).channels.find((c) => c.id === 2).queued;
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key, caption: 'With story', publishAt: at, story: true } });
  assert.equal((await jsonReq('/api/state')).channels.find((c) => c.id === 2).queued, queued + 1);
  const reel = env.DB.raw.prepare("SELECT id FROM posts WHERE caption='With story'").get();
  await jsonReq(`/api/posts/${reel.id}/cancel`, { method: 'POST', body: {} });
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM posts WHERE publish_at=? AND status!='cancelled'").get(at).n, 0);
});

test('YouTube extras: paid label, Hindi text, cover after processing, publish check and alert', async () => {
  const at = Date.now() + 8 * HOUR;
  const { postId } = await jsonReq('/api/youtube/session', { method: 'POST', body: { channelId: 1, title: 'Extras', description: 'D', publishAt: at, size: 10, paid: true, language: 'en', hindi: { title: 'नमस्ते', description: 'ठीक' } } });
  const upload = calls.findLast((c) => c.url.includes('/upload/youtube/v3/videos'));
  assert.match(upload.url, /paidProductPlacementDetails,localizations/);
  assert.equal(JSON.parse(upload.init.body).localizations.hi.title, 'नमस्ते');
  assert.equal(JSON.parse(upload.init.body).snippet.defaultAudioLanguage, 'en');
  await jsonReq(`/api/youtube/cover?postId=${postId}`, { method: 'PUT', body: new Uint8Array([9, 9]) });
  await jsonReq('/api/youtube/done', { method: 'POST', body: { postId, videoId: 'vid1' } });
  env.DB.raw.prepare("UPDATE posts SET status='cancelled' WHERE status IN ('scheduled','processing')").run();
  await tick(env, Date.now());
  assert.ok(calls.some((c) => c.url.includes('/thumbnails/set') && c.url.includes('vid1')));
  assert.equal([...env.MEDIA.files.keys()].filter((k) => k.startsWith('cover-')).length, 0);

  await jsonReq('/api/alerts', { method: 'POST', body: { url: 'https://ntfy.sh/demo-topic' } });
  videoNow = { status: { uploadStatus: 'rejected', rejectionReason: 'duplicate', privacyStatus: 'private' } };
  await tick(env, at + HOUR);
  assert.match(env.DB.raw.prepare('SELECT error FROM posts WHERE id=?').get(postId).error, /duplicate/);
  const before = calls.length;
  await tick(env, at + HOUR + 60000);
  await tick(env, at + HOUR + 120000);
  const alerts = calls.slice(before).filter((c) => c.url.startsWith('https://ntfy.sh/') && String(c.init.body).includes('Extras'));
  assert.equal(alerts.length, 1);
});

test('bio link counts real visits and only goes to the brand website', async () => {
  assert.equal((await req('/go/1')).status, 404);
  env.DB.raw.prepare("UPDATE brands SET link='example.com' WHERE id=1").run();
  const res = await worker.fetch(new Request(ORIGIN + '/go/1?to=https://evil.example', { headers: { 'user-agent': 'Mozilla' } }), env);
  assert.equal(res.status, 302);
  const to = new URL(res.headers.get('location'));
  assert.equal(to.host, 'example.com');
  assert.equal(to.searchParams.get('utm_source'), 'youtube');
  await worker.fetch(new Request(ORIGIN + '/go/1', { headers: { 'user-agent': 'facebookexternalhit/1.1' } }), env);
  assert.equal((await jsonReq('/api/state')).channels.find((c) => c.id === 1).clicks, 1);
});

test('Claude access is read only, needs the key, and never shows tokens', async () => {
  const call = (path, body, headers = {}) => worker.fetch(new Request(ORIGIN + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), env);
  const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
  assert.equal((await call('/mcp/nope', rpc(1, 'tools/list'))).status, 401);
  const { key } = await jsonReq('/api/claude-key', { method: 'POST', body: {} });
  assert.equal((await call('/mcp/wrong', rpc(1, 'tools/list'))).status, 401);
  const list = await (await call(`/mcp/${key}`, rpc(1, 'tools/list'))).json();
  assert.ok(list.result.tools.every((t) => t.annotations.readOnlyHint));
  assert.equal((await call('/mcp', rpc(2, 'initialize', { protocolVersion: '2025-03-26' }), { authorization: `Bearer ${key}` })).status, 200);
  const text = async (name, args) => (await (await call(`/mcp/${key}`, rpc(3, 'tools/call', { name, arguments: args }))).json()).result.content[0].text;
  const accounts = await text('get_accounts', {});
  assert.match(accounts, /demo_account/);
  assert.ok(!/tokens|EAA|page-secret|ya29/.test(accounts + await text('get_queue', {})));
  assert.match(await text('get_performance', { channel_id: 1 }), /Old one/);
  assert.match(await text('suggest_slots', { channel_id: 2, count: 3 }), /slots/);
  assert.ok(JSON.parse(await text('get_review', { channel_id: 1 })).n >= 1);
  assert.match(await text('get_performance', { channel_id: 999 }), /No such account/);
  assert.equal((await jsonReq('/api/state')).claude, true);
  await jsonReq('/api/claude-key', { method: 'DELETE' });
  assert.equal((await call(`/mcp/${key}`, rpc(1, 'tools/list'))).status, 401);
});

test('a batch is spread over different days in the order given', async () => {
  const items = ['a', 'b', 'c', 'd'].map((key) => ({ key, channelIds: [1, 2] }));
  const out = await jsonReq('/api/suggest', { method: 'POST', body: { items, held: [] } });
  for (const id of [1, 2]) {
    const mine = out.filter((s) => s.channelId === id);
    assert.deepEqual(mine.map((s) => s.key), ['a', 'b', 'c', 'd']);
    const days = mine.map((s) => Math.floor((s.publishAt + 330 * 60000) / 86400000));
    assert.equal(new Set(days).size, 4, JSON.stringify(days));
    assert.deepEqual([...days].sort(), days);
  }
});

test('one video goes out the same day on every account, at different hours', async () => {
  const items = [{ key: 'a', channelIds: [1] }, { key: 'b', channelIds: [2] }, { key: 'c', channelIds: [1, 2] }];
  const out = await jsonReq('/api/suggest', { method: 'POST', body: { items, held: [] } });
  const day = (t) => Math.floor((t + 330 * 60000) / 86400000);
  const at = (k, id) => out.find((s) => s.key === k && s.channelId === id).publishAt;
  assert.equal(day(at('c', 1)), day(at('c', 2)));
  assert.ok(Math.abs(at('c', 1) - at('c', 2)) >= 2 * HOUR);
  assert.ok(day(at('a', 1)) < day(at('c', 1)) && day(at('b', 2)) < day(at('c', 2)));
});

test('a video that skips an account never leaves a hole there', async () => {
  const items = ['y1', 'y2', 'y3', 'y4'].map((key) => ({ key, channelIds: [1] })).concat([{ key: 'i1', channelIds: [2] }]);
  const out = await jsonReq('/api/suggest', { method: 'POST', body: { items, held: [] } });
  const day = (k) => Math.floor((out.find((s) => s.key === k).publishAt + 330 * 60000) / 86400000);
  assert.ok(day('i1') <= day('y2'), JSON.stringify(out.map((s) => [s.key, day(s.key)])));
});

test('re-plan puts a queued Reel on its YouTube video’s day at another hour, and flags gaps', async () => {
  const day = Math.floor((Date.now() + 330 * 60000) / 86400000) + 40;
  const at = (d, h) => (day + d) * 86400000 + h * HOUR - 330 * 60000;
  const ins = env.DB.raw.prepare('INSERT INTO posts (channel_id, file_name, title, caption, publish_at, status, media_key, updated_at) VALUES (?,?,?,?,?,?,?,?)');
  ins.run(1, 'pair.mp4', 'Pair YT', '', at(0, 19), 'handed', null, Date.now());
  const ig = ins.run(2, 'pair.mp4', '', 'Pair IG', at(2, 18), 'scheduled', 'mk1', Date.now()).lastInsertRowid;
  ins.run(2, 'pair.mp4', '', 'Story: Pair IG', at(2, 18), 'scheduled', 'mk1', Date.now());
  await jsonReq('/api/state'); // makes the side tables
  env.DB.raw.prepare('INSERT INTO post_extra (post_id, story) VALUES (?, 1)').run(Number(ig) + 1);

  const plan = await jsonReq('/api/replan', { method: 'POST', body: {} });
  const m = plan.moves.find((x) => x.title === 'Pair IG');
  assert.ok(m, JSON.stringify(plan));
  assert.equal(Math.floor((m.to + 330 * 60000) / 86400000), day);
  assert.ok(Math.abs(m.to - at(0, 19)) >= 2 * HOUR);
  assert.equal(env.DB.raw.prepare('SELECT publish_at FROM posts WHERE id=?').get(ig).publish_at, at(2, 18)); // preview changes nothing

  const done = await jsonReq('/api/replan', { method: 'POST', body: { apply: true } });
  assert.ok(done.moved >= 1);
  assert.equal(env.DB.raw.prepare('SELECT publish_at FROM posts WHERE id=?').get(ig).publish_at, m.to);
  assert.equal(env.DB.raw.prepare('SELECT publish_at FROM posts WHERE id=?').get(Number(ig) + 1).publish_at, m.to); // the Story went with it
  assert.ok(!(await jsonReq('/api/replan', { method: 'POST', body: {} })).moves.some((x) => x.title === 'Pair IG'));

  ins.run(2, 'far.mp4', '', 'Far IG', at(9, 19), 'scheduled', 'mk2', Date.now());
  const gaps = (await jsonReq('/api/state')).channels.find((c) => c.id === 2).gaps;
  assert.ok(gaps.some((g) => g.days >= 3), JSON.stringify(gaps));
  env.DB.raw.prepare("DELETE FROM post_extra WHERE post_id IN (SELECT id FROM posts WHERE file_name IN ('pair.mp4','far.mp4'))").run();
  env.DB.raw.prepare("DELETE FROM posts WHERE file_name IN ('pair.mp4','far.mp4')").run();
});

test('pairing: file name first, then matching words; unrelated posts stay unpaired', () => {
  const D = 86400000; const T = Date.UTC(2027, 0, 10);
  const yt = (key, text, at, fileName = '') => ({ key, platform: 'youtube', at, text, fileName });
  const ig = (key, text, at, fileName = '') => ({ key, platform: 'instagram', at, text, fileName });
  const r = match([
    yt('y1', 'Boston museum art heist 1990', T), ig('i1', 'Two fake cops stole 500 million dollars of art in Boston in 1990.', T + 2 * D),
    yt('y2', 'Episode two', T + D, 'ep2.mp4'), ig('i2', 'Caption with other words', T + D, 'ep2.mp4'),
    yt('y3', 'The Puppet Pulse s3 ep2', T + 5 * D), ig('i3', 'Real news, follow for more', T + 6 * D), ig('i4', '', T + 7 * D),
  ], []);
  assert.deepEqual(r.pairs.map((p) => [p.yt.key, p.ig.key, p.how]).sort(), [['y1', 'i1', 'Title and caption look alike'], ['y2', 'i2', 'Same video file']]);
  assert.deepEqual(r.missingOnInstagram.map((i) => i.key), ['y3']);
  assert.deepEqual(r.missingOnYouTube.map((i) => i.key), ['i3', 'i4']);
  // a pair you set wins, "not a pair" blocks a guess, "not needed" hides a post
  const linked = match([yt('y3', 'x', T), ig('i4', '', T)], [{ a: 'y3', b: 'i4', kind: 'link' }]);
  assert.equal(linked.pairs[0].how, 'You linked these');
  assert.equal(match([yt('y1', 'Boston art heist 1990', T), ig('i1', 'Boston art heist 1990', T)], [{ a: 'y1', b: 'i1', kind: 'apart' }]).pairs.length, 0);
  assert.equal(match([yt('y3', 'x', T)], [{ a: 'y3', b: '', kind: 'skip' }]).missingOnInstagram.length, 0);
});

test('Pairs tab lists what is missing, takes a link, and a new Reel can take its twin’s day', async () => {
  const day = Math.floor((Date.now() + 330 * 60000) / 86400000) + 70;
  const at = (d, h) => (day + d) * 86400000 + h * HOUR - 330 * 60000;
  const ins = env.DB.raw.prepare('INSERT INTO posts (channel_id, file_name, title, caption, publish_at, status, media_key, updated_at) VALUES (?,?,?,?,?,?,?,?)');
  const yt = Number(ins.run(1, '', 'Zebra quantum riddle', '', at(0, 19), 'handed', null, Date.now()).lastInsertRowid);
  const ig = Number(ins.run(2, 'zz.mp4', '', 'Completely different words entirely', at(3, 18), 'scheduled', 'mkz', Date.now()).lastInsertRowid);
  let b = (await jsonReq('/api/pairs')).brands.find((x) => x.brandId === 1);
  assert.ok(b.missingOnInstagram.some((i) => i.key === 'p' + yt) && b.missingOnYouTube.some((i) => i.key === 'p' + ig));

  const out = await jsonReq('/api/suggest', { method: 'POST', body: { items: [{ key: 'n', channelIds: [2], matchAt: at(0, 19) }], held: [] } });
  assert.equal(Math.floor((out[0].publishAt + 330 * 60000) / 86400000), day);
  assert.ok(Math.abs(out[0].publishAt - at(0, 19)) >= 2 * HOUR);

  await jsonReq('/api/pairs/link', { method: 'POST', body: { a: 'p' + yt, b: 'p' + ig } });
  b = (await jsonReq('/api/pairs')).brands.find((x) => x.brandId === 1);
  assert.ok(b.pairs.some((p) => p.yt.key === 'p' + yt && p.how === 'You linked these'));
  await jsonReq('/api/pairs/unlink', { method: 'POST', body: { a: 'p' + yt, b: 'p' + ig } });
  await jsonReq('/api/pairs/skip', { method: 'POST', body: { key: 'p' + yt } });
  b = (await jsonReq('/api/pairs')).brands.find((x) => x.brandId === 1);
  assert.ok(!b.missingOnInstagram.some((i) => i.key === 'p' + yt) && !b.pairs.some((p) => p.yt.key === 'p' + yt));

  const yt2 = Number(ins.run(1, '', 'Another riddle', '', at(5, 19), 'handed', null, Date.now()).lastInsertRowid);
  await queueReel(at(5, 18), { pairWith: 'p' + yt2 }); // scheduling with pairWith records the link
  b = (await jsonReq('/api/pairs')).brands.find((x) => x.brandId === 1);
  assert.ok(b.pairs.some((p) => p.yt.key === 'p' + yt2 && p.how === 'You linked these'), JSON.stringify(b.pairs.map((p) => p.how)));
  env.DB.raw.prepare("DELETE FROM post_extra WHERE post_id IN (SELECT id FROM posts WHERE id IN (?,?,?) OR (channel_id=2 AND file_name='a.mp4' AND publish_at>?))").run(yt, ig, yt2, at(4, 0));
  env.DB.raw.prepare("DELETE FROM posts WHERE id IN (?,?,?) OR (channel_id=2 AND file_name='a.mp4' AND publish_at>?)").run(yt, ig, yt2, at(4, 0));
  env.DB.raw.prepare('DELETE FROM pair_links').run();
});

test('check token reports without saving anything', async () => {
  const before = env.DB.raw.prepare('SELECT COUNT(*) AS n FROM channels').get().n;
  const r = await jsonReq('/api/instagram/check', { method: 'POST', body: { token: 'EAAQ-secret-token-value-123456' } });
  assert.match(r.report, /Starts with EAAQ/);
  assert.ok(!r.report.includes('secret-token'));
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM channels').get().n, before);
});

test('add many hand-scheduled posts, including for an account with no login', async () => {
  const base = Date.now() + 20 * 86400000;
  const items = [0, 1, 2].map((i) => ({ publishAt: base + i * 86400000, title: `Manual ${i}` }));
  assert.deepEqual(await jsonReq('/api/posts/external', { method: 'POST', body: { channelId: 2, items } }), { added: 3, skipped: 0 });
  assert.deepEqual(await jsonReq('/api/posts/external', { method: 'POST', body: { channelId: 2, items: [items[0], { publishAt: base + 5 * 86400000 }] } }), { added: 1, skipped: 1 });
  assert.equal((await req('/api/posts/external', { method: 'POST', body: { channelId: 2, items: [{ publishAt: 5 }] } })).status, 400);

  const { id } = await jsonReq('/api/channels/manual', { method: 'POST', body: { brandId: 1, platform: 'instagram', name: 'my.second.account' } });
  const state = await jsonReq('/api/state');
  assert.equal(state.channels.find((c) => c.id === id).manual, 1);
  await jsonReq('/api/posts/external', { method: 'POST', body: { channelId: id, items: [{ publishAt: base, title: 'Mine' }] } });
  assert.ok((await jsonReq('/api/state')).channels.find((c) => c.id === id).queued >= 1);
  assert.equal((await req('/api/instagram/schedule', { method: 'POST', body: { channelId: id, key: 'x', caption: 'c', publishAt: base } })).status, 400);
  const out = await jsonReq('/api/suggest', { method: 'POST', body: { items: [{ key: 'k', channelIds: [id] }], held: [] } });
  assert.notEqual(Math.floor((out[0].publishAt + 330 * 60000) / 86400000), Math.floor((base + 330 * 60000) / 86400000));
  const before = calls.length;
  await tick(env, base + 3 * HOUR);
  assert.ok(!calls.slice(before).some((c) => c.url.includes('manual:')));
  assert.equal(env.DB.raw.prepare("SELECT status FROM posts WHERE title='Mine'").get().status, 'published');
  await jsonReq(`/api/channels/${id}`, { method: 'DELETE' });
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM posts WHERE channel_id=?').get(id).n, 0);
});

test('comment to DM: signed webhook, keyword rule, one message per comment, public reply, safe failures', async () => {
  const sign = async (text) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('app-secret-x'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return 'sha256=' + [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const hook = async (comment, { sig, account = '123' } = {}) => {
    const body = JSON.stringify({ object: 'instagram', entry: [{ id: account, time: 1, changes: [{ field: 'comments', value: comment }] }] });
    return worker.fetch(new Request(ORIGIN + '/webhooks/instagram', { method: 'POST', body, headers: { 'x-hub-signature-256': sig ?? (await sign(body)) } }), env);
  };
  const sends = () => calls.filter((c) => c.url.endsWith('/123/messages'));
  const channel = env.DB.raw.prepare("SELECT id FROM channels WHERE external_id='123'").get().id;

  // not set up yet: the address stays closed
  assert.equal((await worker.fetch(new Request(ORIGIN + '/webhooks/instagram'), env)).status, 503);
  env.META_WEBHOOK_VERIFY_TOKEN = 'verify-me'; env.META_WEBHOOK_APP_SECRET = 'app-secret-x';
  try {
    // the webhook secret never turns on appsecret_proof for normal calls
    assert.ok(!calls.some((c) => c.url.includes('appsecret_proof')));
    // Meta's ownership check
    const ok = await worker.fetch(new Request(ORIGIN + '/webhooks/instagram?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=4242'), env);
    assert.equal(await ok.text(), '4242');
    assert.equal((await worker.fetch(new Request(ORIGIN + '/webhooks/instagram?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1'), env)).status, 403);

    // rules need a word, a message and a connected account; manual accounts are refused
    assert.equal((await req('/api/dm/rule', { method: 'POST', body: { channelId: channel, keyword: '!!', message: 'Here is the link' } })).status, 400);
    assert.equal((await req('/api/dm/rule', { method: 'POST', body: { channelId: channel, keyword: 'LINK', message: 'x' } })).status, 400);
    const { id } = await jsonReq('/api/dm/rule', { method: 'POST', body: { channelId: channel, keyword: 'link', message: 'Here you go: https://example.com/guide', reply: 'Sent, check your DMs' } });
    const view = await jsonReq('/api/dm');
    assert.equal(view.rules.length, 1);
    assert.equal(view.secrets.verifyToken, true);
    assert.match(view.url, /\/webhooks\/instagram$/);

    // a forged or unsigned call does nothing
    const before = sends().length;
    assert.equal((await hook({ id: 'c100', text: 'link', from: { id: 'u1' } }, { sig: 'sha256=00' })).status, 403);
    assert.equal(sends().length, before);

    // another word, our own comment and a reply to someone: nothing is sent
    await hook({ id: 'c101', text: 'nice video', from: { id: 'u1' } });
    await hook({ id: 'c102', text: 'link', from: { id: '123' } });
    await hook({ id: 'c103', text: 'link', from: { id: 'u1' }, parent_id: 'c1' });
    await hook({ id: 'c104', text: 'linking things', from: { id: 'u1' } });
    assert.equal(sends().length, before);

    // the keyword, anywhere in a sentence: one private message and one public reply
    assert.equal((await hook({ id: 'c100', text: 'Send me the LINK please!', from: { id: 'u1' }, media: { id: 'm9' } })).status, 200);
    assert.equal(sends().length, before + 1);
    const body = new URLSearchParams(String(sends().at(-1).init.body));
    assert.deepEqual(JSON.parse(body.get('recipient')), { comment_id: 'c100' });
    assert.match(JSON.parse(body.get('message')).text, /example\.com\/guide/);
    assert.ok(calls.some((c) => c.url.endsWith('/c100/replies')));
    assert.equal(env.DB.raw.prepare("SELECT status FROM dm_log WHERE comment_id='c100'").get().status, 'sent');

    // Meta repeats the same notification: no second message
    await hook({ id: 'c100', text: 'link', from: { id: 'u1' } });
    assert.equal(sends().length, before + 1);

    // a rule limited to one post ignores comments on others
    await jsonReq('/api/dm/rule', { method: 'POST', body: { id, channelId: channel, keyword: 'link', mediaId: '555', message: 'Here you go: https://example.com/guide' } });
    await hook({ id: 'c200', text: 'link', from: { id: 'u2' }, media: { id: '777' } });
    assert.equal(sends().length, before + 1);
    await hook({ id: 'c201', text: 'link', from: { id: 'u3' }, media: { id: '555' } });
    assert.equal(sends().length, before + 2);

    // Meta refuses: it is recorded, shown, and never retried
    dmFails = true;
    await hook({ id: 'c300', text: 'link', from: { id: 'u4' }, media: { id: '555' } });
    await hook({ id: 'c300', text: 'link', from: { id: 'u4' }, media: { id: '555' } });
    dmFails = false;
    const failed = env.DB.raw.prepare("SELECT status, error FROM dm_log WHERE comment_id='c300'").get();
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /Not allowed/);
    assert.equal(sends().length, before + 3);

    // the daily limit
    env.DB.raw.prepare("UPDATE dm_log SET status='sent', at=? WHERE status IN ('failed')").run(Date.now());
    for (let i = 0; i < 100; i++) env.DB.raw.prepare("INSERT INTO dm_log (comment_id, rule_id, channel_id, at, status) VALUES (?,?,?,?, 'sent')").run('bulk' + i, id, channel, Date.now());
    await hook({ id: 'c400', text: 'link', from: { id: 'u5' }, media: { id: '555' } });
    assert.equal(env.DB.raw.prepare("SELECT status FROM dm_log WHERE comment_id='c400'").get().status, 'skipped');

    // no token or secret ever appears in the stored log
    const logged = JSON.stringify(env.DB.raw.prepare('SELECT * FROM dm_log').all());
    assert.ok(!logged.includes('app-secret-x'));
    await jsonReq('/api/dm/rule/delete', { method: 'POST', body: { id } });
    assert.equal((await jsonReq('/api/dm')).rules.length, 0);
  } finally {
    delete env.META_WEBHOOK_VERIFY_TOKEN; delete env.META_WEBHOOK_APP_SECRET;
  }
});

test('more Instagram options reach Meta, and a refusal still posts the Reel', async () => {
  const at = Date.now() + 60 * 24 * HOUR;
  const key = await queueReel(Date.now() + 59 * 24 * HOUR);
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key, caption: 'More options', publishAt: at,
    userTags: '@one.tag, two_tag, bad name!', locationId: 'abc 1234567', audioName: ' My <b>sound</b> ', aiLabel: true } });
  let before = calls.length;
  await tick(env, at - 60000);
  const first = calls.slice(before).filter((c) => c.url.endsWith('/123/media')).map((c) => new URLSearchParams(String(c.init.body))).find((p) => p.get('caption') === 'More options');
  assert.deepEqual(JSON.parse(first.get('user_tags')), [{ username: 'one.tag' }, { username: 'two_tag' }, { username: 'bad' }]);
  assert.equal(first.get('location_id'), '1234567');
  assert.equal(first.get('audio_name'), 'My bsound/b');
  assert.equal(first.get('is_ai_generated'), 'true');

  // too-short place numbers and blank options are not sent at all
  const at2 = Date.now() + 61 * 24 * HOUR;
  const key2 = await queueReel(Date.now() + 60.5 * 24 * HOUR);
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key: key2, caption: 'Plain', publishAt: at2, locationId: '12', userTags: '  ' } });
  before = calls.length;
  await tick(env, at2 - 60000);
  const plain = calls.slice(before).filter((c) => c.url.endsWith('/123/media')).map((c) => new URLSearchParams(String(c.init.body))).find((p) => p.get('caption') === 'Plain');
  assert.ok(plain && !plain.has('location_id') && !plain.has('user_tags') && !plain.has('audio_name') && !plain.has('is_ai_generated'));

  // Instagram refuses the place: the Reel goes out without the extras, with the reason kept
  const at3 = Date.now() + 62 * 24 * HOUR;
  const key3 = await queueReel(Date.now() + 61.5 * 24 * HOUR);
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key: key3, caption: 'Refused', publishAt: at3, locationId: '99999999', aiLabel: true } });
  refuseExtras = true;
  before = calls.length;
  await tick(env, at3 - 60000);
  refuseExtras = false;
  const tries = calls.slice(before).filter((c) => c.url.endsWith('/123/media')).map((c) => new URLSearchParams(String(c.init.body))).filter((p) => p.get('caption') === 'Refused');
  assert.equal(tries.length, 2);
  assert.ok(tries[0].has('location_id') && !tries[1].has('location_id') && !tries[1].has('is_ai_generated'));
  const row = env.DB.raw.prepare("SELECT status, error FROM posts WHERE caption='Refused'").get();
  assert.equal(row.status, 'processing');
  assert.match(row.error, /Posted without the extra options.*Invalid location id/);
});

test('YouTube tags and category are cleaned and sent', async () => {
  const at = Date.now() + 9 * HOUR;
  await jsonReq('/api/youtube/session', { method: 'POST', body: { channelId: 1, title: 'Tagged', description: 'D', publishAt: at, size: 10,
    tags: ' street food, #Mumbai , <b>chai</b>, street food, ' + 'x'.repeat(60), categoryId: '27' } });
  let body = JSON.parse(calls.findLast((c) => c.url.includes('/upload/youtube/v3/videos')).init.body);
  assert.deepEqual(body.snippet.tags, ['street food', 'Mumbai', 'bchai/b', 'x'.repeat(30)]);
  assert.equal(body.snippet.categoryId, '27');
  // an unknown category falls back to the default, and no tags means no tags field
  await jsonReq('/api/youtube/session', { method: 'POST', body: { channelId: 1, title: 'Plain tag', description: 'D', publishAt: at + HOUR, size: 10, categoryId: '999' } });
  body = JSON.parse(calls.findLast((c) => c.url.includes('/upload/youtube/v3/videos')).init.body);
  assert.equal(body.snippet.categoryId, '22');
  assert.ok(!('tags' in body.snippet));
});
