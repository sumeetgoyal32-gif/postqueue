// End-to-end against the real Worker code, with an in-memory database, bucket and fake platforms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { tick, mediaUrl } from '../src/publisher.js';
import { nextSlots } from '../src/slots.js';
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
    get: async (key) => (files.has(key) ? { size: files.get(key).length, body: files.get(key), writeHttpMetadata: () => {} } : null),
    delete: async (key) => files.delete(key),
  };
}

const calls = [];
let publishFails = null;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  calls.push({ url, init });
  const ok = (body, headers) => new Response(JSON.stringify(body), { status: 200, headers });
  if (url.includes('oauth2.googleapis.com/token')) return ok({ access_token: 'ya', refresh_token: 'yr', expires_in: 3600 });
  if (url.includes('/channels?part=snippet')) return ok({ items: [{ id: 'UC1', snippet: { title: 'Demo Channel' } }] });
  if (url.includes('/upload/youtube/v3/videos')) return ok({}, { location: 'https://upload.example/session' });
  if (url.includes('/me/assigned_instagram_accounts')) return ok({ data: [{ id: '123', username: 'demo_account' }, { id: '456', username: 'other' }] });
  if (url.endsWith('/123/media')) return ok({ id: 'container1' });
  if (url.includes('/container1?fields=status_code')) return ok({ status_code: 'FINISHED' });
  if (url.endsWith('/123/media_publish')) {
    if (publishFails === 'timeout') throw new Error('network timeout');
    return ok({ id: 'media1' });
  }
  if (url.includes('/channels?part=contentDetails')) return ok({ items: [{ contentDetails: { relatedPlaylists: { uploads: 'UP' } } }] });
  if (url.includes('/playlistItems?')) return ok({ items: [{ contentDetails: { videoId: 'old1' } }] });
  if (url.includes('/videos?part=snippet,statistics')) return ok({ items: [{ id: 'old1', status: { privacyStatus: 'public' }, snippet: { title: 'Old one', publishedAt: '2026-11-01T10:00:00Z' }, statistics: { viewCount: '900', likeCount: '40', commentCount: '3' } }] });
  if (url.includes('/me/accounts?')) return ok({ data: [{ id: '777', name: 'Demo Page', access_token: 'page-secret-token' }] });
  if (url.endsWith('/777/video_reels')) {
    return String(init.body).includes('upload_phase=start')
      ? ok({ video_id: 'v9', upload_url: 'https://rupload.facebook.com/video-upload/v26.0/v9' })
      : ok({ success: true });
  }
  if (url.startsWith('https://rupload.facebook.com/')) return ok({ success: true });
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

async function queueReel(at) {
  const { key, uploadId } = await jsonReq('/api/media/start', { method: 'POST', body: { name: 'a.mp4', type: 'video/mp4' } });
  const part = await jsonReq(`/api/media/part?key=${key}&uploadId=${uploadId}&n=1`, { method: 'PUT', body: new Uint8Array([1, 2, 3]) });
  await jsonReq('/api/media/complete', { method: 'POST', body: { key, uploadId, parts: [part] } });
  await jsonReq('/api/instagram/schedule', { method: 'POST', body: { channelId: 2, key, caption: 'Hello\nworld', publishAt: at, fileName: 'a.mp4' } });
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
  assert.ok(!stored.includes('EAA-secret') && !stored.includes('yr'));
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

test('weekly plans only use their weekdays', () => {
  const now = Date.UTC(2026, 11, 8, 0, 0);
  for (const platform of ['instagram', 'youtube']) {
    const slots = nextSlots({ count: 10, perDay: 3 / 7, taken: [], history: [], offsetMin: 330, now, platform });
    const used = slots.map((s) => new Date(s.at + 330 * 60000).getUTCDay());
    assert.ok(used.every((d) => allowedDays(3 / 7, platform).includes(d)), platform + used);
    assert.equal(new Set(slots.map((s) => Math.floor((s.at + 330 * 60000) / 86400000))).size, 10);
  }
  assert.equal(allowedDays(0.5, 'youtube'), null);
  assert.equal(checkVideo({ seconds: 200, width: 1920, height: 1080 }, []).length, 2);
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
