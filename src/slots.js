// Picks posting times. Starts from general-purpose guesses and shifts toward the
// channel's own results as it collects mature posts.
import { START_HOURS } from '../public/strategy.js';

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

// Can this account post on this local day without breaking its plan?
// Plan = how many posts a week (never more than that in any 7 days) and how far apart they sit.
export function dayAllowed({ day, perDay, used, offsetMin }) {
  const local = (t) => Math.floor((t + offsetMin * 60000) / DAY);
  const days = used.map(local);
  const perDayCap = perDay < 1 ? 1 : Math.floor(perDay);
  if (days.filter((d) => d === day).length >= perDayCap) return false;
  if (perDay >= 1) return true;
  const gap = Math.max(1, Math.floor(1 / perDay + 0.01));       // 3 a week -> 2 days apart, 5 a week -> daily is fine
  if (days.some((d) => Math.abs(d - day) < gap)) return false;
  const cap = Math.ceil(perDay * 7 - 0.01);                       // most posts allowed in any 7 days
  for (let start = day - 6; start <= day; start++) {
    if (days.filter((d) => d >= start && d <= start + 6).length + 1 > cap) return false;
  }
  return true;
}

// The best hour on one day. Hours that have few real results (or few planned posts) get a bonus,
// so the plan tries different good hours instead of repeating one guess forever.
// apart: times of the same video on other accounts; keep this post at least 2 hours away from them.
export function slotOnDay({ day, history, used, offsetMin, now, platform = 'instagram', apart = [] }) {
  const { ranked, mature } = rankHours(history, offsetMin, now, platform);
  const hourOf = (t) => new Date(t + offsetMin * 60000).getUTCHours();
  const planned = {};
  for (const t of used) if (t > now - 2 * DAY) planned[hourOf(t)] = (planned[hourOf(t)] || 0) + 1;
  const free = ranked.map((r) => ({ ...r, at: day * DAY + r.hour * HOUR - offsetMin * 60000 }))
    .filter((r) => r.at >= now + LEAD && used.every((t) => Math.abs(t - r.at) >= MIN_GAP) && apart.every((t) => Math.abs(t - r.at) >= 2 * HOUR));
  if (!free.length) return null;
  const value = (r) => r.score * (1 + 0.4 / Math.sqrt(1 + r.n + (planned[r.hour] || 0)));
  const pick = [...free].sort((a, b) => value(b) - value(a))[0];
  const top = free[0];
  const label = new Date(Date.UTC(2000, 0, 1, pick.hour)).toLocaleTimeString('en-IN', { hour: 'numeric', hour12: true, timeZone: 'UTC' });
  return {
    at: pick.at,
    reason: pick.hour !== top.hour ? `Testing ${label}: not enough posts there yet to judge it`
      : mature < 12 ? `${label}: best starting guess (only ${mature} past posts to learn from)`
      : pick.n ? `${label}: your ${pick.n} past posts at this hour, out of ${mature}`
      : `${label}: general guess; no past posts at this hour`,
  };
}

// taken: timestamps already published or queued on this channel
export function nextSlots({ count, perDay, taken, history, offsetMin, now, platform = 'instagram' }) {
  const used = [...taken];
  const out = [];
  const local = (t) => Math.floor((t + offsetMin * 60000) / DAY);
  for (let day = local(now); out.length < count && day < local(now) + 400; day++) {
    for (;;) {
      if (out.length >= count || !dayAllowed({ day, perDay, used, offsetMin })) break;
      const slot = slotOnDay({ day, history, used, offsetMin, now, platform });
      if (!slot) break;
      used.push(slot.at);
      out.push(slot);
    }
  }
  return out;
}
