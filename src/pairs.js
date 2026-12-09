// Matches each video's YouTube post with its Instagram post, so a video that is on one platform but missing on the other shows up.
// Order of trust: a pair you set yourself, then the same file name, then a close match on title and caption.
const DAY = 86400000;
const STOP = new Set('the and for with that this from you are was his her they what when how who why one next episode follow more part ep and not but all can its out our has had have will your into over then them were been just like get got'.split(' '));

export async function ensurePairs(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS pair_links (a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (a, b))').run();
}

const words = (t) => new Set((String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length >= 3 && !STOP.has(w)));

export function similarity(a, b) {
  const x = words(a); const y = words(b);
  if (!x.size || !y.size) return { shared: 0, score: 0 };
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return { shared, score: shared / Math.min(x.size, y.size) };
}

// pure matching, so it can be tested without a database
export function match(items, links) {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const pairs = [];
  const used = new Set();
  const apart = new Set(links.filter((l) => l.kind === 'apart').map((l) => `${l.a}|${l.b}`));
  const add = (yt, ig, how) => { pairs.push({ yt, ig, how }); used.add(yt.key); used.add(ig.key); };

  for (const l of links.filter((x) => x.kind === 'link')) {
    const yt = byKey.get(l.a); const ig = byKey.get(l.b);
    if (yt && ig && !used.has(yt.key) && !used.has(ig.key)) add(yt, ig, 'You linked these');
  }
  const skipped = new Set(links.filter((l) => l.kind === 'skip').map((l) => l.a));
  const left = (p) => items.filter((i) => i.platform === p && !used.has(i.key) && !skipped.has(i.key));

  for (const yt of left('youtube')) {
    if (!yt.fileName) continue;
    const ig = left('instagram').find((i) => i.fileName === yt.fileName && !apart.has(`${yt.key}|${i.key}`));
    if (ig) add(yt, ig, 'Same video file');
  }
  const cands = [];
  for (const yt of left('youtube')) for (const ig of left('instagram')) {
    if (apart.has(`${yt.key}|${ig.key}`) || Math.abs(yt.at - ig.at) > 4 * DAY) continue;
    const s = similarity(yt.text, ig.text);
    if (s.shared >= 2 && s.score >= 0.5) cands.push({ yt, ig, score: s.score, gap: Math.abs(yt.at - ig.at) });
  }
  cands.sort((p, q) => q.score - p.score || p.gap - q.gap);
  for (const c of cands) if (!used.has(c.yt.key) && !used.has(c.ig.key)) add(c.yt, c.ig, 'Title and caption look alike');

  return {
    pairs: pairs.sort((p, q) => Math.min(p.yt.at, p.ig.at) - Math.min(q.yt.at, q.ig.at)),
    missingOnInstagram: left('youtube').sort((p, q) => p.at - q.at),
    missingOnYouTube: left('instagram').sort((p, q) => p.at - q.at),
    skipped: items.filter((i) => skipped.has(i.key) && !used.has(i.key)).length,
  };
}

const all = async (stmt) => (await stmt.all()).results;

export async function pairs(env) {
  await ensurePairs(env);
  const now = Date.now();
  const brands = await all(env.DB.prepare('SELECT id, name FROM brands ORDER BY id'));
  const channels = await all(env.DB.prepare("SELECT id, brand_id, platform, name, external_id LIKE 'manual:%' AS manual FROM channels WHERE platform IN ('youtube','instagram')"));
  const links = await all(env.DB.prepare('SELECT a, b, kind FROM pair_links'));
  const out = [];
  for (const brand of brands) {
    const mine = channels.filter((c) => c.brand_id === brand.id);
    if (!mine.some((c) => c.platform === 'youtube') || !mine.some((c) => c.platform === 'instagram')) continue;
    const ids = mine.map((c) => c.id);
    const mark = ids.map(() => '?').join(',');
    const since = now - 45 * DAY;
    const posts = await all(env.DB.prepare(`SELECT id, channel_id, file_name, title, caption, publish_at, status FROM posts
      WHERE channel_id IN (${mark}) AND status NOT IN ('failed','cancelled','uploading') AND publish_at > ?
      AND id NOT IN (SELECT post_id FROM post_extra WHERE story=1)`).bind(...ids, since));
    const history = await all(env.DB.prepare(`SELECT channel_id, external_id, at, title, views FROM history WHERE channel_id IN (${mark}) AND at > ?
      AND external_id NOT IN (SELECT external_id FROM posts WHERE external_id IS NOT NULL)`).bind(...ids, since));
    const of = (id) => mine.find((c) => c.id === id);
    const items = [
      ...posts.map((p) => ({ key: 'p' + p.id, channelId: p.channel_id, platform: of(p.channel_id).platform, channel: of(p.channel_id).name, at: p.publish_at, fileName: p.file_name || '',
        text: p.status === 'external' ? '' : `${p.title || ''} ${p.caption || ''}`.trim(), status: p.status, hand: p.status === 'external' })),
      ...history.map((h) => ({ key: `h${h.channel_id}:${h.external_id}`, channelId: h.channel_id, platform: of(h.channel_id).platform, channel: of(h.channel_id).name, at: h.at, fileName: '',
        text: h.title || '', status: h.at > now ? 'scheduled' : 'published', views: h.views, hand: false })),
    ].map((i) => ({ ...i, text: i.text.slice(0, 200), upcoming: i.at > now }));
    out.push({ brandId: brand.id, brand: brand.name, ...match(items, links) });
  }
  return { brands: out };
}

export async function setLink(env, kind, a, b = '') {
  await ensurePairs(env);
  if (!a || (kind !== 'skip' && !b)) throw new Error('Pick both videos');
  await env.DB.prepare('INSERT OR REPLACE INTO pair_links (a, b, kind) VALUES (?,?,?)').bind(String(a), String(b), kind).run();
}

export async function unlink(env, a, b = '') {
  await ensurePairs(env);
  await env.DB.prepare('DELETE FROM pair_links WHERE a=? AND b=?').bind(String(a), String(b)).run();
  await env.DB.prepare('DELETE FROM pair_links WHERE a=? AND b=?').bind(String(a), '').run();
  if (b) await env.DB.prepare("INSERT OR REPLACE INTO pair_links (a, b, kind) VALUES (?,?, 'apart')").bind(String(a), String(b)).run();
}
