// Instagram API with Unified Login: a token generated in the Meta dashboard,
// used against graph.facebook.com.
import { call, encrypt, decrypt, HttpError } from './util.js';

const G = 'https://graph.facebook.com/v26.0';
const NEVER = 4102444800000; // these tokens do not expire (year 2100 placeholder)

// only needed if the Meta app has "Require app secret" switched on
export async function proof(env, token) {
  if (!env.META_APP_SECRET) return {};
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.META_APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(token)));
  return { appsecret_proof: [...mac].map((b) => b.toString(16).padStart(2, '0')).join('') };
}

async function get(env, token, path, params = {}) {
  return call(`${G}/${path}?` + new URLSearchParams({ ...params, ...(await proof(env, token)) }), {
    headers: { authorization: `Bearer ${token}` },
  });
}

async function post(env, token, path, params) {
  return call(`${G}/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, ...(await proof(env, token)) }),
  });
}

// when Meta refuses a token, say what the token actually is so the cause is visible
async function diagnose(env, token) {
  const bits = [];
  try { const me = await get(env, token, 'me', { fields: 'id,name' }); bits.push(`Token owner: ${me.name || me.id} (id ${me.id})`); } catch (e) { bits.push(`Token owner unknown (${e.message})`); }
  try { const p = await get(env, token, 'me/permissions'); bits.push('Permissions: ' + ((p.data || []).filter((x) => x.status === 'granted').map((x) => x.permission).join(', ') || 'none')); } catch { /* optional */ }
  try {
    const r = await call('https://graph.instagram.com/me?' + new URLSearchParams({ fields: 'username', access_token: token }));
    if (r.username) bits.push(`This is an Instagram-login token for @${r.username}`);
  } catch { /* not that kind of token */ }
  return bits.join('. ');
}

// "Check token": same facts as the error message, without saving anything
export async function check(env, token) {
  token = String(token || '').trim();
  if (token.length < 20) throw new HttpError(400, 'Paste the whole access token');
  let accounts = 'could not list accounts';
  try { accounts = ((await get(env, token, 'me/assigned_instagram_accounts', { fields: 'id,username' })).data || []).map((a) => `@${a.username}`).join(', ') || 'none'; } catch (e) { accounts = `refused (${e.message})`; }
  return { report: `Starts with ${token.slice(0, 4)}, ${token.length} characters. Accounts it can see: ${accounts}. ${await diagnose(env, token)}` };
}

export async function connect(env, { token, brandId, username, accountId }) {
  token = String(token || '').trim();
  if (token.length < 20) throw new HttpError(400, 'Paste the whole access token');
  let accounts;
  try {
    accounts = accountId
      ? [await get(env, token, String(accountId).replace(/\D/g, ''), { fields: 'id,username' })]
      : (await get(env, token, 'me/assigned_instagram_accounts', { fields: 'id,username' })).data || [];
  } catch (e) {
    const hint = /instagram_basic|permission|manage the object/i.test(e.message)
      ? ' This usually means the token was made for a different Instagram account, or this account has not accepted its tester invite. Generate the token again for this exact account, leave Account ID empty, and try again.'
      : '';
    throw new HttpError(400, `Meta rejected the token while ${accountId ? 'looking up the Account ID' : 'listing accounts'}. ${e.message}${hint} [${await diagnose(env, token)}]`);
  }
  const wanted = String(username || '').trim().replace(/^@/, '').toLowerCase();
  if (wanted) accounts = accounts.filter((a) => a.username?.toLowerCase() === wanted);
  if (!accounts.length) throw new HttpError(400, 'No matching Instagram account for this token. Check the username, or enter the account ID.');
  if (accounts.length > 1) throw new HttpError(400, `This token covers several accounts: ${accounts.map((a) => a.username).join(', ')}. Type the username you want.`);
  const [a] = accounts;
  await env.DB.prepare(
    `INSERT INTO channels (brand_id, platform, external_id, name, tokens, expires_at) VALUES (?, 'instagram', ?, ?, ?, ?)
     ON CONFLICT(platform, external_id) DO UPDATE SET brand_id=excluded.brand_id, name=excluded.name, tokens=excluded.tokens, expires_at=excluded.expires_at, error=NULL, synced_at=0`
  ).bind(brandId, String(a.id), a.username || String(a.id), await encrypt(env, { access: token }), NEVER).run();
  return { name: a.username };
}

const tokenOf = async (env, channel) => (await decrypt(env, channel.tokens)).access;

export async function createReel(env, channel, videoUrl, caption, options = {}) {
  const params = options.story
    ? { media_type: 'STORIES', video_url: videoUrl }
    : { media_type: 'REELS', video_url: videoUrl, caption };
  if (!options.story) {
    // a trial reel goes to non-followers first; Instagram shares it with everyone if it does well
    if (options.trial) params.trial_params = JSON.stringify({ graduation_strategy: 'SS_PERFORMANCE' });
    if (options.coverMs != null) params.thumb_offset = String(options.coverMs);
    if (options.collaborators?.length) params.collaborators = JSON.stringify(options.collaborators);
    const x = options.extras;
    if (x?.location) params.location_id = x.location;
    if (x?.userTags?.length) params.user_tags = JSON.stringify(x.userTags.map((username) => ({ username })));
    if (x?.audioName) params.audio_name = x.audioName;
    if (x?.ai) params.is_ai_generated = 'true';
  }
  const r = await post(env, await tokenOf(env, channel), `${channel.external_id}/media`, params);
  return r.id;
}

export const containerStatus = async (env, channel, id) =>
  get(env, await tokenOf(env, channel), id, { fields: 'status_code,status' });

export async function publish(env, channel, containerId) {
  const r = await post(env, await tokenOf(env, channel), `${channel.external_id}/media_publish`, { creation_id: containerId });
  return r.id;
}

// One private message to someone who commented (Meta allows one per comment, within 7 days)
export async function privateReply(env, channel, commentId, text) {
  return post(env, await tokenOf(env, channel), `${channel.external_id}/messages`, { recipient: JSON.stringify({ comment_id: commentId }), message: JSON.stringify({ text }) });
}

// A short public reply under the comment
export async function publicReply(env, channel, commentId, text) {
  return post(env, await tokenOf(env, channel), `${commentId}/replies`, { message: text });
}

export async function history(env, channel) {
  const token = await tokenOf(env, channel);
  const media = await get(env, token, `${channel.external_id}/media`, { fields: 'id,caption,media_type,timestamp,like_count,comments_count,permalink', limit: '25' });
  let refused = null;
  const rows = await Promise.all((media.data || []).map(async (m) => {
    let views = null;
    if (m.media_type === 'VIDEO') {
      const ins = await get(env, token, `${m.id}/insights`, { metric: 'views' }).catch((e) => { refused = e.message; return null; });
      views = ins?.data?.[0]?.values?.[0]?.value ?? null;
    }
    return { id: m.id, at: Date.parse(m.timestamp), views, scheduled: 0, title: (m.caption || '').slice(0, 80),
      likes: m.like_count ?? null, comments: m.comments_count ?? null, url: m.permalink || null };
  }));
  if (refused && rows.every((r) => r.views == null)) rows.warning = `Views not allowed by Meta (${refused})`;
  return rows;
}
