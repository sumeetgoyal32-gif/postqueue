// Facebook Page Reels: start an upload, let Meta fetch the file, then finish at publish time.
import { call, encrypt, decrypt, HttpError } from './util.js';
import { proof } from './instagram.js';

const G = 'https://graph.facebook.com/v26.0';
const NEVER = 4102444800000;

const get = async (env, token, path, params = {}) =>
  call(`${G}/${path}?` + new URLSearchParams({ ...params, ...(await proof(env, token)) }), {
    headers: { authorization: `Bearer ${token}` },
  });

const post = async (env, token, path, params) =>
  call(`${G}/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, ...(await proof(env, token)) }),
  });

export async function connect(env, { token, brandId, page }) {
  token = String(token || '').trim();
  if (token.length < 20) throw new HttpError(400, 'Paste the whole access token');
  let pages;
  try {
    pages = (await get(env, token, 'me/accounts', { fields: 'id,name,access_token', limit: '100' })).data || [];
  } catch (e) {
    throw new HttpError(400, 'Meta rejected the token. ' + e.message);
  }
  const wanted = String(page || '').trim().toLowerCase();
  if (wanted) pages = pages.filter((p) => p.id === wanted || p.name?.toLowerCase() === wanted);
  if (!pages.length) throw new HttpError(400, 'No matching Page for this token. Check the Page name and that the token has pages_show_list.');
  if (pages.length > 1) throw new HttpError(400, `This token covers several Pages: ${pages.map((p) => p.name).join(', ')}. Type the one you want.`);
  const [p] = pages;
  if (!p.access_token) throw new HttpError(400, 'Meta gave no Page token. You need full control of the Page.');
  await env.DB.prepare(
    `INSERT INTO channels (brand_id, platform, external_id, name, tokens, expires_at) VALUES (?, 'facebook', ?, ?, ?, ?)
     ON CONFLICT(platform, external_id) DO UPDATE SET brand_id=excluded.brand_id, name=excluded.name, tokens=excluded.tokens, expires_at=excluded.expires_at, error=NULL, synced_at=0`
  ).bind(brandId, String(p.id), p.name, await encrypt(env, { access: p.access_token }), NEVER).run();
  return { name: p.name };
}

const tokenOf = async (env, channel) => (await decrypt(env, channel.tokens)).access;

export async function createReel(env, channel, videoUrl) {
  const token = await tokenOf(env, channel);
  const { video_id: id, upload_url: uploadUrl } = await post(env, token, `${channel.external_id}/video_reels`, { upload_phase: 'start' });
  // the Page token only ever goes to Meta's own upload host
  if (new URL(uploadUrl).hostname !== 'rupload.facebook.com') throw new Error('Unexpected upload address from Meta');
  await call(uploadUrl, { method: 'POST', headers: { authorization: `OAuth ${token}`, file_url: videoUrl } });
  return id;
}

export const videoStatus = async (env, channel, id) =>
  (await get(env, await tokenOf(env, channel), id, { fields: 'status' })).status || {};

export async function publish(env, channel, videoId, caption) {
  await post(env, await tokenOf(env, channel), `${channel.external_id}/video_reels`, {
    upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: caption,
  });
}

// Facebook views are not read; its times follow the Instagram account of the same brand
export const history = async () => [];
