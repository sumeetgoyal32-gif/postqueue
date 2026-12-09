# Contributing

PostQueue is small on purpose: one Cloudflare Worker, plain JavaScript, no build step. Most changes are an afternoon's work.

## Good first contributions
- **A new platform.** Follow [docs/ADD_A_PLATFORM.md](docs/ADD_A_PLATFORM.md). Open an "Add a platform" issue first so two people don't build the same one.
- **Something you tripped over in setup.** Fix the README step. This is the most useful contribution, because setup is the hardest part.
- **A bug.** Add a failing test in `test/flow.test.mjs`, then fix it.

## Run it
    npm install
    npm test          # fake platforms, no accounts needed
    npm run demo      # the app with made-up data on your computer, password: demo

## Rules
1. **No secrets, ever.** No tokens, keys, passwords, real database ids or app addresses in code, issues, screenshots or commits. Real values live in `wrangler.toml` (ignored by git) and Cloudflare secrets. CI scans for common key patterns.
2. **Official APIs only.** No scraping, no browser bots, no asking users for platform passwords.
3. **Free tier first.** A change should still fit Cloudflare's free plan (small requests, no long CPU work in the minute-by-minute job).
4. **Tests for behaviour.** Anything that changes scheduling, publishing or pairing needs a test.
5. **Say how AI was used.** AI-assisted contributions are welcome. State the tool and what it wrote in the pull request, and make sure you understand every line you submit.
6. **Keep it plain.** The audience is creators, not only developers. Error messages and screens should say what happened and what to do.

## Pull requests
Keep them small and focused. Describe the problem before the solution. Expect a first reply within a few days; this is a spare-time project.

By contributing you agree your work is released under the [MIT licence](LICENSE).
