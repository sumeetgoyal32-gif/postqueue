import { call, encrypt, decrypt, HttpError } from './util.js';

const API = 'https://www.googleapis.com/youtube/v3';
const SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';

export const authUrl = (env, redirect, state) =>
  'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: SCOPES,
    access_type: 'offline', prompt: 'consent select_account', state,
  });

const token = (env, params) => call('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }),
});

export async function connect(env, code, redirect, brandId) {
  const t = await token(env, { code, redirect_uri: redirect, grant_type: 'authorization_code' });
  if (!t.refresh_token) throw new HttpError(400, 'Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.');
  const me = await call(`${API}/channels?part=snippet&mine=true`, { headers: { authorization: `Bearer ${t.access_token}` } });
  const ch = me.items?.[0];
  if (!ch) throw new HttpError(400, 'No YouTube channel found on that account.');
  await env.DB.prepare(
    `INSERT INTO channels (brand_id, platform, external_id, name, tokens, expires_at) VALUES (?, 'youtube', ?, ?, ?, ?)
     ON CONFLICT(platform, external_id) DO UPDATE SET brand_id=excluded.brand_id, name=excluded.name, tokens=excluded.tokens, expires_at=excluded.expires_at, error=NULL`
  ).bind(brandId, ch.id, ch.snippet.title, await encrypt(env, { access: t.access_token, refresh: t.refresh_token }),
    Date.now() + t.expires_in * 1000).run();
}

async function accessToken(env, channel) {
  const t = await decrypt(env, channel.tokens);
  if (channel.expires_at > Date.now() + 120000) return t.access;
  const fresh = await token(env, { refresh_token: t.refresh, grant_type: 'refresh_token' });
  channel.tokens = await encrypt(env, { access: fresh.access_token, refresh: t.refresh });
  channel.expires_at = Date.now() + fresh.expires_in * 1000;
  await env.DB.prepare('UPDATE channels SET tokens=?, expires_at=? WHERE id=?').bind(channel.tokens, channel.expires_at, channel.id).run();
  return fresh.access_token;
}

// YouTube's own category numbers
export const CATEGORIES = { 1: 'Film & Animation', 2: 'Autos & Vehicles', 10: 'Music', 15: 'Pets & Animals', 17: 'Sports', 19: 'Travel & Events', 20: 'Gaming', 22: 'People & Blogs', 23: 'Comedy', 24: 'Entertainment', 25: 'News & Politics', 26: 'Howto & Style', 27: 'Education', 28: 'Science & Technology', 29: 'Nonprofits & Activism' };

// tags: no angle brackets, 30 characters each, 500 in total (YouTube counts the commas and quotes too)
export function cleanTags(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  const out = []; let used = 0;
  for (const raw of list) {
    const t = String(raw).replace(/[<>#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!t || out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    const cost = t.length + (t.includes(' ') ? 2 : 0) + 1;
    if (used + cost > 480) break;
    out.push(t); used += cost;
  }
  return out;
}

// Starts a resumable upload. The browser then PUTs the file straight to YouTube.
export async function startUpload(env, channel, origin, v) {
  const lang = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(v.language || '') ? v.language : null;
  const hindi = v.hindi?.title && lang !== 'hi' ? { title: v.hindi.title, description: v.hindi.description } : null;
  const parts = ['snippet', 'status', v.paid && 'paidProductPlacementDetails', hindi && 'localizations'].filter(Boolean);
  const res = await fetch(`https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=${parts}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await accessToken(env, channel)}`,
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-length': String(v.size),
      'x-upload-content-type': v.type || 'video/mp4',
      origin,
    },
    body: JSON.stringify({
      snippet: { title: v.title, description: v.description, categoryId: CATEGORIES[v.categoryId] ? String(v.categoryId) : '22', ...(cleanTags(v.tags).length ? { tags: cleanTags(v.tags) } : {}), ...(lang || hindi ? { defaultLanguage: lang || 'en' } : {}), ...(lang ? { defaultAudioLanguage: lang } : {}) },
      ...(v.paid ? { paidProductPlacementDetails: { hasPaidProductPlacement: true } } : {}),
      ...(hindi ? { localizations: { hi: hindi } } : {}),
      status: {
        privacyStatus: 'private', // required for publishAt; YouTube makes it public at that time
        publishAt: new Date(v.publishAt).toISOString(),
        selfDeclaredMadeForKids: !!v.madeForKids,
        containsSyntheticMedia: !!v.synthetic,
      },
    }),
  });
  const url = res.headers.get('location');
  if (!res.ok || !url) {
    const body = await res.json().catch(() => ({}));
    throw new HttpError(502, 'YouTube refused the upload: ' + (body.error?.message || res.status));
  }
  return url;
}

export async function videoState(env, channel, id) {
  const r = await call(`${API}/videos?part=status,processingDetails&id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${await accessToken(env, channel)}` } });
  return r.items?.[0] || null;
}

export async function setThumbnail(env, channel, id, image) {
  await call(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?uploadType=media&videoId=${encodeURIComponent(id)}`, {
    method: 'POST', duplex: 'half',
    headers: { authorization: `Bearer ${await accessToken(env, channel)}`, 'content-type': 'image/jpeg' },
    body: image,
  });
}

export async function history(env, channel) {
  const auth = { headers: { authorization: `Bearer ${await accessToken(env, channel)}` } };
  const me = await call(`${API}/channels?part=contentDetails&mine=true`, auth);
  const list = me.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!list) return [];
  const items = await call(`${API}/playlistItems?part=contentDetails&maxResults=50&playlistId=${list}`, auth)
    .catch((e) => { if (e.message.startsWith('404')) return { items: [] }; throw e; });
  const ids = (items.items || []).map((i) => i.contentDetails.videoId);
  if (!ids.length) return [];
  const videos = await call(`${API}/videos?part=snippet,statistics,status&id=${ids.join(',')}`, auth);
  return (videos.items || []).flatMap((v) => {
    const { privacyStatus, publishAt } = v.status;
    const scheduled = privacyStatus === 'private' && publishAt && Date.parse(publishAt) > Date.now();
    if (!scheduled && privacyStatus !== 'public') return [];
    return [{
      id: v.id,
      at: Date.parse(scheduled ? publishAt : v.snippet.publishedAt),
      views: scheduled ? null : Number(v.statistics?.viewCount ?? 0),
      scheduled: scheduled ? 1 : 0,
      title: v.snippet.title,
      likes: v.statistics?.likeCount == null ? null : Number(v.statistics.likeCount),
      comments: v.statistics?.commentCount == null ? null : Number(v.statistics.commentCount),
      url: `https://www.youtube.com/shorts/${v.id}`,
    }];
  });
}
