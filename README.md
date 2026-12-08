# PostQueue

A private, own-use scheduler for YouTube Shorts and Instagram Reels, hosted on Cloudflare's free tier.
Drop videos, tick accounts, get captions and suggested times, click **Schedule all**.

![PostQueue queue screen with sample data](docs/screenshot.png)

Each person runs their own copy with their own Cloudflare, Google and Meta accounts. Nothing is shared
between copies. This is a personal project, not affiliated with YouTube, Instagram or Cloudflare;
you are responsible for following each platform's rules.

- YouTube: the browser uploads straight to YouTube with a publish time.
- Instagram: the video waits in Cloudflare R2 and a job that runs every minute publishes it.
- Captions: Google Gemini. Timing: general guesses at first, then each account's own results.

**Never put keys, tokens or passwords in this repository or in a chat.** They go only into
`npx wrangler secret put ...` prompts, or into the PostQueue app itself (Instagram tokens).

---

## Setup (Windows, once)

Replace `<APP>` below with your app address, for example `https://postqueue.yourname.workers.dev`.

### Step 1: Prepare the PC
1. Install Node.js 22 or newer (nodejs.org).
2. Download this repository (**Code**, **Download ZIP**) and unzip it, or `git clone` it.
3. Open the project folder, click the address bar, type `cmd`, press Enter.
4. Run:

       node -v
       npm install
       copy wrangler.example.toml wrangler.toml

   (On Mac or Linux use `cp`.) `wrangler.toml` holds your own IDs and is ignored by git.

### Step 2: Cloudflare
An account that already hosts other sites is fine; this is a separate project.

1. `npx wrangler login`, then click **Allow** in the browser.
2. `npx wrangler d1 create postqueue`. If asked to add it to the config, type **n**.
3. `notepad wrangler.toml`, replace `PASTE_DATABASE_ID_HERE` with your `database_id`, save.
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

8. Open `<APP>` and sign in. In **Channels**, rename the sample brand or add your own.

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

8. In PostQueue, **Channels**, **+ Connect YouTube** under each brand. On the unverified-app warning: **Advanced**, continue.

### Step 4: Instagram (Unified Login)
1. Every account must be **public** and **Professional** (Creator or Business).
2. Register at https://developers.facebook.com/async/registration (while logged in to Facebook).
3. https://developers.facebook.com/apps/creation/: app `PostQueue`, use case
   **Manage messaging & content on Instagram**, with a business portfolio (free).
4. **Permissions and features**: add `instagram_basic`, `instagram_content_publish`,
   and `instagram_manage_insights` if offered (without it, Instagram views are not read).
5. **API setup with Unified login**: create a configuration with those permissions; token expiry **never**.
6. **Generate access tokens**: **Add account** (Instagram Tester). Accept the invite at
   https://www.instagram.com/accounts/manage_access/ under **Tester invites**.
7. **Generate token** and copy it immediately.
8. In PostQueue: **Channels**, **+ Connect Instagram** under the brand, enter the username, paste the token.
9. Repeat 6 to 8 for each account.

No redirect URL, app ID or app secret is needed. If an error mentions `appsecret_proof`, run
`npx wrangler secret put META_APP_SECRET`.

### Step 5: Captions
Create a key at https://aistudio.google.com/apikey, then `npx wrangler secret put GEMINI_API_KEY`.
Google may use free-tier content to improve its products, so don't upload anything confidential.

### Step 6: Test
Schedule one throwaway video (it goes public) to one YouTube channel and one Instagram account, 20 minutes ahead.
YouTube Studio should show **Scheduled**; later the Queue tab should show **Published**.
Check both posts from a different account.

---

## Daily use
1. **Upload:** drop videos, tick accounts, add a one-line note if useful.
2. **Write captions and pick times**, edit anything, **Schedule all**. Keep the tab open until uploads finish.
3. **Queue:** see when each account runs out of videos.
4. New app to promote: **Channels**, **Add a brand**.

## Limits
- Videos up to 14 MB are sent whole to the AI; larger ones send 6 still frames with no sound.
- Timing is a general guess until an account has about a dozen posts older than 2 days.
- Edit or delete a scheduled YouTube video in YouTube Studio.
- Reels scheduled inside the Instagram app are not visible to this tool.
- Reels: MP4 or MOV, under 300 MB. Files are deleted from storage after posting.
- A Reel marked "Check the app before retrying" may already be live. Look first.

## Development
    npm test            # runs against fake platform APIs
    npm run deploy      # after any code change
