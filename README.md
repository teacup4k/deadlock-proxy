# deadlock-api-proxy

Cloudflare Worker behind https://api.fairfaxstats.com and https://fairfaxstats.com.

- Code: `worker.js` (API, bot, images, cron) and `server/*.mjs` (gifts, builds, Code Words)
- Website: `site/` - bundled into the Worker as text at deploy time (see `rules` in `wrangler.jsonc`),
  served at https://fairfaxstats.com
- Config: `wrangler.jsonc` (KV binding, 10-minute cron, custom domains)
- Deploys: every push to `main` is built and deployed by Cloudflare Workers Builds.
  Secrets (BOTGHOST_API_KEY, BOTGHOST_WEBHOOK_URL, ...) live in the Cloudflare dashboard, not here.
- **Test first:** push to the `test` branch and Cloudflare builds a separate copy at
  https://test-deadlock-api-proxy.omardhaher33.workers.dev (reads live data, changes nothing, can't post to Discord).
  Only push to `main` after Teacup has tested it and said yes.
- The hero/rank PNGs in this repo are loaded by the Worker via raw.githubusercontent.com, so keep their names and paths.

## Who can do what

- Looking around needs nothing. Changing anything (picture, memories, gifts, builds, word lists, snowballs, posting to
  Discord) needs one of the five, signed in with Discord. The server checks the signed cookie every time (`sessionUser`).
- Guests get a pass (name + hero + normal/gloat/critical) and can sit down at the party games, nothing else. A guest can't
  take one of the five names. The pass is a cookie with a random key (`/auth/guest`); others only ever see a hash of it.
- On the test site Discord can't sign anyone in, so you stand in for one of the five instead (`/auth/test`, test site only).

## Kept in Durable Objects (class `WaveRoom`), not in KV

One object per party table, plus the lobby object, which keeps everything shared: Wavelength cards, Code Words lists,
snowballs, hats, gifts (`gift:<id>`) and saved builds. The test site has its own, so nothing made there reaches the live site.

- **Secret Santa** (`server/santa.mjs`, `site/santa.js`, `site/gifts.js`): 14 kinds of gifts, each changes something on the
  site for the person it's for. Only the name on the tag can open one, not before `SANTA_OPEN` (or the time set on
  `/winter`); until then the server doesn't send what's inside to anyone but its maker.
- **Builds** (`server/builds.mjs`, `site/builds.js`): `/items/build`, `/items/build/edit`, `/b/<id>`. For anyone who wants to
  use them elsewhere: `?type=builds` (all, add `&player=` or `&hero=`, or `&bot=1` for
  ten fixed rows BotGhost can read), `?type=build&id=<id>` (ours, or `g<number>` for one
  from the game), `?type=build_image&id=<id>` (picture), `?type=hero_kit&hero=<id>`.
- **Code Words** (`server/codewords.mjs`, `site/words.js`): `/words/<ROOM>`, our own words at `/play/words`. Easy = pictures
  on heroes and items, no clock. Hard = words with two meanings, no pictures, 90 s a turn. The key is only sent to spymasters.

## Winter look and the winter event

- `const SITE_SEASON` in `worker.js`: `"winter"` = the snowy look, `""` = the usual brown leather and paper.
  `style.css` is shared; `winterize()` turns its browns blue and `site/winter.css` adds snow, lights and caps.
  `winter.css` is written by `python3 tools/winter.py` from `tools/winter.tpl.css`, so edit the template.
- `const WINTER_EVENT` in `worker.js` (and `EVENT` in `site/app.js`): when the event starts and ends. Event
  memories can only be marked while it's on; the mark stays afterwards.
- `/winter` on the site (only teacup, signed in): drag the hats, set when the gifts open, lift a snowball ban. Saved in
  the lobby Durable Object (`/winter/settings`). Pictures without a saved place use `HAT_AT` in `site/app.js`.
- `/snowballs`: who hit whom. Signed-in squad members only. The browser sends the moment of every click and
  `snowCheat()` in `worker.js` spots auto clickers: 24 hours out, and what they threw doesn't count.

## Website files

- `site/app.js` and the smaller files (`APP_ALL` in `worker.js` has the list) are one script, inserted at `/*@MORE@*/`; the
  `.css` files are one stylesheet. They're served as `/assets/<build>/app.js` and `style.css`, kept by browsers for a year
  and replaced when `SITE_BUILD` changes, so bump it on every deploy.
- A new legendary medal gets the stage at the top of the home page for five days (`LEGEND_DAYS` in `site/legend.js`).
- Sounds: `site/snd/sounds.mp3` and `grand.mp3` hold every sound in one file each, `sounds.js` says where. They're mixed by
  `python3 tools/sounds.py` from two CC0 collections (named at the top of that file). `play("name")` in `site/sound.js`.
- `site/lib`: rough.js 4.6.6 (hand-inked lines) and page-flip 2.0.7 (the Yearbook's pages), both MIT, loaded only where used.

## Health and maintenance links
- https://api.fairfaxstats.com/?type=health - cron status, KV writes today vs the free limit, CPU, crashes
- https://api.fairfaxstats.com/?type=gap_fill - games the scan skipped and the gap fill is adding
- https://api.fairfaxstats.com/?type=medal_recount&status=1 - whether medals match the current rules

## Secrets (Cloudflare dashboard > Worker > Settings > Variables and secrets)
- `BOTGHOST_API_KEY`, `BOTGHOST_WEBHOOK_URL` - Discord posts via BotGhost
- `DEADLOCK_API_KEY` - deadlock-api key (much higher limits for new games / match history)
- `CF_API_TOKEN` - Cloudflare API token with "Account Analytics: Read", for the usage numbers in ?type=health
