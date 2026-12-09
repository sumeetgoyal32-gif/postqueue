# Add a platform

PostQueue supports YouTube, Instagram and Facebook Page Reels. This page shows where a new platform (TikTok, Bluesky, Threads, X, LinkedIn...) plugs in. Open an **Add a platform** issue first so nobody builds the same one twice.

**Be honest about one thing:** there is no formal plugin interface yet. The three platforms follow a similar shape, but they are wired in with a few `if` branches. Your first pull request may tidy that into a proper interface. Reviewers will welcome it.

## Before you start
- The platform must have an **official API** for scheduled or direct video posting. No scraping, no password logins.
- Check whether you can **test it for free**. If the API needs a paid plan or an app review, say so in the issue.
- A video in PostQueue is a file in Cloudflare R2. A platform either **pulls** it from a public link (Instagram, Facebook) or the browser **pushes** it straight to the platform (YouTube).

## The pieces

| Where | What to add |
|---|---|
| `src/<platform>.js` | The platform module (below) |
| `src/publisher.js` | Add your module to the `{ youtube: yt, instagram: ig, facebook: fb }` map in `syncChannel`, and a branch in `step()` for the publish steps |
| `src/index.js` | A `<platform>/connect` route, modelled on `instagram/connect` and `facebook/connect` |
| `public/app.js` | A "+ Connect ..." button and form on the Accounts screen |
| `src/slots.js` | Posting limits for the platform, if different |
| `test/flow.test.mjs` | A fake of the platform's API (see how `globalThis.fetch` is faked) and a test that connects, schedules, publishes and reads history |
| `README.md`, `docs/ROADMAP.md` | A short setup step and the limits you found |

## The platform module
Study `src/facebook.js`: it is the smallest. A module exports:

- `connect(env, { token, brandId, ... })`: check the token, then save a row in `channels` with the token **encrypted** using `encrypt()` from `src/util.js`. Never store a token in plain text.
- `createReel(env, channel, videoUrl, caption, options)`: tell the platform to fetch the video; return an id to keep in `posts.container_id`.
- A status call and a `publish(...)` call, used by the minute-by-minute job in `src/publisher.js`.
- `history(env, channel)`: return recent posts as objects with `id`, `at` (milliseconds), `views`, `scheduled` (0 or 1), `title`, `likes`, `comments`, `url`. This feeds the Home charts, the best-times learning and the Pairs tab. Returning `[]` is allowed (Facebook does); the platform then just has no charts.

## Rules that keep PostQueue safe
1. A call that times out may have posted. Do **not** retry it automatically; set the status to `check` and let the owner look. See how `step()` treats `e.api` versus a timeout.
2. Stay inside the free plan: each minute-job run does at most a few requests. Do the slow part in the next run instead of waiting.
3. Never log or return tokens. Error messages shown in the app must not contain them.
4. No secrets in the repository: the real values live in Cloudflare secrets or the app's Accounts screen.

## Done when
- `npm test` passes with your new test.
- A real post from a free or test account was published and read back (say how you tested in the pull request).
- The README has a setup step another person could follow without you.
