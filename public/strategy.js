// Posting rules drawn from docs/PLAYBOOK.md. Shared by the scheduler and the screens.
export const CADENCES = [[1, 'Every day'], [5 / 7, '5 a week'], [4 / 7, '4 a week'], [3 / 7, '3 a week'], [0.5, 'Every 2 days'], [2, '2 a day'], [3, '3 a day']];

// weekdays used for each weekly plan (0 = Sunday), leaning on the days large studies found strongest
const DAYS = {
  instagram: { 3: [2, 4, 6], 4: [1, 3, 4, 6], 5: [1, 2, 3, 4, 6] },
  youtube: { 3: [1, 5, 0], 4: [1, 4, 5, 0], 5: [1, 4, 5, 6, 0] },
};

// null means any day is fine
export function allowedDays(perDay, platform) {
  const week = perDay * 7;
  if (![3, 4, 5].some((n) => Math.abs(week - n) < 0.01)) return null;
  return (DAYS[platform] || DAYS.instagram)[Math.round(week)];
}

// starting hours until an account has its own history
export const START_HOURS = {
  instagram: { 9: 0.9, 12: 0.95, 15: 0.85, 18: 1.1, 19: 1.15, 20: 1.1, 21: 1.05 },
  youtube: { 9: 0.9, 12: 0.95, 16: 1.1, 18: 1.12, 19: 1.15, 20: 1.1, 21: 1.0 },
};

// what to suggest for an account, in plain words
export function recommend(platform, isBrand) {
  if (platform === 'youtube') return isBrand
    ? { value: 3 / 7, why: 'A few good Shorts a week is enough for a product channel. YouTube sets no minimum.' }
    : { value: 5 / 7, why: 'More Shorts means more chances to be picked up. Drop to 3 or 4 if quality slips.' };
  return isBrand
    ? { value: 3 / 7, why: '3 to 5 posts a week is where the large studies point. Start at 3.' }
    : { value: 5 / 7, why: '3 to 5 posts a week is where the large studies point. A growth account can use 5.' };
}

// things that limit reach and can be read straight from the file
export function checkVideo({ seconds, width, height }, platforms) {
  const out = [];
  if (!seconds || !width) return out;
  if (seconds > 180) out.push('Longer than 3 minutes: Instagram will not recommend it to new people, and YouTube will not treat it as a Short.');
  else if (seconds > 90 && platforms.includes('facebook')) out.push('Longer than 90 seconds: too long for a Facebook Reel.');
  if (width >= height) out.push('Not vertical. Use a 9:16 video.');
  if (Math.min(width, height) < 720) out.push('Low resolution. 1080 x 1920 looks best.');
  return out;
}
