# Comment to get a link by DM (planned)

**Status: designed, not built, not tested.** This page is the plan, so anyone (including the author, later) can build it safely. Contributions are welcome; open an issue first.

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
2. **A webhook.** Meta calls a public address on your Worker whenever someone comments. This needs a new route (suggested `/webhooks/instagram`) that answers Meta's verification check and checks each notification's signature using your app secret. New secret: a verify token (`META_WEBHOOK_VERIFY_TOKEN`), plus the existing `META_APP_SECRET`.
3. **Access level.** Meta says Advanced Access (app review) is needed when your app serves Instagram accounts you do not own or manage. For your own accounts it should not be, but confirm in the Meta dashboard before relying on it.

## Plan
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

## How to test later (when you are ready)
1. In Meta's dashboard, add the permissions and the webhook, then generate a fresh token.
2. Use a **second personal Instagram account** to comment the keyword on a test Reel.
3. Check the DM arrives, then check that commenting again does not send a second one.
4. Only then turn it on for a real account.
