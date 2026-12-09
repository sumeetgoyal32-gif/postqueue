// Read-only door for Claude (MCP over plain HTTP). It never returns platform tokens or the Gemini key.
import { safeEqual, json, HttpError } from './util.js';
import { review } from '../public/insights.js';
import { recommend } from '../public/strategy.js';

const hex = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function createKey(env) {
  const key = 'pq_' + [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('mcp_key_hash', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(await hex(key)).run();
  return key;
}
export const revokeKey = (env) => env.DB.prepare("DELETE FROM settings WHERE key='mcp_key_hash'").run();
export const hasKey = async (env) => !!(await env.DB.prepare("SELECT value FROM settings WHERE key='mcp_key_hash'").first());

async function allowed(env, key) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key='mcp_key_hash'").first();
  return !!(row && key && safeEqual(row.value, await hex(key)));
}

const day = (t, offset) => new Date(t + offset * 60000).toISOString().replace('T', ' ').slice(0, 16);
const chan = { type: 'object', properties: { channel_id: { type: 'integer', description: 'Account id from get_accounts' } }, required: ['channel_id'] };

const TOOLS = [
  ['get_accounts', 'Every connected account: brand, platform, posts per day, how many are queued, when the queue runs out, bio-link clicks (30 days), last stats refresh.', { type: 'object', properties: {} }],
  ['get_queue', 'Upcoming and recently failed posts with time, status and any error. Times are local.', { type: 'object', properties: { channel_id: { type: 'integer' }, limit: { type: 'integer' } } }],
  ['get_performance', 'Published videos of one account with views, likes and comments, newest first.', { type: 'object', properties: { channel_id: { type: 'integer' }, limit: { type: 'integer' } }, required: ['channel_id'] }],
  ['get_review', 'Analysis of one account: typical post, best times and days with lift, top and weak posts, confidence.', chan],
  ['suggest_slots', 'The next free posting times for an account under the posting plan (cadence, weekdays, one video a day).', { type: 'object', properties: { channel_id: { type: 'integer' }, count: { type: 'integer' } }, required: ['channel_id'] }],
];

async function run(name, args, d) {
  const { env } = d;
  const offset = Number(env.TZ_OFFSET_MIN || 330);
  const id = Number(args.channel_id);
  const need = async () => {
    const c = await env.DB.prepare('SELECT id, platform, name, per_day, brand_id FROM channels WHERE id=?').bind(id).first();
    if (!c) throw new HttpError(404, 'No such account. Call get_accounts.');
    return c;
  };
  const rows = (channelId, limit) => env.DB.prepare(
    `SELECT h.at, h.title, h.views, m.likes, m.comments, m.url, h.external_id FROM history h
     LEFT JOIN metrics m ON m.channel_id=h.channel_id AND m.external_id=h.external_id
     WHERE h.channel_id=? AND h.scheduled=0 ORDER BY h.at DESC LIMIT ?`).bind(channelId, limit).all().then((r) => r.results);

  if (name === 'get_accounts') {
    const s = await d.state(env);
    return s.channels.map((c) => ({
      id: c.id, brand: s.brands.find((b) => b.id === c.brand_id)?.name, platform: c.platform, name: c.name, posts_per_day: c.per_day,
      queued: c.queued, queue_runs_out: c.runs_out ? day(c.runs_out, offset) : null, past_posts_read: c.past, bio_link_clicks_30d: c.clicks, stats_refreshed: c.synced_at ? day(c.synced_at, offset) : null, problem: c.error || null,
    }));
  }
  if (name === 'get_queue') {
    const s = await d.state(env);
    return s.posts.filter((p) => !id || p.channel_id === id).slice(0, Math.min(100, args.limit || 40))
      .map((p) => ({ id: p.id, channel_id: p.channel_id, title: p.title || p.file_name, when: day(p.publish_at, offset), status: p.status, error: p.error || null }));
  }
  if (name === 'get_performance') {
    await need(); await d.ensureMetrics(env);
    return (await rows(id, Math.min(200, args.limit || 50))).map((r) => ({ posted: day(r.at, offset), title: r.title, views: r.views, likes: r.likes, comments: r.comments, url: r.url }));
  }
  if (name === 'get_review') {
    await need(); await d.ensureMetrics(env);
    const r = review((await rows(id, 1000)).map((x) => ({ ...x, channel_id: id })));
    return r;
  }
  if (name === 'suggest_slots') {
    const c = await need();
    const { taken, history } = await d.timeline(env, id);
    const at = d.nextSlots({ count: Math.min(14, args.count || 5), perDay: c.per_day, taken, history, offsetMin: offset, now: Date.now(), platform: c.platform });
    return { plan: recommend(c.platform, false), slots: at.map((s) => ({ when: day(s.at, offset), why: s.reason })) };
  }
  throw new HttpError(400, 'Unknown tool');
}

const rpc = (id, result) => json({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => json({ jsonrpc: '2.0', id, error: { code, message } });

export async function handle(req, env, url, deps) {
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const key = bearer || decodeURIComponent(url.pathname.split('/')[2] || '');
  if (!(await allowed(env, key))) return new Response('Unauthorized', { status: 401 });
  if (req.method !== 'POST') return new Response('Use POST', { status: 405, headers: { allow: 'POST' } });
  let msg;
  try { msg = await req.json(); } catch { return fail(null, -32700, 'Bad JSON'); }
  if (Array.isArray(msg)) return fail(null, -32600, 'Batches are not supported');
  const { id, method, params = {} } = msg;
  if (id === undefined) return new Response(null, { status: 202 }); // notifications
  if (method === 'initialize') return rpc(id, { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'postqueue', version: '1.0.0' } });
  if (method === 'ping') return rpc(id, {});
  if (method === 'tools/list') return rpc(id, { tools: TOOLS.map(([name, description, inputSchema]) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) });
  if (method === 'tools/call') {
    if (!TOOLS.some(([n]) => n === params.name)) return fail(id, -32602, 'Unknown tool');
    try {
      const out = await run(params.name, params.arguments || {}, { env, ...deps });
      return rpc(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] });
    } catch (e) {
      return rpc(id, { isError: true, content: [{ type: 'text', text: e.message }] });
    }
  }
  return fail(id, -32601, 'Method not found');
}
