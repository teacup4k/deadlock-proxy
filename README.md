# deadlock-api-proxy

Cloudflare Worker behind https://api.fairfaxstats.com and https://fairfaxstats.com.

- Code: `worker.js` (API, bot, images, cron) and `server/*.mjs` (builds, Code Name, the yearbook's notes, the office, the guest book, Discord, the rows behind the medals)
- Website: `site/` - turned into small files by `tools/build.mjs`, which Cloudflare runs before every deploy (see
  "Website files"), served at https://fairfaxstats.com
- Config: `wrangler.jsonc` (KV binding, 10-minute cron, custom domains)
- Deploys: every push to `main` is built and deployed by Cloudflare Workers Builds.
  Secrets (DISCORD_CLIENT_SECRET, SESSION_SECRET, ...) live in the Cloudflare dashboard, not here.
- **Test first:** push to the `test` branch and Cloudflare builds a separate copy at
  https://test-deadlock-api-proxy.omardhaher33.workers.dev (reads live data, changes nothing, sends nothing to Discord by itself).
  Only push to `main` after Teacup has tested it and said yes.
- The hero/rank PNGs in this repo are loaded by the Worker via raw.githubusercontent.com, so keep their names and paths.

## Who can do what

- Looking around needs nothing. Changing anything (picture, hat, memories, builds, yearbook notes, snowballs, posting to
  Discord) needs one of the five, signed in with Discord. The server checks the signed cookie every time (`sessionUser`).
- Guests get a pass (name + hero + normal/gloat/critical) and can sit down at the party games, nothing else. A guest can't
  take one of the five names. The pass is a cookie with a random key (`/auth/guest`); others only ever see a hash of it.
- On the test site Discord can't sign anyone in, so you stand in for one of the five instead (`/auth/test`, test site only).

## Kept in Durable Objects (class `WaveRoom`), not in KV

One object per party table, plus the lobby object, which keeps everything shared: Wavelength cards (`cards`), Code Name cards
(`codename-cards`, their pictures `cardpic:<id>`), yearbook notes (`yearnotes:<year>`), snowballs, hats (`winter`) and
saved builds. The test site has its own, so nothing made there reaches the live site.

- **Builds** (`server/builds.mjs`, `site/builds.js`): `/items/build`, `/items/build/edit`, `/b/<id>`. For anyone who wants to
  use them elsewhere: `?type=builds` (all, add `&player=` or `&hero=`, or `&bot=1` for
  ten fixed rows BotGhost can read), `?type=build&id=<id>` (ours, or `g<number>` for one
  from the game), `?type=build_image&id=<id>` (picture), `?type=hero_kit&hero=<id>`.
- **Code Name** (`server/codename.mjs`, `site/codename.js`): `/codename/<ROOM>`, four players at least. The key is only sent to
  spymasters. The cards are edited at `/edit` (`site/cards.js`) by teacup and zes (`CARD_EDITORS`): add, delete, undo, move, pictures.
  A list with fewer than 25 cards (`NEED`) can't be dealt.
- **The tables** (Code Name, Wavelength, Imposter): one WebSocket each (`wvConnect` in `site/app.js`). The page pings every 20
  seconds and dials again when nothing comes back; the server hangs up on a line that was silent for 2.5 minutes
  (`heardFrom`). A table is drawn in parts (`impSet`), and only a part that changed, so what somebody is typing or
  dragging survives everybody else's moves. A second click within 450 ms never counts (`wvTwice`).
- **The yearbook** (`server/yearbook.mjs`, `site/yearbook.js`, the book itself is `viewBook` in `site/more.js`): `/yearbook`,
  `/yearbook/<year>`, `/yearbook/<year>/<name>`, `/yearbook/<year>/book`. Each of the five writes one note in it (`/yearnotes`) until
  the year is over on the squad's clock (UTC+3); then the server refuses, the book is closed and `/yearbook` is the shelf. From
  4 January its numbers are kept for good in KV (`yearbook:final:<year>`, one write a year). On the test site a button shows the
  shelf before it's time.

- **Games that don't count**: teacup takes a game out with the button on its page or in the office (`/admin/off`), and puts it back the same way.
  It's one more list in the office's book: `off` = `{ match id: { r: why, at } }`. The game stays in the histories, in everybody's in-game
  totals and in rank (that's Valve's), marked "Doesn't count". It gives no medals and is in no board, record, award, streak, average, head to
  head, week or yearbook, on the site and in the bot. Milestones and personal records keep it, since the game itself counts it too.
  - In `worker.js`: `offGames(env)` (which ones, and a short key for them), `counted(list, off)` (a match list without them), `medalIndex(env)`
    (the medal index without them, for whoever *shows* medals), `offRows` and `lessRows` (out of totals that come added up). In the script:
    `isOff(id)`, `r.off` on every row of a history, `isGame(r)`.
  - What is saved is always the whole medal index (`updateBadgeIndex`); never save what `medalIndex` gives. The key goes into everything that's
    remembered (memory, edge, pictures, a saved board's `off`), so a change shows at once. A saved board that was worked out with other games
    is worked out again for whoever asks, and the ten-minute run saves it once. Pages say which games they know of (`&off=<key>`).
  - Taking a game out of the medals needs to know every other game. `server/ledger.mjs` keeps one short row per player and game in an object of
    its own (`__ledger__`). It fills itself: from the last medal recount, the week log, and what's still missing from deadlock-api. The
    ten-minute run keeps it complete. `?type=off_games` lists the games, with the medals that had come from them.
  - A yearbook that has been printed for good (`yearbook:final:<year>`) doesn't change any more.
- **Discord** (`/admin/discord`): the site writes to one channel by itself, through a webhook teacup pastes there. No bot, no BotGhost, no secret.
  - `server/wire.mjs` is every message it can send (`WIRE`: when, title, text, small print, button, and the words the site fills in) and how one is
    put together (`wirePost`). The page uses the same file, so what the office shows is what arrives. `wireFit` keeps every message inside
    Discord's limits and never leaves a required field empty. A new message: a line in `WIRE`, and something in "NEWS FOR DISCORD" in `worker.js`
    that notices it (`newsGames`, `newsRank`, `newsMilestones`, `newsMemories`, `newsWeekly`, `newsYearbook`, `tableNews`) and shows an example (`wireSample`).
  - What teacup changed, and what's switched on, is `posts` in the office's book. Everything is off until he switches it on, and `on` is the moment he
    did: only what happened after that is told. A game gets one message at most.
  - `server/post.mjs` (the lobby object) keeps the webhook (`wire:hook`, never given out again) and what was sent (`wire:sent`). A message has a key of its own, kept
    before it goes out, so nothing is ever sent twice. Pictures go along as files. When Discord refuses one, it goes again without the button, then without
    the picture. A webhook that was deleted is marked as dead in the office.
  - The test site has no ten-minute run and keeps the webhook in teacup's own browser only (`HOOK_COOKIE`), so there it sends only what he presses.
  - The "Post to Discord" buttons on the pages are there while that message is switched on.
- **The guest book** (`server/visitors.mjs`, `/admin/visitors`, teacup only): every guest pass (name, face, when) and every evening at the party games: who
  sat there, from when to when, what was finished and how. The tables tell the lobby (`WaveRoom.report`), "Whose game?" tells it from the page
  (`/play/log`). Kept half a year. No addresses, no devices. The door tells guests about it.
- **The office** (`/admin`, teacup only): everything on the site is changed from here. `POST /site/admin` answers nobody else; what a change
  may contain is decided in `server/admin.mjs`, never in the page. What can be changed, and what that does to a page, is written once for
  both sides in `server/house.mjs`: the sections of every page (`PAGES`), the house rules (`RULES`, read with `ruleOf`, on the page with
  `rule("key", as it was)`), who may do what (`MAY`, `mayDo`, on the page `mayI`), colours that stand for something (`PAINT`), `ownCss`.
  Records `site:<part>`, the last changes in `site:log` (one save is one line, each can be taken back), uploads in `sitefile:<id>`
  (`/site/file/<id>`). Pages get the public half as `self.$site` (`SITE` in the script). `siteBook(env)` in `worker.js` keeps a copy in
  memory and in the edge cache, so a page doesn't wait for it. No KV writes.
  - `site/office.js`: the drawers. `site/office-find.js`: the search over everything, and the window beside it, which is a page of the site in
    a frame (`FRAMED`, `self.$frame`; only the site itself can put a page in a frame). `site/office-page.js`: clicking on the page itself.
  - **Words**: `t()` speaks in teacup's words (`SITE.words`). What comes with the data goes over the page as it arrives (`say`, `rewordOn` in
    `site/app.js`): whole lines (`SITE.texts`, `{n}` stands for what's filled in) and names or words wherever they stand (`SITE.names`), in the
    writing, placeholders, titles and aria-labels. What people wrote themselves carries `data-own` and is left alone.
  - The list of all texts is made by `tools/words.mjs` during the build: what `t("…")` is given, what each one is (a button, the grey words of a
    box...), where it stands, and what the server writes. So a new text only has to go through `t()`. Whatever isn't on the list is found
    all the same: when you start to search, the office opens the pages out of sight and reads them.
  - A new section on a page: give it a line in `PAGES`, then it can be moved and taken out. A new limit: a line in `RULES`.
  - The other colours of the house are copies of the styles with every winter blue turned (`THEMES` in `tools/build.mjs`).
  - The 936 sounds to choose from are the npm package uisfx (public domain), copied to `/a/lib/<style>/<cue>.mp3`.
  - What's set up on the test site stays there: `/admin/changes` saves everything to one file, and puts such a file back.
  - The first time this version runs on the real site it empties the snowballs, once (`sweep()` in `worker.js`).

## Winter look and the winter event

- `const SEASON` in `tools/build.mjs`: `"winter"` = the snowy look, `""` = the usual brown leather and paper. `style.css` and
  `ink.css` are shared; the build turns their browns blue and `site/winter.css` adds snow, lights and caps. `winter.css` is
  written by `python3 tools/winter.py` from `tools/winter.tpl.css`, so edit the template.
- `const WINTER_EVENT` in `worker.js` (and `EVENT` in `site/app.js`): when the event starts and ends (the end can be moved in the office). Event
  memories can only be marked while it's on; the mark stays afterwards.
- Hats: each of the five moves their own from their own page (`openHat` in `site/more.js`), teacup all of them there or on `/winter`, which
  also lifts a snowball ban. Saved in the lobby Durable Object (`/winter/settings`), by picture: `zes/Haze_card` is where zes put it on that
  picture, `Haze_card` where it sits for anyone else, and without either it's `HAT_AT` in `site/app.js`.
- `/snowballs`: who hit whom. Signed-in squad members only. The browser sends the moment of every click and
  `snowCheat()` in `worker.js` spots auto clickers: 24 hours out, and what they threw doesn't count.

## Website files

- **`tools/build.mjs`** cuts all of `site/*.js` (written as one script; the smaller files go in at `/*@MORE@*/`) into what the front
  page needs and one part per page (`PAGES` in that file), and the styles with it. Everything gets a code in its name (`/a/…`, hero
  pictures `/i/…`) and is kept by browsers for a year. Nothing has to be built by hand: `npx wrangler deploy --dry-run` runs it too.
- Bump `SITE_BUILD` in `worker.js` on every deploy; it's the number in the footer.
- The build stops when the page's script uses a name that's defined nowhere (`BROWSER` in `tools/build.mjs`).
- Short addresses (`SHORT` in `worker.js`): `/party`, `/history`, `/office` and the like go to the right page, and `/zes` to zes's file.
- A game is listed as soon as a match history knows it, marked "Not rated yet" until deadlock-api hands over the full report
  (`listedGames` in `worker.js`). A day runs from 8 to 8 everywhere (`nightOf` in `site/more.js`), so a late night stays one night.
- **`site/draw.js`** draws what moves all the time (snow, the gold behind a legendary, the light round the rarest frames, colours
  running through names) in a worker of its own, so the page stays smooth without a graphics chip. `stage(canvas, kind, …)` in `app.js`.
  Rules that keep it smooth: nothing that moves has a blur or a shadow on it, and things off the screen stand still.
  Many computers draw without a graphics chip (teacup's Chrome does). There, one small `backdrop-filter`, `mix-blend-mode` or see-through
  full-screen box makes the browser put the whole page together twice for every picture: never `backdrop-filter`, blend only inside
  something small that is `isolation: isolate`, and full-screen moments get a solid colour under their gradient. `hush(true)` lets the
  snow and lamps hold still while a clip plays or somebody wins.
- What was shown last time is kept on the device (`SHELF` in `app.js`), so a page opens at once and is redrawn if something changed.
  Give `SHELF` another number when an answer changes its shape.
- The front page's title is a set of pictures: after changing `site/masthead.svg` run `tools/masthead.mjs` (needs Chrome).
- One stylesheet per corner: `party.css` + `party.js` (the party page), `club.css` (Code Name, builds, the hat window), `shop.css` (the item list), `book.css`
  (the yearbook, the shelf, the notes; never turned blue), `ink.css` (paper and print).
- A party game that isn't finished hangs in gray and only teacup gets in (`UNFINISHED` in `server/admin.mjs`, `shutGames`), until he sets "Who can play" to
  "Everybody" in the office under Party games. While it's shut he can play Code Name on his own (`rules.solo`, `cnSeat`).
- A new legendary medal gets the stage at the top of the home page for five days (`LEGEND_DAYS` in `site/legend.js`).
  The others from the same days stand under it on cards of their own (at most `LEGEND_MORE`); pressing a card puts that one on the stage.
- Sounds: `site/snd/*.mp3`, one file per family (the page itself, Code Name, the other games,
  the legendary medal), and `sounds.js` says where each sound is. `tools/sounds` makes them (see its README).
  `play("name")` in `site/sound.js`. A press or a window without a sound of its own gets the quiet knock (`sndFree`), and
  nothing is played before the first click (browsers would let it all burst out at once).
- `site/lib`: rough.js 4.6.6 (hand-inked lines) and page-flip 2.0.7 (the Yearbook's pages: they turn on a click,
  the buttons or the arrow keys, never by pulling at them), both MIT, loaded only where used. The
  typefaces in `site/fonts` are listed with their licences in `site/lib/LICENSES.txt`.

## Health and maintenance links
- https://api.fairfaxstats.com/?type=health - cron status, KV writes today vs the free limit, CPU, crashes
- https://api.fairfaxstats.com/?type=gap_fill - games the scan skipped and the gap fill is adding
- https://api.fairfaxstats.com/?type=medal_recount&status=1 - whether medals match the current rules

## Secrets (Cloudflare dashboard > Worker > Settings > Variables and secrets)
- `BOTGHOST_API_KEY`, `BOTGHOST_WEBHOOK_URL`, `BOTGHOST_WEEKLY_WEBHOOK_URL` - not used any more, can be deleted (see Discord above)
- `DEADLOCK_API_KEY` - deadlock-api key (much higher limits for new games / match history)
- `CF_API_TOKEN` - Cloudflare API token with "Account Analytics: Read", for the usage numbers in ?type=health
