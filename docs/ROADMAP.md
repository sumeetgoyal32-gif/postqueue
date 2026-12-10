# Roadmap

What PostQueue can do with the logins it already has, what needs a new permission, and what stays manual.

## 1. Done: no reconnect or new token needed

| Feature | Where | Good to know |
|---|---|---|
| Cover image from any video frame | New post | Instagram: set at publish. YouTube: applied after processing, needs a phone-verified channel. |
| Invite collaborators (up to 3) | New post, Instagram row | The other account accepts the invite in the Instagram app. |
| Share the Reel to Story as well | New post, Instagram row | Videos up to 60 seconds. |
| Paid promotion label | New post, YouTube | Tick it for anything paid or gifted. |
| Hindi title and description | New post, YouTube | Written by Gemini; read it before scheduling. Text only, not dubbed audio. |
| Spoken language | New post, YouTube | Tells YouTube which language the video is in. |
| YouTube tags and category | New post, YouTube | Tags start from your caption's hashtags; edit them. Pick the category once per video. |
| Tag people | New post, Instagram row, More options | Usernames, separated by commas. |
| Place | New post, Instagram row, More options | Needs the number of the place's Facebook Page. Instagram has no place search for apps like this. |
| Name for the original audio | New post, Instagram row, More options | Can only be set once per Reel. |
| Instagram AI label | New post, Instagram row, More options | Also switched on when you tick the YouTube "realistic AI" box for the same video. |
| "Also do in the app" reminder | Queue | Dubbing, related video and Instagram translation cannot be set from outside the apps. |
| Check that YouTube really published | Automatic | Shows rejected, failed, removed or still-private videos in the queue. Does not reliably detect copyright blocks. |
| Alerts for failures and an empty queue | Accounts | Paste a Discord, Slack or ntfy.sh address. |
| Add posts you scheduled in the apps | Queue | Several at once or a repeating series, so the calendar plans around them. Works for an account with no login (manual account). |
| Claude access (read only) | Accounts | A private link you paste into Claude as a connector. Claude can read the queue, results, review and free slots. It cannot post or change anything, and never sees platform logins. Turn it off any time. |
| Same video, same day, different hours | New post, Queue | A video on several accounts goes out the same day, each at its own hour. Each account keeps its own place in line, so a video skipping one account leaves no hole there. Hours rotate among the good ones, so results show which hours work. |
| Line up what is already queued | Queue, "Same video, same day" | Previews, then moves queued Reels (and Stories) onto their YouTube video's day. Posts already on YouTube are not touched. |
| Pairs tab | Pairs | Matches each video's YouTube and Instagram post (same file, then matching title and caption, or a link you set) and lists what is missing on each side. "Add the Instagram video" opens New post with the account and the YouTube video's day filled in. "Not needed" hides a post that has no twin on purpose. |
| Gap warning | Queue | Flags 3 or more days with nothing posted on an account. |
| Tracked bio link | Accounts | `/go/<number>` counts visits for 30 days and adds UTM tags. Needs the brand's website filled in. |

## 2. Later: needs a new permission, token or account

| Feature | What it takes |
|---|---|
| Instagram reach, saves, shares, watch time, skip rate | `instagram_manage_insights`, then a new token |
| YouTube watch percentage, subscribers gained, shares | `yt-analytics.readonly`, enable YouTube Analytics API, reconnect |
| Add to playlists, read and reply to YouTube comments | `youtube.force-ssl`, reconnect |
| Reply to Instagram comments | `instagram_manage_comments`, new token |
| "Comment LINK, get a DM" | Comment and messaging permissions plus webhooks. Built (beta): [COMMENT_TO_DM.md](COMMENT_TO_DM.md). Confirmed working on a real account (comment, webhook, private reply); public reply and per-post rules not yet tried live |
| Connect another Instagram account | Its own token |
| Cross-post to a Facebook Page | A Page and its token |

Do these in one go: add every permission first, then reconnect each account once.

## 3. Manual: do these in the apps

- Trending or licensed music.
- Dubbed audio tracks (YouTube Studio). Check that auto-dubbing is on there.
- A Short's related-video link and pinned comment.
- Instagram's translation toggle (no API setting found).
- Filters, shopping tags, stickers and Instagram's music library (not offered through Meta's API for this kind of login), and YouTube end screens and cards (not in YouTube's upload API).
- The Instagram paid-partnership label: the API needs the partner's account ID, which is not built yet.
- Reels you schedule inside the Instagram app: add them to PostQueue by hand so the calendar knows.

## One setting to check

In Google Cloud, the OAuth app should be "In production". In "Testing", YouTube logins expire every 7 days.
