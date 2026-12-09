# Changelog

## Unreleased
- Comment-to-DM (beta): someone comments your word on a Reel and gets one private message with your link. Rules, daily cap and a results log on the Accounts screen. Needs two secrets and Meta webhook setup: see docs/COMMENT_TO_DM.md. Confirmed working on a real Instagram account; public reply and per-post rules are covered by tests only. The webhook uses its own `META_WEBHOOK_APP_SECRET`.

## 1.0.0
First public release.

- Schedule YouTube Shorts and Instagram Reels (and Facebook Page Reels, beta) from one place; videos are sent to YouTube at upload and to Instagram and Facebook at the set time.
- AI captions from the video itself (Google Gemini), editable before scheduling.
- Scheduling brain: per-account pacing, same video on both platforms the same day at different hours, rotating test hours, best times learned from your own results.
- Pairs tab, "line up what is queued", and gap warnings, so no platform is forgotten.
- Home, Calendar, Queue and Manager screens, alerts, read-only Claude access, tracked bio link.
- `npm run demo`: try the app with made-up data and no accounts.
