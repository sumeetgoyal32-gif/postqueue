<div align="center">

<img src="docs/logo.png" alt="PostQueue" width="420">

### A free social media manager for YouTube Shorts and Instagram Reels

You drop the videos and say where they go. PostQueue writes the captions, picks the days and hours, learns which hours work, keeps both platforms in step and warns you about gaps. It runs on Cloudflare's free tier: no server, no subscription.

[![Tests](https://github.com/sumeetgoyal32-gif/postqueue/actions/workflows/test.yml/badge.svg)](https://github.com/sumeetgoyal32-gif/postqueue/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-6366f1.svg)](LICENSE)
![Open source](https://img.shields.io/badge/Open%20source-yes-22c55e.svg)
![Free to use](https://img.shields.io/badge/Free%20to%20use-no%20subscription-8b5cf6.svg)
![Cloudflare Workers](https://img.shields.io/badge/Runs%20on-Cloudflare%20Workers-f38020.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-0ea5e9.svg)

[Try it in 2 minutes](#-try-it-in-2-minutes-no-accounts-needed) · [Why PostQueue](#-why-postqueue) · [Features](#-features) · [Extra features and why](#-extra-features-and-why-they-exist) · [How it works](#-how-it-works) · [Setup](#setup-windows-and-mac-once) · [Limits](#limits)

<img src="docs/screenshot.png" alt="PostQueue dashboard with sample data" width="820">

</div>

<p align="center">
<img src="docs/pairs.png" alt="Pairs tab listing videos missing on one platform" width="400">
<img src="docs/calendar.png" alt="Month calendar with free days" width="400">
</p>

## 🚀 Try it in 2 minutes (no accounts needed)

    git clone https://github.com/sumeetgoyal32-gif/postqueue.git
    cd postqueue
    npm install
    npm run demo

Open the address it prints (usually http://localhost:8787) and sign in with the password `demo`. You get a made-up brand with two accounts and 36 days of fake results, so you can click through Home, Calendar, Pairs and Manager. Nothing is sent anywhere; publishing needs real accounts (see [Setup](#setup-windows-and-mac-once)).

## 💡 Why PostQueue

Most schedulers stop at the calendar. PostQueue was built to act like a manager for someone who posts the same short videos to several accounts: it decides *when*, learns from your own results, and notices what you forgot.

| | PostQueue | Typical paid scheduler | Self-hosted open source (e.g. Postiz) |
|---|---|---|---|
| Cost | $0 on free tiers | Per channel or per user, monthly | Free code, but you run a server and database |
| Setup | Your own free Cloudflare, Google and Meta accounts; the Meta developer app is the slowest step | Sign in and connect | Server, database, queue, plus the same platform approvals |
| Chooses days and hours for you | Yes, and learns from your results | Often fixed slots or paid add-ons | Not a documented feature |
| Same video on YouTube and Instagram, kept in step | Yes (Pairs, same-day pairing) | Usually manual | Not a documented feature |
| Warns about gaps and forgotten platforms | Yes | Usually no | Not a documented feature |
| Your tokens | In your own Cloudflare account, encrypted | On the vendor's servers | On your server |
| Platforms | YouTube, Instagram, Facebook Pages (beta) | Many | 30+ |

PostQueue is deliberately narrow: short video on a few platforms, done well and for free. For many networks and teams, a larger tool is the better choice. Want another platform here? See [Contributing](#-contributing).

**What free means in practice:** Cloudflare's free plan allows 100,000 Worker requests a day, a 500 MB database and 10 GB of video storage (Cloudflare may ask for a card to switch on storage). The YouTube API and Gemini have their own free quotas. A large video library will outgrow 10 GB; files are deleted from storage after posting, so this rarely matters. Costs and plans change, so check each provider before relying on this.

## 🤖 How this was built

PostQueue was built by one person working with Claude (an AI assistant from Anthropic), writing the code and tests together. The author set the requirements, ran it on his own accounts, and reviews what ships. There is an automated test suite (`npm test`, 30+ tests against fake platform APIs) that runs on every change. Treat it like any young open-source project: read the code before trusting it with your accounts, and report what you find.

**Not yet verified against real services:** the Claude connector inside claude.ai, covers, collaborators and Story sharing on real posts, and Meta's AI translation after an API publish. Facebook Page posting is in beta. See [the roadmap](docs/ROADMAP.md) for what needs extra permissions.

## Posting strategy

Weekly posting plans, caption rules, trial reels and file checks follow [the playbook](docs/PLAYBOOK.md).

Also built in: video covers, Instagram collaborators, tagged people, place, audio name and AI label, Story sharing, YouTube tags and category, YouTube paid-promotion label and Hindi title and description, a check that YouTube really published, failure alerts, and a tracked bio link. A private read-only link lets Claude review your queue and results. What needs extra permissions or stays manual is listed in [the roadmap](docs/ROADMAP.md).

## ✨ Features

| | |
|---|---|
| 🎬 **Watches your video, writes the caption** | Google Gemini looks at the video and drafts titles, descriptions and captions for you to edit. |
| 📈 **Reads your channel, suggests when to post** | Learns from your past posts and their views, then proposes the date and time for each video. |
| 📊 **One control panel** | The week ahead, plus views, likes, comments and top posts across your accounts, filtered by brand or account. |
| 🗓️ **Month calendar** | See every scheduled and published video, and the next free day for each account. Warns before doubling up on a day. |
| 🧠 **Manager** | Which videos did well or poorly, the best times and days, and a written review of what to make next. |
| ⚡ **Do it for me** | Drop videos, pick accounts, one click: captions, free days, scheduled. |
| 📦 **Bulk scheduling** | Drop several videos, pick accounts for each, schedule them all in one click. |
| 🔁 **One video, many accounts** | Send the same video to YouTube and Instagram, with captions written per account. Facebook Page posting is in beta: not yet tested against a real Page. |
| 🗂️ **Brands** | Keep each brand's accounts and writing tone separate. |
| ⏳ **Runway view** | See how many videos each account has queued and when it runs out. |
| 🔌 **Official APIs only** | No password sharing, no browser bots. |
| 🔒 **Your own copy** | Runs in your own Cloudflare account. Account tokens are stored encrypted. |

## 🧩 Extra features, and why they exist

PostQueue began as a plain scheduler. Everything below was added because real use, with two YouTube channels and several Instagram accounts, showed a gap. If a screen or setting looks odd, this is why it is there.

| Feature | The problem it solves |
|---|---|
| **Pairs tab** | One video usually goes to both YouTube and Instagram, but the two lists drift apart: a video gets scheduled on one and forgotten on the other, or scheduled straight in an app. Pairs matches each video's posts across platforms (same file, then matching title and caption, or a link you set) and lists what is missing on each side. |
| **Add the missing half** (Pairs, then New post) | Fixes a missing post in two clicks: the account is chosen and the other platform's day is filled in. The same dropdown is on every video card in New post. |
| **Line up what is already queued** (Pairs) | Fixes schedules made before pairing existed. It previews first, then moves only queued Reels (and their Stories) onto their YouTube video's day. Posts already on YouTube are never touched. |
| **Same video, same day, different hours** | To learn which hour works, compare the same video on the same day. Spread over different days, weekday effects get mixed in. |
| **Hours that rotate** | A scheduler that always picks one hour never learns anything. It tries each good hour a few times, labelled "Testing 8 pm", and your own results take over after about a dozen posts. |
| **Each account keeps its own place in line** | A video sent to only one account used to push every other account's days back and leave holes. Now only the accounts a video goes to move forward. |
| **Gap warning** | Flags three or more days with nothing posted on an account, in Queue and on Home, so a missing video is noticed before the hole appears. |
| **Posts you scheduled yourself** (Queue) | Meta does not share posts scheduled inside the Instagram app. Add their time so PostQueue plans around them. An account with no login can be added as a manual account, so its schedule still shows on the calendar. |
| **Check token only** (Instagram form) | Shows what a token can see (owner, permissions, accounts) without saving it, so a wrong token is clear in seconds. |
| **Claude access (read only)** | Lets an AI assistant read your queue, results and free slots to review them with you. It cannot post or change anything and never sees platform logins. Turn it off any time. |
| **Alerts** | A message to Discord, Slack or ntfy when a post fails or an account is running out of videos, so nothing fails quietly. |
| **Tracked bio link** | Counts real visits from each profile link and adds UTM tags, so you can see which account sends visitors. |
| **YouTube publish check** | Shows videos that were rejected, removed, failed or left private, because a scheduled video can fail after upload. |
| **Covers, collaborators, Story sharing, paid-promotion label, spoken language, Hindi text** | The upload options you would otherwise set by hand in each app. A reminder, "Also do in the app", lists what only the apps can do (dubbing, related video, Instagram translation). |

Where things live: **New post** schedules videos. **Queue** and **Calendar** show what is scheduled. **Pairs** shows what is missing between platforms and fixes it. **Manager** reviews results. **Home** collects anything that needs attention and links to the right screen. Plans for features that need new permissions are in [the roadmap](docs/ROADMAP.md).

## 🆓 Free and open source

MIT licensed: use it, change it, share it. There is no subscription and no paid plan.
It is built to fit the free tiers of Cloudflare, the YouTube API and Gemini, each of which has its own limits
(Cloudflare may ask for a card to switch on file storage).

## ⚙️ How it works

```mermaid
flowchart LR
    A[Drop videos] --> B[AI drafts captions]
    B --> C[Suggested times]
    C --> D[Schedule all]
    D --> E[YouTube publishes at the set time]
    D --> F[PostQueue publishes Instagram and Facebook Reels at the set time]
```

<details>
<summary><b>See the new post screen</b></summary>
<br>
<img src="docs/upload.png" alt="PostQueue new post screen with a sample video" width="820">
</details>

> Each person runs their own copy with their own Cloudflare, Google and Meta accounts. Nothing is shared
> between copies. This is a personal project, not affiliated with YouTube, Instagram, Meta, Google or Cloudflare.
> You are responsible for following each platform's rules. No tool can guarantee views or account safety.

**Never put keys, tokens or passwords in this repository or in a chat.** They go only into
`npx wrangler secret put ...` prompts, or into the PostQueue app itself (Instagram tokens).

---

## Setup (Windows and Mac, once)

Replace `<APP>` below with your app address, for example `https://postqueue.yourname.workers.dev`.

The `npx` and `npm` commands are the same on both. Only opening the folder and editing the config differ.

### Step 1: Prepare your computer
Download this repository (**Code**, **Download ZIP**) and unzip it, or `git clone` it.

#### Windows
1. Install Node.js 22 or newer from nodejs.org.
2. Open the project folder, click the address bar, type `cmd`, press Enter.
3. Run:

       node -v
       npm install
       copy wrangler.example.toml wrangler.toml

#### Mac
1. Install Node.js 22 or newer from nodejs.org (or `brew install node`).
2. Open **Terminal** (press Cmd + Space, type `terminal`, press Enter).
3. Type `cd ` (with a space), drag the project folder onto the Terminal window, press Enter.
4. Run:

       node -v
       npm install
       cp wrangler.example.toml wrangler.toml

Linux works the same way as Mac. `wrangler.toml` holds your own IDs and is ignored by git.

### Step 2: Cloudflare
An account that already hosts other sites is fine; this is a separate project.

1. `npx wrangler login`, then click **Allow** in the browser.
2. `npx wrangler d1 create postqueue`. If asked to add it to the config, type **n**.
3. Open the config (Windows: `notepad wrangler.toml`, Mac: `open -e wrangler.toml`), replace
   `PASTE_DATABASE_ID_HERE` with your `database_id`, save.
   Change `TZ_OFFSET_MIN` if you are not on Indian time (minutes ahead of UTC).
4. In dash.cloudflare.com open **R2 Object Storage** and activate it (may ask for a card; 10 GB is free).
5. Run:

       npx wrangler r2 bucket create postqueue-media
       npm run db:init
       npm run deploy

   Answer **n** to adding the bucket to the config. The last command prints your `<APP>` address.
6. Set the sign-in password:

       npx wrangler secret put APP_PASSWORD

7. Make a random key, copy it, and store it (never change it afterwards, or reconnect every account):

       node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
       npx wrangler secret put APP_SECRET

8. Open `<APP>` and sign in. In **Accounts**, rename the sample brand or add your own.

Use a long, unique password: anyone who knows your app address can reach the sign-in page.

### Step 3: YouTube
1. console.cloud.google.com: **New project** `postqueue`.
2. Search **YouTube Data API v3**, click **Enable**.
3. Search **Google Auth Platform**, **Get started**: app name `PostQueue`, your email, audience **External**.
4. **Branding**: home page `<APP>`, privacy policy `<APP>/privacy`, authorized domain `yourname.workers.dev`.
5. **Audience**: **Publish app**. (In "Testing", logins expire every 7 days.)
6. **Clients**, **Create client**: **Web application**, redirect URI `<APP>/auth/youtube/callback`.
7. Run, pasting each value:

       npx wrangler secret put GOOGLE_CLIENT_ID
       npx wrangler secret put GOOGLE_CLIENT_SECRET

8. In PostQueue, **Accounts**, **+ Connect YouTube** under each brand. On the unverified-app warning: **Advanced**, continue.

### Step 4: Instagram (Unified Login)
1. Every account must be **public** and **Professional** (Creator or Business).
2. Register at https://developers.facebook.com/async/registration (while logged in to Facebook).
3. https://developers.facebook.com/apps/creation/: app `PostQueue`, use case
   **Manage messaging & content on Instagram**, with a business portfolio (free).
4. **Permissions and features**: add `instagram_basic`, `instagram_content_publish` and
   `instagram_manage_insights` (needed for Instagram views).
5. **API setup with Unified login**: create a configuration and tick all of those permissions in it
   (the configuration decides what the token can do); token expiry **never**.
6. **Generate access tokens**: **Add account** (Instagram Tester). Accept the invite at
   https://www.instagram.com/accounts/manage_access/ under **Tester invites**.
7. **Generate token** and copy it immediately.
8. In PostQueue: **Accounts**, **+ Connect Instagram** under the brand, enter the username, paste the token.
9. Repeat 6 to 8 for each account.

If an account belongs to a business portfolio you do not administer, the token must come from a system user in the portfolio that owns it, with that account assigned to the user. A token that lists only ads permissions is rejected. **Check token only** in the Instagram form shows what a token can see, without saving it.

No redirect URL, app ID or app secret is needed. If an error mentions `appsecret_proof`, run
`npx wrangler secret put META_APP_SECRET`.

### Step 5: Facebook Page (optional, beta)
Works with Pages, not personal profiles. Meta renames these screens often.
1. In your Meta app, **Add use case**, **Manage everything on your Page**, and add the permissions
   `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
2. **App settings**, **Basic**: privacy policy `<APP>/privacy`, pick a category. Switch the app to **Live**
   (posts from an app in Development mode may be visible only to you).
3. business.facebook.com, **Settings**, **System users**: add one (Admin), **Assign assets**: your Page
   (full control) and your app.
4. **Generate new token**: choose the app, expiry **Never**, tick the three permissions, copy it.
5. In PostQueue: **Accounts**, **+ Connect Facebook Page** under the brand, enter the Page name, paste the token.

Turn off Instagram's own "share to Facebook" if you see double posts.

### Step 6: Captions
Create a key at https://aistudio.google.com/apikey, then `npx wrangler secret put GEMINI_API_KEY`.
Google may use free-tier content to improve its products, so don't upload anything confidential.

### Step 7: Test
Schedule one throwaway video (it goes public) to one YouTube channel and one Instagram account, 20 minutes ahead.
YouTube Studio should show **Scheduled**; later the Queue tab should show **Published**.
Check both posts from a different account.

---

## Daily use
1. **Upload:** drop videos, tick accounts, add a one-line note if useful.
2. **Do it for me** schedules straight away. **Preview first** lets you edit, then **Schedule all**.
   Keep the tab open until uploads finish.
3. **Queue:** see when each account runs out of videos, and any stretch with nothing posted.
4. **Pairs:** check that each video is on both platforms. Add or link anything missing.
5. **Home:** the week ahead, how your posts did, and anything that needs attention.
6. New app to promote: **Accounts**, **Add a brand**.

## Limits
- Dashboard numbers cover the latest 50 YouTube and 25 Instagram posts per account.
  Instagram views need `instagram_manage_insights`; likes and comments work without it.
- Videos up to 14 MB are sent whole to the AI; larger ones send 6 still frames with no sound.
- Timing is a general guess until an account has about a dozen posts older than 2 days.
- Edit or delete a scheduled YouTube video in YouTube Studio. To realign a pair, PostQueue moves the Instagram side to match.
- Meta does not share posts scheduled inside the Instagram app. Add their times by hand in **Queue**.
- Facebook Reels must be 3 to 90 seconds. Their times follow Instagram; Facebook views are not read.
- Reels: MP4 or MOV, under 300 MB. Files are deleted from storage after posting.
- A Reel marked "Check the app before retrying" may already be live. Look first.

## Updating
Get the new files (`git pull`, or download again and copy over, keeping your `wrangler.toml`), then run
`npm install` and `npm run deploy`. Press Ctrl + F5 (Mac: Cmd + Shift + R) in the app.

## Development
    npm test            # runs against fake platform APIs
    npm run demo        # the app with made-up data, password: demo
    npm run deploy      # after any code change

## 🤝 Contributing

Ideas, bug reports and new platforms are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); to add a platform, follow [docs/ADD_A_PLATFORM.md](docs/ADD_A_PLATFORM.md) and open an **Add a platform** issue first. Wanted: TikTok, Bluesky, Threads, X, LinkedIn (some need paid API access: say so in the issue), and testers for the new [comment-to-DM automation](docs/COMMENT_TO_DM.md) ("comment LINK, get the link in your DMs", beta, working on a real account; testers welcome). Security problems: see [SECURITY.md](SECURITY.md). Releases are listed in [CHANGELOG.md](CHANGELOG.md).

## License
[MIT](LICENSE)
