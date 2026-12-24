# deadlock-api-proxy

Cloudflare Worker behind https://api.fairfaxstats.com and https://fairfaxstats.com.

- Code: `worker.js` (API, bot, images, cron)
- Website: `site/index.html`, `site/style.css`, `site/app.js` - bundled into the Worker as text at deploy
  time (see `rules` in `wrangler.jsonc`), served at https://fairfaxstats.com
- Config: `wrangler.jsonc` (KV binding, 10-minute cron, custom domains)
- Deploys: every push to `main` is built and deployed by Cloudflare Workers Builds.
  Secrets (BOTGHOST_API_KEY, BOTGHOST_WEBHOOK_URL, ...) live in the Cloudflare dashboard, not here.
- **Test first:** push to the `test` branch and Cloudflare builds a separate copy at
  https://test-deadlock-api-proxy.omardhaher33.workers.dev (reads live data, changes nothing, can't post to Discord).
  Only push to `main` after Teacup has tested it and said yes.
- The hero/rank PNGs in this repo are loaded by the Worker via raw.githubusercontent.com, so keep their names and paths.

## Winter look and the winter event

- `const SITE_SEASON` in `worker.js`: `"winter"` = the snowy look, `""` = the usual brown leather and paper.
  `style.css` is shared; `winterize()` turns its browns blue and `site/winter.css` adds snow, lights and caps.
  `winter.css` is written by `python3 tools/winter.py` from `tools/winter.tpl.css`, so edit the template.
- `const WINTER_EVENT` in `worker.js` (and `EVENT` in `site/app.js`): when the event starts and ends. Event
  memories can only be marked while it's on; the mark stays afterwards. Presents count games between the two dates.
- `/winter` on the site (only teacup, signed in): drag the hats, set when the gifts open, lift a snowball ban. Saved in
  the lobby Durable Object (`/winter/settings`). Pictures without a saved place use `HAT_AT` in `site/app.js`.
- Gifts (`?type=presents`) give away nothing before opening time (`GIFTS_OPEN` until it's changed on `/winter`).
- `/snowballs`: who hit whom. Signed-in squad members only. The browser sends the moment of every click and
  `snowCheat()` in `worker.js` spots auto clickers: 24 hours out, and what they threw doesn't count.

## Website files

- `site/app.js` + `site/more.js` are one script (more.js is inserted at `/*@MORE@*/`); `site/style.css`, `site/ink.css`,
  `site/winter.css` and `site/book.css` are one stylesheet. They're served as `/assets/<build>/app.js` and `style.css`, kept
  by browsers for a year and replaced when `SITE_BUILD` changes, so bump it on every deploy.
- `site/lib`: rough.js 4.6.6 (hand-inked lines) and page-flip 2.0.7 (the Yearbook's pages), both MIT, loaded only where used.

## Health and maintenance links
- https://api.fairfaxstats.com/?type=health - cron status, KV writes today vs the free limit, CPU, crashes
- https://api.fairfaxstats.com/?type=gap_fill - games the scan skipped and the gap fill is adding
- https://api.fairfaxstats.com/?type=medal_recount&status=1 - whether medals match the current rules

## Secrets (Cloudflare dashboard > Worker > Settings > Variables and secrets)
- `BOTGHOST_API_KEY`, `BOTGHOST_WEBHOOK_URL` - Discord posts via BotGhost
- `DEADLOCK_API_KEY` - deadlock-api key (much higher limits for new games / match history)
- `CF_API_TOKEN` - Cloudflare API token with "Account Analytics: Read", for the usage numbers in ?type=health
