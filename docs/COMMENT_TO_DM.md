# Comment to get a link by DM (beta)

**Status: tested on a real Instagram account.** The signed webhook, keyword match and private reply were confirmed working end to end (December 2026). Not yet tried on a real account: the optional public reply, the one-post-only rule, the daily cap and failure cases (these are covered by automated tests with fake Meta calls). Try it on a small account first.

## What it does
A viewer comments a keyword (for example `LINK`) on a Reel. PostQueue sends that person **one private message** with the link you chose, and can optionally post a short public reply under their comment.

## How Meta allows it
Meta calls this a **private reply**. The limits that shape the design:

- Only **one message** can be sent to the person who commented.
- It must be sent **within 7 days** of the comment.
- The message arrives with a link back to the post they commented on.
- Further messages are allowed only if the person replies to you.

Sources: Meta's [private replies](https://developers.facebook.com/docs/instagram-platform/private-replies/) and [comment moderation](https://developers.facebook.com/docs/instagram-platform/comment-moderation) pages. Re-read them before building; Meta changes these rules.

## What it needs
1. **Permissions** on the Instagram token: `instagram_manage_comments` and `instagram_manage_messages` (with Unified Login, the `comments` and `messages` webhook fields use these). Add them to the Unified Login configuration in your Meta app, then generate a new token for each account. Today's tokens do not have them.
2. **A webhook.** Meta calls a public address on your Worker whenever someone comments. This needs a new route (suggested `/webhooks/instagram`) that answers Meta's verification check and checks each notification's signature using your app secret. New secret: a verify token (`META_WEBHOOK_VERIFY_TOKEN`), plus `META_WEBHOOK_APP_SECRET`.
3. **Access level.** Meta says Advanced Access (app review) is needed when your app serves Instagram accounts you do not own or manage. For your own accounts it should not be, but confirm in the Meta dashboard before relying on it.

## How it is built
Code: `src/dm.js` (webhook, rules, log), `privateReply` and `publicReply` in `src/instagram.js`, the **Comment for a link (beta)** card on the Accounts screen, and a test in `test/flow.test.mjs`. Original plan:

1. Add a small table: rules per account, each with `keyword`, optional `post` (or all posts), `message` text with the link, optional `public_reply`, and an on/off switch.
2. Add a second table of **handled comment ids**, so a comment is never answered twice.
3. Webhook route: verify, read the comment text and id, find a matching rule, skip if already handled, then call the private reply endpoint (`POST /<IG_ID>/messages` with the comment id as the recipient). Optionally reply publicly with `POST /<comment-id>/replies`.
4. Keep each webhook call short, so it fits the free plan's per-request limit. Do slow work in the next minute-by-minute run instead.
5. Show rules and the last 20 results on the Accounts screen, with errors in plain words.
6. Tests: a fake Meta webhook and fake send call in `test/flow.test.mjs`.

## Safety rules (decide these before building)
- Reply only to people who typed the keyword. Never send unrequested messages.
- One message per comment, and a daily cap per account.
- No misleading wording and no pressure; say what the link is.
- Meta can restrict accounts that automate badly. Nobody can promise this is safe for an account; start on a small account.
- Treat comment text as untrusted: do not put it into links, or into anything that is run or saved without escaping.
- Turn it off by default, with one switch per account.

## Set it up and test it
0. Deploy, then set two secrets: `npx wrangler secret put META_WEBHOOK_VERIFY_TOKEN` (any long random text) and `npx wrangler secret put META_WEBHOOK_APP_SECRET` (the app secret of the Meta app that sends the webhook; do not use META_APP_SECRET, it would sign every other API call too). Until both exist the webhook address answers 503.
1. In Meta's dashboard, add the permissions, make a fresh token for each account and reconnect it. Open **Webhooks**, choose **Instagram**, paste the callback address shown in the card and your verify token, subscribe to **comments**, and turn webhooks on for each account.
1b. In the app, open Accounts, **Comment for a link**, add a rule (the word, the message with your link) and save.
2. Use a **second personal Instagram account** to comment the keyword on a test Reel.
3. Check the DM arrives, then check that commenting again does not send a second one.
4. Only then turn it on for a real account.

## Built-in safety
Only top-level comments that contain the word as a whole word (so `link` matches, `linking` does not). Never answers your own comments. One message per comment, remembered even if Meta repeats the notification. At most 100 messages a day per account. A refused message is logged with Meta's reason and never retried. Webhook calls without a valid signature are ignored.
