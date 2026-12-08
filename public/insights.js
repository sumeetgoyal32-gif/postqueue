// Pure logic for the calendar and the manager. No page access here, so it can be tested.
const DAY = 86400000;
export const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

// every day on which an account already has something: queued, scheduled elsewhere or published
export function busyDays(channelId, posts, history) {
  const days = new Set();
  for (const p of posts) if (p.channel_id === channelId && p.status !== 'failed') days.add(dayKey(p.publish_at));
  for (const h of history) if (h.channel_id === channelId) days.add(dayKey(h.at));
  return days;
}

export function nextFreeDay(days, now = Date.now(), weekdays = null) {
  const d = new Date(now); d.setHours(12, 0, 0, 0);
  if (new Date(now).getHours() >= 21) d.setDate(d.getDate() + 1); // too late to post today
  while (days.has(dayKey(d)) || (weekdays && !weekdays.includes(d.getDay()))) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// views where the platform gives them, otherwise likes and comments
export function scorer(rows) {
  const byViews = rows.some((r) => r.views != null);
  return { name: byViews ? 'views' : 'likes and comments', of: (r) => (byViews ? r.views : r.likes == null ? null : r.likes + 3 * (r.comments || 0)) };
}

const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const WINDOWS = [['Early morning', 0, 9], ['Late morning', 9, 12], ['Afternoon', 12, 17], ['Evening', 17, 21], ['Night', 21, 24]];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// groups need two posts before they count, so one lucky video does not become "the best time"
function ranked(posts, keyOf, typical) {
  const groups = new Map();
  for (const p of posts) {
    const k = keyOf(p);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(Math.min(p.score / typical, 4));
  }
  return [...groups].filter(([, v]) => v.length >= 2)
    .map(([name, v]) => ({ name, count: v.length, lift: v.reduce((a, b) => a + b, 0) / v.length }))
    .sort((a, b) => b.lift - a.lift);
}

export function review(history, now = Date.now()) {
  const score = scorer(history);
  const posts = history.filter((h) => now - h.at > 2 * DAY).map((h) => ({ ...h, score: score.of(h) })).filter((h) => h.score != null);
  const n = posts.length;
  const confidence = n < 8 ? 'Too few posts to be sure' : n < 20 ? 'Early signal' : 'Fairly reliable';
  if (!n) return { n, measure: score.name, confidence, typical: 0, winners: [], weak: [], times: [], days: [] };
  const typical = median(posts.map((p) => p.score));
  const base = typical || 1;
  const sorted = [...posts].sort((a, b) => b.score - a.score);
  return {
    n, measure: score.name, confidence, typical,
    winners: sorted.filter((p) => p.score >= base * 1.5).slice(0, 3),
    weak: sorted.filter((p) => p.score <= base * 0.5).slice(-3).reverse(),
    times: ranked(posts, (p) => { const h = new Date(p.at).getHours(); return WINDOWS.find(([, a, b]) => h >= a && h < b)[0]; }, base),
    days: ranked(posts, (p) => WEEKDAYS[new Date(p.at).getDay()], base),
  };
}

// small clean-up of the habits that make captions read as machine-written
export function tidy(text) {
  let tags = 0;
  return String(text || '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\*\*?/g, '')
    .replace(/#[\p{L}\p{N}_]+/gu, (t) => (++tags > 5 ? '' : t))
    .replace(/[ \t]+$/gm, '')
    .trim();
}
