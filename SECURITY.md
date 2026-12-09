# Security

PostQueue stores platform access tokens (encrypted) in the owner's own Cloudflare account. Anyone who deploys it holds their own data; this repository holds none.

## Reporting a problem
Please do **not** open a public issue for a security problem. Use **Security, then Report a vulnerability** on this repository's GitHub page. Include what you found, how to repeat it, and what it could expose. Never include real tokens.

You can expect an answer within about a week. This is a spare-time project, so fixes may take longer; serious ones come first.

## What is in scope
- Ways to read or change someone's queue or tokens without the password
- Ways to leak stored tokens
- Mistakes in how the Worker handles the sign-in cookie, the Claude access link or the bio-link redirect

## For people running a copy
- Use a long, unique `APP_PASSWORD`; anyone who knows your address can reach the sign-in page.
- Never change `APP_SECRET` after connecting accounts, and never share it.
- If a token leaks, revoke it at the platform (Meta, Google) first, then reconnect.
- Turn off Claude access in Accounts when you are not using it.
