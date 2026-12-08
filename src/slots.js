// Picks posting times. Starts from general-purpose guesses and shifts toward the
// channel's own results as it collects mature posts.
import { allowedDays, START_HOURS } from '../public/strategy.js';

const HOUR = 3600000;
const DAY = 86400000;
const K = 4;            // how many posts it takes to half-trust an hour's own data
const MIN_GAP = 3 * HOUR;
export const LEAD = 30 * 60000;

export function rankHours(history, offsetMin, now, platform = 'instagram') {
  const PRIOR = START_HOURS[platform] || START_HOURS.instagram;
  const byViews = history.some((h) => h.views != null);
  const mature = history
    .map((h) => ({ ...h, views: byViews ? h.views : h.likes == null ? null : h.likes + 3 * (h.comments || 0) }))
    .filter((h) => !h.scheduled && h.views != null && now - h.at > 2 * DAY);
  const average = mature.reduce((sum, h) => sum + h.views, 0) / (mature.length || 1) || 1;
  const buckets = {};
  for (const h of mature) {
    const hour = new Date(h.at + offsetMin * 60000).getUTCHours();
    (buckets[hour] ||= []).push(Math.min(h.views / average, 4)); // cap so one viral post does not decide everything
  }
  const hours = new Set(Object.keys(PRIOR).map(Number));
  for (const [h, v] of Object.entries(buckets)) if (v.length >= 3 && +h >= 7 && +h <= 23) hours.add(+h);
  const ranked = [...hours].map((hour) => {
    const v = buckets[hour] || [];
    const learned = (v.reduce((a, b) => a + b, 0) + K) / (v.length + K);
    return { hour, n: v.length, score: learned * (PRIOR[hour] ?? 0.9) };
  }).sort((a, b) => b.score - a.score);
  return { ranked, mature: mature.length };
}

// taken: timestamps already published or queued on this channel
export function nextSlots({ count, perDay, taken, history, offsetMin, now, platform = 'instagram' }) {
  const { ranked, mature } = rankHours(history, offsetMin, now, platform);
  const weekdays = allowedDays(perDay, platform);
  const used = [...taken];
  const out = [];
  const local = (t) => Math.floor((t + offsetMin * 60000) / DAY);
  const perDayCap = perDay < 1 ? 1 : Math.floor(perDay);
  const spacing = !weekdays && perDay < 1 ? Math.round(1 / perDay) : 1;

  for (let day = local(now); out.length < count && day < local(now) + 400; day++) {
    if (weekdays && !weekdays.includes((day + 4) % 7)) continue; // 1 Jan 1970 was a Thursday
    for (;;) {
      if (out.length >= count) break;
      if (used.filter((t) => local(t) === day).length >= perDayCap) break;
      if (spacing > 1 && used.some((t) => Math.abs(local(t) - day) < spacing)) break;
      const free = ranked.map((r) => ({ ...r, at: day * DAY + r.hour * HOUR - offsetMin * 60000 }))
        .filter((r) => r.at >= now + LEAD && used.every((t) => Math.abs(t - r.at) >= MIN_GAP));
      if (!free.length) break;
      // every 4th slot tries the least-tested good hour, otherwise it never learns anything new
      const explore = (used.length + 1) % 4 === 0 && free.length > 1;
      const pick = explore ? [...free.slice(0, 4)].sort((a, b) => a.n - b.n)[0] : free[0];
      used.push(pick.at);
      out.push({
        at: pick.at,
        reason: explore ? 'Test slot: trying a less-used hour'
          : mature < 12 ? `Starting guess (only ${mature} past posts to learn from)`
          : pick.n ? `Your ${pick.n} past posts at this hour, out of ${mature}`
          : `General guess; no past posts at this hour`,
      });
    }
  }
  return out;
}
