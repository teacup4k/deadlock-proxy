// the website: tools/build.mjs makes dist/ out of site/ before every deploy
import { PAGE, FILES, APP, PARTS, ART, FONT, DYED, OFFICE } from "./dist/site.mjs";
// what the Durable Object does for the builds and the word game
import { Builds, fromGame, countItems } from "./server/builds.mjs";
import { notesOf, noteWrite, noteDrop, closesAt, BOOK_CLOSES } from "./server/yearbook.mjs";
import { Office, EMPTY as NO_BOOK, cleanPosts, dressPage, dressManifest } from "./server/admin.mjs";
import { shutGames, ruleOf, mayDo, ownCss, offKey } from "./server/house.mjs";
import { WIRE, WIRE_FROM, wirePost, wirePlain } from "./server/wire.mjs";
import { Wire, packHook, unpackHook } from "./server/post.mjs";
import { Visitors } from "./server/visitors.mjs";
import { Ledger, withoutGames, lostWith } from "./server/ledger.mjs";
import { cnInit, cnView, cnResult, cnMessage, cnMissing, cnDeal, cnSeat, cnTimeUp, cardsOf, cardsEdit, cardsFirst, cardsPublic, cardPicPut, cardPicGet } from "./server/codename.mjs";
// ============================================================
// GLOBAL CONFIGURATION & TUNING
// Optimized for Cache-First Architecture (~10 players)
//
// FIXES APPLIED (see inline comments marked FIX):
// 1. KV writes are now awaited instead of fire-and-forget. Un-awaited
//    put() calls could get silently cancelled when the Worker's
//    execution context ended (e.g. right after Promise.allSettled in
//    the cron job, or right after a Response was returned), leading to
//    partial/inconsistent KV state across edge isolates - which showed
//    up as stats "randomly changing" depending on which node served
//    the request.
// 2. Failed fetches (403/400/etc with no stale fallback) are now
//    negative-cached for a short TTL instead of never being cached at
//    all. Previously every single incoming request for a permanently
//    failing account (private profile, bad id, etc.) triggered a live
//    upstream fetch, eating into the shared CONCURRENCY/rate-limit
//    budget and occasionally causing *other*, working accounts to get
//    rate-limited too.
//
// v57 (Oct 16 2026) - upstream API changes:
//    - /players/{id}/card and /players/{id}/account-stats were REMOVED
//      (404) -> stats/card now come from /players/hero-stats (batched).
//    - rank now uses the batched /players/rank?account_ids=... (1 call).
//    - match-history: no `limit`/`only_stored_history` params anymore;
//      a 429 carries the stored history, which is now used.
//    - ranked/brawl detection uses the real match_mode/game_mode enums.
//    - weekly recap computed from time-windowed hero-stats (no checkpoints).
//
// EARLIER:
// 3. Deadlock shipped "Beta Season 1" ranked mode on July 30, 2026 -
//    a full matchmaking overhaul with seasonal Rank Points, calibration,
//    and loss protection, replacing the old simple badge system. The
//    Deadlock API added a dedicated GET /v1/players/{account_id}/rank
//    endpoint for this. That endpoint is now wired into the same
//    cache-first pipeline as card/stats/mates/history:
//      - New CONFIG.TTL.RANK + `rank:${id}` cache key
//      - Fetched in the cron job (forced) and on-demand in player mode
//      - normalizeRankData() merges it with legacy /card rank fields
//        so nothing breaks if the new endpoint is ever empty/down
//      - Squad rank leaderboard now sorts off the new endpoint first
//    NOTE: I could not get the exact JSON field names for /rank from
//    the live docs (the Scalar docs page is client-side rendered, so
//    my fetch tool only sees an empty shell). normalizeRankData() tries
//    several plausible field spellings (rank/ranked_rank, subrank/
//    sub_rank/division, rank_points/points/rp/score/mmr) and always
//    keeps the raw payload in the response under `raw` so you can
//    confirm the real shape from a live request and I can tighten the
//    field list in a follow-up edit if any guesses are wrong.
// ============================================================
const CONFIG = {
  // Was hardcoded `true`, which logs every single request/fetch/retry to the
  // Workers console permanently (extra noise + counts against your Workers
  // Logs volume). Flip this back to `true` only while you're actively
  // debugging, then set it back to `false`.
  DEBUG: false,

  // NEW: bump this any time the *compiled leaderboard* payload shape changes
  // (fields added/removed/renamed). The leaderboard cache keys below embed
  // this version, so a deploy that changes the shape gets a brand new KV/
  // memory key instead of serving an old-shaped payload that's technically
  // still "fresh" by TTL. Without this, KV persists across deploys - a
  // leaderboard_compiled:rank entry written by yesterday's code can sit
  // there for up to CONFIG.TTL.LEADERBOARD (10 min) after a deploy, serving
  // the old shape (e.g. ranked_badge_level instead of rank_points/season)
  // even though the new code is already running.
  CACHE_VERSION: "v139", // Lighter item icons, Discord unfurl support, real 10m Best Laner stats, and instant latest-match resolution

  CONCURRENCY: 4,
  REQUEST_DELAY_MS: 150,

  MAX_RETRIES: 3,

  TTL_JITTER_MAX_MS: 30000,
  REFRESH_WINDOW_PCT: 0.15,

  TTL: {
    STATS: 15 * 60 * 1000,     // /players/hero-stats (lifetime totals, batched for the whole squad)
    WEEK_STATS: 6 * 60 * 60 * 1000, // a COMPLETED Friday-to-Friday window barely changes, so cache it for hours
    MATES: 15 * 60 * 1000,
    HISTORY: 10 * 60 * 1000,   // background refresh age; "last game" views ask live themselves (see freshHistory)
    LEADERBOARD: 10 * 60 * 1000,
    RANK: 10 * 60 * 1000,      // NEW: seasonal rank moves faster than the old badge did (±250 RP/game), so refresh a bit more often than CARD
    ITEM_ASSETS: 24 * 60 * 60 * 1000, // NEW: item id->name/image static data only changes on patches, so this refreshes once a day instead of per-request
    ERROR: 90 * 1000           // FIX: how long to remember a failed fetch before retrying it again
  },

  BADGE_RANKED_START_S: Math.floor(Date.UTC(2026, 6, 30) / 1000), // same ranked period for both streak badges
  WEEKLY_MIN_GAMES: 5, // minimum valid games for rate/average awards
};

// ============================================================
// GLOBAL STATE (Memory Cache & Deduplication)
// ============================================================
const memoryCache = new Map();
const pendingRequests = new Map();
const localQueue = [];
let localActiveRequests = 0;

// ============================================================
// STATIC DICTIONARIES (BotGhost Mandatory)
// ============================================================
const SQUAD_MAP = {
  "1226015871": "teacup", "1002625397": "zes", "1530178825": "SamaBv",
  "771748301": "ali", "1117534927": "elyas"
};
const squadIds = Object.keys(SQUAD_MAP);

// ============================================================
// UPSTREAM API MAP (checked against deadlock-api source, Oct 16 2026)
// ============================================================
// /v1/players/{id}/card and /v1/players/{id}/account-stats NO LONGER EXIST
// (both 404 now) - that's why account_stats came back all zeros and
// player_card.raw came back {}. Their replacements:
//   - lifetime totals  -> /v1/players/hero-stats?account_ids=a,b,c (one row
//     per account+hero; summed here). Batched: ONE call covers the squad.
//   - rank             -> /v1/players/rank?account_ids=a,b,c (batched too).
// /match-history no longer accepts `limit` or `only_stored_history`; it
// always returns the full stored history, and when its Steam refresh is
// rate-limited (10/h per IP) it answers HTTP 429 *with that stored history
// in the body* - which is now used instead of being retried/thrown away.
const API_BASE = "https://api.deadlock-api.com/v1";
const SQUAD_IDS_CSV = squadIds.join(",");
const historyUrl = id => `${API_BASE}/players/${id}/match-history`;
const matesUrl = id => `${API_BASE}/players/${id}/mate-stats`;
const rankUrl = id => `${API_BASE}/players/${id}/rank`;
// Official badge PNG with the I-VI division drawn on it (more reliable in
// Discord embeds than the deadlock.wiki .webp thumbnails).
const rankImageUrl = id => `${API_BASE}/players/${id}/rank/image`;
const SQUAD_RANK_URL = `${API_BASE}/players/rank?account_ids=${SQUAD_IDS_CSV}`;
const heroStatsUrl = (ids, extra = "") => `${API_BASE}/players/hero-stats?account_ids=${ids}${extra}`;

// CONFIRMED enums (api/src/routes/v1/matches/types.rs):
//   game_mode:  1 Normal, 4 Street Brawl, 5 Explore NYC
//   match_mode: 1 Unranked, 2 Private Lobby, 3 Coop Bot, 4 Ranked, 8 Placement
// The old ranked check looked for the *presence* of ranked_* keys, but every
// entry carries them (null / 0), so EVERY match counted as ranked.
const MATCH_MODE_NAMES = { 1: "Unranked", 2: "Private Lobby", 3: "Bot Match", 4: "Ranked", 5: "Server Test", 6: "Tutorial", 7: "Hero Labs", 8: "Placement" };
function isRankedMatch(m) { return m?.match_mode === 4 || m?.match_mode === 8; }
function isStreetBrawlMatch(m) {
  return m?.game_mode === 4 || (m?.brawl_avg_round_time_s > 0) || (m?.brawl_score_team0 > 0) || (m?.brawl_score_team1 > 0);
}
function isStandardMatch(m) { return m?.match_mode === 1 && !isStreetBrawlMatch(m); } // what the ranked unlock counts
// Valve's own per-player outcome (deadlock-api docs): 0 invalid (old games), 1 win, 2 loss, 3 penalized
// (they left), 4 penalized party (a party member left), 5 not scored. "Not scored" is a forgiven game,
// usually because someone on their team abandoned: it is neither a win nor a loss in game, so the
// ledger never counts it in a record, a win rate or a streak. (Bulk metadata spells it "NotScored".)
const notScored = o => o === 5 || o === "NotScored";
const leftGame = o => o === 3 || o === "Penalized";   // they abandoned it themselves
// on record: what the in-game profile counts - matchmade games and Street Brawl, not custom lobbies or bot games
const onRecordMatch = m => isStreetBrawlMatch(m) || isRankedMatch(m) || m?.match_mode === 1 || m?.match_mode == null;
function matchWon(m) {
  if (m?.player_match_outcome === 1) return true;
  if (m?.player_match_outcome === 2) return false;
  return m?.match_result === m?.player_team;
}

// NEW: each squad member's "identity" hero - a fixed personal icon used to
// represent them instead of their name in compact displays. Hero IDs match
// HERO_DICTIONARY above (65=Venator, 63=Mina, 80=Silver, 50=Pocket,
// 69=The Doorman).
const SQUAD_IDENTITY_HEROES = {
  "771748301": 65,  // ali - Venator
  "1117534927": 63, // elyas - Mina
  "1530178825": 80, // SamaBv - Silver
  "1226015871": 50, // teacup - Pocket
  "1002625397": 69  // zes - The Doorman
};

function squadIdentityEmoji(accountId) {
  const heroId = SQUAD_IDENTITY_HEROES[accountId];
  return heroId ? heroEmojiTag(heroId) : (SQUAD_MAP[accountId] || "?");
}

// NEW: Discord user IDs per squad member, for @mentioning them directly in
// messages (e.g. the weekly recap) instead of showing plain nicknames.
const SQUAD_DISCORD_IDS = {
  "1530178825": "479437528865439744", // sama
  "1226015871": "598794596226433024", // teacup
  "1002625397": "507986862166638592", // zes
  "1117534927": "685240365472940103", // elyas
  "771748301": "358366157981483049"   // ali
};

// Reverse lookup (nickname -> account_id), needed for Power Duo since that
// category only tracks nicknames internally, not account_ids, until the
// final mention lookup.
const NICKNAME_TO_ACCOUNT_ID = Object.fromEntries(
  Object.entries(SQUAD_MAP).map(([id, name]) => [name, id])
);

// NEW: shared squad-nickname/account_id resolver - case-insensitive
// nickname match, or a bare numeric account_id passed straight through.
// Used by match_scoreboard's latest_for and highlight params so both share
// one resolution rule instead of two slightly different copies.
function resolveSquadIdentifier(input) {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const low = trimmed.toLowerCase();
  const matchedNickname = Object.keys(NICKNAME_TO_ACCOUNT_ID).find(n => n.toLowerCase() === low);
  if (matchedNickname) return NICKNAME_TO_ACCOUNT_ID[matchedNickname];
  // short names work too ("sama" -> SamaBv), as long as only one squad member starts with them
  if (low.length >= 3) {
    const starts = [...new Set(Object.keys(NICKNAME_TO_ACCOUNT_ID).filter(n => n.toLowerCase().startsWith(low)).map(n => NICKNAME_TO_ACCOUNT_ID[n]))];
    if (starts.length === 1) return starts[0];
  }
  return null;
}

function discordMention(accountId) {
  const discordId = SQUAD_DISCORD_IDS[accountId];
  return discordId ? `<@${discordId}>` : null;
}

const SQUAD_PHOTOS = {
  "1530178825": "https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/Silver_Gloat.png",
  "1226015871": "https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/Pocket_Gloat.png",
  "1002625397": "https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/Doorman_card.png",
  "771748301": "https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/Venator_Critical_Health.png",
  "1117534927": "https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/Mina_card.png"
};

const DEFAULT_SQUAD_PHOTOS = { ...SQUAD_PHOTOS };

// Each player can pick their own picture on the site (any hero, normal / gloat / critical art).
// Saved in KV as { account_id: { hero_id, art, url } } and laid over SQUAD_PHOTOS at the start of
// every request, so the site, the boards and the bot's pictures all use it. Read once a minute.
const ICONS_KEY = "site:icons:v1";
async function applyIconOverrides(env) {
  let o = memoryCache.get(ICONS_KEY);
  if (!o || Date.now() - o.t > 60000) {
    let map = o?.map || {};
    try { const kv = env.DEADLOCK_KV || env.KV; const raw = kv && await kv.get(ICONS_KEY); map = raw ? JSON.parse(raw) : {}; } catch (e) {}
    o = { t: Date.now(), map }; memoryCache.set(ICONS_KEY, o);
  }
  for (const id of Object.keys(DEFAULT_SQUAD_PHOTOS)) SQUAD_PHOTOS[id] = o.map[id]?.url || DEFAULT_SQUAD_PHOTOS[id];
  return o.map;
}
async function setPlayerIcon(env, body) {
  const id = Object.keys(SQUAD_MAP).find(k => SQUAD_MAP[k].toLowerCase() === String(body?.name || "").toLowerCase());
  if (!id) return { status: 400, body: { error: "That name isn't in the squad." } };
  const kv = env.DEADLOCK_KV || env.KV; if (!kv) return { status: 503, body: { error: "Storage isn't available." } };
  let map = {}; try { map = JSON.parse(await kv.get(ICONS_KEY) || "{}"); } catch (e) {}
  const day = new Date().toISOString().slice(0, 10);
  map._n = map._day === day ? (map._n || 0) + 1 : 1; map._day = day;
  if (map._n > 40) return { status: 429, body: { error: "Too many picture changes today. Try again tomorrow." } };
  if (body.art === "reset") delete map[id];
  else {
    const h = OFFICIAL_HERO_ART?.[num(body.hero_id)], art = ["card", "gloat", "critical"].includes(body.art) ? body.art : "card";
    const url = h?.[art];
    if (!h || !url) return { status: 400, body: { error: "That hero picture isn't available." } };
    map[id] = { hero_id: num(body.hero_id), art, url };
  }
  await kv.put(ICONS_KEY, JSON.stringify(map));
  memoryCache.delete(ICONS_KEY); memoryCache.delete("site_data:memo");
  await applyIconOverrides(env);
  return { status: 200, body: { ok: true, photo: SQUAD_PHOTOS[id], icon: map[id] || null } };
}

// TODO: set this to a real fallback avatar you host (e.g. one of your GitHub raw
// images). Left as null for now so a missing photo is an explicit absence rather
// than a guaranteed-dead link.
const DEFAULT_PHOTO_URL = null;

const HERO_DICTIONARY = {
  1: "Infernus", 2: "Seven", 3: "Vindicta", 4: "Lady Geist", 6: "Abrams", 7: "Wraith",
  8: "McGinnis", 10: "Paradox", 11: "Dynamo", 12: "Kelvin", 13: "Haze", 14: "Holliday",
  15: "Bebop", 16: "Calico", 17: "Grey Talon", 18: "Mo & Krill", 19: "Shiv", 20: "Ivy",
  25: "Warden", 27: "Yamato", 31: "Lash", 35: "Viscous", 50: "Pocket", 52: "Mirage",
  58: "Vyper", 60: "Sinclair", 63: "Mina", 64: "Drifter", 65: "Venator", 66: "Victor",
  67: "Paige", 69: "The Doorman", 72: "Billy", 76: "Graves", 77: "Apollo", 79: "Rem",
  78: "Deadman Danny", 80: "Silver", 81: "Celeste", 82: "Opera", 83: "Test Hero",
  84: "Rat King", 85: "Solomon", 86: "Violet", 87: "Nurse Harrow", 88: "Baba"
};

// NEW: normalizes a hero name for matching - strips spaces and hyphens,
// lowercases, keeps "&" as-is. This means "Grey Talon", "grey-talon", and
// "greytalon" all normalize to the exact same key ("greytalon"), and
// "Mo & Krill" normalizes to "mo&krill" - so multi-word hero names work
// with or without spaces/hyphens, matching however it's typed in a URL.
function normalizeHeroName(str) {
  return str.toLowerCase().replace(/[\s\-]/g, "");
}

// Reverse lookup (normalized hero name -> hero_id), so URLs can pass a
// readable name like "pocket" or "greytalon" instead of memorizing numeric
// IDs. Case-insensitive and space/hyphen-insensitive.
const HERO_NAME_TO_ID = Object.fromEntries(
  Object.entries(HERO_DICTIONARY).map(([id, name]) => [normalizeHeroName(name), Number(id)])
);

// NEW: Discord custom emoji lookup table, keyed by hero_id. This is a
// permanent server-side table - built into the worker so every API call
// resolves hero emojis instantly with zero extra lookups, no per-request
// Discord API calls needed.
//
// All 38 IDs below are CONFIRMED - pulled directly from your server via the
// "\:name:" escape trick, filled in on Aug 6 2026. hero 31 (Lash)'s actual
// emoji name is "dl_Lash" (capital L), used as-is below.
const HERO_EMOJIS = {
  1:  { name: "dl_infernus",  id: "1496217684944228586" },
  2:  { name: "dl_seven",     id: "1496220218433736949" },
  3:  { name: "dl_vindicta",  id: "1496221049338069052" },
  4:  { name: "dl_ladygeist", id: "1496218157696946196" },
  6:  { name: "dl_abrams",    id: "1496215586865418282" },
  7:  { name: "dl_wraith",    id: "1496221595226738849" },
  8:  { name: "dl_mcginnis",  id: "1496218687420498020" },
  10: { name: "dl_paradox",   id: "1496219423642747092" },
  11: { name: "dl_dynamo",    id: "1496216979479203901" },
  12: { name: "dl_kelvin",    id: "1496218005577662565" },
  13: { name: "dl_haze",      id: "1496217440324030495" },
  14: { name: "dl_holliday",  id: "1496217549787107328" },
  15: { name: "dl_bebop",     id: "1496215988004192386" },
  16: { name: "dl_calico",    id: "1496216233232826430" },
  17: { name: "dl_greytalon", id: "1496217274200359022" },
  18: { name: "dl_mokrill",   id: "1496219129177182288" },
  19: { name: "dl_shiv",      id: "1496220392820310086" },
  20: { name: "dl_ivy",       id: "1496217883334672485" },
  25: { name: "dl_warden",    id: "1496221455376187636" },
  27: { name: "dl_yamato",    id: "1496221761849790545" },
  31: { name: "dl_Lash",      id: "1496218319282376794" },
  35: { name: "dl_viscous",   id: "1496221183249612982" },
  50: { name: "dl_pocket",    id: "1496219591813107774" },
  52: { name: "dl_mirage",    id: "1496218993420402718" },
  58: { name: "dl_vyper",     id: "1496221332160123012" },
  60: { name: "dl_sinclair",  id: "1496220636400582768" },
  63: { name: "dl_mina",      id: "1496218881826492556" },
  64: { name: "dl_drifter",   id: "1496216814143799336" },
  65: { name: "dl_venator",   id: "1496220781825360025" },
  66: { name: "dl_victor",    id: "1496220910682636500" },
  67: { name: "dl_paige",     id: "1496219290293112964" },
  69: { name: "dl_doorman",   id: "1496216567451750460" },
  72: { name: "dl_billy",     id: "1496216114961580274" },
  76: { name: "dl_graves",    id: "1496217139017814251" },
  77: { name: "dl_apollo",    id: "1496215762312892426" },
  79: { name: "dl_rem",       id: "1496219761435086902" },
  80: { name: "dl_silver",    id: "1496220517697323231" },
  81: { name: "dl_celeste",   id: "1496216428645187716" }
};

// Returns a full "<:name:id>" Discord emoji tag, ready to render directly
// in any message BotGhost sends - no client-side autocomplete needed since
// this already includes the real snowflake ID.
function heroEmojiTag(heroId) {
  const entry = HERO_EMOJIS[heroId];
  if (!entry) return "";
  return `<:${entry.name}:${entry.id}>`;
}

// ============================================================
// NEW: ITEM EMOJI LOOKUP (item_id -> Discord custom emoji)
// ============================================================
// Same pattern as HERO_EMOJIS above - keyed by item_id (from
// getItemAssetsMap's numeric ids), pointing at Discord custom emoji
// name+snowflake. EMPTY BY DEFAULT: fill this in the same way HERO_EMOJIS
// was built - upload each item icon as a Discord server emoji, then use
// the "\:emoji_name:" escape trick in a Discord message to reveal each
// emoji's real ID, and paste entries in here as { <item_id>: { name:
// "...", id: "..." } }.
//
// You don't need all ~120 items on day one - itemEmojiTag() below returns
// "" for any item_id not yet in this table, so the emoji row just quietly
// skips items you haven't uploaded yet rather than breaking. A sensible
// approach: start with whatever items show up most in your squad's actual
// matches (check match_history.items after a few real pulls) and expand
// the table over time.
const ITEM_EMOJIS = {
  // e.g. 123456789: { name: "dl_extrahealth", id: "1496xxxxxxxxxxxxxxx" },
};

function itemEmojiTag(itemId) {
  const entry = ITEM_EMOJIS[itemId];
  if (!entry) return "";
  return `<:${entry.name}:${entry.id}>`;
}

const BASE_URL = "https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/";

const HERO_WON = {
  1:  `${BASE_URL}Infernus_Gloat.png`, 2:  `${BASE_URL}Seven_Gloat.png`, 3:  `${BASE_URL}Vindicta_Gloat.png`, 4:  `${BASE_URL}Lady_Geist_Gloat.png`,
  6:  `${BASE_URL}Abrams_Gloat.png`, 7:  `${BASE_URL}Wraith_Gloat.png`, 8:  `${BASE_URL}McGinnis_Gloat.png`, 10: `${BASE_URL}Paradox_Gloat.png`,
  11: `${BASE_URL}Dynamo_Gloat.png`, 12: `${BASE_URL}Kelvin_Gloat.png`, 13: `${BASE_URL}Haze_Gloat.png`, 14: `${BASE_URL}Holliday_Gloat.png`,
  15: `${BASE_URL}Bebop_Gloat.png`, 16: `${BASE_URL}Calico_Gloat.png`, 17: `${BASE_URL}Grey_Talon_Gloat.png`, 18: `${BASE_URL}Mo_&_Krill_Gloat.png`,
  19: `${BASE_URL}Shiv_Gloat.png`, 20: `${BASE_URL}Ivy_Gloat_.png`, 25: `${BASE_URL}Warden_Gloat.png`, 27: `${BASE_URL}Yamato_Gloat.png`,
  31: `${BASE_URL}Lash_Gloat.png`, 35: `${BASE_URL}Viscous_Gloat.png`, 50: `${BASE_URL}Pocket_Gloat.png`, 52: `${BASE_URL}Mirage_Gloat_.png`,
  58: `${BASE_URL}Vyper_Gloat.png`, 60: `${BASE_URL}Sinclair_Gloat.png`, 63: `${BASE_URL}Mina_Gloat.png`, 64: `${BASE_URL}Drifter_Gloat.png`,
  65: `${BASE_URL}Venator_Gloat.png`, 66: `${BASE_URL}Victor_Gloat.png`, 67: `${BASE_URL}Paige_Gloat.png`, 69: `${BASE_URL}Doorman_Gloat.png`,
  72: `${BASE_URL}Billy_Gloat.png`, 76: `${BASE_URL}Graves_Gloat.png`, 77: `${BASE_URL}Apollo_Gloat.png`, 79: `${BASE_URL}Rem_Gloat.png`,
  80: `${BASE_URL}Silver_Gloat.png`, 81: `${BASE_URL}Celeste_Gloat.png`,
  78: "https://deadlock.wiki/Special:FilePath/Deadman_Danny_card.png",
  84: `${BASE_URL}Rat_King_Gloat.png`, // FIX: was the Critical (loss) art
  85: "https://deadlock.wiki/Special:FilePath/Solomon_card.png",
  86: "https://deadlock.wiki/Special:FilePath/Violet_card.png",
  87: "https://deadlock.wiki/Special:FilePath/Nurse_Harrow_card.png",
  88: "https://deadlock.wiki/Special:FilePath/Baba_card.png"
};

const HERO_LOST = {
  1:  `${BASE_URL}Infernus_Critical_.png`, 2:  `${BASE_URL}Seven_Critical.png`, 3:  `${BASE_URL}Vindicta_Critical.png`, 4:  `${BASE_URL}Lady_Geist_Critical_.png`,
  6:  `${BASE_URL}Abrams_Critical.png`, 7:  `${BASE_URL}Wraith_Critical.png`, 8:  `${BASE_URL}McGinnis_Critical.png`, 10: `${BASE_URL}Paradox_Critical.png`,
  11: `${BASE_URL}Dynamo_Critical.png`, 12: `${BASE_URL}Kelvin_Critical.png`, 13: `${BASE_URL}Haze_Critical.png`, 14: `${BASE_URL}Holliday_Critical.png`,
  15: `${BASE_URL}Bebop_Critical.png`, 16: `${BASE_URL}Calico_Critical_.png`, 17: `${BASE_URL}Grey_Talon_Critical.png`, 18: `${BASE_URL}Mo_&_Krill_Critical.png`,
  19: `${BASE_URL}Shiv_Critical.png`, 20: `${BASE_URL}Ivy_Critical_.png`, 25: `${BASE_URL}Warden_Critical.png`, 27: `${BASE_URL}Yamato_Critical.png`,
  31: `${BASE_URL}Lash_Critical.png`, 35: `${BASE_URL}Viscous_Critical_.png`, 50: `${BASE_URL}Pocket_Critical_.png`, 52: `${BASE_URL}Mirage_Critical.png`,
  58: `${BASE_URL}Vyper_Critical.png`, 60: `${BASE_URL}Sinclair_Critical.png`, 63: `${BASE_URL}Mina_Critical.png`, 64: `${BASE_URL}Drifter_Critical.png`,
  65: `${BASE_URL}Venator_Critical.png`, 66: `${BASE_URL}Victor_Critical.png`, 67: `${BASE_URL}Paige_Critical.png`, 69: `${BASE_URL}Doorman_Critical.png`,
  72: `${BASE_URL}Bily_Critical.png`, 76: `${BASE_URL}Graves_Critical.png`, 77: `${BASE_URL}Apollo_Critical.png`, 79: `${BASE_URL}Rem_Critical.png`,
  80: `${BASE_URL}Silver_Critical.png`, 81: `${BASE_URL}Celeste_Critical.png`,
  78: "https://deadlock.wiki/Special:FilePath/Deadman_Danny_Critical.png",
  84: `${BASE_URL}Rat_King_Critical.png`,
  85: "https://deadlock.wiki/Special:FilePath/Solomon_Critical.png",
  86: "https://deadlock.wiki/Special:FilePath/Violet_Critical.png",
  87: "https://deadlock.wiki/Special:FilePath/Nurse_Harrow_Critical.png",
  88: "https://deadlock.wiki/Special:FilePath/Baba_Critical.png"
};

// NEW: neutral "card" portrait per hero - no win/loss context, used for
// heroes that weren't actually played this match (e.g. draft bans), where
// showing Gloat/Critical art wouldn't make sense. Verified every one of
// existing portraits were previously checked. Rat King filenames were
// supplied by the user; their links were not opened or verified.
const HERO_CARD = {
  1:  `${BASE_URL}Infernus_card.png`, 2:  `${BASE_URL}Seven_card.png`, 3:  `${BASE_URL}Vindicta_card.png`, 4:  `${BASE_URL}Lady_Geist_card.png`,
  6:  `${BASE_URL}Abrams_card.png`, 7:  `${BASE_URL}Wraith_card.png`, 8:  `${BASE_URL}McGinnis_card.png`, 10: `${BASE_URL}Paradox_card.png`,
  11: `${BASE_URL}Dynamo_card.png`, 12: `${BASE_URL}Kelvin_card.png`, 13: `${BASE_URL}Haze_card.png`, 14: `${BASE_URL}Holliday_card.png`,
  15: `${BASE_URL}Bebop_card.png`, 16: `${BASE_URL}Calico_card.png`, 17: `${BASE_URL}Grey_Talon_card.png`, 18: `${BASE_URL}Mo_&_Krill_card.png`,
  19: `${BASE_URL}Shiv_card.png`, 20: `${BASE_URL}Ivy_card.png`, 25: `${BASE_URL}Warden_card.png`, 27: `${BASE_URL}Yamato_card.png`,
  31: `${BASE_URL}Lash_card.png`, 35: `${BASE_URL}Viscous_card.png`, 50: `${BASE_URL}Pocket_card.png`, 52: `${BASE_URL}Mirage_card.png`,
  58: `${BASE_URL}Vyper_card.png`, 60: `${BASE_URL}Sinclair_card.png`, 63: `${BASE_URL}Mina_card.png`, 64: `${BASE_URL}Drifter_card.png`,
  65: `${BASE_URL}Venator_card.png`, 66: `${BASE_URL}Victor_card.png`, 67: `${BASE_URL}Paige_card.png`, 69: `${BASE_URL}Doorman_card.png`,
  72: `${BASE_URL}Billy_card.png`, 76: `${BASE_URL}Graves_card.png`, 77: `${BASE_URL}Apollo_card.png`, 79: `${BASE_URL}Rem_card.png`,
  80: `${BASE_URL}Silver_card.png`, 81: `${BASE_URL}Celeste_card.png`,
  78: "https://deadlock.wiki/Special:FilePath/Deadman_Danny_card.png",
  84: `${BASE_URL}Rat_King_card.png`,
  85: "https://deadlock.wiki/Special:FilePath/Solomon_card.png",
  86: "https://deadlock.wiki/Special:FilePath/Violet_card.png",
  87: "https://deadlock.wiki/Special:FilePath/Nurse_Harrow_card.png",
  88: "https://deadlock.wiki/Special:FilePath/Baba_card.png"
};

// ============================================================
// HERO ART RESOLVER (Gloat = won, Critical = lost, card = neutral)
// ============================================================
// Your GitHub repo art always wins. Heroes the repo doesn't have yet (Deadman
// Danny, Solomon, Violet, Nurse Harrow, Baba, and any future hero) fall back
// to Valve's OWN gloat/critical card art from /v1/assets/heroes
// (images.hero_card_gloat / hero_card_critical / icon_hero_card) - so a win
// always shows Gloat and a loss always shows Critical, never the plain card.
let OFFICIAL_HERO_ART = null; // { [hero_id]: { gloat, critical, card } }

function slimHeroAssets(raw) {
  const out = {};
  for (const h of (Array.isArray(raw) ? raw : [])) {
    const img = h.images || {};
    if (h.id == null) continue;
    // cost_bonuses = the hero's souls-invested breakpoints per item category
    // ("spikes"): [{gold_threshold, bonus, percent_on_graph}] for weapon / vitality / spirit.
    const spikes = {};
    for (const slot of ["weapon", "vitality", "spirit"]) {
      const arr = h.cost_bonuses?.[slot];
      if (Array.isArray(arr) && arr.length) spikes[slot] = arr.map(b => [Number(b.gold_threshold) || 0, Number(b.bonus) || 0, Number(b.percent_on_graph) || 0]).filter(b => b[0] > 0).sort((a, b) => a[0] - b[0]);
    }
    out[h.id] = { name: h.name || null, gloat: img.hero_card_gloat || null, critical: img.hero_card_critical || null, card: img.icon_hero_card || null, spikes,
      small: img.icon_image_small_webp || img.icon_image_small || null, type: h.hero_type || null,
      live: h.player_selectable !== false && !h.disabled && !h.in_development && !h.prerelease_only && !h.limited_testing };
  }
  return out;
}

// Every request loads it for itself (getEndpointData already shares a lookup, with a time limit). Sharing the promise here
// broke pages now and then: when the request that started it ended first, everybody else waiting on it got an error.
async function ensureOfficialHeroArt(env, ctx) {
  return OFFICIAL_HERO_ART || loadOfficialHeroArt(env, ctx);
}
async function loadOfficialHeroArt(env, ctx) {
  try {
    const res = await getEndpointData("assets:heroes:art:v3", `${API_BASE}/assets/heroes`, CONFIG.TTL.ITEM_ASSETS, env, ctx, false, slimHeroAssets);
    if (res.data && Object.keys(res.data).length > 5) OFFICIAL_HERO_ART = res.data;
  } catch (e) { log("HERO ART ERR", e.message); }
  return OFFICIAL_HERO_ART;
}

function heroArt(heroId, mode) {
  const repo = mode === "won" ? HERO_WON[heroId] : mode === "lost" ? HERO_LOST[heroId] : HERO_CARD[heroId];
  if (repo && repo.startsWith(BASE_URL)) return repo;
  const o = OFFICIAL_HERO_ART?.[heroId];
  const official = mode === "won" ? (o?.gloat || o?.card) : mode === "lost" ? (o?.critical || o?.card) : (o?.card || o?.gloat);
  return official || repo || null;
}

// Hero name with a fallback to the live asset list, so a brand-new hero
// shows its real name instead of "Unknown (90)".
function heroName(heroId) {
  return HERO_DICTIONARY[heroId] || OFFICIAL_HERO_ART?.[heroId]?.name || `Unknown (${heroId})`;
}

// UPDATED for Beta Season 1 (July 30, 2026 ranked overhaul). Valve renamed
// several mid-tiers and shifted the order - Ritualist moved 5->6, Emissary
// moved 6->7, and Alchemist/Arcanist were replaced by Acolyte/Sentinel/Mystic.
// Source: https://deadlock.wiki/Ranked_mode (checked live, Aug 2026).
const RANK_NAMES = {
  0: "Obscurus", 1: "Initiate", 2: "Seeker", 3: "Acolyte", 4: "Sentinel", 5: "Mystic",
  6: "Ritualist", 7: "Emissary", 8: "Oracle", 9: "Phantom", 10: "Ascendant", 11: "Eternus"
};

// UPDATED for Beta Season 1. The previous RANK_IMAGES dict pointed at
// per-subrank badges filed under the OLD tier names (e.g. .../Rank_Arcanist_
// Subrank_4.../), which are wrong now that tier 4 is "Sentinel". The current
// wiki only publishes one badge image per tier (not per-subrank), so this
// switches to that - keyed by rank number only, looked up as RANK_BADGE_IMAGES[rank].
// Source: https://deadlock.wiki/Ranked_mode (checked live, Aug 2026).
const RANK_BADGE_IMAGES = {
  0: "https://deadlock.wiki/images/thumb/a/aa/Rank_Obscurus_Badge.webp/120px-Rank_Obscurus_Badge.webp",
  1: "https://deadlock.wiki/images/thumb/5/59/Rank_Initiate_Badge.webp/120px-Rank_Initiate_Badge.webp",
  2: "https://deadlock.wiki/images/thumb/6/64/Rank_Seeker_Badge.webp/120px-Rank_Seeker_Badge.webp",
  3: "https://deadlock.wiki/images/thumb/f/f9/Rank_Acolyte_Badge.webp/120px-Rank_Acolyte_Badge.webp",
  4: "https://deadlock.wiki/images/thumb/a/a7/Rank_Sentinel_Badge.webp/120px-Rank_Sentinel_Badge.webp",
  5: "https://deadlock.wiki/images/thumb/0/08/Rank_Mystic_Badge.webp/120px-Rank_Mystic_Badge.webp",
  6: "https://deadlock.wiki/images/thumb/6/6a/Rank_Ritualist_Badge.webp/120px-Rank_Ritualist_Badge.webp",
  7: "https://deadlock.wiki/images/thumb/7/7d/Rank_Emissary_Badge.webp/120px-Rank_Emissary_Badge.webp",
  8: "https://deadlock.wiki/images/thumb/0/08/Rank_Oracle_Badge.webp/120px-Rank_Oracle_Badge.webp",
  9: "https://deadlock.wiki/images/thumb/3/3b/Rank_Phantom_Badge.webp/120px-Rank_Phantom_Badge.webp",
  10: "https://deadlock.wiki/images/thumb/c/cb/Rank_Ascendant_Badge.webp/120px-Rank_Ascendant_Badge.webp",
  11: "https://deadlock.wiki/images/thumb/4/47/Rank_Eternus_Badge.webp/120px-Rank_Eternus_Badge.webp"
};

// A clear name tag on every request to deadlock-api (requests with no User-Agent are a common thing
// for site protection to block).
const API_HEADERS = { "Accept": "application/json", "User-Agent": "FairfaxStats/1.0 (private Discord stats bot for a 5-player squad; https://api.fairfaxstats.com)" };
// Optional deadlock-api key (Worker secret DEADLOCK_API_KEY). With a key the limits that make
// new games show up late are much higher: Steam match-history refreshes 10/h -> 300/h, and
// downloading a brand-new match from Steam 3/h -> 300/h (per deadlock-api's own docs).
function useApiKey(env) {
  if (env?.DEADLOCK_API_KEY) API_HEADERS["X-API-Key"] = env.DEADLOCK_API_KEY;
}
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

// ============================================================
// HELPER FUNCTIONS
// ============================================================
const log = (type, msg) => {
  if (CONFIG.DEBUG) console.log(`[${type}] ${msg}`);
};

function getJitteredTTL(baseTTL) {
  return baseTTL + Math.floor(Math.random() * CONFIG.TTL_JITTER_MAX_MS);
}

// ============================================================
// LIFETIME / WINDOWED STATS (from /v1/players/hero-stats)
// ============================================================
// Replaces the removed /account-stats endpoint. hero-stats returns one row
// per (account, hero) with summed kills/deaths/assists/damage and per-minute
// rates, so totals are rebuilt exactly: souls = networth_per_min * minutes,
// last_hits = last_hits_per_min * minutes, denies = denies_per_match * games.
// Scope (API default): Normal game mode, ranked + unranked matches - no
// Street Brawl, no bot games. Healing and commends are NOT exposed by any
// current endpoint, so they come back as null instead of a fake 0.
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
// Unix seconds from whatever a match's start_time comes as: a number, a numeric string, or a
// date string ("2026-10-20 12:34:56" from the bulk endpoint, read as UTC). 0 when unknown.
const unixTime = v => {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? Math.floor(v > 1e12 ? v / 1000 : v) : 0;
  const str = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(str)) return unixTime(Number(str));
  const iso = str.replace(" ", "T");
  const t = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : iso + "Z");
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
};

// Drops the per-hero `matches` id arrays (hundreds of ids per row) before
// caching - nothing here uses them and they were most of the payload size.
function slimHeroStatsRows(raw) {
  const rows = Array.isArray(raw) ? raw : (raw?.response ?? []);
  return rows.map(({ matches, ...rest }) => rest);
}

function emptyAccountTotals() {
  return {
    kills: 0, deaths: 0, assists: 0, hero_damage: 0, damage_taken: 0, obj_damage: 0,
    last_hits: 0, denies: 0, games_won: 0, matches_played: 0, souls_collected: 0,
    time_played_s: 0, mvp_count: 0, top3_count: 0, accuracy_pct: null,
    healing: null, commends: null, heroes: []
  };
}

function aggregateHeroStatsRows(raw) {
  const rows = Array.isArray(raw) ? raw : [];
  const out = {};
  const accWeight = {};
  for (const r of rows) {
    const id = String(r.account_id);
    const t = out[id] ??= emptyAccountTotals();
    const games = num(r.matches_played);
    const minutes = num(r.time_played) / 60;
    const mvp = Array.isArray(r.mvp_rank_counts) ? r.mvp_rank_counts.map(num) : [];
    t.kills += num(r.kills);
    t.deaths += num(r.deaths);
    t.assists += num(r.assists);
    t.hero_damage += num(r.total_player_damage);
    t.damage_taken += num(r.total_player_damage_taken);
    t.obj_damage += num(r.total_boss_damage);
    t.last_hits += num(r.last_hits_per_min) * minutes;
    t.denies += num(r.denies_per_match) * games;
    t.souls_collected += num(r.networth_per_min) * minutes;
    t.games_won += num(r.wins);
    t.matches_played += games;
    t.time_played_s += num(r.time_played);
    t.mvp_count += mvp[0] || 0;
    t.top3_count += (mvp[0] || 0) + (mvp[1] || 0) + (mvp[2] || 0);
    if (r.accuracy != null) {
      accWeight[id] ??= { sum: 0, n: 0 };
      accWeight[id].sum += num(r.accuracy) * games;
      accWeight[id].n += games;
    }
    t.heroes.push({
      hero_id: num(r.hero_id), hero: HERO_DICTIONARY[r.hero_id] || `Unknown (${r.hero_id})`,
      matches: games, wins: num(r.wins), kills: num(r.kills), deaths: num(r.deaths), assists: num(r.assists),
      last_played: num(r.last_played)
    });
  }
  for (const [id, t] of Object.entries(out)) {
    for (const k of ["last_hits", "denies", "souls_collected"]) t[k] = Math.round(t[k]);
    t.win_rate = t.matches_played > 0 ? ((t.games_won / t.matches_played) * 100).toFixed(2) : "0.00";
    t.kda = Number(((t.kills + t.assists) / Math.max(1, t.deaths)).toFixed(2));
    if (accWeight[id]?.n > 0) t.accuracy_pct = Math.round((accWeight[id].sum / accWeight[id].n) * 1000) / 10;
    t.heroes.sort((a, b) => b.matches - a.matches || b.wins - a.wins);
  }
  return out;
}

// Lifetime totals for the WHOLE squad in one upstream call (cron + boards).
async function getSquadLifetimeTotals(env, ctx, force = false) {
  const res = await getEndpointData("herostats:squad", heroStatsUrl(SQUAD_IDS_CSV), CONFIG.TTL.STATS, env, ctx, force, slimHeroStatsRows);
  return { totals: res.data ? aggregateHeroStatsRows(res.data) : null, error: res.error };
}

// Lifetime totals for one account. Squad members reuse the batched call.
async function getAccountLifetimeTotals(accountId, env, ctx) {
  if (SQUAD_MAP[accountId]) {
    const { totals, error } = await getSquadLifetimeTotals(env, ctx);
    return { totals: totals ? (totals[accountId] ?? emptyAccountTotals()) : null, error };
  }
  const res = await getEndpointData(`herostats:${accountId}`, heroStatsUrl(accountId), CONFIG.TTL.STATS, env, ctx, false, slimHeroStatsRows);
  return { totals: res.data ? (aggregateHeroStatsRows(res.data)[accountId] ?? emptyAccountTotals()) : null, error: res.error };
}

// Squad totals restricted to a time window [startS, endS) - powers the
// weekly recap/awards directly, no Friday checkpoint snapshots needed.
async function getSquadWindowTotals(env, ctx, startS, endS, ttlMs) {
  const extra = `&min_unix_timestamp=${startS}` + (endS ? `&max_unix_timestamp=${endS}` : "");
  const res = await getEndpointData(`herostats:win:${startS}:${endS ?? "now"}`, heroStatsUrl(SQUAD_IDS_CSV, extra), ttlMs, env, ctx, false, slimHeroStatsRows);
  return { totals: res.data ? aggregateHeroStatsRows(res.data) : null, error: res.error };
}

// Single-match bests from match history. The removed /account-stats used to
// carry Valve's own record stats; these are the true peaks we can still see.
// Damage/healing peaks aren't in match-history entries, so they are null.
function computeMatchRecords(matches) {
  const rec = { most_kills: 0, most_assists: 0, most_deaths: 0, most_net_worth: 0, most_last_hits: 0, most_denies: 0, most_obj_damage: null, most_healing: null, most_damage: null, most_kills_at: null };
  for (const m of matches) {
    if (isStreetBrawlMatch(m)) continue; // brawl rounds would distort single-game peaks
    const k = num(m.player_kills), at = num(m.start_time);
    if (k > rec.most_kills || (k === rec.most_kills && at < (rec.most_kills_at || Infinity))) rec.most_kills_at = at || null;
    rec.most_kills = Math.max(rec.most_kills, k);
    rec.most_assists = Math.max(rec.most_assists, num(m.player_assists));
    rec.most_deaths = Math.max(rec.most_deaths, num(m.player_deaths));
    rec.most_net_worth = Math.max(rec.most_net_worth, num(m.net_worth));
    rec.most_last_hits = Math.max(rec.most_last_hits, num(m.last_hits));
    rec.most_denies = Math.max(rec.most_denies, num(m.denies));
  }
  return rec;
}

// Squad ranks in ONE call. Returns { "<account_id>": rankPayload }.
// deadlock-api reads a player's rank from their newest match. When that match was one Valve didn't
// score (a teammate left), it carries no rank data at all - rank 0, no points, no calibration count -
// and the player suddenly looked "Obscurus" (zes, 18 Dec). Real placement games still carry points
// (0 -> 0) and a calibration count, so they are left alone. For a no-data answer, keep the last real
// rank from the snapshot log.
const rankHasNoData = r => !!r && !(num(r.rank) > 0) && !!r.last_match && r.last_match.player_rank_initial_flat_progress == null
  && r.last_match.player_rank_final_flat_progress == null && r.last_match.player_rank_initial_calibration_games == null;
// a snapshot written from such an answer (rank 0, no points) is noise, never a real rank
const realRankSnap = e => !!e && !(num(e.rank) === 0 && e.rank_points == null);
async function lastRealRank(id, r, env, ctx) {
  const key = `rank:kept:${id}`, hit = memoryCache.get(key);
  if (hit && Date.now() - hit.t < 600000) return hit.v;
  let snap = null, streak = 0;
  // the ranked win streak, from the games that counted (newest first)
  try { const rows = (await hxRowsFor(id, env, ctx, false)).rows.filter(g => g.mode === 1 && !g.ns).sort((a, b) => b.start - a.start); for (const g of rows) { if (!g.won) break; streak++; } } catch (e) {}
  try { const h = JSON.parse((await (env.DEADLOCK_KV || env.KV)?.get(`rank_history:${id}`)) || "[]"); snap = (Array.isArray(h) ? h : []).filter(e => realRankSnap(e) && num(e.rank) > 0 && e.rank_points != null).at(-1) || null; } catch (e) {}
  const v = snap ? { ...r, badge: snap.rank * 10 + snap.subrank, rank: snap.rank, subrank: snap.subrank, kept_from_snapshot: snap.ts,
    last_match: { ...r.last_match, player_rank_initial_display_rank: snap.rank * 10 + snap.subrank, player_rank_initial_flat_progress: snap.rank_points, player_rank_final_flat_progress: snap.rank_points, player_rank_desired_progress_change: 0, player_rank_initial_win_streak: streak } } : r;
  memoryCache.set(key, { t: Date.now(), v });
  return v;
}
async function getSquadRankMap(env, ctx, force = false) {
  const res = await getEndpointData("rank:squad", SQUAD_RANK_URL, CONFIG.TTL.RANK, env, ctx, force);
  const map = {};
  for (const r of (Array.isArray(res.data) ? res.data : [])) map[String(r.account_id)] = rankHasNoData(r) ? await lastRealRank(String(r.account_id), r, env, ctx) : r;
  return { map, error: res.error };
}

async function getRankRaw(accountId, env, ctx) {
  if (SQUAD_MAP[accountId]) {
    const { map, error } = await getSquadRankMap(env, ctx);
    return { data: map[accountId] ?? null, error };
  }
  return getEndpointData(`rank:${accountId}`, rankUrl(accountId), CONFIG.TTL.RANK, env, ctx, false);
}

// Mate stats: only squad mates are ever shown, and each mate row carries a
// full match-id array - keep just the squad rows, without the arrays.
function slimMateStats(raw) {
  const rows = Array.isArray(raw) ? raw : (raw?.response ?? []);
  return rows.filter(m => SQUAD_MAP[String(m.mate_id)] !== undefined).map(({ matches, ...rest }) => rest);
}

// ============================================================
// NEW: /rank NORMALIZER
// ============================================================
// Same envelope-unwrapping trick used everywhere else in this file
// (deadlock-api sometimes wraps payloads in `.response`, sometimes
// returns a bare array with one entry, sometimes returns the object
// directly - card/mates/history all handle this inline, so this pulls
// that logic out into one place both /rank and /card can share).
function unwrapPayload(raw) {
  if (!raw) return null;
  if (raw.response !== undefined) return raw.response;
  if (Array.isArray(raw)) return raw.length > 0 ? raw[0] : null;
  return raw;
}

function pickField(obj, keys) {
  if (!obj) return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

// NEW: shared /match-history payload -> match array extraction. The exact
// same three-way fallback (bare array, or wrapped under .matches/.history)
// was duplicated verbatim across 7 different call sites - badge scanning,
// the lineup/synergy builders, squad carry, weekly moments, ranked
// eligibility, and both spots in the player-mode fetch handler. Centralized
// here so there's one place to update if the real field name is ever
// confirmed against a live payload, instead of seven copies that could
// silently drift out of sync with each other.
function extractMatchList(raw) {
  return Array.isArray(raw) ? raw : (raw?.matches || raw?.history || []);
}

// ============================================================
// NEW: MATCH SCOREBOARD (fair 1-12 performance ranking for one match)
// ============================================================
// PHILOSOPHY: with no public per-role/per-rank benchmark data to compare
// against (unlike a site with millions of matches to build a baseline
// from), the fairest way to rank 12 players in ONE game is peer-relative:
// z-score each player against the other 11 in that same match, across
// several dimensions so a support racking up assists/objective damage
// isn't buried under a carry's kill count. Deliberately does NOT bake a
// win/loss bonus into the score itself (matching how community rating
// systems like LockBlaze explicitly decouple outcome from individual skill
// assessment) - win/loss is exposed as a separate field instead, so a
// scoreboard can show it without it skewing "who actually played well."
//
// Given an array of raw numbers, returns a same-length array of z-scores
// (how many standard deviations each value is from the group's mean),
// clipped to [-3, 3] so one absurd outlier game doesn't blow the scale out
// - the same "logarithmic/resistant to outliers" principle trackers use,
// just via clipping instead of a log transform (simpler, same effect at
// the tail). If every value is identical (stdDev 0 - e.g. a field that
// turned out to be all zeros because a guessed field name was wrong),
// returns all zeros instead of dividing by zero.

// ============================================================
// ITEM ASSET LOOKUP (item_id -> name/image/tier/category)
// ============================================================
// UPDATED (field names now CONFIRMED, no longer guessed): the assets API is
// open-source Python (github.com/deadlock-api/deadlock-api-assets). The v2
// item/upgrade model (deadlock_assets_api/models/v2/api_upgrade.py +
// api_item_base.py) defines these EXACT fields:
//   name              - localized display name
//   image, image_webp - the small MOD ICON
//   shop_image, shop_image_webp, shop_image_small(_webp) - the bigger SHOP
//                       art (the nicer, current image shown in-game's shop)
//   item_tier         - tier (1-4)
//   item_slot_type    - weapon / vitality / spirit category
//   cost              - computed souls cost
//
// TWO fixes here vs the old version:
//   1. ENDPOINT: switched from api.deadlock-api.com/v1/assets/items to the
//      current, maintained v2 assets endpoint. The v1 models directory in
//      that repo has NO item model at all (only colors/map/steam_info),
//      which is a strong signal /v1/assets/items is legacy/frozen - the
//      likely reason item data looked outdated. NOTE: I could not test the
//      live v2 response from my environment (the host is unreachable from
//      here, though the deployed Worker CAN reach it), so if items ever
//      come back EMPTY after deploying this, revert ASSETS_ITEMS_URL to the
//      old v1 line preserved right below and redeploy - that's the one-line
//      escape hatch.
//   2. IMAGE PRIORITY: now prefers shop_image over the small mod icon, so
//      you get the current higher-quality shop art instead of the tiny icon.
// The pickField lists still keep the old field spellings as fallbacks, so
// this is robust even if a given entry's shape differs slightly.
const ASSETS_ITEMS_URL = "https://assets.deadlock-api.com/v2/items?language=english";
// OLD (revert target if the v2 endpoint ever returns empty):
// const ASSETS_ITEMS_URL = "https://api.deadlock-api.com/v1/assets/items";

// Normalizes item_tier to a plain number regardless of whether the API
// returns 2, "2", "tier_2", or "EModTier_2" - buildPlayerItemBuild sorts on
// this numerically, so a string enum would silently break tier ordering.
function normalizeItemTier(raw) {
  if (raw == null) return null;
  if (typeof raw === "number") return raw;
  const m = String(raw).match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

// Normalizes item_slot_type to "weapon" | "vitality" | "spirit" | raw,
// tolerant of enum spellings like "EItemSlotType_WeaponMod" or "weapon".
function normalizeItemSlot(raw) {
  if (raw == null) return null;
  const s = String(raw).toLowerCase();
  if (s.includes("weapon")) return "weapon";
  if (s.includes("vitality") || s.includes("armor") || s.includes("health")) return "vitality";
  if (s.includes("spirit") || s.includes("tech")) return "spirit";
  return String(raw);
}

// Hero abilities (id -> name + icon), for the scoreboard's ability order. Cached a day like items.
async function getAbilityAssetsMap(env) {
  const key = "assets:abilities:slim:v1";
  if (memoryCache.has(key)) return memoryCache.get(key);
  const kv = env.DEADLOCK_KV || env.KV;
  try { const c = kv && await kv.get(key); if (c) { const m = JSON.parse(c); if (Object.keys(m).length > 20) { memoryCache.set(key, m); return m; } } } catch (e) {}
  const map = {};
  for (const u of [`${API_BASE}/assets/items/by-type/ability`, "https://assets.deadlock-api.com/v2/items/by-type/ability"]) {
    try {
      const r = await fetch(u, { headers: API_HEADERS });
      if (r.ok) for (const a of await r.json()) if (a?.id != null) map[a.id] = { name: a.name || null, image: a.image_webp || a.image || null };
    } catch (e) {}
    if (Object.keys(map).length > 20) break;
  }
  if (Object.keys(map).length > 20) { memoryCache.set(key, map); try { kv && await kv.put(key, JSON.stringify(map), { expirationTtl: 86400 }); } catch (e) {} }
  return map;
}
// New items can reach deadlock-api before their names do (the 67 Christmas items, Dec 2026): the "name" is then
// the game's own code, like upgrade_nutcracker. Turn the code into the name shown in game. Most are just the
// words of the code; the ones that aren't are listed, taken from the game's text file
// (citadel_christmas_items_english.txt). Once the API sends a real name, that one is used.
const ITEM_NAME_EXCEPTIONS = {
  new_years_countdown: "New Year's Countdown", scrooges_ledger: "Scrooge's Ledger", to_all_a_good_night: "To All A Good Night",
  return_to_sender: "Return To Sender", long_winters_nap: "Long Winter's Nap", santas_suit: "Santa's Suit", santas_sleigh: "Santa's Sleigh",
  santas_workshop: "Santa's Workshop", eight_maids_a_milking: "Eight Maids a-Milking", jack_in_the_box: "Jack-in-the-Box",
  ghost_of_christmas_yet_to_come: "Ghost of Christmas Yet To Come", wind_up_toy: "Wind-Up Toy", white_elephant_gift: "White Elephant",
  shake_the_globe: "Shake The Globe", not_a_snowman: "Not A Snowman", six_geese_a_laying: "Six Geese A-Laying",
  six_geese_a_laying_hatched: "Six Geese A-Laying (Hatched)"
};
// stand-ins the game swaps in mid-match (a stolen item, eggs already hatched), never sold in the shop
const ITEM_STAND_INS = new Set(["upgrade_white_elephant_gift", "upgrade_six_geese_a_laying_hatched"]);
function itemDisplayName(raw) {
  const m = /^upgrade_([a-z0-9_]+)$/i.exec(String(raw || ""));
  if (!m) return raw || null;
  const code = m[1].toLowerCase(), small = new Set(["a", "an", "and", "for", "in", "of", "the", "to"]);
  return ITEM_NAME_EXCEPTIONS[code] || code.split("_").filter(Boolean).map((w, i) => i && small.has(w) ? w : w[0].toUpperCase() + w.slice(1)).join(" ");
}
async function getItemAssetsMap(env, ctx) {
  const slimKey = "assets:items:slim:v57";   // v57: real names for items the API lists by code
  if (memoryCache.has(slimKey)) {
    return { map: memoryCache.get(slimKey), error: null };
  }

  const kvBinding = env.DEADLOCK_KV || env.KV;
  if (kvBinding) {
    try {
      const cached = await kvBinding.get(slimKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && Object.keys(parsed).length > 20) {
          memoryCache.set(slimKey, parsed);
          return { map: parsed, error: null };
        }
      }
    } catch (e) {}
  }

  // Try the lightweight shop-upgrade endpoint first, then fallback to v2/items and v1/assets/items
  const urls = [
    "https://assets.deadlock-api.com/v2/items/by-type/upgrade",
    "https://api.deadlock-api.com/v1/assets/items",
    "https://assets.deadlock-api.com/v2/items"
  ];

  const map = {};
  let lastErr = null;

  for (const url of urls) {
    try {
      const resp = await fetch(url, { headers: API_HEADERS });
      if (!resp.ok) { lastErr = resp.status; continue; }
      const rawData = await resp.json();
      const list = Array.isArray(rawData) ? rawData : (rawData?.items || []);
      for (const it of list) {
        const id = pickField(it, ["id", "item_id"]);
        if (id == null) continue;
        const iconPath = pickField(it, ["image_webp", "image", "icon_url"]) || "";
        const slotRaw = pickField(it, ["item_slot_type", "slot_type", "type"]);
        const tierRaw = pickField(it, ["item_tier", "tier"]);
        // Skip hero abilities if the full /v2/items endpoint was used
        if (it.type && String(it.type).toLowerCase() === "ability") continue;
        if (iconPath.includes("/abilities/") && !slotRaw) continue;

        map[id] = {
          name: itemDisplayName(pickField(it, ["name", "display_name", "class_name"])) || `Item ${id}`,
          image: pickField(it, ["shop_image_webp", "shop_image", "shop_image_small_webp", "shop_image_small", "image_webp", "image", "icon_url"]) || null,
          image_png: (pickField(it, ["shop_image_small", "shop_image", "image", "icon_url", "shop_image_small_webp", "shop_image_webp", "image_webp"]) || "").replace(/\.webp$/i, ".png") || null,
          icon: iconPath || null,
          cost: pickField(it, ["cost", "item_price", "price"]) ?? null,
          tier: normalizeItemTier(tierRaw),
          slot: normalizeItemSlot(slotRaw)
        };
      }
      if (Object.keys(map).length > 20) break;
    } catch (e) {
      lastErr = e.message;
    }
  }

  if (Object.keys(map).length > 20) {
    memoryCache.set(slimKey, map);
    if (kvBinding) {
      try { await kvBinding.put(slimKey, JSON.stringify(map), { expirationTtl: 86400 }); } catch (e) {}
    }
  }

  return { map, error: lastErr, count: Object.keys(map).length };
}

// ============================================================
// NEW: ACCOLADE ASSET LOOKUP (accolade_id -> name/description)
// ============================================================
// Accolades are Deadlock's OWN official end-of-match awards (the badges on
// the postgame/MVP screen - "Kill Leader", "Most Souls", etc.). Every
// player's raw roster entry carries an accolades[] array of
// {accolade_id, accolade_stat_value, accolade_threshold_achieved}, but the
// id is just a number. This resolves it to a real name.
//
// Field names CONFIRMED from the open-source assets model (github.com/
// deadlock-api/deadlock-api-assets, models/v2/raw_accolade.py): id,
// flavor_name (the display name), description. Endpoint path CONFIRMED from
// that repo's routes/v2.py: GET /v2/accolades. Same "couldn't test the live
// response from the dev environment" caveat as items - the deployed Worker
// CAN reach it; any id that fails to resolve just falls back to showing the
// raw number instead of inventing a name.
const ASSETS_ACCOLADES_URL = `${API_BASE}/assets/accolades`; // {id, class_name, flavor_name, description, ...}

async function getAccoladeAssetsMap(env, ctx) {
  const res = await getEndpointData(
    "assets:accolades:v3",
    ASSETS_ACCOLADES_URL,
    CONFIG.TTL.ITEM_ASSETS, env, ctx, false // same 24h TTL as items - accolade defs only change on patches
  );
  const list = Array.isArray(res.data) ? res.data : (res.data?.accolades || []);
  const map = {};
  for (const a of list) {
    const id = pickField(a, ["id", "accolade_id"]);
    if (id == null) continue;
    map[id] = {
      name: pickField(a, ["flavor_name", "name", "display_name", "class_name"]) || `Accolade ${id}`,
      description: pickField(a, ["description"]) || null,
      raw: a
    };
  }
  return { map, error: res.error, count: list.length };
}

// Resolves ONE player's raw accolades[] array into readable earned badges.
// `accolade_threshold_achieved` was seen in real data as -1, 0, 1, or 2:
// -1 clearly means "not achieved" (filtered out here); 0/1/2 are the tier
// the player reached (higher = better). Exact tier NAMES (bronze/silver/
// gold?) aren't confirmed, so this exposes the raw number as tier_index
// rather than guessing a label. Sorted best-tier-first, then by stat value.
function resolvePlayerAccolades(playerRaw, accoladeMap) {
  const raw = Array.isArray(playerRaw.accolades) ? playerRaw.accolades : [];
  const earned = raw
  .filter(a => (a.accolade_threshold_achieved ?? -1) >= 0) // drop not-achieved (-1)
  .map(a => {
    const def = accoladeMap[a.accolade_id];
    return {
      accolade_id: a.accolade_id,
      name: def?.name ?? `Accolade ${a.accolade_id}`, // falls back to raw id if unresolved
      description: def?.description ?? null,
      value: a.accolade_stat_value ?? null,
      tier_index: a.accolade_threshold_achieved ?? 0, // higher = better tier reached
      resolved: !!def // false if the id wasn't in the assets catalog
    };
  })
  .sort((x, y) => (y.tier_index - x.tier_index) || ((y.value ?? 0) - (x.value ?? 0)));

  return {
    accolades: earned,
    accolades_count: earned.length,
    // Ready-to-paste badge line. Capped so a player with many accolades
    // doesn't produce a wall of text - full list is still in `accolades`.
    accolades_text: earned.length > 0
    ? earned.slice(0, 6).map(a => `🏅 ${a.name}`).join(" · ") + (earned.length > 6 ? ` +${earned.length - 6} more` : "")
    : "No accolades earned this match."
  };
}

// NEW: shared per-player item-build extraction, pulled out of what used to
// be inline-only logic in the match_history/items code path so
// buildMatchScoreboard can build every player's items too, without
// duplicating the dedup logic. `items[]` logs every tech-upgrade tier as a
// separate row for the same item_id - this dedupes to the final build (the
// LATEST record per item_id, by game_time_s), drops anything sold with no
// later repurchase, and sorts the result.
//
// FIX (confirmed against a real match): the raw items[] array also logs
// entries for the player's own HERO ABILITIES using the exact same
// {game_time_s, item_id, ...} structure as real shop purchases - a real
// Abrams match showed 4 extra "item" entries named exactly "Shoulder
// Charge", "Siphon Life", "Seismic Impact", "Infernal Resilience", which
// are Abrams' actual 4 in-game abilities, not purchasable items. Confirmed
// via their resolved image paths: every genuine item's image falls under
// /images/upgrades/mods_weapon/, mods_armor/, or mods_tech/ (Deadlock's 3
// real item categories - Weapon/Vitality/Spirit), while these 4 fell under
// /images/abilities/bull_*.png ("Bull" was Abrams' internal Valve codename
// during development, still used in asset paths). That's a clean, verified
// signal - not a guess - so any resolved item whose image path contains
// "/abilities/" is filtered out here as an ability entry, not a real item.
//
// SORT ORDER: sorts by item_tier ascending (tier is now the CONFIRMED
// item_tier field from the v2 assets model, see getItemAssetsMap), falling
// back to purchase-time order for anything missing tier data. That fallback
// usually approximates tier order anyway (cheap items are typically bought
// before expensive ones) but isn't guaranteed - a cheap item bought late as
// a luxury pickup sorts by its real purchase time, not forced into tier order.
function buildPlayerItemBuild(rawItems, itemAssetMap) {
  if (!Array.isArray(rawItems)) return [];

  const latestByItemId = new Map();
  for (const it of [...rawItems].sort((a, b) => (a.game_time_s ?? 0) - (b.game_time_s ?? 0))) {
    const itemId = pickField(it, ["item_id"]);
    if (itemId == null) continue;
    latestByItemId.set(itemId, it); // later entries overwrite earlier ones - Map preserves insertion order
  }

  return [...latestByItemId.entries()]
  .filter(([, it]) => !(it.sold_time_s > 0)) // currently sold = not in final build
  .map(([itemId, it]) => {
    const asset = itemAssetMap[itemId];
    const boughtAtS = it.game_time_s ?? null;
    return {
      item_id: itemId,
      item_name: asset?.name ?? `Unknown Item (${itemId})`,
       item_image: asset?.image ?? null, // now the current shop art (see getItemAssetsMap)
  item_image_png: asset?.image_png ?? asset?.image ?? null,
  item_cost: asset?.cost ?? null,
  item_tier: asset?.tier ?? null, // CONFIRMED item_tier from v2 assets model
  item_slot: asset?.slot ?? null,  // NEW: "weapon" / "vitality" / "spirit"
  item_emoji: itemEmojiTag(itemId), // "" until you add that item_id to ITEM_EMOJIS
       bought_at_s: boughtAtS,
       bought_at_formatted: boughtAtS != null ? fmtTime(boughtAtS) : null,
       _iconPath: asset?.icon ?? null, // internal only, used for the ability filter below, stripped before return
       raw: it
    };
  })
  // FIX: drop hero-ability entries misclassified as items. Checks the
  // small ICON path (never the shop art) for the CONFIRMED "/abilities/"
  // signal - see getItemAssetsMap's `icon` field and the big comment above.
  .filter(item => {
    if (item._iconPath && item._iconPath.includes("/abilities/")) return false;
    // If the item catalog loaded, drop any unmapped ability/talent IDs so "Unknown Item" never appears
    if (Object.keys(itemAssetMap).length > 20 && !itemAssetMap[item.item_id]) return false;
    return true;
  })
  .sort((a, b) => {
    if (a.item_tier != null && b.item_tier != null && a.item_tier !== b.item_tier) {
      return a.item_tier - b.item_tier;
    }
    return (a.bought_at_s ?? 0) - (b.bought_at_s ?? 0);
  })
  .map(({ _iconPath, ...item }) => item); // strip the internal filter-only field
}

// ============================================================
// NEW: BANNED HERO TRADITION
// ============================================================
// A squad "ban list" - hero IDs your group has jokingly outlawed. This
// CANNOT stop anyone from picking the hero in-game (no live hook into the
// draft, only after-the-fact detection from match-history), so it's a
// shame mechanism, not real enforcement: is_banned_hero on every match
// tells you whether that specific game was played on a banned hero, so a
// scheduled BotGhost check can catch it after the fact and post the roast.
// Empty by default - add hero IDs from HERO_DICTIONARY above (e.g. 50 for
// Pocket) to activate. Hardcoded here (not KV-configurable) for simplicity;
// ask me to make it a KV-editable list via a command if you want to change
// it without redeploying each time.
const BANNED_HERO_IDS = []; // e.g. [50, 66] to ban Pocket and Victor

// NEW: Builds the full per-match summary object (hero, K/D/A, outcome, net
// worth, duration, ranked flag, etc.) from one raw /match-history entry.
// Shared by both the single "most recent match" field AND each of the
// last-5-games entries, so all 5 have identical full detail instead of
// last_5_results being a lightweight W/L-only summary - powers a "click a
// button to switch which of your last 5 games is shown" UI without any
// extra API calls, since match-history already returns everything needed.
function summarizeMatch(m, accountId = null, workerOrigin = "https://api.fairfaxstats.com") {
  const kills = m.player_kills ?? 0;
  const deaths = m.player_deaths ?? 0;
  const assists = m.player_assists ?? 0;
  const durationS = m.match_duration_s ?? 0;
  const durationMin = Math.floor(durationS / 60);
  const durationSec = durationS % 60;
  const won = matchWon(m), ns = notScored(m.player_match_outcome);
  const hlParam = accountId ? `&highlight=${accountId}` : "";
  const svgUrl = `${workerOrigin}/?type=bento_svg&match_id=${m.match_id}${hlParam}&v=${CONFIG.CACHE_VERSION}`;

  return {
    match_id: String(m.match_id),
    bento_svg_url: svgUrl,
    bento_image_url: `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=2400&dpr=1&output=jpg&q=86`,
    hero: HERO_DICTIONARY[m.hero_id] || `Unknown (${m.hero_id})`,
    hero_id: m.hero_id,
    hero_won: heroArt(m.hero_id, "won") || null,
    hero_lost: heroArt(m.hero_id, "lost") || null,
    hero_icon: (won ? heroArt(m.hero_id, "won") : heroArt(m.hero_id, "lost")) || null, // NEW: picks the won/lost art automatically based on THIS match's outcome, no IF block needed in BotGhost
    hero_emoji: heroEmojiTag(m.hero_id),
    is_banned_hero: BANNED_HERO_IDS.includes(m.hero_id), // NEW: true if this specific match was played on a squad-banned hero
    // NEW: muted win/loss accent color, not pure red/green - pulled from
    // Discord's own classic role-color palette so it sits naturally on dark
    // theme instead of looking neon/clashing. Given as both hex (for a text
    // field) and decimal (in case BotGhost's embed color picker wants an int).
    result_color: ns ? "#95A5A6" : won ? "#3BA55D" : "#992D22",
    result_color_int: ns ? 9807270 : won ? 3908957 : 10038562,
    // NEW: confirmed directly from BotGhost's own docs - the "Custom Button
    // Style" field on a button action accepts exactly these keywords:
    // PRIMARY (blue), SECONDARY (grey), SUCCESS (green), DANGER (red).
    // Drop this straight into that field so each "Game N" button under a
    // player's profile turns green on a win / red on a loss.
    button_style: ns ? "SECONDARY" : won ? "SUCCESS" : "DANGER",
    kills, deaths, assists,
    kd_ratio: Number((deaths > 0 ? (kills / deaths) : kills).toFixed(2)),
    kda_ratio: Number((deaths > 0 ? ((kills + assists) / deaths) : (kills + assists)).toFixed(2)),
    kda_line: `${kills} / ${deaths} / ${assists}`,
    outcome: ns ? "Not scored" : won ? "Victory" : "Defeat",   // Valve forgave it: neither a win nor a loss
    won,
    not_scored: ns,
    net_worth: Number(m.net_worth ?? m.total_souls ?? 0).toLocaleString(),
    duration_formatted: `${durationMin}:${String(durationSec).padStart(2, "0")}`,
    was_ranked: isRankedMatch(m), // FIX: was true for every match (see isRankedMatch)
    match_mode: MATCH_MODE_NAMES[m.match_mode] || (isStreetBrawlMatch(m) ? "Street Brawl" : "Unknown"),
    is_street_brawl: isStreetBrawlMatch(m),
    ranked_delta: m.ranked_delta ?? null,
    last_hits: m.last_hits ?? 0,
    denies: m.denies ?? 0,
    hero_level: m.hero_level ?? null,
    start_time: m.start_time ?? null, // unix seconds - use as <t:{start_time}:R> in Discord
    player_match_outcome: m.player_match_outcome ?? null,
    raw: m // kept: existing BotGhost templates read .raw.hero_level etc.
  };
}

// ============================================================
// NEW: SUBRANK PROGRESS (points into current subrank / points to next)
// ============================================================
// `rank_points` (last_match.player_rank_final_flat_progress) is a season-
// long CUMULATIVE total, not a per-subrank 0-1000 meter - so it's not
// directly useful for "how close am I to ranking up" without doing the
// threshold math. Per deadlock.wiki (checked live Aug 2026): 1000 points
// per subrank promotion, 2000 points for the final subrank of a rank
// crossing into the next rank's Subrank I. That gives a fixed points cost
// to reach the START of any (rank, subrank): 7000 points per full rank
// (5 normal subrank-ups @ 1000 + 1 rank-up @ 2000).
//
// Validated against a real account: rank 6 (Ritualist) subrank 4 with
// rank_points 38125 -> formula below gives subrank-start = 38000, so
// 125 points into the subrank, 875 to go. That's an exact match to the
// live rank/subrank the API independently returned for that same point
// total, which is why this is trustworthy rather than a guess.
//
// EXCEPTION: Eternus (rank 11) subranks are percentile-based per Valve's
// own docs (recalculated daily against the live player pool), NOT
// points-threshold based like every other rank - so this can't compute
// "points to next" there and says so explicitly instead of guessing.
const RANK_POINTS_PER_SUBRANK = 1000;
const RANK_POINTS_TO_NEXT_RANK = 2000;
const SUBRANKS_PER_RANK = 6;
const MAX_POINTS_RANK = 11; // Eternus - percentile-based, formula doesn't apply

function rankStartPoints(rank) {
  // Cumulative points at Rank `rank`, Subrank 1.
  return (rank - 1) * (RANK_POINTS_PER_SUBRANK * (SUBRANKS_PER_RANK - 1) + RANK_POINTS_TO_NEXT_RANK);
}

function computeSubrankProgress(rank, subrank, rankPoints) {
  if (!rank || rank <= 0 || rankPoints === null || rankPoints === undefined) return null; // Obscurus / no points data yet

  if (rank >= MAX_POINTS_RANK) {
    return {
      points_into_subrank: null,
      points_to_next_subrank: null,
      next_subrank_cost: null,
      is_percentile_tier: true,
      note: "Eternus subranks are percentile-based (recalculated daily against the live player pool), not points-threshold-based, so progress-to-next isn't computable from points alone."
    };
  }

  const subrankStart = rankStartPoints(rank) + (subrank - 1) * RANK_POINTS_PER_SUBRANK;
  const isLastSubrankOfRank = subrank >= SUBRANKS_PER_RANK;
  const cost = isLastSubrankOfRank ? RANK_POINTS_TO_NEXT_RANK : RANK_POINTS_PER_SUBRANK;

  const pointsInto = Math.max(0, rankPoints - subrankStart);
  const pointsToNext = Math.max(0, cost - pointsInto);
  const pct = Math.min(100, Math.round((pointsInto / cost) * 100));

  // NEW: a rendered 10-segment bar for actual visual weight in a Discord
  // message, instead of just raw numbers. ▰ (filled) / ▱ (empty) render
  // reliably across Discord's default font on both desktop and mobile.
  const filledSegments = Math.max(0, Math.min(10, Math.round((pointsInto / cost) * 10)));
  const progressBar = "▰".repeat(filledSegments) + "▱".repeat(10 - filledSegments);

  return {
    points_into_subrank: pointsInto,
    points_to_next_subrank: pointsToNext,
    next_subrank_cost: cost,
    progress_pct: pct, // NEW: e.g. 37
    progress_bar: progressBar, // NEW: e.g. "▰▰▰▱▱▱▱▱▱▱"
    is_percentile_tier: false,
    note: "Derived from Valve's published point thresholds (1000/subrank, 2000 crossing into a new rank) - reverse-engineered from patch notes, not returned directly by the API."
  };
}

// Merges the new /rank endpoint with the legacy /card rank fields.
//
// CONFIRMED live shape (as of Aug 2026, from an actual response):
//   { badge: 64, rank: 6, subrank: 4, last_match: {
//       match_id, start_time,
//       player_rank_initial_display_rank, player_rank_initial_flat_progress,
//       player_rank_final_flat_progress,      <- current season points total
//       player_rank_desired_progress_change,  <- points swing from that match
//       player_rank_initial_calibration_games,
//       player_rank_initial_demotion_protection_games,
//       player_rank_consumed_demotion_protection,
//       player_rank_initial_win_streak
//   }}
// `badge` is NOT points - it's just rank*10+subrank re-encoded (64 = 6*10+4),
// redundant with rank/subrank we already have. The real season score is
// nested under last_match.player_rank_final_flat_progress, which is a
// continuously-growing total (not a per-subrank 0-1000 meter) - rank/subrank
// are effectively derived FROM this number crossing tier thresholds. That
// makes it a perfect single sort key on its own, so it's used directly when
// present instead of the earlier synthetic rank*100000+subrank*10000 formula.
// There's no top-level "season" or "calibrated" field in the live payload,
// so those are still guessed for forward-compatibility but calibration is
// now determined the reliable way instead: per Valve's own wiki, rank 0
// (Obscurus) literally means "hasn't finished placement matches yet" - so
// calibration status is derived from rank itself, not a guessed flag.
function normalizeRankData(rankRaw, cardRaw) {
  const rankData = unwrapPayload(rankRaw);
  const cardData = unwrapPayload(cardRaw);
  const lastMatch = rankData?.last_match || null;

  let rank = pickField(rankData, ["rank", "ranked_rank", "tier"]);
  let subrank = pickField(rankData, ["subrank", "sub_rank", "ranked_subrank", "division"]);
  // Try top-level guesses first (other accounts / future API changes might
  // differ), then fall back to the confirmed nested location.
  let rankPoints = pickField(rankData, ["rank_points", "rankPoints", "points", "rp", "score", "current_points", "rank_progress", "progress", "elo", "mmr"]);
  if (rankPoints === undefined && lastMatch) {
    rankPoints = pickField(lastMatch, ["player_rank_final_flat_progress"]);
  }
  const season = pickField(rankData, ["season", "season_id", "season_number"]);
  const leaderboardRank = pickField(rankData, ["leaderboard_rank", "global_rank", "position"]);

  // Bonus context from the most recent match, when available - useful for a
  // Discord embed line like "+150 last match, 1-game win streak".
  const lastMatchDelta = lastMatch ? pickField(lastMatch, ["player_rank_desired_progress_change"]) : null;
  // FIX: desired_progress_change is what the match WOULD have awarded before
  // demotion protection. The points actually applied are final - initial
  // (e.g. a -300 loss absorbed by protection really moved you 0).
  const initialFlat = lastMatch ? lastMatch.player_rank_initial_flat_progress : null;
  const finalFlat = lastMatch ? lastMatch.player_rank_final_flat_progress : null;
  const appliedDelta = Number.isFinite(initialFlat) && Number.isFinite(finalFlat) ? finalFlat - initialFlat : (lastMatchDelta ?? null);
  // NOTE: the raw field here (player_rank_initial_win_streak) is the streak
  // BEFORE the last recorded match started, not after it ended - Deadlock's
  // API only provides a pre-match value (unlike flat_progress, which has
  // both an "initial" and "final" variant). Taken at face value, this shows
  // a stale streak count that doesn't reflect whether that last match was
  // actually won or lost - e.g. a real 3-win streak immediately followed by
  // a loss would still display "3" instead of correctly resetting to 0.
  const winStreakBeforeLastMatch = lastMatch ? (Number(pickField(lastMatch, ["player_rank_initial_win_streak"])) || 0) : null;
  const usedDemotionProtection = lastMatch ? pickField(lastMatch, ["player_rank_consumed_demotion_protection"]) : null;

  // NEW: the corrected, ACTUAL current streak - derived from whether the
  // last match won or lost points (lastMatchDelta), not just passed through
  // raw. A loss always breaks a win streak to 0; a win extends the pre-match
  // streak by one.
  let winStreak = winStreakBeforeLastMatch;
  if (lastMatchDelta !== undefined && lastMatchDelta !== null && winStreakBeforeLastMatch !== null) {
    if (lastMatchDelta < 0) {
      winStreak = 0; // last match was a loss - streak is broken
    } else if (lastMatchDelta > 0) {
      winStreak = winStreakBeforeLastMatch + 1; // last match was a win - streak extends
    }
  }

  let source = "rank_endpoint";
  rank = Number(rank);
  subrank = Number(subrank);

  if (!Number.isFinite(rank)) {
    // /rank had nothing usable - fall back to whatever /card still carries.
    rank = Number(cardData?.ranked_rank) || 0;
    subrank = Number(cardData?.ranked_subrank) || 0;
    rankPoints = rankPoints ?? (Number(cardData?.ranked_badge_level) || 0);
    source = "card_endpoint_fallback";
  }
  if (!Number.isFinite(subrank)) subrank = 0;

  const rankPointsNum = Number(rankPoints);
  const hasRankPoints = Number.isFinite(rankPointsNum);

  // Sort key: when we have the real flat-progress total, it alone is a
  // perfect monotonic sort key (rank/subrank are derived from it crossing
  // thresholds, so it already encodes tier+subrank+progress together).
  // Falls back to the old synthetic composite when flat-progress isn't
  // available (e.g. card-fallback, or a player with no last_match yet).
  const rankScore = hasRankPoints
  ? rankPointsNum
  : rank * 100000 + subrank * 10000;

  // NEW: calibration status derived from rank itself (Obscurus = rank 0 =
  // "hasn't finished placements", per deadlock.wiki) rather than a guessed
  // top-level field - the live payload confirmed there's no such field.
  const calibrated = rank > 0;

  // NEW: points into current subrank / points to next, computed only when
  // we have both a valid rank and a real points total (not the card-fallback
  // badge_level, which isn't on the same points scale).
  const subrankProgress = (source === "rank_endpoint" && hasRankPoints)
  ? computeSubrankProgress(rank, subrank, rankPointsNum)
  : null;

  return {
    ranked_rank: rank,
    ranked_subrank: subrank,
    rank_points: hasRankPoints ? rankPointsNum : null,
    rank_name: rank === 0 ? "Obscurus" : `${RANK_NAMES[rank] || "Unknown"} ${subrank}`,
    rank_image: RANK_BADGE_IMAGES[rank] || null,
    rank_score: rankScore,
    season: season ?? null,
    calibrated,
    calibration_status: calibrated ? "ranked" : "calibrating",
    leaderboard_rank: leaderboardRank ?? null,
    last_match_delta: appliedDelta, // points actually applied by the last ranked match
    last_match_desired_delta: lastMatchDelta ?? null, // before demotion protection
    last_ranked_match_id: lastMatch?.match_id != null ? String(lastMatch.match_id) : null,
    last_ranked_match_time: lastMatch?.start_time ?? null, // unix seconds
    win_streak: winStreak ?? null,
    win_streak_before_last_match: winStreakBeforeLastMatch ?? null, // NEW: raw pre-match value, kept for verification against in-game display
    used_demotion_protection: usedDemotionProtection ?? null,
    points_into_subrank: subrankProgress?.points_into_subrank ?? null,
    points_to_next_subrank: subrankProgress?.points_to_next_subrank ?? null,
    next_subrank_cost: subrankProgress?.next_subrank_cost ?? null,
    progress_pct: subrankProgress?.progress_pct ?? null, // NEW
    progress_bar: subrankProgress?.progress_bar ?? null, // NEW: e.g. "▰▰▰▱▱▱▱▱▱▱"
    is_percentile_tier: subrankProgress?.is_percentile_tier ?? false,
    source,
    raw: rankData
  };
}

// ============================================================
// NEW: RANK HISTORY (per-player snapshot log in KV)
// ============================================================
// Appends a rank snapshot to `rank_history:${id}` whenever the cron job
// force-refreshes /rank, but ONLY if it actually changed since the last
// snapshot - polling every 10 minutes would otherwise fill the history
// with hundreds of identical entries between actual rank changes. This is
// what powers rank-up detection / "climbed 2 subranks this week" stats.
const RANK_HISTORY_MAX_ENTRIES = 200;

async function appendRankHistorySnapshot(id, normalized, env) {
  const kvBinding = env.DEADLOCK_KV || env.KV;
  if (!kvBinding) return;
  const key = `rank_history:${id}`;

  let history = [];
  try {
    const existing = await kvBinding.get(key);
    if (existing) history = JSON.parse(existing);
    if (!Array.isArray(history)) history = [];
    history = history.filter(realRankSnap);
  } catch (e) { log("RANK HISTORY ERR", `read ${key}: ${e.message}`); }

  const last = history[history.length - 1];
  const changed = !last || last.rank !== normalized.ranked_rank || last.subrank !== normalized.ranked_subrank || last.rank_points !== normalized.rank_points;

  if (changed) {
    history.push({
      rank: normalized.ranked_rank,
      subrank: normalized.ranked_subrank,
      rank_points: normalized.rank_points,
      rank_name: normalized.rank_name,
      ts: Date.now()
    });
    if (history.length > RANK_HISTORY_MAX_ENTRIES) {
      history = history.slice(history.length - RANK_HISTORY_MAX_ENTRIES);
    }
    try {
      // Awaited - see the top-of-file FIX note on why fire-and-forget KV
      // writes inside a cron job silently get dropped.
      await kvBinding.put(key, JSON.stringify(history));
    } catch (e) { log("RANK HISTORY ERR", `write ${key}: ${e.message}`); }
  }

  return history;
}

// NEW: shared rank sort-score formula, matching normalizeRankData's more
// robust approach - prefer the real cumulative rank_points directly when
// present (it alone is already a perfect monotonic sort key, since
// rank/subrank are DERIVED from it crossing thresholds), only falling back
// to the synthetic rank*100000+subrank*10000 composite when rank_points
// isn't available (e.g. an old rank_history snapshot recorded before the
// live /rank endpoint was wired in). Three call sites (computeRankTrend,
// updateSeasonPeak, buildWeeklyMovementLeaderboard) used to each hand-roll
// a slightly different version of this - one added rank_points ON TOP of
// the composite instead of preferring it alone, which works today (rank
// tiers only span ~7000 points each, so it doesn't currently break
// ordering) but is a needless landmine if a future season's point
// thresholds ever change. Centralizing it means there's one formula to
// trust instead of three that can quietly drift apart.
function computeRankSortScore(rank, subrank, rankPoints) {
  return Number.isFinite(rankPoints)
  ? rankPoints
  : (rank || 0) * 100000 + (subrank || 0) * 10000;
}

// Builds a simple up/down/same trend from the two most recent snapshots,
// for a Discord embed to show an arrow next to a player's rank. Also builds
// a ready-to-post emoji + sentence so a BotGhost rank-up/derank alert can
// just check `direction` and drop `text` straight into a message - no
// string-building needed on the BotGhost side.
function computeRankTrend(history) {
  if (!Array.isArray(history) || history.length < 2) return null;
  const curr = history[history.length - 1];
  const prev = history[history.length - 2];
  const currScore = computeRankSortScore(curr.rank, curr.subrank, curr.rank_points);
  const prevScore = computeRankSortScore(prev.rank, prev.subrank, prev.rank_points);
  const direction = currScore > prevScore ? "up" : currScore < prevScore ? "down" : "same";

  const emoji = direction === "up" ? "📈" : direction === "down" ? "📉" : "➖";
  const text = direction === "up"
  ? `climbed from ${prev.rank_name} to ${curr.rank_name}`
  : direction === "down"
  ? `dropped from ${prev.rank_name} to ${curr.rank_name}`
  : `holding steady at ${curr.rank_name}`;

  return {
    direction,
    from: prev.rank_name,
    to: curr.rank_name,
    since: prev.ts,
    emoji, // NEW: "📈" / "📉" / "➖"
    text,  // NEW: e.g. "climbed from Ritualist 3 to Ritualist 4"
    changed: direction !== "same" // NEW: convenience bool for a simple IF check
  };
}

// ============================================================
// NEW: SEASON PEAK (highest rank reached this season, per player)
// ============================================================
// Beta Season 1 only preserves each player's HIGHEST rank of the season
// (per Valve's own patch notes), and everything resets on Oct 7, 2026.
// This tracks that locally so it survives derank/decay between now and
// then. Like rank history, this only ever gets checked/updated by the
// cron job's forced /rank refresh - on-demand player lookups just read it.
async function updateSeasonPeak(id, normalized, env) {
  const kvBinding = env.DEADLOCK_KV || env.KV;
  if (!kvBinding) return null;
  const key = `season_peak:${id}`;

  let peak = null;
  try {
    const existing = await kvBinding.get(key);
    if (existing) peak = JSON.parse(existing);
  } catch (e) { log("SEASON PEAK ERR", `read ${key}: ${e.message}`); }

  const newScore = computeRankSortScore(normalized.ranked_rank, normalized.ranked_subrank, normalized.rank_points);
  const peakScore = peak ? computeRankSortScore(peak.rank, peak.subrank, peak.rank_points) : -1;

  if (newScore > peakScore) {
    peak = {
      rank: normalized.ranked_rank,
      subrank: normalized.ranked_subrank,
      rank_points: normalized.rank_points,
      rank_name: normalized.rank_name,
      ts: Date.now()
    };
    try {
      await kvBinding.put(key, JSON.stringify(peak));
    } catch (e) { log("SEASON PEAK ERR", `write ${key}: ${e.message}`); }
  }

  return peak;
}

// ============================================================
// NEW: PERSONAL RECORD ALERTS (detect a new all-time single-game best)
// ============================================================
// Deadlock's own API already tracks each player's all-time single-game
// bests via account_stats.records (most_kills, most_obj_damage,
// most_healing, most_net_worth, most_assists, most_damage) - that part
// isn't new. What's missing is knowing the MOMENT one of those changes, so
// a Discord alert can fire. Same dedup-on-change pattern as rank_history:
// only snapshot when something actually changed, not every cron tick.
const PERSONAL_RECORDS_MAX_ENTRIES = 60;

async function appendPersonalRecordSnapshot(id, records, env) {
  const kvBinding = env.DEADLOCK_KV || env.KV;
  if (!kvBinding) return;
  const key = `personal_records_history:v2:${id}`; // v2: records now = true single-match peaks from match history

  let history = [];
  try {
    const existing = await kvBinding.get(key);
    if (existing) history = JSON.parse(existing);
    if (!Array.isArray(history)) history = [];
  } catch (e) { log("PERSONAL RECORDS ERR", `read ${key}: ${e.message}`); }

  const last = history[history.length - 1];
  const fields = ["most_kills", "most_obj_damage", "most_healing", "most_net_worth", "most_assists", "most_damage"];
  const changed = !last || fields.some(f => (records[f] ?? 0) !== (last[f] ?? 0));

  if (changed) {
    history.push({ ts: Date.now(), ...Object.fromEntries(fields.map(f => [f, records[f] ?? 0])) });
    if (history.length > PERSONAL_RECORDS_MAX_ENTRIES) {
      history = history.slice(history.length - PERSONAL_RECORDS_MAX_ENTRIES);
    }
    try {
      await kvBinding.put(key, JSON.stringify(history));
    } catch (e) { log("PERSONAL RECORDS ERR", `write ${key}: ${e.message}`); }
  }

  return history;
}

// Compares the two most recent snapshots and returns exactly which
// record(s) got broken, with a ready-to-post emoji + sentence per broken
// stat - same "no string-building needed in BotGhost" approach as
// computeRankTrend. Only reports INCREASES (records can't decrease).
const RECORD_LABELS = {
  most_kills: "Most Kills",
  most_obj_damage: "Most Objective Damage",
  most_healing: "Most Healing",
  most_net_worth: "Most Net Worth",
  most_assists: "Most Assists",
  most_damage: "Most Hero Damage"
};

function computePersonalRecordTrend(history) {
  if (!Array.isArray(history) || history.length < 2) return { changed: false, broken_records: [] };
  const curr = history[history.length - 1];
  const prev = history[history.length - 2];

  const broken = [];
  for (const field of Object.keys(RECORD_LABELS)) {
    const oldVal = prev[field] ?? 0;
    const newVal = curr[field] ?? 0;
    if (newVal > oldVal) {
      broken.push({
        stat: field,
        label: RECORD_LABELS[field],
        old_value: oldVal,
        new_value: newVal,
        text: `New personal best: ${RECORD_LABELS[field]} - ${newVal} (previous: ${oldVal})`
      });
    }
  }

  return {
    changed: broken.length > 0,
    broken_records: broken,
    // Convenience single-line summary for the most common case (exactly one
    // record broken) - if multiple broke at once, this is just the first.
    emoji: broken.length > 0 ? "🏆" : "➖",
    text: broken.length > 0 ? broken[0].text : null
  };
}

// ============================================================
// WEEKLY WINDOWS (computed directly - no checkpoint snapshots)
// ============================================================
// The old system snapshotted /account-stats every Friday and diffed against
// last week's snapshot - which broke when /account-stats was removed, and
// needed two Fridays of data before showing anything. hero-stats accepts a
// start/end timestamp, so the exact Friday-to-Friday numbers are now ONE
// upstream call, correct the moment the week closes, and re-computable.
const WEEKLY_CHECKPOINT_DAY_UTC = 5;  // 0=Sunday, 5=Friday
const WEEKLY_CHECKPOINT_HOUR_UTC = 8; // 8am UTC = 11am Saudi Arabia (UTC+3, no DST)
const WEEK_S = 7 * 24 * 60 * 60;

function rankNameAt(history, tsMs) {
  let found = null;
  for (const h of history) { if (h.ts <= tsMs) found = h; else break; }
  return found;
}

// Builds per-player window deltas, keeping the exact field names the
// weekly_recap / weekly_stats templates already use.
async function buildWindowBoard(env, ctx, startS, endS, ttlMs) {
  const kvBinding = env.DEADLOCK_KV || env.KV;
  const offR = await offRows(env, ctx).catch(() => ({}));
  const [{ totals: whole, error }, histories, rankHistories] = await Promise.all([
    getSquadWindowTotals(env, ctx, startS, endS, ttlMs),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false))),
    Promise.all(squadIds.map(async id => {
      if (!kvBinding) return [];
      try { const raw = await kvBinding.get(`rank_history:${id}`); const h = raw ? JSON.parse(raw) : []; return Array.isArray(h) ? h.filter(realRankSnap) : []; }
      catch (e) { return []; }
    }))
  ]);
  const endBound = endS ?? Math.floor(Date.now() / 1000), totals = lessRows(whole, offR, startS, endBound);

  const board = squadIds.map((id, idx) => {
    const base = { account_id: id, nickname: SQUAD_MAP[id], mention: discordMention(id), photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL };
    if (!totals) return { ...base, has_data: false, error_code: error };
    const t = totals[id] ?? emptyAccountTotals();

    // Ranked points come from each ranked match's own ranked_delta. They're Valve's: a game off the books moved the rank all the same
    let rankDelta = 0, rankedGames = 0;
    for (const m of extractMatchList(histories[idx].data)) {
      const st = num(m.start_time);
      if (st < startS || st >= endBound || !isRankedMatch(m)) continue;
      rankedGames++;
      if (Number.isFinite(m.ranked_delta)) rankDelta += m.ranked_delta;
    }
    const rh = rankHistories[idx];
    const before = rankNameAt(rh, startS * 1000) ?? rh[0] ?? null;
    const after = rankNameAt(rh, endBound * 1000) ?? before;

    return {
      ...base,
      has_data: true,
      previous_checkpoint_ts: startS * 1000,
      current_checkpoint_ts: endBound * 1000,
      kills_delta: t.kills,
      deaths_delta: t.deaths,
      assists_delta: t.assists,
      hero_damage_delta: t.hero_damage,
      obj_damage_delta: t.obj_damage,
      healing_delta: null,   // not exposed by the API anymore
      commends_delta: null,  // not exposed by the API anymore
      souls_delta: t.souls_collected,
      wins_delta: t.games_won,
      matches_delta: t.matches_played,
      mvp_delta: t.mvp_count,
      rank_points_delta: rankDelta,
      ranked_games: rankedGames,
      previous_rank_name: before?.rank_name ?? null,
      current_rank_name: after?.rank_name ?? null
    };
  });

  board.sort((a, b) => (b.kills_delta ?? -Infinity) - (a.kills_delta ?? -Infinity));
  board.forEach((member, i) => member.position = i + 1);
  return board;
}

// The last COMPLETED Friday-to-Friday week (what the Friday recap posts).
async function buildWeeklyRecapLeaderboard(env, ctx) {
  const end = getLastFridayCheckpointSeconds();
  return buildWindowBoard(env, ctx, end - WEEK_S, end, CONFIG.TTL.WEEK_STATS);
}

// ============================================================
// NEW: SQUAD CARRY LEADERBOARD ("who carried the squad this week")
// ============================================================
// Different from every other leaderboard here - this cross-references ALL
// squad members' match histories against each other to find matches where
// 2+ of you actually queued together, then figures out who had the best
// individual performance in each of those shared games. Whoever "won" the
// most shared games this week (highest carry score, AND the match was
// actually a victory - you can't carry a loss) gets crowned Squad Carry.
//
// Reuses each player's already-cached `history:${id}` KV entry (same data
// match_history/eligibility already pull from) - no extra upstream API
// calls beyond what the cron already fetches every run.
// FIX: was a ROLLING 7-day window (Date.now() - 7 days), which drifts
// depending on what day/time it's queried - Tuesday's version would show
// Tuesday-to-Tuesday, not Friday-to-Friday, inconsistent with the
// checkpoint-based sections (weekly_recap/weekly_awards) which ARE exactly
// anchored to Friday 1pm. This computes the most recent PAST Friday 1pm UTC
// as a fixed cutoff instead, so squad_carry/weekly_moments always align to
// the same week boundary as everything else, no matter what day it's read.
function getLastFridayCheckpointSeconds() {
  const now = new Date();
  const nowDay = now.getUTCDay();   // 0=Sun ... 5=Fri ... 6=Sat
  const nowHour = now.getUTCHours();

  let daysSinceFriday = (nowDay - WEEKLY_CHECKPOINT_DAY_UTC + 7) % 7;
  // If it's Friday but before the 1pm checkpoint hour, the "current" week
  // hasn't started yet - fall back to LAST week's Friday instead.
  if (daysSinceFriday === 0 && nowHour < WEEKLY_CHECKPOINT_HOUR_UTC) {
    daysSinceFriday = 7;
  }

  const checkpoint = new Date(Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysSinceFriday,
                                       WEEKLY_CHECKPOINT_HOUR_UTC, 0, 0, 0
  ));
  return Math.floor(checkpoint.getTime() / 1000); // seconds, to match match start_time's unit
}

// ============================================================
// NEW: ALL-TIME SINGLE-MATCH RECORD LEADERBOARD (generic)
// ============================================================
// account_stats.records.most_kills was assumed to mean "highest kills in
// one match" but that was never confirmed against real docs and turned out
// to be wrong (per direct correction: it appears to count something else
// entirely, like how many games a player led in kills, not the peak value
// itself). This computes the real thing directly: scans a player's full
// available match history (same cached data as everything else, zero extra
// API calls) with NO time window - unlike Bloodbath in weekly_moments,
// which is deliberately scoped to just the last 7 days, this is the
// lifetime best. Generic over which raw match field to track (kills,
// assists, etc.) so Kill Record and Assist Record share one implementation.
//
// CAVEAT: same limitation as ranked_eligibility - this can only see
// whatever /match-history actually returns, which may not be a player's
// full literal lifetime history (see the elyas Haze investigation). So
// this is "highest [stat] across whatever matches we have visibility
// into," not a 100% guaranteed lifetime peak - but it's the best available
// without real per-match Valve data, and uses the exact same data source as
// every other match-history-based feature already in use.
async function buildSingleMatchRecordLeaderboard(env, ctx, rawField, resultKey) {
  const off = await offGames(env);
  const historyResults = await Promise.all(
    squadIds.map(id => getEndpointData(
      `history:${id}`,
      `https://api.deadlock-api.com/v1/players/${id}/match-history`,
      CONFIG.TTL.HISTORY, env, ctx, false
    ))
  );

  const board = squadIds.map((id, idx) => {
    const raw = historyResults[idx].data;
    const matches = counted(raw, off);

    let best = null;
    for (const m of matches) {
      if (isStreetBrawlMatch(m)) continue; // same rule as every other single-game record
      const value = m[rawField] ?? 0, at = num(m.start_time);
      const won = m.match_result === m.player_team;
      // the same number twice: the first time it happened is the record
      if (!best || value > best.value || (value === best.value && at < best.at)) {
        best = {
          value, at,
          hero: HERO_DICTIONARY[m.hero_id] || `Unknown (${m.hero_id})`,
                             hero_id: m.hero_id,
                             hero_icon: (won ? heroArt(m.hero_id, "won") : heroArt(m.hero_id, "lost")) || null, // NEW: picks won/lost art automatically based on this record match's outcome
                             match_id: String(m.match_id),
                             outcome: won ? "Victory" : "Defeat"
        };
      }
    }

    return {
      account_id: id,
      nickname: SQUAD_MAP[id],
      mention: discordMention(id),
                             photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
                             has_data: best !== null,
                             [resultKey]: best?.value ?? 0, // e.g. "best_kills" or "best_assists" - dynamic key name
                             hero: best?.hero ?? null,
                             hero_id: best?.hero_id ?? null,
                             hero_icon: best?.hero_icon ?? null, // NEW
                             match_id: best?.match_id ?? null,
                             outcome: best?.outcome ?? null,
                             reached_at: best?.at ?? null, // when that game started: ties go to whoever got there first
                             matches_scanned: matches.length
    };
  });

  board.sort((a, b) => b[resultKey] - a[resultKey] || (a.reached_at || Infinity) - (b.reached_at || Infinity));
  board.forEach((member, idx) => member.position = idx + 1);
  return board;
}

function buildKillRecordLeaderboard(env, ctx) {
  return buildSingleMatchRecordLeaderboard(env, ctx, "player_kills", "best_kills");
}

function buildAssistRecordLeaderboard(env, ctx) {
  return buildSingleMatchRecordLeaderboard(env, ctx, "player_assists", "best_assists");
}

// The saved copy of a record board; one saved before dates were kept is worked out again from the match lists.
async function recordBoard(board, env, ctx) {
  const d = (await getCachedLeaderboard(board, env, ctx)) || [];
  if (d.length && d.every(r => !r.has_data || r.reached_at)) return d;
  const f = await (board === "kill_record" ? buildKillRecordLeaderboard : buildAssistRecordLeaderboard)(env, ctx).catch(() => null);
  return f?.some(r => r.has_data) ? f : d;
}
// Lifetime numbers are ranked by most kills in one game, so equal players keep the kill record's order.
async function statsBoardInOrder(env, ctx) {
  const [d, kr] = await Promise.all([getCachedLeaderboard("stats", env, ctx), recordBoard("kill_record", env, ctx).catch(() => [])]);
  const place = id => { const i = kr.findIndex(r => r.account_id === id); return i < 0 ? 99 : i; }, val = r => r.metrics?.records?.most_kills ?? 0;
  return (d || []).slice().sort((a, b) => val(b) - val(a) || place(a.account_id) - place(b.account_id));
}

// Badges 2.0 points ("reputation"): rarer badges count for more.
const BADGE_POINTS = { legendary: 50, rare: 15, uncommon: 5, common: 1 };
async function buildBadgesLeaderboard(env, ctx) {
  const idx = await medalIndex(env, ctx);
  const board = squadIds.map(id => {
    const mine = idx?.firsts?.[id] || {};
    const owned = BADGES_V2.filter(b => mine[b.id]);
    const counts = Object.fromEntries(TIER_ORDER.map(t => [t, owned.filter(b => b.tier === t).length]));
    const points = owned.reduce((a, b) => a + BADGE_POINTS[b.tier], 0);
    return {
      account_id: id, nickname: SQUAD_MAP[id], mention: discordMention(id), emote: squadIdentityEmoji(id),
      photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
      badge_count: owned.length, total_possible: BADGES_V2.length, tier_counts: counts, points,
      tier_counts_line: TIER_ORDER.map(t => `${BADGE_TIERS[t].emoji} ${counts[t]}`).join(" "),
      badges: owned.map(b => ({ id: b.id, name: b.name, emoji: b.emoji, tier: b.tier, times: mine[b.id][1] }))
    };
  });
  board.sort((a, b) => b.points - a.points || b.badge_count - a.badge_count);
  board.forEach((m, i) => { m.position = i + 1; m.line = `${i + 1}. ${m.emote} **${m.nickname}** — ${m.points} pts · ${m.tier_counts_line}`; });
  return board;
}

// NEW: Badge DIRECTORY - the same underlying badge data, but organized by
// ACHIEVEMENT instead of by player. For each of the 18 badges: description,
// which squad members have earned it (could be none, one, or several), and
// a ready-to-post comma-joined mention string so a "here's every
// achievement and who's got it" message doesn't need per-badge-per-player
// loops in BotGhost - just reference each badge's holders_text directly.

// ============================================================
// NEW: SQUAD CHEMISTRY (Optimal Lineup Finder + Hero-Combo Synergy)
// ============================================================
// Both need ALL-TIME cross-referencing of shared squad matches (unlike
// squad_carry/weekly_moments, which deliberately scope to the last week).
// Reuses the same cached match-history data everything else already pulls
// - zero extra API calls.
async function fetchAllTimeSharedMatches(env, ctx) {
  const off = await offGames(env);
  const historyResults = await Promise.all(
    squadIds.map(id => getEndpointData(
      `history:${id}`,
      `https://api.deadlock-api.com/v1/players/${id}/match-history`,
      CONFIG.TTL.HISTORY, env, ctx, false
    ))
  );

  const matchRecords = {}; // match_id -> { participants: [{nickname, account_id, hero_id, hero, won}] }
  squadIds.forEach((id, idx) => {
    const raw = historyResults[idx].data;
    const matches = counted(raw, off);
    const nickname = SQUAD_MAP[id];
    for (const m of matches) {
      // custom lobbies aren't on record, and a game Valve didn't score is neither a win nor a loss
      if (!onRecordMatch(m) || notScored(m.player_match_outcome)) continue;
      const matchId = m.match_id;
      if (!matchRecords[matchId]) matchRecords[matchId] = { participants: [] };
      matchRecords[matchId].participants.push({
        nickname, account_id: id, hero_id: m.hero_id,
        hero: HERO_DICTIONARY[m.hero_id] || `Unknown (${m.hero_id})`,
                                              won: m.match_result === m.player_team
      });
    }
  });

  return matchRecords;
}

// Generates all combinations of `size` items from an array.
function getCombinations(arr, size) {
  if (size > arr.length) return [];
  if (size === arr.length) return [arr];
  if (size === 1) return arr.map(x => [x]);
  const combos = [];
  for (let i = 0; i <= arr.length - size; i++) {
    const tailCombos = getCombinations(arr.slice(i + 1), size - 1);
    for (const tc of tailCombos) combos.push([arr[i], ...tc]);
  }
  return combos;
}

const LINEUP_MIN_GAMES = 3; // filters out noise from a single lucky/unlucky game together

// Optimal Lineup Finder: for every distinct group of 3, 4, 5, or 6 squad
// members who've played together, tracks games/wins as a group. Win/loss
// for the group is taken from the first participant (squad-mates in a
// shared match are virtually always on the same team, same assumption used
// throughout squad_carry/weekly_moments).
// Every game two or more of the squad played on the same team, small enough for the site to filter
// any way it likes (lineups, duos, hero pairs; by mode, time, who). Built from the same match
// histories as the lineup/pair leaderboards, kept in memory for 10 minutes.
// games: [start, mode (1 ranked, 0 unranked, 2 other, 3 street brawl), won (1/0), [squad index...], [hero id...], match_id]
async function buildTogetherData(env, ctx) {
  const off = await offGames(env), key = `site:together:v2:${off.key}`, hit = memoryCache.get(key);
  if (hit && hit.at > Date.now() - 600000) return hit.data;
  const hist = await Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, `https://api.deadlock-api.com/v1/players/${id}/match-history`, CONFIG.TTL.HISTORY, env, ctx, false).catch(() => ({ data: null }))));
  const byMatch = new Map();
  squadIds.forEach((id, i) => {
    for (const m of counted(hist[i]?.data, off)) {
      if (notScored(m.player_match_outcome)) continue;   // forgiven: neither a win nor a loss together
      const k = `${m.match_id}:${m.player_team}`;
      let e = byMatch.get(k);
      if (!e) byMatch.set(k, e = { id: num(m.match_id), s: num(m.start_time), won: m.match_result === m.player_team ? 1 : 0,
        mode: isStreetBrawlMatch(m) ? 3 : (m.match_mode === 4 || m.match_mode === 8) ? 1 : m.match_mode === 1 ? 0 : 2, who: [], heroes: [] });
      e.who.push(i); e.heroes.push(num(m.hero_id));
    }
  });
  const games = [...byMatch.values()].filter(e => e.who.length >= 2).sort((a, b) => b.s - a.s)
    .map(e => { const o = e.who.map((w, j) => [w, e.heroes[j]]).sort((x, y) => x[0] - y[0]); return [e.s, e.mode, e.won, o.map(x => x[0]), o.map(x => x[1]), e.id]; });
  const heroes = {};
  for (const g of games) for (const h of g[4]) if (!heroes[h]) heroes[h] = [heroName(h), heroArt(h, "card")];
  const data = { squad: squadIds.map(id => ({ name: SQUAD_MAP[id], photo: SQUAD_PHOTOS[id] || null })), heroes, games };
  memoryCache.set(key, { at: Date.now(), data });
  return data;
}

async function buildLineupLeaderboard(env, ctx) {
  const matchRecords = await fetchAllTimeSharedMatches(env, ctx);
  const lineupStats = {}; // "name1|name2|name3" -> {members, size, games, wins}

  for (const matchId in matchRecords) {
    const participants = matchRecords[matchId].participants;
    if (participants.length < 3) continue; // Power Duo already covers pairs
    const won = participants[0].won;

    for (let size = 3; size <= Math.min(6, participants.length); size++) {
      const combos = getCombinations(participants.map(p => p.nickname), size);
      for (const combo of combos) {
        const sortedCombo = [...combo].sort();
        const key = sortedCombo.join("|");
        if (!lineupStats[key]) {
          lineupStats[key] = {
            members: sortedCombo,
            mentions: sortedCombo.map(n => discordMention(NICKNAME_TO_ACCOUNT_ID[n])),
            size,
            games: 0,
            wins: 0
          };
        }
        lineupStats[key].games++;
        if (won) lineupStats[key].wins++;
      }
    }
  }

  const board = Object.values(lineupStats)
  .filter(l => l.games >= LINEUP_MIN_GAMES)
  .map(l => ({ ...l, win_rate: Math.round((l.wins / l.games) * 100) }));

  board.sort((a, b) => b.win_rate - a.win_rate);
  board.forEach((lineup, idx) => lineup.position = idx + 1);
  return board;
}

const SYNERGY_MIN_GAMES = 3;

// Hero-Combo Synergy: for every pair of squad members who've played
// together, tracks win rate for the SPECIFIC hero pairing they used most
// (e.g. "sama's Haze + teacup's Dynamo"), not generic meta pairings.
// NEW: extracted so both the full leaderboard AND the filtered
// player+hero lookup can share the same combo-tallying logic.
function buildComboStats(matchRecords) {
  const comboStats = {}; // "nameA:heroA|nameB:heroB" -> {...}

  for (const matchId in matchRecords) {
    const participants = matchRecords[matchId].participants;
    if (participants.length < 2) continue;
    const won = participants[0].won;

    for (let i = 0; i < participants.length; i++) {
      for (let j = i + 1; j < participants.length; j++) {
        const pair = [participants[i], participants[j]].sort((a, b) => a.nickname.localeCompare(b.nickname));
        const key = pair.map(p => `${p.nickname}:${p.hero}`).join("|");
        if (!comboStats[key]) {
          comboStats[key] = {
            players: pair.map(p => ({ nickname: p.nickname, mention: discordMention(p.account_id), account_id: p.account_id, hero: p.hero, hero_id: p.hero_id })), // NEW: account_id added for filtering
            games: 0,
            wins: 0
          };
        }
        comboStats[key].games++;
        if (won) comboStats[key].wins++;
      }
    }
  }

  return comboStats;
}

async function buildHeroSynergyLeaderboard(env, ctx) {
  const matchRecords = await fetchAllTimeSharedMatches(env, ctx);
  const comboStats = buildComboStats(matchRecords);

  const board = Object.values(comboStats)
  .filter(c => c.games >= SYNERGY_MIN_GAMES)
  .map(c => ({ ...c, win_rate: Math.round((c.wins / c.games) * 100) }));

  board.sort((a, b) => b.win_rate - a.win_rate);
  board.forEach((combo, idx) => combo.position = idx + 1);
  return board;
}

// ============================================================
// NEW: PLAYER+HERO SYNERGY LOOKUP (interactive, not a cron-compiled leaderboard)
// ============================================================
// Given a specific player playing a specific hero, finds their best
// synergy partners (which teammate + which hero) sorted by win rate.
// Computed LIVE on request rather than cached/compiled every cron cycle -
// there could be up to squadSize x heroCount unique combos, too many to
// precompile affordably, but this reuses the same cached match-history
// data everything else does, so it's still cheap per-request.
const SYNERGY_LOOKUP_MIN_GAMES = 5; // only show a pairing once you've actually got a sample size worth trusting

async function findTopSynergiesForPlayerHero(env, ctx, playerId, heroId) {
  const matchRecords = await fetchAllTimeSharedMatches(env, ctx);
  const comboStats = buildComboStats(matchRecords);

  const matches = Object.values(comboStats).filter(c =>
  c.players.some(p => p.account_id === playerId && p.hero_id === heroId)
  );

  const results = matches
  .filter(c => c.games >= SYNERGY_LOOKUP_MIN_GAMES)
  .map(c => {
    const you = c.players.find(p => p.account_id === playerId && p.hero_id === heroId);
    const partner = c.players.find(p => !(p.account_id === playerId && p.hero_id === heroId));
    const winRate = Math.round((c.wins / c.games) * 100);
    const yourHeroEmoji = heroEmojiTag(you.hero_id);
    const partnerHeroEmoji = heroEmojiTag(partner.hero_id);
    return {
      partner_nickname: partner.nickname,
      partner_mention: partner.mention, // kept for anyone who still wants an @mention option
      partner_hero: partner.hero,
      partner_hero_id: partner.hero_id,
      partner_hero_emoji: partnerHeroEmoji, // NEW
      your_hero: you.hero,
      your_hero_id: you.hero_id, // NEW: so a template can render your own hero's emoji too
      your_hero_emoji: yourHeroEmoji, // NEW
      games: c.games,
      wins: c.wins,
      win_rate: winRate,
      // NEW: one ready-to-drop-in line, no BotGhost-side string building or
      // hero->emoji lookup table needed - e.g.
      // "<:dl_pocket:...> x <:dl_venator:...> (SamaBv) — 75% win rate (12g)"
      display_line: `${yourHeroEmoji} x ${partnerHeroEmoji} (${partner.nickname}) — ${winRate}% win rate (${c.games} games)`
    };
  });

  results.sort((a, b) => b.win_rate - a.win_rate);
  results.forEach((r, idx) => r.position = idx + 1);
  return results;
}

async function buildSquadCarryLeaderboard(env, ctx) {
  const off = await offGames(env);
  const historyResults = await Promise.all(
    squadIds.map(id => getEndpointData(
      `history:${id}`,
      `https://api.deadlock-api.com/v1/players/${id}/match-history`,
      CONFIG.TTL.HISTORY, env, ctx, false
    ))
  );

  // start_time in the raw match payload is unix SECONDS (confirmed from a
  // real match: 1785963148 - too small to be milliseconds for 2026 dates).
  // FIX: was Date.now() - 7 days (a rolling window) - now anchored to the
  // exact last Friday 1pm UTC checkpoint, matching weekly_recap/weekly_awards.
  const cutoffSeconds = getLastFridayCheckpointSeconds();

  // Group every squad member's recent matches by match_id, so matches with
  // 2+ squad participants can be found.
  const matchMap = {};
  squadIds.forEach((id, idx) => {
    const raw = historyResults[idx].data;
    const matches = counted(raw, off);
    for (const m of matches) {
      if ((m.start_time ?? 0) < cutoffSeconds) continue;
      const matchId = m.match_id;
      if (!matchMap[matchId]) matchMap[matchId] = [];
      matchMap[matchId].push({
        account_id: id,
        nickname: SQUAD_MAP[id],
        kills: m.player_kills ?? 0,
        assists: m.player_assists ?? 0,
        hero_id: m.hero_id,
        won: m.match_result === m.player_team
      });
    }
  });

  const carryCounts = {};
  squadIds.forEach(id => { carryCounts[SQUAD_MAP[id]] = 0; });
  let sharedMatchesFound = 0;
  let sharedMatchesWon = 0;

  for (const matchId in matchMap) {
    const participants = matchMap[matchId];
    if (participants.length < 2) continue; // solo queue, not a shared squad game
    sharedMatchesFound++;
    if (!participants[0].won) continue; // can't carry a loss - only wins count
    sharedMatchesWon++;

    // Carry score: kills weighted higher than assists (rewards closing out
    // fights, not just tagging along), same weighting as carry_of_the_week
    // above but 2x on kills specifically for this squad-context award.
    const scored = participants.map(p => ({ ...p, carryScore: p.kills * 2 + p.assists }));
    scored.sort((a, b) => b.carryScore - a.carryScore);
    const winner = scored[0];
    carryCounts[winner.nickname] = (carryCounts[winner.nickname] || 0) + 1;
  }

  const board = squadIds.map(id => ({
    account_id: id,
    nickname: SQUAD_MAP[id],
    mention: discordMention(id),
                                    photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
                                    carries: carryCounts[SQUAD_MAP[id]] || 0,
                                    shared_matches_found: sharedMatchesFound, // same for every entry - total shared squad games this week, for context
                                    shared_matches_won: sharedMatchesWon      // same for every entry - how many of those were victories (carry-eligible)
  }));

  board.sort((a, b) => b.carries - a.carries);
  board.forEach((member, idx) => member.position = idx + 1);
  return board;
}

// ============================================================
// NEW: WEEKLY MOMENTS ("best single game this week" categories)
// ============================================================
// Different flavor from every other award so far - these are PEAK
// single-match highlights, not cumulative weekly totals. "Remember that
// one game where..." energy instead of "who ground the most this week."
// Reuses the exact same cached match-history data squad_carry already
// fetches (same `history:${id}` KV keys, same cron cycle) - zero additional
// upstream API calls, so no rate-limit risk from adding this.
//
// SAFETY: every category defaults to `null` if there's no valid data for
// it (nobody played, nobody won a game, etc.) rather than returning a
// partial/broken object - a Discord template referencing a null field just
// shows blank/skips, which is much safer than "undefined" leaking into a
// live message. Wrapped in try/catch as a whole so one unexpected data
// shape can't take down the entire leaderboard compile.
async function buildWeeklyMomentsLeaderboard(env, ctx) {
  const off = await offGames(env);
  try {
    const historyResults = await Promise.all(
      squadIds.map(id => getEndpointData(
        `history:${id}`,
        `https://api.deadlock-api.com/v1/players/${id}/match-history`,
        CONFIG.TTL.HISTORY, env, ctx, false
      ))
    );

    const cutoffSeconds = getLastFridayCheckpointSeconds();

    let bloodbath = null; // stays individual - kills is a personal stat, not a match-level fact
    const oneTrickCandidates = [];
    const explorerCandidates = [];
    const pairWinCounts = {};
    const perPlayerGames = {}; // NEW: account_id -> [{kills,deaths,assists,net_worth,won,ts,hero,match_id}] this week, powers int_of_week/coin_flip/stat_padder/time_of_day

    // FIX: matchRecords is now keyed by match_id and tracks the FULL list of
    // squad participants per match (not just Power Duo pairs like before).
    // Marathon/Speedrun are MATCH-level facts (duration is identical for
    // everyone in that game) - previously this only credited whichever
    // squad member's individual history entry got processed first in the
    // loop, silently leaving out any teammates who were in the exact same
    // game. Now every squad member present in the record-holding match gets
    // mentioned together.
    const matchRecords = {}; // match_id -> { duration_seconds, hero, hero_id, participants: [{nickname, account_id, won}] }

    squadIds.forEach((id, idx) => {
      const raw = historyResults[idx].data;
      const matches = counted(raw, off);
      const nickname = SQUAD_MAP[id];
      const photoUrl = SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL;
      const heroCounts = {};

      for (const m of matches) {
        if ((m.start_time ?? 0) < cutoffSeconds) continue;

        const kills = m.player_kills ?? 0;
        const won = m.match_result === m.player_team;
        const durationS = m.match_duration_s ?? 0;
        const heroId = m.hero_id;
        const heroName = HERO_DICTIONARY[heroId] || `Unknown (${heroId})`;
        const matchId = m.match_id;

        heroCounts[heroId] = (heroCounts[heroId] || 0) + 1;

        // Bloodbath: most kills in any single match this week - individual
        // stat, stays single-winner (two teammates having the exact same
        // kill count in the same match is a real tie, not a data gap).
        const at = m.start_time ?? 0;
        if (!bloodbath || kills > bloodbath.kills || (kills === bloodbath.kills && at < bloodbath.start_time)) {
          bloodbath = { start_time: at, nickname, mention: discordMention(id), photo_url: photoUrl, kills, hero: heroName, hero_id: heroId, match_id: String(matchId) };
        }

        // NEW: build the match-level record (duration/hero identical
        // regardless of which squad member's entry we're reading), and
        // append this player to that match's participant list.
        if (!matchRecords[matchId]) {
          matchRecords[matchId] = { duration_seconds: durationS, hero: heroName, hero_id: heroId, participants: [] };
        }
        matchRecords[matchId].participants.push({ nickname, account_id: id, won });

        // NEW: track this game for int_of_week/coin_flip/stat_padder/time_of_day
        if (!perPlayerGames[id]) perPlayerGames[id] = [];
        perPlayerGames[id].push({
          kills, deaths: m.player_deaths ?? 0, assists: m.player_assists ?? 0,
          net_worth: m.net_worth ?? 0, won, ts: m.start_time ?? 0,
          hero: heroName, match_id: String(matchId)
        });
      }

      const heroEntries = Object.entries(heroCounts);
      if (heroEntries.length > 0) {
        const [topHeroId, topCount] = heroEntries.sort((a, b) => b[1] - a[1])[0];
        oneTrickCandidates.push({ nickname, mention: discordMention(id), photo_url: photoUrl, hero: HERO_DICTIONARY[Number(topHeroId)] || `Unknown (${topHeroId})`, games: topCount });
        explorerCandidates.push({ nickname, mention: discordMention(id), photo_url: photoUrl, distinct_heroes: heroEntries.length });
      }
    });

    // NEW: helper - turns a match's participant list into mention data,
    // used by both Marathon and Speedrun below.
    const buildMentionGroup = (participants) => ({
      nickname: participants[0].nickname, // kept for backward-compat with existing templates using .mention as a single reference
      mention: discordMention(participants[0].account_id),
                                                 nicknames: participants.map(p => p.nickname), // NEW: full list
                                                 mentions: participants.map(p => discordMention(p.account_id)), // NEW: full list, use this for squad games
                                                 is_squad_game: participants.length > 1 // NEW: true if 2+ squad members were in this match
    });

    // Marathon: the single longest match this week, squad-wide. If it was a
    // shared squad game, ALL participants get mentioned via `.mentions`.
    let marathon = null;
    for (const matchId in matchRecords) {
      const rec = matchRecords[matchId];
      if (!marathon || rec.duration_seconds > marathon.duration_seconds) {
        const min = Math.floor(rec.duration_seconds / 60), sec = rec.duration_seconds % 60;
        marathon = {
          ...buildMentionGroup(rec.participants),
          duration_seconds: rec.duration_seconds,
          duration_formatted: `${min}:${String(sec).padStart(2, "0")}`,
          hero: rec.hero,
          match_id: String(matchId)
        };
      }
    }

    // Speedrun: fastest WON match this week, squad-wide. Only participants
    // who actually won count (guards the rare case where squad members
    // ended up on opposing teams in the same lobby) - only wins count, a
    // fast loss isn't a flex.
    let speedrun = null;
    for (const matchId in matchRecords) {
      const rec = matchRecords[matchId];
      const winners = rec.participants.filter(p => p.won);
      if (winners.length === 0) continue;
      if (!speedrun || rec.duration_seconds < speedrun.duration_seconds) {
        const min = Math.floor(rec.duration_seconds / 60), sec = rec.duration_seconds % 60;
        speedrun = {
          ...buildMentionGroup(winners),
          duration_seconds: rec.duration_seconds,
          duration_formatted: `${min}:${String(sec).padStart(2, "0")}`,
          hero: rec.hero,
          match_id: String(matchId)
        };
      }
    }

    // Power Duo: for every WON shared match, credit every pair of squad
    // members who won it together. Only wins count (same "can't carry a
    // loss" philosophy as squad_carry) - this rewards duo synergy, not
    // just queuing together regardless of outcome.
    for (const matchId in matchRecords) {
      const participants = matchRecords[matchId].participants;
      if (participants.length < 2 || !participants[0].won) continue;
      for (let i = 0; i < participants.length; i++) {
        for (let j = i + 1; j < participants.length; j++) {
          const pairKey = [participants[i].nickname, participants[j].nickname].sort().join("|");
          pairWinCounts[pairKey] = (pairWinCounts[pairKey] || 0) + 1;
        }
      }
    }

    const pairEntries = Object.entries(pairWinCounts);
    const powerDuo = pairEntries.length > 0
    ? (() => {
      const [key, count] = pairEntries.sort((a, b) => b[1] - a[1])[0];
      const [p1, p2] = key.split("|");
      return {
        pair: [p1, p2],
        mentions: [discordMention(NICKNAME_TO_ACCOUNT_ID[p1]), discordMention(NICKNAME_TO_ACCOUNT_ID[p2])],
       wins_together: count
      };
    })()
    : null;

    const oneTrick = oneTrickCandidates.length > 0
    ? oneTrickCandidates.sort((a, b) => b.games - a.games)[0]
    : null;

    const explorer = explorerCandidates.length > 0
    ? explorerCandidates.sort((a, b) => b.distinct_heroes - a.distinct_heroes)[0]
    : null;

    // NEW: Int of the Week - worst KDA game this week, individual stat like
    // Bloodbath. Requires 3+ deaths so a low-participation game (0/0/0)
    // doesn't get flagged as an "int" just for having a low ratio.
    let intOfWeek = null;
    for (const id of squadIds) {
      const games = perPlayerGames[id] || [];
      for (const g of games) {
        if (g.deaths < 3) continue;
        const kda = (g.kills + g.assists) / Math.max(1, g.deaths);
        if (!intOfWeek || kda < intOfWeek.kda_ratio) {
          intOfWeek = {
            nickname: SQUAD_MAP[id], mention: discordMention(id), photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
            kda_ratio: Math.round(kda * 100) / 100, kills: g.kills, deaths: g.deaths, assists: g.assists,
            hero: g.hero, match_id: g.match_id
          };
        }
      }
    }

    // NEW: Coin-Flip Award - highest kill-count variance across this week's
    // games. Needs 2+ games this week to compute meaningfully.
    const variance = (arr) => {
      if (arr.length < 2) return null;
      const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
      return arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length;
    };
    let coinFlip = null;
    for (const id of squadIds) {
      const games = perPlayerGames[id] || [];
      if (games.length < 2) continue;
      const v = variance(games.map(g => g.kills));
      if (v !== null && (!coinFlip || v > coinFlip.variance)) {
        coinFlip = {
          nickname: SQUAD_MAP[id], mention: discordMention(id), photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
          variance: Math.round(v * 10) / 10, games_played: games.length
        };
      }
    }

    // NEW: Stat-Padder Callout - PARTIAL implementation. The original idea
    // needed "high souls, low kills, low objective participation" but
    // per-match objective data doesn't exist in any raw match field we've
    // confirmed - only souls-to-kills ratio is computable. Flagged clearly
    // in the note so this isn't mistaken for the full original concept.
    let statPadder = null;
    for (const id of squadIds) {
      const games = perPlayerGames[id] || [];
      if (games.length === 0) continue;
      const totalNetWorth = games.reduce((a, g) => a + g.net_worth, 0);
      const totalKills = games.reduce((a, g) => a + g.kills, 0);
      const ratio = totalKills > 0 ? totalNetWorth / totalKills : totalNetWorth;
      if (!statPadder || ratio > statPadder.souls_per_kill) {
        statPadder = {
          nickname: SQUAD_MAP[id], mention: discordMention(id), photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
          souls_per_kill: Math.round(ratio), games_played: games.length,
          note: "Based on souls-to-kills ratio only - objective participation data isn't available from match-history, so this is a partial version of the original idea."
        };
      }
    }

    // NEW: Time-of-Day / Day-of-Week performance - EVERY squad member gets
    // an entry (not just a single winner), per your request to add this to
    // the weekly for everyone. Day bucketing uses UTC day boundaries from
    // start_time, which may not line up exactly with Saudi local day
    // boundaries near midnight - worth knowing if a game right at the day
    // edge looks misfiled.
    const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const timeOfDay = squadIds.map(id => {
      const games = perPlayerGames[id] || [];
      if (games.length === 0) {
        return { nickname: SQUAD_MAP[id], mention: discordMention(id), photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL, has_data: false, best_day: null, worst_day: null };
      }
      const byDay = {};
      for (const g of games) {
        const day = DAY_NAMES[new Date(g.ts * 1000).getUTCDay()];
        if (!byDay[day]) byDay[day] = { games: 0, wins: 0 };
        byDay[day].games++;
        if (g.won) byDay[day].wins++;
      }
      const dayEntries = Object.entries(byDay).map(([day, s]) => ({ day, games: s.games, wins: s.wins, win_rate: Math.round((s.wins / s.games) * 100) }));
      dayEntries.sort((a, b) => b.win_rate - a.win_rate);
      return {
        nickname: SQUAD_MAP[id], mention: discordMention(id), photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
                                   has_data: true,
                                   best_day: dayEntries[0] ?? null,
                                   worst_day: dayEntries[dayEntries.length - 1] ?? null,
                                   days_played: dayEntries.length
      };
    });

    return {
      bloodbath, marathon, speedrun, one_trick: oneTrick, explorer, power_duo: powerDuo,
      int_of_week: intOfWeek, coin_flip: coinFlip, stat_padder: statPadder, time_of_day: timeOfDay
    };
  } catch (e) {
    // Whole-function safety net - if anything above throws (unexpected
    // upstream shape, etc.), return all-null instead of failing the cron's
    // leaderboard compile step or serving a broken payload.
    log("WEEKLY MOMENTS ERR", e.message);
    return { bloodbath: null, marathon: null, speedrun: null, one_trick: null, explorer: null, power_duo: null, int_of_week: null, coin_flip: null, stat_padder: null, time_of_day: [] };
  }
}

// ============================================================
// NEW: WEEKLY AWARDS (fun highlight categories, not just a leaderboard)
// ============================================================
// weekly_recap_leaderboard above is ONE array sorted by kills_delta - so
// referencing .0 for "biggest climber" or "most commends" would actually
// just show the kills leader again, not the real winner of that category.
// This computes each award independently (its own sort), so every category
// can correctly have a different winner. Pure derived transform of data
// already fetched for weekly_recap_leaderboard - no extra KV reads.
// ============================================================
// NEW: WEAKNESS SPOTLIGHT (per-player, compares recent vs own lifetime norm)
// ============================================================
// Different from every squad leaderboard so far - this is personal, not
// competitive. Compares this week's per-game rate (from the same Friday
// checkpoint diff used elsewhere) against the player's own LIFETIME
// per-game average (from account_stats), and finds whichever stat has
// dropped the most relative to their own historical norm - not a
// comparison against anyone else.
const WEAKNESS_STAT_MAP = [
  { deltaField: "kills_delta", lifetimeField: "kills", label: "Kills" },
{ deltaField: "assists_delta", lifetimeField: "assists", label: "Assists" },
{ deltaField: "hero_damage_delta", lifetimeField: "hero_damage", label: "Hero Damage" },
{ deltaField: "obj_damage_delta", lifetimeField: "obj_damage", label: "Objective Damage" },
{ deltaField: "souls_delta", lifetimeField: "souls_collected", label: "Souls Collected" }
];

function computeWeaknessSpotlight(accountStats, weeklyDiff) {
  if (!weeklyDiff || !weeklyDiff.has_data || !weeklyDiff.matches_delta || weeklyDiff.matches_delta <= 0) {
    return { ready: false, note: "Needs at least one full week of checkpoint data with matches played that week." };
  }
  if (!accountStats || !accountStats.matches_played) {
    return { ready: false, note: "Missing lifetime account stats." };
  }

  let weakest = null;
  for (const { deltaField, lifetimeField, label } of WEAKNESS_STAT_MAP) {
    const recentPerGame = (weeklyDiff[deltaField] ?? 0) / weeklyDiff.matches_delta;
    const lifetimePerGame = (accountStats[lifetimeField] ?? 0) / accountStats.matches_played;
    if (lifetimePerGame <= 0) continue; // avoid divide-by-zero / meaningless ratio
    const ratio = recentPerGame / lifetimePerGame;
    if (!weakest || ratio < weakest.ratio) {
      weakest = {
        stat: deltaField.replace("_delta", ""),
        label,
        recent_per_game: Math.round(recentPerGame * 10) / 10,
        lifetime_per_game: Math.round(lifetimePerGame * 10) / 10,
        ratio_pct: Math.round(ratio * 100) // e.g. 62 means "62% of your normal rate this week"
      };
    }
  }

  return { ready: true, weakest_stat: weakest };
}

function computeWeeklyAwards(board) {
  const withData = board.filter(m => m.has_data);
  // FIX: was a bare `null` here, which meant every {weeklyapi.response.
  // weekly_awards.X.field} reference in a Discord message showed as raw
  // unresolved placeholder text before the second Friday checkpoint - ugly
  // and confusing. Now returns an explicit ready:false object instead, so
  // the whole section can be gated with one IF check (weekly_awards.ready)
  // and replaced with a friendly "check back Friday" message instead.
  if (withData.length === 0) {
    return {
      ready: false,
      note: "Needs a second Friday 1pm checkpoint to compute a diff - only one checkpoint (or none) has been taken so far."
    };
  }

  const round1 = (n) => Math.round(n * 10) / 10;

  // Derived per-player fields not stored directly, computed from what IS
  // stored (matches_delta, wins_delta, kills_delta, souls_delta).
  const enriched = withData.map(m => {
    const matches = m.matches_delta ?? 0;
    return {
      ...m,
      losses_delta: matches - (m.wins_delta ?? 0),
                                win_rate_delta: matches > 0 ? Math.round(((m.wins_delta ?? 0) / matches) * 100) : null, // NEW: rounded to whole %, was a raw float before
                                kills_per_game: matches > 0 ? round1((m.kills_delta ?? 0) / matches) : null,   // NEW: rewards quality over volume
                                souls_per_game: matches > 0 ? Math.round((m.souls_delta ?? 0) / matches) : null, // NEW: farming efficiency, not just total grind time
                                carry_score: (m.kills_delta ?? 0) + (m.assists_delta ?? 0) // NEW: total team-fight contribution
    };
  });

  // Exclude impossible checkpoint differences from rate awards. Keep the
  // unrounded ratios for ordering; round only the displayed result.
  const rateEligible = enriched.filter(m => Number.isInteger(m.matches_delta)
  && m.matches_delta >= CONFIG.WEEKLY_MIN_GAMES
  && Number.isInteger(m.wins_delta) && m.wins_delta >= 0
  && m.wins_delta <= m.matches_delta).map(m => ({
    ...m,
    loss_rate_exact: (m.matches_delta - m.wins_delta) / m.matches_delta,
                                                win_rate_exact: m.wins_delta / m.matches_delta
  }));
  const rateAward = (source, field, descending) => {
    const winner = [...source].sort((a, b) =>
    (descending ? b[field] - a[field] : a[field] - b[field])
    || b.matches_delta - a.matches_delta
    || String(a.account_id).localeCompare(String(b.account_id)))[0];
    return winner ? {
      nickname: winner.nickname, mention: discordMention(winner.account_id),
      photo_url: winner.photo_url ?? null,
      value: round1(winner[field] * 100),
      matches: winner.matches_delta, wins: winner.wins_delta,
      losses: winner.matches_delta - winner.wins_delta,
      minimum_games: CONFIG.WEEKLY_MIN_GAMES
    } : null;
  };

  const topBy = (field, source = enriched) => {
    const sorted = [...source].sort((a, b) => (b[field] ?? -Infinity) - (a[field] ?? -Infinity));
    const winner = sorted[0];
    // null = stat not available upstream (healing/commends) -> no award, not a fake "0"
    return winner && winner[field] != null ? { nickname: winner.nickname, mention: discordMention(winner.account_id), photo_url: winner.photo_url, value: winner[field] } : null;
  };

  const bottomBy = (field, source = enriched) => {
    const sorted = [...source].sort((a, b) => (a[field] ?? Infinity) - (b[field] ?? Infinity));
    const winner = sorted[0];
    // null = stat not available upstream (healing/commends) -> no award, not a fake "0"
    return winner && winner[field] != null ? { nickname: winner.nickname, mention: discordMention(winner.account_id), photo_url: winner.photo_url, value: winner[field] } : null;
  };

  // NEW: PLAYER OF THE WEEK - a fair overall crown across 7 core categories,
  // using RANKED POINTS instead of a raw weighted sum. A raw sum would be
  // dominated by whichever stat has the biggest numbers (hero_damage/souls
  // are in the thousands, kills/commends are single digits) - ranked points
  // sidesteps that entirely: in each category, 1st place scores (squad
  // size) points, last place scores 1 point, then all 7 categories get
  // summed. This rewards genuinely well-rounded performance instead of
  // whoever happens to play the stat with the biggest raw numbers.
  const crownCategories = ["kills_delta", "assists_delta", "hero_damage_delta", "obj_damage_delta", "mvp_delta", "souls_delta", "wins_delta"];
  const squadSize = enriched.length;
  const scores = {}; // nickname -> { total, categoriesWon }
  enriched.forEach(m => { scores[m.nickname] = { total: 0, categoriesWon: 0 }; });

  for (const cat of crownCategories) {
    const sorted = [...enriched].sort((a, b) => (b[cat] ?? -Infinity) - (a[cat] ?? -Infinity));
    sorted.forEach((m, idx) => {
      scores[m.nickname].total += (squadSize - idx);
      if (idx === 0) scores[m.nickname].categoriesWon += 1;
    });
  }

  const crownWinnerNickname = Object.entries(scores).sort((a, b) => b[1].total - a[1].total)[0][0];
  const crownWinnerMember = enriched.find(m => m.nickname === crownWinnerNickname);
  const playerOfTheWeek = {
    nickname: crownWinnerNickname,
    mention: discordMention(crownWinnerMember?.account_id),
    photo_url: crownWinnerMember?.photo_url ?? null,
    categories_won: scores[crownWinnerNickname].categoriesWon,
    total_categories: crownCategories.length
  };

  return {
    ready: true,
    minimum_games: CONFIG.WEEKLY_MIN_GAMES,
    rate_eligible_players: rateEligible.length,

    // The headline category - a genuine overall crown, not just "most kills"
    player_of_the_week: playerOfTheWeek,

    mvp: topBy("kills_delta"),               // most kills this week
    biggest_climber: topBy("rank_points_delta"), // most rank points gained this week
    team_medic: topBy("healing_delta"),       // most healing done this week
    top_farmer: topBy("souls_delta"),         // most souls collected this week
    most_feared: topBy("hero_damage_delta"),  // most hero damage dealt this week
    most_respected: topBy("commends_delta"),  // most commends received this week
    grindset: topBy("matches_delta"),         // most matches played this week
    demolitions_expert: topBy("obj_damage_delta"), // most objective damage this week

    // NEW: efficiency categories - reward quality, not just volume/who played the most
    sharpshooter: rateEligible.length > 0 ? topBy("kills_per_game", rateEligible) : null,  // best kills-per-game average
    goldmine: rateEligible.length > 0 ? topBy("souls_per_game", rateEligible) : null,        // best souls-per-game average
    carry_of_the_week: topBy("carry_score"),  // highest kills+assists combined

    // Roast categories
    highest_loss_rate: rateAward(rateEligible, "loss_rate_exact", true),
    best_win_rate: rateAward(rateEligible, "win_rate_exact", true),
    // Legacy total kept for existing commands; the weekly message uses loss rate.
    most_losses: topBy("losses_delta"),
    worst_win_rate: rateAward(rateEligible, "win_rate_exact", false),
    couch_potato: bottomBy("matches_delta"),  // fewest matches played this week
    biggest_derank: bottomBy("rank_points_delta"), // most rank points LOST this week
    ice_cold: bottomBy("kills_delta")         // fewest kills this week
  };
}

// BotGhost Components V2: paste {weeklyapi.response.weekly_message} into
// a Text Display. Conditions and missing-data handling run here, not in
// Discord text. Completed awards and live moments have separate headings.
function buildWeeklyMessage(payload) {
  const a = payload.weekly_awards;
  const lines = ["### FAIRFAX INDUSTRIES™", "**WEEKLY REPORT // FIELD HONOURS**", ""];
  const number = value => Number(value).toLocaleString("en-US", { maximumFractionDigits: 1 });
  const who = value => value?.mention || value?.nickname || "Unknown operative";
  const award = (label, value, unit) => {
    if (!value || !Number.isFinite(Number(value.value))) return;
    lines.push(`**${label}**`, `${who(value)} — **${number(value.value)}${unit}**`, "");
  };
  if (a?.ready) {
    const checkpoints = (payload.weekly_recap_leaderboard || []).filter(v => v.has_data);
    const starts = checkpoints.map(v => v.previous_checkpoint_ts).filter(Number.isFinite);
    const ends = checkpoints.map(v => v.current_checkpoint_ts).filter(Number.isFinite);
    if (starts.length && ends.length) lines.push(`**<t:${Math.floor(Math.min(...starts) / 1000)}:d> → <t:${Math.floor(Math.max(...ends) / 1000)}:d>**`, "");
    if (a.player_of_the_week) lines.push("**👑 PLAYER OF THE WEEK**",
      `${who(a.player_of_the_week)} — led **${a.player_of_the_week.categories_won}/${a.player_of_the_week.total_categories}** categories.`, "");
    award("🏆 KILL LEADER", a.mvp, " kills");
    if (Number(a.biggest_climber?.value) > 0) award("📈 BIGGEST CLIMBER", a.biggest_climber, " RP gained");
    award("💉 TEAM MEDIC", a.team_medic, " healing");
    award("💥 DEMOLITIONS EXPERT", a.demolitions_expert, " objective damage");
    award("👏 MOST RESPECTED", a.most_respected, " commends");
    if (a.best_win_rate) lines.push("**🎯 BEST WIN RATE**",
      `${who(a.best_win_rate)} — **${number(a.best_win_rate.value)}%** · ${a.best_win_rate.wins}W / ${a.best_win_rate.losses}L · ${a.best_win_rate.matches} games`, "");
    award("⛏️ GOLDMINE", a.goldmine, " souls/game");
    if (Number(a.grindset?.value) > 0) award("🕒 OVERTIME EMPLOYEE", a.grindset, " matches — clocking in is a lifestyle");
    lines.push("### THE BREAK ROOM");
    if (a.highest_loss_rate) lines.push("**💀 HIGHEST LOSS RATE**",
      `${who(a.highest_loss_rate)} — **${number(a.highest_loss_rate.value)}%** · ${a.highest_loss_rate.losses} losses / ${a.highest_loss_rate.matches} games`, "");

    award("🛋️ ON ANNUAL LEAVE", a.couch_potato, " matches");
    if (Number(a.biggest_derank?.value) < 0) award("🪂 EMERGENCY LANDING",
    { ...a.biggest_derank, value: Math.abs(a.biggest_derank.value) }, " RP lost");
  } else lines.push("**📊 REPORT IN PREPARATION**", "Accounting is still collecting the receipts. Check back after the next weekly refresh.", "");

  if (payload.weekly_moments !== undefined || payload.squad_carry_leaderboard !== undefined) {
    const liveStart = getLastFridayCheckpointSeconds();
    const liveEnd = Math.floor(Date.now() / 60000) * 60;
    lines.push("### THIS WEEK SO FAR", `**<t:${liveStart}:d> → <t:${liveEnd}:d>**`, "");
    let found = false;
    const carry = payload.squad_carry_leaderboard?.[0];
    if (carry?.shared_matches_found > 0) {
      if (carry.carries > 0) lines.push("**🦸 SQUAD CARRY LEADER**", `${who(carry)} — **${number(carry.carries)}** carry awards`);
      lines.push(`Squad results: **${carry.shared_matches_won}** wins across **${carry.shared_matches_found}** shared matches.`, ""); found = true;
    }
    const m = payload.weekly_moments || {};
    if (m.bloodbath) { lines.push("**🩸 BLOODBATH**", `${who(m.bloodbath)} — **${number(m.bloodbath.kills)}** kills on **${m.bloodbath.hero}**`, ""); found = true; }
    for (const [key, label, suffix] of [["marathon", "⏱️ THE LONG HAUL", ""], ["speedrun", "⚡ EXPRESS DELIVERY", " win"]]) {
      const v = m[key];
      if (!v?.duration_formatted) continue;
      const participants = Array.isArray(v.mentions) && v.mentions.length ? v.mentions.join(" + ") : who(v);
      lines.push(`**${label}**`, `${participants} — **${v.duration_formatted}**${suffix}`, ""); found = true;
    }
    if (m.one_trick) { lines.push("**🎯 DEDICATED SPECIALIST**", `${who(m.one_trick)} — **${m.one_trick.games}** games on **${m.one_trick.hero}**`, ""); found = true; }
    if (m.explorer) { lines.push("**🌈 THE EXPLORER**", `${who(m.explorer)} — **${m.explorer.distinct_heroes}** different heroes`, ""); found = true; }
    if (m.power_duo?.mentions?.length >= 2) { lines.push("**🤝 POWER DUO**", `${m.power_duo.mentions.join(" + ")} — **${m.power_duo.wins_together}** wins together`, ""); found = true; }
    if (m.int_of_week && Number.isFinite(Number(m.int_of_week.deaths))) {
      lines.push("**🪦 A SHIFT TO FORGET**",
                 `${who(m.int_of_week)} — **${m.int_of_week.kills} / ${m.int_of_week.deaths} / ${m.int_of_week.assists}** on **${m.int_of_week.hero}**`,
                 "Respawn screen employee of the month.", ""); found = true;
    }
    if (!found) lines.push("No shared games or match highlights available yet for this interval.", "");
  }
  lines.push("**Fairfax Industries™** — Performance reviewed. Excuses archived.");
  return lines.join("\n");
}

// ============================================================
// NEW: CACHE PEEK (read-only status check, no upstream fetch)
// ============================================================
// Used by the /health endpoint to report fresh/stale/missing per cache key
// WITHOUT triggering a live refresh the way getEndpointData() would. Checks
// memory first, then KV, same order as the real cache-first path, but never
// calls refreshData().
async function peekCacheStatus(key, baseTtlMs, env) {
  const kvBinding = env.DEADLOCK_KV || env.KV;
  let payload = memoryCache.get(key);
  let source = "memory";

  if (!payload && kvBinding) {
    try {
      const kvStr = await kvBinding.get(key);
      if (kvStr) { payload = JSON.parse(kvStr); source = "kv"; }
    } catch (e) { /* treat as missing */ }
  }

  if (!payload) return { status: "missing" };

  const ageMs = Date.now() - (payload.expiresAt - baseTtlMs);
  const isExpired = Date.now() > payload.expiresAt;
  return {
    status: isExpired ? "stale" : "fresh",
    source,
    age_seconds: Math.max(0, Math.round(ageMs / 1000)),
    has_error: !!payload.error
  };
}

// ============================================================
// RANKED HERO POINTS (the in-game profile's Heroes tab)
// ============================================================
// A hero needs 30 points to be picked in ranked: a win is 2 points, a loss 1. Checked game by game
// against teacup's and SamaBv's in-game Heroes tabs (Dec 2026, 26 heroes, all exact):
//  - ranked and unranked games count; Street Brawl, bot games and custom lobbies don't
//  - a game they abandoned gives nothing (Valve's "penalized", or an abandon time on older games)
//  - a low-priority queue game gives nothing
//  - a forgiven loss (a teammate left, "not scored" for them) still gives its 1 point, but a game
//    called off for everyone (the whole match not scored, e.g. cancelled in the first 2 minutes) gives nothing
//  - two launch-week games Valve never counted (it shows them in the match history all the same):
//    teacup's first ranked game (31 Jul) and the 2 Aug game teacup, SamaBv and ali won together
const HERO_POINTS_NEEDED = 30;
const HERO_POINTS_SKIP = new Set(["96554817", "97116066"]);
// voided: match ids whose whole match wasn't scored (from nsMatchLevel); unknown = scored
// Called off for everyone: the whole match wasn't scored (most are cancelled in the first 2 minutes after
// someone leaves). The game doesn't count it as a game at all: no game played, no hero points.
// SamaBv's 1,000th game showed up 6 games early because of these (Dec 2026).
const calledOff = (m, voided = null) => notScored(m.player_match_outcome) && (num(m.match_duration_s) <= 180 || voided?.[String(m.match_id)] === 1);
function heroPointsFor(m, voided = null) {
  if (isStreetBrawlMatch(m) || !(isRankedMatch(m) || m?.match_mode === 1)) return 0;
  const o = m.player_match_outcome;
  if (leftGame(o) || num(m.abandoned_time_s) > 0 || m.low_pri_pool === true || HERO_POINTS_SKIP.has(String(m.match_id))) return 0;
  if (notScored(o)) return calledOff(m, voided) ? 0 : 1;
  return matchWon(m) ? 2 : 1;
}
// For games Valve didn't score for this player: was the WHOLE match not scored (called off), or only
// their side (a teammate left)? Only the match report says; asked once per game and kept for good.
const NS_MATCH_KEY = "ns_match_level:v1";
async function nsMatchLevel(env, ctx, matches) {
  const kv = env.DEADLOCK_KV || env.KV;
  let c = memoryCache.get(NS_MATCH_KEY);
  if (!c) { let map = {}; try { map = JSON.parse((await kv?.get(NS_MATCH_KEY)) || "{}") || {}; } catch (e) {} c = { map, tried: 0 }; memoryCache.set(NS_MATCH_KEY, c); }
  const need = [...new Set((matches || []).filter(m => notScored(m.player_match_outcome) && !isStreetBrawlMatch(m) && num(m.match_duration_s) > 180 && !(String(m.match_id) in c.map)).map(m => String(m.match_id)))].slice(0, 50);
  if (need.length && Date.now() - c.tried > 600000) {
    c.tried = Date.now();
    try {
      const r = await siteTimeout(fetch(`${API_BASE}/matches/metadata?match_ids=${need.join(",")}&include_info=true&limit=${need.length}`, { headers: API_HEADERS }), 6000, null);
      const list = r?.ok ? await r.json() : null;
      if (Array.isArray(list)) {
        const before = Object.keys(c.map).length;
        for (const x of list) if (x?.match_id != null) c.map[String(x.match_id)] = x.not_scored ? 1 : 0;
        // no report at all two days on: it won't come, so count it as a normal forgiven loss and stop asking
        const startOf = new Map((matches || []).map(m => [String(m.match_id), unixTime(m.start_time)]));
        for (const id of need) if (!(id in c.map) && Date.now() / 1000 - (startOf.get(id) || 0) > 2 * 86400) c.map[id] = 0;
        if (kv && Object.keys(c.map).length > before) await kv.put(NS_MATCH_KEY, JSON.stringify(c.map));
      }
    } catch (e) { log("NS MATCH ERR", e.message); }
  }
  return c.map;
}
// Same fields as before (BotGhost templates); the counts now follow the points rule above.
function computeRankedEligibility(historyRaw, voided = null) {
  const matches = extractMatchList(historyRaw);
  let standardWins = 0, rankedWins = 0, rankedGames = 0, calibrationMatches = 0, streetBrawlMatches = 0, otherModeMatches = 0;
  const heroStandardWins = {}, heroWins = {}, heroPoints = {};
  for (const m of matches) {
    const won = matchWon(m) && !notScored(m.player_match_outcome);
    if (isStreetBrawlMatch(m)) { streetBrawlMatches++; continue; }
    if (isRankedMatch(m)) {
      rankedGames++;
      if (m.match_mode === 8 || num(m.ranked_calibration_match) > 0) calibrationMatches++;
      if (won) rankedWins++;
    } else if (!isStandardMatch(m)) { otherModeMatches++; continue; } // bots, private lobbies, hero labs
    else if (won) { standardWins++; heroStandardWins[m.hero_id] = (heroStandardWins[m.hero_id] || 0) + 1; }
    const h = m.hero_id; if (h == null) continue;
    heroPoints[h] = (heroPoints[h] || 0) + heroPointsFor(m, voided);
    if (won) heroWins[h] = (heroWins[h] || 0) + 1;
  }
  const heroEntry = ([heroId, points]) => ({ hero_id: Number(heroId), hero_name: HERO_DICTIONARY[Number(heroId)] || `Unknown (${heroId})`,
    emoji: heroEmojiTag(Number(heroId)), points, wins: heroWins[heroId] || 0 });
  const eligibleHeroes = Object.entries(heroPoints).filter(([, p]) => p >= HERO_POINTS_NEEDED).map(heroEntry).sort((a, b) => b.points - a.points);
  // close to unlocking: 24-29 points (three wins or fewer away)
  const nearThresholdHeroes = Object.entries(heroPoints).filter(([, p]) => p >= HERO_POINTS_NEEDED - 6 && p < HERO_POINTS_NEEDED).map(heroEntry)
    .map(h => ({ ...h, points_needed: HERO_POINTS_NEEDED - h.points, wins_needed: Math.ceil((HERO_POINTS_NEEDED - h.points) / 2) })).sort((a, b) => b.points - a.points);
  const best = Math.max(0, ...Object.values(heroPoints));
  const startTimes = matches.map(m => m.start_time).filter(t => t != null);
  return {
    standard_wins: standardWins,
    ranked_wins: rankedWins,
    ranked_games_seen: rankedGames,
    calibration_matches_seen: calibrationMatches,
    street_brawl_matches_excluded: streetBrawlMatches,
    other_mode_matches_excluded: otherModeMatches,
    matches_seen: matches.length,
    oldest_match_date: startTimes.length ? new Date(Math.min(...startTimes) * 1000).toISOString() : null,
    newest_match_date: startTimes.length ? new Date(Math.max(...startTimes) * 1000).toISOString() : null,
    points_needed_per_hero: HERO_POINTS_NEEDED,
    hero_points: Object.fromEntries(Object.entries(heroPoints).sort((a, b) => b[1] - a[1]).map(([id, p]) => [HERO_DICTIONARY[Number(id)] || id, p])),
    hero_standard_wins: Object.fromEntries(Object.entries(heroStandardWins).map(([id, w]) => [HERO_DICTIONARY[Number(id)] || id, w])),
    eligible_heroes: eligibleHeroes,
    near_threshold_heroes: nearThresholdHeroes,
    eligible_heroes_names: eligibleHeroes.length ? eligibleHeroes.map(h => h.hero_name).join(", ") : "None yet",
    eligible_heroes_display: eligibleHeroes.length ? eligibleHeroes.map(h => `${h.emoji} ${h.hero_name}`.trim()).join("  ") : "None yet",
    ranked_unlocked: eligibleHeroes.length > 0,
    wins_needed: eligibleHeroes.length ? 0 : Math.ceil((HERO_POINTS_NEEDED - best) / 2),
    heroes_needed: Math.max(0, 1 - eligibleHeroes.length),
    note: `A hero needs ${HERO_POINTS_NEEDED} points for ranked (win 2, loss 1; ranked and unranked games, not Street Brawl). Counted from ${matches.length} matches deadlock-api has.`
  };
}

// ============================================================
// RATE LIMITER QUEUE
// ============================================================
function processLocalQueue() {
  if (localActiveRequests >= CONFIG.CONCURRENCY || localQueue.length === 0) return;
  localActiveRequests++;

  const { url, resolve, reject } = localQueue.shift();

  fetchAPIWithBackoff(url)
  .then(resolve).catch(reject)
  .finally(() => {
    setTimeout(() => {
      localActiveRequests--;
      processLocalQueue();
    }, CONFIG.REQUEST_DELAY_MS);
  });
}

// Each request now makes its own upstream calls. The old shared queue let one visitor's call wait on
// a timer that belonged to an earlier visitor; when that earlier request finished, the timer could be
// dropped, the queue's counter never went back down, and every later call in that copy of the worker
// waited forever (pages and buttons that "stay empty for a minute").
function enqueueAPIRequest(url) {
  return fetchAPIWithBackoff(url);
}

// ============================================================
// EXPONENTIAL BACKOFF FETCH
// ============================================================
async function fetchAPIWithBackoff(url) {
  const isMatchHistory = url.includes("/match-history");
  let attempt = 1;
  while (attempt <= (CONFIG.MAX_RETRIES + 1)) {
    try {
      log("FETCH", `API request to ${url} (Attempt ${attempt})`);
      const res = await fetch(url, { headers: API_HEADERS });

      // /match-history answers 429 WITH the stored history as the body when
      // its Steam refresh is rate-limited. That data is good - use it rather
      // than burning 3 retries (and ~12s) on a limit that lasts an hour.
      if (res.ok || (res.status === 429 && isMatchHistory)) {
        const data = await res.json().catch(() => null);
        if (data == null || (!Array.isArray(data) && typeof data === "object" && Object.keys(data).length === 0)) {
          if (res.status === 429) return { data: null, error: 429 };
          throw new Error("API returned empty data structure");
        }
        return { data, error: null };
      }

      // 404/400/403 are permanent - no point retrying (negative-cached upstream of here).
      if ([429, 500, 502, 503, 504].includes(res.status) && attempt <= CONFIG.MAX_RETRIES) {
        let delay = (attempt === 1 ? 1500 : attempt === 2 ? 3500 : 7000) + Math.random() * 1000;
        const retryAfter = parseInt(res.headers.get("Retry-After") || "", 10);
        if (Number.isFinite(retryAfter)) {
          if (retryAfter > 10) return { data: null, error: res.status }; // long lockout: serve stale instead of waiting
          delay = Math.max(delay, retryAfter * 1000);
        }
        log("RETRY", `Status ${res.status} on ${url}. Waiting ${Math.round(delay)}ms.`);
        await new Promise(r => setTimeout(r, delay));
        attempt++;
      } else {
        return { data: null, error: res.status };
      }
    } catch (e) {
      log("ERROR", `Fetch failed on ${url}: ${e.message}`);
      if (attempt <= CONFIG.MAX_RETRIES) {
        await new Promise(r => setTimeout(r, (attempt === 1 ? 1500 : attempt === 2 ? 3500 : 7000) + Math.random() * 1000));
        attempt++;
      } else {
        return { data: null, error: 'MAX_RETRIES_EXCEEDED' };
      }
    }
  }
  return { data: null, error: 'MAX_RETRIES_EXCEEDED' };
}

// Keeps only the match-history fields this worker actually reads (roughly
// a quarter smaller per entry in KV/memory, on lists of 800+ matches).
const HISTORY_FIELDS = ["match_id", "hero_id", "hero_level", "start_time", "game_mode", "match_mode", "player_team",
  "player_kills", "player_deaths", "player_assists", "denies", "net_worth", "last_hits", "match_duration_s",
  "match_result", "brawl_score_team0", "brawl_score_team1", "brawl_avg_round_time_s", "player_match_outcome",
  "ranked_display_badge", "ranked_delta", "ranked_calibration_match", "ranked_used_demotion_protection",
  "team_abandoned", "abandoned_time_s", "low_pri_pool"];   // low_pri_pool: low-priority games give no ranked hero points
function slimHistoryEntry(m) {
  const out = {};
  for (const f of HISTORY_FIELDS) if (m[f] !== undefined) out[f] = m[f];
  return out;
}

// ============================================================
// CACHE ARCHITECTURE: Cache-First Data Retrieval
// ============================================================
// Match lists are big (hundreds of KB), so they are never written to KV. They live in memory and in
// Cloudflare's edge cache, so a fresh copy of the worker picks up the last list instead of asking
// deadlock-api again (its Steam refreshes are limited to 10 an hour for the whole site).
const edgeKey = key => new Request(`https://edge-cache.fairfaxstats.internal/${encodeURIComponent(key)}`);
async function edgeGet(key) {
  try { if (typeof caches === "undefined" || !caches?.default) return null; const r = await caches.default.match(edgeKey(key)); return r ? await r.json() : null; } catch (e) { return null; }
}
async function edgePut(key, payload) {
  try { if (typeof caches === "undefined" || !caches?.default) return; await caches.default.put(edgeKey(key), new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=21600" } })); } catch (e) {}
}
// How old this worker's copy of a player's match list is (ms). Infinity when it has none.
function historyAgeMs(accountId) {
  const p = memoryCache.get(`history:${accountId}`);
  return p?.data && p.fetchedAt ? Date.now() - p.fetchedAt : Infinity;
}
// "Last game must be the real last game": anything that shows a player's latest games asks for a live
// match list first, unless this copy is under 2 minutes old. If deadlock-api can't give a live one
// (limit reached), the newest stored copy is used and the 10-minute scan's games are merged in.
const LIVE_HISTORY_MAX_AGE_MS = 2 * 60 * 1000;
async function freshHistory(accountId, env, ctx) {
  const key = `history:${accountId}`;
  if (!memoryCache.get(key)) { const e = await edgeGet(key); if (e?.data) memoryCache.set(key, e); }
  return getEndpointData(key, historyUrl(accountId), CONFIG.TTL.HISTORY, env, ctx, historyAgeMs(accountId) > LIVE_HISTORY_MAX_AGE_MS);
}

// opts.staleOk: use whatever copy exists without triggering a refresh (the cron uses this for the
// players it isn't refreshing this run).
async function getEndpointData(key, url, baseTtlMs, env, ctx, forceRefresh = false, transform = null, opts = {}) {
  // Share a lookup another visitor already started - but only a fresh one, and never wait on it for
  // more than 4 s. A request that already answered can leave its lookup unfinished forever; waiting on
  // that froze the next request ("the worker hung") instead of just asking again.
  const pend = pendingRequests.get(key);
  if (pend && Date.now() - pend.t < 8000) {
    log("DEDUPE", `Awaiting existing promise for ${key}`);
    const SKIP = {};
    const r = await Promise.race([(async () => { try { return await pend.p; } catch (_) { return SKIP; } })(), new Promise(res => setTimeout(() => res(SKIP), 4000))]);
    if (r !== SKIP) return r;
  }

  const promise = (async () => {
    const kvBinding = env.DEADLOCK_KV || env.KV;
    let cachedPayload = memoryCache.get(key);
    if (!cachedPayload && key.startsWith("history:")) {
      const e = await edgeGet(key);
      if (e?.data) { cachedPayload = e; memoryCache.set(key, e); }
    }

    if (!cachedPayload && kvBinding) {
      try {
        const kvStr = await kvBinding.get(key);
        if (kvStr) {
          cachedPayload = JSON.parse(kvStr);
          memoryCache.set(key, cachedPayload);
          log("CACHE", `KV Hit: ${key}`);
        }
      } catch (e) { log("KV ERROR", e.message); }
    }

    const now = Date.now();
    const ttlMs = getJitteredTTL(baseTtlMs);
    const isExpired = !cachedPayload || now > cachedPayload.expiresAt;
    const isExpiringSoon = cachedPayload && (cachedPayload.expiresAt - now) < (baseTtlMs * CONFIG.REFRESH_WINDOW_PCT);
    const needsRefresh = forceRefresh || isExpired || isExpiringSoon;

    if (cachedPayload && !forceRefresh) {
      // Match lists are only refreshed on purpose (a "last game" view, or the cron's one-per-run turn),
      // never as a side effect of something reading them - every refresh costs one of 10 an hour.
      if (needsRefresh && !((opts.staleOk || key.startsWith("history:")) && cachedPayload.data)) {
        log("SWR", `Serving ${key} directly, triggering background refresh.`);
        const refreshTask = refreshData(key, url, ttlMs, env, cachedPayload.data, transform).catch(e => log("SWR ERR", e));
        if (ctx && ctx.waitUntil) ctx.waitUntil(refreshTask);
      } else {
        log("CACHE", `Fresh Hit: ${key}`);
      }
      return { data: cachedPayload.data, error: cachedPayload.error || null };
    }

    log("FETCH", `Cache Miss or Force. Building ${key}`);
    return refreshData(key, url, ttlMs, env, cachedPayload ? cachedPayload.data : null, transform);
  })();

  const entry = { p: promise, t: Date.now() };
  pendingRequests.set(key, entry);
  try { return await promise; } finally { if (pendingRequests.get(key) === entry) pendingRequests.delete(key); }
}

// Background API Fetch & Save to Stores
// KV WRITE BUDGET: Cloudflare's free plan allows 1,000 KV writes a day, and
// the Cache API doesn't work on workers.dev. Re-fetchable upstream data
// therefore lives in isolate memory only; KV is kept for durable state
// (rank history, badges, best games...) and for asset catalogs that change
// once per patch.
const kvPersist = key => key.startsWith("assets:");

async function refreshData(key, url, ttlMs, env, staleData, transform = null) {
  const result = await enqueueAPIRequest(url);
  const kvBinding = kvPersist(key) ? (env.DEADLOCK_KV || env.KV) : null;

  if (result.error || !result.data) {
    if (staleData) {
      log("FALLBACK", `Serving STALE data for ${key} due to API Error: ${result.error}`);
      return { data: staleData, error: `${result.error} (STALE CACHE)` };
    }

    const negPayload = { data: null, error: result.error, expiresAt: Date.now() + getJitteredTTL(CONFIG.TTL.ERROR) };
    memoryCache.set(key, negPayload);
    if (kvBinding) {
      try {
        await kvBinding.put(key, JSON.stringify(negPayload), { expirationTtl: 300 });
      } catch (e) { log("KV PUT ERR", e.message); }
    }

    return { data: null, error: result.error };
  }

  let finalData = transform ? transform(result.data) : result.data;
  if (key.startsWith("history:")) {
    const newArr = extractMatchList(result.data).map(slimHistoryEntry);
    const oldArr = extractMatchList(staleData);
    if (newArr.length > 0 || oldArr.length > 0) {
      const byId = new Map();
      for (const m of [...oldArr, ...newArr]) {
        if (m && m.match_id != null) byId.set(String(m.match_id), m);
      }
      finalData = [...byId.values()].sort((a, b) => Number(b.match_id ?? 0) - Number(a.match_id ?? 0));
    }
  }
  const payload = { data: finalData, error: null, expiresAt: Date.now() + ttlMs, fetchedAt: Date.now() };

  memoryCache.set(key, payload);
  if (key.startsWith("history:")) await edgePut(key, payload);

  if (kvBinding) {
    try {
      await kvBinding.put(key, JSON.stringify(payload), { expirationTtl: 86400 });
    } catch (e) { log("KV PUT ERR", e.message); }
  }

  return { data: finalData, error: null };
}

// ============================================================
// NEW: MATCH SCOREBOARD BUILDER
// ============================================================
// Live-computed on request (like synergy_lookup), NOT cron-precompiled
// like the squad leaderboards - a specific match_id is a one-off lookup,
// not something that benefits from a scheduled rebuild. Still goes through
// the same cache-first getEndpointData() pipeline for the underlying
// upstream fetch though, so re-requesting the same match_id twice (e.g.
// items lookup + scoreboard lookup on the same recent match) doesn't cost
// a second upstream call.
//
// EXPERIMENTAL FIELD NAMES: the /v1/matches/{id}/metadata endpoint path is
// confirmed working (verified live via the item-purchase-log feature), but
// the exact field names for the full 12-player roster inside that payload
// are NOT yet confirmed - this tries several plausible shapes/names for
// both the roster location and each per-player stat, and always attaches
// the raw payload plus a per-dimension "was this field actually found"
// report so the guesses can be corrected in one pass once you've hit this
// live and shared the raw output.
// MATCH RATING MODEL - weights fitted to Statlocker MVP scores (see the
// comment in buildMatchScoreboard). Points per 1 standard deviation above the
// lobby average for that stat; negative = that stat costs points.
const RATING_MODEL = {
  base: 47.21,
  weights: {
    kills: 7.76, assists: 4.99, early_deaths: -3.79, late_deaths: -3.22,
    damage: 5.38, objectives: 5.43, souls: 4.00, lane_lead: -4.32,
    team_heal: 0.82, self_heal: 0.84, mitigated: 2.04, farm_share: -3.47
  }
};

// Rates all players of ONE match (lobby-relative), returning
// [{ rating, breakdown, late_deaths, lane_lead_10 }] in input order.
// Each entry: { team, lane, kills, deaths, assists, net_worth, durationMin,
//   snaps: [{time_stamp_s, net_worth, deaths}], fs: final stats snapshot }.
// The fitted model's details are in the RATING_MODEL comment / buildMatchScoreboard.
function rateLobby(entries) {
  const zPlain = arr => {
    const m = arr.reduce((x, y) => x + y, 0) / arr.length;
    const sd = Math.sqrt(arr.reduce((x, y) => x + (y - m) ** 2, 0) / arr.length);
    return arr.map(v => sd > 0 ? (v - m) / sd : 0);
  };
  const farm = e => num(e.fs?.gold_lane_creep) + num(e.fs?.gold_neutral_creep) + num(e.fs?.gold_treasure);
  const teamFarm = {};
  for (const e of entries) teamFarm[e.team] = (teamFarm[e.team] || 0) + farm(e);
  const teamSize = {};
  for (const e of entries) teamSize[e.team] = (teamSize[e.team] || 0) + 1;
  const feats = entries.map(e => {
    const m = Math.max(0.5, e.durationMin);
    const dAt15 = interpolateSnapshotField(e.snaps, 900, "deaths") ?? 0;
    const late = Math.max(0, e.deaths - dAt15);
    const nw10 = interpolateSnapshotField(e.snaps, 600, "net_worth") ?? 0;
    const foes = entries.filter(o => o.lane != null && o.lane === e.lane && o.team !== e.team);
    const foeNw10 = foes.length ? foes.reduce((a, o) => a + (interpolateSnapshotField(o.snaps, 600, "net_worth") ?? 0), 0) / foes.length : nw10;
    const fs = e.fs || {};
    return {
      late, lead: nw10 - foeNw10,
      f: {
        kills: e.kills / m, assists: e.assists / m,
        early_deaths: (e.deaths - late) / m, late_deaths: late / m,
        damage: num(fs.player_damage) / m, objectives: num(fs.boss_damage) / m, souls: e.net_worth / m,
        lane_lead: nw10 - foeNw10,
        team_heal: (num(fs.teammate_healing) + num(fs.teammate_barriering)) / m,
        self_heal: num(fs.self_healing) / m,
        mitigated: num(fs.damage_mitigated) / m,
        farm_share: teamFarm[e.team] > 0 ? farm(e) / teamFarm[e.team] : 1 / (teamSize[e.team] || 6)
      }
    };
  });
  const z = {};
  for (const k of Object.keys(RATING_MODEL.weights)) z[k] = zPlain(feats.map(x => x.f[k]));
  return feats.map((x, i) => {
    const breakdown = {};
    let total = RATING_MODEL.base;
    for (const [k, w] of Object.entries(RATING_MODEL.weights)) {
      const pts = w * z[k][i];
      breakdown[k] = Math.round(pts * 10) / 10;
      total += pts;
    }
    if (total > 90) total = 90 + 10 * (1 - Math.exp(-(total - 90) / 12)); // squeeze the top end
    return { rating: Math.max(0, Math.min(100, Math.round(total * 10) / 10)), breakdown, late_deaths: x.late, lane_lead_10: Math.round(x.lead) };
  });
}

// Statlocker's full grade table (score floor, grade, colour).
const GRADE_BANDS = [
  [96.6, "S+", "#18C8F0"], [93.3, "S", "#18C8F0"], [90, "S-", "#18C8F0"],
  [85, "A+", "#F2B705"], [80, "A", "#F2B705"], [75, "A-", "#F2B705"],
  [70, "B+", "#A8A8A8"], [65, "B", "#A8A8A8"], [57.5, "B-", "#A8A8A8"],
  [50, "C+", "#B0603A"], [45, "C", "#B0603A"], [40, "C-", "#B0603A"],
  [35, "D+", "#7A4A24"], [30, "D", "#7A4A24"], [25, "D-", "#7A4A24"],
  [20, "E+", "#5A3420"], [15, "E", "#5A3420"], [10, "E-", "#5A3420"],
  [0, "F", "#2B2620"]
];
function gradeFor(score) {
  const b = GRADE_BANDS.find(([min]) => score >= min) || GRADE_BANDS[GRADE_BANDS.length - 1];
  return { grade: b[1], grade_color: b[2] };
}

// UPDATED for the "Old Gods, New Blood" update (shipped Jan 22, 2026): Valve
// renamed both Patrons/teams. The old Amber Hand (yellow, factory base,
// "Downtown") is now The Hidden King; the old Sapphire Flame (blue, museum
// base, "Uptown") is now The Archmother. Confirmed via deadlock.wiki (the
// old Amber_Hand/Sapphire_Flame URLs now redirect to The_Hidden_King/
// The_Archmother) and Valve's own patch notes - this is a real rename, not
// a guess. STILL NOT CONFIRMED: which numeric `team` value (0 or 1) the API
// assigns to which side - carried over unchanged from the old naming (same
// direction guess, just updated names). If it comes out backwards once you
// see it live (e.g. your Hidden King-side games show as "The Archmother"),
// just swap the two values below in one line.
const TEAM_NAMES = { 0: "The Hidden King", 1: "The Archmother" };
// NEW: each team's signature color as a Discord embed color int. Keyed by
// the SAME team number as TEAM_NAMES, so a color always matches whatever
// name renders - if the 0/1 direction ever turns out backwards, the name
// AND color flip together (stay consistent), no separate fix needed. The
// Hidden King is the old Amber side (amber/yellow); the Archmother is the
// old Sapphire side (blue). Hex: #E0A93B amber = 14723387, #3B7DE0 blue = 3898848.
const TEAM_COLOR_INTS = { 0: 14723387, 1: 3898848 };
function teamLabel(team) {
  return TEAM_NAMES[team] ?? (team != null ? `Team ${team}` : "Unknown");
}
function teamColorInt(team) {
  return TEAM_COLOR_INTS[team] ?? 9807270; // neutral grey fallback
}

// ============================================================
// NEW: CONFIRMED VALVE ENUMS (gold source breakdown + player match outcome)
// ============================================================
// Source of truth: Valve's own protobuf definitions for the match metadata
// message (CMsgMatchMetaDataContents), found in the SteamTracking/Protobufs
// GitHub repo (github.com/SteamTracking/Protobufs, deadlock/
// citadel_gcmessages_common.proto) - not a guess or pickField fallback list.
//
// EGoldSource was independently cross-checked against a real match payload
// and matched EXACTLY on every value that has a comparable top-level field:
// source 2 (k_eLaneCreeps) gold == that player's gold_lane_creep, source 3
// (k_eNeutrals) == gold_neutral_creep, source 4 (k_eBosses) == gold_boss,
// source 5 (k_eTreasure) == gold_treasure, source 6 (k_eAssists) kills ==
// that snapshot's assists count, source 7 (k_eDenies) == gold_denied. Six
// independent exact matches, not a single coincidental one.
const GOLD_SOURCE_NAMES = {
  1: "Hero Kills",
  2: "Lane Creeps",
  3: "Neutral Creeps",
  4: "Mid-Boss",
  5: "Soul Urn",
  6: "Assists",
  7: "Denies",
  8: "Team Bonus",
  9: "Ability Assassinate", // execute-style ability kill bonus
  10: "Trophy Collector (Item)",
  11: "Cultist Sacrifice (Item)",
  12: "Breakables",
  13: "Goose Egg (Item)"
};

// EPlayerMatchOutcome, same source. Confirmed against the real match too:
// every losing player sampled showed player_match_outcome: 2, matching
// k_EPlayerMatchOutcome_Loss below (the winning side wasn't visible in that
// sample, so k_EPlayerMatchOutcome_Win itself wasn't independently
// cross-checked against a live value - only the Loss case was).
const PLAYER_MATCH_OUTCOME_NAMES = {
  0: "Invalid",
  1: "Win",
  2: "Loss",
  3: "Penalized",       // e.g. abandoned the match
  4: "Penalized (Party)", // a party member abandoned
  5: "Not Scored"        // e.g. remade/voided match
};

function fmtTime(s) {
  if (s == null) return null;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

// Linear interpolation of a per-player stat between whichever two periodic
// snapshots bracket the target time - the /metadata endpoint's `stats`
// array is a sparse checkpoint log (roughly every 3-5 min, confirmed live:
// 180/360/540/720/900/1200/1500/1800/end), NOT a per-minute time series, so
// there is usually no snapshot sitting exactly on a target second like 600
// (10:00). Interpolating between the two closest real snapshots is far more
// accurate than just grabbing the nearest one.
function interpolateSnapshotField(snapshots, targetS, field) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return null;
  const sorted = [...snapshots].sort((a, b) => a.time_stamp_s - b.time_stamp_s);
  if (targetS <= sorted[0].time_stamp_s) return sorted[0][field] ?? null;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (targetS >= a.time_stamp_s && targetS <= b.time_stamp_s) {
      const span = b.time_stamp_s - a.time_stamp_s;
      const frac = span > 0 ? (targetS - a.time_stamp_s) / span : 0;
      const av = a[field] ?? 0, bv = b[field] ?? 0;
      return Math.round(av + frac * (bv - av));
    }
  }
  return sorted[sorted.length - 1][field] ?? null; // target is past the last checkpoint (e.g. match ended before 10:00)
}

// ============================================================
// MATCH OBJECTIVES (Mid-Boss, Soul Urn, lane winners)
// ============================================================
// TERMINOLOGY (confirmed via deadlock.wiki and community guides):
//   - Mid-Boss: neutral jungle boss, first spawns 10:00, respawns 7 min
//     after each kill. Killing it grants the whole team souls + stat
//     buffs and drops a "Rejuvenator" crystal (punch it for revive charges).
//   - Soul Urn: a SEPARATE objective, also first appears at 10:00 (then
//     every ~5 min). Must be carried on foot to the far side of the map to
//     "deliver" it for a team-wide reward. Not the same thing as Mid-Boss.
//   - Lanes: each match randomly assigns 2 of the 4 lanes as 1v1 and the
//     other 2 as 2v2 - so lane winner is a fresh per-match comparison.
//
// DETECTION METHOD (verified against a real live match payload on Aug
// 2026): there is no explicit objective/event-log array in this endpoint's
// response - so Mid-Boss and Urn are instead detected from real, confirmed
// per-player fields: each periodic `stats` snapshot carries a cumulative
// `gold_boss` (souls earned from Mid-Boss kills) and `gold_treasure`
// (souls earned from Urn delivery) value. A step-increase in either
// between two consecutive snapshots means that team earned that reward
// sometime in between - reported as a time WINDOW (bounded by the two
// snapshot timestamps), not an exact second, since the snapshots
// themselves are only taken every 3-5 minutes. This is real signal from
// confirmed fields, just coarser resolution than a true event timestamp.
// FIX: the previous version credited the objective to EVERY team that
// showed ANY player's stat jump in a window, which produced impossible
// results confirmed in a real live match - BOTH teams "securing" Mid-Boss
// in the exact same 3-minute window. Only one team can actually hold Mid-
// Boss/Soul Urn at a time. Now sums each TEAM's total increase per window
// (all 12 players share the same synchronized snapshot schedule - confirmed
// live: 180/360/540/720/900/1200/1500/1800/end for every player in every
// match seen so far - so windows line up exactly, no per-player timing
// skew to account for) and credits only whichever team's total was
// strictly larger that window. This is robust either way to WHY both sides
// sometimes show an increase (e.g. if the losing side gets some smaller
// participation/proximity gold near the boss without securing the kill) -
// the actual claimant is still whoever had the bigger total. A genuine
// exact tie (extremely unlikely with real integer gold values) is reported
// as "Contested" rather than guessing a winner.
function detectObjectiveWindows(players, statField, objectiveName) {
  const windowTotals = new Map(); // "start|end" -> { start, end, byTeam: Map(team -> total) }

  for (const p of players) {
    const snaps = Array.isArray(p.raw.stats) ? [...p.raw.stats].sort((a, b) => a.time_stamp_s - b.time_stamp_s) : [];
    for (let i = 1; i < snaps.length; i++) {
      const prev = snaps[i - 1][statField] ?? 0;
      const curr = snaps[i][statField] ?? 0;
      const delta = curr - prev;
      if (delta <= 0) continue;
      const key = `${snaps[i - 1].time_stamp_s}|${snaps[i].time_stamp_s}`;
      if (!windowTotals.has(key)) {
        windowTotals.set(key, { start: snaps[i - 1].time_stamp_s, end: snaps[i].time_stamp_s, byTeam: new Map() });
      }
      const w = windowTotals.get(key);
      w.byTeam.set(p.team, (w.byTeam.get(p.team) || 0) + delta);
    }
  }

  const events = [];
  for (const w of windowTotals.values()) {
    const teamEntries = [...w.byTeam.entries()].sort((a, b) => b[1] - a[1]);
    if (teamEntries.length === 0 || teamEntries[0][1] <= 0) continue;
    const [topTeam, topTotal] = teamEntries[0];
    const secondTotal = teamEntries[1]?.[1] ?? 0;
    const windowFormatted = `${fmtTime(w.start)}–${fmtTime(w.end)}`;

    if (topTotal === secondTotal) {
      events.push({
        team: null, team_label: "Contested", objective: objectiveName,
        window_start_s: w.start, window_end_s: w.end, window_formatted: windowFormatted,
        summary: `${objectiveName} contested (unclear which team secured it) between ${windowFormatted}`
      });
      continue;
    }

    events.push({
      team: topTeam,
      team_label: teamLabel(topTeam), // NEW
                objective: objectiveName, // NEW: "Mid-Boss" or "Soul Urn"
                window_start_s: w.start,
                window_end_s: w.end,
                window_formatted: windowFormatted,
                // NEW: ready-to-post sentence, e.g. "The Hidden King secured
                // Mid-Boss between 9:00–12:00"
                summary: `${teamLabel(topTeam)} secured ${objectiveName} between ${windowFormatted}`
    });
  }

  events.sort((a, b) => a.window_start_s - b.window_start_s);
  return events;
}

// Lane winners: needs BOTH the confirmed `assigned_lane` field AND a
// minute-10 net-worth comparison between whoever shares that lane. Uses
// interpolation (see above) rather than end-of-match totals, which would
// unfairly reflect the whole game instead of just the 10-minute laning phase.
//
// UPDATED: also interpolates damage/deaths at 10:00 per laner (small,
// quick-read numbers, not the full stat dump), attaches a hero_image per
// laner (Gloat art if their side won the lane, Critical if it lost, the
// neutral card art on a Draw - reuses the same won/lost art convention
// already established for match outcomes elsewhere in this file), and adds
// Draw detection - a tiny net-worth edge at 10:00 isn't a meaningful lane
// win, it's noise from near-identical farm patterns.
const LANE_DRAW_MARGIN_PCT = 0.05; // margin below 5% of the smaller side's net worth = Draw, not a forced winner

function computeLaneWinners(players) {
  const withLanes = players.filter(p => p.lane != null);
  if (withLanes.length === 0) {
    return { lane_winners: null, note: "No assigned_lane field found on this match's players - lane winners can't be computed." };
  }

  const lanes = {};
  for (const p of withLanes) {
    const netWorthAt10 = interpolateSnapshotField(p.raw.stats, 600, "net_worth");
    const damageAt10 = interpolateSnapshotField(p.raw.stats, 600, "player_damage");
    const deathsAt10 = interpolateSnapshotField(p.raw.stats, 600, "deaths");
    if (!lanes[p.lane]) lanes[p.lane] = [];
    lanes[p.lane].push({
      account_id: p.account_id, nickname: SQUAD_MAP[p.account_id] || null,
      hero: HERO_DICTIONARY[p.hero_id] || `Unknown (${p.hero_id})`,
                       hero_id: p.hero_id,
                       hero_emoji: heroEmojiTag(p.hero_id),
                       team: p.team,
                       net_worth_at_10min: netWorthAt10 ?? 0,
                       damage_at_10min: damageAt10 ?? 0, // NEW: hero damage dealt by 10:00
                       deaths_at_10min: deathsAt10 ?? 0  // NEW: deaths by 10:00
    });
  }

  const laneWinners = Object.entries(lanes).map(([lane, laners]) => {
    const byTeam = {};
    for (const l of laners) {
      if (!byTeam[l.team]) byTeam[l.team] = { team: l.team, total_net_worth_at_10min: 0, total_damage_at_10min: 0, total_deaths_at_10min: 0, players: [] };
      byTeam[l.team].total_net_worth_at_10min += l.net_worth_at_10min;
      byTeam[l.team].total_damage_at_10min += l.damage_at_10min;
      byTeam[l.team].total_deaths_at_10min += l.deaths_at_10min;
      byTeam[l.team].players.push(l);
    }
    const teams = Object.values(byTeam).sort((a, b) => b.total_net_worth_at_10min - a.total_net_worth_at_10min);
    const isSolo = laners.length === 2;
    const margin = teams.length > 1 ? teams[0].total_net_worth_at_10min - teams[1].total_net_worth_at_10min : null;
    const smallerSideNetWorth = teams.length > 1 ? Math.min(teams[0].total_net_worth_at_10min, teams[1].total_net_worth_at_10min) : null;
    const isDraw = margin != null && smallerSideNetWorth > 0 && (margin / smallerSideNetWorth) < LANE_DRAW_MARGIN_PCT;

    // NEW: attach hero_image to every laner - Gloat art for the winning
    // side, Critical art for the losing side, neutral card art on a Draw
    // (neither won nor lost).
    for (const t of teams) {
      const wonLane = !isDraw && t === teams[0];
      for (const l of t.players) {
        l.won_lane = isDraw ? null : wonLane;
        l.hero_image = isDraw ? (heroArt(l.hero_id, "card") || null) : (wonLane ? (heroArt(l.hero_id, "won") || null) : (heroArt(l.hero_id, "lost") || null));
      }
    }

    const winnerNames = teams[0]?.players.map(p => p.nickname || p.hero).join(" & ") || "Unknown";

    let summary;
    if (margin == null) {
      summary = `Lane ${lane} (${isSolo ? "1v1" : "2v2"}): not enough data to compare`;
    } else if (isDraw) {
      summary = `Lane ${lane} (${isSolo ? "1v1" : "2v2"}): Draw (within ${margin.toLocaleString()} souls at 10:00)`;
    } else {
      summary = `Lane ${lane} (${isSolo ? "1v1" : "2v2"}): ${teamLabel(teams[0]?.team)} won (${winnerNames}), up ${margin.toLocaleString()} souls at 10:00`;
    }

    return {
      lane: Number(lane),
                                                is_solo_lane: isSolo, // 1v1 lane vs a 2v2 lane
                                                lane_type: isSolo ? "1v1" : "2v2",
                                                is_draw: isDraw, // NEW
                                                winning_team: isDraw ? null : (teams[0]?.team ?? null),
                                                winning_team_label: isDraw ? "Draw" : teamLabel(teams[0]?.team),
                                                margin, // net worth advantage at the 10-minute mark
                                                teams,
                                                summary
    };
  });

  return {
    lane_winners: laneWinners,
    lane_winners_text: laneWinners.length > 0 ? laneWinners.map(l => l.summary).join("\n") : "No lane data available this match.", // ready-to-paste block
    note: null
  };
}
// ============================================================
// NEW: FAIRFAX TACTICAL BENTO IMAGE GENERATOR (SVG + PNG)
// ============================================================
function escapeXml(val) {
  if (val == null) return "";
  return String(val)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&apos;");
}

let persistentImgPack = null;
let persistentImgPackLoadedAt = 0;
let subrequestsUsedThisTurn = 0;
let skippedDueToBudgetThisTurn = 0;

// Runs async tasks 6 at a time (matching Cloudflare's 6-connection limit so timers NEVER expire in queue!)
async function runWithConcurrency(tasks, limit = 6) {
  const results = new Array(tasks.length);
  let idx = 0;
  async function worker() {
    while (idx < tasks.length) {
      const cur = idx++;
      results[cur] = await tasks[cur]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, () => worker()));
  return results;
}

async function loadPersistentImgPack(env, matchId = null, passNum = 1) {
  subrequestsUsedThisTurn = 0;
  skippedDueToBudgetThisTurn = 0;
  if (!persistentImgPack) persistentImgPack = {};

  // 1. Read from Cloudflare's local PoP Cache API (0ms instant consistency in Frankfurt)
  try {
    const edgeCache = caches?.default;
    if (edgeCache) {
      const cacheUrls = [
        "https://bento-cache.internal/master_pack_v92",
        matchId ? `https://bento-cache.internal/match_pack_v92_${matchId}` : null
      ].filter(Boolean);
      const cachedResps = await Promise.all(cacheUrls.map(u => edgeCache.match(u).catch(() => null)));
      for (const r of cachedResps) {
        if (r) {
          const fromEdge = await r.json();
          persistentImgPack = { ...fromEdge, ...persistentImgPack };
        }
      }
    }
  } catch (e) {}

  // 2. Merge from KV if needed
  const kvBinding = env?.DEADLOCK_KV ?? env?.KV;
  if (kvBinding && Object.keys(persistentImgPack).length < 60) {
    try {
      const keysToRead = [
        "assets:bento_img_pack:v92",
        matchId ? `match_pack:v92:${matchId}` : null
      ].filter(Boolean);
      const rawList = await Promise.all(keysToRead.map(k => kvBinding.get(k).catch(() => null)));
      for (const raw of rawList) {
        if (raw) {
          const fromKv = JSON.parse(raw);
          persistentImgPack = { ...fromKv, ...persistentImgPack };
        }
      }
    } catch (e) {}
  }

  for (const [k, v] of Object.entries(persistentImgPack)) {
    if (typeof v === "string" && v.startsWith("data:")) memoryCache.set(`img64:${k}`, v);
    else delete persistentImgPack[k];
  }
  return persistentImgPack;
}

async function savePersistentImgPack(env, matchId = null, passNum = 1) {
  if (!persistentImgPack || Object.keys(persistentImgPack).length === 0) return;

  // Keep master pack capped at 160 entries so JSON.stringify/parse stays < 2ms of CPU!
  const entries = Object.entries(persistentImgPack);
  const cappedPack = entries.length > 160
  ? Object.fromEntries(entries.slice(entries.length - 160))
  : persistentImgPack;
  const jsonStr = JSON.stringify(cappedPack);

  try {
    const edgeCache = caches?.default;
    if (edgeCache) {
      const headers = { "Content-Type": "application/json", "Cache-Control": "public, max-age=604800" };
      const cacheWrites = [
        edgeCache.put("https://bento-cache.internal/master_pack_v92", new Response(jsonStr, { headers }))
      ];
      if (matchId) {
        cacheWrites.push(
          edgeCache.put(`https://bento-cache.internal/match_pack_v92_${matchId}`, new Response(jsonStr, { headers }))
        );
      }
      await Promise.all(cacheWrites);
    }
  } catch (e) {}

  const kvBinding = env?.DEADLOCK_KV ?? env?.KV;
  // Master image pack: at most one KV write per 6h per isolate.
  if (kvBinding && Date.now() - persistentImgPackLoadedAt > 6 * 3600 * 1000) {
    try {
      const writes = [
        kvBinding.put("assets:bento_img_pack:v92", jsonStr, { expirationTtl: 86400 * 7 })
      ];

      await Promise.all(writes);
      persistentImgPackLoadedAt = Date.now();
    } catch (e) {}
  }
}

// Images are fetched through wsrv.nl RESIZED to the size they're drawn at:
// a 120 KB hero card becomes a ~10 KB thumbnail. That keeps the embedded SVG
// small and - more importantly on the free plan - keeps the base64 work well
// inside the 10 ms CPU limit, so the image doesn't die half-built.
// Fetches one image and returns it as a data: URI.
// Big hero art goes through wsrv.nl to be resized (keeps the SVG small and the
// CPU low); if wsrv fails for any reason we fall back to the original file.
// Small images (items, badges, icons) are fetched directly.
// IMPORTANT: failures are only remembered in memory for a few minutes and are
// NEVER saved to the KV image pack - a transient wsrv error used to be stored
// there as "404" for 7 days, which made portraits and items vanish.
const IMG_FAIL_TTL_MS = 5 * 60 * 1000;
async function fetchImageAsDataUri(srcUrl, maxBudget = 28, width = 128) {
  if (!srcUrl) return null;
  const viaWsrv = width >= 128;
  const key = viaWsrv ? `w${width}:${srcUrl}` : srcUrl;
  const cacheKey = `img64:${key}`;

  const mem = memoryCache.get(cacheKey);
  if (mem) {
    if (mem.startsWith?.("fail:")) { if (Date.now() - Number(mem.slice(5)) < IMG_FAIL_TTL_MS) return null; }
    else return mem;
  }
  const packed = persistentImgPack?.[key];
  if (packed && packed.startsWith("data:")) { memoryCache.set(cacheKey, packed); return packed; }

  const attempts = viaWsrv
    ? [`https://wsrv.nl/?url=${encodeURIComponent(srcUrl)}&w=${width}&h=${width * 2}&fit=inside&we&output=png`, srcUrl]
    : [srcUrl];
  for (const url of attempts) {
    if (subrequestsUsedThisTurn >= maxBudget) { skippedDueToBudgetThisTurn++; return null; }
    subrequestsUsedThisTurn += 1;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const resp = await fetch(url, { signal: controller.signal, redirect: "follow" });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const ct = (resp.headers.get("content-type") ?? "").toLowerCase();
      if (ct && !ct.startsWith("image/")) continue;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.byteLength < 100) continue;
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const mime = ct.startsWith("image/") ? ct.split(";")[0] : (url.endsWith(".webp") ? "image/webp" : "image/png");
      const dataUri = `data:${mime};base64,${btoa(binary)}`;
      memoryCache.set(cacheKey, dataUri);
      if (persistentImgPack) persistentImgPack[key] = dataUri;
      return dataUri;
    } catch (e) { /* try the next source */ }
  }
  memoryCache.set(cacheKey, `fail:${Date.now()}`);
  return null;
}


async function resolveFirstValidImage(candidates, maxBudget = 28, width = 128) {
  for (const url of candidates) {
    if (!url) continue;
    const uri = await fetchImageAsDataUri(url, maxBudget, width);
    if (uri) return uri;
  }
  return null;
}

function computeSoulSwingTimeline(players, matchDurationS) {
  const stampSet = new Set([0]);
  for (const p of players) {
    const snaps = Array.isArray(p.raw?.stats) ? p.raw.stats : [];
    for (const s of snaps) {
      if (s.time_stamp_s != null && s.time_stamp_s > 0) stampSet.add(s.time_stamp_s);
    }
  }
  if (matchDurationS > 0) stampSet.add(matchDurationS);
  const timestamps = [...stampSet].sort((a, b) => a - b);

  const points = timestamps.map(t => {
    let team0Souls = 0, team1Souls = 0;
    for (const p of players) {
      const nw = t === 0 ? 0 : (interpolateSnapshotField(p.raw?.stats, t, "net_worth") ?? p.net_worth ?? 0);
      if (p.team === 0) team0Souls += nw;
      else if (p.team === 1) team1Souls += nw;
    }
    return {
      time_s: t,
      time_formatted: fmtTime(t),
                                team0_souls: team0Souls,
                                team1_souls: team1Souls,
                                delta: team0Souls - team1Souls
    };
  });

  let maxTeam0Lead = 0, maxTeam1Lead = 0;
  for (const pt of points) {
    if (pt.delta > maxTeam0Lead) maxTeam0Lead = pt.delta;
    if (-pt.delta > maxTeam1Lead) maxTeam1Lead = -pt.delta;
  }

  return { points, max_team0_lead: maxTeam0Lead, max_team1_lead: maxTeam1Lead };
}

// ============================================================
// FAIRFAX COMBAT LOG IMAGE (v3) - built for a Discord embed
// ============================================================
// Read from the CLICKED player's point of view: result, Gloat/Critical art
// and headline numbers sit in a large banner readable at Discord's ~520px
// embed width; their team is always the LEFT column (YOUR TEAM). Objective
// control (Rejuvenators, Guardians, Walkers...) comes from Valve's exact
// match records. Without a viewer, the winning team's top player is used.
function errorCardSvg(message, matchId) {
  // Same leather / paper / brass look as every other image (2400 x 1200).
  const words = String(message).split(/\s+/), lines = [];
  for (const w of words) { const last = lines[lines.length - 1]; if (last && (last + " " + w).length <= 58) lines[lines.length - 1] = last + " " + w; else lines.push(w); }
  const SERIF = "DejaVu Serif, Georgia, serif", SANS = "DejaVu Sans, Arial, sans-serif", MONO = "DejaVu Sans Mono, monospace";
  const id = matchId ? String(matchId) : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2400 1200" width="2400" height="1200">`
    + `<rect width="2400" height="1200" fill="#2A1C13"/><rect x="24" y="24" width="2352" height="1152" rx="6" fill="#E6D8BD"/>`
    + `<rect x="40" y="40" width="2320" height="1120" fill="none" stroke="#B08A3E" stroke-width="3"/><rect x="50" y="50" width="2300" height="1100" fill="none" stroke="#B08A3E" stroke-width="1"/>`
    + `<text x="70" y="96" fill="#1C140D" font-size="30" font-weight="bold" letter-spacing="8" font-family="${SERIF}">FAIRFAX INDUSTRIES</text>`
    + `<text x="70" y="134" fill="#4A3C2C" font-size="24" font-style="italic" font-family="${SERIF}">Squad ledger</text>`
    + `<rect x="64" y="156" width="2272" height="3" fill="#1C140D"/>`
    + `<g transform="rotate(-4 1200 330)"><rect x="700" y="250" width="1000" height="150" rx="10" fill="none" stroke="#9A2B22" stroke-width="8"/><text x="1200" y="352" text-anchor="middle" fill="#9A2B22" font-size="84" font-weight="bold" letter-spacing="10" font-family="${SANS}">FILE NOT READY</text></g>`
    + lines.slice(0, 6).map((l, k) => `<text x="1200" y="${540 + k * 64}" text-anchor="middle" fill="#1C140D" font-size="46" font-family="${SERIF}">${escapeXml(l)}</text>`).join("")
    + (id ? `<rect x="${1200 - (id.length * 21 + 190) / 2}" y="${570 + Math.min(6, lines.length) * 64}" width="${id.length * 21 + 190}" height="62" rx="6" fill="#2A1C13"/><text x="1200" y="${613 + Math.min(6, lines.length) * 64}" text-anchor="middle" fill="#D9B866" font-size="32" font-weight="bold" letter-spacing="3" font-family="${MONO}">MATCH ${escapeXml(id)}</text>` : "")
    + `<text x="1200" y="1110" text-anchor="middle" fill="#7A6A52" font-size="28" font-style="italic" font-family="${SERIF}">Open it again in a few minutes - the picture updates by itself.</text>`
    + `</svg>`;
}

async function buildBentoMatchSvg(result, viewer, env, ctx, maxFetchBudget = 28, passNum = 1, layout = "card") {
  const W = 1200, PAD = 20, GAP = 16;
  const COL_W = (W - PAD * 2 - GAP) / 2; // 572
  await loadPersistentImgPack(env, result.match_id, passNum);
  await ensureOfficialHeroArt(env, ctx);
  const rankPngs = await getRankBadgePngMap(env, ctx).catch(() => ({}));

  const board = result.scoreboard ?? [];
  const winTeam = result.winning_team;
  const focus = viewer
    ?? board.find(p => p.official_mvp_rank === 1)
    ?? board.filter(p => p.team === winTeam).sort((a, b) => a.rank - b.rank)[0]
    ?? board[0];
  const isViewer = !!viewer;
  const myTeam = focus?.team ?? 0;
  const enemyTeam = myTeam === 0 ? 1 : 0;
  const won = focus ? focus.team === winTeam : null;
  const sign = myTeam === 0 ? 1 : -1; // team0-minus-team1 -> "my team" perspective

  // ---------- palette (Fairfax parchment) ----------
  const C = {
    bg: "#8E7C60", panel: "#C3B59D", inner: "#D6CAB5", card: "#CABDA5", focus: "#E9DEC9", squad: "#DED2BB",
    ink: "#120E0A", muted: "#3D342A", faint: "#6A5E4C", line: "#7A6E5B",
    hk: "#A85915", am: "#1D5D8A", win: "#2E6F40", loss: "#9E2A22", gold: "#D4AF37", white: "#FFFFFF"
  };
  const teamColor = t => t === 0 ? C.hk : C.am;
  const MY = teamColor(myTeam), EN = teamColor(enemyTeam);
  const RESULT = won ? C.win : C.loss;
  const SANS = "DejaVu Sans, Arial, sans-serif";
  const MONO = "DejaVu Sans Mono, monospace";
  const esc = escapeXml;
  const k1 = n => `${(Number(n || 0) / 1000).toFixed(1)}k`;
  const cut = (str, n) => { const t = String(str ?? ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  const T = (x, y, txt, o = {}) => `<text x="${x}" y="${y}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""} fill="${o.fill ?? C.ink}" font-size="${o.size ?? 14}" font-weight="${o.weight ?? "bold"}" font-family="${o.font ?? MONO}"${o.ls ? ` letter-spacing="${o.ls}"` : ""}${o.extra ?? ""}>${o.raw ? txt : esc(txt)}</text>`;

  // ---------- images ----------
  const portraitUri = {};
  const itemUri = {};
  const itemUrls = new Map();
  for (const p of board) for (const it of (p.items ?? []).slice(0, 12)) {
    const u = it.item_image_png ?? it.item_image;
    if (it.item_id && u && !itemUrls.has(it.item_id)) itemUrls.set(it.item_id, u);
  }
  const avgBadge = result.average_badge ?? {};
  let focusArtUri = null, rejuvUri = null;
  // Game icons for the timelines, from your GitHub repo (same folder as Rejuvenator.png).
  // Any that are missing fall back to drawn shapes.
  const objIcons = {};
  const badgeUri = {};
  const tasks = [
    async () => { if (focus) focusArtUri = await resolveFirstValidImage([heroArt(focus.hero_id, won ? "won" : "lost"), heroArt(focus.hero_id, "card")], maxFetchBudget, 480); },
    ...board.map(p => async () => { portraitUri[p.hero_id] = await resolveFirstValidImage([heroArt(p.hero_id, "card"), heroArt(p.hero_id, "won")], maxFetchBudget, 200); }),
    // The match MVP's scoreboard portrait uses the Gloat art.
    ...board.filter(p => p.official_mvp_rank === 1).map(p => async () => { portraitUri[`mvp:${p.hero_id}`] = await resolveFirstValidImage([heroArt(p.hero_id, "won"), heroArt(p.hero_id, "card")], maxFetchBudget, 200); }),
    async () => { rejuvUri = await fetchImageAsDataUri(REJUVENATOR_IMAGE_URL, maxFetchBudget, 64); },
    ...[...itemUrls.entries()].map(([id, u]) => async () => { const d = await fetchImageAsDataUri(u, maxFetchBudget, 64); if (d) itemUri[id] = d; }),
    ...[0, 1].map(t => async () => { const u = rankBadgePng(rankPngs, avgBadge[t]); if (u) badgeUri[t] = await fetchImageAsDataUri(u, maxFetchBudget, 64); }),
    ...[...new Set(board.map(p => p.rank_badge).filter(Boolean))].map(b => async () => { const u = rankBadgePng(rankPngs, b); if (u) badgeUri[`b${b}`] = await fetchImageAsDataUri(u, maxFetchBudget, 64); }),
    ...Object.entries(TIMELINE_ICON_FILES).map(([k, f]) => async () => { const d = await fetchImageAsDataUri(`${BASE_URL}${f}`, maxFetchBudget, 48); if (d) objIcons[k] = d; })
  ];
  await runWithConcurrency(tasks, 6);
  if (subrequestsUsedThisTurn > 0) await savePersistentImgPack(env, result.match_id, passNum);

  let defs = "";
  let clipN = 0;
  // Draws an image (or initials) clipped to a rounded rect.
  function framed(uri, name, x, y, w, h, r = 4) {
    const id = `c${clipN++}`;
    defs += `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath>`;
    if (uri) return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="#9E8D72"/><image href="${uri}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"/>`;
    const ini = String(name ?? "?").split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase();
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="#9E8D72"/>${T(x + w / 2, y + h / 2 + w / 8, ini, { anchor: "middle", size: Math.round(w / 3) })}`;
  }
  // Rejuvenator icon (your Rejuvenator.png from the GitHub repo) on a team-coloured disc.
  function rejuvIcon(cx, cy, size, team) {
    const disc = `<circle cx="${cx}" cy="${cy}" r="${size / 2 + 2}" fill="${teamColor(team)}" stroke="${C.ink}" stroke-width="1.2"/>`;
    return rejuvUri ? disc + `<image href="${rejuvUri}" x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid meet"/>`
      : disc + T(cx, cy + 4, "R", { anchor: "middle", fill: C.white, size: Math.round(size * 0.55) });
  }

  // ---------- derived numbers ----------
  // Lanes as shown in game, top to bottom: Yellow, Blue, Green.
  // assigned_lane ids 1 / 4 / 6 (id 6 is named "Purple" in Valve's data; it's the green lane in game).
  const LANE_THEME = { 1: ["YELLOW", "#9C7A23", "#E2D3AE"], 4: ["BLUE", "#2B5B7C", "#BCCBD6"], 6: ["GREEN", "#3D6B47", "#C6D2BC"] };
  const LANE_ORDER = { 1: 0, 4: 1, 6: 2 };
  const laneIdx = l => LANE_ORDER[l] ?? 9;
  // Scoreboard order = in-game order: by lane, then player slot. Rating shows who played best.
  const teamOf = t => board.filter(p => p.team === t).sort((a, b) => laneIdx(a.lane) - laneIdx(b.lane) || (a.player_slot ?? 99) - (b.player_slot ?? 99));
  const mine = teamOf(myTeam), theirs = teamOf(enemyTeam);
  const sum = (arr, f) => arr.reduce((a, p) => a + (p[f] || 0), 0);
  const durMin = Math.max(1, (result.match_duration_s || 60) / 60);
  const maxDmg = Math.max(1, ...board.map(p => p.hero_damage || 0));
  const maxNw = Math.max(1, ...board.map(p => p.net_worth || 0));
  const pts = (result.soul_timeline?.points ?? []).map(p => ({ t: p.time_s, d: sign * p.delta }));

  // Story of the match, from the focus player's side.
  let story = null;
  if (pts.length >= 2) {
    const final = pts[pts.length - 1].d;
    const minLead = Math.min(...pts.map(p => p.d)), maxLead = Math.max(...pts.map(p => p.d));
    if (won && minLead <= -6000) story = { t: `COMEBACK FROM −${k1(-minLead)}`, bg: C.win };
    else if (!won && maxLead >= 6000) story = { t: `THROWN FROM +${k1(maxLead)}`, bg: C.loss };
    else if (Math.abs(final) <= 3000) story = { t: "NAIL-BITER", bg: C.faint };
    else if (won && minLead > -2000 && final >= 10000) story = { t: "STOMP", bg: C.win };
    else if (!won && maxLead < 2000 && final <= -10000) story = { t: "GOT STOMPED", bg: C.loss };
  }

  // Best laner at 10:00.
  const lanes = (result.lane_winners ?? []).slice().sort((a, b) => laneIdx(a.lane) - laneIdx(b.lane)).slice(0, 3);
  const wonLaneHeroes = new Set();
  for (const ln of lanes) for (const t of (ln.teams ?? [])) for (const lp of (t.players ?? [])) if (lp.won_lane) wonLaneHeroes.add(lp.hero_id);
  let bestLaner = null;
  for (const p of board) {
    const L = p.lane_10m ?? {};
    const score = (L.souls ?? 0) / 100 + (L.kills ?? 0) * 15 + (L.assists ?? 0) * 7 - (L.deaths ?? 0) * 12
      + (L.dmg ?? 0) / 200 + (L.obj ?? 0) / 125 + (L.denies ?? 0) * 2 + (wonLaneHeroes.has(p.hero_id) ? 15 : 0);
    if (!bestLaner || score > bestLaner.score) bestLaner = { ...p, score, L };
  }
  let focusLane = null;
  for (const ln of lanes) {
    if (!(ln.teams ?? []).some(t => t.team === myTeam && (t.players ?? []).some(lp => lp.hero_id === focus?.hero_id))) continue;
    focusLane = ln.is_draw ? { t: "LANE DRAW", bg: C.faint } : ln.winning_team === myTeam ? { t: `LANE WON +${k1(ln.margin)}`, bg: C.win } : { t: `LANE LOST −${k1(ln.margin)}`, bg: C.loss };
  }

  // Party groups (2+ players sharing a non-zero party id) get a shared marker.
  const PARTY_COLORS = ["#6C3FA0", "#0F7C7C", "#B03A7A", "#5A6E1A"];
  const partyGroups = {};
  for (const p of board) if (p.party) (partyGroups[`${p.team}:${p.party}`] ??= []).push(p);
  const partyColor = {};
  Object.entries(partyGroups).filter(([, ps]) => ps.length >= 2).forEach(([k], i) => { partyColor[k] = PARTY_COLORS[i % PARTY_COLORS.length]; });

  if (layout === "card") {
    return buildDiscordCard({ result, board, focus, isViewer, myTeam, enemyTeam, won, mine, theirs, C, teamColor, MY, EN, RESULT, SANS, MONO, T, k1, cut, framed, rejuvIcon, getDefs: () => defs, focusArtUri, portraitUri, itemUri, story, focusLane, bestLaner, partyColor, durMin });
  }

  if (layout === "full" || layout === "wide") {
    return buildLedgerSvg({ result, board, focus, isViewer, myTeam, enemyTeam, won, mine, theirs, pts, story, lanes, bestLaner, focusLane, partyColor, durMin, avgBadge, badgeUri, rejuvUri, focusArtUri, portraitUri, itemUri, objIcons, wide: layout === "wide" });
  }

  let svg = "";
  let y0 = 16;

  // ---------- 1. brand strip ----------
  const date = (() => {
    const t = result.match_start_time;
    const d = typeof t === "number" ? new Date(t * 1000) : (t ? new Date(t) : null);
    return d && !isNaN(d) ? d.toUTCString().slice(5, 16).toUpperCase() : null;
  })();
  const metaBits = [result.match_duration_formatted, result.match_mode_label?.toUpperCase(), date].filter(Boolean).join("  ·  ");
  svg += `<rect x="${PAD}" y="${y0}" width="${W - PAD * 2}" height="34" rx="4" fill="${C.ink}"/><rect x="${PAD}" y="${y0}" width="8" height="34" fill="${C.loss}"/>`
    + T(PAD + 20, y0 + 23, "FAIRFAX INDUSTRIES™ // COMBAT LOG", { fill: "#F4EFE6", size: 15, ls: 1 })
    + T(W - PAD - 14, y0 + 23, `CONTRACT ${result.match_id}  ·  ${metaBits}`, { anchor: "end", fill: "#CFC3AD", weight: "normal" });

  // ---------- 2. focus banner ----------
  const BY = y0 + 44, BH = 210;
  svg += `<rect x="${PAD}" y="${BY}" width="${W - PAD * 2}" height="${BH}" rx="6" fill="${C.panel}" stroke="${RESULT}" stroke-width="3"/>
  <rect x="${PAD}" y="${BY}" width="10" height="${BH}" rx="2" fill="${RESULT}"/>`;
  svg += framed(focusArtUri, focus?.hero, PAD + 18, BY + 10, 144, BH - 20, 5)
    + `<rect x="${PAD + 18}" y="${BY + 10}" width="144" height="${BH - 20}" rx="5" fill="none" stroke="${RESULT}" stroke-width="3"/>`;
  const TX = PAD + 180;
  svg += T(TX, BY + 70, won ? "VICTORY" : "DEFEAT", { fill: RESULT, size: 62, font: SANS, ls: 2 });
  svg += T(TX, BY + 112, cut(focus?.label ?? "", 16), { size: 30, font: SANS });
  svg += T(TX, BY + 140, isViewer ? `${focus?.hero ?? ""}  ·  Lvl ${focus?.hero_level ?? "?"}` : `${focus?.official_mvp_rank === 1 ? "MATCH MVP" : "TOP PLAYER"}  ·  ${focus?.hero ?? ""}`, { fill: C.muted, size: 18, font: SANS });
  // Fairfax paperwork stamp, in the free space right of the player name
  const out = OFF_MEM.v.set.has(String(result.match_id)), stamp = out ? "DOESN'T COUNT" : won ? "CONTRACT FULFILLED" : "CONTRACT DEFAULTED", INK = out ? C.loss : RESULT;   // teacup took it off the books
  const nameW = Math.min(16, String(focus?.label ?? "").length) * 19;
  svg += `<g transform="translate(${TX + Math.max(150, nameW + 24)},${BY + 112}) rotate(-7)" opacity="0.85"><rect x="0" y="-19" width="${stamp.length * 8.4 + 18}" height="27" rx="3" fill="none" stroke="${INK}" stroke-width="2.5"/>${T(9, 0, stamp, { fill: INK, size: 14, ls: 0.5 })}</g>`;
  // badge row
  const badges = [];
  // (rating rank among the 12 is only used for the tile subtitle)
  if (focus?.official_mvp_rank === 1) badges.push({ t: "★ MVP", bg: C.gold, fg: C.ink });
  else if (focus?.official_mvp_rank === 2 || focus?.official_mvp_rank === 3) badges.push({ t: "KEY PLAYER", bg: "#7A8A9B", fg: C.white });
  if (bestLaner && focus && bestLaner.hero_id === focus.hero_id) badges.push({ t: "★ BEST LANER", bg: C.gold, fg: C.ink });
  if (focusLane) badges.push({ ...focusLane, fg: C.white });
  if (story) badges.push({ ...story, fg: C.white });
  let bx = TX;
  for (const b of badges) {
    const w = 18 + b.t.length * 8.6;
    if (bx + w > PAD + 640) break;
    svg += `<rect x="${bx}" y="${BY + 160}" width="${w}" height="28" rx="4" fill="${b.bg}"/>` + T(bx + w / 2, BY + 179, b.t, { anchor: "middle", fill: b.fg, size: 13 });
    bx += w + 7;
  }
  // stat tiles
  const kda = focus ? `${focus.kills}/${focus.deaths}/${focus.assists}` : "-";
  const kdaRatio = focus ? ((focus.kills + focus.assists) / Math.max(1, focus.deaths)).toFixed(1) : "-";
  const tiles = [
    { label: "K / D / A", value: kda, sub: `KDA ${kdaRatio}` },
    { label: "SOULS", value: k1(focus?.net_worth), sub: `${Math.round((focus?.net_worth || 0) / durMin)}/min` },
    { label: "HERO DMG", value: k1(focus?.hero_damage), sub: `${Math.round((focus?.hero_damage || 0) / durMin)}/min` },
    { label: "GRADE", value: focus?.grade ?? "-", sub: `${focus?.rating != null ? Number(focus.rating).toFixed(1) : "-"} / 100`, color: focus?.grade_color }
  ];
  const TW = 126, TG = 8, TX0 = W - PAD - 16 - (TW * 4 + TG * 3);
  tiles.forEach((t, i) => {
    const x = TX0 + i * (TW + TG), y = BY + 16;
    const vs = t.value.length > 8 ? 22 : t.value.length > 6 ? 26 : 32;
    svg += `<rect x="${x}" y="${y}" width="${TW}" height="100" rx="5" fill="${C.inner}" stroke="${C.line}" stroke-width="1.5"/>`
      + T(x + TW / 2, y + 22, t.label, { anchor: "middle", fill: C.muted, size: 12 })
      + (t.color ? `<rect x="${x + 24}" y="${y + 30}" width="${TW - 48}" height="42" rx="5" fill="${t.color}"/>` : "")
      + T(x + TW / 2, y + 62, t.value, { anchor: "middle", size: t.color ? 30 : vs, font: SANS, fill: t.color ? (["#A8A8A8", "#F2B705", "#18C8F0"].includes(t.color) ? C.ink : C.white) : C.ink })
      + T(x + TW / 2, y + 87, t.sub, { anchor: "middle", fill: C.faint, size: 12 });
  });
  // team-vs-team line with average rank badges
  const vsY = BY + 132;
  const myKills = sum(mine, "kills"), enKills = sum(theirs, "kills");
  const sideBlock = (x, team, kills, souls, anchorEnd) => {
    const col = teamColor(team), bu = badgeUri[team];
    const bn = badgeName(avgBadge[team]);
    let out = "";
    const imgX = anchorEnd ? x - 34 : x;
    if (bu) out += `<image href="${bu}" x="${imgX}" y="${vsY}" width="34" height="34" preserveAspectRatio="xMidYMid meet"/>`;
    const tx = anchorEnd ? (bu ? x - 40 : x) : (bu ? x + 40 : x);
    out += T(tx, vsY + 15, `${kills} KILLS · ${k1(souls)}`, { anchor: anchorEnd ? "end" : "start", fill: col, size: 14 });
    out += T(tx, vsY + 31, bn ? `AVG ${bn.toUpperCase()}` : teamLabel(team).toUpperCase(), { anchor: anchorEnd ? "end" : "start", fill: C.faint, size: 11 });
    return out;
  };
  svg += sideBlock(TX0, myTeam, myKills, sum(mine, "net_worth"), false);
  svg += T(TX0 + (TW * 4 + TG * 3) / 2, vsY + 23, "VS", { anchor: "middle", fill: C.muted, size: 16 });
  svg += sideBlock(W - PAD - 16, enemyTeam, enKills, sum(theirs, "net_worth"), true);
  // nemesis + bans line
  const lowLine = [];
  const bans = (result.banned_heroes ?? []).map(b => b.hero).join(", ");
  if (bans) lowLine.push(`BANS: ${bans}`);
  svg += T(W - PAD - 16, BY + 194, lowLine.join("   "), { anchor: "end", fill: C.faint, size: 12 });
  if (isViewer && focus?.nemesis?.count >= 2) {
    const nx = TX0;
    svg += framed(portraitUri[focus.nemesis.hero_id], focus.nemesis.hero, nx, BY + 178, 22, 26, 3)
      + T(nx + 28, BY + 196, `NEMESIS: ${cut(focus.nemesis.nickname || focus.nemesis.hero, 14)} killed you ×${focus.nemesis.count}`, { fill: C.loss, size: 12 });
  }

  // Rejuvenator tally (exact from Valve's mid_boss list; gold-based guess only as fallback).
  const rc = result.rejuvenator_count ?? null, st = result.rejuvenator_steals ?? { 0: 0, 1: 0 };
  const rejuvMine = rc ? rc[myTeam] : (result.midboss_kills ?? []).filter(e => e.team === myTeam).length;
  const rejuvTheirs = rc ? rc[enemyTeam] : (result.midboss_kills ?? []).filter(e => e.team === enemyTeam).length;

  // ---------- 4a. soul lead chart ----------
  const MY_ = BY + BH + 12, MH = 270;
  const cx = PAD, cw = COL_W;
  svg += `<rect x="${cx}" y="${MY_}" width="${cw}" height="${MH}" rx="6" fill="${C.panel}" stroke="${C.ink}" stroke-width="1.5"/>` + T(cx + 16, MY_ + 26, "SOUL LEAD", { size: 15 });
  {
    const rx = cx + 128;
    const steal = (st[myTeam] || st[enemyTeam]) ? `  (${st[myTeam] || 0}–${st[enemyTeam] || 0} stolen)` : "";
    svg += rejuvIcon(rx + 10, MY_ + 21, 20, myTeam)
      + T(rx + 26, MY_ + 26, "REJUVS", { fill: C.muted, size: 12 })
      + T(rx + 82, MY_ + 27, String(rejuvMine), { fill: MY, size: 17, font: SANS })
      + T(rx + 98, MY_ + 26, "–", { fill: C.muted, size: 14 })
      + T(rx + 112, MY_ + 27, String(rejuvTheirs), { fill: EN, size: 17, font: SANS })
      + (steal ? T(rx + 126, MY_ + 26, steal, { fill: C.faint, size: 11, weight: "normal" }) : "");
  }
  if (pts.length >= 2) {
    const gx = cx + 54, gw = cw - 72, gy = MY_ + 42, gh = MH - 118;
    const tMax = Math.max(...pts.map(p => p.t), result.match_duration_s || 0, 60);
    const dAbs = Math.max(2000, ...pts.map(p => Math.abs(p.d)));
    const step = dAbs > 20000 ? 10000 : dAbs > 8000 ? 5000 : 2000;
    const dMax = Math.ceil(dAbs / step) * step;
    const X = t => gx + (t / tMax) * gw;
    const Y = d => gy + gh / 2 - (d / dMax) * (gh / 2);
    const line = pts.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.d).toFixed(1)}`).join(" ");
    const area = `${line} L${X(pts[pts.length - 1].t).toFixed(1)},${Y(0)} L${X(pts[0].t).toFixed(1)},${Y(0)} Z`;
    const final = pts[pts.length - 1].d;
    defs += `<clipPath id="ab"><rect x="${gx}" y="${gy}" width="${gw}" height="${gh / 2}"/></clipPath><clipPath id="be"><rect x="${gx}" y="${Y(0)}" width="${gw}" height="${gh / 2}"/></clipPath>
    <linearGradient id="gmy" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${MY}" stop-opacity="0.95"/><stop offset="1" stop-color="${MY}" stop-opacity="0.35"/></linearGradient>
    <linearGradient id="gen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${EN}" stop-opacity="0.35"/><stop offset="1" stop-color="${EN}" stop-opacity="0.95"/></linearGradient>`;
    svg += `<rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" fill="${C.inner}"/>`;
    for (const v of [dMax, dMax / 2, -dMax / 2, -dMax]) {
      svg += `<line x1="${gx}" y1="${Y(v)}" x2="${gx + gw}" y2="${Y(v)}" stroke="${C.line}" stroke-width="0.8" stroke-dasharray="3,4" opacity="0.6"/>` + T(gx - 6, Y(v) + 4, `${v > 0 ? "+" : "−"}${Math.abs(v / 1000)}k`, { anchor: "end", fill: C.faint, size: 11 });
    }
    for (let m = 10; m * 60 < tMax; m += 10) {
      svg += `<line x1="${X(m * 60)}" y1="${gy}" x2="${X(m * 60)}" y2="${gy + gh}" stroke="${C.line}" stroke-width="0.6" opacity="0.4"/>` + T(X(m * 60), gy + gh + 15, `${m}m`, { anchor: "middle", fill: C.faint, size: 11 });
    }
    svg += `<path d="${area}" fill="url(#gmy)" clip-path="url(#ab)"/><path d="${area}" fill="url(#gen)" clip-path="url(#be)"/>
    <line x1="${gx}" y1="${Y(0)}" x2="${gx + gw}" y2="${Y(0)}" stroke="${C.ink}" stroke-width="1.4"/>
    <path d="${line}" fill="none" stroke="${C.ink}" stroke-width="1.8" stroke-linejoin="round"/>`;
    // Rejuvenators at the exact claim time, on the claiming team's side
    const rejuvList = (result.rejuvenators ?? []).length
      ? result.rejuvenators.map(r => ({ team: r.team_claimed, t: r.time_s }))
      : (result.midboss_kills ?? []).filter(e => e.team != null).map(e => ({ team: e.team, t: ((e.window_start_s ?? 0) + (e.window_end_s ?? 0)) / 2 }));
    for (const r of rejuvList) {
      const up = r.team === myTeam, iy = up ? gy + 14 : gy + gh - 14;
      svg += rejuvIcon(X(r.t), iy, 18, r.team) + T(X(r.t), up ? iy + 22 : iy - 14, fmtTime(r.t), { anchor: "middle", fill: teamColor(r.team), size: 10 });
    }
    svg += T(cx + cw - 16, MY_ + 26, final >= 0 ? `+${k1(final)} AT END` : `−${k1(-final)} AT END`, { anchor: "end", fill: final >= 0 ? MY : EN, size: 14 })
      + T(gx + 6, gy + 13, "▲ YOU AHEAD", { fill: MY, size: 10 }) + T(gx + 6, gy + gh - 5, "▼ ENEMY AHEAD", { fill: EN, size: 10 });
  } else {
    svg += T(cx + cw / 2, MY_ + MH / 2, "No soul timeline for this match", { anchor: "middle", fill: C.faint, weight: "normal" });
  }
  // Rejuvenator log: when, who took it, and whether it was stolen
  // (stolen = the other team killed the Mid-Boss, this team grabbed the Rejuvenator).
  {
    const logY = MY_ + MH - 40;
    const list = (result.rejuvenators ?? []).slice(0, 4);
    svg += `<line x1="${cx + 12}" y1="${logY - 6}" x2="${cx + cw - 12}" y2="${logY - 6}" stroke="${C.line}" stroke-width="1" opacity="0.6"/>`;
    if (!list.length) {
      svg += T(cx + 16, logY + 20, rc ? "No Mid-Boss killed this match" : "Mid-Boss details not available for this match", { fill: C.faint, size: 12, weight: "normal" });
    } else {
      const slotW = (cw - 24) / Math.max(3, list.length);
      list.forEach((r, i) => {
        const x = cx + 12 + i * slotW, mineR = r.team_claimed === myTeam;
        const stolen = r.team_killed != null && r.team_killed !== r.team_claimed;
        const who = mineR ? (isViewer ? "YOUR TEAM" : teamLabel(myTeam).toUpperCase()) : (isViewer ? "ENEMY" : teamLabel(enemyTeam).toUpperCase());
        svg += `<rect x="${x + 2}" y="${logY}" width="${slotW - 6}" height="32" rx="4" fill="${C.inner}" stroke="${stolen ? C.loss : teamColor(r.team_claimed)}" stroke-width="${stolen ? 2 : 1.2}"/>`
          + rejuvIcon(x + 18, logY + 16, 16, r.team_claimed)
          + T(x + 32, logY + 14, fmtTime(r.time_s), { fill: C.muted, size: 11 })
          + T(x + 32, logY + 27, stolen ? `${who} STOLE IT` : `${who} TOOK IT`, { fill: stolen ? C.loss : teamColor(r.team_claimed), size: 10 });
      });
    }
  }

  // ---------- 4b. lanes @ 10:00 ----------
  const lx = PAD + COL_W + GAP, lw = COL_W;
  svg += `<rect x="${lx}" y="${MY_}" width="${lw}" height="${MH}" rx="6" fill="${C.panel}" stroke="${C.ink}" stroke-width="1.5"/>` + T(lx + 16, MY_ + 26, "LANES @ 10:00", { size: 15 });
  if (bestLaner) {
    const L = bestLaner.L;
    svg += `<rect x="${lx + lw - 262}" y="${MY_ + 9}" width="248" height="24" rx="4" fill="${C.gold}"/>` + T(lx + lw - 138, MY_ + 26, `★ BEST LANER: ${cut(bestLaner.label, 11)} ${L.kills ?? 0}/${L.deaths ?? 0}/${L.assists ?? 0}`, { anchor: "middle", size: 12 });
  }
  // Lane colours as they are in the current map (yellow / green / blue).
  const laneH = lanes.length >= 4 ? 42 : 66, laneGap = lanes.length >= 4 ? 4 : 8;
  lanes.forEach((ln, i) => {
    const y = MY_ + 42 + i * (laneH + laneGap), h = laneH;
    const [lname, lcol, lbg] = LANE_THEME[ln.lane] ?? [`LANE ${ln.lane}`, C.faint, C.inner];
    const myT = (ln.teams ?? []).find(t => t.team === myTeam) ?? { players: [], total_net_worth_at_10min: 0 };
    const enT = (ln.teams ?? []).find(t => t.team === enemyTeam) ?? { players: [], total_net_worth_at_10min: 0 };
    const hasFocus = myT.players.some(p => p.hero_id === focus?.hero_id);
    const res = ln.is_draw ? ["DRAW", C.faint] : ln.winning_team === myTeam ? [`WON +${k1(ln.margin)}`, C.win] : [`LOST −${k1(ln.margin)}`, C.loss];
    svg += `<rect x="${lx + 10}" y="${y}" width="${lw - 20}" height="${h}" rx="4" fill="${lbg}" stroke="${hasFocus ? C.ink : lcol}" stroke-width="${hasFocus ? 2.5 : 1.2}"/><rect x="${lx + 10}" y="${y}" width="7" height="${h}" rx="2" fill="${lcol}"/>`;
    const fh = h - 10, fw = Math.round(fh * 0.76);
    const face = (lp, x, team) => {
      const star = bestLaner && lp.hero_id === bestLaner.hero_id;
      return framed(portraitUri[lp.hero_id], lp.hero, x, y + 5, fw, fh, 3) + `<rect x="${x}" y="${y + 5}" width="${fw}" height="${fh}" rx="3" fill="none" stroke="${star ? C.gold : teamColor(team)}" stroke-width="${star ? 3 : 1.5}"/>`;
    };
    myT.players.slice(0, 2).forEach((lp, j) => { svg += face(lp, lx + 22 + j * (fw + 4), myTeam); });
    enT.players.slice(0, 2).forEach((lp, j) => { svg += face(lp, lx + lw - 16 - fw - j * (fw + 4), enemyTeam); });
    const nm = ps => ps.map(p => p.nickname || p.hero).join(" + ");
    const midL = lx + 30 + 2 * (fw + 4), midR = lx + lw - 24 - 2 * (fw + 4);
    svg += T(midL, y + 15, lname, { fill: lcol, size: 11 }) + T(midR, y + 15, res[0], { anchor: "end", fill: res[1], size: 13 });
    const tot = Math.max(1, myT.total_net_worth_at_10min + enT.total_net_worth_at_10min);
    const bw = midR - midL, myW = Math.round(bw * Math.min(0.85, Math.max(0.15, myT.total_net_worth_at_10min / tot)));
    const barY = y + (h >= 50 ? 23 : 20);
    svg += `<rect x="${midL}" y="${barY}" width="${bw}" height="7" rx="3" fill="${EN}"/><rect x="${midL}" y="${barY}" width="${myW}" height="7" rx="3" fill="${MY}"/>`
      + T(midL, y + h - 7, `${cut(nm(myT.players), 17)} ${k1(myT.total_net_worth_at_10min)}`, { fill: MY, size: 11, font: SANS })
      + T(midR, y + h - 7, `${k1(enT.total_net_worth_at_10min)} ${cut(nm(enT.players), 17)}`, { anchor: "end", fill: EN, size: 11, font: SANS });
  });

  // ---------- 5. scoreboard: YOUR TEAM left, ENEMY right ----------
  const SY = MY_ + MH + 14, RH = 100, RG = 6;
  const slotColor = s => s === "weapon" ? "#D66822" : s === "vitality" ? "#34824B" : s === "spirit" ? "#7D3D9B" : "#6E6250";
  const column = (players, x, team, title) => {
    const tc = teamColor(team), isWin = team === winTeam;
    let out = `<rect x="${x}" y="${SY}" width="${COL_W}" height="40" rx="5" fill="${tc}"/>`
      + T(x + 14, SY + 26, `${title}${isWin ? "  ★ WON" : ""}`, { fill: C.white, size: 15 })
      + T(x + COL_W - 14, SY + 26, `${sum(players, "kills")} K · ${k1(sum(players, "net_worth"))} · ${k1(sum(players, "hero_damage"))} DMG`, { anchor: "end", fill: "#F4EFE6", size: 12 });
    players.slice(0, 6).forEach((p, i) => {
      const y = SY + 48 + i * (RH + RG);
      const isFocus = focus && p.account_id === focus.account_id && p.hero_id === focus.hero_id;
      const fill = isFocus ? C.focus : p.is_squad_member ? C.squad : C.card;
      const isMvp = p.official_mvp_rank === 1;
      const stroke = isFocus ? RESULT : isMvp ? C.gold : p.is_squad_member ? C.loss : C.line;
      const [, laneCol] = LANE_THEME[p.lane] ?? ["", C.faint];
      out += `<rect x="${x}" y="${y}" width="${COL_W}" height="${RH}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="${isFocus ? 3 : p.is_squad_member || isMvp ? 2 : 1}"/>`;
      // lane colour strip (in-game lane order), then the grade chip
      out += `<rect x="${x + 2}" y="${y + 2}" width="6" height="${RH - 4}" rx="2" fill="${laneCol}"/>`;
      const gc = p.grade_color || C.ink, gDark = ["#A8A8A8", "#F2B705", "#18C8F0"].includes(gc);
      out += `<rect x="${x + 13}" y="${y + 26}" width="36" height="34" rx="4" fill="${gc}"/>` + T(x + 31, y + 50, p.grade ?? "-", { anchor: "middle", fill: gDark ? C.ink : C.white, size: String(p.grade ?? "").length > 1 ? 14 : 16, font: SANS });
      const pk = p.party ? partyColor[`${p.team}:${p.party}`] : null;
      if (pk) out += `<rect x="${x + 14}" y="${y + 68}" width="34" height="14" rx="3" fill="${pk}"/>` + T(x + 31, y + 79, "PARTY", { anchor: "middle", fill: C.white, size: 8 });
      out += framed(portraitUri[p.hero_id], p.hero, x + 54, y + 8, 62, 84, 4)
        + `<rect x="${x + 54}" y="${y + 8}" width="62" height="84" rx="4" fill="none" stroke="${isMvp ? C.gold : C.line}" stroke-width="${isMvp ? 2.5 : 1}"/>`;
      if (p.official_mvp_rank === 1) out += `<rect x="${x + 54}" y="${y + 78}" width="62" height="14" rx="2" fill="${C.gold}"/>` + T(x + 85, y + 89, "★ MVP", { anchor: "middle", size: 10 });
      else if (p.official_mvp_rank === 2 || p.official_mvp_rank === 3) out += `<rect x="${x + 54}" y="${y + 78}" width="62" height="14" rx="2" fill="#7A8A9B"/>` + T(x + 85, y + 89, "KEY PLAYER", { anchor: "middle", fill: C.white, size: 8.5 });
      const ix = x + 126, iw = 212;
      const nameSize = String(p.label).length > 11 ? 16 : 20;
      out += T(ix, y + 28, cut(p.label, 14), { fill: p.is_squad_member ? C.loss : C.ink, size: nameSize, font: SANS })
        + `<rect x="${ix + iw - 50}" y="${y + 10}" width="50" height="24" rx="4" fill="${C.ink}"/>` + T(ix + iw - 25, y + 27, String(Math.round(p.rating ?? p.performance_score)), { anchor: "middle", fill: C.white, size: 13 })
        + T(ix, y + 55, `${p.kills}/${p.deaths}/${p.assists}`, { size: 19 })
        + T(ix + iw, y + 54, cut(p.is_squad_member ? `${p.hero} · L${p.hero_level}` : `Lvl ${p.hero_level}`, 18), { anchor: "end", fill: C.muted, size: 12, font: SANS });
      // souls + damage as labelled bars (relative to the best in the match)
      const bar = (by, val, max, col, label) => `<rect x="${ix}" y="${by}" width="${iw}" height="12" rx="3" fill="#B4A492" opacity="0.6"/><rect x="${ix}" y="${by}" width="${Math.max(4, iw * val / max)}" height="12" rx="3" fill="${col}" opacity="0.9"/>`
        + T(ix + 4, by + 10, label, { fill: C.white, size: 9.5 });
      out += bar(y + 64, p.net_worth, maxNw, C.hk, `${k1(p.net_worth)} SOULS`) + bar(y + 80, p.hero_damage, maxDmg, C.loss, `${k1(p.hero_damage)} DMG`);
      const items = (p.items ?? []).slice(0, 12);
      for (let s = 0; s < 12; s++) {
        const sx = x + 346 + (s % 6) * 37, sy = y + 10 + Math.floor(s / 6) * 42;
        const it = items[s];
        if (!it) { out += `<rect x="${sx}" y="${sy}" width="34" height="38" rx="3" fill="#B4A492" opacity="0.45"/>`; continue; }
        const col = slotColor(it.item_slot), uri = itemUri[it.item_id];
        out += `<rect x="${sx}" y="${sy}" width="34" height="38" rx="3" fill="${C.inner}" stroke="${col}" stroke-width="2"/>`;
        out += uri ? `<image href="${uri}" x="${sx + 3}" y="${sy + 3}" width="28" height="28" preserveAspectRatio="xMidYMid meet"/>`
          : T(sx + 17, sy + 22, String(it.item_name ?? "").split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase(), { anchor: "middle", size: 10 });
        if (it.item_tier) for (let d = 0; d < it.item_tier; d++) out += `<rect x="${sx + 5 + d * 7}" y="${sy + 33}" width="5" height="3" rx="1" fill="${col}"/>`;
      }
    });
    return out;
  };
  svg += column(mine, PAD, myTeam, isViewer ? `YOUR TEAM · ${teamLabel(myTeam).toUpperCase()}` : teamLabel(myTeam).toUpperCase());
  svg += column(theirs, PAD + COL_W + GAP, enemyTeam, isViewer ? `ENEMY · ${teamLabel(enemyTeam).toUpperCase()}` : teamLabel(enemyTeam).toUpperCase());

  const H = SY + 48 + 6 * RH + 5 * RG + 30;
  svg += T(W / 2, H - 12, "MVP / KEY PLAYER = the game's own pick  ·  GRADE & RATING (0-100) = performance vs this lobby  ·  rows in lane order: yellow, blue, green  ·  dots = item tier", { anchor: "middle", fill: "#EFE6D3", size: 11, weight: "normal" });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision" image-rendering="optimizeQuality">
  <defs>${defs}
  <pattern id="grain" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="${C.bg}"/><circle cx="1" cy="1" r="0.6" fill="#7F6E53" opacity="0.5"/><circle cx="4" cy="4" r="0.5" fill="#A08D70" opacity="0.5"/></pattern></defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="url(#grain)"/>
  <rect x="6" y="6" width="${W - 12}" height="${H - 12}" fill="none" stroke="${C.ink}" stroke-width="3"/>
  <rect x="11" y="11" width="${W - 22}" height="${H - 22}" fill="none" stroke="${RESULT}" stroke-width="1.2"/>
  ${svg}
  </svg>`;
}



// ------------------------------------------------------------
// LEDGER LAYOUT (v5 design) - the full match report.
// A Fairfax Industries case file: dark leather binding, aged ledger paper,
// brass art-deco rules. The hero banner is the one loud element (sunburst
// in team colour behind the hero art, poster-style result word); everything
// below is a quiet, ruled ledger so the numbers read cleanly.
// ------------------------------------------------------------
function buildLedgerSvg(o) {
  const { result, board, focus, isViewer, myTeam, enemyTeam, won, mine, theirs, pts, story, lanes, bestLaner, focusLane, partyColor, durMin, avgBadge, badgeUri, rejuvUri, focusArtUri, portraitUri, itemUri } = o;
  const W = 1200, M = 34;
  // WIDE (default for Discord): the report on the left, the scoreboard on the
  // right, so the image is landscape and Discord shows it far bigger.
  const WIDE = !!o.wide, DX = WIDE ? W - M - 10 : 0, WW = WIDE ? W + DX : W;
  const K = {
    leather: "#2A1C13", leather2: "#3B271A",
    paper: "#E6D8BD", paper2: "#DCCBAB", paper3: "#EFE4CF", rule: "#9C8763",
    ink: "#1C140D", muted: "#4A3C2C", faint: "#7A6A52",
    brass: "#B08A3E", brassLt: "#D9B866",
    hk: "#B0601B", am: "#24598A", win: "#2F6B3F", loss: "#9A2B22", oxblood: "#7A1F14", white: "#FFFDF7"
  };
  if (o.wide) { K.muted = "#3A2E21"; K.faint = "#5E4F3B"; }
  const tc = t => t === 0 ? K.hk : K.am;
  const MYC = tc(myTeam), ENC = tc(enemyTeam);
  const byRating = [...board].sort((a, b) => (b.rating ?? b.performance_score ?? 0) - (a.rating ?? a.performance_score ?? 0) || (a.official_mvp_rank || 99) - (b.official_mvp_rank || 99));
  const focusRank = focus ? byRating.indexOf(focus) + 1 : "-";
  const RES = won ? K.win : won === false ? K.loss : K.faint;
  const SERIF = "DejaVu Serif, Georgia, serif";
  const SANS = "DejaVu Sans, Arial, sans-serif";
  const MONO = "DejaVu Sans Mono, monospace";
  const esc = escapeXml;
  const k1 = n => `${(Number(n || 0) / 1000).toFixed(1)}k`;
  const cut = (s, n) => { const t = String(s ?? ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  const sum = (a, f) => a.reduce((x, p) => x + (p[f] || 0), 0);
  // Discord shrinks the wide image ~20%: small text gets a boost so it stays legible,
  // and thin/italic small text is drawn heavier.
  const fsz = (sz, nb) => !WIDE || nb ? sz : sz < 10 ? sz + 2.5 : sz < 12 ? sz + 2 : sz;
  const T = (x, y, txt, op = {}) => `<text x="${x}" y="${y}"${op.anchor ? ` text-anchor="${op.anchor}"` : ""} fill="${op.fill ?? K.ink}" font-size="${fsz(op.size ?? 14, op.nb)}" font-weight="${WIDE && (op.size ?? 14) < 12 && op.weight === "normal" ? "600" : (op.weight ?? "bold")}" font-family="${op.font ?? SANS}"${op.italic ? ` font-style="italic"` : ""}${op.ls ? ` letter-spacing="${op.ls}"` : ""}${op.op ? ` opacity="${op.op}"` : ""}${op.extra ?? ""}>${esc(txt)}</text>`;
  const lightGrade = c => ["#A8A8A8", "#F2B705", "#18C8F0"].includes(c);

  let defs = "", clipN = 0, svg = "";
  const clip = (x, y, w, h, r = 0) => { const id = `lc${clipN++}`; defs += `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath>`; return id; };
  const pic = (uri, name, x, y, w, h, r = 3) => {
    const id = clip(x, y, w, h, r);
    if (uri) return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${K.paper2}"/><image href="${uri}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"/>`;
    const ini = String(name ?? "?").split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase();
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${K.paper2}"/>` + T(x + w / 2, y + h / 2 + w / 9, ini, { anchor: "middle", size: Math.round(w / 3), font: SERIF, fill: K.muted });
  };
  // Scalloped wax seal (grades).
  const seal = (cx, cy, r, fill) => {
    const n = 20, p = [];
    for (let i = 0; i < n * 2; i++) { const a = (Math.PI * i) / n, rr = i % 2 ? r * 0.9 : r; p.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`); }
    return `<polygon points="${p.join(" ")}" fill="${fill}" stroke="${K.ink}" stroke-width="1.2" stroke-opacity="0.55"/><circle cx="${cx}" cy="${cy}" r="${r * 0.72}" fill="none" stroke="${K.white}" stroke-opacity="0.45" stroke-width="1"/>`;
  };
  const rejuv = (cx, cy, s, team) => `<circle cx="${cx}" cy="${cy}" r="${s / 2 + 2}" fill="${tc(team)}" stroke="${K.ink}" stroke-width="1"/>`
    + (rejuvUri ? `<image href="${rejuvUri}" x="${cx - s / 2}" y="${cy - s / 2}" width="${s}" height="${s}" preserveAspectRatio="xMidYMid meet"/>` : T(cx, cy + 4, "R", { anchor: "middle", fill: K.white, size: Math.round(s * 0.55) }));
  // Brass section heading with a rule running to the right edge of its panel.
  const heading = (x, y, w, txt, right = "") => T(x, y, txt, { font: SERIF, size: 19 })
    + `<line x1="${x + txt.length * 11.5 + 14}" y1="${y - 6}" x2="${x + w - (right ? right.length * 8 + 16 : 0)}" y2="${y - 6}" stroke="${K.brass}" stroke-width="1.2"/>`
    + (right ? T(x + w, y, right, { anchor: "end", font: MONO, size: 13, fill: K.muted }) : "");
  // Badges 2.0 tag: rarity-coloured pill with a little cut gem.
  // Legendary burns: molten-gold pill, a soft ember glow, a crown of flames and rising sparks.
  let legDefs = false;
  const legendFire = (x, y, w, h, seedStr) => {
    if (!legDefs) {
      legDefs = true;
      defs += `<linearGradient id="legFlame" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#FFF6C2"/><stop offset="0.3" stop-color="#FFC233"/><stop offset="0.68" stop-color="#F2601C"/><stop offset="1" stop-color="#B0200E" stop-opacity="0"/></linearGradient>`
        + `<linearGradient id="legCore" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#FFFFFF"/><stop offset="0.5" stop-color="#FFE68A"/><stop offset="1" stop-color="#FFB627" stop-opacity="0"/></linearGradient>`
        + `<linearGradient id="legGold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE899"/><stop offset="0.45" stop-color="#F0B53A"/><stop offset="1" stop-color="#B0661A"/></linearGradient>`
        + `<filter id="legGlow" x="-40%" y="-120%" width="180%" height="340%"><feGaussianBlur stdDeviation="5"/></filter>`;
    }
    let seed = [...seedStr].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 233280, 7);
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    let s = `<rect x="${x - 3}" y="${y - h * 0.15}" width="${w + 6}" height="${h * 1.15}" rx="${h * 0.6}" fill="#FF7A18" opacity="0.7" filter="url(#legGlow)"/>`;
    const base = y + h * 0.5, n = Math.max(4, Math.round(w / (h * 0.45)));
    const tongue = (fx, fh, fw, lean, fill, op) => `<path d="M${(fx - fw).toFixed(1)},${base} Q${(fx - fw * 0.35 + lean * 0.4).toFixed(1)},${(y - fh * 0.35).toFixed(1)} ${(fx + lean).toFixed(1)},${(y - fh).toFixed(1)} Q${(fx + fw * 0.45).toFixed(1)},${(y - fh * 0.3).toFixed(1)} ${(fx + fw).toFixed(1)},${base} Z" fill="${fill}" opacity="${op}"/>`;
    // outer flames along the top edge, taller towards the middle
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, mid = 1 - Math.abs(t - 0.5) * 1.2;
      const fx = x + h * 0.3 + t * (w - h * 0.6) + (rnd() - 0.5) * h * 0.2;
      s += tongue(fx, h * (0.35 + 0.45 * mid + rnd() * 0.3), h * (0.3 + rnd() * 0.12), (rnd() - 0.5) * h * 0.4, "url(#legFlame)", (0.8 + rnd() * 0.2).toFixed(2));
    }
    // licks curling round both ends
    s += tongue(x + h * 0.25, h * 0.55, h * 0.3, -h * 0.35, "url(#legFlame)", 0.9) + tongue(x + w - h * 0.25, h * 0.55, h * 0.3, h * 0.35, "url(#legFlame)", 0.9);
    // bright inner cores
    for (let i = 0; i < Math.max(2, Math.round(n * 0.6)); i++) {
      const fx = x + h * 0.5 + rnd() * (w - h);
      s += tongue(fx, h * (0.25 + rnd() * 0.3), h * 0.16, (rnd() - 0.5) * h * 0.2, "url(#legCore)", (0.75 + rnd() * 0.25).toFixed(2));
    }
    // sparks drifting up
    for (let i = 0; i < 6; i++) {
      s += `<circle cx="${(x + h * 0.4 + rnd() * (w - h * 0.8)).toFixed(1)}" cy="${(y - h * (0.45 + rnd() * 0.45)).toFixed(1)}" r="${(0.7 + rnd() * 1.1).toFixed(2)}" fill="${rnd() > 0.5 ? "#FFE27A" : "#FF9A2E"}" opacity="${(0.6 + rnd() * 0.4).toFixed(2)}"/>`;
    }
    return s;
  };
  const badgeTag = (x, y, b, h, fs) => {
    const w = Math.ceil(h * 0.95 + boldTextWidth(b.name, fs) + h * 0.55), r = h / 2, gx = x + h * 0.5, gy = y + h / 2, g = h * 0.24;
    const leg = b.tier === "legendary";
    return { w, s: (leg ? legendFire(x, y, w, h, b.id || b.name) : "")
      + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${leg ? "url(#legGold)" : b.color}"${leg ? ` stroke="#FFF3C4" stroke-width="1.6"` : ""}/>`
      + `<rect x="${x + 1.5}" y="${y + 1.5}" width="${w - 3}" height="${h * 0.42}" rx="${r - 1.5}" fill="#FFFFFF" opacity="${leg ? 0.28 : 0.16}"/>`
      + `<polygon points="${gx},${gy - g * 1.25} ${gx + g},${gy - g * 0.25} ${gx},${gy + g * 1.25} ${gx - g},${gy - g * 0.25}" fill="${leg ? "#FFFDF2" : "#FFFFFF"}" opacity="0.95"/>`
      + `<polygon points="${gx - g},${gy - g * 0.25} ${gx + g},${gy - g * 0.25} ${gx},${gy + g * 1.25}" fill="${leg ? "#E0571A" : b.color}" opacity="${leg ? 0.55 : 0.35}"/>`
      + T(x + h * 0.95, y + h / 2 + fs * 0.36, b.name, { size: fs, fill: leg ? "#2A1505" : (b.text_color || "#FFFFFF"), nb: true }) };
  };
  const ribbon = (x, y, txt, bg, fg) => {
    const w = Math.ceil(10 + boldTextWidth(txt, 13) + 26), h = 26;
    return { w, s: `<polygon points="${x},${y} ${x + w},${y} ${x + w - 8},${y + h / 2} ${x + w},${y + h} ${x},${y + h}" fill="${bg}"/>` + T(x + 10, y + 18, txt, { fill: fg, size: 13 }) };
  };

  // ---------- header ----------
  const date = (() => { const t = result.match_start_time; const d = typeof t === "number" ? new Date(t * 1000) : (t ? new Date(t) : null); return d && !isNaN(d) ? d.toUTCString().slice(5, 16) : null; })();
  let y = M + 10;
  svg += T(M + 14, y + 22, "FAIRFAX INDUSTRIES", { font: SERIF, size: 22, ls: 4 })
    + T(M + 400, y + 22, "Combat ledger", { font: SERIF, size: 16, italic: true, weight: "normal", fill: K.muted });
  const meta = [`#${result.match_id}`, result.match_duration_formatted, result.match_mode_label, result.average_rank_match ? `Avg ${result.average_rank_match}` : null, date].filter(Boolean);
  let mx = WW - M - 14;
  for (let i = meta.length - 1; i >= 0; i--) {
    svg += T(mx, y + 21, meta[i], { anchor: "end", font: MONO, size: 14, fill: K.muted, weight: i === 0 ? "bold" : "normal" });
    mx -= meta[i].length * 8.5 + 26;
    if (i > 0) svg += `<rect x="${mx + 9}" y="${y + 13}" width="6" height="6" transform="rotate(45 ${mx + 12} ${y + 16})" fill="${K.brass}"/>`;
  }
  y += 40;
  svg += `<line x1="${M}" y1="${y}" x2="${WW - M}" y2="${y}" stroke="${K.ink}" stroke-width="2"/><line x1="${M}" y1="${y + 4}" x2="${WW - M}" y2="${y + 4}" stroke="${K.brass}" stroke-width="1"/>`;

  const leftStart = svg.length;
  let figStart = 0;
  // ---------- hero banner ----------
  // Badges 2.0: the focus player's stamped badges get their own row of tags in the banner.
  const focusBadges = Array.isArray(focus?.badges) ? focus.badges : [];
  const BY = y + 18, BH = 252 + (focusBadges.length ? 40 : 0);
  {
    const ax = M, aw = 236;
    // sunburst behind the hero art
    const cid = clip(ax, BY, aw, BH, 4);
    defs += `<linearGradient id="lsky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${RES}" stop-opacity="0.85"/><stop offset="1" stop-color="${K.leather}"/></linearGradient>`;
    let rays = "";
    const ox = ax + aw / 2, oy = BY + BH + 30;
    for (let i = 0; i < 18; i++) {
      const a0 = Math.PI + (i / 18) * Math.PI, a1 = a0 + Math.PI / 36;
      rays += `<polygon points="${ox},${oy} ${(ox + 600 * Math.cos(a0)).toFixed(1)},${(oy + 600 * Math.sin(a0)).toFixed(1)} ${(ox + 600 * Math.cos(a1)).toFixed(1)},${(oy + 600 * Math.sin(a1)).toFixed(1)}" fill="${K.brassLt}" opacity="0.18"/>`;
    }
    svg += `<rect x="${ax + 4}" y="${BY + 5}" width="${aw}" height="${BH}" rx="5" fill="${K.leather}" opacity="0.22"/>`;
    svg += `<g clip-path="url(#${cid})"><rect x="${ax}" y="${BY}" width="${aw}" height="${BH}" fill="url(#lsky)"/>${rays}`
      + (focusArtUri ? `<image href="${focusArtUri}" x="${ax}" y="${BY}" width="${aw}" height="${BH}" preserveAspectRatio="xMidYMid slice"/>` : T(ax + aw / 2, BY + BH / 2, String(focus?.hero ?? "?"), { anchor: "middle", font: SERIF, size: 24, fill: K.white }))
      + `</g><rect x="${ax}" y="${BY}" width="${aw}" height="${BH}" rx="4" fill="none" stroke="${K.brass}" stroke-width="4"/><rect x="${ax + 6}" y="${BY + 6}" width="${aw - 12}" height="${BH - 12}" rx="2" fill="none" stroke="${K.brassLt}" stroke-width="1" opacity="0.7"/>`;

    const TX = ax + aw + 28;
    const word = won ? "VICTORY" : won === false ? "DEFEAT" : "MATCH";
    svg += T(TX + 3, BY + 78, word, { font: SERIF, size: 76, ls: 5, fill: K.ink, op: 0.18 })
      + T(TX, BY + 75, word, { font: SERIF, size: 76, ls: 5, fill: RES });
    svg += T(TX, BY + 122, cut(focus?.label ?? "", 15), { font: SERIF, size: 36 });
    svg += T(TX, BY + 150, isViewer ? (focus?.label === focus?.hero ? `Level ${focus?.hero_level ?? "?"}` : `${focus?.hero ?? ""}, level ${focus?.hero_level ?? "?"}`) : `${focus?.official_mvp_rank === 1 ? "Match MVP" : "Top player"} on ${focus?.hero ?? ""}`, { font: SERIF, size: 18, italic: true, weight: "normal", fill: K.muted });
    // contract stamp
    const out = OFF_MEM.v.set.has(String(result.match_id)), stamp = out ? "DOESN'T COUNT" : won ? "CONTRACT FULFILLED" : "CONTRACT DEFAULTED", INK = out ? K.loss : RES;   // teacup took it off the books
    const nameW = Math.min(15, String(focus?.label ?? "").length) * 26;
    svg += `<g transform="translate(${TX + Math.max(150, nameW + 26)},${BY + 118}) rotate(-8)" opacity="0.8"><rect x="0" y="-21" width="${stamp.length * 8.6 + 22}" height="30" rx="2" fill="none" stroke="${INK}" stroke-width="2.5"/><rect x="4" y="-17" width="${stamp.length * 8.6 + 14}" height="22" fill="none" stroke="${INK}" stroke-width="0.8"/>${T(11, 0, stamp, { fill: INK, size: 14, font: MONO, ls: 0.5 })}</g>`;
    // ribbons
    const rib = [];
    if (focus?.official_mvp_rank === 1) rib.push(["★ MVP", K.brass, K.ink]);
    else if (focus?.official_mvp_rank === 2 || focus?.official_mvp_rank === 3) rib.push(["Key player", "#5B6B7C", K.white]);
    if (bestLaner && focus && bestLaner.hero_id === focus.hero_id) rib.push(["★ Best laner", K.brass, K.ink]);
    if (focusLane) rib.push([focusLane.t.replace("LANE WON", "Lane won").replace("LANE LOST", "Lane lost").replace("LANE DRAW", "Lane draw"), focusLane.bg === "#2E6F40" ? K.win : focusLane.bg === "#9E2A22" ? K.loss : K.faint, K.white]);
    if (story) rib.push([story.t.charAt(0) + story.t.slice(1).toLowerCase().replace("−", "−"), story.bg === "#2E6F40" ? K.win : story.bg === "#9E2A22" ? K.loss : K.faint, K.white]);
    let rx = TX;
    for (const [t, bg, fg] of rib) { const r = ribbon(rx, BY + 170, t, bg, fg); if (rx + r.w > TX + 470) break; svg += r.s; rx += r.w + 8; }
    // badge tags in rarity colours, rarest first; whatever doesn't fit becomes "+N"
    if (focusBadges.length) {
      const lab = focusBadges.length > 1 ? "★ New badges" : "★ New badge";
      svg += T(TX, BY + 227, lab, { font: SERIF, italic: true, size: 14, fill: K.oxblood, nb: true });
      let bx = TX + lab.length * 7.6 + 12, shown = 0;
      const lim = TX + 476;
      for (let i = 0; i < focusBadges.length; i++) {
        const tag = badgeTag(bx, BY + 209, focusBadges[i], 26, 13);
        const restW = i < focusBadges.length - 1 ? 46 : 0;
        if (bx + tag.w + restW > lim && shown) break;
        svg += tag.s; bx += tag.w + 7; shown++;
      }
      if (shown < focusBadges.length) svg += `<rect x="${bx}" y="${BY + 209}" width="40" height="26" rx="13" fill="${K.ink}" opacity="0.85"/>` + T(bx + 20, BY + 227, `+${focusBadges.length - shown}`, { anchor: "middle", font: MONO, size: 13, fill: K.white, nb: true });
    }
    // nemesis + bans
    // dossier line: the focus player's extra numbers (fills the space under the ribbons)
    if (focus) {
      const facts = [
        ["Objective dmg", focus.obj_damage != null ? k1(focus.obj_damage) : null],
        ["Healing", focus.healing != null ? k1(focus.healing) : null],
        ["Accuracy", focus.overall_accuracy_pct != null ? `${focus.overall_accuracy_pct}%` : null],
        ["Last hits", focus.last_hits != null ? String(focus.last_hits) : null]
      ].filter(f => f[1] != null);
      let fx = TX;
      const fy = BY + 222 + (focusBadges.length ? 40 : 0);
      facts.forEach(([lab, val], i) => {
        if (fx + (lab.length * 7.4 + 8) + val.length * 8.6 > W - M - 400) return; // keep clear of the stats block
        if (i) { svg += `<rect x="${fx - 11}" y="${fy - 8}" width="5" height="5" transform="rotate(45 ${fx - 8.5} ${fy - 5.5})" fill="${K.brass}"/>`; }
        svg += T(fx, fy, lab, { font: SERIF, italic: true, weight: "normal", size: 13, fill: K.muted });
        fx += lab.length * 7.4 + 8;
        svg += T(fx, fy, val, { font: MONO, size: 14 });
        fx += val.length * 8.6 + 24;
      });
    }
    const lowY = BY + 246 + (focusBadges.length ? 40 : 0);
    if (isViewer && focus?.nemesis?.count >= 2) {
      svg += pic(portraitUri[focus.nemesis.hero_id], focus.nemesis.hero, TX, lowY - 18, 24, 28, 2)
        + T(TX + 32, lowY, `Nemesis: ${cut(focus.nemesis.nickname || focus.nemesis.hero, 14)} killed you ${focus.nemesis.count} times`, { fill: K.loss, size: 14, font: SERIF, italic: true });
    }

    figStart = svg.length;
    // ledger figures (2 x 2) with brass cross rules
    const GX = W - M - 380, GW = 380, GH = 150, gy0 = BY + 4;
    svg += `<rect x="${GX + 3}" y="${gy0 + 4}" width="${GW}" height="${GH}" rx="3" fill="${K.leather}" opacity="0.14"/>`;
    svg += `<rect x="${GX}" y="${gy0}" width="${GW}" height="${GH}" rx="3" fill="${K.paper3}" stroke="${K.rule}" stroke-width="1"/>`
      + `<line x1="${GX + GW / 2}" y1="${gy0 + 12}" x2="${GX + GW / 2}" y2="${gy0 + GH - 12}" stroke="${K.brass}" stroke-width="1"/>`
      + `<line x1="${GX + 12}" y1="${gy0 + GH / 2}" x2="${GX + GW - 12}" y2="${gy0 + GH / 2}" stroke="${K.brass}" stroke-width="1"/>`;
    const kdaR = focus ? ((focus.kills + focus.assists) / Math.max(1, focus.deaths)).toFixed(1) : "-";
    const cells = [
      ["Kills / deaths / assists", focus ? `${focus.kills}/${focus.deaths}/${focus.assists}` : "-", `KDA ${kdaR}`],
      ["Souls", k1(focus?.net_worth), `${Math.round((focus?.net_worth || 0) / durMin)} a minute`],
      ["Hero damage", k1(focus?.hero_damage), `${Math.round((focus?.hero_damage || 0) / durMin)} a minute`],
      null
    ];
    cells.forEach((c, i) => {
      const cx = GX + (i % 2) * (GW / 2) + 16, cy = gy0 + Math.floor(i / 2) * (GH / 2);
      if (c) {
        svg += T(cx, cy + 20, c[0], { font: SERIF, italic: true, weight: "normal", size: 13, fill: K.muted })
          + T(cx, cy + 52, c[1], { font: MONO, size: c[1].length > 7 ? 26 : 30 })
          + T(cx, cy + 68, c[2], { font: MONO, size: 11, weight: "normal", fill: K.faint });
      } else {
        const gc = focus?.grade_color ?? K.faint;
        const sx = cx + 32, sy = cy + 38;
        svg += seal(sx, sy, 30, gc) + T(sx, sy + 9, focus?.grade ?? "-", { anchor: "middle", font: SERIF, size: 26, fill: lightGrade(gc) ? K.ink : K.white })
          + T(cx + 74, cy + 24, "Grade", { font: SERIF, italic: true, weight: "normal", size: 13, fill: K.muted })
          + T(cx + 74, cy + 68, `#${focusRank} of ${board.length}`, { font: MONO, size: 11, weight: "normal", fill: K.faint })
          + T(cx + 74, cy + 52, `${focus?.rating != null ? Number(focus.rating).toFixed(1) : "-"}`, { font: MONO, size: 23 })
          + T(cx + 74 + String(focus?.rating != null ? Number(focus.rating).toFixed(1) : "-").length * 13.9 + 3, cy + 52, "/100", { font: MONO, size: 12, weight: "normal", fill: K.faint });
      }
    });
    // team vs team
    const vy = gy0 + GH + 30;
    const side = (team, kills, souls, alignEnd) => {
      const x = alignEnd ? W - M : GX, bu = badgeUri[team], bn = badgeName(avgBadge[team]);
      let out = "";
      const ix = alignEnd ? x - 36 : x;
      if (bu) out += `<image href="${bu}" x="${ix}" y="${vy - 26}" width="36" height="36" preserveAspectRatio="xMidYMid meet"/>`;
      const tx = alignEnd ? (bu ? x - 42 : x) : (bu ? x + 42 : x);
      out += T(tx, vy - 6, `${kills} kills  ${k1(souls)}`, { anchor: alignEnd ? "end" : "start", fill: tc(team), size: 13, font: MONO });
      out += T(tx, vy + 10, bn ? `avg ${bn}` : teamLabel(team), { anchor: alignEnd ? "end" : "start", fill: K.faint, size: 12, font: SERIF, italic: true, weight: "normal" });
      return out;
    };
    svg += side(myTeam, sum(mine, "kills"), sum(mine, "net_worth"), false)
      + T(GX + GW / 2, vy, "vs", { anchor: "middle", font: SERIF, italic: true, size: 18, fill: K.muted })
      + side(enemyTeam, sum(theirs, "kills"), sum(theirs, "net_worth"), true);
    const bans = (result.banned_heroes ?? []).map(b => b.hero).join(", ");
    if (bans) svg += T(GX + GW / 2, gy0 + GH + 76, `Banned: ${bans}`, { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 13, fill: K.muted });
  }

  const bannerEnd = svg.length;
  // ---------- soul lead + lanes ----------
  const PY = BY + BH + 22, PH = 330, PW = (W - M * 2 - 24) / 2;
  const rc = result.rejuvenator_count ?? null, st = result.rejuvenator_steals ?? {};
  const rMine = rc ? rc[myTeam] : (result.midboss_kills ?? []).filter(e => e.team === myTeam).length;
  const rTheirs = rc ? rc[enemyTeam] : (result.midboss_kills ?? []).filter(e => e.team === enemyTeam).length;
  const chartStart = svg.length;
  {
    const cx = M, cw = WIDE ? 800 : PW;
    const final = pts.length ? pts[pts.length - 1].d : 0;
    svg += heading(cx, PY + 4, cw, "Soul lead", pts.length >= 2 ? (final >= 0 ? `+${k1(final)} at end` : `−${k1(-final)} at end`) : "");
    // rejuvenator tally
    const stolen = (st[myTeam] || 0) + (st[enemyTeam] || 0);
    svg += rejuv(cx + 12, PY + 32, 18, myTeam) + T(cx + 28, PY + 37, `Rejuvenators`, { font: SERIF, italic: true, weight: "normal", size: 13, fill: K.muted })
      + T(cx + 128, PY + 38, `${rMine}`, { font: MONO, size: 16, fill: MYC }) + T(cx + 142, PY + 38, "–", { font: MONO, size: 14, fill: K.muted }) + T(cx + 156, PY + 38, `${rTheirs}`, { font: MONO, size: 16, fill: ENC })
      + (stolen ? T(cx + 176, PY + 37, `${st[myTeam] || 0}–${st[enemyTeam] || 0} stolen`, { font: MONO, size: 12, weight: "normal", fill: K.faint }) : "");
    if (pts.length >= 2) {
      const gx = cx + 44, gw = cw - 52, gy = PY + 52, gh = 150;
      const tMax = Math.max(...pts.map(p => p.t), result.match_duration_s || 0, 60);
      const dAbs = Math.max(2000, ...pts.map(p => Math.abs(p.d)));
      const step = dAbs > 40000 ? 20000 : dAbs > 20000 ? 10000 : dAbs > 8000 ? 5000 : 2000;
      const dMax = Math.ceil(dAbs / step) * step;
      const X = t => gx + (t / tMax) * gw, Y = d => gy + gh / 2 - (d / dMax) * (gh / 2);
      const line = pts.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.d).toFixed(1)}`).join(" ");
      const area = `${line} L${X(pts[pts.length - 1].t).toFixed(1)},${Y(0)} L${X(pts[0].t).toFixed(1)},${Y(0)} Z`;
      defs += `<clipPath id="lab"><rect x="${gx}" y="${gy}" width="${gw}" height="${gh / 2}"/></clipPath><clipPath id="lbe"><rect x="${gx}" y="${Y(0)}" width="${gw}" height="${gh / 2}"/></clipPath>`
        + `<linearGradient id="gUp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${MYC}" stop-opacity="0.95"/><stop offset="1" stop-color="${MYC}" stop-opacity="0.35"/></linearGradient>`
        + `<linearGradient id="gDn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${ENC}" stop-opacity="0.35"/><stop offset="1" stop-color="${ENC}" stop-opacity="0.95"/></linearGradient>`;
      svg += `<rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" fill="${K.paper3}" stroke="${K.rule}" stroke-width="0.8"/>`;
      for (const v of [dMax, dMax / 2, -dMax / 2, -dMax]) svg += `<line x1="${gx}" y1="${Y(v)}" x2="${gx + gw}" y2="${Y(v)}" stroke="${K.rule}" stroke-width="0.6" stroke-dasharray="2,4"/>` + T(gx - 6, Y(v) + 4, `${v > 0 ? "+" : "−"}${Math.abs(v / 1000)}k`, { anchor: "end", font: MONO, weight: "normal", fill: K.faint, size: 11 });
      for (let m = 10; m * 60 < tMax; m += 10) svg += `<line x1="${X(m * 60)}" y1="${gy}" x2="${X(m * 60)}" y2="${gy + gh}" stroke="${K.rule}" stroke-width="0.6" opacity="0.6"/>` + T(X(m * 60), gy + gh + 15, `${m}:00`, { anchor: "middle", font: MONO, weight: "normal", fill: K.faint, size: 11 });
      const endX = X(pts[pts.length - 1].t), endY = Y(final);
      svg += `<path d="${area}" fill="url(#gUp)" clip-path="url(#lab)"/><path d="${area}" fill="url(#gDn)" clip-path="url(#lbe)"/>`
        + `<line x1="${gx}" y1="${Y(0)}" x2="${gx + gw}" y2="${Y(0)}" stroke="${K.ink}" stroke-width="1.2"/><path d="${line}" fill="none" stroke="${K.ink}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`
        + `<circle cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="4" fill="${final >= 0 ? MYC : ENC}" stroke="${K.ink}" stroke-width="1.5"/>`
        + T(gx + 6, gy + 14, isViewer ? "you ahead" : `${teamLabel(myTeam)} ahead`, { font: SERIF, italic: true, weight: "normal", size: 11, fill: MYC })
        + T(gx + 6, gy + gh - 6, isViewer ? "enemy ahead" : `${teamLabel(enemyTeam)} ahead`, { font: SERIF, italic: true, weight: "normal", size: 11, fill: ENC });
      // Rejuvenators right on the chart: claim time next to the icon, red "stolen" tag when stolen.
      const rl = (result.rejuvenators ?? []).length
        ? result.rejuvenators.map(r => ({ team: r.team_claimed, t: r.time_s, stolen: r.team_killed != null && r.team_killed !== r.team_claimed }))
        : (result.midboss_kills ?? []).filter(e => e.team != null).map(e => ({ team: e.team, t: ((e.window_start_s ?? 0) + (e.window_end_s ?? 0)) / 2, stolen: false }));
      const placed = { true: [], false: [] }; // label boxes already used, per side
      for (const r of [...rl].sort((a, b) => a.t - b.t)) {
        const up = r.team === myTeam;
        const rxp = Math.min(gx + gw - 14, Math.max(gx + 14, X(r.t)));
        // icons that would touch move inward one slot so both stay readable
        const slot = placed[up].filter(px => Math.abs(px - rxp) < 110).length;
        placed[up].push(rxp);
        const iy = up ? gy + 18 + slot * 32 : gy + gh - 18 - slot * 32;
        const leftSide = rxp > gx + gw - 70;
        const lx2 = leftSide ? rxp - 16 : rxp + 16, anchor = leftSide ? "end" : "start";
        svg += `<line x1="${X(r.t)}" y1="${gy}" x2="${X(r.t)}" y2="${gy + gh}" stroke="${tc(r.team)}" stroke-width="1" stroke-dasharray="1,3"/>`
          + (r.stolen ? `<circle cx="${rxp}" cy="${iy}" r="14" fill="none" stroke="${K.loss}" stroke-width="2"/>` : "")
          + rejuv(rxp, iy, 18, r.team)
          + T(lx2, iy + 4, fmtTime(r.t), { anchor, font: MONO, size: 11, fill: tc(r.team) })
          + (r.stolen ? T(lx2 + (anchor === "start" ? 42 : -42), iy + 4, "stolen", { anchor, font: SERIF, italic: true, size: 11, fill: K.loss }) : "");
      }

      // Markers that land close together stack into rows; when all rows are
      // busy the marker slides right to the next free spot (nothing hidden).
      const stack = (items, minGap, maxRows) => {
        const rowsEnd = [];
        return items.map(it => {
          let r = rowsEnd.findIndex(end => it.x - end >= minGap);
          let x = it.x;
          if (r === -1 && rowsEnd.length < maxRows) { r = rowsEnd.length; rowsEnd.push(-1e9); }
          if (r === -1) { r = rowsEnd.indexOf(Math.min(...rowsEnd)); x = rowsEnd[r] + minGap; }
          x = Math.min(x, gx + gw - minGap / 2);
          rowsEnd[r] = x;
          return { ...it, x, row: r };
        });
      };
      const IC = WIDE ? 30 : 17, STEP = WIDE ? 32 : 19;

      // --- kills & deaths of the report's player: each kill shows the hero they
      // killed (greyed out, red cross); each death a death marker below the line.
      if (focus) {
        const ky = gy + gh + (WIDE ? 128 : 82);
        svg += `<line x1="${gx}" y1="${ky}" x2="${gx + gw}" y2="${ky}" stroke="${K.rule}" stroke-width="0.8"/>`
          + T(gx - 6, ky + 1, `${cut(focus.label, WIDE ? 6 : 9)}`, { anchor: "end", font: SERIF, italic: true, weight: "normal", size: 9.5, fill: K.faint });
        const kills = (focus.kill_events?.length ? focus.kill_events : (focus.kill_times ?? []).map(t => ({ t }))).map(k => ({ ...k, x: X(Math.min(tMax, k.t)) }));
        for (const k of stack(kills, IC + 1, 3)) {
          const cy = ky - 11 - k.row * STEP, x0 = k.x - IC / 2, y0 = cy - IC / 2;
          if (k.victim_hero_id != null && portraitUri[k.victim_hero_id]) {
            const id = clip(x0, y0, IC, IC, IC / 2);
            svg += `<circle cx="${k.x}" cy="${cy}" r="${IC / 2 + 1.2}" fill="${MYC}"/>`
              + `<image href="${portraitUri[k.victim_hero_id]}" x="${x0}" y="${y0}" width="${IC}" height="${IC}" preserveAspectRatio="xMidYMin slice" clip-path="url(#${id})" filter="url(#lgray)"/>`
              + `<path d="M${x0 + 3},${y0 + 3} L${x0 + IC - 3},${y0 + IC - 3} M${x0 + IC - 3},${y0 + 3} L${x0 + 3},${y0 + IC - 3}" stroke="${K.loss}" stroke-width="1.6" stroke-linecap="round"/>`;
          } else {
            svg += o.objIcons?.kill ? `<image href="${o.objIcons.kill}" x="${x0}" y="${y0}" width="${IC}" height="${IC}"/>` : `<circle cx="${k.x}" cy="${cy}" r="4" fill="${MYC}" stroke="${K.paper}" stroke-width="0.8"/>`;
          }
        }
        const deaths = (focus.death_events?.length ? focus.death_events : (focus.death_times ?? []).map(t => ({ t }))).map(d => ({ ...d, x: X(Math.min(tMax, d.t)) }));
        for (const d of stack(deaths, IC + 1, 2)) {
          const cy = ky + 11 + d.row * STEP, x0 = d.x - IC / 2, y0 = cy - IC / 2;
          if (o.objIcons?.death) svg += `<circle cx="${d.x}" cy="${cy}" r="${IC / 2 + 1}" fill="${K.loss}"/><image href="${o.objIcons.death}" x="${x0 + 1.5}" y="${y0 + 1.5}" width="${IC - 3}" height="${IC - 3}"/>`;
          else svg += `<circle cx="${d.x}" cy="${cy}" r="${IC / 2}" fill="${K.loss}"/><path d="M${d.x - 3.4},${cy - 3.4} L${d.x + 3.4},${cy + 3.4} M${d.x + 3.4},${cy - 3.4} L${d.x - 3.4},${cy + 3.4}" stroke="#FFF7E8" stroke-width="1.8" stroke-linecap="round"/>`;
        }
        svg += T(gx - 6, ky + 15, `${kills.length}K ${deaths.length}D`, { anchor: "end", font: MONO, size: 9.5, weight: "normal", fill: K.muted });
      }
    } else {
      svg += T(cx + cw / 2, PY + 150, "No soul timeline for this match", { anchor: "middle", font: SERIF, italic: true, weight: "normal", fill: K.faint, size: 13 });
    }
  }
  const lanesStart = svg.length;
  {
    const lx = M + PW + 24, lw = PW;
    const LT = { 1: ["Yellow lane", "#B8921F", "#EADDA9"], 4: ["Blue lane", "#2B5B7C", "#C9D5DD"], 6: ["Green lane", "#3D6B47", "#CFDAC4"] };
    svg += heading(lx, PY + 4, lw, "Lanes at 10:00");
    if (bestLaner) {
      const L = bestLaner.L, t = `★ Best laner: ${cut(bestLaner.label, 12)} ${L.kills ?? 0}/${L.deaths ?? 0}/${L.assists ?? 0}`;
      const w = 20 + t.length * 7.6;
      svg += `<rect x="${lx + lw - w}" y="${PY + 20}" width="${w}" height="24" rx="12" fill="${K.brass}"/>` + T(lx + lw - w / 2, PY + 36, t, { anchor: "middle", size: 12 });
    }
    const lh = 78, lg = 12;
    lanes.forEach((ln, i) => {
      const yy = PY + 54 + i * (lh + lg);
      const [lname, lcol, lbg] = LT[ln.lane] ?? [`Lane ${ln.lane}`, K.faint, K.paper3];
      const myT = (ln.teams ?? []).find(t => t.team === myTeam) ?? { players: [], total_net_worth_at_10min: 0 };
      const enT = (ln.teams ?? []).find(t => t.team === enemyTeam) ?? { players: [], total_net_worth_at_10min: 0 };
      const hasFocus = myT.players.some(p => p.hero_id === focus?.hero_id);
      const res = ln.is_draw ? ["Draw", K.faint] : ln.winning_team === myTeam ? [`Won +${k1(ln.margin)}`, K.win] : [`Lost −${k1(ln.margin)}`, K.loss];
      svg += `<rect x="${lx}" y="${yy}" width="${lw}" height="${lh}" rx="3" fill="${lbg}" stroke="${hasFocus ? K.ink : K.rule}" stroke-width="${hasFocus ? 2 : 1}"/><rect x="${lx}" y="${yy}" width="6" height="${lh}" fill="${lcol}"/>`;
      const fh = lh - 10, fw = 42;
      const face = (lp, x, team) => {
        const star = bestLaner && lp.hero_id === bestLaner.hero_id;
        return pic(portraitUri[lp.hero_id], lp.hero, x, yy + 5, fw, fh, 2) + `<rect x="${x}" y="${yy + 5}" width="${fw}" height="${fh}" rx="2" fill="none" stroke="${star ? K.brass : tc(team)}" stroke-width="${star ? 3 : 1.5}"/>`;
      };
      myT.players.slice(0, 2).forEach((lp, j) => { svg += face(lp, lx + 14 + j * (fw + 4), myTeam); });
      enT.players.slice(0, 2).forEach((lp, j) => { svg += face(lp, lx + lw - 8 - fw - j * (fw + 4), enemyTeam); });
      const nm = ps => ps.map(lp => board.find(b => b.hero_id === lp.hero_id)?.label || lp.nickname || lp.hero).join(" + ");
      const midL = lx + 22 + 2 * (fw + 4), midR = lx + lw - 16 - 2 * (fw + 4);
      svg += T(midL, yy + 18, lname, { font: SERIF, italic: true, weight: "normal", fill: lcol === "#B8921F" ? "#7A5F10" : lcol, size: WIDE ? 15 : 13 }) + T(midR, yy + 18, res[0], { anchor: "end", font: MONO, fill: res[1], size: WIDE ? 15 : 13 });
      const tot = Math.max(1, myT.total_net_worth_at_10min + enT.total_net_worth_at_10min);
      const bw = midR - midL, myW = Math.round(bw * Math.min(0.88, Math.max(0.12, myT.total_net_worth_at_10min / tot)));
      svg += `<rect x="${midL}" y="${yy + 26}" width="${bw}" height="8" rx="4" fill="${ENC}"/><rect x="${midL}" y="${yy + 26}" width="${myW}" height="8" rx="4" fill="${MYC}"/><rect x="${midL + myW - 1}" y="${yy + 23}" width="2" height="14" fill="${K.ink}"/>`
        + T(midL, yy + 52, `${cut(nm(myT.players), WIDE ? 11 : 14)}  ${k1(myT.total_net_worth_at_10min)}`, { fill: MYC, size: WIDE ? 14 : 12 })
        + T(midR, yy + 52, `${k1(enT.total_net_worth_at_10min)}  ${cut(nm(enT.players), WIDE ? 11 : 14)}`, { anchor: "end", fill: ENC, size: WIDE ? 14 : 12 });
    });
  }

  // ---------- the ledger (scoreboard) ----------
  const SY = PY + PH + 24, CW = (W - M * 2 - 24) / 2, RH = WIDE ? 128 : 118;
  const slotColor = s => s === "weapon" ? "#C8641E" : s === "vitality" ? "#3A7E4C" : s === "spirit" ? "#7A3F98" : "#6E6250";
  const maxDmg = Math.max(1, ...board.map(p => p.hero_damage || 0)), maxNw = Math.max(1, ...board.map(p => p.net_worth || 0));
  // One "spike" gauge: the in-game investment graph for one item category.
  // Segment widths follow Valve's own percent_on_graph, tick = a breakpoint,
  // fill = souls spent; right side = bonus reached at the last breakpoint passed.
  const SPIKE = { weapon: ["Weapon", "#C8641E", "%", "weapon dmg"], vitality: ["Vitality", "#3A7E4C", "%", "base health"], spirit: ["Spirit", "#7A3F98", "", "spirit power"] };
  // Mix a hex colour toward black (t<0) or white (t>0).
  defs += `<filter id="lgray"><feColorMatrix type="saturate" values="0.05"/></filter>`;
  const shade = (hex, t) => {
    const n = parseInt(hex.slice(1), 16), c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    const to = t < 0 ? 0 : 255, a = Math.abs(t);
    return "#" + c.map(v => Math.round(v + (to - v) * a).toString(16).padStart(2, "0")).join("");
  };
  // Spike emblem, styled after the in-game spike icons: a round badge per item
  // type that fills from the bottom as you invest (filled share follows Valve's
  // own breakpoint graph), gets brighter with every breakpoint passed, and once
  // you pass 4.8k souls energy streaks rise inside it and the number burns.
  const FIRE = {
    weapon: ["#FFE48A", "#FF9F2E", "#C2361A"],
    vitality: ["#E6FF9E", "#6FD35A", "#1F6B32"],
    spirit: ["#F4D4FF", "#B66BF0", "#4E1D86"]
  };
  for (const [slot, f] of Object.entries(FIRE)) {
    defs += `<linearGradient id="fl_${slot}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${f[0]}"/><stop offset="0.45" stop-color="${f[1]}"/><stop offset="1" stop-color="${f[2]}" stop-opacity="0.8"/></linearGradient>`;
  }
  const spikeBar = (bx, by, bw, slot, souls, tbl) => {
    const col = SPIKE[slot][1], label = SPIKE[slot][0];
    // progress along the in-game graph + breakpoints passed
    let pos = 0, hits = 0;
    if (tbl?.length) {
      const total = tbl.reduce((a, b) => a + (b[2] || 0), 0) || tbl.length;
      let acc = 0, prev = 0;
      for (const [thr, , pct] of tbl) {
        const seg = (pct || 1) / total;
        if (souls >= thr) { acc += seg; hits++; }
        else { if (souls > prev) acc += seg * (souls - prev) / (thr - prev); break; }
        prev = thr;
      }
      pos = Math.min(1, acc);
    } else pos = Math.min(1, souls / 30000);
    const n = Math.max(1, tbl?.length || 10);
    const FIRE_AT = 4800, onFire = souls >= FIRE_AT;
    const heat = onFire ? Math.min(1, (tbl?.filter(b => b[0] >= FIRE_AT && souls >= b[0]).length ?? 1) / 4) : 0;
    let seed = (Math.round(souls) * 9301 + slot.length * 49297) % 233280;
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;

    // --- badge ---
    const r = 12, cx = bx + r + 1, cy = by + 2;
    const bright = shade(col, -0.25 + 0.6 * hits / n);
    const cid = clip(cx - r, cy - r, r * 2, r * 2, r);
    let out = `<circle cx="${cx}" cy="${cy}" r="${r + 2}" fill="${shade(col, 0.55)}" opacity="${(0.25 + 0.5 * hits / n).toFixed(2)}"/>`
      + `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#2A211A"/>`
      + `<g clip-path="url(#${cid})"><rect x="${cx - r}" y="${(cy + r - 2 * r * pos).toFixed(1)}" width="${2 * r}" height="${(2 * r * pos).toFixed(1)}" fill="${bright}"/>`
      + `<rect x="${cx - r}" y="${(cy + r - 2 * r * pos).toFixed(1)}" width="${2 * r}" height="1.6" fill="#FFFFFF" opacity="${pos > 0.02 ? 0.45 : 0}"/>`;
    if (onFire) {
      for (let i = 0; i < 6 + Math.round(heat * 8); i++) {
        const x0 = cx - r + 3 + rnd() * (2 * r - 6), y0 = cy + r - rnd() * 4, len = 5 + rnd() * (6 + heat * 8), tilt = 0.8 + rnd() * 2.4;
        out += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${(x0 + tilt).toFixed(1)}" y2="${(y0 - len).toFixed(1)}" stroke="${rnd() > 0.4 ? shade(col, 0.65) : "#FFFFFF"}" stroke-width="${(0.9 + rnd() * 0.7).toFixed(2)}" stroke-linecap="round" opacity="${(0.5 + rnd() * 0.45).toFixed(2)}"/>`;
      }
    }
    out += `</g><circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${shade(col, 0.15)}" stroke-width="2"/>`;
    // symbol
    const ink = "#FFF7E8";
    if (slot === "weapon") {
      out += `<circle cx="${cx}" cy="${cy}" r="5.2" fill="none" stroke="${ink}" stroke-width="1.8"/>`
        + [[0, -1], [0, 1], [-1, 0], [1, 0]].map(([dx, dy]) => `<line x1="${cx + dx * 3}" y1="${cy + dy * 3}" x2="${cx + dx * 9}" y2="${cy + dy * 9}" stroke="${ink}" stroke-width="1.8" stroke-linecap="round"/>`).join("");
    } else if (slot === "vitality") {
      out += `<rect x="${cx - 2.2}" y="${cy - 7.5}" width="4.4" height="15" rx="1" fill="${ink}"/><rect x="${cx - 7.5}" y="${cy - 2.2}" width="15" height="4.4" rx="1" fill="${ink}"/>`;
    } else {
      out += `<path d="M${cx},${cy - 8} C${cx + 6},${cy - 2} ${cx + 5},${cy + 6} ${cx},${cy + 7} C${cx - 5},${cy + 6} ${cx - 6},${cy - 1} ${cx - 1.5},${cy - 3} C${cx - 1},${cy} ${cx + 1.5},${cy + 1} ${cx + 1.5},${cy - 2} C${cx + 1.5},${cy - 4} ${cx},${cy - 5} ${cx},${cy - 8} Z" fill="${ink}"/>`;
    }

    // --- number next to the badge, in the category colour; fire behind it past 4.8k ---
    const num = souls > 0 ? k1(souls) : "0", tx = cx + r + 9, ty = cy + 5, tw = num.length * 9.6;
    if (onFire) {
      out += `<ellipse cx="${(tx + tw / 2).toFixed(1)}" cy="${ty - 4}" rx="${(tw / 2 + 6).toFixed(1)}" ry="11" fill="${FIRE[slot][1]}" opacity="0.22"/>`;
      for (let i = 0; i < 6 + Math.round(heat * 5); i++) {
        const fx = tx + 2 + rnd() * (tw - 4), fh = (WIDE ? 13 : 17) + rnd() * (3 + heat * (WIDE ? 4 : 6)), lean = (rnd() - 0.5) * 8;
        out += `<path d="M${(fx - 5).toFixed(1)},${ty + 2} Q${(fx - 1 + lean * 0.3).toFixed(1)},${(ty - fh * 0.6).toFixed(1)} ${(fx + lean).toFixed(1)},${(ty - fh).toFixed(1)} Q${(fx + 2.4).toFixed(1)},${(ty - fh * 0.5).toFixed(1)} ${(fx + 5).toFixed(1)},${ty + 2} Z" fill="url(#fl_${slot})" opacity="${(0.6 + rnd() * 0.35).toFixed(2)}"/>`;
      }
    }
    out += T(tx, ty, num, { font: MONO, size: 16, fill: col, extra: onFire ? ` stroke="${shade(col, -0.6)}" stroke-width="3" stroke-linejoin="round"` : "" });
    if (onFire) out += T(tx, ty, num, { font: MONO, size: 16, fill: shade(col, 0.08) });
    return out;
  };

  const TIER_PRICE = { 1: 800, 2: 1600, 3: 3200, 4: 6400 };

  let ALT_ROW = ["#FFFFFF", 0.04], ROW_CARDS = false;
  // Match rank 1-12 by rating (ties broken by Valve's MVP / key player order).
  const matchRank = new Map(byRating.map((p, i) => [p, i + 1]));
  const column = (players, x, team, title) => {
    const isWin = team === result.winning_team;
    let out = `<rect x="${x}" y="${SY}" width="${CW}" height="44" rx="3" fill="${tc(team)}"/><rect x="${x}" y="${SY + 44}" width="${CW}" height="3" fill="${K.brass}"/>`
      + T(x + 16, SY + 29, title, { font: SERIF, size: 20, fill: K.white })
      + T(x + 16 + title.length * 14 + 12, SY + 29, teamLabel(team), { font: SERIF, italic: true, weight: "normal", size: 15, fill: K.white, op: 0.85 })
      + T(x + CW - 16, SY + 28, `${sum(players, "kills")} K · ${k1(sum(players, "net_worth"))} souls · ${k1(sum(players, "hero_damage"))} dmg`, { anchor: "end", font: MONO, size: 12, fill: K.white })
      + (isWin ? `<rect x="${x + CW - 92}" y="${SY - 11}" width="76" height="20" rx="10" fill="${K.brass}" stroke="${K.ink}" stroke-width="1"/>` + T(x + CW - 54, SY + 3, "★ VICTORY", { anchor: "middle", size: 10.5, fill: K.ink, ls: 0.5, nb: true }) : "");
    const hy = WIDE ? SY + 54 : SY + 66;
    if (!WIDE) out += T(x + 34, hy, "Grade", { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 11, fill: K.faint })
      + T(x + 140, hy, "Player", { font: SERIF, italic: true, weight: "normal", size: 11, fill: K.faint })
      + T(x + 342, hy, "Build", { font: SERIF, italic: true, weight: "normal", size: 11, fill: K.faint });
    players.slice(0, 6).forEach((p, i) => {
      const ry = hy + 8 + i * RH;
      const isFocus = focus && p.account_id === focus.account_id && p.hero_id === focus.hero_id;
      const isMvp = p.official_mvp_rank === 1, isKey = p.official_mvp_rank === 2 || p.official_mvp_rank === 3;
      if (ROW_CARDS) out += `<rect x="${x + 5}" y="${ry + 5}" width="${CW - 6}" height="${RH - 6}" rx="6" fill="#3B2A1A" opacity="0.25"/><rect x="${x + 3}" y="${ry + 3}" width="${CW - 6}" height="${RH - 6}" rx="6" fill="${isFocus ? "#FFF9EC" : "#F3E8D2"}" stroke="${isFocus ? (RES === K.win ? "#2F8F57" : RES === K.loss ? "#B8382B" : K.brass) : "#BFA67E"}" stroke-width="${isFocus ? 2.5 : 1}"/>`;
      else if (isFocus) out += `<rect x="${x}" y="${ry}" width="${CW}" height="${RH}" fill="url(#focusRow)" stroke="${RES === K.win ? "#5FD08A" : RES === K.loss ? "#FF6B5B" : K.brass}" stroke-width="2.5"/>`;
      else if (i % 2) out += `<rect x="${x}" y="${ry}" width="${CW}" height="${RH}" fill="${ALT_ROW[0]}" opacity="${ALT_ROW[1]}"/>`;
      if (!ROW_CARDS) out += `<line x1="${x}" y1="${ry + RH}" x2="${x + CW}" y2="${ry + RH}" stroke="${K.rule}" stroke-width="0.8"/>`;
      const lc = { 1: "#B8921F", 4: "#2B5B7C", 6: "#3D6B47" }[p.lane] ?? K.faint;
      out += `<rect x="${x}" y="${ry + 4}" width="5" height="${RH - 8}" fill="${lc}"/>`;
      // grade seal
      const gc = p.grade_color || K.faint;
      out += seal(x + 34, ry + 38, 23, gc) + T(x + 34, ry + 45, p.grade ?? "-", { anchor: "middle", font: SERIF, size: String(p.grade ?? "").length > 1 ? 16 : 19, fill: lightGrade(gc) ? "#1C140D" : "#FFFDF7" })
        + T(x + 34, ry + 80, Number(p.rating ?? p.performance_score ?? 0).toFixed(1), { anchor: "middle", font: MONO, size: 13, fill: K.muted });
      // portrait
      out += pic((isMvp && portraitUri[`mvp:${p.hero_id}`]) || portraitUri[p.hero_id], p.hero, x + 66, ry + 8, 62, 82, 3)
        + `<rect x="${x + 66}" y="${ry + 8}" width="62" height="82" rx="3" fill="none" stroke="${isMvp ? K.brass : K.rule}" stroke-width="${isMvp ? 3 : 1}"/>`;
      if (isMvp || isKey) out += `<rect x="${x + 66}" y="${ry + 74}" width="62" height="16" fill="${isMvp ? K.brass : "#5B6B7C"}"/>` + T(x + 97, ry + 86, isMvp ? "★ MVP" : "KEY", { anchor: "middle", size: 10, fill: isMvp ? "#1C140D" : "#FFFDF7" });
      // current rank badge on the portrait's top-right corner, rank name under the rating
      if (p.rank_badge) {
        const bu = badgeUri[`b${p.rank_badge}`];
        if (bu) out += `<circle cx="${x + 122}" cy="${ry + 13}" r="13" fill="${K.leather}" opacity="0.85"/><image href="${bu}" x="${x + 109}" y="${ry}" width="26" height="26" preserveAspectRatio="xMidYMid meet"/>`;
        out += T(x + 34, ry + 99, cut(p.rank_name, 12), { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: WIDE ? 9 : 9.5, fill: K.muted, nb: true });
      }
      // match rank (1-12 by rating), tab on the portrait's top-left corner
      { const mr = matchRank.get(p), top3 = mr <= 3; out += `<rect x="${x + 60}" y="${ry + 3}" width="32" height="20" rx="3" fill="${top3 ? "#C9A04A" : "#0E0A07"}" stroke="${top3 ? "#F3D58A" : "#6B5A44"}" stroke-width="1.2"/>` + T(x + 76, ry + 18, `#${mr}`, { anchor: "middle", font: MONO, size: 12, fill: top3 ? "#1C140D" : "#FFFDF7" }); }
      // name block: name across the full width, then K/D/A with souls + damage bars beside it
      const nx = x + 140;
      const sub = p.label !== p.hero ? `${p.hero}, lvl ${p.hero_level}` : `Level ${p.hero_level}`;
      out += T(nx, ry + 28, cut(p.label, WIDE ? 14 : 16), { font: SERIF, size: String(p.label).length > 12 ? 17 : 19, fill: p.is_squad_member ? K.oxblood : K.ink })
        + T(nx, ry + 47, cut(sub, WIDE && p.party && partyColor[`${p.team}:${p.party}`] ? 15 : 24), { font: SERIF, italic: true, weight: "normal", size: 12, fill: K.muted })
        + T(nx, ry + 80, `${p.kills}/${p.deaths}/${p.assists}`, { font: MONO, size: 20 });
      // badges earned this match: the rarest one by name, the rest as +N
      if (p.badges?.length) {
        const nmSize = String(p.label).length > 12 ? 17 : 19;
        const px0 = nx + Math.min(String(p.label).length, WIDE ? 14 : 16) * nmSize * 0.62 + 8, lim = x + (WIDE ? 294 : 336);
        const more = p.badges.length - 1, moreW = more ? 26 : 0;
        const tag = badgeTag(px0, ry + 13, p.badges[0], 20, 10.5);
        if (px0 + tag.w + moreW <= lim) {
          out += tag.s;
          if (more) out += `<rect x="${px0 + tag.w + 3}" y="${ry + 13}" width="24" height="20" rx="10" fill="${K.ink}" opacity="0.8"/>` + T(px0 + tag.w + 15, ry + 27, `+${more}`, { anchor: "middle", font: MONO, size: 10.5, fill: K.white, nb: true });
        } else {
          // no room for the name: a pill in the rarest badge's colour with a gem and how many badges
          const b0 = p.badges[0], n = String(p.badges.length), w = 30 + n.length * 9, gx = px0 + 11, gy = ry + 24;
          const leg0 = b0.tier === "legendary";
          out += (leg0 ? legendFire(px0, ry + 12, w, 24, b0.id || "x") : "") + `<rect x="${px0}" y="${ry + 12}" width="${w}" height="24" rx="12" fill="${leg0 ? "url(#legGold)" : b0.color}"${leg0 ? ` stroke="#FFF3C4" stroke-width="1.5"` : ""}/>`
            + `<polygon points="${gx},${gy - 7} ${gx + 5.5},${gy - 1.5} ${gx},${gy + 7} ${gx - 5.5},${gy - 1.5}" fill="#FFFFFF" opacity="0.92"/>`
            + T(px0 + 21, ry + 29, n, { font: MONO, size: 14, fill: leg0 ? "#2A1505" : (b0.text_color || "#FFFFFF"), nb: true });
        }
      }
      const pk = p.party ? partyColor[`${p.team}:${p.party}`] : null;
      if (pk) { const px = Math.min(nx + Math.min(24, sub.length) * 6.7 + 8, WIDE ? x + 252 : 1e9); out += `<rect x="${px}" y="${ry + 36}" width="44" height="15" rx="7" fill="${pk}"/>` + T(px + 22, ry + 47, "party", { anchor: "middle", size: 10, fill: K.white }); }
      const bx = WIDE ? nx + 96 : nx + 120, bw = WIDE ? 56 : 76;
      if (WIDE) {
        // wide: no "souls"/"dmg" words (gold bar = souls, red bar = hero damage), bigger numbers
        out += T(bx + bw, ry + 63, k1(p.net_worth), { anchor: "end", font: MONO, size: 14, fill: K.ink, nb: true })
          + `<rect x="${bx}" y="${ry + 66}" width="${bw}" height="5" rx="1" fill="${K.rule}" opacity="0.4"/><rect x="${bx}" y="${ry + 66}" width="${Math.max(3, bw * (p.net_worth || 0) / maxNw)}" height="5" rx="1" fill="${K.brass}"/>`
          + T(bx + bw, ry + 87, k1(p.hero_damage), { anchor: "end", font: MONO, size: 14, fill: K.ink, nb: true })
          + `<rect x="${bx}" y="${ry + 90}" width="${bw}" height="5" rx="1" fill="${K.rule}" opacity="0.4"/><rect x="${bx}" y="${ry + 90}" width="${Math.max(3, bw * (p.hero_damage || 0) / maxDmg)}" height="5" rx="1" fill="${K.loss}"/>`;
      } else {
        out += T(bx + bw, ry + 62, k1(p.net_worth), { anchor: "end", font: MONO, size: 11, fill: K.muted })
          + T(bx, ry + 62, "souls", { font: SERIF, italic: true, weight: "normal", size: 10, fill: K.faint, nb: true })
          + `<rect x="${bx}" y="${ry + 65}" width="${bw}" height="4" fill="${K.rule}" opacity="0.4"/><rect x="${bx}" y="${ry + 65}" width="${Math.max(3, bw * (p.net_worth || 0) / maxNw)}" height="4" fill="${K.brass}"/>`
          + T(bx + bw, ry + 80, k1(p.hero_damage), { anchor: "end", font: MONO, size: 11, fill: K.muted })
          + T(bx, ry + 80, "dmg", { font: SERIF, italic: true, weight: "normal", size: 10, fill: K.faint, nb: true })
          + `<rect x="${bx}" y="${ry + 83}" width="${bw}" height="4" fill="${K.rule}" opacity="0.4"/><rect x="${bx}" y="${ry + 83}" width="${Math.max(3, bw * (p.hero_damage || 0) / maxDmg)}" height="4" fill="${K.loss}"/>`;
      }
      // build: 6 x 2
      const items = (p.items ?? []).slice(0, 12);
      for (let s = 0; s < 12; s++) {
        // Fill like the in-game build: top slot, then the one under it, then the next column.
        const IW = WIDE ? 40 : 32, IH = WIDE ? 45 : 37;
        const sx = WIDE ? x + 298 + Math.floor(s / 2) * 42.5 : x + 340 + Math.floor(s / 2) * 35.5, sy = WIDE ? ry + 5 + (s % 2) * 48 : ry + 8 + (s % 2) * 41;
        const it = items[s];
        if (!it) { out += `<rect x="${sx}" y="${sy}" width="${IW}" height="${IH}" rx="2" fill="none" stroke="${K.rule}" stroke-width="0.8" stroke-dasharray="2,3"/>`; continue; }
        const col = slotColor(it.item_slot), uri = itemUri[it.item_id];
        out += `<rect x="${sx}" y="${sy}" width="${IW}" height="${IH}" rx="2" fill="${K.paper3}" stroke="${col}" stroke-width="1.8"/>`
          + (uri ? `<image href="${uri}" x="${sx + 2.5}" y="${sy + 2}" width="${IW - 5}" height="${IW - 5}" preserveAspectRatio="xMidYMid meet"/>`
            : T(sx + IW / 2, sy + IH / 2 + 1, String(it.item_name ?? "").split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase(), { anchor: "middle", size: 10 }));
        if (it.item_tier) { const dx = sx + (IW - (it.item_tier * 7 - 2)) / 2; for (let d = 0; d < it.item_tier; d++) out += `<rect x="${dx + d * 7}" y="${sy + IH - 6}" width="5" height="3" fill="${col}"/>`; }
      }
      // investment spikes: souls in each category vs this hero's breakpoints
      const spent = { weapon: 0, vitality: 0, spirit: 0 };
      // Item prices by tier (confirmed in game): T1 800, T2 1600, T3 3200, T4 6400.
      // Falls back to the asset's own cost if a tier is missing.
      for (const it of (p.items ?? [])) {
        if (spent[it.item_slot] == null) continue;
        spent[it.item_slot] += TIER_PRICE[it.item_tier] ?? (Number(it.item_cost) || 0);
      }
      const table = OFFICIAL_HERO_ART?.[p.hero_id]?.spikes ?? {};
      const sw = (CW - 66 - 10 - 2 * 14) / 3;
      ["weapon", "vitality", "spirit"].forEach((slot, si) => { out += spikeBar(x + 66 + si * (sw + 14), ry + (WIDE ? 112 : 103), sw, slot, spent[slot], table[slot]); });

    });
    return out;
  };
  const sbStart = svg.length;
  // ---- scoreboard stage. Themes (?theme=...):
  //   paper    - aged, tea-stained paper a shade deeper than the page, team tint per column
  //   leather  - warm mid-tone brown leather with cream text
  //   sunburst - the page's parchment with team-colour sunburst rays behind each column
  //              (same art-deco rays as behind the hero portrait)
  //   night    - the dark stage
  const THEME = result._theme || "classic";
  const STAGES = {
    paper:    { bg: ["#E1CFAD", "#D3BE96", "#C3AA7E"], tint: [0.30, 0.12, 0.04], edge: "#9C8763", pal: null, alt: ["#7A5E3A", 0.07], deco: 0.10 },
    leather:  { bg: ["#8A6A4B", "#71553C", "#5A422E"], tint: [0.40, 0.16, 0.05], edge: "#C9A04A", alt: ["#FFFFFF", 0.05], deco: 0.10,
                pal: { ink: "#FFF6E6", muted: "#EBDABD", faint: "#CDB794", paper3: "#5A4330", paper2: "#664C37", paper: "#4A3626", rule: "#9C8160", oxblood: "#FFD27A" } },
    sunburst: { bg: ["#EADDC3", "#E2D2B4", "#D6C3A0"], tint: [0.26, 0.10, 0.03], edge: "#9C8763", pal: null, alt: ["#7A5E3A", 0.06], deco: 0, rays: true },
    // classic: the original look, just a touch darker behind the scoreboard
    classic:  { bg: ["#DDCCAB", "#D9C7A4", "#D4C19C"], tint: [0, 0, 0], edge: "#B39B72", pal: null, alt: ["#C9B48C", 0.35], deco: 0, plain: true },
    // ledger: Fairfax accounting paper - cream sheet, green ruling, red double margin
    ledger:   { bg: ["#F3EBD6", "#EEE4CB", "#E6D9BB"], tint: [0.20, 0.07, 0.02], edge: "#9C8763", pal: null, alt: ["#7A5E3A", 0.0], deco: 0, ruled: true },
    // deadlock: the in-game HUD feel - desaturated slate-teal panels, cream type, gold trim
    deadlock: { bg: ["#3A4A46", "#2A3633", "#1D2624"], tint: [0.38, 0.13, 0.04], edge: "#C9A04A", alt: ["#FFFFFF", 0.04], deco: 0.05,
                pal: { ink: "#F3ECDF", muted: "#CFC9BB", faint: "#9A9A91", paper3: "#1F2927", paper2: "#2B3634", paper: "#18201E", rule: "#4F5E5A", oxblood: "#F0C674" } },
    // felt: Fairfax banker's-desk green felt with gold trim
    felt:     { bg: ["#3A5A47", "#2B4536", "#1E3227"], tint: [0.34, 0.12, 0.04], edge: "#D4AF55", alt: ["#FFFFFF", 0.04], deco: 0.06,
                pal: { ink: "#F6EEDC", muted: "#D6CDB6", faint: "#A3A58F", paper3: "#1E3127", paper2: "#284035", paper: "#17261E", rule: "#4D6B59", oxblood: "#F2C46D" } },
    // cards: every player is a cream index card pinned on a team-coloured board
    cards:    { bg: ["#B59C77", "#A68C67", "#957B57"], tint: [0.55, 0.40, 0.30], edge: "#6B5538", pal: null, alt: ["#000000", 0], deco: 0.08, cards: true },
    night:    { bg: ["#3A2A1D", "#1D1510", "#0F0B08"], tint: [0.42, 0.16, 0.05], edge: "#C9A04A", alt: ["#FFFFFF", 0.035], deco: 0.07,
                pal: { ink: "#F4EBDA", muted: "#D4C4A8", faint: "#A08F76", paper3: "#241A13", paper2: "#2C2119", paper: "#1A130E", rule: "#5A4937", oxblood: "#F2C46D" } }
  };
  const ST = STAGES[THEME] ?? STAGES.classic;
  ALT_ROW = ST.alt; ROW_CARDS = !!ST.cards;
  {
    const top = SY - 20, bottom = SY + 74 + 6 * RH + 14;
    defs += `<radialGradient id="stage" cx="50%" cy="0%" r="95%"><stop offset="0" stop-color="${ST.bg[0]}"/><stop offset="0.55" stop-color="${ST.bg[1]}"/><stop offset="1" stop-color="${ST.bg[2]}"/></radialGradient>`
      + `<pattern id="deco" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="22" stroke="#C9A04A" stroke-width="0.6" opacity="${ST.deco}"/></pattern>`
      + `<linearGradient id="focusRow" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${ST.pal ? "#FFFFFF" : "#FFF8EA"}" stop-opacity="${ST.pal ? 0.13 : 0.85}"/><stop offset="1" stop-color="${ST.pal ? "#FFFFFF" : "#FFF8EA"}" stop-opacity="${ST.pal ? 0.04 : 0.45}"/></linearGradient>`;
    for (const t of [0, 1]) defs += `<linearGradient id="tp${t}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${tc(t)}" stop-opacity="${ST.tint[0]}"/><stop offset="0.35" stop-color="${tc(t)}" stop-opacity="${ST.tint[1]}"/><stop offset="1" stop-color="${tc(t)}" stop-opacity="${ST.tint[2]}"/></linearGradient>`;
    svg += `<rect x="${M - 10}" y="${top}" width="${W - 2 * M + 20}" height="${bottom - top}" rx="6" fill="url(#stage)"/>`
      + (ST.deco ? `<rect x="${M - 10}" y="${top}" width="${W - 2 * M + 20}" height="${bottom - top}" rx="6" fill="url(#deco)"/>` : "")
      + `<rect x="${M - 6}" y="${top + 4}" width="${W - 2 * M + 12}" height="${bottom - top - 8}" rx="4" fill="none" stroke="${ST.edge}" stroke-width="1" opacity="0.6"/>`;
    for (const [cx0, t] of (ST.plain ? [] : [[M, myTeam], [M + CW + 24, enemyTeam]])) {
      const ph = 6 * RH + 30;
      if (ST.rays) {
        // art-deco sunburst in the team's colour, rising from below the header
        const cid = clip(cx0, SY + 47, CW, ph, 3);
        const ox = cx0 + CW / 2, oy = SY + 47 + ph * 0.55;
        let rays = "";
        for (let i = 0; i < 36; i++) {
          const a0 = (i / 36) * Math.PI * 2, a1 = a0 + Math.PI / 36;
          rays += `<polygon points="${ox},${oy} ${(ox + 900 * Math.cos(a0)).toFixed(1)},${(oy + 900 * Math.sin(a0)).toFixed(1)} ${(ox + 900 * Math.cos(a1)).toFixed(1)},${(oy + 900 * Math.sin(a1)).toFixed(1)}"/>`;
        }
        defs += `<radialGradient id="rayfade${t}" cx="50%" cy="55%" r="70%"><stop offset="0" stop-color="${tc(t)}" stop-opacity="0.22"/><stop offset="1" stop-color="${tc(t)}" stop-opacity="0.07"/></radialGradient>`;
        svg += `<g clip-path="url(#${cid})"><rect x="${cx0}" y="${SY + 47}" width="${CW}" height="${ph}" fill="url(#tp${t})"/><g fill="url(#rayfade${t})">${rays}</g></g>`;
      } else {
        svg += `<rect x="${cx0}" y="${SY + 47}" width="${CW}" height="${ph}" rx="3" fill="url(#tp${t})"/>`;
      }
      if (ST.ruled) {
        let rl = "";
        for (let yy = SY + 60; yy < SY + 47 + ph; yy += 14) rl += `<line x1="${cx0}" y1="${yy}" x2="${cx0 + CW}" y2="${yy}" stroke="#6E9C95" stroke-width="0.6" opacity="0.28"/>`;
        rl += `<line x1="${cx0 + 61}" y1="${SY + 47}" x2="${cx0 + 61}" y2="${SY + 47 + ph}" stroke="#B5483A" stroke-width="0.9" opacity="0.55"/><line x1="${cx0 + 64}" y1="${SY + 47}" x2="${cx0 + 64}" y2="${SY + 47 + ph}" stroke="#B5483A" stroke-width="0.9" opacity="0.55"/>`;
        svg += rl;
      }
      svg += `<rect x="${cx0}" y="${SY + 47}" width="${CW}" height="${ph}" rx="3" fill="none" stroke="${tc(t)}" stroke-width="1" opacity="0.5"/>`;
    }
  }
  // Rows switch to a light-on-dark palette on the darker stages, then swap back.
  const LIGHT_K = { ...K };
  if (ST.pal) Object.assign(K, ST.pal);
  svg += column(mine, M, myTeam, isViewer ? "Your team" : "Team");
  svg += column(theirs, M + CW + 24, enemyTeam, isViewer ? "Enemy" : "Team");
  Object.assign(K, LIGHT_K);
  const leftBottom = PY + PH + 10;
  let sbDY = 0;
  let wideH = 0;
  if (WIDE) {
    // Fill the whole canvas: the scoreboard (the dense part) is scaled UP to use
    // all the height, the report column is scaled to fit the width that's left.
    // Canvas is ~2:1 so Discord's viewer shows it as large as possible.
    // height chosen so the default 2400 px render comes out at exactly 2400 x 1200
    const footer = 28, Hc = WW * 1200 / 2400;
    const bodyTop = BY - 4, bodyH = Hc - bodyTop - footer;
    const sbTop = SY - 20, sbH = 6 * RH + 108, sbW = W - 2 * M + 20;
    const sR = Math.min(bodyH / sbH, (WW - M + 10 - (M + 0.40 * WW)) / sbW);
    const xR = WW - M + 10 - sbW * sR;
    // Report column: re-arranged into rows so it fills its space too.
    //   row 1: hero art + result + name + ribbons (A)
    //   row 2: stats box (B) | lanes at 10:00 (D)
    //   row 3: soul lead chart + kill strip (C), as wide as the column
    const LW = xR - 24 - M, gap = 14;
    const A = { svg: svg.slice(leftStart, figStart), x: M, y: BY, w: 744, h: BH };
    const B = { svg: svg.slice(figStart, bannerEnd), x: W - M - 380, y: BY, w: 380, h: BH };
    // chart + kill strip: kill rows sit 110 below the chart, deaths up to 2 rows under the line
    const C = { svg: svg.slice(chartStart, lanesStart), x: M, y: PY - 18, w: 800, h: (52 + 150 + 128 + 14 + 32 + 18) + 18 };
    const D = { svg: svg.slice(lanesStart, sbStart), x: M + PW + 24, y: PY - 18, w: PW, h: PH + 4 };
    const place = (P, x, y, sc) => `<g transform="translate(${(x - P.x * sc).toFixed(2)},${(y - P.y * sc).toFixed(2)}) scale(${sc.toFixed(4)})">${P.svg}</g>`;
    const sA = Math.min(1.12, LW / A.w);
    const sB = Math.min(1.1, (LW - gap) * 0.45 / B.w);
    const sD = (LW - gap - B.w * sB) / D.w;
    const row2H = Math.max(B.h * sB, D.h * sD);
    const restH = bodyH - A.h * sA - row2H - 2 * gap;
    const sC = Math.min(LW / C.w, restH / C.h);
    let yy = bodyTop;
    let left = place(A, M, yy, sA); yy += A.h * sA + gap;
    left += place(B, M, yy, sB) + place(D, M + B.w * sB + gap, yy, sD); yy += row2H + gap;
    left += place(C, M + (LW - C.w * sC) / 2, yy, sC);
    const sbSvg = svg.slice(sbStart);
    svg = svg.slice(0, leftStart) + left
      + `<g transform="translate(${(xR - (M - 10) * sR).toFixed(2)},${(bodyTop - sbTop * sR).toFixed(2)}) scale(${sR.toFixed(4)})">${sbSvg}</g>`;
    wideH = Hc;
  }

  const H = WIDE ? wideH : SY + 74 + 6 * RH + 100;
  if (!WIDE) svg += `<line x1="${M}" y1="${H - 76}" x2="${WW - M}" y2="${H - 76}" stroke="${K.brass}" stroke-width="1"/>`
    + T(WW / 2, H - 38, "Spikes (crosshair weapon, plus vitality, wisp spirit): souls spent per item type; the badge fills along that hero's breakpoints and catches fire past 4.8k.", { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 12, fill: K.muted })
    + T(WW / 2, H - 56, WIDE ? "MVP and key players are the game's own picks. Grade compares each player to this lobby. Rows follow lane order: yellow, blue, green. Gold bar = souls, red bar = hero damage. Dots show item tier." : "MVP and key players are the game's own picks. Grade compares each player to this lobby. Rows follow lane order: yellow, blue, green. Dots show item tier.", { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 12, fill: K.muted });

  // binding: leather, paper, brass rules, deco corner fans
  const fan = (cx, cy, rot) => {
    let f = `<g transform="translate(${cx},${cy}) rotate(${rot})">`;
    for (let r = 14; r <= 30; r += 8) f += `<path d="M${r},0 A${r},${r} 0 0,1 0,${r}" fill="none" stroke="${K.brass}" stroke-width="1.4"/>`;
    for (let i = 0; i <= 4; i++) { const a = (i / 4) * Math.PI / 2; f += `<line x1="0" y1="0" x2="${(36 * Math.cos(a)).toFixed(1)}" y2="${(36 * Math.sin(a)).toFixed(1)}" stroke="${K.brass}" stroke-width="1"/>`; }
    return f + `</g>`;
  };
  const frame = `<rect width="${WW}" height="${H}" fill="${K.leather}"/>`
    + `<rect x="10" y="10" width="${WW - 20}" height="${H - 20}" fill="url(#lgrain)"/>`
    + `<rect x="16" y="16" width="${WW - 32}" height="${H - 32}" fill="none" stroke="${K.brass}" stroke-width="2"/>`
    + `<rect x="21" y="21" width="${WW - 42}" height="${H - 42}" fill="none" stroke="${K.brass}" stroke-width="0.8"/>`
    + fan(21, 21, 0) + fan(WW - 21, 21, 90) + fan(WW - 21, H - 21, 180) + fan(21, H - 21, 270);
  // paper grain: kept sparse (14 px tile) - thousands of tiny dots made the
  // wide image too slow for the image service's 10 s render limit
  defs += `<pattern id="lgrain" width="14" height="14" patternUnits="userSpaceOnUse"><rect width="14" height="14" fill="${K.paper}"/><circle cx="3" cy="3" r="0.8" fill="#CDBB98" opacity="0.55"/><circle cx="10" cy="9" r="0.6" fill="#F3EAD7" opacity="0.7"/></pattern>`;

  // whole-number, even output size (wide: exactly 2400 x 1200 when rendered at 2400 wide)
  const outW = WIDE ? 4800 : Math.round(WW * 2), outH = WIDE ? 2400 : Math.round(H) * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WW} ${H}" width="${outW}" height="${outH}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision" image-rendering="optimizeQuality">
  <defs>${defs}</defs>
  ${frame}
  ${svg}
  </svg>`;
}

// ------------------------------------------------------------
// DISCORD CARD - the default match image.
// Discord shows embed images at roughly 500-600 px wide, so the full
// 1200 px scoreboard (12 item icons per player, chart, lanes) shrinks to
// unreadable text. This layout is 800 px wide with big type and only what
// reads at a glance: result, the focus player's numbers, Rejuvenators,
// and every player's K/D/A + grade in in-game lane order.
// The detailed version is still available with &layout=full.
// ------------------------------------------------------------
function buildDiscordCard(o) {
  const { result, board, focus, isViewer, myTeam, enemyTeam, won, mine, theirs, C, teamColor, MY, EN, RESULT, SANS, T, k1, cut, framed, rejuvIcon, story, focusLane, bestLaner, partyColor } = o;
  const W = 800, P = 16;
  const sum = (arr, f) => arr.reduce((a, p) => a + (p[f] || 0), 0);
  const LANE_COL = { 1: "#C9A227", 4: "#2B6FA8", 6: "#3D8B4F" };
  const lightGrade = c => ["#A8A8A8", "#F2B705", "#18C8F0"].includes(c);
  let svg = "";

  // header
  const date = (() => {
    const t = result.match_start_time;
    const d = typeof t === "number" ? new Date(t * 1000) : (t ? new Date(t) : null);
    return d && !isNaN(d) ? d.toUTCString().slice(5, 11).toUpperCase() : null;
  })();
  const meta = [result.match_duration_formatted, result.match_mode_label?.toUpperCase(), date].filter(Boolean).join(" · ");
  svg += `<rect x="${P}" y="${P}" width="${W - P * 2}" height="36" rx="5" fill="${C.ink}"/><rect x="${P}" y="${P}" width="8" height="36" rx="2" fill="${C.loss}"/>`
    + T(P + 20, P + 25, "FAIRFAX // COMBAT LOG", { fill: "#F4EFE6", size: 17, ls: 0.5 })
    + T(W - P - 14, P + 25, meta, { anchor: "end", fill: "#E0D5C0", size: 17 });

  // focus banner
  const BY = P + 46, BH = 188;
  svg += `<rect x="${P}" y="${BY}" width="${W - P * 2}" height="${BH}" rx="7" fill="${C.panel}" stroke="${RESULT}" stroke-width="4"/>`;
  svg += o.framed(o.focusArtUri ?? null, focus?.hero, P + 12, BY + 12, 128, BH - 24, 6);
  svg += `<rect x="${P + 12}" y="${BY + 12}" width="128" height="${BH - 24}" rx="6" fill="none" stroke="${RESULT}" stroke-width="3"/>`;
  const TX = P + 154;
  svg += T(TX, BY + 58, won ? "VICTORY" : "DEFEAT", { fill: RESULT, size: 50, font: SANS, ls: 1 });
  svg += T(TX, BY + 98, cut(focus?.label ?? "", 13), { size: 30, font: SANS });
  svg += T(TX, BY + 126, cut(`${focus?.hero ?? ""} · Lvl ${focus?.hero_level ?? "?"}`, 22), { fill: C.muted, size: 20, font: SANS, weight: "normal" });
  const badges = [];
  if (focus?.official_mvp_rank === 1) badges.push({ t: "★ MVP", bg: C.gold, fg: C.ink });
  else if (focus?.official_mvp_rank === 2 || focus?.official_mvp_rank === 3) badges.push({ t: "KEY PLAYER", bg: "#5E6E80", fg: C.white });
  if (bestLaner && focus && bestLaner.hero_id === focus.hero_id) badges.push({ t: "★ BEST LANER", bg: C.gold, fg: C.ink });
  if (focusLane) badges.push({ ...focusLane, fg: C.white });
  if (story) badges.push({ ...story, fg: C.white });
  let bx = TX;
  for (const b of badges) {
    const w = 18 + b.t.length * 10.2;
    if (bx + w > 510) break;
    svg += `<rect x="${bx}" y="${BY + 142}" width="${w}" height="32" rx="5" fill="${b.bg}"/>` + T(bx + w / 2, BY + 164, b.t, { anchor: "middle", fill: b.fg, size: 16 });
    bx += w + 8;
  }
  // 2x2 stat tiles
  const kda = focus ? `${focus.kills}/${focus.deaths}/${focus.assists}` : "-";
  const tiles = [
    { label: "K/D/A", value: kda },
    { label: "SOULS", value: k1(focus?.net_worth) },
    { label: "HERO DMG", value: k1(focus?.hero_damage) },
    { label: `GRADE · ${focus?.rating != null ? Number(focus.rating).toFixed(1) : "-"}`, value: focus?.grade ?? "-", color: focus?.grade_color }
  ];
  const TW = 128, TH = 78, TG = 8, TX0 = W - P - 12 - (TW * 2 + TG);
  tiles.forEach((t, i) => {
    const x = TX0 + (i % 2) * (TW + TG), y = BY + 12 + Math.floor(i / 2) * (TH + TG);
    svg += `<rect x="${x}" y="${y}" width="${TW}" height="${TH}" rx="6" fill="${t.color ?? C.inner}" stroke="${C.line}" stroke-width="1.5"/>`
      + T(x + TW / 2, y + 22, t.label, { anchor: "middle", fill: t.color ? (lightGrade(t.color) ? C.ink : C.white) : C.muted, size: 14 })
      + T(x + TW / 2, y + 62, t.value, { anchor: "middle", size: t.value.length > 7 ? 26 : 32, font: SANS, fill: t.color ? (lightGrade(t.color) ? C.ink : C.white) : C.ink });
  });

  // team totals + rejuvenators
  const SY = BY + BH + 10, SH = 52;
  const rc = result.rejuvenator_count ?? null, st = result.rejuvenator_steals ?? {};
  const rMine = rc ? rc[myTeam] : 0, rTheirs = rc ? rc[enemyTeam] : 0;
  svg += `<rect x="${P}" y="${SY}" width="${W - P * 2}" height="${SH}" rx="6" fill="${C.panel}" stroke="${C.ink}" stroke-width="1.5"/>`;
  svg += T(P + 16, SY + 34, `${sum(mine, "kills")} K · ${k1(sum(mine, "net_worth"))}`, { fill: MY, size: 22, font: SANS });
  svg += T(W - P - 16, SY + 34, `${k1(sum(theirs, "net_worth"))} · ${sum(theirs, "kills")} K`, { anchor: "end", fill: EN, size: 22, font: SANS });
  const stolen = (st[myTeam] || 0) + (st[enemyTeam] || 0);
  svg += rejuvIcon(W / 2 - 62, SY + SH / 2, 28, myTeam)
    + T(W / 2 + 12, SY + 35, `${rMine} – ${rTheirs}`, { anchor: "middle", size: 26, font: SANS, fill: rMine > rTheirs ? MY : rTheirs > rMine ? EN : C.ink })
    + T(W / 2 + 62, SY + 33, stolen ? `${stolen} STOLEN` : "REJUVS", { fill: C.muted, size: 14 });

  // scoreboard: one full-width row per player so the 12 item icons stay big.
  // Your team first, then the enemy, each in in-game lane order.
  const RW = W - P * 2, RH = 66, RG = 5, HH = 34;
  const slotColor = sl => sl === "weapon" ? "#D66822" : sl === "vitality" ? "#34824B" : sl === "spirit" ? "#7D3D9B" : "#6E6250";
  let gy = SY + SH + 12;
  const section = (list, team, title, isWin) => {
    let out = `<rect x="${P}" y="${gy}" width="${RW}" height="${HH}" rx="5" fill="${teamColor(team)}"/>`
      + T(P + 12, gy + 24, `${title}${isWin ? "  ★ WON" : ""}`, { fill: C.white, size: 17 })
      + T(P + RW - 12, gy + 24, `${sum(list, "kills")} K · ${k1(sum(list, "net_worth"))} souls`, { anchor: "end", fill: "#F4EFE6", size: 15 });
    gy += HH + 6;
    list.forEach(p => {
      const y = gy, x = P;
      const me = focus && p.account_id === focus.account_id && isViewer;
      out += `<rect x="${x}" y="${y}" width="${RW}" height="${RH}" rx="5" fill="${me ? C.focus : p.is_squad_member ? C.squad : C.card}" stroke="${me ? RESULT : C.line}" stroke-width="${me ? 3 : 1}"/>`
        + `<rect x="${x}" y="${y}" width="7" height="${RH}" rx="2" fill="${LANE_COL[p.lane] ?? C.faint}"/>`;
      out += framed(o.portraitUri[p.hero_id], p.hero, x + 13, y + 5, 48, RH - 10, 4);
      const pc = partyColor[`${p.team}:${p.party}`];
      if (pc) out += `<rect x="${x + 13}" y="${y + RH - 10}" width="48" height="5" fill="${pc}"/>`;
      const tag = p.official_mvp_rank === 1 ? "★MVP" : (p.official_mvp_rank === 2 || p.official_mvp_rank === 3) ? "KEY" : null;
      const nameMax = tag ? 9 : 12;
      out += T(x + 70, y + 27, cut(p.label, nameMax), { size: 19, font: SANS, fill: p.is_squad_member ? (team === 0 ? "#7A3D08" : "#123E5E") : C.ink });
      if (tag) out += T(x + 70 + Math.min(nameMax, String(p.label).length) * 11.6 + 6, y + 26, tag, { size: 13, fill: tag === "KEY" ? "#4A5868" : "#8A6A00" });
      out += T(x + 70, y + 54, `${p.kills}/${p.deaths}/${p.assists}`, { size: 18 })
        + T(x + 168, y + 54, `${k1(p.net_worth)}`, { size: 15, fill: C.muted, weight: "normal" });
      // grade chip
      const gc = p.grade_color ?? C.faint;
      const gx = x + 250;
      out += `<rect x="${gx}" y="${y + 8}" width="52" height="${RH - 16}" rx="5" fill="${gc}"/>`
        + T(gx + 26, y + 34, p.grade ?? "-", { anchor: "middle", size: 21, font: SANS, fill: lightGrade(gc) ? C.ink : C.white })
        + T(gx + 26, y + 50, p.rating != null ? String(Math.round(p.rating)) : "", { anchor: "middle", size: 12, fill: lightGrade(gc) ? C.ink : C.white });
      // 12 items, one row
      const items = (p.items ?? []).slice(0, 12), IS = 35, IG = 2.8, ix0 = gx + 58;
      for (let k = 0; k < 12; k++) {
        const sx = ix0 + k * (IS + IG), sy = y + (RH - IS - 8) / 2;
        const it = items[k];
        if (!it) { out += `<rect x="${sx}" y="${sy}" width="${IS}" height="${IS + 8}" rx="3" fill="#B4A492" opacity="0.45"/>`; continue; }
        const col = slotColor(it.item_slot), uri = o.itemUri[it.item_id];
        out += `<rect x="${sx}" y="${sy}" width="${IS}" height="${IS + 8}" rx="3" fill="${C.inner}" stroke="${col}" stroke-width="2"/>`;
        out += uri ? `<image href="${uri}" x="${sx + 2}" y="${sy + 2}" width="${IS - 4}" height="${IS - 4}" preserveAspectRatio="xMidYMid meet"/>`
          : T(sx + IS / 2, sy + IS / 2 + 4, String(it.item_name ?? "").split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase(), { anchor: "middle", size: 11 });
        if (it.item_tier) for (let d = 0; d < it.item_tier; d++) out += `<rect x="${sx + 4 + d * 8}" y="${sy + IS + 2}" width="6" height="3" rx="1" fill="${col}"/>`;
      }
      gy += RH + RG;
    });
    gy += 8;
    return out;
  };
  svg += section(mine, myTeam, isViewer ? "YOUR TEAM" : teamLabel(myTeam).toUpperCase(), won === true);
  svg += section(theirs, enemyTeam, isViewer ? "ENEMY" : teamLabel(enemyTeam).toUpperCase(), won === false);

  const H = gy + 22;
  svg += T(W / 2, H - 16, "lane order: yellow · blue · green  ·  grade = performance vs this lobby  ·  dots = item tier", { anchor: "middle", fill: "#F4EFE6", size: 13, weight: "normal" });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision" image-rendering="optimizeQuality">
  <defs>${o.getDefs()}</defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="${C.bg}"/>
  <rect x="5" y="5" width="${W - 10}" height="${H - 10}" fill="none" stroke="${C.ink}" stroke-width="3"/>
  ${svg}
  </svg>`;
}

// ============================================================
// EXACT OBJECTIVES (from Valve's match metadata, not inferred)
// ============================================================
// CMsgMatchMetaDataContents.MatchInfo carries:
//   mid_boss[]   {team_killed, team_claimed, destroyed_time_s} - one per
//                Mid-Boss kill; team_claimed = who took the Rejuvenator
//                (different from team_killed = a steal)
//   objectives[] {team_objective_id, team, destroyed_time_s} - every
//                Guardian / Walker / Base Guardian / Shrine / Patron, `team`
//                = the side that OWNED it (so the other side destroyed it)
//   average_badge_team0/1 - lobby average rank badge per team
// Enums can arrive as ints or as strings - teamNum() accepts both.
function teamNum(v) {
  if (v === 0 || v === 1) return v;
  const m = String(v ?? "").match(/Team(\d)/i);
  return m ? Number(m[1]) : (Number.isFinite(Number(v)) ? Number(v) : null);
}

const OBJECTIVE_KIND = id => {
  const n = Number.isFinite(Number(id)) ? Number(id) : null;
  const sId = String(id ?? "");
  if (n === 0 || /_Core$/.test(sId)) return "patron_core";
  if ((n >= 1 && n <= 4) || /Tier1/.test(sId)) return "guardian";
  if ((n >= 5 && n <= 8) || /Tier2/.test(sId)) return "walker";
  if (n === 9 || /_Titan$/.test(sId)) return "patron";
  if (n === 10 || n === 11 || /ShieldGenerator/.test(sId)) return "shrine";
  if ((n >= 12 && n <= 15) || /BarrackBoss/.test(sId)) return "base_guardian";
  return null;
};

function extractExactObjectives(matchInfo) {
  const midBoss = Array.isArray(matchInfo?.mid_boss) ? matchInfo.mid_boss : null;
  const rejuvs = (midBoss ?? []).map(m => ({
    team_killed: teamNum(m.team_killed),
    team_claimed: teamNum(m.team_claimed ?? m.team_killed),
    time_s: num(m.destroyed_time_s)
  })).filter(r => r.team_claimed === 0 || r.team_claimed === 1).sort((a, b) => a.time_s - b.time_s);
  const rejuvCount = { 0: 0, 1: 0 }, steals = { 0: 0, 1: 0 };
  for (const r of rejuvs) {
    rejuvCount[r.team_claimed]++;
    if (r.team_killed != null && r.team_killed !== r.team_claimed) steals[r.team_claimed]++;
  }

  const destroyed = { 0: {}, 1: {} }; // destroying team -> kind -> count
  const objectiveEvents = [];
  for (const o of (Array.isArray(matchInfo?.objectives) ? matchInfo.objectives : [])) {
    const t = num(o.destroyed_time_s);
    const owner = teamNum(o.team);
    const kind = OBJECTIVE_KIND(o.team_objective_id ?? o.legacy_objective_id);
    if (!t || owner == null || !kind) continue;
    const by = owner === 0 ? 1 : 0;
    destroyed[by][kind] = (destroyed[by][kind] || 0) + 1;
    objectiveEvents.push({ kind, by_team: by, time_s: t });
  }
  objectiveEvents.sort((a, b) => a.time_s - b.time_s);

  return {
    has_mid_boss_data: midBoss !== null,
    rejuvenators: rejuvs,
    rejuvenator_count: rejuvCount,
    rejuvenator_steals: steals,
    objectives_destroyed: destroyed,
    objective_events: objectiveEvents,
    average_badge: { 0: num(matchInfo?.average_badge_team0) || null, 1: num(matchInfo?.average_badge_team1) || null },
    not_scored: !!matchInfo?.not_scored
  };
}

function badgeName(badge) {
  if (!badge) return null;
  const tier = Math.floor(badge / 10), sub = badge % 10;
  return `${RANK_NAMES[tier] || "Unknown"}${sub ? " " + sub : ""}`;
}

// Official rank badge PNGs (/v1/assets/ranks) - PNG renders in the image
// pipeline, unlike the wiki .webp thumbnails.
async function getRankBadgePngMap(env, ctx) {
  const res = await getEndpointData("assets:ranks:v1", `${API_BASE}/assets/ranks`, CONFIG.TTL.ITEM_ASSETS, env, ctx, false, raw => {
    const out = {};
    for (const r of (Array.isArray(raw) ? raw : [])) {
      const im = r.images || {};
      out[r.tier] = { large: im.large || null, subs: [1, 2, 3, 4, 5, 6].map(i => im[`subrank${i}`] || null) };
    }
    return out;
  });
  return res.data || {};
}
function rankBadgePng(map, badge) {
  if (!badge) return null;
  const e = map[Math.floor(badge / 10)];
  return e ? (e.subs[(badge % 10) - 1] || e.large) : null;
}

const REJUVENATOR_IMAGE_URL = `${BASE_URL}Rejuvenator.png`;
// Upload these to the same GitHub folder to replace the drawn shapes.
const TIMELINE_ICON_FILES = { kill: "Kill.png", death: "Death.png" };


// ------------------------------------------------------------
// Lobby names + ranks (one batch call each, cached in memory)
// ------------------------------------------------------------
// Keeps only characters the image font can draw (Latin, Greek, Cyrillic,
// Arabic, digits, punctuation); drops emoji and anything else. Returns null
// when nothing readable is left, so the hero name is used instead.
function cleanPlayerName(raw) {
  if (!raw) return null;
  let t = String(raw).replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{N}\p{P}\p{S}\s]/gu, "")
    .replace(/[\u0000-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return null;
  return t.length > 16 ? t.slice(0, 15) + "…" : t;
}
// Rank badges are tier*10 + subrank (1-6); average them on a linear scale.
function averageBadge(badges) {
  const lin = badges.filter(b => b > 0).map(b => Math.floor(b / 10) * 6 + ((b % 10) || 1) - 1);
  if (!lin.length) return null;
  const avg = Math.round(lin.reduce((a, b) => a + b, 0) / lin.length);
  return Math.floor(avg / 6) * 10 + (avg % 6) + 1;
}
async function enrichLobbyNamesAndRanks(scored, matchId, env, ctx) {
  const ids = [...new Set(scored.map(p => String(p.account_id)).filter(id => /^\d+$/.test(id) && id !== "0"))];
  if (!ids.length) return;
  const csv = ids.join(",");
  const [steamRes, rankRes] = await Promise.all([
    getEndpointData(`steam:m:${matchId}`, `${API_BASE}/players/steam?account_ids=${csv}`, 6 * 3600 * 1000, env, ctx, false,
      raw => (Array.isArray(raw) ? raw : []).map(r => ({ account_id: r.account_id, personaname: r.personaname }))).catch(() => ({ data: null })),
    getEndpointData(`rank:m:${matchId}`, `${API_BASE}/players/rank?account_ids=${csv}`, 30 * 60 * 1000, env, ctx, false,
      raw => (Array.isArray(raw) ? raw : []).map(r => ({ account_id: r.account_id, badge: r.badge ?? 0 }))).catch(() => ({ data: null }))
  ]);
  const names = new Map((steamRes?.data ?? []).map(r => [String(r.account_id), r.personaname]));
  const ranks = new Map((rankRes?.data ?? []).map(r => [String(r.account_id), r.badge]));
  for (const p of scored) {
    const id = String(p.account_id);
    const steamName = cleanPlayerName(names.get(id));
    p.player_name = steamName;                       // Steam name (null if unknown / unreadable)
    if (!p.is_squad_member && steamName) p.label = steamName;  // squad keeps its nickname
    const badge = ranks.get(id) || 0;
    p.rank_badge = badge || null;                    // current rank badge (tier*10 + subrank)
    p.rank_name = badgeName(badge);                  // e.g. "Ritualist 4" - CURRENT rank, not at match time
  }
  // nemesis names follow the same rule
  const byId = new Map(scored.map(p => [String(p.account_id), p]));
  for (const p of scored) if (p.nemesis && !p.nemesis.nickname) {
    const k = byId.get(String(p.nemesis.account_id));
    if (k?.player_name) p.nemesis.nickname = k.player_name;
  }
}

async function buildMatchScoreboard(matchId, env, ctx, skipAccolades = false) {
  let res = await getEndpointData(
    `matchdetails:${matchId}`,
    `https://api.deadlock-api.com/v1/matches/${matchId}/metadata`,
    CONFIG.TTL.HISTORY, env, ctx, false
  );
  if (res.error || !res.data) {
    res = await getEndpointData(
      `matchdetails:${matchId}`,
      `https://api.deadlock-api.com/v1/matches/${matchId}/metadata`,
      CONFIG.TTL.HISTORY, env, ctx, true
    );
  }

  if (res.error) {
    return { error: `/v1/matches/${matchId}/metadata returned an error: ${res.error}. This is the confirmed endpoint path, so an error likely means the match hasn't finished replay-processing yet, or the match_id doesn't exist.` };
  }

  const raw = unwrapPayload(res.data);
  // FIX (confirmed live Aug 2026): the roster and match-level fields live
  // one level deeper, under `match_info`, not at the top level of the
  // payload - this was the actual cause of the earlier "no recognizable
  // player roster array" error. Falls back to `raw` itself if a future
  // API change ever flattens this, so it doesn't hard-break either way.
  const matchInfo = pickField(raw, ["match_info"]) || raw;
  const rosterRaw = pickField(matchInfo, ["players", "match_players", "player_info"]);
  if (!Array.isArray(rosterRaw) || rosterRaw.length === 0) {
    return { error: "Endpoint responded but no recognizable player roster array was found on the match payload, even after unwrapping match_info.", raw };
  }

  const matchDurationS = pickField(matchInfo, ["duration_s", "match_duration_s"]) ?? 0;
  const winningTeam = pickField(matchInfo, ["winning_team", "match_outcome"]);
  const matchStartTime = pickField(matchInfo, ["start_time"]) ?? null;
  const matchModeRaw = pickField(matchInfo, ["match_mode"]);
  const gameModeRaw = pickField(matchInfo, ["game_mode"]);
  const durationMin = Math.max(0.5, matchDurationS / 60);

  // NEW/CONFIRMED: hero_ban_ids is a real field on the raw payload,
  // confirmed live (Aug 2026) - it's a SIBLING of match_info (top-level on
  // `raw`), not nested inside it, so it's read from `raw` here, not
  // `matchInfo`. The exact field name is still a best-guess via pickField
  // since it wasn't independently spelled out anywhere beyond seeing it in
  // a live response - "banned_hero_ids" is what was actually observed.
  const bannedHeroIdsRaw = pickField(raw, ["banned_hero_ids"]) || [];
  const bannedHeroes = (Array.isArray(bannedHeroIdsRaw) ? bannedHeroIdsRaw : []).map(heroId => ({
    hero_id: heroId,
    hero: HERO_DICTIONARY[heroId] || `Unknown (${heroId})`,
                                                                                                hero_emoji: heroEmojiTag(heroId),
                                                                                                hero_image: heroArt(heroId, "card") || null // neutral card art - nobody played this hero, so no won/lost context applies
  }));
  const bannedHeroesText = bannedHeroes.length > 0
  ? bannedHeroes.map(h => `${h.hero_emoji} ${h.hero}`.trim()).join(", ")
  : "No hero bans found on this match's payload.";

  // NEW: fetched once per match_scoreboard call (not once per player) -
  // reuses buildPlayerItemBuild() (see its comment near getItemAssetsMap)
  // so every player's final item build can be attached below, using data
  // already present in this same payload (no extra upstream API calls
  // beyond the one getItemAssetsMap makes, which is itself cached 24h).
  // Same for the accolade catalog - fetched once, both cached 24h.
  const [{ map: itemAssetMap }, { map: accoladeAssetMap }, abilityAssetMap] = await Promise.all([
    getItemAssetsMap(env, ctx),
                                                                               skipAccolades ? Promise.resolve({ map: {} }) : getAccoladeAssetsMap(env, ctx),
    getAbilityAssetsMap(env).catch(() => ({}))
  ]);

  const players = rosterRaw.map(p => {
    const accountId = pickField(p, ["account_id", "steam_id", "player_id"]);
    const heroId = pickField(p, ["hero_id"]);
    const snaps = Array.isArray(p.stats) ? [...p.stats].sort((a, b) => a.time_stamp_s - b.time_stamp_s) : [];
    const finalSnap = snaps.length > 0 ? snaps[snaps.length - 1] : null;
    return {
      account_id: accountId != null ? String(accountId) : null,
                                hero_id: heroId ?? null,
                                team: pickField(p, ["team", "player_team"]) ?? null,
                                lane: pickField(p, ["assigned_lane", "lane"]) ?? null, // CONFIRMED field: assigned_lane
                                // NEW/CONFIRMED (live payload, Aug 2026): player_slot is a real field
                                // on every roster entry, and death_details[].killer_player_slot uses
                                // the exact same numbering - so no encoding scheme needs to be
                                // guessed at, just build a lookup keyed by this field (see
                                // resolvePlayerDeaths below).
                                player_slot: pickField(p, ["player_slot"]) ?? null,
                                party: num(pickField(p, ["party"])) || null, // same non-zero party id = queued together
                                // NEW/CONFIRMED: Valve's own official end-of-match MVP ranking for
                                // this player (1-12), distinct from and not always identical to our
                                // own peer-relative performance_score below - both are exposed so a
                                // BotGhost template can pick whichever it trusts more.
                                official_mvp_rank: pickField(p, ["mvp_rank"]) ?? null,
                                kills: Number(pickField(p, ["kills", "player_kills"])) || 0,
                                deaths: Number(pickField(p, ["deaths", "player_deaths"])) || 0,
                                assists: Number(pickField(p, ["assists", "player_assists"])) || 0,
                                net_worth: Number(pickField(p, ["net_worth"])) || 0,
                                last_hits: Number(pickField(p, ["last_hits"])) || 0,
                                denies: Number(pickField(p, ["denies"])) || 0,
                                hero_level: Number(pickField(p, ["level"])) || 0, // CONFIRMED field: level (not hero_level)
  // CONFIRMED: end-of-match hero damage/healing/boss(objective) damage
  // live in the FINAL periodic stats snapshot as player_damage/
  // player_healing/boss_damage, not as separate top-level fields.
  hero_damage: Number(finalSnap?.player_damage) || 0,
                                obj_damage: Number(finalSnap?.boss_damage) || 0,
                                healing: Number(finalSnap?.player_healing) || 0,
                                // NEW/CONFIRMED fields, all present verbatim in the final stats
                                // snapshot with self-explanatory names - none of these were being
                                // surfaced before even though the data was already being fetched.
                                shots_hit: Number(finalSnap?.shots_hit) || 0,
                                shots_missed: Number(finalSnap?.shots_missed) || 0,
                                hero_bullets_hit: Number(finalSnap?.hero_bullets_hit) || 0, // FIX: this was referenced in the output further down but never actually extracted here - always undefined until now
                                damage_mitigated: Number(finalSnap?.damage_mitigated) || 0,   // reduction from armor/resistances
                                damage_absorbed: Number(finalSnap?.damage_absorbed) || 0,     // soaked by barriers/shields on this player
                                damage_taken: Number(finalSnap?.player_damage_taken) || 0,
                                teammate_healing: Number(finalSnap?.teammate_healing) || 0,   // healing given to OTHERS (self_healing/player_healing above is on themselves)
  teammate_barriering: Number(finalSnap?.teammate_barriering) || 0, // barrier/shield given to OTHERS
                                bullet_kills: Number(finalSnap?.bullet_kills) || 0,
                                melee_kills: Number(finalSnap?.melee_kills) || 0,
                                ability_kills: Number(finalSnap?.ability_kills) || 0,
                                headshot_kills: Number(finalSnap?.headshot_kills) || 0,
                                // NEW/CONFIRMED: Valve's own official per-player outcome (see
                                // PLAYER_MATCH_OUTCOME_NAMES above) - distinguishes real wins/losses
                                // from penalized/abandoned/not-scored matches, which a simple
                                // team-vs-winning_team comparison can't do.
                                player_match_outcome: pickField(p, ["player_match_outcome"]) ?? null,
                                // NEW/CONFIRMED: souls broken down by where they came from, using the
                                // real EGoldSource enum (see GOLD_SOURCE_NAMES above) - built from the
                                // final snapshot's gold_sources array, keeping only sources that
                                // actually contributed gold this match.
                                gold_sources: Array.isArray(finalSnap?.gold_sources)
                                ? finalSnap.gold_sources
                                .filter(s => (s.gold ?? 0) > 0 && GOLD_SOURCE_NAMES[s.source])
                                .map(s => ({ source_id: s.source, label: GOLD_SOURCE_NAMES[s.source], gold: s.gold }))
                                .sort((a, b) => b.gold - a.gold)
                                : [],
                                // NEW: this player's final item build for the match, via the shared
                                // buildPlayerItemBuild() helper - see its comment for dedup/sort details.
                                lane_10m: {
                                  souls: interpolateSnapshotField(snaps, 600, "net_worth") ?? 0,
                                kills: interpolateSnapshotField(snaps, 600, "kills") ?? 0,
                                deaths: interpolateSnapshotField(snaps, 600, "deaths") ?? 0,
                                assists: interpolateSnapshotField(snaps, 600, "assists") ?? 0,
                                dmg: interpolateSnapshotField(snaps, 600, "player_damage") ?? 0,
                                obj: interpolateSnapshotField(snaps, 600, "boss_damage") ?? 0,
                                denies: interpolateSnapshotField(snaps, 600, "denies") ?? 0
                                },
                                items: buildPlayerItemBuild(p.items, itemAssetMap),
                                durationMin,
                                raw: p
    };
  });

  // NEW: slot -> player lookup, built directly from each roster entry's own
  // real player_slot field (see the comment above) - this is what makes
  // resolving death_details[].killer_player_slot into an actual player
  // possible without guessing at a numbering scheme.
  const slotToPlayer = new Map();
  for (const p of players) {
    if (p.player_slot != null) slotToPlayer.set(p.player_slot, p);
  }

  // NEW: NEMESIS TRACKER - resolves every death a player suffered this
  // match to who actually killed them (by hero, and by nickname if the
  // killer is also a squad member), tallied so the single most common
  // killer surfaces as "nemesis". Uses ONLY confirmed fields: death_details
  // (top-level, confirmed) and player_slot (confirmed, see above) - no
  // guessed encoding. A death whose killer_player_slot doesn't resolve to
  // anyone in slotToPlayer (e.g. an environmental/non-player death, if
  // those exist) is simply not counted rather than misattributed.
  function resolvePlayerNemesis(playerRaw) {
    const deaths = Array.isArray(playerRaw.death_details) ? playerRaw.death_details : [];
    if (deaths.length === 0) return { total_deaths: 0, resolved_deaths: 0, nemesis: null, breakdown: [], nemesis_text: null };

    const tally = new Map(); // killer account_id -> {..., count}
    let resolvedCount = 0;
    for (const d of deaths) {
      const killer = slotToPlayer.get(d.killer_player_slot);
      if (!killer) continue;
      resolvedCount++;
      const key = killer.account_id;
      if (!tally.has(key)) {
        const killerNickname = SQUAD_MAP[killer.account_id] || null;
        tally.set(key, {
          account_id: killer.account_id,
          nickname: killerNickname,
          mention: killerNickname ? discordMention(killer.account_id) : null,
                  hero: HERO_DICTIONARY[killer.hero_id] || `Unknown (${killer.hero_id})`,
                  hero_id: killer.hero_id,
                  hero_emoji: heroEmojiTag(killer.hero_id),
                  count: 0
        });
      }
      tally.get(key).count++;
    }

    const breakdown = [...tally.values()].sort((a, b) => b.count - a.count);
    const nemesis = breakdown[0] || null;
    const nemesisLabel = nemesis ? (nemesis.nickname || nemesis.hero) : null;

    return {
      total_deaths: deaths.length,
      resolved_deaths: resolvedCount, // may be < total_deaths if a death's killer_player_slot didn't match any roster player
      nemesis,
      breakdown, // every killer who got at least one kill on this player, most kills first
      // NEW: ready-to-post line, e.g. "Killed 3x by Wraith (ali)" or "Killed 2x by Wraith"
      nemesis_text: nemesis ? `Killed ${nemesis.count}x by ${nemesis.hero_emoji ? nemesis.hero_emoji + " " : ""}${nemesis.hero}${nemesis.nickname ? ` (${nemesis.nickname})` : ""}` : null
    };
  }

  // Rating via the shared rateLobby() (same formula the best-game scan uses).
  const lobbyRatings = rateLobby(players.map(p => ({
    team: p.team, lane: p.lane, kills: p.kills, deaths: p.deaths, assists: p.assists,
    net_worth: p.net_worth, durationMin: p.durationMin, snaps: p.raw?.stats ?? [],
    fs: p.raw?.stats?.length ? [...p.raw.stats].sort((x, y) => x.time_stamp_s - y.time_stamp_s).at(-1) : {}
  })));
  players.forEach((p, i) => { p.late_deaths = lobbyRatings[i].late_deaths; p.lane_lead_10 = lobbyRatings[i].lane_lead_10; });

  const scored = players.map((p, idx) => {
    const { rating: score, breakdown: rating_breakdown } = lobbyRatings[idx];
    const { grade, grade_color } = gradeFor(score);
    const squadNickname = SQUAD_MAP[p.account_id] || null;
    const heroName = HERO_DICTIONARY[p.hero_id] || `Unknown (${p.hero_id})`;
    const won = winningTeam != null && p.team != null ? (p.team === winningTeam) : null;

    const totalShots = p.shots_hit + p.shots_missed;
    const accuracyPct = totalShots > 0 ? Math.round((p.shots_hit / totalShots) * 100) : null;
    const nemesisInfo = resolvePlayerNemesis(p.raw);
    const accoladeInfo = resolvePlayerAccolades(p.raw, accoladeAssetMap);

    return {
      account_id: p.account_id,
      is_squad_member: squadNickname !== null,
      nickname: squadNickname,
      mention: squadNickname ? discordMention(p.account_id) : null,
                             label: squadNickname || heroName,
                             hero: heroName,
                             hero_id: p.hero_id,
                             hero_emoji: heroEmojiTag(p.hero_id),
                             // NEW: big won/lost portrait (same convention already used in
                             // summarizeMatch for match_history) - a proper thumbnail-sized image,
                             // not just the small custom emoji.
                             hero_icon: won === true ? (heroArt(p.hero_id, "won") || null) : won === false ? (heroArt(p.hero_id, "lost") || null) : (heroArt(p.hero_id, "card") || null),
                             team: p.team,
                             team_label: teamLabel(p.team), // "The Hidden King" / "The Archmother"
                             lane: p.lane,
                             won,
                             outcome_label: won === true ? "Won" : won === false ? "Lost" : "Unknown",
                             // NEW/CONFIRMED: Valve's own recorded outcome for this specific
                             // player (see PLAYER_MATCH_OUTCOME_NAMES above) - unlike `won` above
                             // (derived by comparing team to winning_team), this can also surface
                             // Penalized/PenalizedParty (an abandon) or Not Scored (voided match),
                             // which a plain win/loss boolean can't represent. Kept alongside
                             // `won`, not replacing it - `won` is still the simpler field for a
                             // template that only cares about win/loss.
                             official_outcome: PLAYER_MATCH_OUTCOME_NAMES[p.player_match_outcome] ?? null,
                             official_outcome_id: p.player_match_outcome,
                             is_valid_result: p.player_match_outcome === 1 || p.player_match_outcome === 2, // false for Penalized/PenalizedParty/NotScored/Invalid
                             party: p.party,
                             player_slot: p.player_slot,
                             kills: p.kills, deaths: p.deaths, assists: p.assists,
                             kda_line: `${p.kills} / ${p.deaths} / ${p.assists}`,
                             // NEW: these were already being extracted a few lines up (into the
                             // `players` array) but then silently dropped before ever reaching
                             // this actual output object - fixed, so BotGhost can finally read them.
                             last_hits: p.last_hits,
                             denies: p.denies,
                             hero_level: p.hero_level,
                             net_worth: p.net_worth,
                             hero_damage: p.hero_damage,
                             healing: p.healing,
                             obj_damage: p.obj_damage, // objective (boss/structure) damage
                             // NEW: Valve's own official end-of-match MVP rank (1-12, or null if
                             // this player wasn't ranked) - separate from performance_score below,
                             // which is this worker's own peer-relative z-score system. The two
                             // don't always agree (different methodology), so both are exposed.
                             official_mvp_rank: p.official_mvp_rank,
                             is_official_mvp: p.official_mvp_rank === 1,
                             // NEW: accuracy, tankiness, and support-impact stats - all confirmed,
                             // self-explanatory fields straight from the final periodic snapshot
                             // that simply weren't being surfaced before.
                             //
                             // CLARIFIED (confirmed against a real match): this is overall GUN/
                             // WEAPON accuracy (there's a separate tech_power field for ability/
                             // spirit scaling, so it isn't ability accuracy) - but it's shots_hit
                             // vs shots_missed across EVERYTHING shot at that match (lane creeps,
                             // jungle camps, structures, AND enemy heroes combined), not narrowly
                             // "accuracy against enemies." Verified via a real player: shots_hit
                             // (589) was ~5x bigger than hero_bullets_hit (121, bullets that
                             // specifically landed on an enemy hero) in the same snapshot - if
                             // shots_hit only counted hero hits those two numbers would match, so
                             // it clearly includes creep-farming shots too. hero_bullets_hit is
                             // exposed separately below as a raw count for anyone who wants
                             // "bullets that hit an enemy hero" specifically - there's no
                             // corresponding "hero_bullets_missed" field anywhere in the payload,
                             // so a hero-only accuracy PERCENTAGE isn't computable, only the hit
                             // count.
                             overall_accuracy_pct: accuracyPct,
                             overall_accuracy_text: accuracyPct !== null ? `${accuracyPct}% overall (${p.shots_hit}/${totalShots} shots, all targets)` : "No data",
                             hero_bullets_hit: p.hero_bullets_hit, // bullets that landed on an enemy HERO specifically - no miss counter exists for this narrower case, so no percentage
                             damage_mitigated: p.damage_mitigated,
                             damage_absorbed: p.damage_absorbed,
                             damage_taken: p.damage_taken,
                             teammate_healing: p.teammate_healing,
                             teammate_barriering: p.teammate_barriering,
                             kill_breakdown: { bullet: p.bullet_kills, melee: p.melee_kills, ability: p.ability_kills, headshot: p.headshot_kills },
                             // NEW: who killed this player the most this match, resolved via the
                             // confirmed player_slot field (see resolvePlayerNemesis above) - null
                             // fields throughout if this player had 0 deaths or none resolved.
                             nemesis: nemesisInfo.nemesis,
                             nemesis_text: nemesisInfo.nemesis_text,
                             nemesis_breakdown: nemesisInfo.breakdown,
                             deaths_resolved: nemesisInfo.resolved_deaths,
                             deaths_total: nemesisInfo.total_deaths,
                             // NEW: Valve's own official end-of-match awards for this player (the
                             // postgame-screen badges), resolved to real names via the assets
                             // catalog (see resolvePlayerAccolades / getAccoladeAssetsMap).
                             accolades: accoladeInfo.accolades,
                             accolades_text: accoladeInfo.accolades_text, // ready-to-paste "🏅 Kill Leader · 🏅 Most Souls"
                             accolades_count: accoladeInfo.accolades_count,
                             // NEW/CONFIRMED: souls broken down by source, using the real
                             // EGoldSource enum (see GOLD_SOURCE_NAMES above) - e.g. how much of
                             // this player's net worth came from farming vs kills vs objectives.
                             // Sorted highest first, zero/unrecognized sources already filtered out.
                             gold_breakdown: p.gold_sources,
                             gold_breakdown_text: p.gold_sources.length > 0
                             ? p.gold_sources.slice(0, 3).map(s => `${s.label}: ${s.gold.toLocaleString()}`).join(", ")
                             : "No data",
                             // NEW: full item build for this player, named and ordered (tier
                             // ascending when known, purchase-time otherwise - see
                             // buildPlayerItemBuild's comment for the full caveat on tier sorting).
                             lane_10m: p.lane_10m,
                             items: p.items,
                             items_build_text: p.items.length > 0 ? p.items.map(i => i.item_name).join(", ") : "No item data",
                             performance_score: Math.round(score),
                             rating: score,          // 0-100, one decimal (50 = lobby average)
                             rating_breakdown,       // points per stat, e.g. { objectives: +9.1, late_deaths: -4.2, ... }
                             grade, grade_color,     // Statlocker-style S+ ... F
                             lane_lead_10: Math.round(p.lane_lead_10 ?? 0),
                             late_deaths: p.late_deaths,
    };
  });

  // NEW: kill and death times per player (seconds), from Valve's death_details
  // (game_time_s + killer_player_slot). Used for the kill/death timeline.
  {
    const bySlot = new Map(scored.map(sp => [sp.player_slot, sp]));
    for (const sp of scored) { sp.death_times = []; sp.kill_times = []; sp.death_events = []; sp.kill_events = []; }
    players.forEach((pl, i) => {
      const victim = scored[i];
      // souls over time (one point per periodic snapshot) for the match page's per-player curve
      victim.nw_timeline = (Array.isArray(pl.raw?.stats) ? [...pl.raw.stats] : []).sort((a, b) => a.time_stamp_s - b.time_stamp_s)
        .map(x => [Math.round(Number(x.time_stamp_s) || 0), Math.round(Number(x.net_worth) || 0)]);
      // ability order: each ability shows up once when unlocked (upgrade_id 0) and once per upgrade.
      // Listed in the order each one reached its final level, with that level (StatLocker-style).
      const ab = new Map();
      for (const it of (Array.isArray(pl.raw?.items) ? [...pl.raw.items] : []).sort((a, b) => a.game_time_s - b.game_time_s)) {
        if (itemAssetMap[it.item_id] || !abilityAssetMap[it.item_id]) continue;
        const e = ab.get(it.item_id) || { id: it.item_id, level: 0, done: 0, unlock: null, ups: [] };
        e.done = Math.round(Number(it.game_time_s) || 0); if (Number(it.upgrade_id)) { e.level++; e.ups.push(e.done); } else e.unlock = e.done;
        ab.set(it.item_id, e);
      }
      victim.ability_order = [...ab.values()].sort((a, b) => b.level - a.level || a.done - b.done)
        .map(e => ({ name: abilityAssetMap[e.id]?.name || null, image: abilityAssetMap[e.id]?.image || null, level: e.level, done: e.done, unlock: e.unlock, ups: e.ups }));
      for (const d of (Array.isArray(pl.raw?.death_details) ? pl.raw.death_details : [])) {
        const t = Number(d.game_time_s);
        if (!Number.isFinite(t)) continue;
        victim.death_times.push(t);
        const killer = bySlot.get(d.killer_player_slot);
        victim.death_events.push({ t, by_hero_id: killer && killer !== victim ? killer.hero_id : null });
        if (killer && killer !== victim) { killer.kill_times.push(t); killer.kill_events.push({ t, victim_hero_id: victim.hero_id }); }
      }
    });
    for (const sp of scored) { sp.death_times.sort((a, b) => a - b); sp.kill_times.sort((a, b) => a - b); sp.death_events.sort((a, b) => a.t - b.t); sp.kill_events.sort((a, b) => a.t - b.t); }
  }

  // Badges 2.0: what each squad member earned this match (same maths as the badge lab).
  {
    const sb = squadBadgesForMatch(matchInfo, itemAssetMap);
    // Only badges unlocked for the FIRST time in this match go on the image.
    const idx = Object.keys(sb).some(k => sb[k].all.length) ? await updateBadgeIndex(env, ctx, matchId) : null;
    const shown = idx ? await medalIndex(env, ctx).catch(() => idx) : null;
    for (const sp of scored) {
      const got = sp.is_squad_member ? sb[sp.account_id] : null;
      sp.badges_earned = got?.stamped ?? [];  // everything earned this game (highest rung per ladder)
      sp.badges_all = got?.all ?? [];         // every badge the game qualified for
      sp.badges = shown && got ? firstTimeBadges(shown, sp.account_id, matchId, got.all) : []; // NEW unlocks only - what the image shows
      sp.badges_text = sp.badges.map(x => `${x.emoji} ${x.name}`).join(" · ");
    }
    if (idx) await rememberPendingBadges(env, idx, matchId, Object.fromEntries(Object.entries(sb).map(([id, v]) => [id, v.all.map(b => b.id)])));
  }

  // NEW: real player names (Steam) + each player's current rank, one batch
  // call each for the whole lobby. Squad members keep their squad nickname.
  await enrichLobbyNamesAndRanks(scored, matchId, env, ctx);

  // UPDATED: Valve's own official_mvp_rank now takes priority over this
  // worker's performance_score whenever Valve actually ranked a player -
  // NOT a full replacement, because official_mvp_rank isn't confirmed to
  // be populated for all 12 players every match (a real sample showed only
  // 1 of 4 team-0 players had a non-null value, the rest were null). A
  // straight sort-by-official-rank-alone would leave most of the lobby
  // tied/unranked and break the "always a clean #1-12 board with medals"
  // guarantee. So: both officially ranked -> Valve's order wins outright;
  // only one side is officially ranked -> that side wins outright; neither
  // is officially ranked -> fall back to performance_score. This gives
  // Valve final say over anyone it actually ranked, while still
  // guaranteeing a full ordered board on matches where it ranked nobody or
  // only a few.
  // Ordered by rating only; Valve's MVP / Key Players keep their own tags.
  scored.sort((a, b) => b.rating - a.rating || (b.kills + b.assists) - (a.kills + a.assists));

  scored.forEach((p, idx) => {
    p.rank = idx + 1;
    p.medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : "";
    // NEW: flags whether THIS position came from Valve's own ranking or
    // from performance_score filling a gap - useful if a template wants to
    // visually distinguish "Valve said so" from "our own estimate".
    p.rank_source = "rating";
    p.valve_title = p.official_mvp_rank === 1 ? "MVP" : (p.official_mvp_rank === 2 || p.official_mvp_rank === 3) ? "KEY PLAYER" : null;
    p.display_line = `${p.medal ? p.medal + " " : `#${p.rank} `}${p.hero_emoji} ${p.label} — ${p.performance_score}${p.official_mvp_rank != null ? " ⭐" : ""}`.trim();
  });
  const soulTimeline = computeSoulSwingTimeline(players, matchDurationS);
  const midbossKills = detectObjectiveWindows(players, "gold_boss", "Mid-Boss");
  const urnEvents = detectObjectiveWindows(players, "gold_treasure", "Soul Urn");
  const { lane_winners: laneWinners, lane_winners_text: laneWinnersText, note: laneNote } = computeLaneWinners(players);

  const notes = [
    "Mid-Boss and Soul Urn are detected from step-increases in each player's gold_boss/gold_treasure totals between periodic snapshots (roughly every 3-5 min) - so window_start_s/window_end_s bound when it happened, not an exact second.",
    "team 0/1 -> The Hidden King / The Archmother is a best-guess mapping direction (names updated for the Jan 2026 Patron rename; the 0/1 direction itself is still not confirmed live) - swap TEAM_NAMES in the worker if it comes out backwards.",
    // NEW: confirmed live Aug 2026 - player_slot is a real, present field on
    // every roster entry, and killer_player_slot in each player's
    // death_details uses that exact same numbering. This is what makes the
    // nemesis/nemesis_text fields on each scoreboard entry possible - no
    // encoding scheme was guessed, the lookup is built straight from the
    // match's own player_slot values.
    "nemesis/nemesis_text on each scoreboard entry resolve killer_player_slot against every roster player's own player_slot field (both confirmed live) - deaths_resolved vs deaths_total shows if any deaths in a match couldn't be matched to a roster player.",
    "Scoreboard rank/medal/#1-12 order now prioritizes Valve's own official_mvp_rank over this worker's performance_score whenever Valve actually ranked that player - performance_score only decides the order among players Valve didn't rank. A real sample showed official_mvp_rank is null for most players (only 1 of 4 sampled had a value), so most matches will still be ordered mainly by performance_score with Valve's pick(s) slotted in wherever they ranked. Each entry's rank_source field says which one decided its position.",
    "gold_breakdown/official_outcome are read from Valve's own EGoldSource and EPlayerMatchOutcome protobuf enums (source: SteamTracking/Protobufs on GitHub, not this project's own guessing) - EGoldSource was cross-checked against 6 independent fields in a real match (lane creep, neutral creep, Mid-Boss, Soul Urn, assists, and denies gold all matched exactly), EPlayerMatchOutcome only had its Loss(2) value confirmed against a live sample - the Win/Penalized/NotScored values are taken from the enum definition itself, not independently observed live.",
    "overall_accuracy_pct is gun/weapon accuracy across EVERYTHING shot at this match (creeps, jungle, structures, and enemy heroes combined), not narrowly accuracy against enemies - confirmed by comparing shots_hit against the separate hero_bullets_hit field in a real match, which was ~5x smaller. There's no missed-shots-at-heroes field anywhere in the payload, so a hero-only accuracy percentage isn't computable, only the raw hero_bullets_hit count.",
    // NEW: transparency notes for this revision's additions.
    "midboss_kills/urn_events now credit only ONE team per time window (whichever side had the larger total gold gain that window) instead of both - a real match showed both teams registering a claim in the exact same window, which isn't physically possible (only one side can hold the objective at a time). A genuine exact tie is reported as team_label: \"Contested\" rather than guessing a winner.",
    "lane_winners now marks a lane is_draw:true (winning_team: null) when the net-worth margin at 10:00 is under 5% of the smaller side's net worth - a 100-200 soul edge from near-identical farm patterns isn't a meaningful lane win. Each laner also gets hero_image (Gloat if their side won the lane, Critical if it lost, neutral card art on a Draw) and damage_at_10min/deaths_at_10min.",
    "banned_heroes reads raw.banned_hero_ids, confirmed present on a live match payload as a SIBLING of match_info (not nested inside it) - the exact field name itself is still a best-guess pickField (only 'banned_hero_ids' has actually been observed), so this returns an empty list rather than erroring if a future payload uses a different name.",
    "Every player's items[] now uses the shared, deduped final-build logic (see buildPlayerItemBuild) and sorts by item_tier ascending (item_tier is now a CONFIRMED field from the open-source v2 assets model, not a guess). item_name/item_image/item_slot come from the v2 assets endpoint, preferring the current shop art over the small mod icon. NOTE: the switch to the v2 assets endpoint could not be tested live from the dev environment - if items ever come back empty after deploy, revert ASSETS_ITEMS_URL to the v1 line preserved in a comment beside it.",
    "FIX: items[] now excludes hero ABILITY entries that were showing up mixed in with real purchases - confirmed via a real Abrams match, which had 4 extra \"items\" exactly named Shoulder Charge/Siphon Life/Seismic Impact/Infernal Resilience (Abrams' own 4 real abilities). Every genuine item's resolved image falls under /images/upgrades/mods_weapon|mods_armor|mods_tech/ (Deadlock's 3 real item categories); these 4 fell under /images/abilities/ instead, which is the filter now applied.",
    "accolades[] on each player are Valve's OWN official end-of-match awards (postgame-screen badges), resolved to real names (accolade_id -> flavor_name) via the assets /v2/accolades endpoint - field names and endpoint path both CONFIRMED from the open-source assets repo, but the live response couldn't be tested from the dev environment. Any accolade_id that fails to resolve falls back to \"Accolade <id>\" rather than inventing a name (its `resolved` field is false). accolade_threshold_achieved of -1 (not achieved) is filtered out; 0/1/2 are the tier reached (higher = better) but the tier NAMES aren't confirmed, so it's exposed as tier_index, not a bronze/silver/gold label."
  ];
  if (laneNote) notes.push(laneNote);

  // --- BotGhost-ready text blocks ---
  // These need zero further formatting in BotGhost - drop straight into a
  // message's content or an embed description field.
  // UPDATED: `mvp` is now just "whoever's ranked #1 after sorting" - and
  // since that sort now prioritizes official_mvp_rank, mvp and official_mvp
  // below will usually be the SAME player whenever Valve ranked anyone #1.
  // They only diverge on a match where Valve didn't rank anyone as MVP, in
  // which case `mvp` falls back to this worker's top performance_score and
  // `official_mvp` is null. Both fields are kept so a template doesn't need
  // to care which case it's in.
  const mvpEntry = scored[0] || null;
  const podiumText = scored.slice(0, 3).map(p => p.display_line).join("\n");
  const fullScoreboardText = scored.map(p => p.display_line).join("\n");
  const squadOnlyEntries = scored.filter(p => p.is_squad_member);
  const squadScoreboardText = squadOnlyEntries.length > 0
  ? squadOnlyEntries.map(p => `#${p.rank}/12 ${p.hero_emoji} ${p.label} — ${p.performance_score}`).join("\n")
  : "No squad members found in this match.";

  // NEW: clean 1-12 in-game performance ranking - number + hero emote, with
  // the NAME shown (bold) only for squad members so a friend instantly spots
  // where they placed out of 12, without the score/medal clutter of
  // scoreboard_text. This is the "1- <emote> / 2- <emote> teacup" layout.
  const rankingText = scored
  .map(p => `${p.rank}. ${p.hero_emoji}${p.is_squad_member ? ` **${p.label}**` : ""}`)
  .join("\n");
  const midbossText = midbossKills.length > 0 ? midbossKills.map(e => e.summary).join("\n") : "No Mid-Boss kills detected this match.";
  const urnText = urnEvents.length > 0 ? urnEvents.map(e => e.summary).join("\n") : "No Soul Urn deliveries detected this match.";

  // NEW: per-objective claim tally (how many windows each team secured) -
  // a compact "Mid-Boss: The Hidden King 6, The Archmother 5" summary,
  // far more recap-friendly than the verbose window-by-window midboss_text.
  // Built from the same detectObjectiveWindows results, so it inherits the
  // one-team-per-window fix. Contested windows (team null) are counted
  // separately, not attributed to either side.
  function tallyObjective(events, objectiveLabel) {
    const byTeam = new Map();
    let contested = 0;
    for (const e of events) {
      if (e.team == null) { contested++; continue; }
      byTeam.set(e.team, (byTeam.get(e.team) || 0) + 1);
    }
    const parts = [...byTeam.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([team, count]) => ({ team, team_label: teamLabel(team), count }));
    const textParts = parts.map(p => `${p.team_label} ${p.count}`);
    if (contested > 0) textParts.push(`Contested ${contested}`);
    return {
      objective: objectiveLabel,
      total: events.length,
      by_team: parts,
      contested,
      text: events.length > 0 ? `${objectiveLabel}: ${textParts.join(", ")}` : `${objectiveLabel}: none`
    };
  }
  const exactObj = extractExactObjectives(matchInfo);
  // Prefer Valve's exact Mid-Boss records; the gold-jump guess is only a fallback.
  const midbossSummary = exactObj.has_mid_boss_data
    ? (() => {
        const by_team = [0, 1].map(t => ({ team: t, team_label: teamLabel(t), count: exactObj.rejuvenator_count[t], steals: exactObj.rejuvenator_steals[t] })).filter(x => x.count > 0).sort((a, b) => b.count - a.count);
        const total = exactObj.rejuvenators.length;
        return { objective: "Rejuvenator", total, by_team, contested: 0,
          text: total ? `Rejuvenators: ${by_team.map(x => `${x.team_label} ${x.count}${x.steals ? ` (${x.steals} stolen)` : ""}`).join(", ")}` : "Rejuvenators: none" };
      })()
    : tallyObjective(midbossKills, "Mid-Boss");
  const urnSummary = tallyObjective(urnEvents, "Soul Urn");
  const objectiveSummaryText = `${midbossSummary.text}\n${urnSummary.text}`;

  // NEW: ONE consolidated, paste-ready "Match Recap" block for a single
  // embed description - result + duration, bans, objective control, and the
  // 3 lane outcomes, all in one field. This is what a "Match Recap" button
  // wants: no wiring up three separate fields, just drop this in.
  const matchRecapText = [
    `**${teamLabel(winningTeam)} won** · ${fmtTime(matchDurationS)}`,
    ``,
    `**Bans:** ${bannedHeroesText}`,
    ``,
    `**Objectives**`,
    objectiveSummaryText,
    ``,
    `**Lanes (@ 10:00)**`,
    laneWinnersText
  ].join("\n");

  // NEW: Valve's own official MVP for the match (official_mvp_rank === 1),
  // separate from this worker's own performance_score-based `mvp` above -
  // the two don't always agree, so both get their own ready-to-use fields.
  const officialMvpEntry = scored.find(p => p.is_official_mvp) || null;
  const officialMvpText = officialMvpEntry
  ? `🏆 ${officialMvpEntry.hero_emoji} ${officialMvpEntry.label} was the match MVP`
  : "No MVP was found on this match's payload.";

  // NEW: squad-only nemesis summary, same "only your squad's members"
  // pattern as squad_scoreboard_text above - who killed each squad member
  // the most this match.
  const squadNemesisText = squadOnlyEntries.length > 0
  ? squadOnlyEntries
  .map(p => `${p.label}: ${p.nemesis_text || (p.deaths_total > 0 ? "Deaths couldn't be resolved to a killer" : "Didn't die this match")}`)
  .join("\n")
  : "No squad members found in this match.";

  return {
    match_id: String(matchId),
    match_duration_s: matchDurationS,
    match_duration_formatted: fmtTime(matchDurationS),
    match_start_time: matchStartTime, // unix seconds (or ISO, depending on payload)
    match_mode_label: gameModeRaw === 4 || gameModeRaw === "StreetBrawl" ? "Street Brawl"
      : (MATCH_MODE_NAMES[matchModeRaw] || (typeof matchModeRaw === "string" ? matchModeRaw.replace(/([a-z])([A-Z])/g, "$1 $2") : null)),
    winning_team: winningTeam ?? null,
    winning_team_label: teamLabel(winningTeam), // NEW
    rating_model: "fitted to Statlocker MVP scores (5 matches, 60 players)",
    scoreboard: scored, // full 12-player array, ranked - use for building custom layouts
    soul_timeline: soulTimeline,
    mvp: mvpEntry, // rank #1 player by this worker's own performance_score (e.g. {match_scoreboard.mvp.label})
    official_mvp: officialMvpEntry, // NEW: Valve's own official match MVP (official_mvp_rank === 1), or null if not on the payload
    official_mvp_text: officialMvpText, // NEW: ready to paste
    podium_text: podiumText, // top 3 only (by performance_score), ready to paste
    scoreboard_text: fullScoreboardText, // all 12, ready to paste
    squad_scoreboard_text: squadScoreboardText, // only your squad's members, with their rank out of 12
    ranking_text: rankingText, // NEW: clean 1-12 list, "1. <emote> / 9. <emote> **teacup**"
    squad_nemesis_text: squadNemesisText, // NEW: only your squad's members, who killed them most this match
    // Badges 2.0: one line per squad member who earned something, rarest first
    squad_badges_text: scored.filter(p => p.badges?.length).map(p => `**${p.label}** unlocked ${p.badges_text}`).join("\n") || "No new badges this match.",
    has_new_badges: scored.some(p => p.badges?.length),
    average_badge_match: averageBadge([num(exactObj?.average_badge?.[0]), num(exactObj?.average_badge?.[1])]),
    average_rank_match: badgeName(averageBadge([num(exactObj?.average_badge?.[0]), num(exactObj?.average_badge?.[1])])),
    ...exactObj, // rejuvenators / rejuvenator_count / objectives_destroyed / average_badge (exact, from Valve)
    midboss_kills: midbossKills, // each entry {team, team_label, window_start_s, window_end_s, window_formatted, objective, summary}
    midboss_text: midbossText, // ready to paste
    urn_events: urnEvents, // each entry {team, team_label, window_start_s, window_end_s, window_formatted, objective, summary}
    urn_text: urnText, // ready to paste
    lane_winners: laneWinners, // per-lane winner based on an interpolated 10-minute net worth snapshot, or null - see objectives_notes
    lane_winners_text: laneWinnersText, // ready to paste
    banned_heroes: bannedHeroes, // NEW: each entry {hero_id, hero, hero_emoji, hero_image}
    banned_heroes_text: bannedHeroesText, // NEW: ready to paste
    // NEW: compact objective-control tallies (per team, per objective) -
    // e.g. midboss_summary.text = "Mid-Boss: The Hidden King 6, The Archmother 5"
    midboss_summary: midbossSummary,
    urn_summary: urnSummary,
    objective_summary_text: objectiveSummaryText, // both objectives, ready to paste
    // NEW: ONE consolidated Match Recap block + dedicated embed fields, so a
    // "Match Recap" button just wires these four straight into a BotGhost
    // embed (Title / Description / Color / Thumbnail) - no assembling three
    // separate fields. Color follows the winning team; thumbnail is the
    // match MVP's hero portrait.
    match_recap_text: matchRecapText,
    recap_embed_title: `Match Recap · ${teamLabel(winningTeam)} won`,
    recap_embed_description: matchRecapText,
    recap_embed_color_int: teamColorInt(winningTeam),
    recap_embed_thumbnail_url: evenThumb((officialMvpEntry ?? mvpEntry)?.hero_icon ?? null),
    objectives_notes: notes,
    raw // full raw payload
  };
}


// ============================================================
// BEST GAME EVER (every squad game, rated with the same formula)
// ============================================================
// /v1/matches/metadata (bulk) returns up to 1000 matches per call filtered by
// account_ids, with every player's stats - so the whole squad's history is
// rated page by page with rateLobby(), the exact formula the match image
// uses. Progress lives in ONE small KV record; each player keeps their top 10
// games plus a running count/average. The scan resumes from a match_id
// cursor, so after the first backfill each run only reads brand-new games.
const BEST_GAMES_KEY = "best_games:v1";
const BEST_GAMES_TOP_N = 10;
const BEST_SCAN_PAGE = 100; // matches per bulk call
const BEST_STATS_COLS = ["time_stamp_s", "net_worth", "deaths", "player_damage", "boss_damage", "teammate_healing",
  "teammate_barriering", "self_healing", "damage_mitigated", "gold_lane_creep", "gold_neutral_creep", "gold_treasure"];

async function readBestGames(env) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return null;
  const idx = await medalIndex(env, null).catch(() => null);
  if (idx?.top && idx.rules === MEDAL_RULES_HASH) {
    const players = Object.fromEntries(squadIds.map(id => [id, { games: num(idx.stats?.[id]?.games), rating_sum: num(idx.stats?.[id]?.rsum), top: idx.top[id] || [] }]));
    return { complete: true, cursor: num(idx.cursor), matches_seen: Object.values(players).reduce((t, p) => t + p.games, 0), updated_at: Date.now(), players, source: "badge_index" };
  }
  // until the automatic recount has filled the lists in: the old scan's saved copy
  try { const raw = await kv.get(BEST_GAMES_KEY); if (raw) return JSON.parse(raw); } catch (e) {}
  return null;
}

// ============================================================
// BADGE LAB - real squad numbers for balancing the 2.0 badges
// ============================================================
// ?type=badge_lab            -> scans a few pages of squad matches, then shows the report
// ?type=badge_lab&reset=1    -> start over
// ?type=badge_lab&view=html  -> the same report as a styled page
// One KV write per call. Each scanned squad-player-game becomes one compact row.
const LAB_KEY = "badge_lab:v2"; // v2: Street Brawl skipped, match IDs on rare hits, new fields
const LAB_PAGE = 60, LAB_PAGES_PER_CALL = 3;
const LAB_FIELDS = ["kills", "deaths", "assists", "nw", "lh", "denies", "dmg", "obj", "heal", "mitig", "rating", "lobby_rank",
  "mvp", "key", "won", "dur_s", "multikill", "rejuv_mine", "rejuv_enemy", "rejuv_stolen", "min_lead", "max_lead", "end_lead",
  "lane_margin", "spike_w", "spike_v", "spike_s", "squad_n", "nemesis", "level", "hero_id", "start", "team_kills",
  "team_rank", "first_blood", "enemy_left", "mb_total", "ns"];
const LI = Object.fromEntries(LAB_FIELDS.map((f, i) => [f, i]));

function labUrl(minMatchId) {
  const extra = BEST_STATS_COLS.map(c => `stats.${c}`).join(",");
  return `${API_BASE}/matches/metadata?account_ids=${SQUAD_IDS_CSV}&game_mode=normal&include_info=true&include_player_info=true`
    + `&include_mid_boss=true&include_player_items=true&include_player_death_details=true`
    + `&extra_player_columns=${extra}&min_match_id=${minMatchId}&limit=${LAB_PAGE}`;
}

function labRowsForMatch(m, itemMap) {
  const players = Array.isArray(m.players) ? m.players : [];
  if (players.length < 10) return [];
  const durS = num(m.duration_s), durationMin = durS / 60;
  if (durationMin < 8) return [];
  // Street Brawl, private lobbies and bot games never count (the URL already asks for normal mode; this double-checks).
  if (isStreetBrawlMatch(m) || m.match_mode === 2 || m.match_mode === 3) return [];
  const winTeam = teamNum(m.winning_team);
  const entries = players.map(p => {
    const ts = p.stats_time_stamp_s || [];
    const snaps = ts.map((t, i) => ({ time_stamp_s: t, net_worth: p.stats_net_worth?.[i], deaths: p.stats_deaths?.[i] }));
    const fs = Object.fromEntries(BEST_STATS_COLS.map(c => [c, (p[`stats_${c}`] || []).at(-1) ?? 0]));
    return { team: teamNum(p.team), lane: p.assigned_lane ?? null, kills: num(p.kills), deaths: num(p.deaths), assists: num(p.assists),
      net_worth: num(p.net_worth), durationMin, snaps, fs, hasStats: ts.length > 0, raw: p, slot: p.player_slot };
  });
  if (entries.filter(e => e.hasStats).length < 10) return [];
  const ratings = rateLobby(entries);
  const order = ratings.map((r, i) => [r.rating, i]).sort((a, b) => b[0] - a[0]);
  const lobbyRank = new Map(order.map(([, i], k) => [i, k + 1]));
  const teamRank = new Map();
  for (const tm of [0, 1]) order.filter(([, i]) => entries[i].team === tm).forEach(([, i], k) => teamRank.set(i, k + 1));

  // kill times per killer slot + who killed whom
  const killTimes = new Map(), killedBy = new Map();
  for (const e of entries) {
    for (const d of (Array.isArray(e.raw.death_details) ? e.raw.death_details : [])) {
      const t = num(d.game_time_s), k = d.killer_player_slot;
      if (k == null || k === e.slot) continue;
      if (!killTimes.has(k)) killTimes.set(k, []);
      killTimes.get(k).push(t);
      const key = `${e.slot}:${k}`; killedBy.set(key, (killedBy.get(key) || 0) + 1);
    }
  }
  // first blood = the earliest death of the match caused by an enemy player
  let fb = null;
  for (const e of entries) for (const d of (Array.isArray(e.raw.death_details) ? e.raw.death_details : [])) {
    const k = d.killer_player_slot;
    if (k == null || k === e.slot) continue;
    if (!fb || num(d.game_time_s) < fb.t) fb = { t: num(d.game_time_s), slot: k };
  }
  const multi = slot => {
    const ts = (killTimes.get(slot) || []).sort((a, b) => a - b);
    let best = 0;
    for (let i = 0, j = 0; i < ts.length; i++) { while (ts[i] - ts[j] > 20) j++; best = Math.max(best, i - j + 1); }
    return best;
  };

  // team soul difference over time (team 0 minus team 1)
  const tsRef = (entries.find(e => e.snaps.length > 5)?.snaps ?? []).map(s => s.time_stamp_s);
  const diffs = tsRef.map(t => entries.reduce((a, e) => a + (e.team === 0 ? 1 : -1) * (interpolateSnapshotField(e.snaps, t, "net_worth") ?? 0), 0));

  // rejuvenators
  const mb = Array.isArray(m.mid_boss) ? m.mid_boss : [];
  const rj = { 0: 0, 1: 0 }, stolen = { 0: 0, 1: 0 };
  for (const r of mb) {
    const c = teamNum(r.team_claimed ?? r.team_killed), k = teamNum(r.team_killed);
    if (c !== 0 && c !== 1) continue;
    rj[c]++; if (k != null && k !== c) stolen[c]++;
  }

  // lane sums at 10:00
  const nw10 = e => interpolateSnapshotField(e.snaps, 600, "net_worth") ?? 0;
  const laneSum = (lane, team) => entries.filter(e => e.lane === lane && e.team === team).reduce((a, e) => a + nw10(e), 0);

  const squadIn = entries.filter(e => SQUAD_MAP[String(e.raw.account_id)]);
  const teamKills = { 0: 0, 1: 0 }; for (const e of entries) if (e.team === 0 || e.team === 1) teamKills[e.team] += e.kills;
  const out = [];
  entries.forEach((e, i) => {
    const id = String(e.raw.account_id);
    if (!SQUAD_MAP[id]) return;
    const sign = e.team === 0 ? 1 : -1, en = e.team === 0 ? 1 : 0;
    const lead = diffs.map(d => d * sign);
    const spend = { weapon: 0, vitality: 0, spirit: 0 };
    const latest = new Map();
    for (const it of [...(e.raw.items || [])].sort((a, b) => num(a.game_time_s) - num(b.game_time_s))) latest.set(it.item_id, it);
    for (const [iid, it] of latest) {
      if (num(it.sold_time_s) > 0) continue;
      const a = itemMap[iid]; if (!a || spend[a.slot] == null) continue;
      spend[a.slot] += ({ 1: 800, 2: 1600, 3: 3200, 4: 6400 })[a.tier] ?? (num(a.cost) || 0);
    }
    let nem = 0; for (const o of entries) nem = Math.max(nem, killedBy.get(`${e.slot}:${o.slot}`) || 0);
    const row = new Array(LAB_FIELDS.length).fill(0);
    const set = (f, v) => { row[LI[f]] = Math.round(Number(v) || 0); };
    set("kills", e.kills); set("deaths", e.deaths); set("assists", e.assists); set("nw", e.net_worth);
    set("lh", e.raw.last_hits); set("denies", e.raw.denies); set("dmg", e.fs.player_damage); set("obj", e.fs.boss_damage);
    set("heal", num(e.fs.teammate_healing) + num(e.fs.teammate_barriering)); set("mitig", e.fs.damage_mitigated);
    row[LI.rating] = Math.round(ratings[i].rating * 10) / 10; set("lobby_rank", lobbyRank.get(i));
    set("mvp", e.raw.mvp_rank === 1 ? 1 : 0); set("key", e.raw.mvp_rank === 2 || e.raw.mvp_rank === 3 ? 1 : 0);
    set("won", winTeam != null && e.team === winTeam ? 1 : 0); set("dur_s", durS); set("multikill", multi(e.slot));
    set("rejuv_mine", rj[e.team] ?? 0); set("rejuv_enemy", rj[en] ?? 0); set("rejuv_stolen", stolen[e.team] ?? 0);
    set("min_lead", lead.length ? Math.min(...lead) : 0); set("max_lead", lead.length ? Math.max(...lead) : 0); set("end_lead", lead.at(-1) ?? 0);
    set("lane_margin", e.lane != null ? laneSum(e.lane, e.team) - laneSum(e.lane, en) : 0);
    set("spike_w", spend.weapon); set("spike_v", spend.vitality); set("spike_s", spend.spirit);
    set("squad_n", squadIn.filter(s => s.team === e.team).length); set("nemesis", nem); set("level", e.raw.player_level);
    set("hero_id", e.raw.hero_id); set("start", unixTime(m.start_time)); set("team_kills", teamKills[e.team]);
    set("team_rank", teamRank.get(i)); set("first_blood", fb && fb.slot === e.slot ? 1 : 0);
    set("enemy_left", entries.filter(o => o.team === en && num(o.raw.abandon_match_time_s) > 0).length);
    set("mb_total", mb.length); set("ns", notScored(e.raw.player_match_outcome) ? 1 : 0);
    out.push({ id, row, match_id: String(m.match_id) });
  });
  return out;
}

async function scanBadgeLab(env, ctx, reset) {
  const kv = env.DEADLOCK_KV || env.KV;
  let state = null;
  if (!reset && kv) { try { const raw = await kv.get(LAB_KEY); if (raw) state = JSON.parse(raw); } catch (e) {} }
  if (!state || state.v !== 2) state = { v: 2, cursor: 0, complete: false, rows: [] };
  const { map: itemMap } = await getItemAssetsMap(env, ctx);
  let fetched = 0, error = null;
  if (!state.complete) {
    for (let i = 0; i < LAB_PAGES_PER_CALL; i++) {
      let list;
      try {
        const res = await fetch(labUrl(state.cursor + 1), { headers: API_HEADERS });
        if (res.status === 404) { state.complete = true; break; }
        if (!res.ok) { error = res.status; break; }
        list = await res.json();
      } catch (e) { error = e.message; break; }
      if (!Array.isArray(list) || !list.length) { state.complete = true; break; }
      list.sort((a, b) => num(a.match_id) - num(b.match_id));
      for (const m of list) {
        for (const r of labRowsForMatch(m, itemMap || {})) state.rows.push([r.id, r.match_id, ...r.row]);
        state.cursor = Math.max(state.cursor, num(m.match_id));
      }
      fetched += list.length;
      if (list.length < LAB_PAGE) { state.complete = true; break; }
    }
    if (kv && (fetched || reset)) { try { await kv.put(LAB_KEY, JSON.stringify(state)); } catch (e) { error = error || e.message; } }
  }
  return { state, fetched, error };
}

// Badge probes: value(row) -> number, checked at several bars. Each probe is one badge ladder
// (Common -> Uncommon -> Rare -> Legendary). "lower" = smaller is better (e.g. fastest win).
const LAB_PROBES = [
  ["Combat", "Kills in a game", r => r.kills, [10, 15, 20, 25, 30, 35, 40]],
  ["Combat", "Assists in a game", r => r.assists, [20, 25, 30, 35, 40, 45, 50]],
  ["Combat", "Kills + assists", r => r.kills + r.assists, [30, 40, 45, 50, 55, 60]],
  ["Combat", "Kills within 20 s (multi-kill)", r => r.multikill, [3, 4, 5, 6]],
  ["Combat", "Kills in a WIN with 0 deaths", r => r.won && r.deaths === 0 ? r.kills : -1, [0, 5, 10, 12, 15, 20, 30]],
  ["Combat", "Deaths in a WIN (fewest)", r => r.won ? r.deaths : -1, [3, 2, 1, 0], "lower"],
  ["Combat", "Kills with 2 or fewer deaths", r => r.deaths <= 2 ? r.kills : -1, [15, 20, 25]],
  ["Combat", "Hero damage", r => r.dmg, [50000, 60000, 75000, 90000, 110000, 130000, 150000]],
  ["Combat", "Hero damage per minute", r => r.dmg / (r.dur_s / 60), [1500, 1800, 2100, 2300, 2500, 2800, 3000]],
  ["Combat", "Kill participation % (K+A / team kills)", r => r.team_kills ? 100 * (r.kills + r.assists) / r.team_kills : -1, [60, 70, 80, 85, 90]],
  ["Combat", "First Blood (first kill of the match)", r => r.first_blood, [1]],
  ["Rating", "Rating", r => r.rating, [75, 80, 85, 90, 93.3, 96.6, 99, 99.5]],
  ["Rating", "#1 rated on your team (of 6)", r => r.team_rank === 1 ? 1 : 0, [1]],
  ["Rating", "#1 rated in lobby (of 12)", r => r.lobby_rank === 1 ? 1 : 0, [1]],
  ["Rating", "#1 rated in lobby in a LOSS", r => r.lobby_rank === 1 && !r.won ? 1 : 0, [1]],
  ["Rating", "Rating in a LOSS", r => !r.won ? r.rating : -1, [80, 85, 90, 92]],
  ["Objectives", "Objective damage", r => r.obj, [10000, 15000, 20000, 25000, 30000, 40000, 45000]],
  ["Objectives", "Mid Boss kills in the game (both teams)", r => r.mb_total, [1, 2, 3, 4, 5]],
  ["Objectives", "Rejuvenators your team took", r => r.rejuv_mine, [1, 2, 3, 4]],
  ["Objectives", "Your team took EVERY Rejuvenator (enemy got 0)", r => r.rejuv_enemy === 0 ? r.rejuv_mine : 0, [1, 2, 3, 4]],
  ["Objectives", "Rejuvenators stolen by your team", r => r.rejuv_stolen, [1, 2, 3]],
  ["Economy", "Souls", r => r.nw, [55000, 65000, 75000, 85000, 100000]],
  ["Economy", "Souls per minute", r => r.nw / (r.dur_s / 60), [1300, 1500, 1700, 1900, 2000]],
  ["Economy", "Last hits", r => r.lh, [150, 200, 250, 300, 400, 500]],
  ["Economy", "Denies", r => r.denies, [5, 10, 15, 20, 30]],
  ["Economy", "Biggest spike (souls in one item type)", r => Math.max(r.spike_w, r.spike_v, r.spike_s), [4800, 10000, 20000, 30000, 40000, 50000]],
  ["Lane", "Lane won by (souls at 10:00)", r => r.lane_margin, [1, 2000, 3000, 5000, 7000, 8000, 9000, 10000]],
  ["Story", "Comeback: won after being behind by", r => r.won ? -r.min_lead : -1, [10000, 20000, 30000, 40000, 50000, 60000]],
  ["Story", "Long game: won lasting (min)", r => r.won ? r.dur_s / 60 : -1, [40, 45, 50, 60, 70]],
  ["Story", "Quick win: won in under (min)", r => r.won ? r.dur_s / 60 : -1, [25, 20, 18, 15, 12], "lower"],
  ["Support", "Teammate healing + barrier", r => r.heal, [5000, 10000, 15000, 20000, 30000, 45000, 65000]],
  ["Support", "Damage mitigated", r => r.mitig, [30000, 45000, 60000, 70000, 80000]],
  ["Squad", "WIN with squad members on your team (incl. you)", r => r.won ? r.squad_n : 0, [2, 3, 4, 5]]
];
// Tier by how many of the squad have done it: 0-1 Legendary, 2-3 Rare, 4 Uncommon,
// all 5 = Uncommon, or Common when it also happens at least 1 game in 8.
const LAB_SHOW_IDS = 12; // list match IDs when a bar was hit this many times or fewer
function labTier(holders, oneIn) {
  if (holders <= 1) return "Legendary";
  if (holders <= 3) return "Rare";
  if (holders === 4) return "Uncommon";
  return oneIn && oneIn <= 8 ? "Common" : "Uncommon";
}

function buildBadgeLabReport(state) {
  const rows = state.rows.map(a => { const o = { id: a[0], match_id: a[1] }; LAB_FIELDS.forEach((f, i) => o[f] = a[i + 2]); return o; });
  const total = rows.length;
  const games = {}; for (const r of rows) games[r.id] = (games[r.id] || 0) + 1;
  const report = LAB_PROBES.map(([cat, label, fn, ths, dir]) => {
    const low = dir === "lower";
    const vals = rows.map(r => ({ r, v: fn(r) }));
    const best = {};
    for (const { r, v } of vals) if (v >= 0 && (best[r.id] == null || (low ? v < best[r.id] : v > best[r.id]))) best[r.id] = Math.round(v * 10) / 10;
    const levels = ths.map(t => {
      const hits = vals.filter(x => x.v >= 0 && (low ? x.v <= t : x.v >= t));
      const holders = {}; for (const h of hits) holders[h.r.id] = (holders[h.r.id] || 0) + 1;
      const oneIn = hits.length ? Math.round(total / hits.length) : null;
      const n = Object.keys(holders).length;
      const lvl = { at: low ? `≤${t}` : `≥${t}`, times: hits.length, one_in: oneIn, holders: n, tier: labTier(n, oneIn),
        who: Object.entries(holders).map(([id, c]) => `${SQUAD_MAP[id]}×${c}`).join(" ") || "-" };
      if (hits.length && hits.length <= LAB_SHOW_IDS)
        lvl.matches = hits.map(h => `${SQUAD_MAP[h.r.id]} ${h.r.match_id} (${Math.round(h.v * 10) / 10})`);
      return lvl;
    });
    return { category: cat, stat: label, levels, best: Object.entries(best).map(([id, v]) => `${SQUAD_MAP[id]} ${v}`).join(" · ") };
  });
  // Fastest wins with match IDs, so short games (early surrenders, leavers) can be checked by hand.
  const fastest_wins = rows.filter(r => r.won).sort((a, b) => a.dur_s - b.dur_s).slice(0, 12)
    .map(r => ({ player: SQUAD_MAP[r.id], match_id: r.match_id, minutes: Math.round(r.dur_s / 6) / 10, enemy_leavers: r.enemy_left }));
  const lines = [`BADGE LAB v2 · ${total} squad player-games (Street Brawl, bots and private lobbies skipped) · ${Object.entries(games).map(([id, n]) => `${SQUAD_MAP[id]} ${n}`).join(", ")}`,
    `Tier = how many of you hit it: 0-1 Legendary · 2-3 Rare · 4 Uncommon · all 5 Uncommon, or Common if it happens 1 game in 8 or more often`];
  let cat = "";
  for (const p of report) {
    if (p.category !== cat) { cat = p.category; lines.push(`\n== ${cat.toUpperCase()} ==`); }
    lines.push(`${p.stat}  [best: ${p.best}]`);
    for (const l of p.levels) {
      lines.push(`  ${l.at}: ${l.times}× (1 in ${l.one_in ?? "∞"}) ${l.holders}/5 ${l.tier} | ${l.who}`);
      if (l.matches) lines.push(`      matches: ${l.matches.join(", ")}`);
    }
  }
  lines.push(`\n== FASTEST WINS ==`);
  for (const w of fastest_wins) lines.push(`  ${w.minutes} min · ${w.player} · match ${w.match_id} · enemy leavers ${w.enemy_leavers}`);
  return { total_player_games: total, games_per_player: Object.fromEntries(Object.entries(games).map(([id, n]) => [SQUAD_MAP[id], n])), report, fastest_wins, report_text: lines.join("\n") };
}

// ============================================================
// BADGES 2.0 - the 72 badges balanced against the badge lab (Oct 2026)
// ============================================================
// Each badge reads one lab row (see labRowsForMatch), so the numbers on the
// match image always match the lab. `l` = ladder: when a player earns several
// rungs of one ladder in a game (e.g. 10, 20 and 30 kills), only the highest
// one is stamped.

// Real advance widths of DejaVu Sans Bold (the font the images render with), per 1000 units, ASCII 32-126.
// Used to size pills/tags so the coloured background always covers the whole name.
const DJV_BOLD_W = [348,456,521,838,696,1002,872,306,457,457,523,838,380,415,380,365,696,696,696,696,696,696,696,696,696,696,400,400,838,838,838,580,1000,774,762,734,830,683,683,821,837,372,372,775,637,995,837,850,733,850,770,720,682,812,774,1103,771,724,725,457,365,457,838,500,500,675,716,593,716,678,435,716,712,343,343,665,343,1042,712,687,716,716,493,595,478,712,652,924,645,652,582,712,365,712,838];
function boldTextWidth(str, size) {
  let w = 0;
  for (const ch of String(str ?? "")) { const c = ch.codePointAt(0); w += c >= 32 && c <= 126 ? DJV_BOLD_W[c - 32] : 1000; }
  return w * size / 1000;
}

const BADGE_TIERS = {
  legendary: { name: "Legendary", emoji: "🟡", color: "#D4A62A", text: "#1C140D", order: 4 },
  rare:      { name: "Rare",      emoji: "🔴", color: "#C7352B", text: "#FFFFFF", order: 3 },
  uncommon:  { name: "Uncommon",  emoji: "🔵", color: "#2F6FB5", text: "#FFFFFF", order: 2 },
  common:    { name: "Common",    emoji: "🟢", color: "#2E8B57", text: "#FFFFFF", order: 1 }
};
const bMin = r => r.dur_s / 60;
const bDpm = r => r.dur_s ? r.dmg / bMin(r) : 0;
const bSpm = r => r.dur_s ? r.nw / bMin(r) : 0;
const bKp = r => r.team_kills ? 100 * (r.kills + r.assists) / r.team_kills : 0;
const bSpike = r => Math.max(r.spike_w, r.spike_v, r.spike_s);
const bEvery = r => r.rejuv_enemy === 0 ? r.rejuv_mine : 0;
const BADGES_V2 = [
  // ---- Legendary (19) ----
  ["bloodbath", "Bloodbath", "legendary", "kills", "40+ kills", r => r.kills >= 40],
  ["ace", "Ace", "legendary", "multi", "6 kills within 20 seconds", r => r.multikill >= 6],
  ["one_man_army", "One-Man Army", "legendary", "ka", "60+ kills + assists", r => r.kills + r.assists >= 60],
  ["whole_show", "The Whole Show", "legendary", "assists", "50+ assists", r => r.assists >= 50],
  ["ghost", "Ghost", "legendary", "deathless", "Win with 0 deaths and 30+ kills", r => r.won && r.deaths === 0 && r.kills >= 30],
  ["wrecking_ball", "Wrecking Ball", "legendary", "dmg", "150k+ hero damage", r => r.dmg >= 150000],
  ["artillery", "Artillery", "legendary", "dpm", "3,000+ hero damage per minute", r => bDpm(r) >= 3000],
  ["flawless_contract", "Flawless Contract", "legendary", "rating", "Rating 99.5+", r => r.rating >= 99.5],
  ["unpaid_overtime", "Unpaid Overtime", "legendary", "loss_rating", "Rating 92+ in a loss", r => !r.won && r.rating >= 92],
  ["demolition_man", "Demolition Man", "legendary", "obj", "45k+ objective damage", r => r.obj >= 45000],
  ["whale", "Whale", "legendary", "souls", "100k+ souls", r => r.nw >= 100000],
  ["the_mint", "The Mint", "legendary", "spm", "2,000+ souls per minute", r => bSpm(r) >= 2000],
  ["harvest_moon", "Harvest Moon", "legendary", "lh", "500+ last hits", r => r.lh >= 500],
  ["iron_curtain", "Iron Curtain", "legendary", "denies", "30+ denies", r => r.denies >= 30],
  ["lane_executioner", "Lane Executioner", "legendary", "lane", "Win your lane by 10k+ souls at 10:00", r => r.lane_margin >= 10000],
  ["saint", "Saint", "legendary", "heal", "65k+ healing on teammates", r => r.heal >= 65000],
  ["immovable", "Immovable", "legendary", "mitig", "80k+ damage mitigated", r => r.mitig >= 80000],
  ["miracle", "Miracle", "legendary", "comeback", "Win after being 60k+ souls behind", r => r.won && -r.min_lead >= 60000],
  ["endurance", "Endurance", "legendary", "long", "Win a 70+ minute game", r => r.won && bMin(r) >= 70],
  // ---- Rare (19) ----
  ["rampage", "Rampage", "rare", "kills", "30+ kills", r => r.kills >= 30],
  ["double_duty", "Double Duty", "rare", "ka", "50+ kills + assists", r => r.kills + r.assists >= 50],
  ["chain_reaction", "Chain Reaction", "rare", "multi", "5 kills within 20 seconds", r => r.multikill >= 5],
  ["untouchable", "Untouchable", "rare", "deathless", "Win with 0 deaths and 12+ kills", r => r.won && r.deaths === 0 && r.kills >= 12],
  ["surgeon", "Surgeon", "rare", "surgeon", "20+ kills with 2 or fewer deaths", r => r.deaths <= 2 && r.kills >= 20],
  ["heavy_hitter", "Heavy Hitter", "rare", "dmg", "110k+ hero damage", r => r.dmg >= 110000],
  ["firing_line", "Firing Line", "rare", "dpm", "2,500+ hero damage per minute", r => bDpm(r) >= 2500],
  ["spotless_ledger", "Spotless Ledger", "rare", "rating", "Rating 96.6+ (S+)", r => r.rating >= 96.6],
  ["lone_wolf", "Lone Wolf", "rare", "top", "#1 rated of all 12 in a loss", r => r.lobby_rank === 1 && !r.won],
  ["everywhere_at_once", "Everywhere at Once", "rare", "kp", "In on 90%+ of your team's kills", r => bKp(r) >= 90],
  ["siege_engine", "Siege Engine", "rare", "obj", "30k+ objective damage", r => r.obj >= 30000],
  ["monopoly", "Monopoly", "rare", "rejuv", "Your team took every Rejuvenator, 4+ Mid Boss kills", r => bEvery(r) >= 4],
  ["tycoon", "Tycoon", "rare", "souls", "85k+ souls", r => r.nw >= 85000],
  ["harvester", "Harvester", "rare", "lh", "400+ last hits", r => r.lh >= 400],
  ["all_in", "All-In", "rare", "spike", "50k+ souls in one item type", r => bSpike(r) >= 50000],
  ["gatekeeper", "Gatekeeper", "rare", "denies", "20+ denies", r => r.denies >= 20],
  ["field_medic", "Field Medic", "rare", "heal", "30k+ healing on teammates", r => r.heal >= 30000],
  ["bulwark", "Bulwark", "rare", "mitig", "70k+ damage mitigated", r => r.mitig >= 70000],
  ["blitz", "Blitz", "rare", "blitz", "Win in under 12 minutes", r => r.won && bMin(r) < 12],
  // ---- Uncommon (17) ----
  ["killing_spree", "Killing Spree", "uncommon", "kills", "20+ kills", r => r.kills >= 20],
  ["team_player", "Team Player", "uncommon", "ka", "45+ kills + assists", r => r.kills + r.assists >= 45],
  ["ringleader", "Ringleader", "uncommon", "assists", "35+ assists", r => r.assists >= 35],
  ["s_class", "S-Class", "uncommon", "rating", "Rating 93.3+ (S)", r => r.rating >= 93.3],
  ["suppressing_fire", "Suppressing Fire", "uncommon", "dpm", "2,100+ hero damage per minute", r => bDpm(r) >= 2100],
  ["thick_of_it", "In the Thick of It", "uncommon", "kp", "In on 80%+ of your team's kills", r => bKp(r) >= 80],
  ["shock_absorber", "Shock Absorber", "uncommon", "mitig", "60k+ damage mitigated", r => r.mitig >= 60000],
  ["money_printer", "Money Printer", "uncommon", "spm", "1,700+ souls per minute", r => bSpm(r) >= 1700],
  ["comeback_kid", "Comeback Kid", "uncommon", "comeback", "Win after being 50k+ souls behind", r => r.won && -r.min_lead >= 50000],
  ["bruiser", "Bruiser", "uncommon", "dmg", "90k+ hero damage", r => r.dmg >= 90000],
  ["wrecker", "Wrecker", "uncommon", "obj", "20k+ objective damage", r => r.obj >= 20000],
  ["patch_up", "Patch Up", "uncommon", "heal", "5k+ healing on teammates", r => r.heal >= 5000],
  ["clean_sheet", "Clean Sheet", "uncommon", "deathless", "Win with 0 deaths", r => r.won && r.deaths === 0],
  ["lane_lead", "Lane Lead", "uncommon", "lane", "Win your lane by 5k+ souls at 10:00", r => r.lane_margin >= 5000],
  ["lane_bully", "Lane Bully", "uncommon", "lane", "Win your lane by 8k+ souls at 10:00", r => r.lane_margin >= 8000],
  ["hoarder", "Hoarder", "uncommon", "rejuv", "Your team took every Rejuvenator, 3+ Mid Boss kills", r => bEvery(r) >= 3],
  ["stacked", "Stacked", "uncommon", "spike", "40k+ souls in one item type", r => bSpike(r) >= 40000],
  // ---- Common (17) ----
  ["double_digits", "Double Digits", "common", "kills", "10+ kills", r => r.kills >= 10],
  ["helping_hand", "Helping Hand", "common", "assists", "20+ assists", r => r.assists >= 20],
  ["busy_night", "Busy Night", "common", "ka", "30+ kills + assists", r => r.kills + r.assists >= 30],
  ["good_work", "Good Work", "common", "rating", "Rating 75+ (A- or better)", r => r.rating >= 75],
  ["top_of_team", "Top of the Team", "common", "top", "#1 rated on your team", r => r.team_rank === 1],
  ["top_of_ledger", "Top of the Ledger", "common", "top", "#1 rated of all 12", r => r.lobby_rank === 1],
  ["triple_threat", "Triple Threat", "common", "multi", "3 kills within 20 seconds", r => r.multikill >= 3],
  ["farmer", "Farmer", "common", "lh", "250+ last hits", r => r.lh >= 250],
  ["long_shift", "Long Shift", "common", "long", "Win a 50+ minute game", r => r.won && bMin(r) >= 50],
  ["full_squad", "Full Squad", "common", "squad", "Win with all 5 of the squad on the team", r => r.won && r.squad_n >= 5],
  ["lane_won", "Lane Won", "common", "lane", "Win your lane by 3k+ souls at 10:00", r => r.lane_margin >= 3000],
  ["careful", "Careful", "common", "deathless", "Win with 3 or fewer deaths", r => r.won && r.deaths <= 3],
  ["big_spender", "Big Spender", "common", "spike", "30k+ souls in one item type", r => bSpike(r) >= 30000],
  ["rejuv_run", "Rejuv Run", "common", "rejuv", "Your team took every Rejuvenator, 2+ Mid Boss kills", r => bEvery(r) >= 2],
  ["squad_night", "Squad Night", "common", "squad", "Win with 3+ of the squad on the team", r => r.won && r.squad_n >= 3],
  ["first_blood", "First Blood", "common", "first_blood", "First kill of the match", r => r.first_blood === 1],
  ["pickpocket", "Pickpocket", "common", "pickpocket", "Your team stole a Rejuvenator", r => r.rejuv_stolen >= 1]
].map(([id, name, tier, l, desc, test], i) => ({ ...BADGE_TIERS[tier], tier_name: BADGE_TIERS[tier].name, id, name, tier, l, desc, test, i }));

// ---- medals take the name of their shop item ----
// Each medal is paired with a shop item (Common = Tier 1 ... Legendary = Tier 4). The medal is called
// by that item's name everywhere (site, bot, pictures). teacup can change the pairs on /medals/edit;
// the changes live in KV and are layered over these defaults.
const MEDAL_ITEM_DEFAULT = {
  // legendary · tier 4
  bloodbath: "Leech", ace: "Ricochet", one_man_army: "Juggernaut", whole_show: "Vortex Web", ghost: "Ethereal Shift", wrecking_ball: "Glass Cannon",
  artillery: "Lightning Scroll", flawless_contract: "Lucky Shot", unpaid_overtime: "Cheat Death", demolition_man: "Crushing Fists", whale: "Boundless Spirit",
  the_mint: "Spiritual Overflow", harvest_moon: "Siphon Bullets", iron_curtain: "Inhibitor", lane_executioner: "Silencer", saint: "Healing Tempo",
  immovable: "Unstoppable", miracle: "Divine Barrier", endurance: "Indomitable",
  // rare · tier 3
  rampage: "Berserker", double_duty: "Heroic Aura", chain_reaction: "Tesla Bullets", untouchable: "Veil Walker", surgeon: "Headhunter", heavy_hitter: "Hollow Point",
  firing_line: "Burst Fire", spotless_ledger: "Sharpshooter", lone_wolf: "Shadow Weave", everywhere_at_once: "Warp Stone", siege_engine: "Tankbuster",
  monopoly: "Spirit Snatch", tycoon: "Surge of Power", harvester: "Torment Pulse", all_in: "Fury Trance", gatekeeper: "Silence Wave", field_medic: "Rescue Beam",
  bulwark: "Metal Skin", blitz: "Express Shot",
  // uncommon · tier 2
  killing_spree: "Intensifying Magazine", team_player: "Enchanter's Emblem", ringleader: "Slowing Hex", s_class: "Active Reload", suppressing_fire: "Titanic Magazine",
  thick_of_it: "Kinetic Dash", shock_absorber: "Battle Vest", money_printer: "Trophy Collector", comeback_kid: "Return Fire", bruiser: "Swift Striker",
  wrecker: "Bullet Resist Shredder", patch_up: "Healing Booster", clean_sheet: "Reactive Barrier", lane_lead: "Opening Rounds", lane_bully: "Split Shot",
  hoarder: "Restorative Locket", stacked: "Arcane Surge",
  // common · tier 1
  double_digits: "Headshot Booster", helping_hand: "Healing Rite", busy_night: "Extra Stamina", good_work: "High-Velocity Rounds", top_of_team: "Mystic Burst",
  top_of_ledger: "Golden Goose Egg", triple_threat: "Rapid Rounds", farmer: "Monster Rounds", long_shift: "Extra Regen", full_squad: "Extra Health",
  lane_won: "Spirit Strike", careful: "Grit", big_spender: "Extended Magazine", rejuv_run: "Sprint Boots", squad_night: "Mystic Regeneration",
  first_blood: "Close Quarters", pickpocket: "Restorative Shot"
};
const MEDAL_ITEMS_KEY = "site:medal_items:v1";
for (const b of BADGES_V2) { b.orig_name = b.name; b.orig_desc = b.desc; if (MEDAL_ITEM_DEFAULT[b.id]) b.name = MEDAL_ITEM_DEFAULT[b.id]; }
// ---- what teacup changed in the office (/admin, server/admin.mjs) ----
// It's in the lobby object. Each copy of the worker remembers it for half a minute and leaves it in the data centre's own cache for the next
// copy, so a page hardly ever waits for it: what's there is used, and a newer one is fetched behind the visitor's back.
const BOOK_MEM = { v: null, at: 0, busy: 0 };
const bookTake = v => { if (v?.words && (v.rev || 0) >= (BOOK_MEM.v?.rev || 0)) BOOK_MEM.v = v; BOOK_MEM.at = Date.now(); if (BOOK_MEM.v) BOOK_CLOSES.set(BOOK_MEM.v.book?.closes, BOOK_MEM.v.nums?.note_max); return BOOK_MEM.v || NO_BOOK; };
async function siteBook(env, want = 0, hurry = false) {
  if (!env?.WAVE) return NO_BOOK; const near = `office:${isTestSite(env) ? "test" : "site"}`;
  if (!BOOK_MEM.v) { const v = await edgeGet(near); if (v?.words && !BOOK_MEM.v) BOOK_MEM.v = v; }
  const v = BOOK_MEM.v, now = Date.now(), behind = want > (v?.rev || 0) && want < now / 1000 + 600 && now - BOOK_MEM.at > (hurry ? 250 : 1500);   // teacup just changed something (a cookie says so)
  if (v && !behind && (now - BOOK_MEM.at < 30000 || now - BOOK_MEM.busy < 5000)) return v;
  BOOK_MEM.busy = now;
  const ask = env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/book").then(r => r.json()).then(b => edgePut(near, bookTake(b))).catch(() => {});
  if (v && !behind && env.CTX) env.CTX.waitUntil(ask); else await siteTimeout(ask, 1200, null);
  return BOOK_MEM.v || NO_BOOK;
}
// the house rules and who may do what, as teacup set them in the office. houseRule reads the copy this worker has at hand: ask siteBook() first where
// it matters. Whoever asks is always read from the signed cookie, never from what the page says
const houseRule = k => ruleOf(BOOK_MEM.v, k), allowed = async (env, what, u) => mayDo(await siteBook(env), what, u), NOT_YOURS = "teacup keeps that one for some of us. Ask him.";
// ---- GAMES OFF THE BOOKS ----
// A game teacup took out (his "off" list in the office: somebody threw it, say) stays in the match histories and in everyone's totals, just as
// Valve counts it. But it gives no medals and counts on no board, in no record, award, average or yearbook. Rank is Valve's, so that stays too.
//   offGames(env)      which ones: { set of match ids, key }. The key goes into everything that's remembered, so a change shows at once
//   counted(raw, off)  a match list without them
//   medalIndex(env)    the medal index without them (server/ledger.mjs). For whoever SHOWS medals; what's saved to KV is always the whole one
//   offRows(env)       their rows, to take them out of totals that come added up from deadlock-api
const OFF_MEM = { of: null, v: { set: new Set(), key: "" } };
const offIn = B => { const o = B?.off || NO_BOOK.off; if (OFF_MEM.of !== o) { OFF_MEM.of = o; OFF_MEM.v = { set: new Set(Object.keys(o)), key: offKey(o) }; } return OFF_MEM.v; };
const offGames = async env => offIn(await siteBook(env).catch(() => null));
const counted = (raw, off) => off.set.size ? extractMatchList(raw).filter(m => !off.set.has(String(m.match_id))) : extractMatchList(raw);
// The site's pages say which games are off the books as far as they know (&off=). If this copy of the worker knows otherwise, one of the two is
// behind, so it's looked up before anything is answered. OFF_DATA: the answers it makes a difference to (the same list is in site/app.js)
const OFF_DATA = /^type=(site_data|medal_case|weekly_report|site_board|almanac|match_data|off_games)\b/;
const offAgree = async (env, say) => { if (say != null && say !== ((await offGames(env)).key || "0")) await siteBook(env, (BOOK_MEM.v?.rev || 0) + 1, true).catch(() => {}); };
const LEDGER = "__ledger__";
const ledgerAsk = async (env, what, body) => { const r = await env.WAVE.get(env.WAVE.idFromName(LEDGER)).fetch(`https://wave/ledger/${what}`, { method: "POST", body: JSON.stringify(body) }); if (!r.ok) throw new Error(`the ledger answered ${r.status}`); return r.json(); };
const ledgerNeed = raw => ({ cursor: num(raw.cursor), mark: num(raw.recounted_at), games: Object.fromEntries(squadIds.map(id => [id, num(raw.stats?.[id]?.games)])) });
const medalOrder = ids => { const at = new Map(BADGES_V2.map(b => [b.id, b])); return ids.filter(id => at.has(id)).sort((a, b) => at.get(b).order - at.get(a).order || at.get(a).i - at.get(b).i); };
const OFF_IDX = { stamp: "", at: 0, idx: null, rows: {}, sure: false, busy: null };
async function medalIndex(env, ctx, want = -1) {
  const raw = await updateBadgeIndex(env, ctx, want), off = await offGames(env); if (!raw?.firsts || !off.set.size || !env.WAVE) return raw;
  const stamp = `${num(raw.cursor)}:${num(raw.gap_filled)}:${num(raw.recounted_at)}:${off.key}`, M = OFF_IDX;
  if (M.stamp === stamp && (M.sure || Date.now() - M.at < 60000)) return M.idx;
  if (M.busy?.stamp !== stamp) M.busy = { stamp, p: ledgerAsk(env, "without", { off: [...off.set], want: lostWith(raw, off.set), ...ledgerNeed(raw) }).then(L => { Object.assign(M, { stamp, at: Date.now(), sure: L.sure, rows: Object.fromEntries(Object.entries(L.players).map(([id, P]) => [id, P.x.map(([mid, row]) => ({ match_id: String(mid), ...labRowObject(row) }))])), idx: Object.assign(withoutGames(raw, L, off.set, { rowObject: labRowObject, order: medalOrder }), { off: off.key }) }); return M.idx; }).finally(() => { M.busy = null; }) };
  return siteTimeout(M.busy.p, 9000, M.stamp.endsWith(`:${off.key}`) && M.idx ? M.idx : raw);
}
// the 10-minute run keeps the rows complete, so they are there on the day a game is taken off the books
const ledgerFill = async (env, raw) => { try { if (raw?.stats && env.WAVE) { const r = await siteTimeout(ledgerAsk(env, "fill", ledgerNeed(raw)), 20000, null); if (r?.short?.length) log("LEDGER", `rows still missing for ${r.short.map(id => SQUAD_MAP[id]).join(", ")}`); } } catch (e) { log("LEDGER ERR", e.message); } };
const offRows = async (env, ctx) => { const off = await offGames(env); if (!off.set.size) return {}; await medalIndex(env, ctx); return OFF_IDX.stamp.endsWith(`:${off.key}`) ? OFF_IDX.rows : {}; };
// is everything there to do without the games that are off right now? If the ledger didn't answer, what was worked out is good for a minute and is never saved
const offSure = key => !key || (OFF_IDX.sure && OFF_IDX.stamp.endsWith(`:${key}`));
// the newest game and which games are off the books: goes into the address of a picture, so a new one is drawn when either changes
const picStamp = idx => idx?.off ? `${num(idx.cursor)}x${idx.off}` : num(idx?.cursor);
// totals that come added up, without those games ([from, to): only what was played then)
function lessRows(totals, rows, from = 0, to = Infinity) {
  if (!totals || !Object.keys(rows).length) return totals; const out = { ...totals };
  for (const [id, L] of Object.entries(rows)) {
    const mine = L.filter(r => num(r.start) >= from && num(r.start) < to); if (!mine.length || !out[id]) continue; const t = out[id] = { ...out[id], heroes: out[id].heroes.map(h => ({ ...h })) }, cut = (k, v) => { if (t[k] != null) t[k] = Math.max(0, t[k] - num(v)); };
    for (const r of mine) {
      cut("kills", r.kills); cut("deaths", r.deaths); cut("assists", r.assists); cut("hero_damage", r.dmg); cut("obj_damage", r.obj); cut("last_hits", r.lh); cut("denies", r.denies); cut("souls_collected", r.nw); cut("games_won", r.won); cut("matches_played", 1); cut("time_played_s", r.dur_s); cut("mvp_count", r.mvp); cut("top3_count", r.mvp || r.key ? 1 : 0);
      const h = t.heroes.find(x => x.hero_id === num(r.hero_id)); if (h) { h.matches = Math.max(0, h.matches - 1); h.wins = Math.max(0, h.wins - num(r.won)); h.kills -= num(r.kills); h.deaths -= num(r.deaths); h.assists -= num(r.assists); }
    }
    t.win_rate = t.matches_played > 0 ? ((t.games_won / t.matches_played) * 100).toFixed(2) : "0.00"; t.kda = Number(((t.kills + t.assists) / Math.max(1, t.deaths)).toFixed(2)); t.heroes.sort((a, b) => b.matches - a.matches || b.wins - a.wins);
  }
  return out;
}
async function applyMedalItems(env, force) {
  let o = memoryCache.get(MEDAL_ITEMS_KEY);
  if (force || !o || Date.now() - o.t > 60000) {
    let map = o?.map || {};
    try { const kv = env.DEADLOCK_KV || env.KV; const raw = kv && await kv.get(MEDAL_ITEMS_KEY); map = raw ? JSON.parse(raw) : {}; } catch (e) {}
    o = { t: Date.now(), map }; memoryCache.set(MEDAL_ITEMS_KEY, o);
  }
  const eff = { ...MEDAL_ITEM_DEFAULT, ...o.map };
  const mine = (await siteBook(env)).medals;   // and a name or description of teacup's own goes before all of that
  for (const b of BADGES_V2) { b.name = mine[b.id]?.n || eff[b.id] || b.orig_name; b.desc = mine[b.id]?.d || b.orig_desc; }
  return eff;
}
async function saveMedalItems(request, env) {
  const u = await sessionUser(request, env);
  if (!u?.admin) return { status: 403, body: { error: "Only teacup can change the medal items. Sign in with Discord first." } };
  const kv = env.DEADLOCK_KV || env.KV; if (!kv) return { status: 503, body: { error: "Storage isn't available." } };
  const body = await request.json().catch(() => ({}));
  const ids = new Set(BADGES_V2.map(b => b.id)), map = {};
  for (const [k, v] of Object.entries(body?.items || {})) {
    if (!ids.has(k) || typeof v !== "string") continue;
    const name = v.trim().slice(0, 60); if (!name || name === MEDAL_ITEM_DEFAULT[k]) continue;
    map[k] = name;
  }
  await kv.put(MEDAL_ITEMS_KEY, JSON.stringify(map));
  memoryCache.delete("site_data:memo");
  return { status: 200, body: { ok: true, items: await applyMedalItems(env, true) } };
}


// Stats behind each badge ladder, so a player's best can be shown as progress
// ("Artillery 2,994 / 3,000"). -1 = this game doesn't count for that stat.
const BADGE_METRICS = {
  kills: r => r.kills, assists: r => r.assists, ka: r => r.kills + r.assists, multi: r => r.multikill,
  deathless_kills: r => r.won && r.deaths === 0 ? r.kills : -1, surgeon: r => r.deaths <= 2 ? r.kills : -1,
  dmg: r => r.dmg, dpm: r => bDpm(r), rating: r => r.rating, loss_rating: r => !r.won ? r.rating : -1,
  obj: r => r.obj, nw: r => r.nw, spm: r => bSpm(r), lh: r => r.lh, denies: r => r.denies,
  lane: r => r.lane_margin, heal: r => r.heal, mitig: r => r.mitig, comeback: r => r.won ? -r.min_lead : -1,
  long: r => r.won ? bMin(r) : -1, kp: r => bKp(r), spike: r => bSpike(r), every: r => bEvery(r),
  squad_win: r => r.won ? r.squad_n : -1
};
// badge -> [stat, goal]. Badges without one (Lone Wolf, Blitz, First Blood...) are yes/no.
const BADGE_GOALS = {
  bloodbath: ["kills", 40], rampage: ["kills", 30], killing_spree: ["kills", 20], double_digits: ["kills", 10],
  whole_show: ["assists", 50], ringleader: ["assists", 35], helping_hand: ["assists", 20],
  one_man_army: ["ka", 60], double_duty: ["ka", 50], team_player: ["ka", 45], busy_night: ["ka", 30],
  ace: ["multi", 6], chain_reaction: ["multi", 5], triple_threat: ["multi", 3],
  ghost: ["deathless_kills", 30], untouchable: ["deathless_kills", 12], surgeon: ["surgeon", 20],
  wrecking_ball: ["dmg", 150000], heavy_hitter: ["dmg", 110000], bruiser: ["dmg", 90000],
  artillery: ["dpm", 3000], firing_line: ["dpm", 2500], suppressing_fire: ["dpm", 2100],
  flawless_contract: ["rating", 99.5], spotless_ledger: ["rating", 96.6], s_class: ["rating", 93.3], good_work: ["rating", 75],
  unpaid_overtime: ["loss_rating", 92],
  demolition_man: ["obj", 45000], siege_engine: ["obj", 30000], wrecker: ["obj", 20000],
  whale: ["nw", 100000], tycoon: ["nw", 85000], the_mint: ["spm", 2000], money_printer: ["spm", 1700],
  harvest_moon: ["lh", 500], harvester: ["lh", 400], farmer: ["lh", 250], iron_curtain: ["denies", 30], gatekeeper: ["denies", 20],
  lane_executioner: ["lane", 10000], lane_bully: ["lane", 8000], lane_lead: ["lane", 5000], lane_won: ["lane", 3000],
  saint: ["heal", 65000], field_medic: ["heal", 30000], patch_up: ["heal", 5000],
  immovable: ["mitig", 80000], bulwark: ["mitig", 70000], shock_absorber: ["mitig", 60000],
  miracle: ["comeback", 60000], comeback_kid: ["comeback", 50000], endurance: ["long", 70], long_shift: ["long", 50],
  everywhere_at_once: ["kp", 90], thick_of_it: ["kp", 80], all_in: ["spike", 50000], stacked: ["spike", 40000], big_spender: ["spike", 30000],
  monopoly: ["every", 4], hoarder: ["every", 3], rejuv_run: ["every", 2], full_squad: ["squad_win", 5], squad_night: ["squad_win", 3]
};
const fmtGoal = (stat, v) => stat === "rating" || stat === "loss_rating" ? Number(v).toFixed(1)
  : stat === "long" ? `${Math.floor(v)} min` : stat === "kp" ? `${Math.round(v)}%` : v >= 10000 ? `${(v / 1000).toFixed(1)}k` : Math.round(v).toLocaleString("en-US");
// One lab row (array) -> named fields.
const labRowObject = row => Object.fromEntries(LAB_FIELDS.map((f, i) => [f, row[i]]));

// All badges a row earns, plus the stamped set (highest rung per ladder), rarest first.
function evaluateBadges(r) {
  const all = BADGES_V2.filter(b => { try { return b.test(r); } catch (e) { return false; } });
  const best = new Map();
  for (const b of all) { const cur = best.get(b.l); if (!cur || b.order > cur.order) best.set(b.l, b); }
  const sortB = (a, b) => b.order - a.order || a.i - b.i;
  const out = b => ({ id: b.id, name: b.name, tier: b.tier, tier_name: b.tier_name, emoji: b.emoji, color: b.color, text_color: b.text, desc: b.desc });
  return { stamped: [...best.values()].sort(sortB).map(out), all: all.sort(sortB).map(out) };
}

// The single-match /metadata payload (match_info with players[].stats[]) reshaped
// into the bulk-metadata shape labRowsForMatch reads, so the image and the lab
// run the exact same maths.
function rawMatchToBulk(mi) {
  const players = (Array.isArray(mi?.players) ? mi.players : []).map(p => {
    const st = Array.isArray(p.stats) ? [...p.stats].sort((a, b) => num(a.time_stamp_s) - num(b.time_stamp_s)) : [];
    const o = { player_slot: p.player_slot, items: p.items, death_details: p.death_details, last_hits: p.last_hits, denies: p.denies,
      player_level: p.level ?? p.player_level, account_id: p.account_id, hero_id: p.hero_id, team: p.team, kills: p.kills, deaths: p.deaths,
      assists: p.assists, net_worth: p.net_worth, assigned_lane: p.assigned_lane, mvp_rank: p.mvp_rank, abandon_match_time_s: p.abandon_match_time_s,
      player_match_outcome: p.player_match_outcome };
    for (const c of BEST_STATS_COLS) o[`stats_${c}`] = st.map(s => s[c] ?? 0);
    return o;
  });
  return { match_id: mi?.match_id, start_time: mi?.start_time, winning_team: mi?.winning_team, duration_s: mi?.duration_s,
    mid_boss: mi?.mid_boss, match_mode: mi?.match_mode, game_mode: mi?.game_mode, players };
}

// Badges for every squad member in one match: account_id -> { stamped, all }.
function squadBadgesForMatch(matchInfo, itemMap) {
  const out = {};
  try {
    for (const r of labRowsForMatch(rawMatchToBulk(matchInfo), itemMap || {})) out[r.id] = evaluateBadges(labRowObject(r.row));
  } catch (e) { /* badges are a bonus - never break the scoreboard */ }
  return out;
}

// ------------------------------------------------------------
// Badge index: when each squad member FIRST earned each badge (+ how many times).
// KV "badge_index:v1" = { v, cursor, firsts: { account_id: { badge_id: [first_match_id, count] } } }
// Built once from the badge lab's rows, then kept up to date by scanning only the
// squad's new matches (same bulk call the lab uses). The match image uses it to
// show a badge ONLY in the match where it was unlocked for the first time.
// ------------------------------------------------------------
const BADGE_INDEX_KEY = "badge_index:v3"; // v3: + games / Valve MVPs per player (Street Brawl excluded) // v2: + first-unlock date and personal bests (for "next goals")
let BADGE_INDEX_MEM = null; // per-isolate copy, saves a KV read on busy minutes
let BADGE_INDEX_MEM_AT = 0;  // when it was loaded - re-read from KV after 20 s, so a game the cron just
                             // added (and posted) shows up in every image / card right away

function addRowToBadgeIndex(idx, accountId, matchId, rowObj) {
  const mine = idx.firsts[accountId] || (idx.firsts[accountId] = {});
  const start = num(rowObj.start);
  const fresh = [];
  for (const b of evaluateBadges(rowObj).all) {
    const e = mine[b.id];
    if (!e) { mine[b.id] = [matchId, 1, start]; fresh.push(b.id); }
    else if (matchId !== e[0]) { e[1]++; if (matchId < e[0]) { e[0] = matchId; e[2] = start; } }
  }
  // games and Valve MVPs (the lab rows never include Street Brawl)
  const tally = (idx.stats = idx.stats || {})[accountId] || (idx.stats[accountId] = { games: 0, mvp: 0, key: 0 });
  tally.games++; if (rowObj.mvp) tally.mvp++; if (rowObj.key) tally.key++;
  tally.rsum = Math.round((num(tally.rsum) + num(rowObj.rating)) * 10) / 10;
  // best games ever (top 10 by rating) - this used to be a separate scan of the same games
  const top = (idx.top = idx.top || {})[accountId] || (idx.top[accountId] = []);
  if (!top.some(g => g.match_id === String(matchId)) && (top.length < BEST_GAMES_TOP_N || num(rowObj.rating) > top.at(-1).rating)) {
    top.push({ match_id: String(matchId), rating: num(rowObj.rating), grade: gradeFor(num(rowObj.rating)).grade, hero_id: rowObj.hero_id,
      kills: num(rowObj.kills), deaths: num(rowObj.deaths), assists: num(rowObj.assists), net_worth: num(rowObj.nw), damage: num(rowObj.dmg),
      obj_damage: num(rowObj.obj), won: rowObj.won === 1, mvp: !!rowObj.mvp, key_player: !!rowObj.key, start_time: num(rowObj.start) || null, duration_s: num(rowObj.dur_s) });
    top.sort((a, b) => b.rating - a.rating); top.length = Math.min(top.length, BEST_GAMES_TOP_N);
  }
  // personal bests per stat, for progress towards badges not earned yet
  const best = (idx.best = idx.best || {})[accountId] || (idx.best[accountId] = {});
  for (const [k, fn] of Object.entries(BADGE_METRICS)) {
    let v; try { v = fn(rowObj); } catch (e) { v = -1; }
    if (v >= 0 && (!best[k] || v > best[k][0])) best[k] = [Math.round(v * 10) / 10, matchId];
  }
  return fresh;
}

// ------------------------------------------------------------
// FRESH GAMES: /match-history can run several games behind (deadlock-api only
// asks Steam for it 10 times an hour per site, and only for accounts that are
// friends with one of its bots). The badge index scans the bulk match endpoint
// every cron run (~10 min), so any squad game it has seen is added here when
// the stored history doesn't have it yet. Entries made this way are marked
// from_badge_scan (no rank change / match mode: the bulk scan doesn't carry those).
// ------------------------------------------------------------
function withFreshSquadGames(list, accountId, idx) {
  const arr = Array.isArray(list) ? list : [];
  const have = new Set(arr.map(m => String(m.match_id)));
  const add = [];
  for (const e of idx?.recent || []) {
    if (have.has(String(e.match_id))) continue;
    const r = e.rows.find(x => String(x.id) === String(accountId));
    if (!r) continue;
    add.push({ match_id: e.match_id, hero_id: r.hero_id, start_time: e.start || null, match_duration_s: e.dur_s || 0,
      player_kills: num(r.k), player_deaths: num(r.d), player_assists: num(r.a), player_match_outcome: r.won === 1 ? 1 : 2,
      game_mode: 1, match_mode: e.mm ?? 1, net_worth: r.nw ?? null, last_hits: r.lh ?? null, from_badge_scan: true, ...(r.ns ? { player_match_outcome: 5 } : {}) });
  }
  if (!add.length) return arr;
  return [...arr, ...add].sort((a, b) => Number(b.match_id ?? 0) - Number(a.match_id ?? 0));
}

// The squad member's rating for a game, when the badge index has rated it.
function ratingFromIndex(idx, accountId, matchId) {
  const e = (idx?.recent || []).find(x => String(x.match_id) === String(matchId));
  const r = e?.rows.find(x => String(x.id) === String(accountId));
  return r ? r.rating : null;
}

// ------------------------------------------------------------
// "Still processing" match image. When someone asks for a player's last game and deadlock-api has the
// game in the match list but not its full data yet, the image used to quietly show an OLDER game.
// Now it shows THE game that was asked for, drawn from the match list (hero, result, K/D/A, souls,
// time), with a note that the full report is on its way. The link refreshes every 2 minutes.
// ------------------------------------------------------------
async function buildPendingGameSvg(accountId, m, env, ctx) {
  const kit = posterKit();
  const { K, T, cut, pic, SERIF } = kit;
  const ns = notScored(m.player_match_outcome), won = matchWon(m) && !ns, brawl = isStreetBrawlMatch(m), col = ns ? K.faint : won ? K.win : K.loss;
  const name = SQUAD_MAP[accountId] || String(accountId);
  const want = { p: { url: SQUAD_PHOTOS[accountId], w: 512 }, h: { url: heroArt(m.hero_id, ns ? "card" : won ? "won" : "lost") || heroArt(m.hero_id, "card"), w: 384 } };
  const imgs = await posterImages(env, want);
  const st = unixTime(m.start_time);
  const mode = brawl ? "Street Brawl" : m.from_badge_scan ? "Normal" : isRankedMatch(m) ? "Ranked" : (MATCH_MODE_NAMES[m.match_mode] || "Normal");
  let s = kit.header("MATCH REPORT", `${name} · latest game · full report still processing`, [`Match ${m.match_id}`, posterDate()]);
  // left: the player
  const lx = PM, ly = 196, lw = 470, lh = PH - 70 - ly, photoH = lh - 150;
  s += `<rect x="${lx + 6}" y="${ly + 8}" width="${lw}" height="${lh}" rx="12" fill="#3B2A1A" opacity="0.3"/><rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="12" fill="#2A1C13"/>`
    + kit.sunburst(lx + 16, ly + 16, lw - 32, photoH, "#C8A24A", 8) + kit.photo(imgs.p, name, lx + 16, ly + 16, lw - 32, photoH, 8)
    + `<rect x="${lx + 16}" y="${ly + 16 + photoH}" width="${lw - 32}" height="2" fill="${K.brass}"/>`
    + T(lx + 30, ly + photoH + 96, cut(name, 11), { font: SERIF, size: 62, fill: K.white })
    + `<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="12" fill="none" stroke="${K.brass}" stroke-width="5"/>`;
  // right: the game, from the match list
  const rx = lx + lw + 40, rw = PW - PM - rx, ry = ly, rh = lh;
  s += `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="12" fill="${K.card}" stroke="${K.rule}" stroke-width="2"/>`
    + `<rect x="${rx}" y="${ry}" width="16" height="${rh}" rx="8" fill="${col}"/>`;
  const hw = 420, hx = rx + 56, hy = ry + 44, hh = rh - 88;
  s += kit.sunburst(hx, hy, hw, hh, col, 10) + pic(imgs.h, heroName(m.hero_id), hx, hy, hw, hh, 10)
    + `<rect x="${hx}" y="${hy}" width="${hw}" height="${hh}" rx="10" fill="none" stroke="${K.ink}" stroke-opacity="0.5" stroke-width="3"/>`;
  const tx = hx + hw + 60;
  const resW = ns ? 300 : won ? 250 : 220;
  s += `<rect x="${tx}" y="${ry + 60}" width="${resW}" height="64" rx="8" fill="${col}"/>` + T(tx + resW / 2, ry + 106, ns ? "NOT SCORED" : won ? "VICTORY" : "DEFEAT", { anchor: "middle", size: 38, ls: 4, fill: K.white })
    + T(tx, ry + 230, cut(heroName(m.hero_id), 16), { font: SERIF, size: 96 })
    + T(tx, ry + 286, `${mode}${st ? ` · ${agoText(st)}` : ""}${num(m.match_duration_s) ? ` · ${fmtTime(num(m.match_duration_s))}` : ""}`, { font: SERIF, italic: true, weight: "normal", size: 34, fill: K.muted });
  const stats = [["K / D / A", `${num(m.player_kills)}/${num(m.player_deaths)}/${num(m.player_assists)}`], ["SOULS", m.net_worth ? fmtNum(num(m.net_worth)) : "—"], ["LAST HITS", m.last_hits != null ? `${num(m.last_hits)}` : "—"]];
  const bw = (rx + rw - 56 - tx - 2 * 24) / 3;
  stats.forEach(([lab, val], i) => {
    const bx = tx + i * (bw + 24), by = ry + 340;
    s += `<rect x="${bx}" y="${by}" width="${bw}" height="170" rx="10" fill="${K.paper3}" stroke="${K.rule}" stroke-width="1.6"/>`
      + T(bx + 24, by + 48, lab, { size: 24, ls: 3, fill: K.faint }) + T(bx + 24, by + 132, val, { font: MONO_FONT, size: lab === "K / D / A" ? 62 : 66 });
  });
  s += `<rect x="${tx}" y="${ry + rh - 250}" width="${rx + rw - 56 - tx}" height="150" rx="10" fill="#2A1C13"/>`
    + T(tx + 30, ry + rh - 196, "FULL REPORT STILL PROCESSING", { size: 30, ls: 4, fill: K.brassLt })
    + T(tx + 30, ry + rh - 148, "This is the latest game, from the match list.", { font: SERIF, italic: true, weight: "normal", size: 25, fill: K.paper2 })
    + T(tx + 30, ry + rh - 116, "Ratings, items and the scoreboard appear once the match data arrives.", { font: SERIF, italic: true, weight: "normal", size: 25, fill: K.paper2 })
    + T(tx, ry + rh - 50, "The picture updates by itself - open it again in a few minutes.", { font: SERIF, italic: true, weight: "normal", size: 24, fill: K.faint });
  return kit.finish(s);
}

async function updateBadgeIndex(env, ctx, wantMatchId = 0) {
  const kv = env.DEADLOCK_KV || env.KV;
  let idx = BADGE_INDEX_MEM;
  // the cron (wantMatchId 0) always starts from the stored copy, so two isolates can't scan the same games twice
  if (kv && (!idx || wantMatchId === 0 || Date.now() - BADGE_INDEX_MEM_AT > 20000)) {
    try { const raw = await kv.get(BADGE_INDEX_KEY); if (raw) { const k = JSON.parse(raw); if (!idx || num(k.cursor) >= num(idx.cursor)) idx = k; } } catch (e) {}
    BADGE_INDEX_MEM_AT = Date.now();
  }
  let changed = false;
  if (!idx || idx.v !== 3) {
    idx = { v: 3, cursor: 0, firsts: {}, best: {}, stats: {} };
    // bootstrap from the badge lab (every squad game already scanned there)
    if (kv) {
      try {
        const raw = await kv.get(LAB_KEY);
        const lab = raw ? JSON.parse(raw) : null;
        if (lab?.v === 2 && Array.isArray(lab.rows)) {
          const rows = [...lab.rows].sort((a, b) => num(a[1]) - num(b[1]));
          for (const a of rows) addRowToBadgeIndex(idx, String(a[0]), num(a[1]), labRowObject(a.slice(2)));
          idx.cursor = num(lab.cursor);
          idx.caught_up = !!lab.complete;
          changed = true;
        }
      } catch (e) {}
    }
  }
  // catch up on new squad matches (only when this match isn't indexed yet, or from the cron)
  if (wantMatchId === 0 || num(wantMatchId) > idx.cursor) {
    const weekNew = []; // full stat rows of the new games, for the weekly report's log
    try {
      const { map: itemMap } = await getItemAssetsMap(env, ctx);
      for (let page = 0; page < 3; page++) {
        const res = await fetch(labUrl(idx.cursor + 1), { headers: API_HEADERS });
        if (res.status === 404) { if (!idx.caught_up) { idx.caught_up = true; changed = true; } break; }
        if (!res.ok) break;
        const list = await res.json();
        if (!Array.isArray(list) || !list.length) { if (!idx.caught_up) { idx.caught_up = true; changed = true; } break; }
        list.sort((a, b) => num(a.match_id) - num(b.match_id));
        for (const m of list) {
          // remember the newest games (who played, how they rated, what they unlocked) for automatic posts
          const entry = { match_id: num(m.match_id), start: unixTime(m.start_time), dur_s: num(m.duration_s), mm: m.match_mode ?? null, rows: [] };
          const labRows = labRowsForMatch(m, itemMap || {});
          if (labRows.length) weekNew.push({ id: entry.match_id, s: entry.start, d: entry.dur_s, r: labRows.map(r => [r.id, r.row]) });
          for (const r of labRows) {
            const ro = labRowObject(r.row);
            const fresh = addRowToBadgeIndex(idx, r.id, num(m.match_id), ro);
            entry.rows.push({ id: r.id, hero_id: ro.hero_id, k: ro.kills, d: ro.deaths, a: ro.assists, rating: ro.rating, won: ro.won, nw: ro.nw, lh: ro.lh, ...(ro.ns ? { ns: 1 } : {}), new: fresh });
          }
          if (entry.rows.length) idx.recent = [...(idx.recent || []).filter(x => x.match_id !== entry.match_id), entry].slice(-25);
          idx.cursor = Math.max(idx.cursor, num(m.match_id));
        }
        changed = true;
        idx.caught_up = list.length < LAB_PAGE;
        if (list.length < LAB_PAGE || (wantMatchId > 0 && idx.cursor >= num(wantMatchId))) break;
      }
    } catch (e) { /* keep what we have */ }
    if (weekNew.length && kv) {
      try { await appendWeekLog(kv, weekNew); } catch (e) {}
      try { await appendRatingMap(kv, weekNew.flatMap(g => g.r.map(([id, row]) => [String(id), g.id, ratingCode(row)]))); } catch (e) {}
    }
  }
  // games the bulk endpoint has caught up on no longer need their "pending" entry
  for (const k of Object.keys(idx.pending || {})) if (num(k) <= idx.cursor) { delete idx.pending[k]; changed = true; }
  if (changed && kv) { try { await kv.put(BADGE_INDEX_KEY, JSON.stringify(idx)); } catch (e) {} }
  BADGE_INDEX_MEM = idx;
  return idx;
}

// ------------------------------------------------------------
// GAP FILL: games the bulk scan skipped.
// The scan asks for squad games newer than its cursor. deadlock-api doesn't always receive
// games in match_id order, so a game that arrives after a newer one is already behind the
// cursor and never gets scanned (seen live: 6 of elyas's 48 games in the week of 27 Nov).
// Each cron run, this compares every player's match history (last GAP_FILL_DAYS) against the
// games already counted (the rating map), downloads a few missing games one by one, and adds
// them exactly like the scan would: week log, badge index (games, MVPs, badges, personal
// bests), rating map, recent games and the best-games list. The rating map doubles as the
// "already counted" list, so a game is never added twice. Games that can't be rated (missing
// player stats, not on the API) are remembered in KV "gap_fill:v1" and not tried again.
// KV writes only happen when a game is actually found.
// ------------------------------------------------------------
const GAP_FILL_KEY = "gap_fill:v1";
const GAP_FILL_DAYS = 60;
const GAP_FILL_PER_RUN = 2;   // single-match downloads per cron run, newest first
const GAP_FILL_MAX_TRIES = 8; // tries before a game is given up on (spread out: see gapRetryAt)
// A game that fails is tried again later, each wait twice as long: 20 min, 40 min, 80 min ... about 42 h.
// Fresh games often fail for the first hour (deadlock-api hasn't parsed them yet), so a few quick
// failures must never write a game off - that is how a whole game went missing from the ledger.
const gapRetryAt = tries => Math.floor(Date.now() / 1000) + 600 * 2 ** Math.min(tries, 8);

function gapCandidates(histories, rmap, idx, weekLog, state) {
  const cutoff = Date.now() / 1000 - GAP_FILL_DAYS * 86400;
  const cursor = num(idx?.cursor);
  const out = new Map(); // match_id -> { match_id, start, players: [ids] }
  squadIds.forEach((id, i) => {
    const mine = rmap?.m?.[id] || {};
    for (const m of extractMatchList(histories[i]?.data)) {
      const mid = num(m.match_id), st = unixTime(m.start_time);
      if (!mid || mid > cursor || st < cutoff) continue;            // not scanned yet (the scan will get it) / too old
      if (m.from_badge_scan || isStreetBrawlMatch(m)) continue;
      if (m.match_mode != null && ![1, 4, 8].includes(m.match_mode)) continue; // private lobby, bots, etc. never count
      if (num(m.match_duration_s) && num(m.match_duration_s) < 480) continue;  // under 8 minutes never counts
      if (mine[mid] != null || weekLog?.games?.[mid]) continue;      // already counted
      const dead = state.dead[mid];                                  // -1: can't be rated (final only for games over 2 days old)
      if (dead === -1 ? Date.now() / 1000 - st > 2 * 86400 : num(dead) >= GAP_FILL_MAX_TRIES) continue;
      if (num(state.next?.[mid]) > Date.now() / 1000) continue;     // failed recently: wait for its next try
      const c = out.get(mid) || { match_id: mid, start: st, players: [] };
      c.players.push(id);
      out.set(mid, c);
    }
  });
  return [...out.values()].sort((a, b) => b.match_id - a.match_id);
}

async function fillSkippedGames(env, ctx) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return { skipped: "no KV" };
  let state = null;
  try { state = JSON.parse((await kv.get(GAP_FILL_KEY)) || "null"); } catch (e) {}
  if (!state || state.v !== 1) state = { v: 1, dead: {}, added: [], runs: 0 };
  state.next ||= {};
  let idx = await updateBadgeIndex(env, ctx, -1);
  const [rmap, weekLog, histories] = await Promise.all([
    getRatingMap(env, idx),
    readWeekLog(kv),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false, null, { staleOk: true }).catch(() => ({}))))
  ]);
  const todo = gapCandidates(histories, rmap, idx, weekLog, state);
  const report = { missing: todo.length, checked: [], added: [], failed: [] };
  if (!todo.length) return report;

  const { map: itemMap } = await getItemAssetsMap(env, ctx);
  const found = []; // { id, s, d, r: [[account_id, row]] }
  let stateChanged = false;
  for (const c of todo.slice(0, GAP_FILL_PER_RUN)) {
    report.checked.push(c.match_id);
    const res = await getEndpointData(`matchdetails:${c.match_id}`, `${API_BASE}/matches/${c.match_id}/metadata`, CONFIG.TTL.HISTORY, env, ctx, false);
    const tryAgain = error => {
      const n = Math.max(0, num(state.dead[c.match_id])) + 1;
      state.dead[c.match_id] = n; state.next[c.match_id] = gapRetryAt(n); stateChanged = true;
      report.failed.push({ match_id: c.match_id, error, tries: n });
    };
    if (res.error || !res.data) { tryAgain(String(res.error || "no data")); continue; }
    const raw = unwrapPayload(res.data);
    const mi = pickField(raw, ["match_info"]) || raw;
    let rows = [];
    try { rows = labRowsForMatch(rawMatchToBulk(mi), itemMap || {}); } catch (e) { rows = []; }
    // only rows not counted yet (a game can be missing for one player and not another)
    rows = rows.filter(r => rmap?.m?.[r.id]?.[c.match_id] == null);
    if (!rows.length) {
      // a game under two days old may just not be fully parsed yet: try again later instead of giving up
      if (Date.now() / 1000 - c.start < 2 * 86400) { tryAgain("player stats not in yet"); continue; }
      state.dead[c.match_id] = -1; stateChanged = true; report.failed.push({ match_id: c.match_id, error: "can't be rated (missing player stats)" }); continue;
    }
    const s = unixTime(mi.start_time) || c.start;
    found.push({ id: c.match_id, s, d: num(mi.duration_s), mm: mi.match_mode ?? null, r: rows.map(r => [r.id, r.row]) });
  }

  if (found.length) {
    // re-read the index right before changing it, so a scan that finished meanwhile isn't overwritten
    try { const rawIdx = await kv.get(BADGE_INDEX_KEY); if (rawIdx) { const k = JSON.parse(rawIdx); if (k?.v === 3 && num(k.cursor) >= num(idx?.cursor)) idx = k; } } catch (e) {}
    for (const g of found) {
      const entry = { match_id: g.id, start: g.s, dur_s: g.d, mm: g.mm ?? null, rows: [] };
      for (const [id, row] of g.r) {
        const ro = labRowObject(row);
        const fresh = addRowToBadgeIndex(idx, id, g.id, ro);
        entry.rows.push({ id, hero_id: ro.hero_id, k: ro.kills, d: ro.deaths, a: ro.assists, rating: ro.rating, won: ro.won, nw: ro.nw, lh: ro.lh, ...(ro.ns ? { ns: 1 } : {}), new: fresh });
      }
      // keep the 25 NEWEST games (a late game only gets in if it's among them)
      idx.recent = [...(idx.recent || []).filter(x => x.match_id !== g.id), entry].sort((a, b) => a.match_id - b.match_id).slice(-25);
      report.added.push({ match_id: g.id, players: g.r.map(([id]) => SQUAD_MAP[id] || id) });
      state.added = [...state.added, g.id].slice(-200);
      delete state.dead[g.id]; delete state.next[g.id];
    }
    idx.gap_filled = num(idx.gap_filled) + found.length; // the weekly report memo watches this
    await kv.put(BADGE_INDEX_KEY, JSON.stringify(idx));
    BADGE_INDEX_MEM = idx; BADGE_INDEX_MEM_AT = Date.now();
    const weekGames = found.filter(g => g.s >= Date.now() / 1000 - WEEK_LOG_KEEP_S);
    if (weekGames.length) await appendWeekLog(kv, weekGames);
    await appendRatingMap(kv, found.flatMap(g => g.r.map(([id, row]) => [String(id), g.id, ratingCode(row)])));
    stateChanged = true;
  }
  if (stateChanged) {
    state.runs++; state.last_run = Math.floor(Date.now() / 1000);
    try { await kv.put(GAP_FILL_KEY, JSON.stringify(state)); } catch (e) {}
  }
  return report;
}

// ------------------------------------------------------------
// MEDAL RECOUNT: rebuilds the badge index (who has which medal, how many times, first unlock,
// personal bests, games / MVP counts) from scratch, by re-reading every squad game from the
// bulk endpoint and judging it with TODAY's medal rules. The live index keeps working the whole
// time; the new one only replaces it once it has caught up with every game the live one has.
//   ?type=medal_recount            - one step (1 page of 60 games; &pages=2 or 3 for more)
//   ?type=medal_recount&reset=1    - start over
//   ?type=medal_recount&status=1   - progress only, nothing scanned
// KV "medal_recount:v1" holds the work in progress (one write per step).
// ------------------------------------------------------------
const RECOUNT_KEY = "medal_recount:v3";
const RECOUNT_CHUNK = (run, from) => `medal_recount:v3:${run}:${from}`; // one set of batches per recount

// Fingerprint of everything that decides who has which medal: the medal rules, the stats each
// game is turned into, and the rating model. If any of it changes, the stored medals are out of
// date, and the cron recounts everything by itself (see medalAutoCheck) - no manual step needed.
const MEDAL_RULES_HASH = (() => {
  const src = [BADGES_V2.map(b => `${b.id}|${b.tier}|${b.l}|${b.test}`).join(";"), LAB_FIELDS.join(","), String(labRowsForMatch),
    String(addRowToBadgeIndex), JSON.stringify(BADGE_GOALS), String(rateLobby), JSON.stringify(RATING_MODEL)].join("#");
  let h = 5381; for (let i = 0; i < src.length; i++) h = ((h * 33) ^ src.charCodeAt(i)) >>> 0;
  return h.toString(36);
})();
// KV isn't instantly consistent between Cloudflare locations, so a step can read an older
// progress marker. Each step therefore saves its batch under a key named after where the batch
// starts: a step that repeats old work rewrites the same key with the same games - never a
// double count. The last step walks the chain of batches from the start and builds the index.

function medalSummary(idx) {
  return Object.fromEntries(squadIds.map(id => {
    const f = idx?.firsts?.[id] || {};
    const owned = BADGES_V2.filter(b => f[b.id]);
    return [SQUAD_MAP[id], { medals: owned.length, ...Object.fromEntries(TIER_ORDER.map(t => [t, owned.filter(b => b.tier === t).length])),
      games: num(idx?.stats?.[id]?.games), mvps: num(idx?.stats?.[id]?.mvp) }];
  }));
}

async function medalRecountStep(env, ctx, opts = {}) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return { error: "no KV" };
  let st = null;
  if (!opts.reset) { try { st = JSON.parse((await kv.get(RECOUNT_KEY)) || "null"); } catch (e) {} }
  // a recount always uses today's rules: one started under other rules starts over
  if (!st || st.v !== 3 || (st.rules !== MEDAL_RULES_HASH && !opts.statusOnly))
    st = { v: 3, run: Date.now().toString(36), rules: MEDAL_RULES_HASH, started: Math.floor(Date.now() / 1000), cursor: 0, done: false };
  const live = await updateBadgeIndex(env, ctx, -1);
  const progress = extra => ({ done: !!st.done, rules_up_to_date: live?.rules === MEDAL_RULES_HASH, scanned_up_to_match: st.cursor, live_index_at_match: num(live?.cursor),
    started: st.started, finished: st.finished || null, changes: st.changes || null, ...extra });
  if (opts.statusOnly || st.done) return progress();

  // The marker may be an older copy: follow the saved batches forward to the first one not done yet.
  for (let hops = 0; hops < 60; hops++) {
    let ch = null;
    try { ch = JSON.parse((await kv.get(RECOUNT_CHUNK(st.run, st.cursor), { cacheTtl: 30 })) || "null"); } catch (e) {}
    if (!ch || ch.end || !(num(ch.next) > st.cursor)) break;
    st.cursor = num(ch.next);
  }
  // 1) scan one batch, saved under its starting point
  const from = st.cursor;
  const { map: itemMap } = await getItemAssetsMap(env, ctx);
  const rows = [];
  let cursor = from, reachedEnd = false, error = null;
  for (let page = 0; page < Math.min(3, Math.max(1, opts.pages || 1)); page++) {
    let list;
    try {
      const res = await fetch(labUrl(cursor + 1), { headers: API_HEADERS });
      if (res.status === 404) { reachedEnd = true; break; }
      if (!res.ok) { error = `deadlock-api answered ${res.status}`; break; }
      list = await res.json();
    } catch (e) { error = e.message; break; }
    if (!Array.isArray(list) || !list.length) { reachedEnd = true; break; }
    list.sort((a, b) => num(a.match_id) - num(b.match_id));
    for (const m of list) {
      for (const r of labRowsForMatch(m, itemMap || {})) rows.push([r.id, num(m.match_id), ...r.row]);
      cursor = Math.max(cursor, num(m.match_id));
    }
    if (list.length < LAB_PAGE) { reachedEnd = true; break; }
  }
  if (error) return progress({ error, next: "Call again to retry." });
  await kv.put(RECOUNT_CHUNK(st.run, from), JSON.stringify({ from, next: cursor, end: reachedEnd, rows }), { expirationTtl: 14 * 86400 });
  st.cursor = cursor;
  if (!reachedEnd) { await kv.put(RECOUNT_KEY, JSON.stringify(st)); return progress({ batch_games: rows.length, next: "Call again to continue." }); }

  // 2) the end: walk the batches from the start and build the new index
  const idx = { v: 3, cursor: 0, firsts: {}, best: {}, stats: {} }, rmap = {};
  let at = 0, batches = 0, games = 0;
  for (;;) {
    let ch = null;
    try { ch = JSON.parse((await kv.get(RECOUNT_CHUNK(st.run, at))) || "null"); } catch (e) {}
    if (!ch) { st.cursor = at; await kv.put(RECOUNT_KEY, JSON.stringify(st)); return progress({ next: `Batch from match ${at} is missing - call again to redo it.` }); }
    batches++;
    for (const a of ch.rows) {
      const id = String(a[0]), mid = num(a[1]);
      if (rmap[id]?.[mid] != null) continue; // never count a game twice
      addRowToBadgeIndex(idx, id, mid, labRowObject(a.slice(2)));
      (rmap[id] || (rmap[id] = {}))[mid] = ratingCode(a.slice(2));
      games++;
    }
    idx.cursor = Math.max(idx.cursor, num(ch.next));
    if (ch.end) break;
    if (num(ch.next) <= at) return progress({ error: "batch chain is broken - use reset=1" });
    at = num(ch.next);
  }

  // 3) swap in, only if it has every game the live index has
  let cur = live;
  try { const raw = await kv.get(BADGE_INDEX_KEY); if (raw) { const k = JSON.parse(raw); if (num(k.cursor) >= num(cur?.cursor)) cur = k; } } catch (e) {}
  if (idx.cursor < num(cur?.cursor)) { await kv.put(RECOUNT_KEY, JSON.stringify(st)); return progress({ next: "New games came in meanwhile - call again." }); }
  // Old ratings the recount didn't see: games newer than the gap fill's reach are left out, so
  // the gap fill counts them properly (it treats the rating map as "already counted"); older
  // ones only keep their rating for the history pages.
  const oldMap = await getRatingMap(env, cur);
  const gapStart = Date.now() / 1000 - GAP_FILL_DAYS * 86400;
  const startOf = new Map();
  for (const e of cur?.recent || []) startOf.set(String(e.match_id), num(e.start));
  const hist = await Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false, null, { staleOk: true }).catch(() => ({}))));
  hist.forEach(h => { for (const m of extractMatchList(h?.data)) startOf.set(String(m.match_id), unixTime(m.start_time)); });
  let carried = 0;
  for (const [id, gm] of Object.entries(oldMap?.m || {})) for (const [mid, code] of Object.entries(gm)) {
    if (rmap[id]?.[mid] != null) continue;
    const s0 = startOf.get(String(mid));
    if (s0 && s0 >= gapStart) continue;
    (rmap[id] || (rmap[id] = {}))[mid] = code; carried++;
  }
  const before = medalSummary(cur);
  const fresh = { ...idx, cursor: Math.max(idx.cursor, num(cur?.cursor)), caught_up: true,
    recent: cur?.recent || [], pending: cur?.pending || {}, gap_filled: num(cur?.gap_filled) + 1, recounted_at: Math.floor(Date.now() / 1000), rules: MEDAL_RULES_HASH };
  await kv.put(BADGE_INDEX_KEY, JSON.stringify(fresh));
  BADGE_INDEX_MEM = fresh; BADGE_INDEX_MEM_AT = Date.now();
  await kv.put(RATING_MAP_KEY, JSON.stringify({ v: 1, m: rmap }));
  const after = medalSummary(fresh);
  st.changes = Object.fromEntries(Object.keys(after).map(n => [n, { before: before[n], after: after[n] }]));
  st.done = true; st.finished = Math.floor(Date.now() / 1000); st.games = games; st.batches = batches; st.carried_ratings = carried;
  await kv.put(RECOUNT_KEY, JSON.stringify(st));
  return progress({ games_counted: games, batches, next: "Done - the medal case now uses the recount." });
}

// Cron: if the stored medals were counted under different rules, recount (2 pages per run).
async function medalAutoCheck(env, ctx) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return null;
  const idx = await updateBadgeIndex(env, ctx, -1);
  if (!idx || idx.rules === MEDAL_RULES_HASH) return { up_to_date: true };
  if (!idx.rules && idx.recounted_at) {
    // the recount of 10 Dec 2026 ran with exactly these rules - just record that once
    let cur = idx;
    try { const raw = await kv.get(BADGE_INDEX_KEY); if (raw) { const k = JSON.parse(raw); if (num(k.cursor) >= num(cur.cursor)) cur = k; } } catch (e) {}
    cur.rules = MEDAL_RULES_HASH;
    await kv.put(BADGE_INDEX_KEY, JSON.stringify(cur));
    BADGE_INDEX_MEM = cur; BADGE_INDEX_MEM_AT = Date.now();
    return { stamped: true };
  }
  return medalRecountStep(env, ctx, { pages: 2 });
}

// ?type=gap_fill - read-only status: which games are still missing, what was added so far.
async function handleGapFillStatus(env, ctx, headers) {
  const kv = env.DEADLOCK_KV || env.KV;
  let state = null;
  try { state = JSON.parse((kv && await kv.get(GAP_FILL_KEY)) || "null"); } catch (e) {}
  state = state?.v === 1 ? state : { v: 1, dead: {}, added: [], runs: 0 };
  const idx = await updateBadgeIndex(env, ctx, -1);
  const [rmap, weekLog, histories] = await Promise.all([
    getRatingMap(env, idx), readWeekLog(kv),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false, null, { staleOk: true }).catch(() => ({}))))
  ]);
  const todo = gapCandidates(histories, rmap, idx, weekLog, state);
  return new Response(JSON.stringify({
    still_missing: todo.length,
    next_up: todo.slice(0, 10).map(c => ({ match_id: c.match_id, start: c.start, players: c.players.map(id => SQUAD_MAP[id] || id) })),
    added_so_far: state.added.length, added: state.added.slice(-30),
    gave_up: Object.entries(state.dead).filter(([, v]) => v === -1 || v >= GAP_FILL_MAX_TRIES).map(([k]) => k),
    retrying: Object.entries(state.dead).filter(([k, v]) => v > 0 && v < GAP_FILL_MAX_TRIES && !state.added.includes(num(k))).map(([k, v]) => ({ match_id: k, tries: v, next_try: state.next?.[k] || null })),
    runs: state.runs, last_run: state.last_run || null,
    note: `Checks the last ${GAP_FILL_DAYS} days. Every cron run (10 min) adds up to ${GAP_FILL_PER_RUN} missing games, newest first.`
  }), { headers: { ...headers, "Cache-Control": "no-store" } });
}

// A fresh game the bulk endpoint hasn't listed yet: remember what was earned in it, so
// the NEXT fresh game doesn't announce the same badge again before the scan catches up.
async function rememberPendingBadges(env, idx, matchId, byAccount) {
  const mid = num(matchId);
  if (!idx || mid <= num(idx.cursor)) return;
  idx.pending = idx.pending || {};
  if (idx.pending[mid]) return;
  idx.pending[mid] = byAccount;
  const kv = env.DEADLOCK_KV || env.KV;
  if (kv) { try { await kv.put(BADGE_INDEX_KEY, JSON.stringify(idx)); } catch (e) {} }
}

// Of the badges a player earned in this match, the ones earned here for the first time ever.
function firstTimeBadges(idx, accountId, matchId, earned) {
  const mine = idx?.firsts?.[accountId] || {};
  const mid = num(matchId), indexed = mid <= num(idx?.cursor);
  if (!indexed && idx && idx.caught_up === false) return []; // history still being scanned - don't guess
  // not indexed yet = new if never seen before, in the index or in an earlier fresh game
  const seenFresh = new Set();
  if (!indexed) for (const [k, byAcc] of Object.entries(idx?.pending || {})) if (num(k) < mid) for (const id of (byAcc[accountId] || [])) seenFresh.add(id);
  return earned.filter(b => {
    const e = mine[b.id];
    return indexed ? (e && e[0] === mid) : (!e && !seenFresh.has(b.id));
  });
}


// ------------------------------------------------------------
// ?type=badge_unlocks  - ready-to-post Discord message for the badges unlocked
// (for the first time) in one game. Same game picking as bento_image:
//   &player=teacup            -> their latest game      (&game=2 = the one before)
//   &match_id=<id>&player=zes -> that game
// Everyone in the squad who unlocked something in that game is listed.
// ------------------------------------------------------------
const BADGE_TIER_INT = { legendary: 0xD4A62A, rare: 0xC7352B, uncommon: 0x2F6FB5, common: 0x2E8B57 };
const ordinal = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" })[n % 10] || "th"}`;

function buildBadgeUnlockMessage(result, viewerAccountId, idx, imageUrl) {
  const mid = num(result.match_id);
  const squadSize = Object.keys(SQUAD_MAP).length;
  const people = (result.scoreboard || []).filter(p => p.is_squad_member && p.badges?.length)
    .sort((a, b) => (b.account_id === viewerAccountId) - (a.account_id === viewerAccountId) || BADGE_TIERS[b.badges[0].tier].order - BADGE_TIERS[a.badges[0].tier].order);
  const unlocks = people.map(p => ({
    player: p.label, account_id: p.account_id, mention: p.mention, hero: p.hero, hero_icon: p.hero_icon,
    outcome: p.won === true ? "Victory" : p.won === false ? "Defeat" : "Played",
    badges: p.badges.map(b => {
      // where this unlock puts them in the squad: earlier holders = other members who got it in an earlier game
      const others = Object.entries(idx?.firsts || {}).filter(([id, f]) => id !== p.account_id && f[b.id] && f[b.id][0] < mid).length;
      const position = others + 1;
      return { ...b, squad_position: position, squad_holders: position, squad_size: squadSize,
        squad_line: position === 1 ? "🥇 first in the squad" : `${ordinal(position)} in the squad (${position}/${squadSize})` };
    })
  }));
  const all = unlocks.flatMap(u => u.badges);
  const order = { legendary: 4, rare: 3, uncommon: 2, common: 1 };
  const top = all.slice().sort((a, b) => order[b.tier] - order[a.tier])[0] || null;
  // one line per badge, rarest first; kept under Discord's 2,000-character message limit
  const lines = [];
  for (const u of unlocks) {
    lines.push(`**${u.player}** · ${u.hero} · ${u.outcome}`);
    for (const b of u.badges) lines.push(`${b.emoji} **${b.name}** (${b.tier_name}) · ${b.desc} · ${b.squad_line}`);
    lines.push("");
  }
  let body = lines.join("\n").trim();
  if (body.length > 1800) {
    let cut = "", used = 0;
    for (const l of lines) { if ((cut + l).length > 1750) break; cut += l + "\n"; used++; }
    const left = lines.slice(used).filter(l => /^\S+ \*\*/.test(l) && !l.includes(" · Victory") && !l.includes(" · Defeat")).length;
    body = cut.trim() + (left ? `\n…and ${left} more` : "");
  }
  const title = !top ? "No new badges this game"
    : all.length === 1 ? `🏅 ${unlocks[0].player} unlocked ${top.name}!`
    : unlocks.length === 1 ? `🏅 ${unlocks[0].player} unlocked ${all.length} new badges!`
    : `🏅 ${all.length} new badges unlocked!`;
  const footer = `Match ${result.match_id} · ${result.match_duration_formatted} · Fairfax Industries`;
  return {
    has_new_badges: all.length > 0,
    new_badge_count: all.length,
    best_tier: top?.tier ?? null,
    best_tier_name: top?.tier_name ?? null,
    best_badge: top?.name ?? null,
    is_legendary: top?.tier === "legendary",
    match_id: result.match_id,
    // plain message (post this as the message content)
    content: all.length ? `${title}\n\n${body}` : "No new badges this game.",
    // or build an embed from these
    embed_title: title,
    embed_description: all.length ? body : "Nobody unlocked a new badge this game.",
    embed_color_int: top ? BADGE_TIER_INT[top.tier] : 9807270,
    embed_thumbnail_url: evenThumb(unlocks[0]?.hero_icon ?? null),
    embed_image_url: imageUrl,
    embed_footer: footer,
    // who to ping, if you want to
    mentions: unlocks.map(u => u.mention).filter(Boolean).join(" "),
    // Legendary -> @everyone. Rare -> the player(s) who unlocked a Rare. Uncommon/Common -> nobody.
    ping: top?.tier === "legendary" ? "@everyone"
      : top?.tier === "rare" ? unlocks.filter(u => u.badges.some(b => b.tier === "rare")).map(u => u.mention).filter(Boolean).join(" ")
      : "",
    content_with_ping: !all.length ? "No new badges this game."
      : `${top?.tier === "legendary" ? "@everyone\n" : top?.tier === "rare" ? unlocks.filter(u => u.badges.some(b => b.tier === "rare")).map(u => u.mention).filter(Boolean).join(" ") + "\n" : ""}${title}\n\n${body}`,
    unlocks
  };
}

// ------------------------------------------------------------
// ?type=badge_archive               - every badge and who has it (one string per tier)
// ?type=badge_archive&player=teacup - one player: counts, top flexes, latest unlock, next goals
// Built from the badge index, so it always matches the match images and unlock posts.
// ------------------------------------------------------------
const TIER_ORDER = ["legendary", "rare", "uncommon", "common"];
const progressBar = (pct, n = 10) => { const f = Math.max(0, Math.min(n, Math.floor(pct * n))); return "▰".repeat(f) + "▱".repeat(n - f); };
const fmtDay = t => t ? new Date(t * 1000).toUTCString().slice(5, 16) : null;


// Short wording for the all-players archive, so every tier fits in one Discord embed with room to spare.
const BADGE_SHORT = {
  bloodbath: "40+ kills", ace: "6 kills in 20s", one_man_army: "60+ kills + assists", whole_show: "50+ assists", ghost: "win, 0 deaths, 30+ kills",
  wrecking_ball: "150k damage", artillery: "3k dmg/min", flawless_contract: "99.5+ rating", unpaid_overtime: "92+ rating in a loss",
  demolition_man: "45k obj dmg", whale: "100k souls", the_mint: "2k souls/min", harvest_moon: "500 last hits", iron_curtain: "30 denies",
  lane_executioner: "+10k lane at 10:00", saint: "65k healing", immovable: "80k mitigated", miracle: "win from 60k down", endurance: "win 70+ min",
  rampage: "30+ kills", double_duty: "50+ kills + assists", chain_reaction: "5 kills in 20s", untouchable: "win, 0 deaths, 12+ kills", surgeon: "20+ kills, ≤2 deaths",
  heavy_hitter: "110k damage", firing_line: "2.5k dmg/min", spotless_ledger: "96.6+ rating", lone_wolf: "#1 of 12 in a loss",
  everywhere_at_once: "90%+ kill share", siege_engine: "30k obj dmg", monopoly: "every Rejuv, 4+ bosses", tycoon: "85k souls",
  harvester: "400 last hits", all_in: "50k in one item type", gatekeeper: "20 denies", field_medic: "30k healing", bulwark: "70k mitigated",
  blitz: "win under 12 min",
  killing_spree: "20+ kills", team_player: "45+ kills + assists", ringleader: "35+ assists", s_class: "93.3+ rating", suppressing_fire: "2.1k dmg/min",
  thick_of_it: "80%+ kill share", shock_absorber: "60k mitigated", money_printer: "1.7k souls/min", comeback_kid: "win from 50k down",
  bruiser: "90k damage", wrecker: "20k obj dmg", patch_up: "5k healing", clean_sheet: "win, 0 deaths", lane_lead: "+5k lane at 10:00",
  lane_bully: "+8k lane at 10:00", hoarder: "every Rejuv, 3+ bosses", stacked: "40k in one item type",
  double_digits: "10+ kills", helping_hand: "20+ assists", busy_night: "30+ kills + assists", good_work: "75+ rating", top_of_team: "#1 on your team",
  top_of_ledger: "#1 of 12", triple_threat: "3 kills in 20s", farmer: "250 last hits", long_shift: "win 50+ min", full_squad: "win as a 5-stack",
  lane_won: "+3k lane at 10:00", careful: "win, ≤3 deaths", big_spender: "30k in one item type", rejuv_run: "every Rejuv, 2+ bosses",
  squad_night: "win with 3+ squad", first_blood: "first kill", pickpocket: "steal a Rejuv"
};
const medalText = b => b.orig_desc != null && b.desc !== b.orig_desc ? b.desc : BADGE_SHORT[b.id] || b.desc;   // teacup's own words for it come first (the office)
// Hard safety cap per tier string (an embed description allows 4,096; all 4 embeds together 6,000).
const ARCHIVE_TIER_CAP = 2400; // each tier goes in its own embed (4,096 max); all 4 together stay under Discord's 6,000
function badgeHoldersFromIndex(idx, badgeId) {
  return Object.entries(idx?.firsts || {})
    .filter(([id, f]) => SQUAD_MAP[id] && f[badgeId])
    .map(([id, f]) => ({ account_id: id, nickname: SQUAD_MAP[id], emote: squadIdentityEmoji(id), first_match: f[badgeId][0], times: f[badgeId][1], first_time: f[badgeId][2] || null }))
    .sort((a, b) => a.first_match - b.first_match); // whoever unlocked it first comes first
}

function closestToBadge(idx, badgeId) {
  const g = BADGE_GOALS[badgeId];
  if (!g) return null;
  let top = null;
  for (const id of squadIds) {
    const v = idx?.best?.[id]?.[g[0]]?.[0];
    if (v == null) continue;
    if (!top || v > top.value) top = { account_id: id, emote: squadIdentityEmoji(id), nickname: SQUAD_MAP[id], value: v, tied: [id] };
    else if (v === top.value) top.tied.push(id); // a tie names everyone on that number
  }
  if (!top || !(top.value > 0)) return null;
  const { tied, ...rest } = top;
  return { ...rest, nickname: tied.map(id => SQUAD_MAP[id]).join(" & "), emote: tied.map(squadIdentityEmoji).join(""), text: fmtGoal(g[0], top.value) };
}

function buildBadgeArchiveAll(idx) {
  const squadN = squadIds.length;
  const tiers = {}, badges = [];
  let unlockedBySomeone = 0;
  for (const tier of TIER_ORDER) {
    const meta = BADGE_TIERS[tier];
    const list = BADGES_V2.filter(b => b.tier === tier);
    const lines = [], everyone = [];
    for (const b of list) {
      const holders = badgeHoldersFromIndex(idx, b.id);
      if (holders.length) unlockedBySomeone++;
      const missing = squadIds.filter(id => !holders.some(h => h.account_id === id));
      const closest = holders.length ? null : closestToBadge(idx, b.id);
      badges.push({ id: b.id, name: b.name, tier, emoji: b.emoji, desc: b.desc, holder_count: holders.length, holders, closest });
      const head = `${b.emoji} **${b.name}** ${medalText(b)}`;
      if (holders.length === squadN) { everyone.push(b.name); continue; }
      // unclaimed: the closest player goes underneath in Discord's small grey subtext (-#),
      // by name not emote, so nobody mistakes it for having the badge
      if (!holders.length) { lines.push(`${head}\n-# closest: ${closest ? `${closest.nickname} · ${closest.text}` : "nobody yet"}`); continue; }
      const who = holders.length === squadN - 1 ? `all but ${squadIdentityEmoji(missing[0])}` : holders.map(h => h.emote).join("");
      lines.push(`${head} — ${who}`);
    }
    const header = `${meta.emoji} **${meta.name.toUpperCase()}** · ${list.length}`;
    const evLine = everyone.length ? `✅ **Everyone:** ${everyone.join(" · ")}` : null;
    // never let a tier outgrow its embed: drop lines from the end and say how many were cut
    let out = [header, ...lines, evLine].filter(Boolean);
    let cut = 0;
    while (out.join("\n").length > ARCHIVE_TIER_CAP && out.length > 2) { out.splice(out.length - (evLine ? 2 : 1), 1); cut++; }
    if (cut) out.push(`…and ${cut} more`);
    tiers[tier] = out.join("\n");
  }
  return {
    total_badges: BADGES_V2.length,
    unlocked_by_someone: unlockedBySomeone,
    summary_line: `${squadN} operatives · ${BADGES_V2.length} badges · ${unlockedBySomeone} claimed · ${BADGES_V2.length - unlockedBySomeone} still unclaimed`,
    legend_line: squadIds.map(id => `${squadIdentityEmoji(id)} ${SQUAD_MAP[id]}`).join("  "),
    tiers, // tiers.legendary / .rare / .uncommon / .common - one embed description each
    badges
  };
}

function buildBadgeArchivePlayer(idx, accountId) {
  const mine = idx?.firsts?.[accountId] || {};
  const squadN = squadIds.length;
  const owned = BADGES_V2.filter(b => mine[b.id]);
  const counts = Object.fromEntries(TIER_ORDER.map(t => [t, { have: owned.filter(b => b.tier === t).length, of: BADGES_V2.filter(b => b.tier === t).length }]));
  const holdersOf = id => Object.values(idx?.firsts || {}).filter(f => f[id]).length;

  // top flexes: rarest tier first, then fewest squad holders, then most times
  const flexes = owned.map(b => ({ b, holders: holdersOf(b.id), times: mine[b.id][1] }))
    .sort((x, y) => y.b.order - x.b.order || x.holders - y.holders || y.times - x.times).slice(0, 5)
    .map(({ b, holders, times }) => `${b.emoji} **${b.name}**${times > 1 ? ` ×${times}` : ""} · ${holders === 1 ? "only you have it" : `${holders} of ${squadN} have it`}`);

  // latest unlock = the badge whose first-ever game is the newest
  const latest = owned.slice().sort((a, b) => mine[b.id][0] - mine[a.id][0])[0] || null;
  const latestText = latest ? `${latest.emoji} **${latest.name}** · ${latest.desc}${fmtDay(mine[latest.id][2]) ? ` · ${fmtDay(mine[latest.id][2])}` : ""}` : "Nothing unlocked yet.";

  // next goals: unearned badges ranked by how close their best game came
  const goals = BADGES_V2.filter(b => !mine[b.id] && BADGE_GOALS[b.id]).map(b => {
    const [stat, goal] = BADGE_GOALS[b.id];
    const best = idx?.best?.[accountId]?.[stat]?.[0] ?? 0;
    return { b, stat, goal, best, pct: Math.max(0, Math.min(0.999, best / goal)) };
  }).sort((x, y) => y.pct - x.pct || y.b.order - x.b.order).slice(0, 5)
    .map(g => `${g.b.emoji} **${g.b.name}** · ${fmtGoal(g.stat, g.best)} / ${fmtGoal(g.stat, g.goal)}\n${progressBar(g.pct)} ${Math.floor(g.pct * 100)}%`);

  const ownedByTier = Object.fromEntries(TIER_ORDER.map(t => {
    const l = owned.filter(b => b.tier === t);
    return [t, l.length ? l.map(b => `${b.name}${mine[b.id][1] > 1 ? ` ×${mine[b.id][1]}` : ""}`).join(" · ") : "—"];
  }));
  const bestTier = TIER_ORDER.find(t => counts[t].have > 0) || "common";
  return {
    player: SQUAD_MAP[accountId], account_id: accountId, emote: squadIdentityEmoji(accountId), mention: discordMention(accountId),
    badge_count: owned.length, total_badges: BADGES_V2.length,
    count_line: `${owned.length}/${BADGES_V2.length} badges`,
    tier_counts_line: TIER_ORDER.map(t => `${BADGE_TIERS[t].emoji} ${counts[t].have}/${counts[t].of}`).join(" · "),
    tier_counts: counts,
    top_flexes: flexes.join("\n") || "No badges yet.",
    latest_unlock: latestText,
    next_goals: goals.join("\n") || "Every badge with a goal is unlocked. 👑",
    owned_by_tier: ownedByTier,
    embed_color_int: BADGE_TIER_INT[bestTier],
    embed_thumbnail_url: evenThumb(SQUAD_PHOTOS[accountId] || DEFAULT_PHOTO_URL),
    player_card_image_url: `${PUBLIC_ORIGIN}/?type=player_card&player=${encodeURIComponent(SQUAD_MAP[accountId] || accountId)}`,
    badge_image_url: playerImageUrl("badge_image", SQUAD_MAP[accountId] || accountId),
    badge_image_url_2: playerImageUrl("badge_image", SQUAD_MAP[accountId] || accountId) + "&page=2"
  };
}

async function handleBadgeArchive(url, env, ctx, headers) {
  const idx = await medalIndex(env, ctx, 0);
  if (!idx?.cursor) return new Response(JSON.stringify({ error: "The badge record isn't built yet - open ?type=badge_lab once first." }), { status: 503, headers });
  const who = url.searchParams.get("player");
  if (who) {
    const id = resolveSquadIdentifier(who);
    if (!id) return new Response(JSON.stringify({ error: `"${who}" isn't a squad member. Use one of: ${Object.values(SQUAD_MAP).join(", ")}.` }), { status: 400, headers });
    return new Response(JSON.stringify(buildBadgeArchivePlayer(idx, id)), { headers });
  }
  return new Response(JSON.stringify(buildBadgeArchiveAll(idx)), { headers });
}

// Every embed thumbnail at the same size and shape: a 256 x 256 square, cropped from the top.
function evenThumb(u) {
  if (!u || typeof u !== "string" || u.startsWith("https://wsrv.nl/")) return u || null;
  return `https://wsrv.nl/?url=${encodeURIComponent(u)}&w=256&h=256&fit=cover&a=top&output=png`;
}


// ============================================================
// NEWS FOR DISCORD: what there is to tell (the cron and the site -> server/post.mjs -> the squad's channel)
// ============================================================
// What a message says is written in server/wire.mjs, and teacup can put his own words in its place in the office. How it gets to Discord, and
// that nothing is said twice, is server/post.mjs. This part finds the news and fills in the numbers. Every kind is off until teacup switches it
// on, and only what happens after that is told:
//   after a game    legendary, rare, great, low or game: one message, the first of them that's on and fits (gameNews)
//   the cron        rank, milestone, weekly (Fridays, an hour after the week is closed), yearbook (New Year), memory (if its cover never came)
//   right away      memory, table (the lobby object, when one of the five sits down), share (the five's own "Post to Discord" buttons)
const PUBLIC_ORIGIN = "https://api.fairfaxstats.com";
const NEWS_GAMES = ["legendary", "rare", "great", "low", "game"], NEWS_OLD = 12 * 3600;   // a game that turns up later than this isn't news any more
const wireAsk = async (env, body) => { const r = await env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/wire", { method: "POST", body: JSON.stringify(body) }); return r.json().catch(() => ({ error: "The post room didn't answer. Try again." })); };
// since when teacup wants to hear about this (0: he doesn't): since he switched it on, and not from before he pasted the webhook
const newsSince = (B, kind) => B?.hooked && B.posts?.[kind]?.on ? Math.max(num(B.posts[kind].on), num(B.hooked)) : 0;

function gameImageUrls(matchId, accountId, origin = PUBLIC_ORIGIN) {
  // (off the books: a picture of its own, without the medals. The image service keeps what it has seen once)
  const svgUrl = `${origin}/?type=bento_svg&match_id=${matchId}${accountId ? `&highlight=${accountId}` : ""}&v=${CONFIG.CACHE_VERSION}${OFF_MEM.v.set.has(String(matchId)) ? "&out=1" : ""}`;
  return {
    image: `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=2400&dpr=1&output=jpg&q=86`,
    page: `${origin}/?type=match_page&match_id=${matchId}${accountId ? `&player=${encodeURIComponent(SQUAD_MAP[accountId] || accountId)}` : ""}`
  };
}

// Who from the squad was in the game, and who with whom:
//   "teacup, SamaBv & elyas played together" / "teacup played solo" / "teacup vs zes (opposite teams)"
const joinNames = a => a.length <= 1 ? (a[0] || "") : `${a.slice(0, -1).join(", ")} & ${a.at(-1)}`;
function squadTogether(entry) {
  const name = id => SQUAD_MAP[id] || id;
  const sides = [entry.rows.filter(r => r.won === 1), entry.rows.filter(r => r.won !== 1)].filter(x => x.length);
  const names = entry.rows.map(r => name(r.id));
  if (sides.length > 1) return { names, short: `${joinNames(sides[0].map(r => name(r.id)))} vs ${joinNames(sides[1].map(r => name(r.id)))}`,
    line: `**${joinNames(sides[0].map(r => name(r.id)))}** beat **${joinNames(sides[1].map(r => name(r.id)))}** - squad on opposite teams` };
  if (names.length === 1) return { names, short: `${names[0]} (solo)`, line: `**${names[0]}** played solo - no squad mates in this one` };
  return { names, short: joinNames(names), line: `**${joinNames(names)}** played together` };
}

// ---- a game ----
// which messages a game is good for, the best news first
function gameNews(entry) {
  const tiers = new Set(entry.rows.flatMap(r => (r.new || []).map(id => BADGES_V2.find(b => b.id === id)?.tier))), rated = entry.rows.filter(r => r.rating != null);
  const fits = { legendary: tiers.has("legendary"), rare: tiers.has("rare"), great: rated.some(r => r.rating >= houseRule("s_tier")), low: rated.some(r => !r.ns && r.rating <= houseRule("low_tier")), game: true }; return NEWS_GAMES.filter(k => fits[k]);
}
const NTH = ["First", "Second", "Third", "Fourth", "Fifth"], wirePct = v => Number(v).toFixed(1), wireWeek = (a, b) => { const d = s => new Date((s + LOCAL_TZ_OFFSET_S) * 1000), [x, y] = [d(a), d(b)], m = q => q.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" }); return m(x) === m(y) ? `${x.getUTCDate()} to ${y.getUTCDate()} ${m(y)}` : `${x.getUTCDate()} ${m(x)} to ${y.getUTCDate()} ${m(y)}`; };
const wireDay = s => new Date((s + LOCAL_TZ_OFFSET_S) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const wireLine = r => `**${wkName(r.id)}** as ${heroName(r.hero_id)}, ${num(r.k)}/${num(r.d)}/${num(r.a)}${r.rating != null ? `, ${wirePct(r.rating)}% (${gradeFor(num(r.rating)).grade})` : ""}`;
const wireResult = r => r.ns ? "game that wasn't scored" : r.won === 1 || r.won === true ? "win" : "loss";
function wireGame(entry, idx, kind, origin = PUBLIC_ORIGIN) {
  const rows = [...entry.rows].sort((a, b) => num(b.rating) - num(a.rating)), got = rows.flatMap(r => (r.new || []).map(id => ({ r, b: BADGES_V2.find(b => b.id === id) }))).filter(x => x.b).sort((x, y) => y.b.order - x.b.order);
  const big = got.filter(x => x.b.tier === kind), who = [...new Set(big.map(x => x.r.id))], focus = big[0]?.r || (kind === "low" ? rows.filter(r => r.rating != null && !r.ns).at(-1) : null) || rows[0], first = x => Object.entries(idx?.firsts || {}).filter(([id, f]) => id !== String(x.r.id) && f[x.b.id] && num(f[x.b.id][0]) < num(entry.match_id)).length;
  const medal = x => `${who.length > 1 ? `${wkName(x.r.id)}: ` : ""}**${x.b.name}** (${medalText(x.b)}). ${NTH[first(x)] || "Another"} of us to get it.`, rest = got.filter(x => !big.includes(x)), more = [...new Set(rest.map(x => x.r.id))].map(id => `${wkName(id)} got ${joinNames(rest.filter(x => x.r.id === id).map(x => `${x.b.name} (${medalText(x.b)})`))}`);
  const won = entry.rows.filter(r => r.won === 1 && !r.ns).length, lost = entry.rows.filter(r => r.won !== 1 && !r.ns).length, how = !won && !lost ? ["Not scored", "#6A5E4C"] : won && lost ? ["Us against us", "#D4A62A"] : won ? ["Won", "#2F6B3F"] : ["Lost", "#9A2B22"], tg = squadTogether(entry), n = big.length, count = ["", "a", "two", "three", "four", "five", "six"][n] || n;
  return { v: { player: joinNames((who.length ? who : [focus.id]).map(wkName)), hero: heroName(focus.hero_id), kda: `${num(focus.k)}/${num(focus.d)}/${num(focus.a)}`, rating: focus.rating != null ? wirePct(focus.rating) : "", grade: focus.rating != null ? gradeFor(num(focus.rating)).grade : "", result: wireResult(focus), length: fmtTime(num(entry.dur_s)), match: String(entry.match_id),
      lines: rows.map(wireLine).join("\n"), others: rows.filter(r => r !== focus).map(wireLine).join("\n"), players: won && lost ? tg.short : joinNames(tg.names), outcome: how[0], what: n ? `${count} ${kind} medal${n > 1 ? "s" : ""}` : "", medal: joinNames(big.map(x => x.b.name)), medals: [...big.map(medal), ...(more.length ? [`${big.length ? "Also new" : "New medals"}: ${more.join("; ")}.`] : [])].join("\n") },
    url: `${SITE_ORIGIN}/match/${entry.match_id}/${encodeURIComponent(wkName(focus.id).toLowerCase())}`, pic: [gameImageUrls(entry.match_id, focus.id, origin).image], c: kind === "game" ? how[1] : "", at: entry.start || undefined, who: (kind === "game" ? entry.rows.map(r => r.id) : who.length ? who : [focus.id]).map(id => SQUAD_DISCORD_IDS[id]).filter(Boolean) };
}
// new squad games, oldest first, three at most each time: the rest go out with the next run
async function newsGames(env, idx) {
  const B = await siteBook(env), now = Date.now() / 1000, on = k => newsSince(B, k); if (!idx || !NEWS_GAMES.some(on)) return;
  const L = [...(idx.recent || [])].filter(e => e.start && !e.off).sort((a, b) => a.match_id - b.match_id).map(e => ({ e, end: e.start + num(e.dur_s) })).filter(x => x.end > now - NEWS_OLD).map(x => ({ ...x, key: `game:${x.e.match_id}`, kind: gameNews(x.e).find(k => on(k) && x.end > on(k)) })).filter(x => x.kind); if (!L.length) return;
  const { keys = [] } = await wireAsk(env, { a: "fresh", keys: L.map(x => x.key) }); for (const x of L.filter(x => keys.includes(x.key)).slice(0, 3)) { const r = await wireAsk(env, { a: "send", kind: x.kind, key: x.key, x: wireGame(x.e, idx, x.kind) }); if (r.error) { log("NEWS", `${x.key}: ${r.error}`); if (r.later) break; } }
}

// ---- a rank ----
function wireRank(id, prev, curr, idx, origin = PUBLIC_ORIGIN) {
  const up = curr.rank > prev.rank || (curr.rank === prev.rank && curr.subrank > prev.subrank);
  return { v: { player: wkName(id), moved: !num(prev.rank) ? "got placed at" : up ? "climbed to" : "fell to", rank: curr.rank_name, before: prev.rank_name, points: curr.rank_points != null ? num(curr.rank_points).toLocaleString("en-US") : "" },
    url: `${SITE_ORIGIN}/boards/rank`, pic: [posterImageUrl(origin, "type=leaderboard_svg&board=rank", picStamp(idx), { bucketMs: 1800000 })], thumb: rankPicture(curr.rank), c: up ? "#2F6B3F" : "#9A2B22", at: Math.floor(num(curr.ts) / 1000), who: [SQUAD_DISCORD_IDS[id]].filter(Boolean) };
}
// our own copy of the badge (deadlock.wiki doesn't show its pictures anywhere else); the lowest one we don't have comes through the picture service
const rankPicture = r => RANK_NAMES[r] ? RANK_NAMES[r] === "Initiate" ? `https://wsrv.nl/?url=${encodeURIComponent(RANK_BADGE_IMAGES[r])}&w=120&output=png` : `${BASE_URL}${RANK_NAMES[r]}.png` : undefined;
const rankMoved = (a, b) => !!a && !!b && num(b.rank) > 0 && (a.rank !== b.rank || a.subrank !== b.subrank);       // (a season that starts over takes everybody's rank away: that's no news)
async function newsRank(env, id, history, idx) {
  const on = newsSince(await siteBook(env), "rank"), [prev, curr] = (Array.isArray(history) ? history : []).slice(-2); if (!on || !rankMoved(prev, curr) || curr.ts / 1000 < Math.max(on, Date.now() / 1000 - NEWS_OLD)) return;
  const r = await wireAsk(env, { a: "send", kind: "rank", key: `rank:${id}:${curr.ts}`, x: wireRank(id, prev, curr, idx) }); if (r.error) log("NEWS", `rank ${id}: ${r.error}`);
}

// Every line of the report without its little pictures, and with commas instead of dots: that's how the messages are written
const wireWords = s => String(s ?? "").replace(/<a?:\w+:\d+> ?/g, "").replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\uFE0F\u200D]+ ?/gu, "").replace(/\*\* — /g, "**: ").replace(/ — /g, ", ").replace(/ · /g, ", ").replace(/ - /g, ", ").replace(/^-# /gm, "").replace(/[ \t]+$/gm, "");
function wireWeekly(rep, origin = PUBLIC_ORIGIN, stamp = 0) {
  const T = rep.summary || {}, line = a => a ? `${wireWords(a.line)}.`.replace(/([.!?])\.$/, "$1") : "", imgs = weeklyImageUrls(rep.week, origin, stamp);
  return { v: { week: wireWeek(rep.start, rep.end - 1), games: String(num(T.games)), won: String(num(T.wins)), lost: String(num(T.losses)), hours: String(Math.round(num(T.secs) / 3600)), best: line(rep.awards?.[0]), worst: line(rep.funny_awards?.[0]), awards: (rep.awards || []).map(line).join("\n"), shame: (rep.funny_awards || []).map(line).join("\n"), squad: wireWords(rep.players_text) },
    url: `${SITE_ORIGIN}/weekly${rep.week === "current" ? "/current" : ""}`, pic: [imgs.report, imgs.funny], at: rep.end };
}

// ?type=game_posts                 which message each of the last games is good for, and which of them are switched on. Nothing is sent from here
// ?type=game_posts&preview=<id>    the message a game would get, as Discord gets it (or &preview=latest)
async function handleGamePosts(url, env, ctx, headers) {
  const [idx, B] = await Promise.all([medalIndex(env, ctx, 0), siteBook(env)]), recent = [...(idx?.recent || [])].sort((a, b) => b.match_id - a.match_id), pv = url.searchParams.get("preview"), out = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...headers, "Cache-Control": "no-store" } });
  if (pv) { const e = pv === "latest" ? recent[0] : recent.find(x => String(x.match_id) === pv); if (!e) return out({ error: `Match ${pv} isn't in the recent games list (it keeps the last 25 squad games).` }, 404); const kind = gameNews(e)[0]; return out({ kind, ...wirePost(kind, B.posts?.[kind], wireGame(e, idx, kind)) }); }
  return out({ sending: !!B.hooked, switched_on: Object.keys(WIRE).filter(k => newsSince(B, k)), rules: `One message a game, the first of these that's switched on in the office and fits: a legendary medal, a rare medal, a rating of ${houseRule("s_tier")}% or more, a rating of ${houseRule("low_tier")}% or less, any other game. Looked at every ten minutes.`,
    recent_games: recent.slice(0, 10).map(e => ({ match_id: e.match_id, when: e.start ? new Date(e.start * 1000).toUTCString() : null, players: e.rows.map(r => `${wkName(r.id)} ${wirePct(num(r.rating))}`).join(", "), together: squadTogether(e).short, good_for: gameNews(e)[0], would_send: gameNews(e).find(k => newsSince(B, k)) || null })) });
}


// ============================================================
// POSTERS: player card + leaderboard images (Fairfax ledger style)
// ============================================================
// Every poster uses the match image's canvas (2356 x 1208 units, rendered at
// 2400 x 1231 px), so all bot images are the same size and shape in Discord.
//   ?type=player_card&player=teacup         -> image (redirect to the rendered JPG)
//   ?type=leaderboard_image&board=squad     -> image; board = any type in POSTER_BOARDS
//   ..._svg variants return the raw SVG.
const PW = 2400, PH = 1200, PM = 64; // renders at exactly 2400 x 1200 (same 2:1 shape as the match image)
const PLACE = {
  1: { c: "#D4A62A", lt: "#FFE7A0", dk: "#7A5512", name: "1st" },
  2: { c: "#A9B3BE", lt: "#E6ECF2", dk: "#4D5865", name: "2nd" },
  3: { c: "#B8733A", lt: "#F0C9A0", dk: "#5E3415", name: "3rd" }
};

function posterKit() {
  const K = {
    leather: "#2A1C13", paper: "#E6D8BD", paper2: "#DCCBAB", paper3: "#EFE4CF", card: "#F3EAD6", rule: "#9C8763",
    ink: "#1C140D", muted: "#3A2E21", faint: "#5E4F3B", brass: "#B08A3E", brassLt: "#D9B866",
    win: "#2F6B3F", loss: "#9A2B22", oxblood: "#7A1F14", white: "#FFFDF7", gold: "#D4A62A"
  };
  const SERIF = "DejaVu Serif, Georgia, serif", SANS = "DejaVu Sans, Arial, sans-serif", MONO = "DejaVu Sans Mono, monospace";
  let defs = "", n = 0;
  const uid = p => `${p}${n++}`;
  const T = (x, y, txt, op = {}) => `<text x="${x}" y="${y}"${op.anchor ? ` text-anchor="${op.anchor}"` : ""} fill="${op.fill ?? K.ink}" font-size="${op.size ?? 24}" font-weight="${op.weight ?? "bold"}" font-family="${op.font ?? SANS}"${op.italic ? ` font-style="italic"` : ""}${op.ls ? ` letter-spacing="${op.ls}"` : ""}${op.op != null ? ` opacity="${op.op}"` : ""}${op.extra ?? ""}>${escapeXml(txt)}</text>`;
  const cut = (s, m) => { const t = String(s ?? ""); return t.length > m ? t.slice(0, m - 1) + "…" : t; };
  const clipRect = (x, y, w, h, r = 0) => { const id = uid("pc"); defs += `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath>`; return id; };
  const clipCircle = (cx, cy, r) => { const id = uid("pc"); defs += `<clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`; return id; };
  const initials = s => String(s ?? "?").split(/\s+/).map(w => w[0]).join("").slice(0, 2).toUpperCase();
  // A picture used several times (the same hero 10 times on a history page) is stored once in <defs>
  // and drawn with <use>: a much smaller file, so the image service downloads and draws it faster.
  // Needs the picture's own size, read from the PNG header; anything else is embedded as before.
  const imgRefs = new Map();
  const pngSize = uri => {
    if (!uri || !uri.startsWith("data:image/png;base64,")) return null;
    try { const b = atob(uri.slice(22, 22 + 32)); const u32 = o => ((b.charCodeAt(o) << 24) | (b.charCodeAt(o + 1) << 16) | (b.charCodeAt(o + 2) << 8) | b.charCodeAt(o + 3)) >>> 0;
      const w = u32(16), h = u32(20); return w > 0 && h > 0 && w < 10000 && h < 10000 ? { w, h } : null; } catch (e) { return null; }
  };
  const placeImage = (uri, x, y, w, h, align, clipId) => {
    const d = pngSize(uri);
    if (!d) return `<image href="${uri}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="${align}" clip-path="url(#${clipId})"/>`;
    let id = imgRefs.get(uri);
    if (!id) { id = uid("im"); imgRefs.set(uri, id); defs += `<image id="${id}" width="${d.w}" height="${d.h}" href="${uri}"/>`; }
    return `<g clip-path="url(#${clipId})"><svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 ${d.w} ${d.h}" preserveAspectRatio="${align}"><use href="#${id}"/></svg></g>`;
  };
  const pic = (uri, name, x, y, w, h, r = 6, align = "xMidYMin slice") => {
    const id = clipRect(x, y, w, h, r);
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${K.paper2}"/>`
      + (uri ? placeImage(uri, x, y, w, h, align, id)
        : T(x + w / 2, y + h / 2 + w / 8, initials(name), { anchor: "middle", size: Math.round(w / 3), font: SERIF, fill: K.faint }));
  };
  const patterns = new Map();
  const avatar = (uri, name, cx, cy, r, ring = K.brass) => {
    let pid = uri ? patterns.get(uri) : null;
    if (uri && !pid) {
      pid = uid("pp"); patterns.set(uri, pid);
      defs += `<pattern id="${pid}" patternContentUnits="objectBoundingBox" width="1" height="1"><image href="${uri}" x="0" y="0" width="1" height="1" preserveAspectRatio="xMidYMin slice"/></pattern>`;
    }
    return `<circle cx="${cx}" cy="${cy}" r="${r + 4}" fill="${ring}"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${K.paper2}"/>`
      + (uri ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${pid})"/>`
        : T(cx, cy + r / 3, initials(name), { anchor: "middle", size: Math.round(r * 0.9), font: SERIF, fill: K.faint }));
  };
  const seal = (cx, cy, r, fill, rim = K.ink) => {
    const p = [];
    for (let i = 0; i < 40; i++) { const a = (Math.PI * i) / 20, rr = i % 2 ? r * 0.9 : r; p.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`); }
    return `<polygon points="${p.join(" ")}" fill="${fill}" stroke="${rim}" stroke-width="2" stroke-opacity="0.55"/><circle cx="${cx}" cy="${cy}" r="${r * 0.72}" fill="none" stroke="#FFFFFF" stroke-opacity="0.5" stroke-width="1.6"/>`;
  };
  // a warm glow behind portraits (a radial gradient: the sunburst polygons were too slow to render)
  const rays = (x, y, w, h, color, op = 0.22, cx = x + w / 2, cy = y + h * 1.05) => {
    const id = uid("pg");
    defs += `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${cy}" r="${Math.max(w, h) * 0.9}"><stop offset="0" stop-color="${color}" stop-opacity="${Math.min(1, op * 3)}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>`;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="url(#${id})"/>`;
  };
  // the match image's hero-art backdrop: a colour wash fading to leather, with art-deco rays rising from the bottom
  const sunburst = (x, y, w, h, top, r = 6) => {
    const id = clipRect(x, y, w, h, r), gid = uid("sb");
    defs += `<linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}" stop-opacity="0.9"/><stop offset="1" stop-color="${K.leather}"/></linearGradient>`;
    const ox = x + w / 2, oy = y + h + h * 0.12, L = Math.hypot(w, h) * 1.15;
    let rr = "";
    for (let i = 0; i < 18; i++) {
      const a0 = Math.PI + (i / 18) * Math.PI, a1 = a0 + Math.PI / 36;
      rr += `<polygon points="${ox.toFixed(1)},${oy.toFixed(1)} ${(ox + L * Math.cos(a0)).toFixed(1)},${(oy + L * Math.sin(a0)).toFixed(1)} ${(ox + L * Math.cos(a1)).toFixed(1)},${(oy + L * Math.sin(a1)).toFixed(1)}"/>`;
    }
    return `<g clip-path="url(#${id})"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${gid})"/><g fill="${K.brassLt}" opacity="0.2">${rr}</g></g>`;
  };
  // the whole photo, bottom-aligned (no cropping), over whatever backdrop is behind it
  // the photo fills its frame edge to edge (so the art's own edges never show), anchored to the top so heads are never cut
  const photo = (uri, name, x, y, w, h, r = 6) => {
    if (!uri) return T(x + w / 2, y + h / 2 + w / 8, initials(name), { anchor: "middle", size: Math.round(w / 3), font: SERIF, fill: K.white, op: 0.8 });
    const id = clipRect(x, y, w, h, r);
    return placeImage(uri, x, y, w, h, "xMidYMin slice", id);
  };
  const bar = (x, y, w, h, pct, color, back = K.rule) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${back}" opacity="0.35"/>`
    + (pct > 0 ? `<rect x="${x}" y="${y}" width="${Math.max(h, w * Math.min(1, pct))}" height="${h}" rx="${h / 2}" fill="${color}"/>` : "");
  // Badges 2.0 tags (same look as the match image; Legendary burns)
  let legDefs = false;
  const legendFire = (x, y, w, h, seedStr) => {
    if (!legDefs) {
      legDefs = true;
      defs += `<linearGradient id="legFlame" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#FFF6C2"/><stop offset="0.3" stop-color="#FFC233"/><stop offset="0.68" stop-color="#F2601C"/><stop offset="1" stop-color="#B0200E" stop-opacity="0"/></linearGradient>`
        + `<linearGradient id="legCore" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#FFFFFF"/><stop offset="0.5" stop-color="#FFE68A"/><stop offset="1" stop-color="#FFB627" stop-opacity="0"/></linearGradient>`
        + `<linearGradient id="legGold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE899"/><stop offset="0.45" stop-color="#F0B53A"/><stop offset="1" stop-color="#B0661A"/></linearGradient>`
        + `<filter id="legGlow" x="-40%" y="-120%" width="180%" height="340%"><feGaussianBlur stdDeviation="7"/></filter>`;
    }
    let seed = [...seedStr].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 233280, 7);
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    let s = `<rect x="${x - 4}" y="${y - h * 0.15}" width="${w + 8}" height="${h * 1.15}" rx="${h * 0.6}" fill="#FF7A18" opacity="0.7" filter="url(#legGlow)"/>`;
    const base = y + h * 0.5, nn = Math.max(4, Math.round(w / (h * 0.45)));
    const tongue = (fx, fh, fw, lean, fill, op) => `<path d="M${(fx - fw).toFixed(1)},${base} Q${(fx - fw * 0.35 + lean * 0.4).toFixed(1)},${(y - fh * 0.35).toFixed(1)} ${(fx + lean).toFixed(1)},${(y - fh).toFixed(1)} Q${(fx + fw * 0.45).toFixed(1)},${(y - fh * 0.3).toFixed(1)} ${(fx + fw).toFixed(1)},${base} Z" fill="${fill}" opacity="${op}"/>`;
    for (let i = 0; i < nn; i++) {
      const t = (i + 0.5) / nn, mid = 1 - Math.abs(t - 0.5) * 1.2;
      s += tongue(x + h * 0.3 + t * (w - h * 0.6) + (rnd() - 0.5) * h * 0.2, h * (0.35 + 0.45 * mid + rnd() * 0.3), h * (0.3 + rnd() * 0.12), (rnd() - 0.5) * h * 0.4, "url(#legFlame)", (0.8 + rnd() * 0.2).toFixed(2));
    }
    s += tongue(x + h * 0.25, h * 0.55, h * 0.3, -h * 0.35, "url(#legFlame)", 0.9) + tongue(x + w - h * 0.25, h * 0.55, h * 0.3, h * 0.35, "url(#legFlame)", 0.9);
    for (let i = 0; i < Math.max(2, Math.round(nn * 0.6)); i++) s += tongue(x + h * 0.5 + rnd() * (w - h), h * (0.25 + rnd() * 0.3), h * 0.16, (rnd() - 0.5) * h * 0.2, "url(#legCore)", (0.75 + rnd() * 0.25).toFixed(2));
    for (let i = 0; i < 6; i++) s += `<circle cx="${(x + h * 0.4 + rnd() * (w - h * 0.8)).toFixed(1)}" cy="${(y - h * (0.45 + rnd() * 0.45)).toFixed(1)}" r="${(0.9 + rnd() * 1.4).toFixed(2)}" fill="${rnd() > 0.5 ? "#FFE27A" : "#FF9A2E"}" opacity="${(0.6 + rnd() * 0.4).toFixed(2)}"/>`;
    return s;
  };
  let goldPlain = false;
  const badgeTag = (x, y, b, h, fs, maxW = 1e9, fire = true) => {
    // gold gradient for Legendary tags drawn without flames (tight rows)
    if (b.tier === "legendary" && !fire && !goldPlain) { goldPlain = true; defs += `<linearGradient id="legGoldPlain" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE899"/><stop offset="0.45" stop-color="#F0B53A"/><stop offset="1" stop-color="#B0661A"/></linearGradient>`; }
    const tagW = nm => Math.ceil(h * 0.95 + boldTextWidth(nm, fs) + h * 0.55);
    let name = b.name, w = tagW(name);
    while (w > maxW && name.length > 4) { name = name.slice(0, -2) + "…"; w = tagW(name); }
    const r = h / 2, gx = x + h * 0.5, gy = y + h / 2, g = h * 0.24, leg = b.tier === "legendary";
    return { w, s: (leg && fire ? legendFire(x, y, w, h, b.id || b.name) : "")
      + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${leg ? (fire ? "url(#legGold)" : "url(#legGoldPlain)") : b.color}"${leg ? ` stroke="#FFF3C4" stroke-width="2"` : ""}/>`
      + `<rect x="${x + 2}" y="${y + 2}" width="${w - 4}" height="${h * 0.42}" rx="${r - 2}" fill="#FFFFFF" opacity="${leg ? 0.28 : 0.16}"/>`
      + `<polygon points="${gx},${gy - g * 1.25} ${gx + g},${gy - g * 0.25} ${gx},${gy + g * 1.25} ${gx - g},${gy - g * 0.25}" fill="${leg ? "#FFFDF2" : "#FFFFFF"}" opacity="0.95"/>`
      + `<polygon points="${gx - g},${gy - g * 0.25} ${gx + g},${gy - g * 0.25} ${gx},${gy + g * 1.25}" fill="${leg ? "#E0571A" : b.color}" opacity="${leg ? 0.55 : 0.35}"/>`
      + T(x + h * 0.95, y + h / 2 + fs * 0.36, name, { size: fs, fill: leg ? "#2A1505" : (b.text || "#FFFFFF") }) };
  };
  const fan = (cx, cy, rot) => {
    let f = `<g transform="translate(${cx},${cy}) rotate(${rot})">`;
    for (let r = 22; r <= 46; r += 12) f += `<path d="M${r},0 A${r},${r} 0 0,1 0,${r}" fill="none" stroke="${K.brass}" stroke-width="2"/>`;
    for (let i = 0; i <= 4; i++) { const a = (i / 4) * Math.PI / 2; f += `<line x1="0" y1="0" x2="${(56 * Math.cos(a)).toFixed(1)}" y2="${(56 * Math.sin(a)).toFixed(1)}" stroke="${K.brass}" stroke-width="1.4"/>`; }
    return f + `</g>`;
  };
  // header: house name, big title, italic subtitle, right-hand meta, double rule
  const header = (title, subtitle, meta) => {
    const y = 120;
    // title sized to the room between the house name and the date; subtitle sits centred under it
    const tSize = Math.min(64, Math.floor(1060 / Math.max(1, title.length * 0.8)));
    return T(PM + 6, 92, "FAIRFAX INDUSTRIES", { font: SERIF, size: 30, ls: 7 })
      + T(PM + 6, 128, "Squad ledger", { font: SERIF, italic: true, weight: "normal", size: 24, fill: K.muted })
      + T(PW / 2, 96, title, { anchor: "middle", font: SERIF, size: tSize, ls: 5 })
      + T(PW / 2, 136, cut(subtitle, 70), { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 26, fill: K.muted })
      + T(PW - PM - 6, 92, meta[0] || "", { anchor: "end", font: MONO, size: 24, fill: K.muted })
      + T(PW - PM - 6, 128, meta[1] || "", { anchor: "end", font: MONO, size: 22, weight: "normal", fill: K.faint })
      + `<line x1="${PM}" y1="${y + 30}" x2="${PW - PM}" y2="${y + 30}" stroke="${K.ink}" stroke-width="3"/><line x1="${PM}" y1="${y + 37}" x2="${PW - PM}" y2="${y + 37}" stroke="${K.brass}" stroke-width="1.6"/>`;
  };
  const finish = (body) => {
    defs += `<pattern id="pgrain" width="18" height="18" patternUnits="userSpaceOnUse"><rect width="18" height="18" fill="${K.paper}"/><circle cx="4" cy="4" r="1" fill="#CDBB98" opacity="0.55"/><circle cx="13" cy="12" r="0.8" fill="#F3EAD7" opacity="0.7"/></pattern>`;
    const frame = `<rect width="${PW}" height="${PH}" fill="${K.leather}"/><rect x="14" y="14" width="${PW - 28}" height="${PH - 28}" fill="url(#pgrain)"/>`
      + `<rect x="22" y="22" width="${PW - 44}" height="${PH - 44}" fill="none" stroke="${K.brass}" stroke-width="3"/><rect x="29" y="29" width="${PW - 58}" height="${PH - 58}" fill="none" stroke="${K.brass}" stroke-width="1.2"/>`
      + fan(29, 29, 0) + fan(PW - 29, 29, 90) + fan(PW - 29, PH - 29, 180) + fan(29, PH - 29, 270);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PW} ${PH}" width="${PW}" height="${PH}" shape-rendering="geometricPrecision" text-rendering="geometricPrecision" image-rendering="optimizeQuality"><defs>${defs}</defs>${frame}${body}</svg>`;
  };
  // the whole bust, bottom-aligned and never cropped, over whatever backdrop is behind it
  const bust = (uri, x, y, w, h, r = 6) => { if (!uri) return ""; const id = clipRect(x, y, w, h, r); return placeImage(uri, x, y, w, h, "xMidYMax meet", id); };
  return { K, SERIF, SANS, MONO, T, cut, clipRect, pic, photo, bust, sunburst, avatar, seal, rays, bar, badgeTag, header, finish, uid, addDefs: d => { defs += d; } };
}

const fmtNum = v => v == null ? "—" : Math.abs(v) >= 100000 ? `${(v / 1000).toFixed(0)}k` : Math.abs(v) >= 10000 ? `${(v / 1000).toFixed(1)}k` : Math.round(v).toLocaleString("en-US");
const posterDate = () => new Date().toUTCString().slice(5, 16);

// Fetch portraits / rank badges as data URIs (cached in the image pack).
// Every picture an image uses is also saved in its OWN KV slot ("img:v1:<width>:<url>"), written once
// and kept 30 days. The shared image pack only holds the last 160 pictures (match images fill it with
// item icons), so without this a history page often had to download up to 10 hero portraits before it
// could be drawn - slow enough that Discord gave up and showed an empty embed.
async function stableImage(env, url, w) {
  if (!url) return null;
  const key = `img:v1:${w}:${url}`.slice(0, 500);
  const mem = memoryCache.get(key);
  if (mem) return mem;
  const kv = env?.DEADLOCK_KV || env?.KV;
  if (kv) { try { const v = await kv.get(key); if (v) { memoryCache.set(key, v); return v; } } catch (e) {} }
  const d = await fetchImageAsDataUri(url, 60, w);
  if (d) {
    memoryCache.set(key, d);
    if (kv) { try { await kv.put(key, d, { expirationTtl: 30 * 86400 }); } catch (e) {} }
  }
  return d;
}

// Cron: fill those slots ahead of time - every hero portrait (as used on history pages and cards) and
// every squad photo - a few per run, until all are saved.
async function prefillImageSlots(env) {
  const kv = env?.DEADLOCK_KV || env?.KV;
  if (!kv) return;
  try { if (await kv.get("img:v1:prefill_done") === CONFIG.CACHE_VERSION) return; } catch (e) { return; }
  const jobs = [];
  for (const id of Object.keys(HERO_DICTIONARY)) { const u = heroArt(id, "card"); if (u) jobs.push([u, 128]); }
  for (const id of squadIds) if (SQUAD_PHOTOS[id]) for (const w of [384, 512, 640]) jobs.push([SQUAD_PHOTOS[id], w]);
  await loadPersistentImgPack(env);
  let fetched = 0, missing = 0;
  for (const [u, w] of jobs) {
    const key = `img:v1:${w}:${u}`.slice(0, 500);
    if (memoryCache.get(key)) continue;
    let have = null; try { have = await kv.get(key); } catch (e) {}
    if (have) { memoryCache.set(key, have); continue; }
    if (fetched >= 6) { missing++; continue; }
    fetched++;
    if (!(await stableImage(env, u, w))) missing++;
  }
  if (!missing) { try { await kv.put("img:v1:prefill_done", CONFIG.CACHE_VERSION); } catch (e) {} }
}

async function posterImages(env, urls) {
  await loadPersistentImgPack(env);
  const out = {};
  await runWithConcurrency(Object.entries(urls).filter(([, u]) => u).map(([k, u]) => async () => {
    out[k] = await stableImage(env, u.url || u, u.w || 256);
  }), 6);
  try { await savePersistentImgPack(env); } catch (e) {}
  return out;
}

// ------------------------------------------------------------
// Five dossier cards in a row: the shared layout for every per-player board.
// rows: [{ account_id, name, label, value, valueSize?, pct, chips:[[label,value]], foot, valueColor? , badge?(rank img key) }]
// ------------------------------------------------------------
function posterFiveCards(kit, imgs, rows, opts = {}) {
  const { K, T, cut, photo, sunburst, seal, bar, SERIF } = kit;
  const n = Math.max(1, rows.length);
  const gap = 34, top = 236, bottom = PH - 70;
  const cw = (PW - 2 * PM - gap * (n - 1)) / n, chBase = bottom - top;
  let s = "";
  rows.forEach((r, i) => {
    const place = i + 1, P = PLACE[place];
    const lift = place === 1 ? 18 : 0;
    const x = PM + i * (cw + gap), y = top - lift, ch = chBase + lift;
    const rim = P ? P.c : K.rule;
    // card + shadow
    s += `<rect x="${x + 6}" y="${y + 8}" width="${cw}" height="${ch}" rx="10" fill="#3B2A1A" opacity="0.28"/>`
      + `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="10" fill="${K.card}" stroke="${rim}" stroke-width="${P ? 5 : 2}"/>`
      + `<rect x="${x + 9}" y="${y + 9}" width="${cw - 18}" height="${ch - 18}" rx="6" fill="none" stroke="${P ? P.lt : K.brassLt}" stroke-width="1.2" opacity="0.9"/>`;
    // portrait: the match image's sunburst behind the whole (uncropped) photo
    const px = x + 22, py = y + 22, pw = cw - 44, ph = Math.round(ch * 0.45);
    s += sunburst(px, py, pw, ph, P ? P.c : "#8A6A3E")
      + photo(imgs[`p:${r.account_id}`], r.name, px + 6, py + 6, pw - 12, ph - 12, 4)
      + `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="6" fill="none" stroke="${rim}" stroke-width="${P ? 4 : 2}"/>`
      + `<rect x="${px + 6}" y="${py + 6}" width="${pw - 12}" height="${ph - 12}" rx="4" fill="none" stroke="${P ? P.lt : K.brassLt}" stroke-width="1" opacity="0.7"/>`;
    // rank badge on the portrait's corner
    if (r.badge && imgs[r.badge]) s += `<circle cx="${px + pw - 52}" cy="${py + ph - 52}" r="46" fill="#1C140D" opacity="0.72"/><image href="${imgs[r.badge]}" x="${px + pw - 96}" y="${py + ph - 96}" width="88" height="88" preserveAspectRatio="xMidYMid meet"/>`;
    // place seal
    s += seal(x + 58, y + 58, 44, P ? P.c : "#3B2A1A", P ? P.dk : K.ink) + T(x + 58, y + 74, String(place), { anchor: "middle", font: SERIF, size: 46, fill: P && place !== 1 ? "#1C140D" : P ? "#2A1505" : K.white });
    if (place === 1) s += T(x + cw / 2, y + 4, "★", { anchor: "middle", size: 34, fill: P.c, extra: ` stroke="${P.dk}" stroke-width="1.5"` });
    // name
    let ny = py + ph + 56;
    s += T(x + cw / 2, ny, cut(r.name, 14), { anchor: "middle", font: SERIF, size: 46 });
    // label + value (optionally on a gold stamp)
    ny += 42;
    s += T(x + cw / 2, ny, String(r.label || "").toUpperCase(), { anchor: "middle", size: 21, ls: 3, fill: K.faint });
    const vSize = r.valueSize ?? 82;
    ny += vSize * 0.95 + (r.stamp ? 18 : 4);
    if (r.stamp) {
      // a rubber stamp behind the number: tinted plate, thick rim, dashed inner rim, slightly tilted
      const sc = P ? P.c : "#C8A24A", sw = String(r.value).length * vSize * 0.62 + 70, sh = vSize * 1.08;
      const sx = x + cw / 2 - sw / 2, sy = ny - vSize * 0.86;
      s += `<g transform="rotate(-3 ${x + cw / 2} ${sy + sh / 2})">`
        + `<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="10" fill="${sc}" opacity="0.2"/>`
        + `<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="10" fill="none" stroke="${sc}" stroke-width="4.5" opacity="0.85"/>`
        + `<rect x="${sx + 8}" y="${sy + 8}" width="${sw - 16}" height="${sh - 16}" rx="6" fill="none" stroke="${sc}" stroke-width="1.6" stroke-dasharray="4 5" opacity="0.9"/></g>`;
    }
    s += T(x + cw / 2, ny, r.value, { anchor: "middle", font: r.valueFont ?? MONO_FONT, size: vSize, fill: r.valueColor ?? (P ? P.dk : K.ink) });
    // bar against the leader
    ny += r.stamp ? 40 : 26;
    if (r.pct != null) s += bar(x + 40, ny, cw - 80, 14, r.pct, P ? P.c : K.brass);
    const chipTop = ny + (r.pct != null ? 66 : 48);
    if (r.seals) {
      // coloured stamps (badge tiers): number in the seal, "of N" and the name underneath
      const m = r.seals.length, step = (cw - 40) / m, rr = Math.min(46, step / 2 - 4);
      r.seals.forEach((z, k) => {
        const cx = x + 20 + step * (k + 0.5), cy = chipTop + 14;
        s += seal(cx, cy, rr, z.color, "#1C140D")
          + T(cx, cy + rr * 0.36, z.value, { anchor: "middle", font: SERIF, size: Math.round(rr * 0.95), fill: z.dark ? "#2A1505" : "#FFFFFF" })
          + T(cx, cy + rr + 32, z.sub, { anchor: "middle", font: MONO_FONT, size: 22, fill: K.muted });
      });
    } else {
      // chips: label / value pairs, two per line, spread over the space left above the footer
      const chips = (r.chips || []).slice(0, 4), lines = Math.ceil(chips.length / 2) || 1;
      const chipStep = Math.max(78, Math.min(100, (y + ch - (r.tag ? (r.foot ? 130 : 96) : 70) - chipTop) / lines));
      chips.forEach(([lab, val], k) => {
        const cx = x + 40 + (k % 2) * ((cw - 80) / 2), cy = chipTop + Math.floor(k / 2) * chipStep;
        s += `<line x1="${cx}" y1="${cy - 26}" x2="${cx + (cw - 80) / 2 - 20}" y2="${cy - 26}" stroke="${K.rule}" stroke-width="1" opacity="0.6"/>`
          + T(cx, cy, String(lab).toUpperCase(), { size: 18, ls: 1.5, fill: K.faint })
          + T(cx, cy + 40, String(val), { font: MONO_FONT, size: Math.max(20, Math.min(36, Math.floor(((cw - 80) / 2 - 16) / (String(val).length * 0.61)))), fill: K.ink });
      });
    }
    // a clear dark tag (e.g. the match id) above the footer
    if (r.tag) {
      const tw = Math.min(cw - 50, r.tag.length * 17 + 40), ty = y + ch - (r.foot ? 104 : 74);
      s += `<rect x="${x + (cw - tw) / 2}" y="${ty}" width="${tw}" height="42" rx="6" fill="${r.tagColor || K.ink}" stroke="${K.brass}" stroke-width="1.5"/>`
        + T(x + cw / 2, ty + 30, r.tag, { anchor: "middle", font: MONO_FONT, size: 26, fill: K.brassLt });
    }
    if (r.foot) s += T(x + cw / 2, y + ch - 30, cut(r.foot, Math.floor(cw / 13.5)), { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 22, fill: K.muted });
  });
  return s;
}
const MONO_FONT = "DejaVu Sans Mono, monospace";

// ------------------------------------------------------------
// Ranked list (lineups / hero pairs): two columns of five rows.
// rows: [{ avatars:[imgKey], names, title, sub, pct, big, small }]
// ------------------------------------------------------------
function posterTableRows(kit, imgs, rows, emptyText) {
  const { K, T, cut, avatar, seal, bar, SERIF, uid, addDefs } = kit;
  if (!rows.length) return T(PW / 2, PH / 2, emptyText, { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 40, fill: K.muted });
  let s = "";
  const list = rows.slice(0, 10), perCol = Math.max(1, Math.ceil(list.length / 2));
  const avail = PH - 70 - 236, colW = (PW - 2 * PM - 40) / 2, rowH = Math.min(250, (avail - 8 * (perCol - 1)) / perCol);
  const top = 236 + Math.max(0, (avail - perCol * (rowH + 8) + 8) / 2);
  list.forEach((r, i) => {
    const col = Math.floor(i / perCol), row = i % perCol, place = i + 1, P = PLACE[place];
    const x = PM + col * (colW + 40), y = top + row * (rowH + 8);
    // a colour sweep across the row, alternating left->right and right->left, light enough to read over
    const tint = P ? P.c : "#B08A3E", gid = uid("rg"), ltr = i % 2 === 0;
    addDefs(`<linearGradient id="${gid}" x1="${ltr ? 0 : 1}" y1="0" x2="${ltr ? 1 : 0}" y2="0"><stop offset="0" stop-color="${tint}" stop-opacity="${P ? 0.42 : 0.3}"/><stop offset="0.55" stop-color="${tint}" stop-opacity="0.08"/><stop offset="1" stop-color="${tint}" stop-opacity="0"/></linearGradient>`);
    const sx = ltr ? x : x + colW - 10;
    s += `<rect x="${x + 5}" y="${y + 6}" width="${colW}" height="${rowH}" rx="10" fill="#3B2A1A" opacity="0.22"/>`
      + `<rect x="${x}" y="${y}" width="${colW}" height="${rowH}" rx="10" fill="${K.card}"/>`
      + `<rect x="${x}" y="${y}" width="${colW}" height="${rowH}" rx="10" fill="url(#${gid})"/>`
      + `<rect x="${sx}" y="${y + 10}" width="10" height="${rowH - 20}" rx="3" fill="${tint}" opacity="${P ? 0.9 : 0.55}"/>`
      + `<rect x="${x}" y="${y}" width="${colW}" height="${rowH}" rx="10" fill="none" stroke="${P ? P.c : K.rule}" stroke-width="${P ? 4 : 1.6}"/>`
      + seal(x + 62, y + rowH / 2, 40, P ? P.c : "#3B2A1A", P ? P.dk : K.ink) + T(x + 62, y + rowH / 2 + 15, String(place), { anchor: "middle", font: SERIF, size: 40, fill: P ? "#1C140D" : K.white });
    // avatars, overlapping slightly
    const av = r.avatars.slice(0, 6), ar = Math.min(av.length > 4 ? 40 : 46, rowH * 0.27) * (rowH > 200 ? 1.35 : 1), step = ar * 2 + 16;
    av.forEach((k, j) => { s += avatar(imgs[k], r.names?.[j], x + 122 + ar + j * step, y + rowH * 0.4, ar, P ? P.c : K.brass); });
    s += T(x + 122, y + rowH - 24, cut(r.title, 46), { font: SERIF, size: 28 });
    // numbers on the right
    const rx = x + colW - 34;
    s += T(rx, y + rowH * 0.42 + 2, r.big, { anchor: "end", font: MONO_FONT, size: 64, fill: P ? P.dk : K.ink })
      + T(rx, y + rowH * 0.42 + 40, r.small, { anchor: "end", font: MONO_FONT, size: 26, weight: "normal", fill: K.muted })
      + bar(rx - 300, y + rowH - 42, 300, 14, r.pct ?? 0, P ? P.c : K.brass);
    if (r.sub) s += T(rx - 320, y + rowH - 26, cut(r.sub, 30), { anchor: "end", font: SERIF, italic: true, weight: "normal", size: 22, fill: K.muted });
  });
  return s;
}

// ------------------------------------------------------------
// Award wall (weekly moments): 3 x 3 grid of plaques.
// cells: [{ title, who:[account_id], name, big, detail }]
// ------------------------------------------------------------
function posterAwardWall(kit, imgs, cells, box = null) {
  const { K, T, cut, pic, rays, SERIF, avatar, sunburst, photo } = kit;
  let s = "";
  const gap = 28, cols = box?.cols ?? 3, rowsN = box?.rows ?? 3;
  const bx = box?.x ?? PM, top = box?.y ?? 236, bw = box?.w ?? PW - 2 * PM, bh = box?.h ?? PH - 70 - 236;
  const cw = (bw - gap * (cols - 1)) / cols, ch = (bh - gap * (rowsN - 1)) / rowsN;
  const sc = Math.min(1, ch / 279); // smaller cells: smaller type
  cells.slice(0, cols * rowsN).forEach((c, i) => {
    const x = bx + (i % cols) * (cw + gap), y = top + Math.floor(i / cols) * (ch + gap);
    const shame = !!c.shame;
    s += `<rect x="${x + 5}" y="${y + 6}" width="${cw}" height="${ch}" rx="10" fill="#3B2A1A" opacity="0.22"/>`
      + `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="10" fill="${K.card}" stroke="${shame ? K.loss : K.brass}" stroke-width="3"/>`;
    const pw = Math.round(ch * 0.74), ph = ch - 28;
    s += sunburst(x + 14, y + 14, pw, ph, shame ? "#B8382B" : "#C8A24A");
    const ids = c.who || [];
    if (ids.length <= 1) s += photo(imgs[`p:${ids[0]}`], c.name, x + 14, y + 14, pw, ph, 6);
    else {
      // a group: round portraits stacked down the frame
      const g = ids.slice(0, 3), r = Math.min(pw * 0.36, (ph - 20) / (g.length * 2) - 6);
      g.forEach((id, j) => { s += avatar(imgs[`p:${id}`], SQUAD_MAP[id], x + 14 + pw / 2 + (g.length === 3 ? (j % 2 ? 22 : -22) : 0), y + 14 + (ph / g.length) * (j + 0.5), r, shame ? "#C04A3A" : K.brassLt); });
    }
    const tx = x + 14 + pw + 26, tw = cw - pw - 54;
    const nm = c.name || "Nobody yet", nmSize = Math.round((nm.length > 14 ? 32 : 40) * sc);
    const tf = Math.round(22 * sc), th = Math.round(38 * sc);
    s += `<rect x="${tx}" y="${y + 24 * sc}" width="${Math.min(tw, Math.ceil(boldTextWidth(c.title.toUpperCase(), tf) + c.title.length * 2.5 * sc + 32 * sc))}" height="${th}" rx="4" fill="${shame ? K.loss : K.ink}"/>`
      + T(tx + 15 * sc, y + 51 * sc, c.title.toUpperCase(), { size: tf, ls: 2.5 * sc, fill: shame ? K.white : K.brassLt })
      + T(tx, y + 112 * sc, cut(nm, Math.floor(tw / (nmSize * 0.62))), { font: SERIF, size: nmSize })
      + T(tx, y + 186 * sc, cut(c.big ?? "—", 12), { font: MONO_FONT, size: Math.round(62 * sc), fill: shame ? K.loss : K.ink })
      + T(tx, y + ch - 26 * sc, cut(c.detail || "", Math.floor(tw / (11.5 * sc))), { font: SERIF, italic: true, weight: "normal", size: Math.round(22 * sc), fill: K.muted });
  });
  return s;
}

// ------------------------------------------------------------
// Which boards exist, and how each one becomes a poster
// ------------------------------------------------------------
const POSTER_BOARDS = {
  squad: "The squad",
  rank: "Rank standings", peak: "Season peak", movement: "Rank movement",
  stats: "Kill record", commends: "MVP awards", kill_record: "Most kills · one game",
  assist_record: "Most assists · one game", weekly_stats: "Last 7 days", weekly_recap: "Weekly recap",
  squad_carry: "Squad carry", badges: "Badge reputation", best_game: "Best game ever",
  lineup: "Best lineups", synergy: "Best hero pairs", weekly_moments: "Weekly moments",
  weekly_report: "The Fairfax Weekly", weekly_funny: "Hall of Fame & Shame"
};

const photoKey = id => `p:${id}`;
// win_rate leaves out games Valve didn't score, so it is the right number (wins / games played isn't)
const wr = m => m?.matches_played && m.win_rate != null ? `${Math.round(Number(m.win_rate))}%` : "—";
const pct = (v, max) => max > 0 && v > 0 ? v / max : 0;

async function buildPosterSvg(board, env, ctx, opts = {}) {
  const kit = posterKit();
  const { K } = kit;
  const want = {};
  for (const id of squadIds) want[photoKey(id)] = { url: SQUAD_PHOTOS[id], w: 384 };
  let title = (POSTER_BOARDS[board] || "Leaderboard").toUpperCase(), sub = "Squad ledger", body = "";
  const meta = [posterDate(), `${squadIds.length} operatives`];

  if (board === "weekly_report" || board === "weekly_funny") return buildWeeklyPosterSvg(board, kit, want, env, ctx, opts.week === "current" ? "current" : "last");

  if (board === "lineup" || board === "synergy") {
    const data = (await getCachedLeaderboard(board, env, ctx)) || [];
    if (board === "synergy") for (const e of data.slice(0, 10)) for (const p of e.players) want[`h:${p.hero_id}`] = { url: heroArt(p.hero_id, "card"), w: 256 };
    const imgs = await posterImages(env, want);
    const nameId = n => NICKNAME_TO_ACCOUNT_ID[n];
    const rows = data.slice(0, 10).map(e => board === "lineup"
      ? { avatars: e.members.map(m => photoKey(nameId(m))), names: e.members, title: e.members.join(" · "),
          big: `${e.win_rate}%`, small: `${e.wins}W – ${e.games - e.wins}L`, pct: e.win_rate / 100, sub: `${e.size}-stack` }
      : { avatars: e.players.map(p => `h:${p.hero_id}`), names: e.players.map(p => p.hero), title: e.players.map(p => `${p.nickname} (${p.hero})`).join(" + "),
          big: `${e.win_rate}%`, small: `${e.wins}W – ${e.games - e.wins}L`, pct: e.win_rate / 100 });
    title = board === "lineup" ? "BEST LINEUPS" : "BEST HERO PAIRS";
    sub = board === "lineup" ? "Squads of 3+ that queued together · by win rate" : "Two of you, one hero each · by win rate";
    body = posterTableRows(kit, imgs, rows, "Not enough games together yet.");
    return kit.finish(kit.header(title, sub, meta) + body);
  }

  if (board === "weekly_moments") {
    const m = (await getCachedLeaderboard("weekly_moments", env, ctx)) || {};
    const imgs = await posterImages(env, want);
    const id = nick => NICKNAME_TO_ACCOUNT_ID[nick];
    const cells = [
      { title: "Bloodbath", who: m.bloodbath ? [id(m.bloodbath.nickname)] : [], name: m.bloodbath?.nickname, big: m.bloodbath ? `${m.bloodbath.kills} K` : null, detail: m.bloodbath ? `most kills in one game · ${m.bloodbath.hero}` : "no games this week" },
      { title: "Marathon", who: (m.marathon?.nicknames || []).map(id), name: (m.marathon?.nicknames || []).join(" + "), big: m.marathon?.duration_formatted, detail: m.marathon ? `longest game · ${m.marathon.hero}` : "no games this week" },
      { title: "Speedrun", who: (m.speedrun?.nicknames || []).map(id), name: (m.speedrun?.nicknames || []).join(" + "), big: m.speedrun?.duration_formatted, detail: m.speedrun ? `fastest win · ${m.speedrun.hero}` : "no wins this week" },
      { title: "Power Duo", who: (m.power_duo?.pair || []).map(id), name: (m.power_duo?.pair || []).join(" + "), big: m.power_duo ? `${m.power_duo.wins_together} W` : null, detail: "most wins together" },
      { title: "One Trick", who: m.one_trick ? [id(m.one_trick.nickname)] : [], name: m.one_trick?.nickname, big: m.one_trick ? `${m.one_trick.games}×` : null, detail: m.one_trick ? `games on ${m.one_trick.hero}` : "" },
      { title: "Explorer", who: m.explorer ? [id(m.explorer.nickname)] : [], name: m.explorer?.nickname, big: m.explorer ? `${m.explorer.distinct_heroes}` : null, detail: "different heroes played" },
      { title: "Int of the week", shame: true, who: m.int_of_week ? [id(m.int_of_week.nickname)] : [], name: m.int_of_week?.nickname, big: m.int_of_week ? `${m.int_of_week.kills}/${m.int_of_week.deaths}/${m.int_of_week.assists}` : null, detail: m.int_of_week ? `worst KDA game · ${m.int_of_week.hero}` : "" },
      { title: "Coin Flip", who: m.coin_flip ? [id(m.coin_flip.nickname)] : [], name: m.coin_flip?.nickname, big: m.coin_flip ? `±${Math.round(Math.sqrt(m.coin_flip.variance))}` : null, detail: m.coin_flip ? `kills swing game to game · ${m.coin_flip.games_played} games` : "" },
      { title: "Stat Padder", shame: true, who: m.stat_padder ? [id(m.stat_padder.nickname)] : [], name: m.stat_padder?.nickname, big: m.stat_padder ? fmtNum(m.stat_padder.souls_per_kill) : null, detail: "souls per kill" }
    ];
    return kit.finish(kit.header("WEEKLY MOMENTS", "Since last Friday · the games worth remembering", meta) + posterAwardWall(kit, imgs, cells));
  }

  // ---------- per-player boards (five cards) ----------
  let rows = [];
  const rankLb = ["rank", "squad"].includes(board) ? ((await getCachedLeaderboard("rank", env, ctx)) || []) : [];
  if (board === "rank") {
    for (const r of rankLb) want[`r:${r.account_id}`] = { url: r.rank_image, w: 128 };
    sub = "Current rank · this season";
    const mv = await rankWeekDeltas(env, ctx);
    rows = rankLb.map(r => ({ account_id: r.account_id, name: r.nickname, label: "Current rank", value: r.rank_name || "Unranked", valueFont: SERIF_FONT, valueSize: 52,
      badge: `r:${r.account_id}`, chips: rankChips(r, mv).map(([k, v]) => [k, k === "Peak" ? cutStr(v, 13) : v]),
      foot: r.calibration_status && r.calibration_status !== "ranked" ? r.calibration_status : null }));
  } else if (board === "peak") {
    const d = (await getCachedLeaderboard("peak", env, ctx)) || [];
    for (const r of d) if (r.rank_image) want[`r:${r.account_id}`] = { url: r.rank_image, w: 128 };
    sub = "Highest rank reached this season";
    rows = d.map(r => ({ account_id: r.account_id, name: r.nickname, label: "Season peak", value: r.rank_name, valueFont: SERIF_FONT, valueSize: 52, badge: `r:${r.account_id}`,
      chips: [["Rank points", fmtNum(r.rank_points)], ["Reached", r.recorded_at ? new Date(r.recorded_at).toUTCString().slice(5, 11) : "—"]] }));
  } else if (board === "movement") {
    const d = (await getCachedLeaderboard("movement", env, ctx)) || [];
    const max = Math.max(...d.map(r => Math.abs(r.points_delta || 0)), 1);
    sub = "Rank points gained or lost · last 7 days";
    rows = d.map(r => ({ account_id: r.account_id, name: r.nickname, label: r.ranked_games == null ? "Rank points" : r.ranked_games ? `${r.ranked_games} ranked · ${r.ranked_wins ?? 0}–${r.ranked_games - (r.ranked_wins ?? 0)}` : "No ranked games", value: r.points_delta == null ? "—" : `${r.points_delta > 0 ? "+" : ""}${fmtNum(r.points_delta)}`,
      valueColor: r.points_delta > 0 ? K.win : r.points_delta < 0 ? K.loss : null, pct: Math.abs(r.points_delta || 0) / max,
      chips: [[r.placed_this_week ? "Placed at" : "From", cutStr(r.baseline_rank_name || "—", 13)], ["Now", cutStr(r.current_rank_name || "—", 13)]] }));
  } else if (board === "stats" || board === "commends") {
    const d = board === "stats" ? await statsBoardInOrder(env, ctx) : (await getCachedLeaderboard(board, env, ctx)) || [];
    const val = r => board === "stats" ? r.metrics?.records?.most_kills ?? 0 : r.metrics?.mvp_count ?? 0;
    const max = Math.max(...d.map(val), 1);
    sub = board === "stats" ? "Lifetime numbers · ranked by most kills in one game" : "End-of-game MVP awards · all time";
    rows = d.map(r => { const m = r.metrics || {}; return { account_id: r.account_id, name: r.nickname, label: board === "stats" ? "Most kills, one game" : "MVP awards", value: fmtNum(val(r)), pct: val(r) / max,
      chips: board === "stats" ? [["Win rate", wr(m)], ["KDA", m.deaths ? ((m.kills + m.assists) / m.deaths).toFixed(2) : "—"], ["Games", fmtNum(m.matches_played)], ["Kills", fmtNum(m.kills)]]
        : [["Top 3", fmtNum(m.top3_count)], ["Games", fmtNum(m.matches_played)], ["MVP rate", m.matches_played ? `${Math.round(100 * (m.mvp_count || 0) / m.matches_played)}%` : "—"], ["Win rate", wr(m)]],
      foot: r.top_hero ? `main: ${r.top_hero}` : null }; });
  } else if (board === "kill_record" || board === "assist_record") {
    const d = await recordBoard(board, env, ctx);
    const key = board === "kill_record" ? "best_kills" : "best_assists";
    const max = Math.max(...d.map(r => r[key] || 0), 1);
    sub = board === "kill_record" ? "Most kills in a single game" : "Most assists in a single game";
    rows = d.map(r => ({ account_id: r.account_id, name: r.nickname, label: board === "kill_record" ? "Kills" : "Assists", value: String(r[key] ?? 0), pct: (r[key] || 0) / max,
      chips: [["Hero", cutStr(r.hero || "—", 12)], r.reached_at ? ["Date", recordDay(r.reached_at)] : ["Result", r.outcome || "—"]], foot: recordTieNote(d, r, key), tag: r.match_id ? `MATCH ${r.match_id}` : null, tagColor: r.outcome === "Victory" ? "#24502F" : r.outcome === "Defeat" ? "#6E1F18" : null }));
  } else if (board === "weekly_stats" || board === "weekly_recap") {
    const d = (await getCachedLeaderboard(board, env, ctx)) || [];
    const max = Math.max(...d.map(r => r.kills_delta || 0), 1);
    sub = board === "weekly_stats" ? "Rolling last 7 days" : "Last Friday to Friday";
    rows = d.map(r => r.has_data === false ? { account_id: r.account_id, name: r.nickname, label: "Kills", value: "—", chips: [], foot: "no data yet" } : ({
      account_id: r.account_id, name: r.nickname, label: "Kills", value: fmtNum(r.kills_delta), pct: (r.kills_delta || 0) / max,
      chips: [["Record", `${r.wins_delta ?? 0}W–${(r.matches_delta ?? 0) - (r.wins_delta ?? 0)}L`], ["Assists", fmtNum(r.assists_delta)], ["Damage", fmtNum(r.hero_damage_delta)], ["Rank pts", r.rank_points_delta ? `${r.rank_points_delta > 0 ? "+" : ""}${fmtNum(r.rank_points_delta)}` : "0"]],
      foot: r.matches_delta ? `${r.matches_delta} games · ${fmtNum(r.souls_delta)} souls` : "no games" }));
  } else if (board === "squad_carry") {
    const d = (await getCachedLeaderboard("squad_carry", env, ctx)) || [];
    const max = Math.max(...d.map(r => r.carries || 0), 1);
    sub = `Best player in shared wins · this week (${d[0]?.shared_matches_won ?? 0} shared wins)`;
    rows = d.map(r => ({ account_id: r.account_id, name: r.nickname, label: "Carries", value: String(r.carries || 0), pct: (r.carries || 0) / max,
      chips: [["Squad games", r.shared_matches_found ?? 0], ["Squad wins", r.shared_matches_won ?? 0]] }));
  } else if (board === "badges") {
    const d = await buildBadgesLeaderboard(env, ctx);
    const max = Math.max(...d.map(r => r.points), 1);
    sub = "Badges 2.0 · Legendary 50 · Rare 15 · Uncommon 5 · Common 1";
    rows = d.map(r => ({ account_id: r.account_id, name: r.nickname, label: "Reputation", value: `${r.points}`, pct: r.points / max, stamp: true,
      seals: TIER_ORDER.map(t => ({ color: BADGE_TIERS[t].color, dark: t === "legendary", value: String(r.tier_counts[t]), sub: `/${BADGES_V2.filter(b => b.tier === t).length}`, label: BADGE_TIERS[t].name })),
      foot: `${r.badge_count} of ${BADGES_V2.length} badges` }));
  } else if (board === "best_game") {
    const st = await readBestGames(env);
    const list = squadIds.map(id => ({ id, pl: st?.players?.[id] })).map(({ id, pl }) => ({ id, best: pl?.top?.[0] || null, avg: pl?.games ? pl.rating_sum / pl.games : null, games: pl?.games || 0 }))
      .sort((a, b) => (b.best?.rating ?? -1) - (a.best?.rating ?? -1));
    sub = "Highest-rated game on record";
    rows = list.map(e => ({ account_id: e.id, name: SQUAD_MAP[e.id], label: "Best rating", value: e.best ? `${Number(e.best.rating).toFixed(1)}%` : "—", valueSize: 74,
      valueColor: e.best ? gradeFor(e.best.rating).grade_color === "#18C8F0" ? "#0E7FA0" : null : null, pct: e.best ? e.best.rating / 100 : 0,
      chips: e.best ? [["Grade", gradeFor(e.best.rating).grade], ["K/D/A", `${e.best.kills}/${e.best.deaths}/${e.best.assists}`], ["Hero", cutStr(heroName(e.best.hero_id), 12)], ["Average", e.avg != null ? `${e.avg.toFixed(1)}%` : "—"]] : [],
      tag: e.best?.match_id ? `MATCH ${e.best.match_id}` : null, tagColor: e.best ? (e.best.won ? "#24502F" : "#6E1F18") : null,
      foot: e.best ? null : "not rated yet" }));
  } else {
    // squad: rank + average rating + badges + best game this week
    board = "squad";
    title = "THE SQUAD";
    sub = "Rank · average rating · badges · best game this week";
    for (const r of rankLb) want[`r:${r.account_id}`] = { url: r.rank_image, w: 128 };
    const [st, badgesLb, idx] = await Promise.all([readBestGames(env), buildBadgesLeaderboard(env, ctx), medalIndex(env, ctx)]);
    const weekAgo = Date.now() / 1000 - 7 * 86400;
    const weekBest = {};
    for (const e of idx?.recent || []) if (!e.off && (!e.start || e.start >= weekAgo)) for (const r of e.rows) if (!weekBest[r.id] || r.rating > weekBest[r.id].rating) weekBest[r.id] = { ...r, match_id: e.match_id };
    const order = rankLb.length ? rankLb.map(r => r.account_id) : squadIds;
    rows = order.map(id => {
      const rk = rankLb.find(r => r.account_id === id) || {};
      const pl = st?.players?.[id], bg = badgesLb.find(b => b.account_id === id);
      const wb = weekBest[id];
      return { account_id: id, name: SQUAD_MAP[id], label: "Rank", value: rk.rank_name || "Unranked", valueFont: SERIF_FONT, valueSize: 50, badge: `r:${id}`,
        chips: [["Avg rating", pl?.games ? `${(pl.rating_sum / pl.games).toFixed(1)}%` : "—"], ["Reputation", bg ? `${bg.points}` : "—"],
          ["Badges", bg ? `${bg.badge_count}/${BADGES_V2.length}` : "—"], ["Week best", wb ? `${Number(wb.rating).toFixed(1)}% ${gradeFor(wb.rating).grade}` : "—"]],
        foot: wb ? `best this week: ${heroName(wb.hero_id)} ${wb.k}/${wb.d}/${wb.a}` : "no games this week" };
    });
  }
  const imgs = await posterImages(env, want);
  return kit.finish(kit.header(title, sub, meta) + posterFiveCards(kit, imgs, rows));
}
const SERIF_FONT = "DejaVu Serif, Georgia, serif";
const cutStr = (s, m) => { const t = String(s ?? ""); return t.length > m ? t.slice(0, m - 1) + "…" : t; };

// ------------------------------------------------------------
// PLAYER CARD - "personnel file"
// ------------------------------------------------------------
async function buildPlayerCardSvg(accountId, env, ctx) {
  const kit = posterKit();
  const { K, T, cut, pic, seal, rays, bar, badgeTag, SERIF } = kit;
  const [rankLb, totalsRes, st, idx, histRes, hx] = await Promise.all([
    getCachedLeaderboard("rank", env, ctx).catch(() => []), getSquadLifetimeTotals(env, ctx).catch(() => ({})), readBestGames(env), medalIndex(env, ctx),
    freshHistory(accountId, env, ctx).catch(() => ({})), hxRowsFor(accountId, env, ctx).catch(() => null)
  ]);
  // games / win rate / KDA: the career numbers the profile shows (on record, forgiven games neither won nor lost)
  const cr = hx?.rows?.length ? careerOf(hx.rows) : null;
  const nb = cr ? { games: cr.games, wins: cr.wins, scored: cr.scored, k: cr.k, d: cr.d, a: cr.a } : { games: 0, wins: 0, scored: 0, k: 0, d: 0, a: 0 };
  const heroGames = {};
  for (const m of extractMatchList(histRes?.data)) {
    if (isStreetBrawlMatch(m)) continue;
    heroGames[m.hero_id] = (heroGames[m.hero_id] || 0) + 1;
  }
  const rk = (rankLb || []).find(r => r.account_id === accountId) || {};
  const t = totalsRes?.totals?.[accountId] || null;
  const pl = st?.players?.[accountId], best = pl?.top?.[0] || null;
  const mine = idx?.firsts?.[accountId] || {};
  const owned = BADGES_V2.filter(b => mine[b.id]);
  const holdersOf = id => Object.values(idx?.firsts || {}).filter(f => f[id]).length;
  const flexes = owned.map(b => ({ b, holders: holdersOf(b.id), times: mine[b.id][1] }))
    .sort((x, y) => y.b.order - x.b.order || x.holders - y.holders || y.times - x.times).slice(0, 3);
  // last 5 games played (all modes), newest first - the stored history plus anything newer the badge scan found
  const lastGames = withFreshSquadGames(extractMatchList(histRes?.data), accountId, idx).slice(0, 5);

  const want = { p: { url: SQUAD_PHOTOS[accountId], w: 640 }, r: rk.rank_image ? { url: rk.rank_image, w: 128 } : null,
    h: best ? { url: heroArt(best.hero_id, best.won ? "won" : "lost"), w: 256 } : null };
  lastGames.forEach((m, i) => { const u = heroArt(m.hero_id, "card"); if (u) want[`g${i}`] = { url: u, w: 128 }; });
  // most played heroes (normal games), shown small under the service record
  const topHeroes = Object.entries(heroGames).sort((a, b) => b[1] - a[1]).slice(0, 5);
  topHeroes.forEach(([hid], i) => { const u = heroArt(hid, "card"); if (u) want[`mp${i}`] = { url: u, w: 128 }; });
  const imgs = await posterImages(env, want);
  const name = SQUAD_MAP[accountId] || accountId;
  let s = kit.header("PERSONNEL FILE", `Operative dossier · ${name}`, [posterDate(), `File no. ${String(accountId).slice(-6)}`]);

  // ---- left: portrait with sunburst, name plate, rank ----
  const lx = PM, ly = 210, lw = 640, lh = PH - 70 - ly;
  s += `<rect x="${lx + 6}" y="${ly + 8}" width="${lw}" height="${lh}" rx="12" fill="#3B2A1A" opacity="0.3"/><rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="12" fill="#2A1C13"/>`
    + kit.sunburst(lx + 18, ly + 18, lw - 36, lh - 200, "#C8A24A", 8)
    + kit.photo(imgs.p, name, lx + 18, ly + 18, lw - 36, lh - 200, 8)
    + `<rect x="${lx + 18}" y="${ly + lh - 200}" width="${lw - 36}" height="2" fill="${K.brass}"/>`
    + `<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="12" fill="none" stroke="${K.brass}" stroke-width="5"/><rect x="${lx + 9}" y="${ly + 9}" width="${lw - 18}" height="${lh - 18}" rx="8" fill="none" stroke="${K.brassLt}" stroke-width="1.4"/>`;
  kit.addDefs(`<linearGradient id="cfade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2A1C13" stop-opacity="0"/><stop offset="1" stop-color="#2A1C13" stop-opacity="1"/></linearGradient>`);
  s += T(lx + 40, ly + lh - 112, cut(name, 12), { font: SERIF, size: 74, fill: K.white })
    + T(lx + 42, ly + lh - 58, rk.rank_name ? `${rk.rank_name}${rk.rank_points != null ? ` · ${fmtNum(rk.rank_points)} pts` : ""}` : "Unranked", { font: SERIF, italic: true, weight: "normal", size: 32, fill: K.brassLt });
  if (imgs.r) s += `<circle cx="${lx + lw - 92}" cy="${ly + lh - 104}" r="70" fill="#1C140D" stroke="${K.brass}" stroke-width="3"/><image href="${imgs.r}" x="${lx + lw - 152}" y="${ly + lh - 164}" width="120" height="120" preserveAspectRatio="xMidYMid meet"/>`;

  // ---- right column ----
  const rx = lx + lw + 50, rw = PW - PM - rx;
  // service record: lifetime numbers
  const sr = nb.games || t ? [
    ["Games", nb.games ? fmtNum(nb.games) : fmtNum(t?.matches_played)],
    ["Win rate", nb.games ? (nb.scored ? `${(100 * nb.wins / nb.scored).toFixed(1)}%` : "—") : t?.matches_played ? `${Math.round(100 * t.games_won / t.matches_played)}%` : "—"],
    ["KDA", nb.games ? (nb.d ? ((nb.k + nb.a) / nb.d).toFixed(2) : "—") : t?.deaths ? ((t.kills + t.assists) / t.deaths).toFixed(2) : "—"],
    ["MVPs", idx?.stats?.[accountId] ? fmtNum(idx.stats[accountId].mvp) : t ? fmtNum(t.mvp_count) : "—"], ["Avg rating", pl?.games ? `${(pl.rating_sum / pl.games).toFixed(1)}%` : "—"]] : [];
  let y = 236;
  const head = (hx, hy, txt, endX) => T(hx, hy + 30, txt, { font: SERIF, size: 30, ls: 4 }) + `<line x1="${hx + txt.length * 26 + 22}" y1="${hy + 20}" x2="${endX}" y2="${hy + 20}" stroke="${K.brass}" stroke-width="2"/>`;
  s += head(rx, y, "SERVICE RECORD", rx + rw);
  y += 54;
  const cellW = rw / Math.max(1, sr.length);
  sr.forEach(([lab, val], i) => {
    const cx = rx + i * cellW;
    s += `<rect x="${cx}" y="${y}" width="${cellW - 16}" height="112" rx="8" fill="${K.card}" stroke="${K.rule}" stroke-width="1.6"/>`
      + T(cx + 20, y + 38, lab.toUpperCase(), { size: 19, ls: 2, fill: K.faint }) + T(cx + 20, y + 92, val, { font: MONO_FONT, size: 46 });
  });
  if (!sr.length) s += T(rx, y + 60, "Lifetime stats unavailable right now.", { font: SERIF, italic: true, weight: "normal", size: 28, fill: K.muted });
  else s += T(rx + 4, y + 142, "* Street Brawl games are not counted in these numbers", { font: SERIF, italic: true, weight: "normal", size: 19, fill: K.faint });
  // MOST PLAYED: small round hero portraits + name + games, right of the note
  if (topHeroes.length) {
    const mx0 = rx + 590, my = y + 136, label = "MOST PLAYED";
    s += T(mx0, my + 6, label, { size: 15, ls: 2, fill: K.faint });
    // lay the heroes out one after another by their real text width, shrinking the type if they don't fit
    const startX = mx0 + boldTextWidth(label, 15) + label.length * 2 + 26, endX = rx + rw;
    const items = topHeroes.map(([hid, n]) => ({ hid, n, name: cut(heroName(hid), 12) }));
    let fs = 17;
    const widthAt = f => items.reduce((t, it) => t + 34 + Math.max(boldTextWidth(it.name, f), `${it.n} games`.length * f * 0.42), 0) + (items.length - 1) * 22;
    while (fs > 12 && widthAt(fs) > endX - startX) fs--;
    let xx = startX;
    items.forEach((it, i) => {
      const cx = xx + 15;
      s += kit.avatar(imgs[`mp${i}`], heroName(it.hid), cx, my, 15, K.brass)
        + T(cx + 22, my + 1, it.name, { size: fs, fill: K.ink })
        + T(cx + 22, my + 19, `${it.n} games`, { font: SERIF, italic: true, weight: "normal", size: Math.round(fs * 0.82), fill: K.faint });
      xx += 34 + Math.max(boldTextWidth(it.name, fs), `${it.n} games`.length * fs * 0.42) + 22;
    });
  }

  // badges: tier seals + top flexes
  y += 160;
  s += head(rx, y, "DECORATIONS", rx + rw);
  y += 56;
  TIER_ORDER.forEach((tier, i) => {
    const have = owned.filter(b => b.tier === tier).length, of = BADGES_V2.filter(b => b.tier === tier).length;
    const cx = rx + 70 + i * 178, cy = y + 66;
    s += seal(cx, cy, 58, BADGE_TIERS[tier].color, "#1C140D") + T(cx, cy + 8, `${have}`, { anchor: "middle", font: SERIF, size: 44, fill: tier === "legendary" ? "#2A1505" : "#FFFFFF" })
      + T(cx, cy + 34, `of ${of}`, { anchor: "middle", size: 17, fill: tier === "legendary" ? "#2A1505" : "#FFFFFF", op: 0.9 })
      + T(cx, cy + 96, BADGE_TIERS[tier].name.toUpperCase(), { anchor: "middle", size: 18, ls: 2, fill: K.faint });
  });
  // top 3 flexes as tags, to the right of the seals
  const fx = rx + 70 + 4 * 178 - 40;
  s += T(fx, y - 10, "TOP FLEXES", { size: 19, ls: 2, fill: K.faint });
  flexes.forEach((f, i) => {
    const ty = y + 34 + i * 56;
    const tg = badgeTag(fx, ty, { ...f.b, text: BADGE_TIERS[f.b.tier].text }, 44, 23, rx + rw - fx - 260);
    s += tg.s + T(fx + tg.w + 16, ty + 21, medalText(f.b), { size: 20, fill: K.ink })
      + T(fx + tg.w + 16, ty + 42, f.holders === 1 ? "only you have it" : `${f.holders} of ${squadIds.length} have it`, { font: SERIF, italic: true, weight: "normal", size: 19, fill: K.muted });
  });
  if (!flexes.length) s += T(fx, y + 60, "No badges yet.", { font: SERIF, italic: true, weight: "normal", size: 26, fill: K.muted });

  // bottom row: best game (left) + next goals (right)
  y += 200;
  const bw = Math.round(rw * 0.42), gx = rx + bw + 40, gw = rw - bw - 40, bh = PH - 70 - y;
  s += head(rx, y, "FINEST HOUR", rx + bw) + head(gx, y, "LAST GAMES", gx + gw);
  const by = y + 52, bH = bh - 52;
  s += `<rect x="${rx}" y="${by}" width="${bw}" height="${bH}" rx="10" fill="${K.card}" stroke="${K.rule}" stroke-width="1.6"/>`;
  if (best) {
    const g = gradeFor(best.rating);
    s += pic(imgs.h, heroName(best.hero_id), rx + 16, by + 16, 150, bH - 32, 6)
      + seal(rx + bw - 76, by + 80, 58, g.grade_color, "#1C140D") + T(rx + bw - 76, by + 96, g.grade, { anchor: "middle", font: SERIF, size: 44, fill: ["#A8A8A8", "#F2B705", "#18C8F0"].includes(g.grade_color) ? "#1C140D" : "#FFFFFF" })
      + T(rx + 190, by + 64, `${Number(best.rating).toFixed(1)}%`, { font: MONO_FONT, size: 64 })
      + T(rx + 190, by + 104, heroName(best.hero_id), { font: SERIF, size: 32 })
      + T(rx + 190, by + 146, `${best.kills}/${best.deaths}/${best.assists}`, { font: MONO_FONT, size: 34, fill: K.muted })
      + (best.net_worth ? T(rx + 190, by + 190, `${fmtNum(best.net_worth)} souls · ${fmtNum(best.damage)} dmg`, { font: MONO_FONT, weight: "normal", size: 24, fill: K.muted }) : "")
      + `<rect x="${rx + 190}" y="${by + bH - 98}" width="${String(best.match_id).length * 16 + 120}" height="36" rx="6" fill="${best.won ? "#24502F" : "#6E1F18"}" stroke="${K.brass}" stroke-width="1.5"/>`
      + T(rx + 206, by + bH - 72, `MATCH ${best.match_id}`, { font: MONO_FONT, size: 22, fill: K.brassLt })
      + T(rx + 190, by + bH - 26, `${best.won ? "Victory" : "Defeat"}${best.start_time ? ` · ${new Date(best.start_time * 1000).toUTCString().slice(5, 16)}` : ""}`, { font: SERIF, italic: true, weight: "normal", size: 24, fill: best.won ? K.win : K.loss });
  } else s += T(rx + 30, by + 70, "Not rated yet.", { font: SERIF, italic: true, weight: "normal", size: 28, fill: K.muted });
  s += `<rect x="${gx}" y="${by}" width="${gw}" height="${bH}" rx="10" fill="${K.card}" stroke="${K.rule}" stroke-width="1.6"/>`;
  const rowH = (bH - 16) / 5, ph = rowH - 14;
  lastGames.forEach((m, i) => {
    const ry = by + 8 + i * rowH, mid = ry + rowH / 2, ns = notScored(m.player_match_outcome), won = matchWon(m), brawl = isStreetBrawlMatch(m);
    const col = ns ? K.faint : won ? K.win : K.loss;
    const rating = brawl ? null : (ratingFromIndex(idx, accountId, m.match_id) ?? null);
    const modeTxt = brawl ? "Street Brawl" : m.from_badge_scan ? "Normal" : isRankedMatch(m) ? "Ranked" : (MATCH_MODE_NAMES[m.match_mode] || "Normal");
    const when = agoText(m.start_time);
    if (i % 2 === 0) s += `<rect x="${gx + 8}" y="${ry}" width="${gw - 16}" height="${rowH}" rx="6" fill="${K.paper2}" opacity="0.45"/>`;
    s += `<rect x="${gx + 16}" y="${ry + 7}" width="7" height="${ph}" rx="3" fill="${col}"/>`
      + pic(imgs[`g${i}`], heroName(m.hero_id), gx + 32, ry + 7, ph, ph, 6)
      + T(gx + 44 + ph, mid - 3, cut(heroName(m.hero_id), 15), { font: SERIF, size: 25 })
      + T(gx + 44 + ph, mid + 22, `${modeTxt}${when ? ` · ${when}` : ""}`, { font: SERIF, italic: true, weight: "normal", size: 18, fill: brawl ? K.faint : K.muted })
      + T(gx + gw * 0.56, mid + 10, `${num(m.player_kills)}/${num(m.player_deaths)}/${num(m.player_assists)}`, { anchor: "middle", font: MONO_FONT, size: 28 });
    if (rating != null) {
      const g = gradeFor(rating);
      s += `<circle cx="${gx + gw - 262}" cy="${mid}" r="8" fill="${g.grade_color}" stroke="${K.ink}" stroke-opacity="0.4"/>`
        + T(gx + gw - 140, mid + 9, `${Number(rating).toFixed(1)}%`, { anchor: "end", font: MONO_FONT, size: 26 });
    } else s += T(gx + gw - 140, mid + 7, brawl ? "not rated" : "—", { anchor: "end", font: SERIF, italic: true, weight: "normal", size: 19, fill: K.faint });
    s += `<rect x="${gx + gw - 120}" y="${mid - 18}" width="96" height="36" rx="6" fill="${col}"/>`
      + T(gx + gw - 72, mid + 8, ns ? "VOID" : won ? "WIN" : "LOSS", { anchor: "middle", font: MONO_FONT, size: 22, fill: K.white });
  });
  if (!lastGames.length) s += T(gx + 30, by + 70, "No games found yet.", { font: SERIF, italic: true, weight: "normal", size: 28, fill: K.muted });
  return kit.finish(s);
}

// ?type=upstream - what deadlock-api answers THIS worker right now, call by call (status, the block page
// text if any, Cloudflare's ray id). For finding out why data stopped coming in.
async function handleUpstreamCheck(env, headers) {
  const tests = [
    ["match history", historyUrl("1226015871")],
    ["lifetime stats (hero-stats, squad)", heroStatsUrl(SQUAD_IDS_CSV)],
    ["rank (squad)", SQUAD_RANK_URL],
    ["10-minute scan (matches/metadata)", `${API_BASE}/matches/metadata?account_ids=${SQUAD_IDS_CSV}&limit=1`],
    ["assets (heroes)", "https://assets.deadlock-api.com/v2/heroes?language=english"]
  ];
  const results = await Promise.all(tests.map(async ([name, u]) => {
    const t0 = Date.now();
    try {
      const r = await fetch(u, { headers: API_HEADERS });
      const txt = await r.text();
      const plain = txt.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return { check: name, status: r.status, ok: r.ok, ms: Date.now() - t0,
        cf_ray: r.headers.get("cf-ray"), server: r.headers.get("server"), content_type: r.headers.get("content-type"),
        answer: r.ok ? `${txt.length} bytes of data` : plain.slice(0, 300) };
    } catch (e) { return { check: name, status: null, ok: false, ms: Date.now() - t0, answer: `request failed: ${e.message}` }; }
  }));
  const blocked = results.filter(x => x.status === 403);
  return new Response(JSON.stringify({
    checked_at: new Date().toUTCString(), worker_version: CONFIG.CACHE_VERSION, api_key_set: !!env.DEADLOCK_API_KEY,
    summary: !blocked.length ? "deadlock-api is answering this worker normally." : `deadlock-api refused ${blocked.length} of ${results.length} requests from this worker (403). If 'answer' mentions Cloudflare / 'Sorry, you have been blocked' / an error code like 1020, it's their site protection blocking us - send them the cf_ray ids.`,
    results
  }, null, 1), { headers: { ...headers, "Cache-Control": "no-store" } });
}

// ------------------------------------------------------------
// ?type=freshness - why a player's newest game is (or isn't) showing yet.
// Per player: newest game in the stored match history, newest game the badge scan has,
// whether deadlock-api pulled the history live from Steam just now, and whether that
// player runs deadlock-api's ingest tool (which uploads every game as Deadlock loads it).
// ------------------------------------------------------------
const agoText = t => {
  if (!t) return null;
  const s = Math.max(0, Date.now() / 1000 - t);
  const d = Math.round(s / 86400);
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${d} day${d === 1 ? "" : "s"} ago`;
};

async function handleFreshness(env, ctx, headers) {
  const [idx, { map: rankMap }] = await Promise.all([updateBadgeIndex(env, ctx, -1), getSquadRankMap(env, ctx).catch(() => ({ map: {} }))]);
  const players = await Promise.all(squadIds.map(async id => {
    const out = { player: SQUAD_MAP[id], account_id: id };
    const [hist, live, ingest] = await Promise.all([
      getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false).catch(() => ({})),
      (async () => {
        try {
          const r = await fetch(historyUrl(id), { headers: API_HEADERS });
          const called = r.headers.get("Called-Steam");
          try { await r.body?.cancel(); } catch (e) {}
          return { status: r.status, called_steam: called == null ? null : called === "true" };
        } catch (e) { return { status: null, called_steam: null }; }
      })(),
      (async () => {
        try { const r = await fetch(`${API_BASE}/players/${id}/ingest-status`, { headers: API_HEADERS }); return r.ok ? await r.json() : null; } catch (e) { return null; }
      })()
    ]);
    const h = extractMatchList(hist?.data)[0] || null;
    out.newest_in_history = h ? { match_id: String(h.match_id), played: agoText(h.start_time) } : null;
    const sc = withFreshSquadGames([], id, idx)[0] || null;
    out.newest_in_badge_scan = sc ? { match_id: String(sc.match_id), played: agoText(sc.start_time) } : null;
    const rl = rankMap?.[id]?.last_match?.match_id;
    out.rank_last_match = rl ? String(rl) : null;
    out.history_live_from_steam = live.called_steam;
    out.history_status = live.status;
    out.ingest_tool = ingest ? { active: !!ingest.active, last_upload: agoText(ingest.last_upload_at) } : null;
    out.steam_history = live.called_steam === true ? "Live from Steam (friends with a deadlock-api bot)"
      : live.status === 429 ? "Friends with a deadlock-api bot, but this site's 10 Steam refreshes per hour are used up - stored copy for now"
      : live.status === 200 ? "Stored copy only - not friends with a deadlock-api Steam bot"
      : "Couldn't check right now";
    out.ingest = !ingest ? "Couldn't check right now" : ingest.active ? `Ingest tool is sending games (last upload ${agoText(ingest.last_upload_at)})` : "No ingest tool in the last 14 days - new games arrive only when deadlock-api finds them by itself";
    return out;
  }));
  return new Response(JSON.stringify({
    checked_at: new Date().toUTCString(),
    api_key_set: !!env.DEADLOCK_API_KEY,
    how_to_read: "newest_in_history = what the match list and 'last game' use; newest_in_badge_scan = newest game the 10-minute scan found (also used now, whichever is newer). If a player's real last game is newer than both, deadlock-api doesn't have it yet.",
    players
  }, null, 1), { headers: { ...headers, "Cache-Control": "no-store" } });
}

// ============================================================
// THE FAIRFAX WEEKLY - the Friday report (real numbers + funny awards)
// ============================================================
// Week log (KV "week_log:v1"): the FULL stat row of every squad game, kept ~16 days.
// Fed by the badge-index scan (every cron run, see updateBadgeIndex). The first time it's
// needed it backfills itself from the report week's start (3 bulk pages per call).
//   { v, games: { match_id: { id, s: start, d: duration, r: [[account_id, labRow], ...] } },
//     seed: { from, cursor, done } }
// Street Brawl isn't in it (the bulk scan only reads normal games) - its count comes from
// the match history instead.
const WEEK_LOG_KEY = "week_log:v1";
const WEEK_LOG_KEEP_S = 16 * 86400;
const WEEKLY_POST_KEY = "weekly_post:v1";
const LOCAL_TZ_OFFSET_S = 3 * 3600; // the squad's clock (UTC+3), for "night owl" times

async function readWeekLog(kv) {
  try { const raw = kv && await kv.get(WEEK_LOG_KEY); const l = raw ? JSON.parse(raw) : null; return l?.v === 1 ? l : null; } catch (e) { return null; }
}
function pruneWeekLog(log) {
  const cut = Date.now() / 1000 - WEEK_LOG_KEEP_S;
  for (const [k, g] of Object.entries(log.games)) if (g.s && g.s < cut) delete log.games[k];
}
async function appendWeekLog(kv, games) {
  const log = (await readWeekLog(kv)) || { v: 1, games: {}, seed: null };
  for (const g of games) log.games[g.id] = g;
  pruneWeekLog(log);
  await kv.put(WEEK_LOG_KEY, JSON.stringify(log));
}

// Makes sure the log covers the report week (from last week's Friday checkpoint onward).
async function seedWeekLog(env, ctx, idx) {
  const kv = env.DEADLOCK_KV || env.KV;
  let log = (await readWeekLog(kv)) || { v: 1, games: {}, seed: null };
  if (log.seed?.done) return log;
  if (!log.seed) {
    const startS = getLastFridayCheckpointSeconds() - WEEK_S;
    const hist = await Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false).catch(() => ({}))));
    let from = Infinity;
    for (const h of hist) for (const m of extractMatchList(h?.data)) if (unixTime(m.start_time) >= startS) from = Math.min(from, num(m.match_id));
    if (!Number.isFinite(from)) from = num(idx?.cursor) + 1;
    log.seed = { from, cursor: from - 1, done: false };
  }
  const target = num(idx?.cursor);
  try {
    const { map: itemMap } = await getItemAssetsMap(env, ctx);
    for (let page = 0; page < LAB_PAGES_PER_CALL; page++) {
      if (log.seed.cursor >= target) { log.seed.done = true; break; }
      const res = await fetch(labUrl(log.seed.cursor + 1), { headers: API_HEADERS });
      if (res.status === 404) { log.seed.done = true; break; }
      if (!res.ok) break;
      const list = await res.json();
      if (!Array.isArray(list) || !list.length) { log.seed.done = true; break; }
      list.sort((a, b) => num(a.match_id) - num(b.match_id));
      for (const m of list) {
        const rows = labRowsForMatch(m, itemMap || {});
        if (rows.length) log.games[num(m.match_id)] = { id: num(m.match_id), s: unixTime(m.start_time), d: num(m.duration_s), r: rows.map(r => [r.id, r.row]) };
        log.seed.cursor = Math.max(log.seed.cursor, num(m.match_id));
      }
      if (list.length < LAB_PAGE) { log.seed.done = true; break; }
    }
  } catch (e) { /* carry on next call */ }
  pruneWeekLog(log);
  if (kv) {
    try { await kv.put(WEEK_LOG_KEY, JSON.stringify(log)); } catch (e) {}
    try { await appendRatingMap(kv, Object.values(log.games).flatMap(g => g.r.map(([id, row]) => [String(id), g.id, ratingCode(row)]))); } catch (e) {}
  }
  return log;
}

const fmtBig = v => v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : fmtNum(v);
const fmtHours = s => `${(s / 3600).toFixed(1)} h`;
const localClock = s => { const d = new Date((s + LOCAL_TZ_OFFSET_S) * 1000), h = d.getUTCHours(); return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
const dayMonth = s => new Date((s + LOCAL_TZ_OFFSET_S) * 1000).toUTCString().slice(5, 11).replace(/^0/, "");
const wkName = id => SQUAD_MAP[id] || id;
const wkNames = ids => joinNames(ids.map(wkName));

// which = "last" (the completed Friday-to-Friday week) or "current" (this week so far)
// The post text and both images all need the same report, so it's worked out once and kept:
// 10 minutes for the week in progress, an hour for a finished week.
async function buildWeeklyReport(env, ctx, which = "last") {
  const offs = (await offGames(env)).key, memoKey = `weekly_report_memo:${which}:${getLastFridayCheckpointSeconds()}:${offs}`;
  const memo = memoryCache.get(memoKey);
  const stamp = `${num(BADGE_INDEX_MEM?.cursor)}:${num(BADGE_INDEX_MEM?.gap_filled)}`; // a gap-filled game changes the week too
  if (memo && Date.now() - memo.t < (which === "current" ? 600000 : 3600000) && memo.cursor === stamp) return memo.rep;
  const rep = await computeWeeklyReport(env, ctx, which);
  if (rep.log_complete && offSure(offs)) memoryCache.set(memoKey, { t: Date.now(), cursor: stamp, rep });
  return rep;
}
async function computeWeeklyReport(env, ctx, which = "last") {
  const kv = env.DEADLOCK_KV || env.KV;
  const lastFri = getLastFridayCheckpointSeconds(), nowS = Math.floor(Date.now() / 1000);
  const [S, E] = which === "current" ? [lastFri, nowS] : [lastFri - WEEK_S, lastFri];
  const idx = await medalIndex(env, ctx), off = await offGames(env);
  const [log, hist, postState] = await Promise.all([
    seedWeekLog(env, ctx, idx),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false).catch(() => ({})))),
    (async () => { try { return JSON.parse((kv && await kv.get(WEEKLY_POST_KEY)) || "null"); } catch (e) { return null; } })()
  ]);

  // start times the log doesn't have come from the match history
  const startOf = new Map(), brawls = {}, brawlIds = new Set(), rp = {}, rankedN = {}, nsRows = new Set();
  hist.forEach((h, i) => {
    const id = squadIds[i];
    for (const m of extractMatchList(h?.data)) {
      const st = unixTime(m.start_time);
      startOf.set(String(m.match_id), st);
      if (notScored(m.player_match_outcome)) nsRows.add(`${id}:${m.match_id}`);
      if (st < S || st >= E) continue;
      if (isStreetBrawlMatch(m) && !off.set.has(String(m.match_id))) { brawls[id] = (brawls[id] || 0) + 1; brawlIds.add(String(m.match_id)); }
      if (isRankedMatch(m) && !notScored(m.player_match_outcome)) { rankedN[id] = (rankedN[id] || 0) + 1; if (Number.isFinite(m.ranked_delta)) rp[id] = (rp[id] || 0) + m.ranked_delta; }
    }
  });
  // A game Valve didn't score (someone on their team left, so the loss was forgiven) counts for nothing
  // in the week: not in the record, the ratings, the awards or the hours. It's counted on its own.
  let notScoredGames = 0;
  const games = Object.values(log.games).map(g => ({ ...g, s: g.s || startOf.get(String(g.id)) || 0 }))
    .filter(g => g.s >= S && g.s < E && !off.set.has(String(g.id))).sort((a, b) => a.id - b.id)
    .map(g => ({ ...g, rows: g.r.map(([id, row]) => ({ id: String(id), ...labRowObject(row) })).filter(r => !r.ns && !nsRows.has(`${r.id}:${g.id}`)) }))
    .filter(g => g.rows.length || (notScoredGames++, false));
  const weekIds = new Set(games.map(g => g.id));

  // ---- per player ----
  const P = {};
  for (const id of squadIds) P[id] = { id, games: 0, wins: 0, k: 0, d: 0, a: 0, dmg: 0, heal: 0, obj: 0, souls: 0, rsum: 0, mvp: 0, key: 0, secs: 0, heroes: {}, seq: [], best: null, worst: null, badges: [] };
  // ---- squad ----
  let sqW = 0, sqL = 0, civil = 0, sqSecs = 0;
  const pairs = {};
  const moments = { heartbreak: null, throwG: null, comeback: null, marathon: null, speedrun: null, rich: null, padder: null, owl: null, bloodbath: null };
  const better = (cur, val, cand, lower = false) => !cur || (lower ? val < cur.val : val > cur.val) ? { ...cand, val } : cur;
  for (const g of games) {
    sqSecs += g.d;
    const won = g.rows.filter(r => r.won === 1), lost = g.rows.filter(r => r.won !== 1);
    if (won.length && lost.length) civil++; else if (won.length) sqW++; else sqL++;
    for (const side of [won, lost]) {
      const ids = side.map(r => r.id).sort();
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const k = `${ids[i]}|${ids[j]}`, pr = pairs[k] || (pairs[k] = { ids: [ids[i], ids[j]], games: 0, wins: 0 });
        pr.games++; if (side === won) pr.wins++;
      }
    }
    const lh = Math.floor(((g.s + LOCAL_TZ_OFFSET_S) % 86400) / 60); // minutes after local midnight
    if (lh < 6 * 60) moments.owl = better(moments.owl, lh, { ids: g.rows.map(r => r.id), g });
    moments.marathon = better(moments.marathon, g.d, { ids: g.rows.map(r => r.id), g });
    if (won.length) moments.speedrun = better(moments.speedrun, g.d, { ids: won.map(r => r.id), g }, true);
    if (won.length) moments.comeback = better(moments.comeback, won[0].min_lead, { ids: won.map(r => r.id), g }, true);
    if (lost.length) moments.throwG = better(moments.throwG, lost[0].max_lead, { ids: lost.map(r => r.id), g });
    for (const r of g.rows) {
      const p = P[r.id]; if (!p) continue;
      p.games++; if (r.won === 1) p.wins++;
      p.k += r.kills; p.d += r.deaths; p.a += r.assists; p.dmg += r.dmg; p.heal += r.heal; p.obj += r.obj; p.souls += r.nw;
      p.rsum += r.rating; p.mvp += r.mvp ? 1 : 0; p.key += r.key ? 1 : 0; p.secs += g.d;
      p.heroes[r.hero_id] = (p.heroes[r.hero_id] || 0) + 1; p.seq.push(r.won === 1);
      const gr = { g, r };
      if (!p.best || r.rating > p.best.r.rating) p.best = gr;
      if (!p.worst || r.rating < p.worst.r.rating) p.worst = gr;
      if (r.won !== 1) {
        moments.heartbreak = better(moments.heartbreak, r.rating, { ids: [r.id], g, r });
        moments.rich = better(moments.rich, r.nw, { ids: [r.id], g, r });
        moments.padder = better(moments.padder, r.kills, { ids: [r.id], g, r });
      }
      moments.bloodbath = better(moments.bloodbath, r.kills, { ids: [r.id], g, r });
    }
  }
  for (const id of squadIds) {
    const f = idx?.firsts?.[id] || {};
    P[id].badges = BADGES_V2.filter(b => f[b.id] && weekIds.has(num(f[b.id][0])));
    const streak = want => { let best = 0, cur = 0; for (const w of P[id].seq) { cur = w === want ? cur + 1 : 0; best = Math.max(best, cur); } return best; };
    P[id].hot = streak(true); P[id].cold = streak(false);
    P[id].avg = P[id].games ? P[id].rsum / P[id].games : 0;
    P[id].brawls = brawls[id] || 0; P[id].rp = rp[id] ?? null; P[id].ranked = rankedN[id] || 0;
  }
  const active = squadIds.map(id => P[id]).filter(p => p.games > 0);
  const regulars = active.filter(p => p.games >= CONFIG.WEEKLY_MIN_GAMES);
  const top = (arr, f, min = -Infinity) => { const c = arr.filter(p => f(p) > min).sort((a, b) => f(b) - f(a)); return c.length ? c[0] : null; };
  const heroLine = (r) => `${heroName(r.hero_id)} · ${r.kills}/${r.deaths}/${r.assists}`;

  // ---- awards: a = { key, emoji, title, who:[ids], name, big, detail, line, shame } ----
  const A = (key, emoji, title, who, big, detail, line, shame = false) => ({ key, emoji, title, who, name: wkNames(who), big, detail, line: `${emoji} **${title}** — ${line}`, shame });
  const serious = [], funny = [];
  const potwPool = regulars.length ? regulars : active;
  const potw = potwPool.slice().sort((a, b) => b.avg - a.avg || b.wins - a.wins)[0] || null;
  if (potw) serious.push(A("potw", "👑", "Player of the Week", [potw.id], `${potw.avg.toFixed(1)}%`, `avg rating · ${potw.games} games · ${potw.wins}–${potw.games - potw.wins}`,
    `**${wkName(potw.id)}** · avg rating **${potw.avg.toFixed(1)}%** over ${potw.games} games (${potw.wins}–${potw.games - potw.wins})`));
  const gotw = active.map(p => p.best).filter(Boolean).sort((a, b) => b.r.rating - a.r.rating)[0];
  if (gotw) serious.push(A("gotw", "🎯", "Game of the Week", [gotw.r.id], `${gotw.r.rating.toFixed(1)}%`, heroLine(gotw.r),
    `**${wkName(gotw.r.id)}** · **${gotw.r.rating.toFixed(1)}%** on ${heroLine(gotw.r)} · match ${gotw.g.id}`));
  const climber = top(active, p => p.rp ?? -Infinity, 0);
  if (climber) serious.push(A("climber", "📈", "The Climber", [climber.id], `+${climber.rp}`, `rank points · ${climber.ranked} ranked games`, `**${wkName(climber.id)}** · **+${climber.rp}** rank points in ${climber.ranked} ranked games`));
  const hot = top(active, p => p.hot, 2);
  if (hot) serious.push(A("hot", "🔥", "On Fire", [hot.id], `${hot.hot} W`, "wins in a row", `**${wkName(hot.id)}** · **${hot.hot}** wins in a row`));
  const pairList = Object.values(pairs).filter(x => x.games >= 3).sort((a, b) => b.wins / b.games - a.wins / a.games || b.games - a.games);
  if (pairList[0]) { const d = pairList[0]; serious.push(A("duo", "🤝", "Dream Team", d.ids, `${d.wins}–${d.games - d.wins}`, `together · ${Math.round(100 * d.wins / d.games)}% wins`, `**${wkNames(d.ids)}** · **${d.wins}–${d.games - d.wins}** together (${Math.round(100 * d.wins / d.games)}%)`)); }
  const mvp = top(active, p => p.mvp, 0);
  if (mvp) serious.push(A("mvp", "🏅", "Most MVPs", [mvp.id], `${mvp.mvp} MVP`, `MVPs · ${mvp.games} games`, `**${wkName(mvp.id)}** · **${mvp.mvp}** MVPs`));
  const hunter = top(active, p => p.badges.length, 0);
  if (hunter) serious.push(A("badges", "🎖️", "Badge Hunter", [hunter.id], `${hunter.badges.length}`, "new badges unlocked", `**${wkName(hunter.id)}** · **${hunter.badges.length}** new badges (${hunter.badges.slice().sort((a, b) => b.order - a.order).slice(0, 3).map(b => `${b.emoji} ${b.name}`).join(", ")})`));
  const medic = top(active, p => p.heal, 0);
  if (medic) serious.push(A("medic", "🩺", "Lifeguard", [medic.id], fmtNum(medic.heal), "healing done this week", `**${wkName(medic.id)}** · **${fmtNum(medic.heal)}** healing`));
  const wreck = top(active, p => p.obj, 0);
  if (wreck) serious.push(A("demo", "🏗️", "Demolition Crew", [wreck.id], fmtNum(wreck.obj), "objective damage", `**${wkName(wreck.id)}** · **${fmtNum(wreck.obj)}** objective damage`));
  const grinder = top(active, p => p.secs, 0);
  if (grinder) serious.push(A("grind", "⏱️", "No Life", [grinder.id], fmtHours(grinder.secs), `in game · ${grinder.games} games`, `**${wkName(grinder.id)}** · **${fmtHours(grinder.secs)}** in game (${grinder.games} games)`));

  const dier = top(active, p => p.d, 0);
  if (dier) funny.push(A("deaths", "💀", "Respawn Enthusiast", [dier.id], `${dier.d}`, `deaths · one every ${Math.round(dier.secs / 60 / dier.d)} min`, `**${wkName(dier.id)}** · died **${dier.d}** times - one every ${Math.round(dier.secs / 60 / dier.d)} minutes`, true));
  const m = moments;
  if (m.heartbreak) funny.push(A("heartbreak", "💔", "Did Everything, Still Lost", m.heartbreak.ids, `${m.heartbreak.r.rating.toFixed(1)}%`, `rating in a loss · ${heroName(m.heartbreak.r.hero_id)}`, `**${wkName(m.heartbreak.r.id)}** · rated **${m.heartbreak.r.rating.toFixed(1)}%** on ${heroLine(m.heartbreak.r)} and still lost`));
  if (m.throwG && m.throwG.val >= 5000) funny.push(A("throw", "🎰", "Throw of the Week", m.throwG.ids, `+${fmtNum(m.throwG.val)}`, "soul lead · still lost", `**${wkNames(m.throwG.ids)}** · were **${fmtNum(m.throwG.val)}** souls ahead and still lost`, true));
  if (m.comeback && m.comeback.val <= -5000) funny.push(A("comeback", "🧟", "Back From the Dead", m.comeback.ids, fmtNum(m.comeback.val), "souls behind · still won", `**${wkNames(m.comeback.ids)}** · were **${fmtNum(-m.comeback.val)}** souls behind and won anyway`));
  if (m.padder && m.padder.val >= 12) funny.push(A("padder", "🍝", "Stat Padder", m.padder.ids, `${m.padder.val} K`, `kills in a loss · ${heroName(m.padder.r.hero_id)}`, `**${wkName(m.padder.r.id)}** · **${m.padder.val}** kills on ${heroName(m.padder.r.hero_id)}... in a loss`, true));
  if (m.rich) funny.push(A("rich", "💰", "Rich & Useless", m.rich.ids, fmtNum(m.rich.val), `souls in a loss · ${heroName(m.rich.r.hero_id)}`, `**${wkName(m.rich.r.id)}** · **${fmtNum(m.rich.val)}** souls and nothing to show for it`, true));
  if (m.owl) funny.push(A("owl", "🦉", "Night Owl", m.owl.ids, localClock(m.owl.g.s), `started a game · ${dayMonth(m.owl.g.s)}`, `**${wkNames(m.owl.ids)}** · started a game at **${localClock(m.owl.g.s)}** - go to sleep`));
  if (m.marathon) funny.push(A("marathon", "🐢", "Marathon", m.marathon.ids, fmtTime(m.marathon.g.d), "longest game", `**${wkNames(m.marathon.ids)}** · a **${fmtTime(m.marathon.g.d)}** game`));
  if (m.speedrun) funny.push(A("speedrun", "⚡", "Speedrun", m.speedrun.ids, fmtTime(m.speedrun.g.d), "fastest win", `**${wkNames(m.speedrun.ids)}** · won in **${fmtTime(m.speedrun.g.d)}**`));
  const cold = top(active, p => p.cold, 2);
  if (cold) funny.push(A("cold", "🥶", "Ice Cold", [cold.id], `${cold.cold} L`, "losses in a row", `**${wkName(cold.id)}** · lost **${cold.cold}** in a row`, true));
  const trick = top(active, p => Math.max(0, ...Object.values(p.heroes)), 4);
  if (trick) { const [hid, n] = Object.entries(trick.heroes).sort((a, b) => b[1] - a[1])[0]; funny.push(A("onetrick", "🔁", "One Trick", [trick.id], `${n}×`, `games on ${heroName(hid)}`, `**${wkName(trick.id)}** · **${n}** games on ${heroName(hid)}`)); }
  const crisis = top(active, p => Object.keys(p.heroes).length, 4);
  if (crisis) funny.push(A("crisis", "🎭", "Identity Crisis", [crisis.id], `${Object.keys(crisis.heroes).length}`, "different heroes", `**${wkName(crisis.id)}** · played **${Object.keys(crisis.heroes).length}** different heroes`));
  const brawler = top(squadIds.map(id => P[id]), p => p.brawls, 2);
  if (brawler) funny.push(A("brawl", "🥊", "Street Brawl Addict", [brawler.id], `${brawler.brawls}`, "Street Brawl games", `**${wkName(brawler.id)}** · **${brawler.brawls}** Street Brawls`));
  if (regulars.length >= 2) { const pas = regulars.slice().sort((a, b) => a.avg - b.avg)[0]; if (pas.id !== potw?.id) funny.push(A("passenger", "🚌", "The Passenger", [pas.id], `${pas.avg.toFixed(1)}%`, `avg rating · ${pas.wins} wins anyway`, `**${wkName(pas.id)}** · avg **${pas.avg.toFixed(1)}%** but still got ${pas.wins} wins - thanks, team`, true)); }

  // ---- totals + text ----
  const tot = { games: games.length, wins: sqW, losses: sqL, civil, secs: sqSecs,
    kills: active.reduce((t, p) => t + p.k, 0), souls: active.reduce((t, p) => t + p.souls, 0),
    badges: active.reduce((t, p) => t + p.badges.length, 0), brawls: brawlIds.size, not_scored: notScoredGames };
  const prev = which === "last" ? (postState?.posted_for === lastFri ? postState.prev_summary : postState?.posted_for === lastFri - WEEK_S ? postState.summary : null) : null;
  const delta = (k) => prev && prev[k] != null && tot[k] !== prev[k] ? ` (${tot[k] > prev[k] ? "▲" : "▼"}${Math.abs(tot[k] - prev[k])})` : "";
  const wr = tot.wins + tot.losses ? Math.round(100 * tot.wins / (tot.wins + tot.losses)) : 0;
  const period = `${dayMonth(S)} – ${dayMonth(Math.min(E, nowS) - 1)}`;
  const headline = tot.games
    ? [`**${tot.games} games**${delta("games")} · **${tot.wins}–${tot.losses}** (${wr}%)${tot.civil ? ` · ${tot.civil} squad-vs-squad` : ""} · **${fmtHours(tot.secs)}** played`,
       `💥 **${fmtNum(tot.kills)}** kills${delta("kills")} · 💰 **${fmtBig(tot.souls)}** souls · 🎖️ **${tot.badges}** new badges${tot.brawls ? ` · 🥊 ${tot.brawls} Street Brawls` : ""}`].join("\n")
    : "No squad games this week.";
  const playerLines = active.slice().sort((a, b) => b.avg - a.avg).map(p => {
    const emotes = Object.entries(p.heroes).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h]) => heroEmojiTag(h)).filter(Boolean).join("");
    return `${emotes ? emotes + " " : ""}**${wkName(p.id)}** · ${p.games} games · ${p.wins}–${p.games - p.wins} · avg ${p.avg.toFixed(1)}% · KDA ${p.d ? ((p.k + p.a) / p.d).toFixed(2) : (p.k + p.a)}${p.rp ? ` · ${p.rp > 0 ? "+" : ""}${p.rp} RP` : ""}`;
  });
  const missing = squadIds.filter(id => !P[id].games).map(wkName);
  return {
    week: which, period, start: S, end: E, games_counted: tot.games, log_complete: !!log.seed?.done,
    summary: tot, previous_summary: prev || null,
    title: which === "current" ? `The Fairfax Weekly · so far (${period})` : `The Fairfax Weekly · ${period}`,
    headline_text: headline,
    awards_text: serious.map(a => a.line).join("\n") || "—",
    funny_text: funny.map(a => a.line).join("\n") || "—",
    players_text: playerLines.join("\n") + (missing.length ? `\n-# no games: ${missing.join(", ")}` : ""),
    player_of_the_week: potw ? { account_id: potw.id, nickname: wkName(potw.id), avg_rating: Math.round(potw.avg * 10) / 10, games: potw.games, wins: potw.wins } : null,
    awards: serious, funny_awards: funny,
    players: Object.fromEntries(squadIds.map(id => [id, P[id]])),
    note: "Street Brawl isn't in the ratings or awards (only the Street Brawl count). Week = Friday 11:00 to Friday 11:00 (UTC+3)."
  };
}

// One player's week, for a "my week" button.
function weeklyPlayerView(rep, id, origin = PUBLIC_ORIGIN) {
  const p = rep.players[id];
  const won = [...rep.awards, ...rep.funny_awards].filter(a => a.who.includes(id));
  const best = p.best;
  const bestImg = best ? gameImageUrls(best.g.id, id, origin) : null;
  return {
    player: wkName(id), account_id: id, period: rep.period, games: p.games, wins: p.wins, losses: p.games - p.wins,
    win_rate: p.games ? Math.round(1000 * p.wins / p.games) / 10 : null, avg_rating: p.games ? Math.round(p.avg * 10) / 10 : null,
    kda: p.d ? Math.round(100 * (p.k + p.a) / p.d) / 100 : null, kills: p.k, deaths: p.d, assists: p.a, hours: Math.round(p.secs / 360) / 10,
    rank_points: p.rp, street_brawls: p.brawls, mvps: p.mvp,
    embed_title: `${wkName(id)}'s week · ${rep.period}`,
    embed_description: p.games ? [
      `**${p.games} games** · **${p.wins}–${p.games - p.wins}** · avg rating **${p.avg.toFixed(1)}%** · KDA **${p.d ? ((p.k + p.a) / p.d).toFixed(2) : p.k + p.a}**`,
      `💥 ${p.k} kills · 💀 ${p.d} deaths · ⏱️ ${fmtHours(p.secs)}${p.rp ? ` · ${p.rp > 0 ? "📈 +" : "📉 "}${p.rp} RP` : ""}${p.brawls ? ` · 🥊 ${p.brawls} Street Brawls` : ""}`,
      best ? `🎯 Best game: **${best.r.rating.toFixed(1)}%** on ${heroName(best.r.hero_id)} · ${best.r.kills}/${best.r.deaths}/${best.r.assists}` : null,
      p.badges.length ? `🎖️ New badges: ${p.badges.slice().sort((a, b) => b.order - a.order).map(b => `${b.emoji} ${b.name}`).join(", ")}` : null,
      won.length ? `\n**Awards this week**\n${won.map(a => a.line).join("\n")}` : null
    ].filter(Boolean).join("\n") : "No games this week.",
    awards_won: won.map(a => `${a.emoji} ${a.title}`),
    best_game_image_url: bestImg?.image || null, best_game_page_url: bestImg?.page || null,
    week_image_url: playerImageUrl("week_image", SQUAD_MAP[id] || id, origin, rep.week),
    embed_thumbnail_url: evenThumb(SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL)
  };
}

function weeklyImageUrls(which, origin = PUBLIC_ORIGIN, stamp = 0) {
  const w = which === "current" ? "&week=current" : "";
  return { report: posterImageUrl(origin, `type=leaderboard_svg&board=weekly_report${w}`, stamp), funny: posterImageUrl(origin, `type=leaderboard_svg&board=weekly_funny${w}`, stamp) };
}

function buildWeeklyPost(rep, origin = PUBLIC_ORIGIN, stamp = 0) {
  const imgs = weeklyImageUrls(rep.week, origin, stamp);
  let desc = [rep.headline_text, "", "**🏆 Awards**", rep.awards_text, "", "**🎭 Hall of Fame & Shame**", rep.funny_text, "", "**📋 The squad**", rep.players_text].join("\n");
  if (desc.length > 4000) desc = desc.slice(0, 3990) + "…";
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      { title: `📰 ${rep.title}`, url: imgs.report, description: desc, color: 0xD4A62A, image: { url: imgs.report },
        footer: { text: "Fairfax Industries · every Friday" }, timestamp: new Date(rep.end * 1000).toISOString() },
      { color: 0xD4A62A, image: { url: imgs.funny } }
    ]
  };
}

// cron: an hour after the Friday checkpoint, when the late games are in. The week's totals are written down once, so the next report can compare
// itself with them, and the paper goes out to Discord (when teacup switched it on before it was due)
async function newsWeekly(env, ctx, idx) {
  const kv = env.DEADLOCK_KV || env.KV, lastFri = getLastFridayCheckpointSeconds(), now = Date.now() / 1000; if (!kv || now - lastFri < 3600 || now - lastFri > 36 * 3600) return;
  let state = null; try { state = JSON.parse((await kv.get(WEEKLY_POST_KEY)) || "null"); } catch (e) {}
  const on = newsSince(await siteBook(env), "weekly"), key = `weekly:${lastFri}`, due = on && on <= lastFri + 3600 && (await wireAsk(env, { a: "fresh", keys: [key] })).keys?.length; if (state?.posted_for === lastFri && !due) return;
  if (!(await seedWeekLog(env, ctx, idx)).seed?.done) return; const rep = await buildWeeklyReport(env, ctx, "last");
  if (state?.posted_for !== lastFri) await kv.put(WEEKLY_POST_KEY, JSON.stringify({ posted_for: lastFri, summary: rep.summary, prev_summary: state?.summary ?? null }));
  if (due) { const r = await wireAsk(env, { a: "send", kind: "weekly", key, x: wireWeekly(rep, PUBLIC_ORIGIN, lastFri) }); if (r.error) log("NEWS", `weekly: ${r.error}`); }
}

// ?type=weekly_report                    - last week's report (text for the bot + image links)
// ?type=weekly_report&week=current       - this week so far
// ?type=weekly_report&player=zes         - one player's week
async function handleWeeklyReport(url, env, ctx, headers) {
  const which = url.searchParams.get("week") === "current" ? "current" : "last";
  const rep = await buildWeeklyReport(env, ctx, which);
  const stamp = num(BADGE_INDEX_MEM?.cursor) + num(BADGE_INDEX_MEM?.gap_filled);
  const who = url.searchParams.get("player");
  if (who) {
    const id = resolveSquadIdentifier(who);
    if (!id) return new Response(JSON.stringify({ error: `"${who}" isn't a squad member. Use one of: ${Object.values(SQUAD_MAP).join(", ")}.` }), { status: 400, headers });
    return new Response(JSON.stringify(weeklyPlayerView(rep, id, url.origin)), { headers: { ...headers, "Cache-Control": "no-store" } });
  }
  const post = buildWeeklyPost(rep, url.origin, stamp);
  const { players, awards, funny_awards, ...rest } = rep;
  const imgs = weeklyImageUrls(which, url.origin, stamp);
  return new Response(JSON.stringify({
    ...rest,
    report_image_url: imgs.report, funny_image_url: imgs.funny,
    embed_title: post.embeds[0].title, embed_description: post.embeds[0].description, embed_color_int: post.embeds[0].color,
    awards: awards.map(({ who, ...a }) => ({ ...a, who: who.map(wkName) })), funny_awards: funny_awards.map(({ who, ...a }) => ({ ...a, who: who.map(wkName) })),
    // one row per player, for the website's squad table
    squad_table: squadIds.map(id => { const p = players[id] || {}; const g = num(p.games); return {
      name: wkName(id), games: g, wins: num(p.wins), avg_rating: g ? Math.round(num(p.avg) * 10) / 10 : null,
      kda: g ? (num(p.d) ? Math.round(100 * (num(p.k) + num(p.a)) / num(p.d)) / 100 : num(p.k) + num(p.a)) : null,
      hours: Math.round(num(p.secs) / 360) / 10, rank_points: num(p.rp), mvps: num(p.mvp), new_badges: (p.badges || []).length,
      top_heroes: Object.entries(p.heroes || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h, c]) => ({ hero: heroName(Number(h)), hero_image: heroArt(Number(h), "card"), games: c }))
    }; })
  }), { headers: { ...headers, "Cache-Control": "no-store" } });
}

// The two Friday images: the report (headline numbers, Player of the Week, six awards)
// and the Hall of Fame & Shame (nine funny awards).
async function buildWeeklyPosterSvg(board, kit, want, env, ctx, which) {
  const { K, T, cut, seal, SERIF } = kit;
  const rep = await buildWeeklyReport(env, ctx, which);
  const imgs = await posterImages(env, want);
  const cellOf = a => ({ title: a.title, who: a.who, name: a.name, big: a.big, detail: a.detail, shame: a.shame });
  const meta = [rep.period, which === "current" ? "this week so far" : "Friday to Friday"];
  if (board === "weekly_funny") {
    const cells = rep.funny_awards.slice(0, 9).map(cellOf);
    while (cells.length < 9) cells.push({ title: "—", who: [], name: "Nobody", big: "—", detail: "nothing silly happened (yet)" });
    return kit.finish(kit.header("HALL OF FAME & SHAME", `The Fairfax Weekly · ${rep.period}`, meta) + posterAwardWall(kit, imgs, cells));
  }
  let s = kit.header("THE FAIRFAX WEEKLY", which === "current" ? `This week so far · ${rep.period}` : `Squad report · ${rep.period}`, meta);
  // headline strip
  const t = rep.summary, prev = rep.previous_summary;
  const wrTxt = t.wins + t.losses ? `${Math.round(100 * t.wins / (t.wins + t.losses))}%` : "—";
  const boxes = [["Games", `${t.games}`, "games"], ["Record", `${t.wins}–${t.losses}`, null], ["Win rate", wrTxt, null],
    ["Hours", (t.secs / 3600).toFixed(1), null], ["Kills", fmtNum(t.kills), "kills"], ["New badges", `${t.badges}`, "badges"]];
  const y0 = 196, bw = (PW - 2 * PM - 5 * 18) / 6;
  boxes.forEach(([lab, val, key], i) => {
    const x = PM + i * (bw + 18);
    s += `<rect x="${x}" y="${y0}" width="${bw}" height="118" rx="8" fill="${K.card}" stroke="${K.rule}" stroke-width="1.6"/>`
      + T(x + 20, y0 + 36, lab.toUpperCase(), { size: 19, ls: 2, fill: K.faint }) + T(x + 20, y0 + 94, val, { font: MONO_FONT, size: 50 });
    if (key && prev && prev[key] != null && prev[key] !== t[key]) {
      const up = t[key] > prev[key];
      s += T(x + bw - 18, y0 + 94, `${up ? "▲" : "▼"} ${Math.abs(t[key] - prev[key])}`, { anchor: "end", font: MONO_FONT, size: 22, fill: up ? K.win : K.loss });
    }
  });
  // Player of the Week
  const py = y0 + 118 + 32, pw = 600, ph = PH - 70 - py;
  const potwA = rep.awards.find(a => a.key === "potw"), potw = rep.player_of_the_week;
  s += `<rect x="${PM + 6}" y="${py + 8}" width="${pw}" height="${ph}" rx="12" fill="#3B2A1A" opacity="0.3"/><rect x="${PM}" y="${py}" width="${pw}" height="${ph}" rx="12" fill="#2A1C13"/>`;
  if (potw) {
    const id = potw.account_id, photoH = ph - 230;
    const P = rep.players[id];
    s += kit.sunburst(PM + 16, py + 16, pw - 32, photoH, "#D4A62A", 8) + kit.photo(imgs[photoKey(id)], potw.nickname, PM + 16, py + 16, pw - 32, photoH, 8)
      + `<rect x="${PM + 16}" y="${py + 16 + photoH}" width="${pw - 32}" height="2" fill="${K.brass}"/>`
      + seal(PM + pw - 86, py + 86, 62, "#D4A62A", "#1C140D") + T(PM + pw - 86, py + 104, "★", { anchor: "middle", size: 54, fill: "#2A1505" })
      + `<rect x="${PM + 32}" y="${py + photoH + 36}" width="${Math.ceil(boldTextWidth("PLAYER OF THE WEEK", 22) + 18 * 2.5 + 32)}" height="40" rx="4" fill="${K.gold}"/>` + T(PM + 48, py + photoH + 64, "PLAYER OF THE WEEK", { size: 22, ls: 2.5, fill: "#2A1505" })
      + T(PM + 32, py + photoH + 140, cut(potw.nickname, 12), { font: SERIF, size: 66, fill: K.white })
      + T(PM + 34, py + photoH + 186, `avg ${potw.avg_rating.toFixed(1)}% · ${potw.games} games · ${potw.wins}–${potw.games - potw.wins}`, { font: SERIF, italic: true, weight: "normal", size: 28, fill: K.brassLt })
      + (P?.best ? T(PM + 34, py + photoH + 218, `best: ${P.best.r.rating.toFixed(1)}% on ${heroName(P.best.r.hero_id)} · ${P.best.r.kills}/${P.best.r.deaths}/${P.best.r.assists}`, { font: MONO_FONT, weight: "normal", size: 21, fill: K.paper2 }) : "");
  } else s += T(PM + pw / 2, py + ph / 2, "No games this week", { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 34, fill: K.brassLt });
  s += `<rect x="${PM}" y="${py}" width="${pw}" height="${ph}" rx="12" fill="none" stroke="${K.brass}" stroke-width="5"/>`;
  // six awards beside it
  const cells = rep.awards.filter(a => a !== potwA).slice(0, 6).map(cellOf);
  while (cells.length < 6) cells.push({ title: "—", who: [], name: "Nobody", big: "—", detail: "not enough games" });
  const gx = PM + pw + 40;
  s += posterAwardWall(kit, imgs, cells, { x: gx, y: py, w: PW - PM - gx, h: ph, cols: 2, rows: 3 });
  return kit.finish(s);
}

// ============================================================
// MATCH HISTORY PAGES - 10 games per page, as an image + JSON for the bot
// ============================================================
//   ?type=history_image&player=zes&page=2   -> the image (games 11-20)
//   ?type=history_page&player=zes&page=2    -> JSON: page numbers, prev/next links, each game's match image link
// Games come from the match history (all modes) plus anything newer the 10-minute scan found.
// Ratings + Valve MVP come from the rating map (KV "rating_map:v1"): every rated squad game,
// kept up to date by the scan and first built from the badge lab + week log.
//   { v: 1, m: { account_id: { match_id: code } } }   code = rating*100 (rounded to 0.1) + flag (1 MVP, 2 key player)
const RATING_MAP_KEY = "rating_map:v1";
const HISTORY_PAGE_SIZE = 10;
const ratingCode = row => Math.round(num(row[LI.rating]) * 10) * 10 + (row[LI.mvp] ? 1 : row[LI.key] ? 2 : 0);
const decodeRating = c => c == null ? null : { rating: Math.floor(c / 10) / 10, mvp: c % 10 === 1, key: c % 10 === 2 };

async function appendRatingMap(kv, entries) {
  let map = null;
  try { const raw = await kv.get(RATING_MAP_KEY); map = raw ? JSON.parse(raw) : null; } catch (e) {}
  if (!map || map.v !== 1) return; // not built yet - the first build reads everything anyway
  for (const [id, mid, code] of entries) (map.m[id] || (map.m[id] = {}))[mid] = code;
  await kv.put(RATING_MAP_KEY, JSON.stringify(map));
}

async function getRatingMap(env, idx) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return { v: 1, m: {} };
  try { const raw = await kv.get(RATING_MAP_KEY); if (raw) { const m = JSON.parse(raw); if (m?.v === 1) return m; } } catch (e) {}
  // first build: every game the badge lab rated, the week log, and the latest scanned games
  const map = { v: 1, m: {} };
  const put = (id, mid, code) => { (map.m[id] || (map.m[id] = {}))[mid] = code; };
  try {
    const raw = await kv.get(LAB_KEY), lab = raw ? JSON.parse(raw) : null;
    if (lab?.v === 2 && Array.isArray(lab.rows)) for (const a of lab.rows) put(String(a[0]), num(a[1]), ratingCode(a.slice(2)));
  } catch (e) {}
  try {
    const log = await readWeekLog(kv);
    for (const g of Object.values(log?.games || {})) for (const [id, row] of g.r) put(String(id), g.id, ratingCode(row));
  } catch (e) {}
  for (const e of idx?.recent || []) for (const r of e.rows) if (map.m[r.id]?.[e.match_id] == null) put(String(r.id), e.match_id, Math.round(num(r.rating) * 10) * 10);
  try { await kv.put(RATING_MAP_KEY, JSON.stringify(map)); } catch (e) {}
  return map;
}

async function buildHistoryPage(accountId, page, env, ctx, origin = PUBLIC_ORIGIN) {
  const [idx, histRes] = await Promise.all([
    updateBadgeIndex(env, ctx, -1),
    freshHistory(accountId, env, ctx).catch(() => ({}))
  ]);
  const rmap = await getRatingMap(env, idx);
  const all = withFreshSquadGames(extractMatchList(histRes?.data), accountId, idx);
  const pages = Math.max(1, Math.ceil(all.length / HISTORY_PAGE_SIZE));
  const p = Math.min(Math.max(1, page), pages);
  const mine = rmap.m?.[accountId] || {};
  const games = all.slice((p - 1) * HISTORY_PAGE_SIZE, p * HISTORY_PAGE_SIZE).map((m, i) => {
    const brawl = isStreetBrawlMatch(m), won = matchWon(m), ns = notScored(m.player_match_outcome);
    const rt = brawl ? null : decodeRating(mine[num(m.match_id)]) || (ratingFromIndex(idx, accountId, m.match_id) != null ? { rating: ratingFromIndex(idx, accountId, m.match_id) } : null);
    const mode = brawl ? "Street Brawl" : m.from_badge_scan ? "Normal" : isRankedMatch(m) ? "Ranked" : (MATCH_MODE_NAMES[m.match_mode] || "Normal");
    const img = gameImageUrls(m.match_id, accountId, origin);
    return {
      n: (p - 1) * HISTORY_PAGE_SIZE + i + 1, match_id: String(m.match_id), hero_id: m.hero_id, hero: heroName(m.hero_id), hero_emoji: heroEmojiTag(m.hero_id), hero_image: heroArt(m.hero_id, "card"),
      won, not_scored: ns, result: ns ? "Not scored" : won ? "Win" : "Loss", kills: num(m.player_kills), deaths: num(m.player_deaths), assists: num(m.player_assists),
      kda_line: `${num(m.player_kills)}/${num(m.player_deaths)}/${num(m.player_assists)}`,
      rating: rt ? rt.rating : null, grade: rt ? gradeFor(rt.rating).grade : null, grade_color: rt ? gradeFor(rt.rating).grade_color : null, mvp: !!rt?.mvp, key_player: !!rt?.key,
      mode, street_brawl: brawl, rank_change: Number.isFinite(m.ranked_delta) ? m.ranked_delta : null,
      souls: m.net_worth != null ? num(m.net_worth) : null, duration: fmtTime(num(m.match_duration_s)), start_time: m.start_time ? unixTime(m.start_time) : null,
      // recent games: "3 h ago"; older than a month: the date and how long ago ("8 Jun 2024 – 257 days ago")
      when: (() => { const st = unixTime(m.start_time); return !st ? null : Date.now() / 1000 - st > 30 * 86400 ? `${new Date(st * 1000).toUTCString().slice(5, 16).replace(/^0/, "")} – ${agoText(st)}` : agoText(st); })(), match_image_url: brawl ? null : img.image, match_page_url: brawl ? null : img.page
    };
  });
  return { account_id: accountId, player: SQUAD_MAP[accountId] || accountId, page: p, pages, total_games: all.length, per_page: HISTORY_PAGE_SIZE, games };
}

// ---- Player page data for the website ----
// Every game a player has on record, compact, so the page can sort and filter all of them.
// games: [match_id, start, hero_id, won, k, d, a, souls, duration_s, mode (1 ranked, 0 normal, 2 other, 3 street brawl), rating|null, rank_change|null, mvp (1 MVP, 2 key player),
//         rank badge shown in that ranked game (rank*10+subrank, e.g. 71 = Emissary 1)|null,
//         not scored (1 = Valve didn't count it: neither a win nor a loss; "won" still says whether their team won),
//         left (1 = they abandoned the game: Valve gives no ranked hero points for it),
//         ranked hero points the game gave on that hero (0, 1 or 2; see heroPointsFor),
//         called off (1 = the whole match wasn't scored: not a game played at all; see calledOff)]
// live = false: use the stored match list, never ask deadlock-api for a new one (the cron's boards use this;
// a live list per player per run would blow through deadlock-api's hourly limit)
async function buildHistoryAll(accountId, env, ctx, live = true) {
  const [idx, histRes] = await Promise.all([updateBadgeIndex(env, ctx, -1),
    (live ? freshHistory(accountId, env, ctx) : getEndpointData(`history:${accountId}`, historyUrl(accountId), CONFIG.TTL.HISTORY, env, ctx, false, null, { staleOk: true })).catch(() => ({}))]);
  const rmap = await getRatingMap(env, idx);
  const all = withFreshSquadGames(extractMatchList(histRes?.data), accountId, idx), mine = rmap.m?.[accountId] || {}, heroes = {};
  const voided = await nsMatchLevel(env, ctx, all).catch(() => null);
  const games = all.map(m => {
    const brawl = isStreetBrawlMatch(m);
    const rt = brawl ? null : decodeRating(mine[num(m.match_id)]) || (ratingFromIndex(idx, accountId, m.match_id) != null ? { rating: ratingFromIndex(idx, accountId, m.match_id) } : null);
    const hid = num(m.hero_id); if (!heroes[hid]) heroes[hid] = [heroName(hid), heroArt(hid, "card"), heroArt(hid, "won"), heroArt(hid, "lost")];
    const mode = brawl ? 3 : m.from_badge_scan ? (isRankedMatch(m) ? 1 : 0) : isRankedMatch(m) ? 1 : (m.match_mode === 1 || m.match_mode == null) ? 0 : 2;
    return [String(m.match_id), m.start_time ? unixTime(m.start_time) : 0, hid, matchWon(m) ? 1 : 0, num(m.player_kills), num(m.player_deaths), num(m.player_assists),
      m.net_worth != null ? num(m.net_worth) : null, num(m.match_duration_s), mode, rt ? Math.round(rt.rating * 10) / 10 : null,
      Number.isFinite(m.ranked_delta) ? m.ranked_delta : null, rt?.mvp ? 1 : rt?.key ? 2 : 0,
      mode === 1 && num(m.ranked_display_badge) > 0 ? num(m.ranked_display_badge) : null, notScored(m.player_match_outcome) ? 1 : 0,
      leftGame(m.player_match_outcome) || num(m.abandoned_time_s) > 0 ? 1 : 0, heroPointsFor(m, voided), calledOff(m, voided) ? 1 : 0];
  });
  return { player: SQUAD_MAP[accountId], account_id: accountId, heroes, games };
}
// The items a player finished with in each of up to 25 games, in the order they were bought.
// One light call for all of them; a finished game never changes, so each is kept in memory.
async function buildHistoryItems(accountId, ids, env, ctx) {
  // only games this player really played: random ids can't be used to spend the API budget
  const hist = await freshHistory(accountId, env, ctx).catch(() => ({}));
  const known = new Set(extractMatchList(hist?.data).map(m => String(m.match_id)));
  if (known.size) ids = ids.filter(id => known.has(String(id)));
  const out = {}, need = [];
  for (const id of ids) { const c = memoryCache.get(`hitems:${accountId}:${id}`); if (c) out[id] = c; else need.push(id); }
  if (need.length) {
    const [{ map: itemAssetMap }, res] = await Promise.all([getItemAssetsMap(env, ctx),
      siteTimeout(fetch(`${API_BASE}/matches/metadata?match_ids=${need.join(",")}&account_ids=${accountId}&only_filtered_players=true&include_player_items=true&include_info=false&limit=${need.length}`, { headers: API_HEADERS }), 9000, null)]);
    const list = res && res.ok ? await res.json().catch(() => []) : [];
    for (const m of Array.isArray(list) ? list : []) {
      const mid = String(m.match_id ?? m.match_info?.match_id ?? "");
      const pl = (m.players || m.match_info?.players || []).find(x => String(x.account_id) === String(accountId));
      if (!mid || !pl) continue;
      const items = buildPlayerItemBuild(pl.items || [], itemAssetMap).sort((a, b) => (a.bought_at_s ?? 1e9) - (b.bought_at_s ?? 1e9))
        .map(it => ({ name: it.item_name, image: it.item_image_png || it.item_image || null, slot: it.item_slot, tier: it.item_tier ?? null, at: it.bought_at_formatted || null, s: it.bought_at_s ?? null, cost: it.item_cost ?? null }));
      out[mid] = items; memoryCache.set(`hitems:${accountId}:${mid}`, items);
    }
  }
  return { items: out };
}
// Every stat with its average: this player, the whole squad, and everyone at the player's rank,
// plus per-hero numbers. Asked of deadlock-api's analytics once an hour per player.
async function buildPlayerStats(accountId, env, ctx) {
  const key = `pstats:${accountId}`, hit = memoryCache.get(key);
  if (hit && Date.now() - hit.t < 3600000) return hit.body;
  const rankLb = await siteTimeout(getCachedLeaderboard("rank", env, ctx), 4000, []);
  const rk = (Array.isArray(rankLb) ? rankLb : []).find(r => String(r.account_id) === String(accountId)) || {};
  const tier = num(rk.ranked_rank);
  const get = async (q, ms = 12000) => { const r = await siteTimeout(fetch(`${API_BASE}/${q}`, { headers: API_HEADERS }), ms, null); return r && r.ok ? r.json().catch(() => null) : null; };
  const squadKey = "pstats:squad", sq = memoryCache.get(squadKey);
  const [me, squad, rank, heroes] = await Promise.all([
    get(`analytics/player-stats/metrics?account_ids=${accountId}&game_mode=normal`),
    sq && Date.now() - sq.t < 3600000 ? sq.v : get(`analytics/player-stats/metrics?account_ids=${squadIds.join(",")}&game_mode=normal`),
    tier > 0 ? get(`analytics/player-stats/metrics?game_mode=normal&min_average_badge=${tier * 10 + 1}&max_average_badge=${tier * 10 + 6}&min_unix_timestamp=${Math.floor(Date.now() / 1000) - 30 * 86400}`) : null,
    get(`players/hero-stats?account_ids=${accountId}&game_mode=normal`)
  ]);
  if (squad && !sq) memoryCache.set(squadKey, { t: Date.now(), v: squad });
  const body = { player: SQUAD_MAP[accountId], rank_label: tier > 0 ? RANK_NAMES[tier] || null : null, metrics: { me, squad, rank },
    heroes: (Array.isArray(heroes) ? heroes : []).map(h => ({ ...h, name: heroName(h.hero_id), image: heroArt(h.hero_id, "card") })) };
  if (me) memoryCache.set(key, { t: Date.now(), body });
  return body;
}

// History pages only change when a new game comes in, so the picture is kept for an hour (instead of
// 10 minutes) unless a new game changes the link first; q=82 makes the file about a third smaller.
const historyImageUrl = (origin, nick, page, stamp) => posterImageUrl(origin, `type=history_svg&player=${nick}&page=${page}`, stamp, { bucketMs: 3600000, q: 82 });

// ---- Finished history pictures, saved by the worker itself ----
// Discord used to fetch the picture from the image service, which often had to draw it again from scratch
// in another location - slow enough that Discord gave up (empty embed). Now the worker draws the page,
// keeps the finished JPG in KV, and the bot's image link points at api.fairfaxstats.com, which hands the
// file straight over. Key: player + page + newest game + 3-hour window ("3 h ago" stays about right).
const histJpgKey = (id, page, stamp) => `histjpg:v1:${id}:${page}:${stamp}:${Math.floor(Date.now() / 10800000)}`;
const histJpgUrl = (origin, key) => `${origin}/?type=history_jpg&k=${encodeURIComponent(key)}`;
const fetchBytes = (u, ms) => { const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  return fetch(u, { signal: c.signal, cf: { cacheTtl: 600 } }).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null).finally(() => clearTimeout(t)); };
async function saveHistoryJpg(env, origin, id, page, stamp, ms = 9000) {
  const kv = env?.DEADLOCK_KV || env?.KV;
  if (!kv || !page) return null;
  const key = histJpgKey(id, page, stamp), link = histJpgUrl(origin, key);
  if (memoryCache.get(key) === 1) return link;
  try { const have = await kv.get(key, { type: "stream" }); if (have) { try { await have.cancel?.(); } catch (e) {} memoryCache.set(key, 1); return link; } } catch (e) {}
  const src = historyImageUrl(origin, encodeURIComponent(SQUAD_MAP[id] || id), page, stamp);
  let bytes = await fetchBytes(src, ms);
  if (!(bytes && bytes.byteLength > 20000)) bytes = await fetchBytes(src, ms); // one retry
  if (!(bytes && bytes.byteLength > 20000)) return null;
  try { await kv.put(key, bytes, { expirationTtl: 2 * 86400 }); memoryCache.set(key, 1); return link; } catch (e) { return null; } // e.g. daily KV write limit: fall back to the image-service link
}

// After the scan finds new games, draw page 1 of those players' history right away,
// so the first person to open it doesn't wait for the drawing.
async function warmHistoryForNewGames(env, ctx, idx) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv || !idx?.cursor) return;
  const last = num(await kv.get("hist_warm:last").catch(() => 0));
  if (last === num(idx.cursor)) return;
  const ids = [...new Set((idx.recent || []).filter(e => e.match_id > last).flatMap(e => e.rows.map(r => String(r.id))))].filter(id => SQUAD_MAP[id]);
  await kv.put("hist_warm:last", String(idx.cursor)).catch(() => {});
  if (!last) return; // first run: just remember where we are
  const jobs = ids.slice(0, 5).map(id => saveHistoryJpg(env, PUBLIC_ORIGIN, id, 1, num(idx.cursor), 15000));
  if (jobs.length && ctx?.waitUntil) ctx.waitUntil(Promise.all(jobs));
}

function historyLinks(accountId, h, origin, stamp) {
  const nick = encodeURIComponent(SQUAD_MAP[accountId] || accountId);
  const img = n => historyImageUrl(origin, nick, n, stamp);
  const json = n => `${origin}/?type=history_page&player=${nick}&page=${n}`;
  return { image: img(h.page), prev: h.page > 1 ? h.page - 1 : null, next: h.page < h.pages ? h.page + 1 : null, img, json };
}

async function buildHistorySvg(accountId, page, env, ctx) {
  const kit = posterKit();
  const { K, T, cut, pic, seal, SERIF } = kit;
  const [h, rankLb] = await Promise.all([buildHistoryPage(accountId, page, env, ctx), getCachedLeaderboard("rank", env, ctx).catch(() => [])]);
  const rk = (rankLb || []).find(r => r.account_id === accountId) || {};
  const want = { p: { url: SQUAD_PHOTOS[accountId], w: 512 }, r: rk.rank_image ? { url: rk.rank_image, w: 128 } : null };
  h.games.forEach((g, i) => { const u = heroArt(g.hero_id, "card"); if (u) want[`g${i}`] = { url: u, w: 128 }; });
  const imgs = await posterImages(env, want);
  const first = (h.page - 1) * HISTORY_PAGE_SIZE + 1, last = first + h.games.length - 1;
  let s = kit.header("MATCH HISTORY", `${h.player} · games ${h.games.length ? `${first}–${last}` : "—"} of ${h.total_games}`, [`Page ${h.page} / ${h.pages}`, posterDate()]);

  // ---- left: who + this page in numbers ----
  const lx = PM, ly = 196, lw = 470, lh = PH - 70 - ly, photoH = lh - 430;
  s += `<rect x="${lx + 6}" y="${ly + 8}" width="${lw}" height="${lh}" rx="12" fill="#3B2A1A" opacity="0.3"/><rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="12" fill="#2A1C13"/>`
    + kit.sunburst(lx + 16, ly + 16, lw - 32, photoH, "#C8A24A", 8) + kit.photo(imgs.p, h.player, lx + 16, ly + 16, lw - 32, photoH, 8)
    + `<rect x="${lx + 16}" y="${ly + 16 + photoH}" width="${lw - 32}" height="2" fill="${K.brass}"/>`
    + T(lx + 30, ly + photoH + 86, cut(h.player, 11), { font: SERIF, size: 58, fill: K.white })
    + T(lx + 32, ly + photoH + 126, rk.rank_name ? `${rk.rank_name}${rk.rank_points != null ? ` · ${fmtNum(rk.rank_points)} pts` : ""}` : "Unranked", { font: SERIF, italic: true, weight: "normal", size: 26, fill: K.brassLt });
  if (imgs.r) s += `<image href="${imgs.r}" x="${lx + lw - 118}" y="${ly + photoH + 38}" width="92" height="92" preserveAspectRatio="xMidYMid meet"/>`;
  const gs = h.games, sc = gs.filter(g => !g.not_scored), w = sc.filter(g => g.won).length, rated = gs.filter(g => g.rating != null);
  const k = gs.reduce((t, g) => t + g.kills, 0), d = gs.reduce((t, g) => t + g.deaths, 0), a = gs.reduce((t, g) => t + g.assists, 0);
  const stats = [["Record", sc.length ? `${w}–${sc.length - w}` : "—"], ["Avg rating", rated.length ? `${(rated.reduce((t, g) => t + g.rating, 0) / rated.length).toFixed(1)}%` : "—"],
    ["KDA", d ? ((k + a) / d).toFixed(2) : gs.length ? `${k + a}` : "—"], ["MVPs", `${gs.filter(g => g.mvp).length}`]];
  stats.forEach(([lab, val], i) => {
    const cx = lx + 30 + (i % 2) * 210, cy = ly + photoH + 160 + Math.floor(i / 2) * 112;
    s += `<rect x="${cx}" y="${cy}" width="190" height="96" rx="8" fill="#3A2A1C" stroke="${K.brass}" stroke-width="1.4"/>`
      + T(cx + 16, cy + 30, lab.toUpperCase(), { size: 16, ls: 2, fill: K.brassLt }) + T(cx + 16, cy + 78, val, { font: MONO_FONT, size: 38, fill: K.white });
  });
  // form strip: this page's ten results at a glance, newest on the left
  { const sq = 26, gp = 8, fw = gs.length * sq + (gs.length - 1) * gp, fx = lx + (lw - fw) / 2, fy = ly + lh - 48;
    gs.forEach((g, i) => { s += `<rect x="${fx + i * (sq + gp)}" y="${fy}" width="${sq}" height="${sq}" rx="5" fill="${g.not_scored ? K.faint : g.won ? K.win : K.loss}" stroke="${K.brass}" stroke-opacity="0.5"/>`; }); }
  s += `<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="12" fill="none" stroke="${K.brass}" stroke-width="5"/>`;

  // ---- right: the ten games ----
  const rx = lx + lw + 40, rw = PW - PM - rx, headH = 36, top = ly + headH, rowH = (PH - 70 - top) / HISTORY_PAGE_SIZE, ph = rowH - 14;
  // the game-number column grows with the biggest number on the page (#1 ... #1052), so it never runs into the stripe
  const numW = Math.ceil(`#${(h.page - 1) * HISTORY_PAGE_SIZE + Math.max(1, gs.length)}`.length * 0.602 * 24);
  const sx = rx + 18 + numW + 14;
  const col = { n: rx + 18, strip: sx, pic: sx + 18, name: sx + 34 + ph, kda: rx + rw * 0.47, souls: rx + rw * 0.60, rating: rx + rw * 0.77, res: rx + rw - 128, };
  // column headers
  { const hy = ly + 24, ho = { size: 17, ls: 3, fill: K.faint };
    s += T(col.n, hy, "#", ho) + T(col.pic, hy, "HERO", ho) + T(col.kda, hy, "K / D / A", { ...ho, anchor: "middle" }) + T(col.souls, hy, "SOULS · TIME", { ...ho, anchor: "middle" })
      + T(col.rating + 70, hy, "RATING", { ...ho, anchor: "end" }) + T(col.res + 52, hy, "RESULT", { ...ho, anchor: "middle" })
      + `<rect x="${rx}" y="${ly + headH - 4}" width="${rw}" height="1.5" fill="${K.rule}"/>`; }
  if (!gs.length) s += T(rx + rw / 2, top + 200, "No games on this page.", { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 34, fill: K.muted });
  gs.forEach((g, i) => {
    const y = top + i * rowH, mid = y + rowH / 2, c = g.not_scored ? K.faint : g.won ? K.win : K.loss;
    s += `<rect x="${rx}" y="${y + 3}" width="${rw}" height="${rowH - 6}" rx="8" fill="${i % 2 ? K.card : K.paper3}" stroke="${K.rule}" stroke-width="1" stroke-opacity="0.6"/>`
      + T(col.n, mid + 10, `#${g.n}`, { font: MONO_FONT, size: 24, fill: K.faint })
      + `<rect x="${col.strip}" y="${y + 10}" width="7" height="${rowH - 20}" rx="3" fill="${c}"/>`
      + pic(imgs[`g${i}`], g.hero, col.pic, y + 7, ph, ph, 6)
      + T(col.name, mid - 4, cut(g.hero, 16), { font: SERIF, size: 28 })
      + T(col.name, mid + 24, `${g.mode}${g.when ? ` · ${g.when}` : ""}`, { font: SERIF, italic: true, weight: "normal", size: 19, fill: g.street_brawl ? K.faint : K.muted })
      + T(col.kda, mid + 11, g.kda_line, { anchor: "middle", font: MONO_FONT, size: 31 })
      + (g.souls ? T(col.souls, mid - 2, `${fmtNum(g.souls)} souls`, { anchor: "middle", font: MONO_FONT, weight: "normal", size: 22 })
        + T(col.souls, mid + 22, g.duration, { anchor: "middle", font: MONO_FONT, weight: "normal", size: 18, fill: K.faint })
        : T(col.souls, mid + 8, g.duration, { anchor: "middle", font: MONO_FONT, weight: "normal", size: 22, fill: K.faint }));
    if (g.rating != null) {
      const gr = gradeFor(g.rating);
      s += seal(col.rating - 64, mid, 21, gr.grade_color, "#1C140D") + T(col.rating - 64, mid + 6, gr.grade, { anchor: "middle", size: 15, fill: ["#A8A8A8", "#F2B705", "#18C8F0"].includes(gr.grade_color) ? "#1C140D" : "#FFFFFF" })
        + T(col.rating + 70, mid + 10, `${g.rating.toFixed(1)}%`, { anchor: "end", font: MONO_FONT, size: 28 });
      if (g.mvp || g.key_player) s += T(col.rating + 70, mid + 32, g.mvp ? "★ MVP" : "KEY", { anchor: "end", size: 15, ls: 1.5, fill: K.brass });
    } else s += T(col.rating + 70, mid + 8, g.street_brawl ? "not rated" : "—", { anchor: "end", font: SERIF, italic: true, weight: "normal", size: 20, fill: K.faint });
    s += `<rect x="${col.res}" y="${mid - 20}" width="104" height="40" rx="6" fill="${c}"/>` + T(col.res + 52, mid + 8, g.not_scored ? "VOID" : g.won ? "WIN" : "LOSS", { anchor: "middle", font: MONO_FONT, size: 23, fill: K.white });
    if (g.rank_change) s += T(col.res - 14, mid + 8, `${g.rank_change > 0 ? "+" : ""}${g.rank_change}`, { anchor: "end", font: MONO_FONT, size: 20, fill: g.rank_change > 0 ? K.win : K.loss });
  });
  return kit.finish(s);
}

// ?type=history_page / history_image / history_svg  (&player=<nick>&page=<n>, page 1 = newest)
// Buttons: add &viewer=<discord user id> and the worker remembers that person's page, so a button can
// just ask for page=next / prev / first / last (no BotGhost variables needed). Without &player, the
// viewer's last player is used.
async function handleHistory(mode, url, env, ctx, headers) {
  const kv = env.DEADLOCK_KV || env.KV;
  const viewerRaw = url.searchParams.get("viewer") || "";
  const viewer = viewerRaw.replace(/\D/g, "").slice(0, 25);
  // page memory, one key per viewer AND player (so flipping two histories at once never mixes them up)
  // Several copies of the worker run at once and a click can land on any of them, so this copy's own
  // memory may be behind (that made "next" jump 7 -> 3 -> 8). Always read the shared saved page, and
  // use whichever of the two was saved most recently.
  const readNav = async k => {
    const mem = memoryCache.get(k) || null;
    let stored = null;
    if (kv) { try { stored = JSON.parse((await kv.get(k)) || "null"); } catch (e) {} }
    if (!stored) return mem;
    if (!mem) return stored;
    return num(stored.t) >= num(mem.t) ? stored : mem;
  };
  // every link must name its player - no guessing from "whoever you opened last", so one player's
  // buttons can never show another player's history
  const asked = url.searchParams.get("player") || url.searchParams.get("account_id");
  const id = asked ? resolveSquadIdentifier(asked) : null;
  if (!id) return new Response(JSON.stringify({ error: asked ? `"${asked}" isn't a squad member. Use one of: ${Object.values(SQUAD_MAP).join(", ")}.`
    : `This link has no player. Add &player=<${Object.values(SQUAD_MAP).join("|")}> to it - every history button needs its own player in the link.` }), { status: 400, headers });
  const pageRaw = (url.searchParams.get("page") || "1").toLowerCase();
  if (["next", "prev", "first", "last"].includes(pageRaw) && mode === "history_page" && !viewer) return new Response(JSON.stringify({ error: viewerRaw.includes("{")
    ? `viewer is "${viewerRaw}" - BotGhost didn't fill in the user ID. Turn on "Replace variables in the URL" in this API request's Options.`
    : "page=next/prev needs &viewer={user_id} so the worker knows whose page to move." }), { status: 400, headers });
  const pageKey = viewer ? `histnav:${viewer}:${id}` : null;
  const saved = pageKey ? await readNav(pageKey) : null;
  const cur = num(saved?.page) || 1;
  const page = pageRaw === "next" ? cur + 1 : pageRaw === "prev" ? Math.max(1, cur - 1) : pageRaw === "first" ? 1 : pageRaw === "last" ? 1e6
    : Math.max(1, parseInt(pageRaw, 10) || 1);
  if (mode === "history_svg") {
    try { return new Response(await buildHistorySvg(id, page, env, ctx), { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=600" } }); }
    catch (e) { return new Response(errorCardSvg(`Match history image failed: ${e.message}`, ""), { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store" } }); }
  }
  const stamp = num((await updateBadgeIndex(env, ctx, -1).catch(() => null))?.cursor);
  if (mode === "history_image") {
    const nick = encodeURIComponent(SQUAD_MAP[id]);
    return new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: historyImageUrl(url.origin, nick, page, stamp), "Cache-Control": "no-store" } });
  }
  const h = await buildHistoryPage(id, page, env, ctx, url.origin);
  const L = historyLinks(id, h, url.origin, stamp);
  // "flip the page": the finished picture is made and saved BEFORE answering, so when the bot edits the
  // message Discord gets a ready file. The pages either side are made in the background for the next flip.
  let imageUrl = L.image;
  if (url.searchParams.get("warm") !== "0") {
    imageUrl = (await saveHistoryJpg(env, url.origin, id, h.page, stamp, 9000)) || L.image;
    // only the page you're heading towards (half the drawing and half the saves)
    const around = [pageRaw === "prev" || pageRaw === "last" ? L.prev : L.next].filter(Boolean).map(n => saveHistoryJpg(env, url.origin, id, n, stamp, 15000));
    if (around.length && ctx?.waitUntil) ctx.waitUntil(Promise.all(around));
  }
  if (pageKey) {
    const st = { page: h.page, t: Date.now() };
    memoryCache.set(pageKey, st);
    if (kv && num(saved?.page) !== h.page) { try { await kv.put(pageKey, JSON.stringify(st), { expirationTtl: 86400 }); } catch (e) {} }
  }
  const first = (h.page - 1) * HISTORY_PAGE_SIZE + 1;
  return new Response(JSON.stringify({
    ...h,
    page_label: `Page ${h.page} of ${h.pages}`,
    image_url: imageUrl,
    prev_page: L.prev, next_page: L.next, has_prev: L.prev != null, has_next: L.next != null,
    prev_image_url: L.prev ? L.img(L.prev) : null, next_image_url: L.next ? L.img(L.next) : null,
    prev_page_url: L.prev ? L.json(L.prev) : null, next_page_url: L.next ? L.json(L.next) : null,
    first_page_url: L.json(1), last_page_url: L.json(h.pages),
    embed_title: `${h.player}'s match history · page ${h.page}/${h.pages}`,
    embed_description: h.games.map(g => `\`#${String(g.n).padStart(2, " ")}\` ${g.hero_emoji ? g.hero_emoji + " " : ""}**${g.result}** · ${g.hero} · ${g.kda_line}${g.rating != null ? ` · **${g.rating.toFixed(1)}%** ${g.grade}` : ""}${g.mvp ? " · ★ MVP" : ""} · ${g.mode}${g.when ? ` · ${g.when}` : ""}`).join("\n") || "No games on this page.",
    embed_color_int: h.games.length && h.games.filter(g => g.won).length * 2 >= h.games.length ? 3908957 : 10038562,
    embed_footer: `Games ${h.games.length ? `${first}–${first + h.games.length - 1}` : "—"} of ${h.total_games} · Fairfax Industries`,
    embed_thumbnail_url: evenThumb(SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL)
  }), { headers: { ...headers, "Cache-Control": "no-store" } });
}

// ============================================================
// PLAYER IMAGES: medal case (all 72 badges) + "my week"
//   ?type=badge_image&player=teacup                  -> every badge, owned ones lit up
//   ?type=week_image&player=teacup[&week=current]    -> one player's week
// ============================================================
function leftPlayerPanel(kit, imgs, accountId, x, y, w, h, photoH) {
  const { K, T, cut, SERIF } = kit;
  const name = SQUAD_MAP[accountId] || String(accountId);
  return `<rect x="${x + 6}" y="${y + 8}" width="${w}" height="${h}" rx="12" fill="#3B2A1A" opacity="0.3"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="#2A1C13"/>`
    + kit.sunburst(x + 16, y + 16, w - 32, photoH, "#C8A24A", 8) + kit.photo(imgs.p, name, x + 16, y + 16, w - 32, photoH, 8)
    + `<rect x="${x + 16}" y="${y + 16 + photoH}" width="${w - 32}" height="2" fill="${K.brass}"/>`
    + T(x + 30, y + photoH + 84, cut(name, 11), { font: SERIF, size: 58, fill: K.white });
}
const leftPanelFrame = (kit, x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="none" stroke="${kit.K.brass}" stroke-width="5"/>`;

// Two pages so the text stays readable at Discord's size: page 1 = Legendary + Rare, page 2 = Uncommon + Common.
const MEDAL_PAGES = { 1: ["legendary", "rare"], 2: ["uncommon", "common"] };
async function buildBadgeImageSvg(accountId, env, ctx, page = 1) {
  const kit = posterKit();
  const { K, T, cut, seal, SERIF } = kit;
  const tiers = MEDAL_PAGES[page] || MEDAL_PAGES[1];
  const idx = await medalIndex(env, ctx);
  const mine = idx?.firsts?.[accountId] || {};
  const imgs = await posterImages(env, { p: { url: SQUAD_PHOTOS[accountId], w: 256 } });
  const owned = BADGES_V2.filter(b => mine[b.id]);
  const name = SQUAD_MAP[accountId] || String(accountId);
  const nowS = Date.now() / 1000;
  const holders = id => squadIds.filter(sid => idx?.firsts?.[sid]?.[id]).length;
  const goals = BADGES_V2.filter(b => !mine[b.id] && BADGE_GOALS[b.id]).map(b => {
    const [stat, goal] = BADGE_GOALS[b.id], best = idx?.best?.[accountId]?.[stat]?.[0] ?? 0;
    return { b, stat, goal, best, pct: Math.max(0, Math.min(0.999, best / goal)) };
  }).sort((x, y) => y.pct - x.pct || y.b.order - x.b.order);
  const pctOf = b => goals.find(x => x.b.id === b.id)?.pct ?? null;
  const how = medalText;
  const fitText = (txt, size, maxW, bold = true) => { let t = String(txt); const wOf = v => bold ? boldTextWidth(v, size) : v.length * size * 0.55; while (t.length > 3 && wOf(t) > maxW) t = t.slice(0, -2) + "…"; return t; };
  const spark = (x, y, r, op = 0.9) => `<path d="M${x} ${y - r} Q${x} ${y} ${x + r} ${y} Q${x} ${y} ${x} ${y + r} Q${x} ${y} ${x - r} ${y} Q${x} ${y} ${x} ${y - r}Z" fill="#FFFDF2" opacity="${op}"/>`;
  kit.addDefs(`<linearGradient id="mcGold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE7A0"/><stop offset="0.45" stop-color="#F2B83C"/><stop offset="1" stop-color="#B9701C"/></linearGradient>`
    + `<linearGradient id="mcShine" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FFFFFF" stop-opacity="0"/><stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0.55"/><stop offset="1" stop-color="#FFFFFF" stop-opacity="0"/></linearGradient>`
    + `<linearGradient id="mcVault" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3A2818"/><stop offset="1" stop-color="#221710"/></linearGradient>`
    + `<linearGradient id="mcDark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="0.22"/></linearGradient>`
    + `<radialGradient id="mcGlow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#FFD24A" stop-opacity="0.5"/><stop offset="1" stop-color="#FFD24A" stop-opacity="0"/></radialGradient>`);

  const pageName = tiers.map(t => BADGE_TIERS[t].name).join(" & ");
  let s = kit.header("MEDAL CASE", `${name} · ${pageName}`, [`Page ${page} / 2`, `${owned.length}/${BADGES_V2.length} badges`]);

  // ---- top band (big type) ----
  const by0 = 170, bandH = 128, X0 = PM, W0 = PW - 2 * PM;
  s += `<rect x="${X0}" y="${by0}" width="${W0}" height="${bandH}" rx="12" fill="url(#mcVault)"/><rect x="${X0}" y="${by0}" width="${W0}" height="${bandH}" rx="12" fill="none" stroke="${K.brass}" stroke-width="3"/>`
    + kit.avatar(imgs.p, name, X0 + 70, by0 + bandH / 2, 48, K.brassLt)
    + T(X0 + 136, by0 + 60, cut(name, 11), { font: SERIF, size: 50, fill: K.white })
    + T(X0 + 138, by0 + 100, `${owned.length} / ${BADGES_V2.length} collected`, { font: SERIF, italic: true, weight: "normal", size: 28, fill: K.brassLt });
  TIER_ORDER.forEach((t, i) => {
    const meta = BADGE_TIERS[t], have = owned.filter(b => b.tier === t).length, of = BADGES_V2.filter(b => b.tier === t).length;
    const cx = X0 + 610 + i * 130, cy = by0 + 54;
    s += seal(cx, cy, 36, meta.color, "#1C140D") + T(cx, cy + 11, `${have}`, { anchor: "middle", font: MONO_FONT, size: 32, fill: t === "legendary" ? "#1C140D" : "#FFFFFF" })
      + T(cx, cy + 62, `${have}/${of}`, { anchor: "middle", font: MONO_FONT, size: 20, fill: K.brassLt });
  });
  const g0 = goals.find(g => g.pct > 0), cx0 = X0 + 1180;
  s += `<rect x="${cx0 - 30}" y="${by0 + 20}" width="2" height="${bandH - 40}" fill="${K.brass}" opacity="0.6"/>` + T(cx0, by0 + 40, "CLOSEST NEXT", { size: 20, ls: 3, fill: K.brassLt });
  if (g0) {
    const bw = X0 + W0 - 30 - cx0;
    s += T(cx0, by0 + 82, fitText(`${g0.b.name} — ${how(g0.b)}`, 30, bw - 100), { size: 30, fill: K.white })
      + T(cx0 + bw, by0 + 82, `${Math.floor(g0.pct * 100)}%`, { anchor: "end", font: MONO_FONT, size: 32, fill: g0.b.tier === "legendary" ? K.gold : K.brassLt })
      + kit.bar(cx0, by0 + 98, bw, 14, g0.pct, g0.b.tier === "legendary" ? K.gold : g0.b.color, K.paper2);
  }

  // ---- two tiers, 5 columns, big tiles ----
  const cols = 5, gap = 16, cw = (W0 - gap * (cols - 1)) / cols, tileH = 82, rowGap = 10, headH = 44;
  let y = by0 + bandH + 16;
  for (const t of tiers) {
    const meta = BADGE_TIERS[t], list = BADGES_V2.filter(b => b.tier === t), have = list.filter(b => mine[b.id]).length;
    const label = meta.name.toUpperCase(), lw = boldTextWidth(label, 26) + label.length * 3.5, cnt = `${have} / ${list.length}`, cntX = X0 + 26 + lw + 16, lineX = cntX + cnt.length * 15 + 22;
    s += `<rect x="${X0}" y="${y + 6}" width="12" height="30" rx="3" fill="${meta.color}"/>`
      + T(X0 + 24, y + 31, label, { size: 26, ls: 3.5, fill: t === "legendary" ? "#8A5A12" : K.ink })
      + T(cntX, y + 31, cnt, { font: MONO_FONT, weight: "normal", size: 25, fill: K.faint })
      + `<rect x="${lineX}" y="${y + 20}" width="${X0 + W0 - lineX}" height="2" fill="${t === "legendary" ? K.gold : K.rule}" opacity="0.8"/>`;
    y += headH;
    list.forEach((b, i) => {
      const x = X0 + (i % cols) * (cw + gap), yy = y + Math.floor(i / cols) * (tileH + rowGap), got = mine[b.id];
      const leg = t === "legendary", mx = x + 40, my = yy + tileH / 2;
      if (got) {
        const isNew = got[2] && nowS - got[2] < 7 * 86400, only = holders(b.id) === 1;
        // "ONLY YOU" only when the full name still fits next to it (NEW always shows)
        const onlyW = boldTextWidth("ONLY YOU", 15) + 12 + 18, nameFits = boldTextWidth(b.name, 27) <= cw - 76 - 12 - onlyW - 8;
        const mark = isNew ? "NEW" : only && nameFits ? "ONLY YOU" : "", mw = mark ? boldTextWidth(mark, 15) + mark.length * 1.5 + 18 : 0;
        const times = got[1] > 1 ? `×${got[1]}` : "", tw = times ? times.length * 12 + 18 : 0;
        if (leg) s += `<ellipse cx="${x + cw / 2}" cy="${my}" rx="${cw * 0.6}" ry="${tileH * 0.85}" fill="url(#mcGlow)"/>`
          + `<rect x="${x}" y="${yy}" width="${cw}" height="${tileH}" rx="12" fill="url(#mcGold)" stroke="#FFF3C4" stroke-width="2.5"/>`
          + `<polygon points="${x + cw * 0.60},${yy + 2} ${x + cw * 0.72},${yy + 2} ${x + cw * 0.54},${yy + tileH - 2} ${x + cw * 0.42},${yy + tileH - 2}" fill="url(#mcShine)" opacity="0.7"/>`
          + seal(mx, my, 26, "#FFF1C2", "#8A5A12") + T(mx, my + 10, "★", { anchor: "middle", size: 30, fill: "#B0661A" })
          + spark(x + 14, yy + 14, 7) + spark(x + 68, yy + tileH - 12, 5, 0.7);
        else s += `<rect x="${x}" y="${yy}" width="${cw}" height="${tileH}" rx="12" fill="${meta.color}"/><rect x="${x}" y="${yy}" width="${cw}" height="${tileH}" rx="12" fill="url(#mcDark)"/>`
          + `<rect x="${x + 3}" y="${yy + 3}" width="${cw - 6}" height="${tileH * 0.4}" rx="9" fill="#FFFFFF" opacity="0.13"/>`
          + `<polygon points="${mx},${my - 18} ${mx + 13},${my} ${mx},${my + 18} ${mx - 13},${my}" fill="#FFFFFF" opacity="0.92"/>`;
        const ink = leg ? "#2A1505" : K.white, sub = leg ? "#5A3508" : K.white;
        s += T(x + 76, yy + 36, fitText(b.name, 27, cw - 76 - 12 - mw), { size: 27, fill: ink })
          + T(x + 76, yy + 66, fitText(how(b), 21, cw - 76 - 12 - tw, false), { size: 21, weight: "normal", fill: sub, op: leg ? 1 : 0.9 });
        if (mark) s += `<rect x="${x + cw - mw - 10}" y="${yy + 12}" width="${mw}" height="26" rx="5" fill="${isNew ? K.loss : leg ? "#2A1505" : "rgba(0,0,0,0.35)"}"/>` + T(x + cw - 10 - mw / 2, yy + 31, mark, { anchor: "middle", size: 15, ls: 1.5, fill: leg && !isNew ? "#FFE7A0" : K.white });
        if (times) s += `<rect x="${x + cw - tw - 10}" y="${yy + tileH - 34}" width="${tw}" height="26" rx="13" fill="${leg ? "#2A1505" : "#000000"}" opacity="${leg ? 0.85 : 0.3}"/>` + T(x + cw - 10 - tw / 2, yy + tileH - 15, times, { anchor: "middle", font: MONO_FONT, size: 17, fill: leg ? "#FFE7A0" : K.white });
      } else {
        const p = pctOf(b), pTxt = p != null && p > 0 ? `${Math.floor(p * 100)}%` : "";
        if (leg) s += `<rect x="${x}" y="${yy}" width="${cw}" height="${tileH}" rx="12" fill="url(#mcVault)" stroke="${K.gold}" stroke-opacity="0.6" stroke-width="2"/>`
          + `<circle cx="${mx}" cy="${my}" r="24" fill="none" stroke="${K.gold}" stroke-opacity="0.65" stroke-width="2.5" stroke-dasharray="5 5"/>` + T(mx, my + 10, "?", { anchor: "middle", font: SERIF, size: 30, fill: K.gold, op: 0.8 });
        else s += `<rect x="${x}" y="${yy}" width="${cw}" height="${tileH}" rx="12" fill="${K.paper3}" stroke="${meta.color}" stroke-opacity="0.6" stroke-width="2" stroke-dasharray="7 5"/>`
          + `<polygon points="${mx},${my - 16} ${mx + 12},${my} ${mx},${my + 16} ${mx - 12},${my}" fill="none" stroke="${meta.color}" stroke-opacity="0.6" stroke-width="2.5"/>`;
        s += T(x + 76, yy + 36, fitText(b.name, 26, cw - 76 - 12 - (pTxt ? 70 : 0)), { size: 26, fill: leg ? "#E9C46A" : K.muted })
          + T(x + 76, yy + 64, fitText(how(b), 21, cw - 76 - 12, false), { size: 21, weight: "normal", fill: leg ? K.paper2 : K.faint });
        if (pTxt) s += T(x + cw - 12, yy + 36, pTxt, { anchor: "end", font: MONO_FONT, size: 22, fill: leg ? K.gold : meta.color })
          + kit.bar(x + 76, yy + tileH - 9, cw - 76 - 12, 5, p, leg ? K.gold : meta.color, leg ? K.paper2 : K.rule);
      }
    });
    y += Math.ceil(list.length / cols) * (tileH + rowGap) + 6;
  }
  s += T(X0 + W0, PH - 82, page === 1 ? "Page 2: Uncommon & Common →" : "← Page 1: Legendary & Rare", { anchor: "end", font: SERIF, italic: true, weight: "normal", size: 24, fill: K.faint });
  return kit.finish(s);
}

async function buildWeekImageSvg(accountId, which, env, ctx) {
  const kit = posterKit();
  const { K, T, cut, pic, seal, SERIF } = kit;
  const rep = await buildWeeklyReport(env, ctx, which);
  const p = rep.players[accountId];
  const name = SQUAD_MAP[accountId] || String(accountId);
  const heroesPlayed = Object.entries(p.heroes).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const want = { p: { url: SQUAD_PHOTOS[accountId], w: 512 } };
  if (p.best) want.b = { url: heroArt(p.best.r.hero_id, p.best.r.won === 1 ? "won" : "lost") || heroArt(p.best.r.hero_id, "card"), w: 384 };
  heroesPlayed.forEach(([hid], i) => { const u = heroArt(hid, "card"); if (u) want[`h${i}`] = { url: u, w: 128 }; });
  const imgs = await posterImages(env, want);
  let s = kit.header(which === "current" ? "MY WEEK SO FAR" : "MY WEEK", `${name} · ${rep.period}`, [rep.period, which === "current" ? "this week so far" : "Friday to Friday"]);

  // ---- left: player + form ----
  const lx = PM, ly = 196, lw = 470, lh = PH - 70 - ly, photoH = lh - 300;
  s += leftPlayerPanel(kit, imgs, accountId, lx, ly, lw, lh, photoH);
  const awardsWon = [...rep.awards, ...rep.funny_awards].filter(a => a.who.includes(accountId));
  s += T(lx + 32, ly + photoH + 124, p.games ? `${p.wins}–${p.games - p.wins} this week` : "no games this week", { font: SERIF, italic: true, weight: "normal", size: 26, fill: K.brassLt });
  if (p.seq.length) {
    const seq = p.seq.slice(-30), sq = Math.min(26, (lw - 60 - (seq.length - 1) * 5) / seq.length);
    seq.forEach((wn, i) => { s += `<rect x="${lx + 30 + i * (sq + 5)}" y="${ly + photoH + 150}" width="${sq}" height="${sq}" rx="4" fill="${wn ? K.win : K.loss}" stroke="${K.brass}" stroke-opacity="0.5"/>`; });
    s += T(lx + 30, ly + photoH + 150 + sq + 26, "every game, oldest → newest", { font: SERIF, italic: true, weight: "normal", size: 16, fill: K.paper2 });
  }
  s += leftPanelFrame(kit, lx, ly, lw, lh);

  // ---- right top: numbers ----
  const rx = lx + lw + 40, rw = PW - PM - rx;
  const kda = p.d ? ((p.k + p.a) / p.d).toFixed(2) : p.games ? `${p.k + p.a}` : "—";
  const boxes = [["Games", `${p.games}`], ["Win rate", p.games ? `${Math.round(100 * p.wins / p.games)}%` : "—"], ["Avg rating", p.games ? `${p.avg.toFixed(1)}%` : "—"],
    ["KDA", kda], ["Hours", (p.secs / 3600).toFixed(1)], ["Rank pts", p.rp == null ? "—" : `${p.rp > 0 ? "+" : ""}${p.rp}`]];
  const bw = (rw - 5 * 16) / 6;
  boxes.forEach(([lab, val], i) => {
    const x = rx + i * (bw + 16);
    s += `<rect x="${x}" y="${ly}" width="${bw}" height="118" rx="8" fill="${K.card}" stroke="${K.rule}" stroke-width="1.6"/>`
      + T(x + 18, ly + 34, lab.toUpperCase(), { size: 17, ls: 2, fill: K.faint })
      + T(x + 18, ly + 94, val, { font: MONO_FONT, size: 46, fill: lab === "Rank pts" && p.rp ? (p.rp > 0 ? K.win : K.loss) : K.ink });
  });

  // ---- right middle-left: best game ----
  const my = ly + 150, mh = 560, gw = rw * 0.5 - 12;
  s += T(rx, my + 20, "BEST GAME", { size: 20, ls: 3 }) + `<rect x="${rx + 170}" y="${my + 12}" width="${gw - 170}" height="1.5" fill="${K.rule}"/>`;
  const by = my + 40, bh = mh - 40;
  s += `<rect x="${rx}" y="${by}" width="${gw}" height="${bh}" rx="10" fill="${K.card}" stroke="${K.rule}" stroke-width="1.6"/>`;
  if (p.best) {
    const r = p.best.r, g = gradeFor(r.rating), won = r.won === 1;
    s += kit.sunburst(rx + 16, by + 16, 220, bh - 32, won ? K.win : K.loss, 8) + pic(imgs.b, heroName(r.hero_id), rx + 16, by + 16, 220, bh - 32, 8)
      + T(rx + 266, by + 84, `${r.rating.toFixed(1)}%`, { font: MONO_FONT, size: 64 })
      + seal(rx + gw - 70, by + 64, 46, g.grade_color, "#1C140D") + T(rx + gw - 70, by + 76, g.grade, { anchor: "middle", size: 32, fill: ["#A8A8A8", "#F2B705", "#18C8F0"].includes(g.grade_color) ? "#1C140D" : "#FFFFFF" })
      + T(rx + 266, by + 138, cut(heroName(r.hero_id), 14), { font: SERIF, size: 38 })
      + T(rx + 266, by + 186, `${r.kills}/${r.deaths}/${r.assists}`, { font: MONO_FONT, size: 34 })
      + T(rx + 266, by + 226, `${fmtNum(r.nw)} souls · ${fmtNum(r.dmg)} dmg`, { font: MONO_FONT, weight: "normal", size: 21, fill: K.muted })
      + `<rect x="${rx + 266}" y="${by + bh - 112}" width="${String(p.best.g.id).length * 15 + 112}" height="40" rx="5" fill="#1F3A28" stroke="#6FAF7E" stroke-width="1.5"/>`
      + T(rx + 280, by + bh - 85, `MATCH ${p.best.g.id}`, { font: MONO_FONT, size: 21, ls: 1.5, fill: "#CFE9D5" })
      + T(rx + 266, by + bh - 34, won ? "Victory" : "Defeat", { font: SERIF, italic: true, weight: "normal", size: 26, fill: won ? K.win : K.loss });
  } else s += T(rx + gw / 2, by + bh / 2, "No rated games yet", { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 30, fill: K.faint });

  // ---- right middle-right: awards + badges ----
  const ax = rx + gw + 24, aw = rw - gw - 24;
  s += T(ax, my + 20, "AWARDS & BADGES", { size: 20, ls: 3 }) + `<rect x="${ax + 290}" y="${my + 12}" width="${aw - 290}" height="1.5" fill="${K.rule}"/>`;
  s += `<rect x="${ax}" y="${by}" width="${aw}" height="${bh}" rx="10" fill="${K.card}" stroke="${K.rule}" stroke-width="1.6"/>`;
  let ay = by + 46;
  if (awardsWon.length) awardsWon.slice(0, 5).forEach(a => {
    const tw = Math.ceil(boldTextWidth(a.title.toUpperCase(), 17) + a.title.length * 2 + 28);
    s += `<rect x="${ax + 20}" y="${ay - 26}" width="${tw}" height="34" rx="4" fill="${a.shame ? K.loss : K.ink}"/>` + T(ax + 34, ay - 3, a.title.toUpperCase(), { size: 17, ls: 2, fill: a.shame ? K.white : K.brassLt })
      + T(ax + 34 + tw, ay - 3, cut(a.big, 14), { font: MONO_FONT, size: 22 });
    ay += 48;
  });
  else { s += T(ax + 24, ay, "No awards this week", { font: SERIF, italic: true, weight: "normal", size: 24, fill: K.faint }); ay += 48; }
  ay += 6;
  s += T(ax + 24, ay, p.badges.length ? `NEW BADGES · ${p.badges.length}` : "NO NEW BADGES", { size: 16, ls: 2.5, fill: K.faint });
  let bx = ax + 24, byy = ay + 14, shown = 0;
  const list = p.badges.slice().sort((a, b) => b.order - a.order), lastRowY = by + bh - 236;
  for (const b of list) {
    const tg = kit.badgeTag(bx, byy, b, 34, 16, aw - 48, false);
    if (bx + tg.w > ax + aw - 110) { if (byy + 44 > lastRowY) break; bx = ax + 24; byy += 44; }
    s += kit.badgeTag(bx, byy, b, 34, 16, aw - 48, false).s; bx += tg.w + 10; shown++;
  }
  if (shown < list.length) s += T(bx + 4, byy + 24, `+${list.length - shown} more`, { font: SERIF, italic: true, weight: "normal", size: 20, fill: K.faint });
  // where this week ranks inside the squad
  { const act = Object.values(rep.players).filter(q => q.games > 0);
    const place = (f) => 1 + act.filter(q => f(q) > f(p)).length;
    const rows = p.games ? [["Avg rating", place(q => q.avg)], ["Games played", place(q => q.games)], ["Kills", place(q => q.k)], ["Wins", place(q => q.wins)]] : [];
    const sy = by + bh - 176;
    s += `<rect x="${ax + 20}" y="${sy - 14}" width="${aw - 40}" height="1.5" fill="${K.rule}" opacity="0.7"/>` + T(ax + 24, sy + 16, `IN THE SQUAD THIS WEEK${act.length ? ` · ${act.length} PLAYED` : ""}`, { size: 16, ls: 2.5, fill: K.faint });
    rows.forEach(([lab, n], i) => {
      const cx = ax + 24 + (i % 2) * ((aw - 48) / 2), cy = sy + 58 + Math.floor(i / 2) * 52;
      s += `<rect x="${cx}" y="${cy - 30}" width="58" height="40" rx="6" fill="${n === 1 ? K.gold : K.ink}"/>`
        + T(cx + 29, cy - 2, `#${n}`, { anchor: "middle", font: MONO_FONT, size: 22, fill: n === 1 ? "#1C140D" : K.brassLt })
        + T(cx + 72, cy - 3, lab, { size: 21 });
    }); }

  // ---- bottom: heroes played ----
  const hy = my + mh + 34, hh = PH - 70 - hy;
  s += T(rx, hy + 20, "HEROES PLAYED", { size: 20, ls: 3 }) + `<rect x="${rx + 240}" y="${hy + 12}" width="${rw - 240}" height="1.5" fill="${K.rule}"/>`;
  const slotW = rw / Math.max(1, heroesPlayed.length || 1);
  heroesPlayed.forEach(([hid, n], i) => {
    const cx = rx + i * slotW + 52, cy = hy + 34 + (hh - 34) / 2;
    s += kit.avatar(imgs[`h${i}`], heroName(hid), cx, cy, 38, K.brass)
      + T(cx + 52, cy - 4, cut(heroName(hid), 12), { size: 22 })
      + T(cx + 52, cy + 24, `${n} game${n > 1 ? "s" : ""}`, { font: SERIF, italic: true, weight: "normal", size: 18, fill: K.faint });
  });
  if (!heroesPlayed.length) s += T(rx + rw / 2, hy + 90, "—", { anchor: "middle", size: 30, fill: K.faint });
  return kit.finish(s);
}

async function handlePlayerImages(mode, url, env, ctx) {
  const who = url.searchParams.get("player") || url.searchParams.get("account_id");
  const id = who ? resolveSquadIdentifier(who) : null;
  const svgH = { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8" };
  if (!id) return new Response(JSON.stringify({ error: `Pass player=<${Object.values(SQUAD_MAP).join("|")}>` }), { status: 400, headers: RESPONSE_HEADERS });
  const nick = encodeURIComponent(SQUAD_MAP[id]);
  const week = url.searchParams.get("week") === "current" ? "current" : "last";
  const mpage = url.searchParams.get("page") === "2" ? 2 : 1;
  if (mode === "badge_image" || mode === "week_image") {
    const stamp = picStamp(await medalIndex(env, ctx).catch(() => null));
    const path = mode === "badge_image" ? `type=badge_svg&player=${nick}&page=${mpage}` : `type=week_svg&player=${nick}${week === "current" ? "&week=current" : ""}`;
    return new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, path, stamp), "Cache-Control": "no-store" } });
  }
  try {
    const svg = mode === "badge_svg" ? await buildBadgeImageSvg(id, env, ctx, mpage) : await buildWeekImageSvg(id, week, env, ctx);
    return new Response(svg, { headers: { ...svgH, "Cache-Control": "public, max-age=600" } });
  } catch (e) {
    return new Response(errorCardSvg(`Image failed: ${e.message}`, ""), { headers: { ...svgH, "Cache-Control": "no-store" } });
  }
}
const playerImageUrl = (kind, nick, origin = PUBLIC_ORIGIN, week = "") => `${origin}/?type=${kind}&player=${encodeURIComponent(nick)}${week === "current" ? "&week=current" : ""}`;

// ------------------------------------------------------------
// Handlers
// ------------------------------------------------------------
function posterImageUrl(origin, svgPath, gameStamp = 0, opts = {}) {
  const bucket = Math.floor(Date.now() / (opts.bucketMs || 600000)); // a fresh picture every 10 minutes...
  // ...and a new link the moment a new squad game is found (gameStamp = newest indexed match),
  // so a card opened mid-game can never be served again once the game is in
  const svgUrl = `${origin}/?${svgPath}&v=${CONFIG.CACHE_VERSION}&b=${bucket}${gameStamp ? `&g=${gameStamp}` : ""}`;
  return `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=2400&dpr=1&output=jpg&q=${opts.q || 86}`;
}

async function handlePosters(mode, url, env, ctx, headers) {
  const svgHeaders = { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=600" };
  const errSvg = msg => new Response(errorCardSvg(msg, ""), { headers: { ...svgHeaders, "Cache-Control": "no-store" } });
  if (mode === "player_card" || mode === "player_card_svg") {
    const who = url.searchParams.get("player") || url.searchParams.get("account_id");
    const id = who ? resolveSquadIdentifier(who) : null;
    if (!id) return new Response(JSON.stringify({ error: `Pass player=<${Object.values(SQUAD_MAP).join("|")}>` }), { status: 400, headers });
    if (mode === "player_card") {
      const stamp = picStamp(await medalIndex(env, ctx).catch(() => null));
      return new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, `type=player_card_svg&player=${encodeURIComponent(SQUAD_MAP[id])}`, stamp), "Cache-Control": "no-store" } });
    }
    try { return new Response(await buildPlayerCardSvg(id, env, ctx), { headers: svgHeaders }); } catch (e) { return errSvg(`Player card failed: ${e.message}`); }
  }
  const board = (url.searchParams.get("board") || "squad").toLowerCase();
  if (!POSTER_BOARDS[board]) return new Response(JSON.stringify({ error: `Unknown board "${board}".`, boards: POSTER_BOARDS }), { status: 400, headers });
  const week = url.searchParams.get("week") === "current" ? "current" : null;
  if (mode === "leaderboard_image") {
    const stamp = picStamp(await medalIndex(env, ctx).catch(() => null));
    return new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, `type=leaderboard_svg&board=${board}${week ? "&week=current" : ""}`, stamp), "Cache-Control": "no-store" } });
  }
  try { return new Response(await buildPosterSvg(board, env, ctx, { week }), { headers: svgHeaders }); } catch (e) { return errSvg(`Leaderboard image failed: ${e.message}`); }
}

function badgeLabHtml(rep, status) {
  const bandCol = { Common: "#3D8B4F", Uncommon: "#2B6FA8", Rare: "#7A3F98", Legendary: "#C9A04A" };
  let cat = "", body = "";
  for (const p of rep.report) {
    if (p.category !== cat) { cat = p.category; body += `<h2>${escapeXml(cat)}</h2>`; }
    body += `<div class="probe"><div class="st">${escapeXml(p.stat)}</div><div class="best">best · ${escapeXml(p.best || "-")}</div><table>`
      + p.levels.map(l => `<tr><td class="at">${l.at}</td><td>${l.times}×</td><td>1 in ${l.one_in ?? "∞"}</td><td><span class="band" style="background:${bandCol[l.tier]}">${l.holders}/5 ${l.tier}</span></td><td class="who">${escapeXml(l.who)}</td></tr>`
        + (l.matches ? `<tr><td></td><td colspan="4" class="ids">${escapeXml(l.matches.join(" · "))}</td></tr>` : "")).join("")
      + `</table></div>`;
  }
  body += `<h2>Fastest wins</h2><div class="probe"><table>` + rep.fastest_wins.map(w => `<tr><td class="at">${w.minutes} min</td><td colspan="2">${escapeXml(w.player)}</td><td colspan="2" class="who">match ${w.match_id} · enemy leavers ${w.enemy_leavers}</td></tr>`).join("") + `</table></div>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Badge lab · Fairfax</title>
<style>body{margin:0;background:#2A1C13;font-family:Georgia,serif;color:#1C140D}main{max-width:1100px;margin:16px auto;background:#E6D8BD;border:2px solid #B08A3E;padding:20px 28px}
h1{letter-spacing:4px;margin:0 0 4px}h2{border-bottom:1px solid #B08A3E;margin:26px 0 8px;font-size:18px;letter-spacing:2px;text-transform:uppercase}
.sub{font-style:italic;color:#4A3C2C}.probe{background:#EFE4CF;border:1px solid #9C8763;border-radius:4px;padding:10px 12px;margin:8px 0}
.st{font-weight:bold}.best{font:12px monospace;color:#4A3C2C;margin:2px 0 6px}table{border-collapse:collapse;width:100%;font:13px monospace;table-layout:fixed}td:nth-child(1){width:90px}td:nth-child(2){width:60px}td:nth-child(3){width:100px}td:nth-child(4){width:150px}
td{padding:3px 8px;border-top:1px solid #D9C9A8}.at{font-weight:bold;width:90px}.who{color:#4A3C2C}.band{color:#fff;padding:1px 8px;border-radius:9px;font-size:11px}.ids{font-size:11px;color:#6A5A44;word-break:break-word}</style></head>
<body><main><h1>FAIRFAX INDUSTRIES</h1><div class="sub">Badge lab · ${rep.total_player_games} squad player-games · ${escapeXml(Object.entries(rep.games_per_player).map(([k, v]) => `${k} ${v}`).join(" · "))} · ${escapeXml(status)}</div>${body}</main></body></html>`;
}

async function handleBadgeLab(url, env, ctx, headers) {
  const { state, fetched, error } = await scanBadgeLab(env, ctx, url.searchParams.get("reset") === "1");
  const status = error ? `scan error ${error} - reload to retry` : state.complete ? "scan complete" : `scanning… open again to continue (${fetched} matches this call)`;
  const rep = buildBadgeLabReport(state);
  // once the lab is complete, it seeds the badge index (who unlocked what, and when)
  if (state.complete) { try { const idx = await updateBadgeIndex(env, ctx, -1); rep.badge_index = { matches_indexed_through: idx.cursor, players: Object.keys(idx.firsts).length }; } catch (e) {} }
  if (url.searchParams.get("view") === "html") return new Response(badgeLabHtml(rep, status), { headers: { ...CORS_HEADERS, "Content-Type": "text/html; charset=utf-8" } });
  return new Response(JSON.stringify({ status, complete: state.complete, scanned_through_match: state.cursor, ...rep }), { headers });
}

function bestGameCard(id, g, origin) {
  const hero = heroName(g.hero_id);
  const svgUrl = `${origin}/?type=bento_svg&match_id=${g.match_id}&highlight=${id}&v=${CONFIG.CACHE_VERSION}`;
  const date = g.start_time ? new Date(g.start_time * 1000).toUTCString().slice(5, 16) : null;
  return {
    ...g, hero, hero_emoji: heroEmojiTag(g.hero_id), hero_icon: heroArt(g.hero_id, g.won === false ? "lost" : "won"),
    kda_line: `${g.kills} / ${g.deaths} / ${g.assists}`, outcome: g.won ? "Victory" : g.won === false ? "Defeat" : "Unknown",
    duration_formatted: fmtTime(g.duration_s), date,
    grade_color: gradeFor(g.rating).grade_color,
    bento_svg_url: svgUrl,
    bento_image_url: `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=2400&dpr=1&output=jpg&q=86`,
    match_page_url: `${origin}/?type=match_page&match_id=${g.match_id}&player=${id}`,
    line: `${heroEmojiTag(g.hero_id) ? heroEmojiTag(g.hero_id) + " " : ""}**${hero}** — ${g.rating} ${gradeFor(g.rating).grade} · ${g.kills}/${g.deaths}/${g.assists} · ${g.won ? "Victory" : "Defeat"}${g.mvp ? " · ★ MVP" : ""}${date ? ` · ${date}` : ""}`
  };
}

async function handleBestGameRequest(url, env, headers) {
  const who = url.searchParams.get("player") || url.searchParams.get("account_id") || url.searchParams.get("latest_for");
  const id = who ? resolveSquadIdentifier(who) : null;
  const state = await readBestGames(env);
  const origin = url.origin;
  const squadBoard = squadIds.map(sid => {
    const pl = state?.players?.[sid];
    const best = pl?.top?.[0];
    return best ? { account_id: sid, nickname: SQUAD_MAP[sid], mention: discordMention(sid), games_rated: pl.games,
      avg_rating: Math.round((pl.rating_sum / pl.games) * 10) / 10, best: bestGameCard(sid, best, origin) } : { account_id: sid, nickname: SQUAD_MAP[sid], games_rated: 0, best: null };
  }).sort((a, b) => (b.best?.rating ?? -1) - (a.best?.rating ?? -1));
  squadBoard.forEach((m, i) => m.position = i + 1);

  const status = { scan_complete: !!state?.complete, matches_scanned: state?.matches_seen ?? 0, updated_at: state?.updated_at ?? null };
  if (!id) {
    return new Response(JSON.stringify({ ...status, squad_best_games: squadBoard,
      squad_best_text: squadBoard.filter(m => m.best).map(m => `${m.position}. ${m.nickname}: ${m.best.line}`).join("\n") || "Still scanning match history…" }), { headers });
  }
  const pl = state?.players?.[id];
  if (!pl || !pl.top?.length) {
    return new Response(JSON.stringify({ ...status, account_id: id, nickname: SQUAD_MAP[id] || null, has_data: false,
      message: state ? "No rated games yet for this player - the scan may still be running." : "Best games aren't ready yet - they fill in with the next scheduled runs." }), { headers });
  }
  const top = pl.top.map(g => bestGameCard(id, g, origin));
  const best = top[0];
  // ?type=best_game_image&player=teacup[&rank=2] -> straight to that game's scoreboard image
  if (url.searchParams.get("type") === "best_game_image") {
    const pick = top[Math.min(top.length, Math.max(1, parseInt(url.searchParams.get("rank") || "1", 10) || 1)) - 1];
    return new Response(null, { status: 302, headers: { ...CORS_HEADERS, "Location": pick.bento_image_url, "Cache-Control": "public, max-age=300" } });
  }
  return new Response(JSON.stringify({
    ...status, account_id: id, nickname: SQUAD_MAP[id] || null, mention: discordMention(id), has_data: true,
    games_rated: pl.games, avg_rating: Math.round((pl.rating_sum / pl.games) * 10) / 10,
    best, top_games: top, top_games_text: top.slice(0, 5).map((g, i) => `${i + 1}. ${g.line}`).join("\n"),
    // ready-made embed fields for the "Best Game" button
    embed_title: `🏆 ${SQUAD_MAP[id] || "Player"}'s best game ever`,
    embed_description: `${best.line}\n${(best.net_worth / 1000).toFixed(1)}k souls · ${(best.damage / 1000).toFixed(1)}k hero dmg · ${best.duration_formatted}\nRated ${pl.games} games · average ${Math.round(pl.rating_sum / pl.games)}`,
    embed_color_int: parseInt(best.grade_color.slice(1), 16),
    embed_image_url: best.bento_image_url,
    embed_thumbnail_url: evenThumb(best.hero_icon)
  }), { headers });
}

// ============================================================
// PRE-COMPILED LEADERBOARD BUILDERS
// ============================================================
// The chips under each rank on the Rank standings board (site and poster). There used to be a "To next"
// chip worked out from a 1000-points-a-division rule; Valve's ranks don't follow it any more, so it said
// 1,000 for everyone. These are all real: the points, the last 7 days' change, the ranked streak, the peak.
async function rankWeekDeltas(env, ctx) {
  const mv = await getCachedLeaderboard("movement", env, ctx).catch(() => null);
  return Object.fromEntries((Array.isArray(mv) ? mv : []).map(r => [String(r.account_id), r]));
}
function rankChips(r, mv) {
  const m = mv?.[String(r.account_id)], placed = num(r.ranked_rank) > 0;
  const wk = !placed ? "—" : m?.ranked_games ? `${m.points_delta > 0 ? "+" : ""}${fmtNum(m.points_delta)}` : "no games";
  return [["Rank points", placed ? fmtNum(r.rank_points) : "—"], ["Last 7 days", wk], ["Ranked streak", placed ? `${r.win_streak ?? 0}W` : "—"], ["Peak", r.season_peak?.rank_name || "—"]];
}
async function buildRankLeaderboard(env, ctx) {
  // One batched /players/rank call for the whole squad (was 5x /rank + 5x
  // the removed /card). Season peaks are tiny cron-maintained KV records.
  const kvBinding = env.DEADLOCK_KV || env.KV;
  const peakTasks = squadIds.map(async id => {
    if (!kvBinding) return null;
    try {
      const raw = await kvBinding.get(`season_peak:${id}`);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  });
  const [{ map: rankMap, error: rankError }, peakResults] = await Promise.all([getSquadRankMap(env, ctx), Promise.all(peakTasks)]);

  const leaderboard = squadIds.map((id, index) => {
    const rankRes = { data: rankMap[id] ?? null, error: rankError };
    const normalized = normalizeRankData(rankRes.data, null);

    return {
      account_id: id,
      nickname: SQUAD_MAP[id],
      photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
      ranked_rank: normalized.ranked_rank,
      ranked_subrank: normalized.ranked_subrank,
      rank_points: normalized.rank_points,
      rank_name: normalized.rank_name,
      rank_image: rankImageUrl(id),
      rank_image_wiki: normalized.rank_image,
      rank_score: normalized.rank_score,
      season: normalized.season,
      calibration_status: normalized.calibration_status, // NEW
      win_streak: normalized.win_streak, // NEW
      points_to_next_subrank: normalized.points_to_next_subrank, // NEW
      season_peak: peakResults[index], // NEW: {rank, subrank, rank_points, rank_name, ts} or null if never recorded yet
      rank_source: normalized.source,
      data_fetched: rankRes.data !== null,
      error_code: rankRes.error
    };
  });

  leaderboard.sort((a, b) => b.rank_score - a.rank_score);
  leaderboard.forEach((member, idx) => member.position = idx + 1);
  return leaderboard;
}

// ============================================================
// NEW: SEASON PEAK LEADERBOARD (highest rank each player reached this season)
// ============================================================
// Pure KV reads - season_peak:${id} is only ever WRITTEN by the cron job's
// updateSeasonPeak() call, never here. Different from buildRankLeaderboard:
// this shows each player's best-ever standing this season, not their
// current one, so someone who's since deranked can still show their peak.
async function buildSeasonPeakLeaderboard(env, ctx) {
  const kvBinding = env.DEADLOCK_KV || env.KV;
  const peaks = await Promise.all(squadIds.map(async id => {
    if (!kvBinding) return null;
    try {
      const raw = await kvBinding.get(`season_peak:${id}`);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }));

  const board = squadIds.map((id, index) => {
    const peak = peaks[index];
    return {
      account_id: id,
      nickname: SQUAD_MAP[id],
      photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
      has_peak: peak !== null,
      rank: peak?.rank ?? null,
      subrank: peak?.subrank ?? null,
      rank_points: peak?.rank_points ?? null,
      rank_name: peak?.rank_name ?? "No data yet",
      rank_image: peak ? (RANK_BADGE_IMAGES[peak.rank] || null) : null,
                             recorded_at: peak?.ts ?? null,
                             sort_score: peak?.rank_points ?? -1
    };
  });

  board.sort((a, b) => b.sort_score - a.sort_score);
  board.forEach((member, idx) => member.position = idx + 1);
  return board;
}

// ============================================================
// NEW: WEEKLY MOVEMENT LEADERBOARD (biggest climber, trailing 7 days)
// ============================================================
// Also pure KV reads, off rank_history:${id} (written by the cron job's
// appendRankHistorySnapshot(), see the RANK HISTORY section above). Finds
// the oldest snapshot within the last 7 days as the baseline and compares
// it to the current rank to compute a delta - this is what "who climbed
// the most this week" for a weekly recap post is built from.
const WEEKLY_MOVEMENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

async function buildWeeklyMovementLeaderboard(env, ctx) {
  // Rank points gained or lost in the last 7 days = the sum of every ranked game's own ranked_delta in
  // that window (the same source the weekly report uses). The old version diffed rank snapshots, which
  // picked up deadlock-api refreshing a rank late (e.g. +1,400 for someone with no ranked games that week).
  // From = the badge shown in the first ranked game of the window; Now = the current rank.
  const kvBinding = env.DEADLOCK_KV || env.KV;
  const startS = Math.floor((Date.now() - WEEKLY_MOVEMENT_WINDOW_MS) / 1000);
  const [histories, rankHistories, rankLb] = await Promise.all([
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false).catch(() => ({})))),
    Promise.all(squadIds.map(async id => {
      if (!kvBinding) return [];
      try { const raw = await kvBinding.get(`rank_history:${id}`); const h = raw ? JSON.parse(raw) : []; return Array.isArray(h) ? h.filter(realRankSnap) : []; } catch (e) { return []; }
    })),
    getCachedLeaderboard("rank", env, ctx).catch(() => [])
  ]);
  const board = squadIds.map((id, index) => {
    const base = { account_id: id, nickname: SQUAD_MAP[id], photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL };
    const rk = (Array.isArray(rankLb) ? rankLb : []).find(r => String(r.account_id) === String(id)) || null;
    const rh = rankHistories[index] || [];
    const currentName = rk?.rank_name || rh[rh.length - 1]?.rank_name || null;
    const ranked = extractMatchList(histories[index]?.data).filter(m => num(m.start_time) >= startS && isRankedMatch(m)).sort((a, b) => num(a.start_time) - num(b.start_time));
    if (!ranked.length) {
      return { ...base, has_data: !!currentName, current_rank_name: currentName || "Unranked", baseline_rank_name: currentName, placed_this_week: false,
        points_delta: currentName && num(rk?.ranked_rank ?? 1) > 0 ? 0 : null, direction: "same", ranked_games: 0, ranked_wins: 0 };
    }
    let delta = 0;
    for (const m of ranked) if (Number.isFinite(m.ranked_delta)) delta += m.ranked_delta;
    const calib = ranked.filter(m => m.ranked_calibration_match);
    const firstReal = ranked.find(m => !m.ranked_calibration_match && m.ranked_display_badge);
    const placed = calib.length > 0;
    const baselineName = placed ? (badgeName(firstReal?.ranked_display_badge) || currentName)
      : (badgeName(ranked[0].ranked_display_badge) || rankNameAt(rh, startS * 1000)?.rank_name || currentName);
    return {
      ...base, has_data: true, current_rank_name: currentName || badgeName(ranked[ranked.length - 1].ranked_display_badge), baseline_rank_name: baselineName,
      placed_this_week: placed, points_delta: delta, direction: delta > 0 ? "up" : delta < 0 ? "down" : "same",
      // games Valve didn't score move no points and are neither a win nor a loss
      ranked_games: ranked.filter(m => !notScored(m.player_match_outcome)).length, ranked_wins: ranked.filter(m => matchWon(m) && !notScored(m.player_match_outcome)).length,
      window_is_full_week: true, baseline_ts: startS * 1000, current_ts: Date.now()
    };
  });
  board.sort((a, b) => (b.points_delta ?? -Infinity) - (a.points_delta ?? -Infinity) || (b.ranked_games || 0) - (a.ranked_games || 0));
  board.forEach((member, idx) => member.position = idx + 1);
  return board;
}

// ============================================================
// WEEKLY STATS LEADERBOARD (rolling last 7 days)
// ============================================================
// Same fields as weekly_recap, but a rolling window ending now (start is
// rounded to the hour so the cache key stays stable between cron runs).
async function buildWeeklyStatsLeaderboard(env, ctx) {
  const start = Math.floor((Date.now() / 1000 - WEEK_S) / 3600) * 3600;
  const board = await buildWindowBoard(env, ctx, start, null, CONFIG.TTL.STATS);
  board.forEach(m => { m.window_is_full_week = true; m.baseline_date = new Date(start * 1000).toISOString().slice(0, 10); });
  return board;
}

// ============================================================
// LIFETIME STATS LEADERBOARDS (stats / commends)
// ============================================================
// One batched hero-stats call for totals + cached match histories for
// single-match records. `metrics` keeps its old shape so BotGhost templates
// keep working; healing/commends are null (no longer exposed upstream).
async function buildAccountStatsLeaderboard(env, ctx, sortFn) {
  const off = await offGames(env), offR = await offRows(env, ctx).catch(() => ({}));
  const [{ totals: whole, error }, histories, careers] = await Promise.all([
    getSquadLifetimeTotals(env, ctx),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false))),
    careersOf(env, ctx, true).catch(() => ({}))
  ]), totals = lessRows(whole, offR);

  const board = squadIds.map((id, idx) => {
    const t = totals?.[id] ?? emptyAccountTotals();
    const { heroes, ...metrics } = t;
    // Valve's hero-stats only covers games it has full data for (teacup: 733 of 906), so games, wins,
    // win rate and K/D/A come from the match history instead - the same numbers as the profile and in game.
    // Same fields and types as before, so BotGhost templates keep working.
    const c = careers[id];
    if (c) Object.assign(metrics, { matches_played: c.games, games_won: c.wins, win_rate: c.wr == null ? "0.00" : (c.wr * 100).toFixed(2),
      kills: c.k, deaths: c.d, assists: c.a, kda: Number(c.kda.toFixed(2)), time_played_s: c.secs });
    return {
      account_id: id,
      nickname: SQUAD_MAP[id],
      mention: discordMention(id),
      photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
      data_fetched: !!totals,
      error_code: error,
      top_hero: heroes[0]?.hero ?? null,
      top_hero_emoji: heroes[0] ? heroEmojiTag(heroes[0].hero_id) : "",
      metrics: { ...metrics, records: computeMatchRecords(counted(histories[idx].data, off)) }
    };
  });

  board.sort(sortFn);
  board.forEach((member, idx) => (member.position = idx + 1));
  return board;
}

// Sorted by highest kills in a single match (true peak, from match history).
function buildStatsLeaderboard(env, ctx) {
  return buildAccountStatsLeaderboard(env, ctx, (a, b) => b.metrics.records.most_kills - a.metrics.records.most_kills || (a.metrics.records.most_kills_at || Infinity) - (b.metrics.records.most_kills_at || Infinity));
}

// Commends no longer exist in the API. This board now ranks Valve's official
// MVP awards (metrics.mvp_count) instead - same data source, zero extra calls.
function buildCommendsLeaderboard(env, ctx) {
  return buildAccountStatsLeaderboard(env, ctx, (a, b) => b.metrics.mvp_count - a.metrics.mvp_count || b.metrics.top3_count - a.metrics.top3_count);
}

// Master function to compile and store leaderboards
// A saved board says which games were off the books when it was worked out (`off`). When that has changed since, it's worked out again on the
// spot, for whoever asks first; the 10-minute run saves it to KV, once for however many games were switched meanwhile. Rank doesn't care.
const OFF_BOARD = type => !["rank", "peak", "movement"].includes(type);
async function rebuildAndStoreLeaderboard(type, env, ctx, save = true) {
  const key = `leaderboard_compiled:${type}:${CONFIG.CACHE_VERSION}`, off = OFF_BOARD(type) ? (await offGames(env)).key : "";
  log("LB REBUILD", `Pre-compiling ${key}...`); if (off) await medalIndex(env, ctx).catch(() => null);

  const data = type === 'rank' ? await buildRankLeaderboard(env, ctx)
  : type === 'commends' ? await buildCommendsLeaderboard(env, ctx)
  : type === 'peak' ? await buildSeasonPeakLeaderboard(env, ctx) // NEW
  : type === 'movement' ? await buildWeeklyMovementLeaderboard(env, ctx) // NEW
  : type === 'weekly_stats' ? await buildWeeklyStatsLeaderboard(env, ctx) // NEW
  : type === 'weekly_recap' ? await buildWeeklyRecapLeaderboard(env, ctx) // NEW: exact Friday-checkpoint diff
  : type === 'squad_carry' ? await buildSquadCarryLeaderboard(env, ctx) // NEW: who carried shared squad games this week
  : type === 'kill_record' ? await buildKillRecordLeaderboard(env, ctx) // NEW: true all-time highest kills in any single match
  : type === 'assist_record' ? await buildAssistRecordLeaderboard(env, ctx) // NEW: true all-time highest assists in any single match
  : type === 'badges' ? await buildBadgesLeaderboard(env, ctx) // NEW: achievement/badge counts
  : type === 'badge_directory' ? await (async () => { const a = buildBadgeArchiveAll(await medalIndex(env, ctx)); return { ...a, compact_by_tier: a.tiers }; })() // Badges 2.0 (compact_by_tier kept for old BotGhost variables)
  : type === 'lineup' ? await buildLineupLeaderboard(env, ctx) // NEW: best 3/4/5/6-stack combos
  : type === 'synergy' ? await buildHeroSynergyLeaderboard(env, ctx) // NEW: best hero-pairing combos
  : type === 'weekly_moments' ? await buildWeeklyMomentsLeaderboard(env, ctx) // NEW: Bloodbath/Marathon/Speedrun/One Trick/Explorer/Power Duo
  : await buildStatsLeaderboard(env, ctx);
  const sure = offSure(off), payload = { data, ...(off ? { off: sure ? off : `${off}~` } : {}), expiresAt: Date.now() + (sure ? getJitteredTTL(CONFIG.TTL.LEADERBOARD) : 60000) };

  // Write to KV only when the board actually changed. Isolates are often
  // fresh on each cron run, so compare against the stored copy (a KV read is
  // cheap - 100k/day - a write is not - 1k/day on the free plan).
  const dataJson = JSON.stringify(data);
  const kvBinding = env.DEADLOCK_KV || env.KV;
  save &&= sure; let unchanged = !save || (memoryCache.get(key)?._json === dataJson && memoryCache.get(key).kept === off), kept = null;
  if (!unchanged && kvBinding) {
    try { const prev = JSON.parse((await kvBinding.get(key)) || "null"); unchanged = !!prev && (prev.off || "") === off && JSON.stringify(prev.data) === dataJson; } catch (e) {}
  }
  if (save && unchanged) kept = off;
  if (kvBinding && !unchanged) {
    try {
      await kvBinding.put(key, JSON.stringify(payload), { expirationTtl: 7 * 86400 }); kept = off;
    } catch (e) { log("KV LB ERR", e.message); }
  }
  payload._json = dataJson; payload.kept = kept;   // the games that were off in the copy KV has by now (null: don't know)
  memoryCache.set(key, payload);
  return data;
}

const LB_REBUILD_TRIED = new Map();
// User-facing leaderboard fetcher (Acts like a static file read)
async function getCachedLeaderboard(type, env, ctx) {
  const key = `leaderboard_compiled:${type}:${CONFIG.CACHE_VERSION}`;

  let cachedPayload = memoryCache.get(key);
  const kvBinding = env.DEADLOCK_KV || env.KV;

  if (!cachedPayload && kvBinding) {
    try {
      const kvStr = await kvBinding.get(key);
      if (kvStr) {
        cachedPayload = JSON.parse(kvStr);
        memoryCache.set(key, cachedPayload);
      }
    } catch (e) {}
  }

  // worked out with other games off the books than now: never show that one
  const off = OFF_BOARD(type) ? (await offGames(env)).key : "", was = cachedPayload?.off || "";
  if (cachedPayload && was !== off && !(was === `${off}~` && Date.now() < cachedPayload.expiresAt)) return await rebuildAndStoreLeaderboard(type, env, ctx, false).catch(() => cachedPayload.data);

  // Cache First Architecture: If we have ANY compiled data, return it instantly.
  if (cachedPayload) {
    const now = Date.now();
    const isExpired = now > cachedPayload.expiresAt;
    // If it's expired, return stale data to user immediately, but trigger background rebuild
    // The cron rebuilds every board every 10 minutes; an unchanged board keeps its old save time,
    // so "expired" here usually just means "unchanged". Rebuild at most once per 10 min per copy.
    const lastTry = LB_REBUILD_TRIED.get(key) || 0;
    if (isExpired && Date.now() - lastTry > CONFIG.TTL.LEADERBOARD) {
      LB_REBUILD_TRIED.set(key, Date.now());
      const rebuildTask = rebuildAndStoreLeaderboard(type, env, ctx).catch(e=>{});
      if (ctx && ctx.waitUntil) ctx.waitUntil(rebuildTask);
    }
    return cachedPayload.data;
  }

  // Absolute cold start fallback (Should only happen on initial deploy)
  return await rebuildAndStoreLeaderboard(type, env, ctx);
}

// ============================================================
// USAGE WATCH (free plan limits)
// ============================================================
// Two limits fail silently on the free plan: 1,000 KV writes a day (a save just fails) and the
// CPU time per run (Cloudflare kills the run - status "exceededResources"). Neither shows up in
// this worker's own data, so ?type=health asks Cloudflare's analytics for the real numbers.
// Needs: CF_ACCOUNT_ID (in wrangler.jsonc) and the secret CF_API_TOKEN ("Account Analytics: Read").
// Also counts this worker's own KV writes per run (the cron's count is in the cron status).
const KV_DAILY_WRITE_LIMIT = 1000;
const kvStats = { puts: 0, failed: 0, last_error: null, since: Date.now() }; // this copy of the worker
// THE TEST SITE (the "test" branch, built by Cloudflare as a preview with its own address; see "previews" in
// wrangler.jsonc). It reads the live data but must never change it: KV writes stay in this copy's memory,
// the gallery is read-only, and it has no secrets or cron, so it can't post to Discord or sign anyone in.
const isTestSite = env => env?.TEST_SITE === "1";
const testKv = new Map();
function testSiteEnv(env) {
  const kv = env.DEADLOCK_KV, r2 = env.MEMORIES;
  const safeKv = kv && {
    __counting: true,
    get: async (key, opt) => {
      if (Array.isArray(key) || !testKv.has(key)) return kv.get(key, opt);
      const v = testKv.get(key); return v == null ? null : (opt === "json" || opt?.type === "json") ? JSON.parse(v) : v;
    },
    getWithMetadata: (...a) => kv.getWithMetadata(...a), list: (...a) => kv.list(...a),
    put: async (key, v) => { if (testKv.size > 400) testKv.clear(); testKv.set(key, typeof v === "string" ? v : null); },
    delete: async key => { testKv.set(key, null); }
  };
  const no = async () => { throw new Error("The test site can't change the gallery."); };
  const safeR2 = r2 && { get: (...a) => r2.get(...a), head: (...a) => r2.head(...a), list: (...a) => r2.list(...a), put: no, delete: no, createMultipartUpload: no, resumeMultipartUpload: no };
  return { ...env, DEADLOCK_KV: safeKv, KV: undefined, MEMORIES: safeR2 };
}
function countingEnv(env, run) {
  if (isTestSite(env)) return testSiteEnv(env);
  const kv = env.DEADLOCK_KV;
  if (!kv || kv.__counting) return env;
  const wrapped = {
    __counting: true,
    get: (...a) => kv.get(...a), getWithMetadata: (...a) => kv.getWithMetadata(...a), list: (...a) => kv.list(...a),
    delete: (...a) => { run.puts++; kvStats.puts++; return kv.delete(...a); },
    put: async (...a) => {
      run.puts++; kvStats.puts++;
      try { return await kv.put(...a); }
      catch (e) { run.failed++; kvStats.failed++; kvStats.last_error = { at: Date.now(), key: String(a[0]).slice(0, 80), message: String(e?.message || e).slice(0, 200) }; throw e; }
    }
  };
  return { ...env, DEADLOCK_KV: wrapped };
}

let USAGE_MEMO = null;
async function cloudflareUsage(env) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) return { configured: false, how: "Add CF_ACCOUNT_ID to wrangler.jsonc and a secret CF_API_TOKEN with 'Account Analytics: Read' to see real usage here." };
  if (USAGE_MEMO && Date.now() - USAGE_MEMO.t < 5 * 60 * 1000) return USAGE_MEMO.v;
  const now = new Date(), today = now.toISOString().slice(0, 10);
  const query = `query($a: string!, $d: Date!, $s: Time!, $e: Time!, $w: string!) { viewer { accounts(filter: { accountTag: $a }) {
    kv: kvOperationsAdaptiveGroups(limit: 50, filter: { date_geq: $d, date_leq: $d }) { sum { requests } dimensions { actionType } }
    wk: workersInvocationsAdaptive(limit: 50, filter: { scriptName: $w, datetime_geq: $s, datetime_leq: $e }) { sum { requests errors } quantiles { cpuTimeP50 cpuTimeP99 } dimensions { status } }
  } } }`;
  const variables = { a: env.CF_ACCOUNT_ID, d: today, s: new Date(now.getTime() - 86400000).toISOString(), e: now.toISOString(), w: "deadlock-api-proxy" };
  let v;
  try {
    const res = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST",
      headers: { "Authorization": `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
    const j = await res.json();
    if (j.errors?.length) throw new Error(j.errors.map(e => e.message).join("; "));
    const acc = j.data?.viewer?.accounts?.[0] || {};
    const kvOps = {}; for (const g of acc.kv || []) kvOps[g.dimensions.actionType] = (kvOps[g.dimensions.actionType] || 0) + num(g.sum.requests);
    const writes = num(kvOps.write) + num(kvOps.delete) + num(kvOps.list); // all three count toward the free daily limit
    const byStatus = {}; let maxP99 = 0;
    for (const g of acc.wk || []) {
      const st = g.dimensions.status;
      byStatus[st] = (byStatus[st] || 0) + num(g.sum.requests);
      maxP99 = Math.max(maxP99, num(g.quantiles?.cpuTimeP99));
    }
    const warnings = [];
    if (writes >= 0.8 * KV_DAILY_WRITE_LIMIT) warnings.push(`KV writes today: ${writes} of ${KV_DAILY_WRITE_LIMIT} - saves start failing at the limit (resets 00:00 UTC = 3 am Saudi).`);
    if (byStatus.exceededResources) warnings.push(`${byStatus.exceededResources} run(s) in the last 24 h were stopped for using too much CPU or memory.`);
    if (byStatus.scriptThrewException) warnings.push(`${byStatus.scriptThrewException} run(s) in the last 24 h crashed with an error.`);
    v = { configured: true, kv_today_utc: { writes_deletes_lists: writes, limit: KV_DAILY_WRITE_LIMIT, used_pct: Math.round(100 * writes / KV_DAILY_WRITE_LIMIT), reads: num(kvOps.read), by_type: kvOps },
      worker_last_24h: { by_status: byStatus, cpu_p99_ms: Math.round(maxP99 / 10) / 100 }, warnings, ok: !warnings.length };
  } catch (e) { v = { configured: true, error: String(e.message || e).slice(0, 300) }; }
  // Wavelength rooms (Durable Objects: 100,000 requests a day free) and the memories bucket
  // (R2: 1 million writes a month free). Asked separately so a change in either dataset can't
  // break the KV numbers above.
  try {
    const q2 = `query($a: string!, $d: Date!, $m: Date!) { viewer { accounts(filter: { accountTag: $a }) {
      dobj: durableObjectsInvocationsAdaptiveGroups(limit: 10, filter: { date_geq: $d, date_leq: $d }) { sum { requests } }
      r2: r2OperationsAdaptiveGroups(limit: 50, filter: { date_geq: $m, date_leq: $d }) { sum { requests } dimensions { actionType } }
    } } }`;
    const res = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST",
      headers: { "Authorization": `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: q2, variables: { a: env.CF_ACCOUNT_ID, d: today, m: today.slice(0, 8) + "01" } }) });
    const j = await res.json(), acc = j.data?.viewer?.accounts?.[0] || {};
    if (j.errors?.length) throw new Error(j.errors.map(e => e.message).join("; "));
    const doReq = (acc.dobj || []).reduce((t, g) => t + num(g.sum.requests), 0);
    const READS = new Set(["GetObject", "HeadObject", "HeadBucket", "UsageSummary", "GetBucketEncryption", "GetBucketLocation", "GetBucketCors", "GetBucketLifecycleConfiguration"]);
    let r2w = 0, r2r = 0; for (const g of acc.r2 || []) { if (READS.has(g.dimensions.actionType)) r2r += num(g.sum.requests); else r2w += num(g.sum.requests); }
    v.wavelength_today_utc = { requests: doReq, limit: 100000, used_pct: Math.round(doReq / 1000) };
    v.memories_this_month = { writes: r2w, write_limit: 1000000, reads: r2r, read_limit: 10000000 };
    if (doReq >= 80000) (v.warnings ||= []).push(`Wavelength used ${doReq} of 100,000 free requests today.`);
    if (r2w >= 800000) (v.warnings ||= []).push(`Memories used ${r2w} of 1,000,000 free writes this month.`);
    if (v.warnings?.length) v.ok = false;
  } catch (e) { v.extra_error = String(e.message || e).slice(0, 200); }
  USAGE_MEMO = { t: Date.now(), v };
  return v;
}

// ============================================================
// NEW: HEALTH ENDPOINT HANDLER
// ============================================================
// Read-only diagnostics: last cron run + per-key cache freshness, without
// triggering any live upstream fetches (see peekCacheStatus). Meant for
// checking from Discord/a browser instead of digging through Workers logs.
async function handleHealthRequest(env, RESPONSE_HEADERS) {
  const kvBinding = env.DEADLOCK_KV || env.KV;

  let cronStatus = null;
  if (kvBinding) {
    try {
      const raw = await kvBinding.get("_meta:cron_status");
      if (raw) cronStatus = JSON.parse(raw);
    } catch (e) { /* leave null */ }
  }

  const endpointDefs = [["mates:v2", CONFIG.TTL.MATES], ["history", CONFIG.TTL.HISTORY]];
  const squadWide = [["rank:squad", CONFIG.TTL.RANK], ["herostats:squad", CONFIG.TTL.STATS]];

  const cachePeeks = await Promise.all([
    ...squadIds.flatMap(id => endpointDefs.map(async ([label, ttl]) => {
      const status = await peekCacheStatus(`${label}:${id}`, ttl, env);
      return { id, label, key: `${label}:${id}`, ...status };
    })),
    ...squadWide.map(async ([key, ttl]) => ({ id: null, label: key, key, ...(await peekCacheStatus(key, ttl, env)) }))
  ]);

  const summary = { fresh: 0, stale: 0, missing: 0 };
  const problems = [];
  for (const p of cachePeeks) {
    summary[p.status] = (summary[p.status] || 0) + 1;
    if (p.status === "missing" || p.has_error) {
      problems.push({ key: p.key, nickname: p.id ? SQUAD_MAP[p.id] : "squad", status: p.status, has_error: !!p.has_error });
    }
  }

  const leaderboardPeeks = await Promise.all(
    ["rank", "stats", "commends", "peak", "movement", "weekly_stats", "weekly_recap", "squad_carry", "weekly_moments", "kill_record", "assist_record", "badges", "badge_directory", "lineup", "synergy"].map(async type => {
      const status = await peekCacheStatus(`leaderboard_compiled:${type}:${CONFIG.CACHE_VERSION}`, CONFIG.TTL.LEADERBOARD, env);
      return { type, ...status };
    })
  );

  const now = Date.now();
  const usage = await cloudflareUsage(env);
  const cronRecent = cronStatus && now - cronStatus.last_run_ts < 90 * 60 * 1000;
  const body = {
    ok: cronStatus ? (cronStatus.error === null && cronStatus.tasks_failed === 0 && usage.ok !== false) : null,
    usage,
    memories: { storage_connected: !!env.MEMORIES, upload_password_set: !!env.MEMORY_UPLOAD_KEY, admin_password_set: !!env.MEMORY_ADMIN_KEY },
    kv_writes_this_worker_copy: { puts: kvStats.puts, failed: kvStats.failed, last_error: kvStats.last_error, since: kvStats.since },
    cron: cronStatus ? {
      last_run_ts: cronStatus.last_run_ts,
      last_run_ago_seconds: Math.round((now - cronStatus.last_run_ts) / 1000),
      duration_ms: cronStatus.duration_ms,
      tasks_ok: cronStatus.tasks_ok,
      tasks_failed: cronStatus.tasks_failed,
      error: cronStatus.error,
      players: cronStatus.players,
      kv_writes_last_run: cronStatus.kv_writes ?? null,
      kv_write_failures_last_run: cronStatus.kv_write_failures ?? null
    } : { note: "No cron run recorded yet - either the cron trigger hasn't fired since this feature was deployed, or this Worker has never run its scheduled handler." },
    cache_note: "Upstream data is cached in worker memory only (KV is saved for durable state), so 'missing' here just means this worker instance hasn't fetched it yet.",
    cache_summary: summary,
    cache_problems: problems,
    // Boards are rebuilt by every cron run but only SAVED when they change, so "age" is the time
    // since the content last changed (a finished week never changes) - not a sign of a problem.
    leaderboards_note: cronRecent ? "All boards are rebuilt every 10 minutes by the cron; age = time since the content last changed." : "The cron hasn't reported in over 90 minutes - boards may really be out of date.",
    leaderboards: leaderboardPeeks.map(({ status, ...l }) => ({ ...l, status: status === "missing" ? "missing" : cronRecent ? "current" : status })),
    cache_version: CONFIG.CACHE_VERSION,
    checked_at: now
  };

  return new Response(JSON.stringify(body), { headers: RESPONSE_HEADERS });
}

// ============================================================
// THE WEBSITE  -  https://api.fairfaxstats.com/?type=site
// One page served by this worker. It reads the same data the bot uses:
//   ?type=site_data              - squad, latest squad games, this week (one call for the home page)
//   ?type=medal_case             - every badge: who has it, how many times, and each player's progress
//   ?type=off_games              - the games teacup took off the books, why, and the medals that had come from them
//   ?type=history_page&warm=0    - match history pages (warm=0: no Discord picture is made or saved)
//   ?type=weekly_report          - the weekly report and its awards
// ============================================================
// Ranked or not, for each recent game. New games carry it; older ones are looked up once in one
// light call (match info only) and remembered, so a KV write happens only when something was missing.
const modeKind = mm => mm == null ? null : (mm === 4 || mm === 8 || mm === "Ranked") ? "ranked" : (mm === 1 || mm === "Unranked") ? "unranked" : (mm === 2 || mm === "PrivateLobby") ? "private" : "other";
async function siteMatchModes(env, entries) {
  const key = "site:modes:v1", kv = env.DEADLOCK_KV || env.KV;
  let map = memoryCache.get(key);
  if (!map) { try { map = kv ? JSON.parse(await kv.get(key) || "{}") : {}; } catch (e) { map = {}; } memoryCache.set(key, map); }
  const missing = entries.filter(e => e.mm == null && map[e.match_id] == null).map(e => e.match_id);
  if (missing.length && !memoryCache.get(key + ":tried")) {
    memoryCache.set(key + ":tried", 1);
    try {
      const r = await siteTimeout(fetch(`${API_BASE}/matches/metadata?match_ids=${missing.join(",")}&include_info=true&limit=${missing.length}`, { headers: API_HEADERS }), 3500, null);
      const list = r && r.ok ? await r.json() : [];
      let got = 0;
      for (const x of Array.isArray(list) ? list : []) {
        const mm = x?.match_mode ?? x?.match_info?.match_mode;
        if (x?.match_id != null && mm != null) { map[x.match_id] = mm; got++; }
      }
      if (got) {
        const keep = Object.keys(map).sort((a, b) => b - a).slice(0, 200);
        map = Object.fromEntries(keep.map(k => [k, map[k]])); memoryCache.set(key, map);
        if (kv) { try { await kv.put(key, JSON.stringify(map)); } catch (e) {} }
      }
    } catch (e) {}
  }
  return map;
}
// "account:match" for every game Valve didn't score, read from the five match histories (rows saved
// before the scan kept this flag don't carry it, so the histories are the source for older games)
async function notScoredSet(env, ctx, hists = null) {
  const hit = memoryCache.get("ns:set");
  if (!hists && hit && Date.now() - hit.t < 120000) return hit.v;
  const list = hists || await Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false, null, { staleOk: true }).catch(() => ({}))));
  const out = new Set(), late = new Map(), since = Date.now() / 1000 - 4 * 86400;
  list.forEach((h, i) => { for (const m of extractMatchList(h?.data)) {
    if (notScored(m.player_match_outcome)) out.add(`${squadIds[i]}:${m.match_id}`);
    const st = unixTime(m.start_time); if (!(st > since) || isStreetBrawlMatch(m) || (m.match_mode != null && ![1, 4, 8].includes(m.match_mode)) || num(m.match_duration_s) < 480) continue;
    const e = late.get(num(m.match_id)) || { match_id: num(m.match_id), start: st, dur_s: num(m.match_duration_s), mm: m.match_mode ?? null, late: 1, rows: [] }; late.set(e.match_id, e);
    e.rows.push({ id: squadIds[i], hero_id: m.hero_id, k: num(m.player_kills), d: num(m.player_deaths), a: num(m.player_assists), rating: null, won: matchWon(m) ? 1 : 0, nw: m.net_worth ?? null, lh: m.last_hits ?? null, new: [] });
  } });
  memoryCache.set("ns:set", { t: Date.now(), v: out, late: [...late.values()] });
  return out;
}
// The newest games as the site lists them. deadlock-api can take minutes or hours to hand a game over in full, and only
// then can the scan rate it. The five match histories know about it at once, so it's listed right away, without a rating.
const LIST_GAMES = 25;
function listedGames(idx, late = memoryCache.get("ns:set")?.late) {
  const games = [...(idx?.recent || [])], have = new Set(games.map(e => num(e.match_id))), from = games.length ? Math.min(...games.map(e => num(e.start))) : 0;
  for (const e of late || []) if (!have.has(e.match_id) && e.start > from) games.push(e);
  return games.sort((a, b) => b.match_id - a.match_id).slice(0, LIST_GAMES);
}
function siteGameEntry(e, modes = {}, ns = new Set()) {
  const isNs = r => !!r.ns || ns.has(`${r.id}:${e.match_id}`);
  const rows = [...e.rows].sort((a, b) => b.rating - a.rating);
  // the result is the squad's: a not-scored row is neither, and a game nobody was scored in is "not_scored"
  const scored = rows.filter(r => !isNs(r));
  const allWon = scored.length > 0 && scored.every(r => r.won === 1), allLost = scored.length > 0 && scored.every(r => r.won !== 1);
  const best = rows[0];
  const img = gameImageUrls(e.match_id, best?.id);
  return {
    match_id: String(e.match_id), start: e.start || null, duration: fmtTime(num(e.dur_s)),
    result: !scored.length ? "not_scored" : allWon ? "win" : allLost ? "loss" : "split", together: squadTogether(e).short,
    mode: modeKind(e.mm ?? modes[e.match_id] ?? null), ...(e.late ? { late: true } : {}),
    image: img.image, page: img.page,
    rows: rows.map(r => ({
      id: String(r.id), name: SQUAD_MAP[r.id] || String(r.id), hero_id: r.hero_id, hero: heroName(r.hero_id), hero_image: heroArt(r.hero_id, isNs(r) ? "card" : r.won === 1 ? "won" : "lost") || heroArt(r.hero_id, "card"), hero_card: heroArt(r.hero_id, "card"),
      k: num(r.k), d: num(r.d), a: num(r.a), rating: r.rating == null ? null : Math.round(num(r.rating) * 10) / 10, grade: r.rating == null ? null : gradeFor(num(r.rating)).grade, grade_color: r.rating == null ? null : gradeFor(num(r.rating)).grade_color, won: r.won === 1, ...(isNs(r) ? { ns: true } : {}),
      souls: r.nw != null ? num(r.nw) : null,
      new_badges: (r.new || []).map(id => BADGES_V2.find(b => b.id === id)).filter(Boolean).map(b => ({ id: b.id, name: b.name, tier: b.tier, cat: b.l }))
    }))
  };
}

const siteTimeout = (p, ms, fallback) => Promise.race([Promise.resolve(p).catch(() => fallback), new Promise(r => setTimeout(() => r(fallback), ms))]);
async function buildSiteData(env, ctx) {
  const [idx, rankLb, week] = await Promise.all([
    medalIndex(env, ctx).catch(() => null),
    siteTimeout(getCachedLeaderboard("rank", env, ctx), 4000, []),
    siteTimeout(buildWeeklyReport(env, ctx, "current"), 4000, null) // the home page never waits long on the week
  ]);
  const ns = await siteTimeout(notScoredSet(env, ctx), 5000, new Set()), recent = listedGames(idx), modes = await siteMatchModes(env, recent).catch(() => ({}));
  const games = recent.map(e => siteGameEntry(e, modes, ns));
  const rankOf = id => (Array.isArray(rankLb) ? rankLb : []).find(r => String(r.account_id) === id) || null;
  const players = squadIds.map(id => {
    const rk = rankOf(id), mine = idx?.firsts?.[id] || {};
    const owned = BADGES_V2.filter(b => mine[b.id]);
    const last = games.find(g => g.rows.some(r => r.id === id));
    const lr = last?.rows.find(r => r.id === id);
    const wp = week?.players?.[id];
    return {
      id, name: SQUAD_MAP[id], photo: SQUAD_PHOTOS[id] || null, identity_hero: heroName(SQUAD_IDENTITY_HEROES[id]),
      rank: rk ? { name: rk.rank_name || null, subrank: rk.ranked_subrank ?? null, points: rk.rank_points ?? null, score: num(rk.rank_score), image: rk.rank_image_wiki || null, image_live: rk.rank_image || null,
        position: rk.position ?? null, win_streak: rk.win_streak ?? null, peak: rk.season_peak?.rank_name || null } : null,
      medals: { count: owned.length, total: BADGES_V2.length, ...Object.fromEntries(TIER_ORDER.map(t => [t, owned.filter(b => b.tier === t).length])) },
      last_game: lr ? { match_id: last.match_id, start: last.start, hero: lr.hero, hero_image: lr.hero_image, won: lr.won, ...(lr.ns ? { ns: true } : {}), k: lr.k, d: lr.d, a: lr.a, rating: lr.rating, grade: lr.grade, image: gameImageUrls(last.match_id, id).image } : null,
      week: wp ? { games: wp.games, wins: wp.wins, avg_rating: wp.games ? Math.round(wp.avg * 10) / 10 : null, k: wp.k, d: wp.d, a: wp.a, hours: Math.round(wp.secs / 360) / 10, rank_points: wp.rp || 0 } : null
    };
  }).sort((a, b) => num(b.rank?.score) - num(a.rank?.score));
  return {
    version: CONFIG.CACHE_VERSION, generated_at: Math.floor(Date.now() / 1000),
    newest_game_at: games[0]?.start || null,
    players, games,
    // the week can take a few seconds after the worker wakes up: say so, instead of "no games this week"
    week_ready: !!week,
    week: week ? { period: week.period, start: week.start, end: week.end, summary: week.summary, potw: week.player_of_the_week, awards: (week.awards || []).length } : null,
    boards: POSTER_BOARDS,
    medal_items: await applyMedalItems(env),
    off: (await siteBook(env)).off || {}   // the games that don't count (site/app.js, isOff)
  };
}

// ?type=off_games: the games teacup took off the books, newest first. Who played, how it went, why, and the medals that had come from them
// (kept: the medal is still theirs, from another game)
async function buildOffGames(env, ctx) {
  const off = (await siteBook(env)).off || {}, ids = Object.keys(off); if (!ids.length) return { games: [] };
  const [hs, raw, idx] = await Promise.all([Promise.all(squadIds.map(id => hxRowsFor(id, env, ctx, false).catch(() => null))), updateBadgeIndex(env, ctx, -1).catch(() => null), medalIndex(env, ctx).catch(() => null)]), B = new Map(BADGES_V2.map(b => [b.id, b]));
  return { games: ids.map(mid => {
    const L = squadIds.map((id, i) => { const r = hs[i]?.rows.find(x => String(x.id) === mid); return r && { id, r, h: hs[i].heroes[r.hero] || [] }; }).filter(Boolean), one = L[0]?.r;
    return { match_id: mid, why: off[mid].r || "", at: off[mid].at || null, start: one?.start ?? null, secs: one?.dur ?? null,
      rows: L.map(({ id, r, h }) => ({ name: SQUAD_MAP[id], hero: h[0] || "", hero_image: (r.ns ? h[1] : r.won ? h[2] : h[3]) || h[1] || null, won: !!r.won, ns: !!r.ns, k: r.k, d: r.d, a: r.a, rating: r.rating })),
      medals: squadIds.flatMap(id => Object.entries(raw?.firsts?.[id] || {}).filter(([b, e]) => String(e[0]) === mid && B.has(b)).map(([b]) => ({ who: SQUAD_MAP[id], id: b, name: B.get(b).name, tier: B.get(b).tier, kept: !!idx?.firsts?.[id]?.[b] }))) };
  }).sort((a, b) => num(b.start) - num(a.start) || num(b.at) - num(a.at)) };
}

function buildMedalCase(idx) {
  const fir = idx?.firsts || {};
  const tiers = Object.fromEntries(TIER_ORDER.map(t => [t, { name: BADGE_TIERS[t].name, color: BADGE_TIERS[t].color, total: BADGES_V2.filter(b => b.tier === t).length }]));
  const badges = [...BADGES_V2].sort((a, b) => b.order - a.order || a.i - b.i).map(b => {
    const g = BADGE_GOALS[b.id];
    const players = {};
    for (const id of squadIds) {
      const f = fir[id]?.[b.id];
      const best = g ? num(idx?.best?.[id]?.[g[0]]?.[0]) : null;
      players[SQUAD_MAP[id]] = f ? { times: num(f[1]) || 1, first_time: f[2] || null, first_match: f[0] || null }
        : g ? { times: 0, best: fmtGoal(g[0], best), goal: fmtGoal(g[0], g[1]), pct: Math.floor(Math.max(0, Math.min(0.999, best / g[1])) * 100),
                ratio: Math.round(Math.max(0, best / g[1]) * 1e6) / 1e6 } : { times: 0 }; // ratio: unrounded, so 99.4 beats 98.9 even though both show 99%
    }
    return { id: b.id, name: b.name, tier: b.tier, cat: b.l, how: medalText(b), desc: b.desc, holders: Object.values(players).filter(p => p.times).length, players };
  });
  return { squad: squadIds.map(id => SQUAD_MAP[id]), total: BADGES_V2.length, tiers, badges };
}

// Website build number: changes when only the website changes (the data caches keep their version).
const SITE_BUILD = "127";

// =====================================================================================
// MEMORIES: squad clips and pictures, kept in R2 (binding MEMORIES, bucket fairfax-memories).
//   GET  ?type=memories                         the list (newest first) + what this visitor can do
//   POST ?type=memory_upload  body = the file   header X-Upload-Key, X-Memory-Meta (url-encoded JSON)
//   POST ?type=memory_poster&id=…  body = jpeg  the cover frame for a clip, sent right after it
//   GET  ?type=memory_file&id=…[&part=poster]   streams the file (Range requests, so videos can seek)
//   POST ?type=memory_delete&id=…               header X-Admin-Key
//   POST ?type=memory_check                     header X-Upload-Key / X-Admin-Key: which key is right
// Secrets: MEMORY_UPLOAD_KEY (the squad's password to post), MEMORY_ADMIN_KEY (yours: post + delete).
// The list lives in the bucket too (index.json), written with an etag check so two uploads at
// once can't overwrite each other. Files are only ever served as the media type they were checked
// against, with nosniff and a locked-down CSP, so an upload can never run as a page on this site.
// =====================================================================================
// The Deadlock winter event (Valve: 10 December 2026 to 12 January 2027, 22:00 UTC). Memories can be marked
// as event memories until it ends; the mark stays on them afterwards.
const WINTER_EVENT = { id: "winter-2026", name: "Winter event 2026", from: Date.UTC(2026, 11, 10) / 1000, get to() { return houseRule("event_to"); } };   // Valve ends it on 12 January 2027, 22:00 UTC
const eventOpen = () => { const now = Date.now() / 1000; return now >= WINTER_EVENT.from && now < WINTER_EVENT.to; };
const MEM_INDEX = "index.json";
const MEM_MAX_BYTES = 95 * 1024 * 1024;           // Cloudflare's free plan stops request bodies at 100 MB
const MEM_POSTER_MAX = 3 * 1024 * 1024;
const MEM_STORAGE_SOFT_LIMIT = 10 * 1024 ** 3;    // R2's free storage
const MEM_TYPES = {
  "video/mp4": ["video", "mp4"], "video/webm": ["video", "webm"], "video/quicktime": ["video", "mov"],
  "image/jpeg": ["image", "jpg"], "image/png": ["image", "png"], "image/webp": ["image", "webp"], "image/gif": ["image", "gif"]
};
const memJson = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
function sameSecret(given, want) {
  if (!want || typeof given !== "string" || !given) return false;
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(want);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}
// Who may post / delete: a signed-in squad member (Discord), or the old passwords until sign-in is set up.
// Wrong passwords count toward the lockout (5 tries, then 15 minutes).
async function memAccess(req, env) {
  const user = await sessionUser(req, env), B = await siteBook(env);
  const up = req.headers.get("X-Upload-Key"), ad = req.headers.get("X-Admin-Key");
  let admin = !!user?.admin, poster = mayDo(B, "mem_post", user), locked = false; const del = mayDo(B, "mem_del", user);
  if ((up || ad) && !user && !authConfigured(env) && !isTestSite(env)) {
    const g = await guardCheck(env, req);
    if (g.locked) locked = true;
    else {
      const adOk = sameSecret(ad, env.MEMORY_ADMIN_KEY), upOk = sameSecret(up, env.MEMORY_UPLOAD_KEY) || sameSecret(up, env.MEMORY_ADMIN_KEY);
      admin = adOk; poster = adOk || upOk;
      if ((ad && !adOk) || (up && !upOk && !adOk)) await guardFail(env, req);
    }
  }
  return { user, admin, poster, locked, del: del || admin };
}
async function memReadIndex(bucket) {
  const o = await bucket.get(MEM_INDEX);
  if (!o) return { etag: null, idx: { posts: [] } };
  try { return { etag: o.etag, idx: await o.json() }; } catch (e) { return { etag: o.etag, idx: { posts: [] } }; }
}
// read-change-write with an etag guard; retries if someone else wrote in between
async function memUpdateIndex(bucket, change) {
  for (let i = 0; i < 6; i++) {
    const { etag, idx } = await memReadIndex(bucket);
    const out = change(idx);
    if (out === false) return idx;
    const ok = await bucket.put(MEM_INDEX, JSON.stringify(idx), {
      httpMetadata: { contentType: "application/json" },
      onlyIf: etag ? { etagMatches: etag } : { uploadedBefore: new Date(0) }
    });
    if (ok) return idx;
    await new Promise(r => setTimeout(r, 60 + Math.random() * 140));
  }
  throw new Error("The gallery list was busy. Try again.");
}
const memClean = (v, max) => String(v ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
async function handleMemories(mode, request, url, env) {
  const bucket = env.MEMORIES;
  const demo = isTestSite(env); // the test site shows the form and answers like the real one, but saves nothing
  const can = { upload: demo || !!(env.MEMORY_UPLOAD_KEY || env.MEMORY_ADMIN_KEY) || authConfigured(env), delete: !!env.MEMORY_ADMIN_KEY || authConfigured(env), signin: authConfigured(env) || demo, demo: demo || undefined };
  const acc = request.method === "POST" ? await memAccess(request, env) : null;
  if (acc?.locked) return memJson({ error: "Too many wrong passwords. Try again in 15 minutes." }, 429);
  if (!bucket) return memJson({ ready: false, posts: [], can, why: "Storage isn't connected yet: the R2 bucket binding MEMORIES is missing." }, mode === "memories" ? 200 : 503);
  try {
    if (mode === "memories") {
      const { idx } = await memReadIndex(bucket);
      const posts = idx.posts.slice().sort((a, b) => b.at - a.at);
      const bytes = posts.reduce((t, p) => t + (p.size || 0) + (p.poster_size || 0), 0);
      return memJson({ ready: true, can, event: { ...WINTER_EVENT, open: eventOpen() }, posts, bytes, limit_bytes: MEM_STORAGE_SOFT_LIMIT, max_file: MEM_MAX_BYTES });
    }
    if (mode === "memory_check") {
      if (request.method !== "POST") return memJson({ error: "Use POST." }, 405);
      return memJson({ upload: acc.poster, admin: acc.admin, user: acc.user });
    }
    if (mode === "memory_file") {
      const id = String(url.searchParams.get("id") || "");
      if (!/^[a-z0-9]{6,32}$/.test(id)) return memJson({ error: "No such memory." }, 404);
      const { idx } = await memReadIndex(bucket);
      const post = idx.posts.find(p => p.id === id);
      const wantPoster = url.searchParams.get("part") === "poster";
      if (!post || (wantPoster && !post.poster)) return memJson({ error: "No such memory." }, 404);
      const key = wantPoster ? `m/${id}/poster.jpg` : post.key;
      const type = wantPoster ? "image/jpeg" : post.type;
      const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Content-Disposition": "inline",
        "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" };
      const obj = await bucket.get(key, request.headers.has("Range") ? { range: request.headers, onlyIf: request.headers } : { onlyIf: request.headers });
      if (!obj) return memJson({ error: "That file is gone." }, 404);
      head.ETag = obj.httpEtag;
      if (!("body" in obj) || !obj.body) return new Response(null, { status: 304, headers: head });
      const r = obj.range;
      if (request.headers.has("Range") && r) {
        const start = typeof r.suffix === "number" ? Math.max(0, obj.size - r.suffix) : (r.offset ?? 0);
        const end = typeof r.suffix === "number" ? obj.size - 1 : (typeof r.length === "number" ? Math.min(obj.size - 1, start + r.length - 1) : obj.size - 1);
        head["Content-Range"] = `bytes ${start}-${end}/${obj.size}`; head["Content-Length"] = String(end - start + 1);
        return new Response(obj.body, { status: 206, headers: head });
      }
      head["Content-Length"] = String(obj.size);
      return new Response(obj.body, { headers: head });
    }
    if (request.method !== "POST") return memJson({ error: "Use POST." }, 405);
    if (mode === "memory_upload") {
      if (!can.upload) return memJson({ error: "Uploads aren't switched on yet (no MEMORY_UPLOAD_KEY secret)." }, 503);
      if (!acc.poster) return memJson({ error: acc.user ? NOT_YOURS : can.signin ? "Sign in with Discord to post." : "That upload password isn't right." }, 403);
      const type = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
      const kind = MEM_TYPES[type];
      if (!kind) return memJson({ error: "Only videos (MP4, WebM, MOV) and pictures (JPG, PNG, WebP, GIF) can be added." }, 415);
      const size = Number(request.headers.get("Content-Length") || 0);
      if (!size) return memJson({ error: "The file was empty." }, 411);
      if (size > MEM_MAX_BYTES) return memJson({ error: `That file is ${(size / 1048576).toFixed(0)} MB. The limit is 95 MB, so trim or compress it first.` }, 413);
      let meta = {};
      try { meta = JSON.parse(decodeURIComponent(request.headers.get("X-Memory-Meta") || "%7B%7D")); } catch (e) {}
      const squad = new Set(Object.values(SQUAD_MAP).map(x => x.toLowerCase()));
      const people = (Array.isArray(meta.with) ? meta.with : []).map(x => memClean(x, 24)).filter(x => !squad.size || squad.has(x.toLowerCase())).slice(0, 6);
      const { idx: before } = await memReadIndex(bucket);
      const dayAgo = Date.now() / 1000 - 86400;
      if (!acc.admin && before.posts.filter(p => p.at > dayAgo).length >= houseRule("mem_day")) return memJson({ error: "That's a lot of uploads for one day. Try again tomorrow." }, 429);
      const used = before.posts.reduce((t, p) => t + (p.size || 0) + (p.poster_size || 0), 0);
      if (used + size > MEM_STORAGE_SOFT_LIMIT) return memJson({ error: "The gallery is full (10 GB free storage). Delete some old posts first." }, 507);
      const id = (Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(2)).reduce((s, v) => s + v.toString(36), "")).slice(0, 20);
      const key = `m/${id}/file.${kind[1]}`;
      const put = demo ? { size: num(meta.size) } : await bucket.put(key, request.body, { httpMetadata: { contentType: type } });
      if (!put) return memJson({ error: "The file didn't save. Try again." }, 500);
      const when = Number(meta.when) > 1.5e9 && Number(meta.when) < Date.now() / 1000 + 86400 ? Math.floor(Number(meta.when)) : Math.floor(Date.now() / 1000);
      const post = { id, key, kind: kind[0], type, size: put.size, title: memClean(meta.title, 90), by: acc.user?.name || Object.values(SQUAD_MAP).find(x => x.toLowerCase() === memClean(meta.by, 24).toLowerCase()) || "", with: people.map(x => Object.values(SQUAD_MAP).find(y => y.toLowerCase() === x.toLowerCase()) || x),
        when, at: Math.floor(Date.now() / 1000), poster: false, match_id: /^\d{5,12}$/.test(String(meta.match_id || "")) ? String(meta.match_id) : undefined, w: Number(meta.w) | 0 || null, h: Number(meta.h) | 0 || null, secs: Math.round(Number(meta.secs) || 0) || null,
        // the box only counts while the event is on, and only for something that happened during it
        event: meta.event === true && eventOpen() && when >= WINTER_EVENT.from ? WINTER_EVENT.id : undefined };
      if (demo) return memJson({ ok: true, demo: true, post });
      await memUpdateIndex(bucket, idx => { idx.posts.push(post); });
      return memJson({ ok: true, post });
    }
    if (mode === "memory_poster") {
      if (!acc.poster) return memJson({ error: "Not allowed." }, 403);
      const id = String(url.searchParams.get("id") || "");
      const size = Number(request.headers.get("Content-Length") || 0);
      if (String(request.headers.get("Content-Type") || "").split(";")[0].trim() !== "image/jpeg" || !size || size > MEM_POSTER_MAX) return memJson({ error: "The cover picture must be a JPEG under 3 MB." }, 415);
      const { idx: now } = await memReadIndex(bucket);
      const post = now.posts.find(p => p.id === id);
      if (!post) return memJson({ error: "No such memory." }, 404);
      // a new cover for an older clip: whoever posted it, or the admin
      const swap = url.searchParams.get("replace") === "1" && (acc.admin || (acc.user && acc.user.name === post.by));
      if (!swap && (post.poster || Date.now() / 1000 - post.at > 3600)) return memJson({ error: "That cover is already set." }, 409);
      const put = await bucket.put(`m/${id}/poster.jpg`, request.body, { httpMetadata: { contentType: "image/jpeg" } });
      const now2 = Math.floor(Date.now() / 1000);
      await memUpdateIndex(bucket, idx => { const p = idx.posts.find(x => x.id === id); if (!p) return false; p.poster = true; p.poster_size = put?.size || size; if (swap) p.cover_v = now2; });
      if (!swap) env.CTX?.waitUntil(newsMemory(env, { ...post, poster: true }).catch(e => log("NEWS ERR", e.message)));
      return memJson({ ok: true, cover_v: swap ? now2 : undefined });
    }
    if (mode === "memory_delete") {
      if (!can.delete) return memJson({ error: "Deleting isn't switched on yet (no MEMORY_ADMIN_KEY secret)." }, 503);
      if (!acc.del) return memJson({ error: acc.user ? NOT_YOURS : "Only teacup can delete posts." }, 403);
      const id = String(url.searchParams.get("id") || "");
      const { idx } = await memReadIndex(bucket);
      const post = idx.posts.find(p => p.id === id);
      if (!post) return memJson({ error: "No such memory." }, 404);
      await bucket.delete([post.key, `m/${id}/poster.jpg`]);
      await memUpdateIndex(bucket, x => { const before = x.posts.length; x.posts = x.posts.filter(p => p.id !== id); if (x.posts.length === before) return false; });
      return memJson({ ok: true, deleted: id });
    }
    // link a post to one of the squad's games (anyone with the upload password, or the admin)
    if (mode === "memory_link") {
      if (!acc.poster) return memJson({ error: "Not allowed." }, 403);
      const id = String(url.searchParams.get("id") || ""), body = await request.json().catch(() => ({}));
      const mid = /^\d{5,12}$/.test(String(body.match_id || "")) ? String(body.match_id) : null;
      if ("event" in body && !eventOpen() && !(acc.admin && !body.event)) return memJson({ error: "The winter event is over, so event memories are closed." }, 409);
      const old = "event" in body && body.event ? (await memReadIndex(bucket)).idx.posts.find(q => q.id === id) : null;
      if (old && old.when < WINTER_EVENT.from) return memJson({ error: "That one happened before the event started." }, 409);
      const idx = await memUpdateIndex(bucket, x => {
        const p = x.posts.find(q => q.id === id); if (!p) return false;
        if ("match_id" in body) { if (mid) p.match_id = mid; else delete p.match_id; }
        if ("event" in body) { if (body.event) p.event = WINTER_EVENT.id; else delete p.event; }
      });
      return memJson({ ok: true, post: idx.posts.find(q => q.id === id) || null });
    }
    // the office: what it's called, when it was, who's in it, who it was posted by
    if (mode === "memory_edit") {
      if (!acc.user?.admin) return memJson({ error: "Only teacup can change that." }, 403);
      const id = String(url.searchParams.get("id") || ""), body = await request.json().catch(() => ({})), names = Object.values(SQUAD_MAP), known = v => names.find(x => x.toLowerCase() === memClean(v, 24).toLowerCase());
      const change = p => { if ("title" in body) p.title = memClean(body.title, 90); const w = Number(body.when); if (w > 1.5e9 && w < Date.now() / 1000 + 86400) p.when = Math.floor(w); if (Array.isArray(body.with)) p.with = [...new Set(body.with.map(known).filter(Boolean))].slice(0, 6); if (known(body.by)) p.by = known(body.by); };
      if (demo) { const p = (await memReadIndex(bucket)).idx.posts.find(q => q.id === id); if (!p) return memJson({ error: "No such memory." }, 404); const q = { ...p }; change(q); return memJson({ ok: true, demo: true, post: q }); }
      let hit = false; const idx = await memUpdateIndex(bucket, x => { const p = x.posts.find(q => q.id === id); if (!p) return false; hit = true; change(p); });
      return hit ? memJson({ ok: true, post: idx.posts.find(q => q.id === id) }) : memJson({ error: "No such memory." }, 404);
    }
    return memJson({ error: "Unknown memories request." }, 400);
  } catch (e) {
    return memJson({ error: String(e?.message || e).slice(0, 200) }, 500);
  }
}

// LIVE: squad games in progress, from deadlock-api's active-match list. That list mirrors the
// in-game Watch tab (the top ~200 matches being played), so a game only shows up while it's on it.
let liveCache = { t: 0, body: null };
// Steam's own presence (GetPlayerSummaries): gameid 1422450 = playing Deadlock right now (menu or match).
// Needs the secret STEAM_API_KEY, and each profile's "Game details" set to Public.
const DEADLOCK_APP_ID = "1422450";
async function squadSteamPresence(env) {
  if (!env?.STEAM_API_KEY) return { configured: false, playing: [] };
  const ids = Object.keys(SQUAD_MAP), base = 76561197960265728n;
  const s64 = Object.fromEntries(ids.map(id => [(base + BigInt(id)).toString(), id]));
  try {
    const r = await fetch(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(env.STEAM_API_KEY)}&steamids=${Object.keys(s64).join(",")}`);
    if (!r.ok) return { configured: true, ok: false, playing: [] };
    const d = await r.json();
    const players = d?.response?.players || [];
    return { configured: true, ok: true, playing: players.filter(p => String(p.gameid || "") === DEADLOCK_APP_ID).map(p => SQUAD_MAP[s64[p.steamid]]).filter(Boolean),
      hidden: players.filter(p => p.communityvisibilitystate !== 3).map(p => SQUAD_MAP[s64[p.steamid]]).filter(Boolean) };
  } catch (e) { return { configured: true, ok: false, playing: [] }; }
}
async function squadLiveMatches(env) {
  if (liveCache.body && Date.now() - liveCache.t < 45000) return liveCache.body;
  const ids = Object.keys(SQUAD_MAP);
  let list = [], ok = true;
  try {
    const r = await fetch(`https://api.deadlock-api.com/v1/matches/active?account_ids=${ids.join(",")}`, { headers: API_HEADERS });
    if (r.ok) list = await r.json(); else ok = false;
  } catch (e) { ok = false; }
  const now = Math.floor(Date.now() / 1000);
  const matches = (Array.isArray(list) ? list : []).filter(m => (m.players || []).some(p => SQUAD_MAP[String(p.account_id)])).map(m => ({
    match_id: m.match_id != null ? String(m.match_id) : null, start: m.start_time || null,
    secs: m.start_time ? Math.max(0, now - m.start_time) : (m.duration_s ?? null),
    mode: m.match_mode_parsed || null, spectators: m.spectators ?? null,
    souls: [m.net_worth_team_0 ?? m.team_stats?.find(x => x.team === 0)?.net_worth ?? null, m.net_worth_team_1 ?? m.team_stats?.find(x => x.team === 1)?.net_worth ?? null],
    teams: TEAM_NAMES,
    players: (m.players || []).filter(p => p.team === 0 || p.team === 1).map(p => ({
      squad: !!SQUAD_MAP[String(p.account_id)], name: SQUAD_MAP[String(p.account_id)] || null, team: p.team,
      hero_id: p.hero_id ?? null, hero: HERO_DICTIONARY[p.hero_id] || null, hero_image: p.hero_id != null ? heroArt(p.hero_id, "card") : null
    }))
  }));
  const steam = await squadSteamPresence(env);
  const inMatch = new Set(matches.flatMap(m => m.players.filter(p => p.squad).map(p => p.name)));
  const body = { ok, checked_at: now, matches, playing: steam.playing.filter(nm => !inMatch.has(nm)), steam: { configured: steam.configured, ok: steam.ok ?? null, private_profiles: steam.hidden || [] },
    note: "Full match cards only for games on the in-game Watch tab (top ~200 live matches). 'playing' comes from Steam presence." };
  liveCache = { t: Date.now(), body };
  return body;
}

const SITE_HOSTS = new Set(["fairfaxstats.com", "www.fairfaxstats.com"]);
const SITE_PATH = /^\/(games|medals|weekly|boards|items|memories|wavelength|imposter|codename|words|edit|play|test|p|match|vs|yearbook|almanac|winter|b|site)(\/|$)/;   // /almanac: the Yearbook's old address

// One match, trimmed down for the website's scoreboard (the full scoreboard JSON is over 1 MB).
const SITE_LANES = { 1: "Yellow", 4: "Blue", 6: "Green" };
function siteMatchData(sb) {
  const slotOrder = { weapon: 0, vitality: 1, spirit: 2 };
  const players = (sb.scoreboard || []).map(p => ({
    id: String(p.account_id ?? ""), squad: !!p.is_squad_member, name: p.nickname || p.player_name || null,
    hero: p.hero, hero_id: p.hero_id, hero_image: heroArt(p.hero_id, "card"),
    team: p.team, lane: p.lane ?? null, lane_name: SITE_LANES[p.lane] || null, won: !!p.won, party: p.party ?? null, slot: num(p.player_slot),
    k: num(p.kills), d: num(p.deaths), a: num(p.assists), souls: num(p.net_worth), lh: num(p.last_hits), denies: num(p.denies), level: p.hero_level ?? null,
    dmg: num(p.hero_damage), obj: num(p.obj_damage), heal: num(p.healing), mitig: num(p.damage_mitigated), acc: p.overall_accuracy_pct ?? null,
    rating: p.rating ?? null, grade: p.grade ?? null, grade_color: p.grade_color ?? null, place: p.rank ?? null,
    mvp: !!p.is_official_mvp, mvp_rank: p.official_mvp_rank ?? null, lane_souls_10: p.lane_10m?.souls ?? null,
    nemesis: p.nemesis?.hero ? { hero: p.nemesis.hero, name: p.nemesis.nickname || null, count: num(p.nemesis.count) } : null,
    badges: (p.badges_earned || []).map(b => ({ id: b.id, name: b.name, tier: b.tier, cat: b.l })),
    new_badges: (p.badges || []).map(b => ({ id: b.id, name: b.name, tier: b.tier, cat: b.l })),  // first time ever for this player
    steam: p.player_name || null, rank_name: p.rank_name || null, rank_tier: p.rank_badge ? Math.floor(p.rank_badge / 10) : null,
    rank_img: p.rank_badge ? (RANK_BADGE_IMAGES[Math.floor(p.rank_badge / 10)] || null) : null,
    taken: num(p.damage_taken), absorbed: num(p.damage_absorbed), mate_heal: num(p.teammate_healing), lane_lead: p.lane_lead_10 ?? null,
    kb: p.kill_breakdown ? { bullet: num(p.kill_breakdown.bullet), melee: num(p.kill_breakdown.melee), ability: num(p.kill_breakdown.ability), headshot: num(p.kill_breakdown.headshot) } : null,
    gold: (p.gold_breakdown || []).map(g => ({ label: g.label, gold: num(g.gold) })),
    kills_at: (p.kill_events || []).map(e => [Math.round(e.t), e.victim_hero_id ?? null]),
    deaths_at: (p.death_events || []).map(e => [Math.round(e.t), e.by_hero_id ?? null]),
    nw: p.nw_timeline || [],
    items: (p.items || []).filter(it => slotOrder[it.item_slot] != null)
      .sort((a, b) => slotOrder[a.item_slot] - slotOrder[b.item_slot] || num(b.item_tier) - num(a.item_tier))
      .map(it => ({ name: it.item_name, image: it.item_image_png || it.item_image || null, slot: it.item_slot, tier: it.item_tier ?? null, at: it.bought_at_formatted || null, s: it.bought_at_s ?? null, cost: it.item_cost ?? null })),
    abilities: p.ability_order || []
  }));
  const objs = t => Object.entries(sb.objectives_destroyed?.[t] || {}).reduce((n, [, v]) => n + num(v), 0);
  return {
    match_id: String(sb.match_id), duration: sb.match_duration_formatted, start: sb.match_start_time || null, mode: sb.match_mode_label || null,
    winning_team: sb.winning_team, teams: [0, 1].map(t => ({ team: t, name: TEAM_NAMES[t], won: sb.winning_team === t, objectives: objs(t),
      souls: players.filter(p => p.team === t).reduce((n, p) => n + p.souls, 0), kills: players.filter(p => p.team === t).reduce((n, p) => n + p.k, 0) })),
    soul_lead: (sb.soul_timeline?.points || []).map(x => ({ t: num(x.time_s), lead: num(x.team0_souls) - num(x.team1_souls) })),
    lanes: (sb.lane_winners || []).map(l => ({ lane: SITE_LANES[l.lane] || `Lane ${l.lane}`, draw: !!l.is_draw, team: l.winning_team, margin: num(l.margin),
      sides: (l.teams || []).map(x => ({ team: x.team, souls: num(x.total_net_worth_at_10min), dmg: num(x.total_damage_at_10min), deaths: num(x.total_deaths_at_10min),
        heroes: (x.players || []).map(q => ({ hero_id: q.hero_id, id: String(q.account_id ?? ""), souls: num(q.net_worth_at_10min), img: q.hero_image || null, won: q.won_lane ?? null })) })) })),
    events: [...(sb.midboss_kills || []).map(e => ({ kind: "midboss", team: e.team, t: num(e.window_end_s), from: num(e.window_start_s) })),
      ...(sb.urn_events || []).map(e => ({ kind: "urn", team: e.team, t: num(e.window_end_s), from: num(e.window_start_s) }))].sort((a, b) => a.t - b.t),
    avg_rank: sb.average_rank_match || null, secs: num(sb.match_duration_s),
    notes: [sb.midboss_summary?.text, sb.urn_summary?.text].filter(Boolean),
    banned: (sb.banned_heroes || []).map(b => b?.hero || b?.name || null).filter(Boolean),
    image: gameImageUrls(sb.match_id).image,
    // the Discord picture with that player highlighted
    images: Object.fromEntries(players.filter(p => p.squad && SQUAD_MAP[p.id]).map(p => [p.id, gameImageUrls(sb.match_id, p.id).image])),
    players
  };
}

// ---- Boards for the website: the same numbers as the Discord pictures, as plain data ----
const SITE_BOARDS = [
  ["squad", "standings"], ["rank", "standings"], ["peak", "standings"], ["movement", "standings"],
  ["best_game", "records"], ["kill_record", "records"], ["assist_record", "records"], ["stats", "records"], ["commends", "records"],
  ["weekly_stats", "week"], ["weekly_recap", "week"], ["squad_carry", "week"], ["weekly_moments", "week"],
  ["lineup", "together"], ["synergy", "together"], ["badges", "medals"]
];
const SITE_BOARD_SUB = {
  squad: "Rank, average rating, medals and best game this week", rank: "Current rank this season", peak: "Highest rank reached this season",
  movement: "Rank points gained or lost in the last 7 days", best_game: "Highest-rated game on record", kill_record: "Most kills in a single game",
  assist_record: "Most assists in a single game", stats: "Lifetime numbers, ranked by most kills in one game", commends: "End-of-game MVP awards, all time",
  weekly_stats: "Rolling last 7 days", weekly_recap: "Last Friday to Friday", squad_carry: "Best player in squad wins this week",
  weekly_moments: "The games worth remembering since Friday", lineup: "Who plays best together: every lineup, duo and hero pair, filtered by who, mode and time",
  synergy: "Two of you, one hero each: which picks win together", badges: "Medal points: Legendary 50, Rare 15, Uncommon 5, Common 1"
};
const recordDay = s => { const d = new Date((s + LOCAL_TZ_OFFSET_S) * 1000); return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
// two players on the same number: say who got there first
const recordTieNote = (d, r, key) => { const same = d.filter(x => x[key] && x[key] === r[key]); return same.length < 2 || !r.reached_at ? null : same[0] === r ? `first to ${r[key]}` : `matched ${same[0].nickname}'s ${r[key]}`; };
async function buildSiteBoard(board, env, ctx) {
  if (!SITE_BOARDS.some(b => b[0] === board)) board = "squad";
  const photo = id => SQUAD_PHOTOS[id] || null;
  const nameId = n => NICKNAME_TO_ACCOUNT_ID[n];
  const out = { key: board, title: POSTER_BOARDS[board], sub: SITE_BOARD_SUB[board], picture: `${PUBLIC_ORIGIN}/?type=leaderboard_image&board=${board}`, kind: "players", rows: [] };
  const pr = (id, extra) => ({ id, name: SQUAD_MAP[id] || id, photo: photo(id), ...extra });
  const sign = v => v == null ? "—" : `${v > 0 ? "+" : ""}${fmtNum(v)}`;
  if (board === "lineup" || board === "synergy") {
    const data = (await getCachedLeaderboard(board, env, ctx)) || [];
    out.kind = "pairs";
    out.rows = data.slice(0, 12).map(e => board === "lineup"
      ? { people: e.members.map(m => ({ name: m, image: photo(nameId(m)) })), win_rate: e.win_rate, wins: e.wins, losses: e.games - e.wins, note: `${e.size}-stack` }
      : { people: e.players.map(p => ({ name: p.nickname, hero: p.hero, image: heroArt(p.hero_id, "card") })), win_rate: e.win_rate, wins: e.wins, losses: e.games - e.wins });
    out.together = await siteTimeout(buildTogetherData(env, ctx), 8000, null);
    return out;
  }
  if (board === "weekly_moments") {
    const m = (await getCachedLeaderboard("weekly_moments", env, ctx)) || {};
    out.kind = "moments";
    const c = (title, who, big, detail, shame = false) => ({ title, who: (who || []).filter(Boolean), big: big ?? null, detail: detail || "", shame });
    out.rows = [
      c("Bloodbath", [m.bloodbath?.nickname], m.bloodbath ? `${m.bloodbath.kills} K` : null, m.bloodbath ? `most kills in one game · ${m.bloodbath.hero}` : "no games this week"),
      c("Marathon", m.marathon?.nicknames, m.marathon?.duration_formatted, m.marathon ? `longest game · ${m.marathon.hero}` : "no games this week"),
      c("Speedrun", m.speedrun?.nicknames, m.speedrun?.duration_formatted, m.speedrun ? `fastest win · ${m.speedrun.hero}` : "no wins this week"),
      c("Power Duo", m.power_duo?.pair, m.power_duo ? `${m.power_duo.wins_together} W` : null, "most wins together"),
      c("One Trick", [m.one_trick?.nickname], m.one_trick ? `${m.one_trick.games}×` : null, m.one_trick ? `games on ${m.one_trick.hero}` : ""),
      c("Explorer", [m.explorer?.nickname], m.explorer ? `${m.explorer.distinct_heroes}` : null, "different heroes played"),
      c("Int of the week", [m.int_of_week?.nickname], m.int_of_week ? `${m.int_of_week.kills}/${m.int_of_week.deaths}/${m.int_of_week.assists}` : null, m.int_of_week ? `worst KDA game · ${m.int_of_week.hero}` : "", true),
      c("Coin Flip", [m.coin_flip?.nickname], m.coin_flip ? `±${Math.round(Math.sqrt(m.coin_flip.variance))}` : null, m.coin_flip ? `kills swing game to game · ${m.coin_flip.games_played} games` : ""),
      c("Stat Padder", [m.stat_padder?.nickname], m.stat_padder ? fmtNum(m.stat_padder.souls_per_kill) : null, "souls per kill", true)
    ].filter(x => x.big != null);
    return out;
  }
  if (board === "rank") {
    const [d, mv] = await Promise.all([getCachedLeaderboard("rank", env, ctx).then(x => x || []), rankWeekDeltas(env, ctx)]);
    out.rows = d.map(r => pr(r.account_id, { label: "Current rank", value: r.rank_name || "Unranked", text: true, badge: r.rank_image || r.rank_image_wiki || null,
      chips: rankChips(r, mv) }));
  } else if (board === "peak") {
    const d = (await getCachedLeaderboard("peak", env, ctx)) || [];
    out.rows = d.map(r => pr(r.account_id, { label: "Season peak", value: r.has_peak === false ? "No data yet" : r.rank_name, text: true, badge: r.rank_image || null,
      chips: [["Rank points", fmtNum(r.rank_points)], ["Reached", r.recorded_at ? new Date(r.recorded_at).toUTCString().slice(5, 16) : "—"]] }));
  } else if (board === "movement") {
    const d = (await getCachedLeaderboard("movement", env, ctx)) || [];
    const max = Math.max(...d.map(r => Math.abs(r.points_delta || 0)), 1);
    const gl = r => r.ranked_games == null ? "Rank points" : r.ranked_games ? `${r.ranked_games} ranked game${r.ranked_games === 1 ? "" : "s"} · ${r.ranked_wins ?? 0}–${r.ranked_games - (r.ranked_wins ?? 0)}` : "No ranked games";
    out.rows = d.map(r => pr(r.account_id, { label: gl(r), value: sign(r.points_delta), tone: r.points_delta > 0 ? "win" : r.points_delta < 0 ? "loss" : null, pct: Math.abs(r.points_delta || 0) / max,
      chips: [[r.placed_this_week ? "Placed at" : "From", r.baseline_rank_name || "—"], ["Now", r.current_rank_name || "—"]] }));
  } else if (board === "stats" || board === "commends") {
    const d = board === "stats" ? await statsBoardInOrder(env, ctx) : (await getCachedLeaderboard(board, env, ctx)) || [];
    const val = r => board === "stats" ? r.metrics?.records?.most_kills ?? 0 : r.metrics?.mvp_count ?? 0;
    const max = Math.max(...d.map(val), 1);
    out.rows = d.map(r => { const m = r.metrics || {}; return pr(r.account_id, { label: board === "stats" ? "Most kills, one game" : "MVP awards", value: fmtNum(val(r)), pct: val(r) / max,
      chips: board === "stats" ? [["Win rate", wr(m)], ["KDA", m.deaths ? ((m.kills + m.assists) / m.deaths).toFixed(2) : "—"], ["Games", fmtNum(m.matches_played)], ["Kills", fmtNum(m.kills)]]
        : [["Top 3", fmtNum(m.top3_count)], ["Games", fmtNum(m.matches_played)], ["MVP rate", m.matches_played ? `${Math.round(100 * (m.mvp_count || 0) / m.matches_played)}%` : "—"], ["Win rate", wr(m)]],
      foot: r.top_hero ? `main: ${r.top_hero}` : null, empty: r.data_fetched === false }); });
  } else if (board === "kill_record" || board === "assist_record") {
    const d = await recordBoard(board, env, ctx);
    const key = board === "kill_record" ? "best_kills" : "best_assists";
    const max = Math.max(...d.map(r => r[key] || 0), 1);
    out.rows = d.map(r => pr(r.account_id, { label: board === "kill_record" ? "Kills" : "Assists", value: String(r[key] ?? 0), pct: (r[key] || 0) / max, hero_image: r.hero_id ? heroArt(r.hero_id, "card") : null,
      chips: [["Hero", r.hero || "—"], ["Result", r.outcome || "—"], ["Date", r.reached_at ? recordDay(r.reached_at) : "—"]], foot: recordTieNote(d, r, key), match_id: r.match_id || null, won: r.outcome === "Victory" ? true : r.outcome === "Defeat" ? false : null }));
  } else if (board === "weekly_stats" || board === "weekly_recap") {
    const d = (await getCachedLeaderboard(board, env, ctx)) || [];
    const max = Math.max(...d.map(r => r.kills_delta || 0), 1);
    out.rows = d.map(r => r.has_data === false ? pr(r.account_id, { label: "Kills", value: "—", chips: [], foot: "no data yet", empty: true }) : pr(r.account_id, {
      label: "Kills", value: fmtNum(r.kills_delta), pct: (r.kills_delta || 0) / max,
      chips: [["Record", `${r.wins_delta ?? 0}–${(r.matches_delta ?? 0) - (r.wins_delta ?? 0)}`], ["Assists", fmtNum(r.assists_delta)], ["Damage", fmtNum(r.hero_damage_delta)], ["Rank pts", r.rank_points_delta ? sign(r.rank_points_delta) : "0"]],
      foot: r.matches_delta ? `${r.matches_delta} games · ${fmtNum(r.souls_delta)} souls` : "no games" }));
  } else if (board === "squad_carry") {
    const d = (await getCachedLeaderboard("squad_carry", env, ctx)) || [];
    const max = Math.max(...d.map(r => r.carries || 0), 1);
    out.rows = d.map(r => pr(r.account_id, { label: "Carries", value: String(r.carries || 0), pct: (r.carries || 0) / max, chips: [["Squad games", r.shared_matches_found ?? 0], ["Squad wins", r.shared_matches_won ?? 0]] }));
  } else if (board === "badges") {
    const d = await buildBadgesLeaderboard(env, ctx);
    const max = Math.max(...d.map(r => r.points), 1);
    out.rows = d.map(r => pr(r.account_id, { label: "Medal points", value: `${r.points}`, pct: r.points / max,
      tiers: TIER_ORDER.map(t => ({ tier: t, have: r.tier_counts[t] || 0, of: BADGES_V2.filter(b => b.tier === t).length })), foot: `${r.badge_count} of ${BADGES_V2.length} medals` }));
  } else if (board === "best_game") {
    const st = await readBestGames(env);
    out.rows = squadIds.map(id => ({ id, pl: st?.players?.[id] })).map(({ id, pl }) => ({ id, best: pl?.top?.[0] || null, avg: pl?.games ? pl.rating_sum / pl.games : null }))
      .sort((a, b) => (b.best?.rating ?? -1) - (a.best?.rating ?? -1) || num(a.best?.match_id) - num(b.best?.match_id))
      .map(e => pr(e.id, { label: "Best rating", value: e.best ? `${Number(e.best.rating).toFixed(1)}%` : "—", pct: e.best ? e.best.rating / 100 : 0,
        grade: e.best ? gradeFor(e.best.rating).grade : null, grade_color: e.best ? gradeFor(e.best.rating).grade_color : null, hero_image: e.best ? heroArt(e.best.hero_id, "card") : null,
        chips: e.best ? [["K/D/A", `${e.best.kills}/${e.best.deaths}/${e.best.assists}`], ["Hero", heroName(e.best.hero_id)], ["Average", e.avg != null ? `${e.avg.toFixed(1)}%` : "—"]] : [],
        match_id: e.best?.match_id || null, won: e.best ? !!e.best.won : null, foot: e.best ? null : "not rated yet", empty: !e.best }));
  } else {
    const [rankLb, st, badgesLb, idx] = await Promise.all([getCachedLeaderboard("rank", env, ctx).then(x => x || []), readBestGames(env), buildBadgesLeaderboard(env, ctx), medalIndex(env, ctx)]);
    const weekAgo = Date.now() / 1000 - 7 * 86400, weekBest = {};
    for (const e of idx?.recent || []) if (!e.off && (!e.start || e.start >= weekAgo)) for (const r of e.rows) if (!weekBest[r.id] || r.rating > weekBest[r.id].rating) weekBest[r.id] = { ...r, match_id: e.match_id };
    const order = rankLb.length ? rankLb.map(r => r.account_id) : squadIds;
    out.rows = order.map(id => {
      const rk = rankLb.find(r => r.account_id === id) || {}, pl = st?.players?.[id], bg = badgesLb.find(b => b.account_id === id), wb = weekBest[id];
      return pr(id, { label: "Rank", value: rk.rank_name || "Unranked", text: true, badge: rk.rank_image || rk.rank_image_wiki || null,
        chips: [["Avg rating", pl?.games ? `${(pl.rating_sum / pl.games).toFixed(1)}%` : "—"], ["Medal points", bg ? `${bg.points}` : "—"], ["Medals", bg ? `${bg.badge_count}/${BADGES_V2.length}` : "—"], ["Week best", wb ? `${Number(wb.rating).toFixed(1)}%` : "—"]],
        foot: wb ? `best this week: ${heroName(wb.hero_id)} ${wb.k}/${wb.d}/${wb.a}` : "no games this week", match_id: wb?.match_id ? String(wb.match_id) : null });
    });
  }
  return out;
}

// Standard protective headers for the website's pages: no framing by other sites, no guessing of
// file types, HTTPS only, and a content policy that only allows what the site actually loads.
const SITE_CSP = [
  "default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "font-src 'self'", "img-src 'self' data: blob: https:", "media-src 'self' blob:",
  "connect-src 'self' wss://fairfaxstats.com wss://api.fairfaxstats.com", "frame-src 'self'", "frame-ancestors 'self'", "base-uri 'self'", "object-src 'none'", "form-action 'self'"
].join("; ");
const SITE_SECURITY_HEADERS = {
  "Content-Security-Policy": SITE_CSP, "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN",   // the office looks at the site's own pages in a frame; nobody else can put them in one
 
  "Referrer-Policy": "strict-origin-when-cross-origin", "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()", "Cross-Origin-Opener-Policy": "same-origin"
};
// Link previews: Discord and other chat apps get a card that says what the link is about
// (a player's rank and week, a game's result), with the bot's own picture for it.
// Only their crawlers get the extra lookup, so ordinary page loads stay instant.
const ICON_BASE = "https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/";
const SITE_MANIFEST = {
  name: "Fairfax Squad Ledger", short_name: "Fairfax", description: "The squad's Deadlock games, ranks, medals and party games.",
  start_url: "/", scope: "/", display: "standalone", background_color: "#1A110B", theme_color: "#1A110B",
  icons: [{ src: `${ART}icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" }, { src: `${ART}icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" }, { src: `${ART}icon-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" }],
  shortcuts: [{ name: "History", url: "/games" }, { name: "Party games", url: "/play" }, { name: "Weekly", url: "/weekly" }]
};
const PREVIEW_BOTS = /discordbot|twitterbot|facebookexternalhit|slackbot|telegrambot|whatsapp|linkedinbot|embedly|redditbot|skypeuripreview|vkshare|mastodon/i;
const attr = v => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
async function sitePreview(url, env, ctx) {
  const m = await previewOf(url, env, ctx), mine = (await siteBook(env)).meta, path = url.pathname.replace(/\/+$/, "") || "/", x = mine[path] || (m ? null : mine["/"]);
  return x ? { url: `https://fairfaxstats.com${url.pathname}`, title: "Fairfax Squad Ledger", desc: "Match history, medals, ranks and the weekly report for the squad.", ...m, ...(x.t ? { title: x.t } : {}), ...(x.d ? { desc: x.d } : {}) } : m;
}
async function previewOf(url, env, ctx) {
  const parts = url.pathname.split("/").filter(Boolean).map(x => { try { return decodeURIComponent(x); } catch (e) { return x; } });
  const top = parts[0] || "";
  const base = { url: `https://fairfaxstats.com${url.pathname}` };
  if (top === "imposter" && parts[1]) return { ...base, title: "Imposter · Fairfax party games", desc: "Join the table: everyone gets the same secret hero except one. Give clues, vote out the faker." };
  if (top === "wavelength" && parts[1]) return { ...base, title: "Wavelength · Fairfax party games", desc: "Join the table: one of you gives a hint, everyone turns their needle to match." };
  if ((top === "codename" || top === "words") && parts[1]) return { ...base, title: "Code Name · Fairfax party games", desc: "Join the table: two teams, 25 cards, one assassin. It takes four. Squad and guests welcome." };
  if (top === "b" && parts[1]) {
    const b = await siteTimeout(findBuild(parts[1], env, ctx).catch(() => null), 4000, null); if (!b) return null;
    return { ...base, title: `${b.name} · ${heroName(b.hero)} build`, desc: `${b.by ? `By ${b.by}. ` : ""}${countItems(b)} items${b.ab.length ? ", with the ability order" : ""}. ${b.desc}`.trim().slice(0, 240), image: posterImageUrl(PUBLIC_ORIGIN, `type=build_svg&id=${b.id}&e=${b.upd}`, 0, { bucketMs: 864e5 * 30 }) };
  }
  if (top === "memories" && parts[1]) { const p = env.MEMORIES && (await siteTimeout(memReadIndex(env.MEMORIES), 3000, null))?.idx.posts.find(x => x.id === parts[1]); return p ? { ...base, title: `${p.title || (p.kind === "video" ? "A clip" : "A picture")} · Fairfax memories`, desc: `${p.by ? `Put up by ${p.by}. ` : ""}${(p.with || []).length ? `With ${joinNames(p.with)}.` : ""}`.trim() || "The squad's clips and screenshots.", ...(p.poster ? { image: `${PUBLIC_ORIGIN}/?type=memory_file&id=${p.id}&part=poster` } : {}) } : null; }
  if (top === "play") return { ...base, title: "Party games · Fairfax", desc: "Code Name, Imposter, Wavelength and Whose game?, right in the browser. Guests welcome." };
  if (top === "yearbook" || top === "almanac") {
    const own = /^20\d\d$/.test(parts[1] || ""), year = almanacYear(own ? parts[1] : null), rest = String(parts[own ? 2 : 1] || "").toLowerCase(), nm = Object.values(SQUAD_MAP).find(v => v.toLowerCase() === rest), over = Date.now() / 1000 >= closesAt(year);
    return { ...base, url: `https://fairfaxstats.com/yearbook${own ? `/${year}` : ""}${nm || rest === "book" ? `/${rest}` : ""}`, title: nm ? `${nm}'s ${year} · The Fairfax Yearbook` : `The Fairfax Yearbook · ${year}`,
      desc: nm ? `Every game ${nm} played in ${year}: heroes, best game, streaks, teammates and the year month by month.` : over ? `The book of ${year} is closed and on the shelf. Take it down: every game, the superlatives, the duos, and what the five of us wrote in it.` : "The squad's year in review: every game, the superlatives, the duos and the year month by month.",
      image: `${PUBLIC_ORIGIN}/?type=almanac_image&year=${year}${nm ? `&player=${encodeURIComponent(nm)}` : ""}` };
  }
  if (top === "vs") { const nm = x => Object.values(SQUAD_MAP).find(v => v.toLowerCase() === String(x || "").toLowerCase()); const a = nm(parts[1]), b = nm(parts[2]);
    return { ...base, title: a && b ? `${a} vs ${b} · Head to head` : "Head to head · Fairfax", desc: "Tale of the tape, record together, rating duels and the heroes they both play." }; }
  if (top !== "p" && top !== "match") return null;
  let d = memoryCache.get("site_data:memo")?.body;
  if (!d) { d = await siteTimeout(buildSiteData(env, ctx), 2500, null); if (d?.week_ready) memoryCache.set("site_data:memo", { t: Date.now(), body: d }); }
  if (top === "p" && parts[1]) {
    const p = d?.players?.find(x => x.name.toLowerCase() === parts[1].toLowerCase()); if (!p) return null;
    const wk = p.week?.games ? `This week ${p.week.wins}–${p.week.games - p.week.wins}, avg rating ${Number(p.week.avg_rating).toFixed(1)}%. ` : "";
    return { ...base, title: `${p.name} · ${p.rank?.name || "Unranked"}${p.rank?.points ? ` · ${p.rank.points.toLocaleString("en-US")} pts` : ""}`,
      desc: `${wk}${p.medals?.count ?? 0} of ${p.medals?.total ?? 0} medals. Match history, the rank climb, heroes and every stat.`,
      image: `${PUBLIC_ORIGIN}/?type=player_card&player=${encodeURIComponent(p.name)}&v=${CONFIG.CACHE_VERSION}` };
  }
  if (top === "match" && /^\d+$/.test(parts[1] || "")) {
    const g = d?.games?.find(x => String(x.match_id) === parts[1]);
    const img = gameImageUrls(parts[1], g?.rows?.[0]?.id).image;
    if (!g) return { ...base, title: `Match ${parts[1]} · Fairfax`, desc: "The full scoreboard: builds, ability order, lanes, and how the game went.", image: img };
    const who = g.rows.map(r => `${r.name} ${r.hero} ${r.k}/${r.d}/${r.a}`).join(" · ");
    return { ...base, title: `${g.result === "win" ? "Win" : "Loss"} · ${g.together} · ${g.duration}`, desc: `${who}. The full scoreboard, builds and how the game went.`, image: img };
  }
  return null;
}
const OWN_PATH = /^\/(auth|assets|a|i|wavelength\/(rooms|cards|ws)|snowballs|winter\/settings|play\/(cards|log)|yearnotes|site\/(admin|file)|robots\.txt|manifest\.webmanifest)(\/|$)/;   // not pages
// what a page is going to ask for: named in the page's head, so the browser fetches it while the script is still on its way.
// A browser that has been here before shows what it kept (ffx_k) and only asks whether there's news.
const PAGE_DATA = { "": ["type=site_data", "type=medal_case", "type=memories", ...Object.values(SQUAD_MAP).map(n => `type=history_all&player=${encodeURIComponent(n)}`)], games: ["type=site_data"], medals: ["type=site_data", "type=medal_case"], weekly: ["type=site_data", "type=weekly_report"],
  boards: ["type=site_data"], memories: ["type=site_data", "type=memories"], p: ["type=site_data"], match: ["type=site_data"], yearbook: ["type=site_data", "type=almanac"], play: ["type=site_data"], vs: ["type=site_data"], items: ["type=site_data"] };
async function sitePage(url, env, request, m = null) {
  const [, top = "", ...rest] = url.pathname.split("/"), data = [...(Object.hasOwn(PAGE_DATA, top) ? PAGE_DATA[top] : [])], known = /(^|;\s*)ffx_k=1/.test(request.headers.get("Cookie") || "");
  if (top === "yearbook" && /^20\d\d$/.test(rest[0] || "")) data[1] = `type=almanac&year=${rest[0]}`;
  if (top === "p" || top === "vs") for (const x of rest.slice(0, top === "p" ? 1 : 2)) { const nm = Object.values(SQUAD_MAP).find(v => v.toLowerCase() === x.toLowerCase()); if (nm) data.push(`type=history_all&player=${encodeURIComponent(nm)}`); }
  const book = await siteBook(env, num(readCookie(request, "ffx_rev"))), offs = offIn(book).key || "0";
  let html = PAGE.replace("<!--part-->", () => partLinks(url.pathname) + (known ? data.slice(0, 1) : data).map(q => `<link rel="preload" href="/?${(OFF_DATA.test(q) ? `${q}&off=${offs}` : q).replace(/&/g, "&amp;")}" as="fetch" crossorigin="anonymous">`).join(""));
  if (m) {
    html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${attr(m.title)}</title>`)
      .replace(/(<meta property="og:title" content=")[^"]*/, (_, a) => a + attr(m.title))
      .replace(/(<meta property="og:description" content=")[^"]*/, (_, a) => a + attr(m.desc))
      .replace(/(<meta name="description" content=")[^"]*/, (_, a) => a + attr(m.desc))
      .replace(/(<meta property="og:url" content=")[^"]*/, (_, a) => a + attr(m.url));
    if (m.image) html = html.replace(/(<meta property="og:image" content=")[^"]*/, (_, a) => a + attr(m.image));
  }
  if (isTestSite(env)) html = html.replace("<title>", "<title>TEST · ").replace(/<body([^>]*)>/, `<body$1><style>.testbit{position:fixed;left:10px;bottom:10px;z-index:99999;padding:7px 13px;border-radius:999px;background:#B02A20;color:#FFFDF7;font:700 14px/1.2 sans-serif;text-decoration:none;box-shadow:0 3px 12px rgba(0,0,0,.45)}@media(max-width:900px){.testbit{position:absolute;left:auto;right:8px;bottom:auto;top:6px;padding:5px 11px;font-size:12px}}</style><a class="testbit" href="https://fairfaxstats.com/">TEST SITE · build ${SITE_BUILD} · open the live one</a>`);
  html = dressPage(html, book, { path: url.pathname, seen: readCookie(request, "ffx_n") || "", dyed: DYED });
  // the page is always asked for: it names the files, and those are kept for a year
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": isTestSite(env) ? "no-store" : "no-cache", ...SITE_SECURITY_HEADERS } });
}
async function handleSite(mode, url, env, ctx, headers, request) {
  const json = (body, status = 200, maxAge = 30) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Cache-Control": `public, max-age=${maxAge}` } });
  try {
    const offs = (await offGames(env)).key;   // an answer from before a game was switched is no answer any more
    if (mode === "site_data") {
      let memo = memoryCache.get("site_data:memo"); if (memo && memo.off !== offs) memo = null;
      if (memo && Date.now() - memo.t < 30000) return json(memo.body);
      const body = await buildSiteData(env, ctx);
      if (!body.week_ready) return json(body, 200, 0);   // don't keep an answer without the week: the page asks again
      memoryCache.set("site_data:memo", { t: Date.now(), body, off: offs });
      return json(body);
    }
    if (mode === "site_board") {
      const b = url.searchParams.get("board") || "squad";
      const memoKey = `site_board:${b}:${offs}`, memo = memoryCache.get(memoKey);
      if (memo && Date.now() - memo.t < 60000) return json(memo.body, 200, 60);
      const body = await buildSiteBoard(b, env, ctx);
      body.boards = SITE_BOARDS.map(([key, group]) => ({ key, group, title: POSTER_BOARDS[key] }));
      memoryCache.set(memoKey, { t: Date.now(), body });
      return json(body, 200, 60);
    }
    if (mode === "live") {
      if (url.searchParams.get("check") === "1") {
        // one-off check: the whole unfiltered active list, to see whether a squad game is on it at all
        let all = [];
        try { const r = await fetch("https://api.deadlock-api.com/v1/matches/active", { headers: API_HEADERS }); all = r.ok ? await r.json() : []; } catch (e) {}
        const ids = new Set(Object.keys(SQUAD_MAP));
        const hits = (Array.isArray(all) ? all : []).filter(m => (m.players || []).some(p => ids.has(String(p.account_id))));
        return json({ active_total: Array.isArray(all) ? all.length : null, squad_hits: hits.map(m => ({ match_id: String(m.match_id), players: (m.players || []).filter(p => ids.has(String(p.account_id))).map(p => SQUAD_MAP[String(p.account_id)]) })),
          lowest_listed_rank_hint: (Array.isArray(all) ? all : []).map(m => m.match_score).filter(x => x != null).sort((a, b) => a - b)[0] ?? null }, 200, 0);
      }
      return json(await squadLiveMatches(env), 200, 30);
    }
    if (mode === "match_data") {
      const mid = String(url.searchParams.get("match_id") || "").replace(/\D/g, "");
      if (!mid) return json({ error: "Pass match_id=<number>." }, 400, 0);
      const memoKey = `site_match:${mid}:${offs}`;
      let body = memoryCache.get(memoKey);
      if (!body) {
        const sb = await buildMatchScoreboard(mid, env, ctx, true);
        if (sb?.error) return json({ error: "The full report for this game isn't in yet. New games usually get one within minutes, sometimes it takes a few hours, and a few old games never got one." }, 404, 0);
        body = siteMatchData(sb);
        memoryCache.set(memoKey, body);
      }
      // squad players whose game Valve didn't score (a teammate left): the team still lost the match,
      // but it didn't count as their loss
      const nsSet = await notScoredSet(env, ctx).catch(() => null), nsOf = p => p.squad && nsSet?.has(`${p.id}:${mid}`);
      if ((body.players || []).some(nsOf)) body = { ...body, players: body.players.map(p => nsOf(p) ? { ...p, ns: true } : p) };
      return json(body, 200, 600);
    }
    if (mode === "wave_ref") return json(await buildWaveReference(env, ctx), 200, 21600);
    if (mode === "broker") return json(await buildBroker(env, ctx), 200, 300);
    if (mode === "items_lib") return json(await buildItemLibrary(env, ctx), 200, 21600);
    if (mode === "history_all" || mode === "history_items" || mode === "player_stats") {
      const who = String(url.searchParams.get("player") || "").toLowerCase();
      const id = Object.keys(SQUAD_MAP).find(k => SQUAD_MAP[k].toLowerCase() === who);
      if (!id) return json({ error: "That name isn't in the squad." }, 404, 0);
      if (mode === "history_all") return json(await buildHistoryAll(id, env, ctx), 200, 60);
      if (mode === "player_stats") return json(await buildPlayerStats(id, env, ctx), 200, 1800);
      const ids = String(url.searchParams.get("ids") || "").split(",").filter(x => /^\d{5,12}$/.test(x)).slice(0, 25);
      return json(await buildHistoryItems(id, ids, env, ctx), 200, 3600);
    }
    if (mode === "off_games") return json(await buildOffGames(env, ctx), 200, 30);
    if (mode === "medal_case") {
      const idx = await medalIndex(env, ctx);
      if (!idx?.cursor) return json({ error: "The badge record isn't built yet." }, 503, 0);
      return json(buildMedalCase(idx), 200, 60);
    }
  } catch (e) {
    return json({ error: `The ledger couldn't be read: ${e.message}` }, 500, 0);
  }
  return json({ error: "Unknown site request." }, 404, 0);
}

// THE WEBSITE'S FILES. They live in site/; tools/build.mjs makes the small versions browsers get and puts them in dist/public,
// which Cloudflare serves by itself (/a/... and /i/..., see "assets" in wrangler.jsonc). Only the page itself comes from here.
// Addresses from before build 90 (/assets/<build>/app.js), for a page that was still open during the change:
async function siteAsset(path, env) {
  // also an app.js or app.css of an earlier build (the page was fetched just before a deploy); the other parts answer 404,
  // and the page then takes the new version by itself
  const f = /^\/assets\/[\w.]+\/([\w.-]+)$/.exec(path)?.[1], old = /^\/a\/app\.\w+\.(js|css)$/.exec(path)?.[1], names = { "app.js": APP.js, "style.css": APP.css, ...FILES }, to = old ? APP[old] : Object.hasOwn(names, f) && names[f];
  if (!to || !env?.ASSETS) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const r = await env.ASSETS.fetch(new Request(`https://site${to}`)), h = new Headers(r.headers); h.set("Cache-Control", "no-store"); h.set("Access-Control-Allow-Origin", "*");
  return new Response(r.body, { status: r.status, headers: h });
}
// the names on the tabs, and the five themselves, work as addresses too: /party, /history, /zes
const SHORT = { party: "/play", history: "/games", squad: "/", home: "/", hats: "/winter", builds: "/items/build", builder: "/items/build/edit", office: "/admin", cards: "/edit", book: "/yearbook/book", whose: "/play/whose" };
function shortAddress(path) {
  const [a, more] = path.toLowerCase().split("/").filter(Boolean); if (!a || more) return null;
  return Object.hasOwn(SHORT, a) ? SHORT[a] : Object.values(SQUAD_MAP).some(n => n.toLowerCase() === a) ? `/p/${a}` : null;
}
// which part of the script a page needs (PAGES in tools/build.mjs): the browser is told at once, so it's there when it's wanted
const PAGE_PART = { games: "games", match: "match", p: "player", boards: "boards", weekly: "weekly", medals: "medals", memories: "memories", items: "items", b: "builds", play: "party", wavelength: "party", imposter: "party", codename: "codename", words: "codename", edit: "cards", yearbook: "book", almanac: "book", vs: "vs", winter: "winter", test: "test", admin: "admin" };
function partLinks(pathname) {
  const [a, b] = pathname.split("/").filter(Boolean), first = a === "items" && b === "build" ? "builds" : a === "play" && b === "words" ? "cards" : Object.hasOwn(PAGE_PART, a ?? "") ? PAGE_PART[a] : "", all = new Set();
  (function take(p) { if (!PARTS[p] || all.has(p)) return; all.add(p); (PARTS[p].on || []).forEach(take); })(first);
  const title = ["book", "weekly"].includes(first) ? `<link rel="preload" href="${FONT.unifrakturmaguntia}" as="font" type="font/woff2" crossorigin>` : "";   // the newspaper's own title face
  return title + [...all].map(p => `<link rel="preload" href="${PARTS[p].js}" as="script">${PARTS[p].css ? `<link rel="preload" href="${PARTS[p].css}" as="style">` : ""}`).join("");
}

// ============================================================
// WORKER EXECUTION MODULE
// ============================================================
export default {
  // --- PROACTIVE BACKGROUND CRON ---
  // The absolute core of the Cache-First architecture. Runs every X minutes.
  async scheduled(event, env, ctx) {
    if (isTestSite(env)) return;
    const kvRun = { puts: 0, failed: 0 };
    env = countingEnv(env, kvRun);
    useApiKey(env);
    const cronStartedAt = Date.now();
    await applyMedalItems(env);
    await ensureOfficialHeroArt(env, ctx);
    // new squad games -> the medal index -> news for Discord (whatever teacup switched on)
    let cronIdx = null; const each = async (what, f) => { try { await f(); } catch (e) { log(`${what} ERR`, e.message); } };
    await each("INDEX", async () => { cronIdx = await updateBadgeIndex(env, ctx, 0); await ledgerFill(env, cronIdx); });
    if (cronIdx) {
      await each("NEWS", async () => newsGames(env, await medalIndex(env, ctx).catch(() => cronIdx))); await each("NEWS", () => newsWeekly(env, ctx, cronIdx)); await each("NEWS", () => newsMilestones(env, ctx)); await each("NEWS", () => newsYearbook(env, ctx)); await each("NEWS", () => newsMemories(env));
      await each("HISTORY", () => warmHistoryForNewGames(env, ctx, cronIdx)); await each("PICTURES", () => prefillImageSlots(env));
    }
    log("CRON", "Initiating master background cache refresh...");

    let tasksOk = 0, tasksFailed = 0, cronError = null;

    try {
      // Step 1: refresh upstream data. Rank + lifetime stats are ONE batched
      // call each for the whole squad (was 10 per-player calls, half of them
      // to the removed /card endpoint). History + mates stay per-player.
      const [{ map: rankMap }] = await Promise.all([
        getSquadRankMap(env, ctx, true),
        getSquadLifetimeTotals(env, ctx, true)
      ]);

      // ONE live match list per run instead of all five (5 x 6 runs = 30 an hour against a limit of
      // 10, which left nothing for people actually opening a "last game"). Players seen playing in the
      // last 3 hours take turns first; otherwise everyone takes turns. The rest use the copy we have.
      const nowS = Date.now() / 1000;
      const activeIds = [...new Set((cronIdx?.recent || []).filter(e => e.start && nowS - e.start < 3 * 3600).flatMap(e => e.rows.map(r => String(r.id))))].filter(id => SQUAD_MAP[id]);
      const turnList = activeIds.length ? activeIds : squadIds;
      const liveId = turnList[Math.floor(Date.now() / 600000) % turnList.length];
      const perPlayerTasks = squadIds.map(async id => {
        const historyRes = await getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, id === liveId, null, { staleOk: true });

        const rankRaw = rankMap[id] ?? null;
        if (rankRaw) {
          const normalized = normalizeRankData(rankRaw, null);
          const history = await appendRankHistorySnapshot(id, normalized, env);
          await updateSeasonPeak(id, normalized, env);
          await newsRank(env, id, history, cronIdx).catch(e => log("NEWS ERR", e.message));
        }

        if (historyRes.data) {
          const matches = extractMatchList(historyRes.data);
          await appendPersonalRecordSnapshot(id, computeMatchRecords(matches), env);
          // (the old 34-badge scan was retired in v111 - Badges 2.0 lives in the badge index)
        }

        return { historyRes };
      });

      // Mates change slowly - normal stale-while-revalidate, no forced refetch.
      const otherTasks = squadIds.map(id => getEndpointData(`mates:v2:${id}`, matesUrl(id), CONFIG.TTL.MATES, env, ctx, false, slimMateStats));

      // Wait for all player data to hit the cache (KV writes are now awaited
      // inside refreshData, so by the time this resolves, KV is actually consistent).
      const settled = await Promise.allSettled([...perPlayerTasks, ...otherTasks]);
      for (const s of settled) {
        if (s.status === "fulfilled") tasksOk++; else tasksFailed++;
      }

      // Step 2: Now that raw data is perfectly fresh in memory (including the
      // rank_history/season_peak snapshots written during Step 1), compile
      // the leaderboards.
      const lbTasks = [
        rebuildAndStoreLeaderboard('rank', env, ctx),
        rebuildAndStoreLeaderboard('stats', env, ctx),
        rebuildAndStoreLeaderboard('commends', env, ctx),
        rebuildAndStoreLeaderboard('peak', env, ctx),     // NEW
        rebuildAndStoreLeaderboard('movement', env, ctx),  // NEW
        rebuildAndStoreLeaderboard('weekly_stats', env, ctx),  // NEW
        rebuildAndStoreLeaderboard('weekly_recap', env, ctx),  // NEW: exact Friday-checkpoint diff
        rebuildAndStoreLeaderboard('squad_carry', env, ctx),  // NEW: who carried shared squad games this week
        rebuildAndStoreLeaderboard('kill_record', env, ctx),  // NEW: true all-time highest kills in any single match
        rebuildAndStoreLeaderboard('assist_record', env, ctx),  // NEW: true all-time highest assists in any single match
        rebuildAndStoreLeaderboard('badges', env, ctx),  // NEW: achievement/badge counts
        rebuildAndStoreLeaderboard('badge_directory', env, ctx),  // NEW: organized by badge, who's earned each one
        rebuildAndStoreLeaderboard('lineup', env, ctx),  // NEW: best 3/4/5/6-stack combos
        rebuildAndStoreLeaderboard('synergy', env, ctx),  // NEW: best hero-pairing combos
        rebuildAndStoreLeaderboard('weekly_moments', env, ctx)  // NEW: Bloodbath/Marathon/Speedrun/One Trick/Explorer/Power Duo
      ];

      const lbSettled = await Promise.allSettled(lbTasks);

      // (best games now come from the badge index scan - no separate scan)
      // Games the bulk scan skipped (they reached deadlock-api out of order) - a few per run.
      try { const gf = await fillSkippedGames(env, ctx); if (gf.added?.length || gf.failed?.length) log("GAP FILL", JSON.stringify(gf)); } catch (e) { log("GAP FILL ERR", e.message); }
      // Medal rules changed since the medals were counted? Recount in the background.
      try { const mc = await medalAutoCheck(env, ctx); if (mc && !mc.up_to_date) log("MEDAL RECOUNT", JSON.stringify(mc).slice(0, 300)); } catch (e) { log("MEDAL RECOUNT ERR", e.message); }
      for (const s of lbSettled) {
        if (s.status === "fulfilled") tasksOk++; else tasksFailed++;
      }

      log("CRON", "Master refresh sequence complete.");
    } catch (e) {
      cronError = e.message;
      log("CRON ERROR", e.message);
    }

    // NEW: record cron health to KV so the /health endpoint can report on it
    // without needing live Workers log access.
    const kvBinding = env.DEADLOCK_KV || env.KV;
    if (kvBinding) {
      const status = {
        last_run_ts: cronStartedAt,
        duration_ms: Date.now() - cronStartedAt,
        tasks_ok: tasksOk,
        tasks_failed: tasksFailed,
        error: cronError,
        players: squadIds.length,
        kv_writes: kvRun.puts,
        kv_write_failures: kvRun.failed
      };
      // At most one write per hour (or when something failed).
      try {
        const prev = JSON.parse((await kvBinding.get("_meta:cron_status")) || "null");
        if (!prev || cronStartedAt - prev.last_run_ts > 55 * 60 * 1000 || status.tasks_failed || status.error || status.kv_write_failures) {
          await kvBinding.put("_meta:cron_status", JSON.stringify(status));
        }
      } catch (e) { log("CRON META ERR", e.message); }
    }
  },

  // --- DISCORD / BOTGHOST REQUEST HANDLER ---
  async fetch(request, env, ctx) {
    env = countingEnv(env, { puts: 0, failed: 0 }); env.CTX = ctx;
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    useApiKey(env);
    const url = new URL(request.url);
    // THE WEBSITE: https://fairfaxstats.com/ (and every page under it, e.g. /weekly, /p/teacup). The page itself needs no data, so
    // it's answered before anything is looked up. On api.fairfaxstats.com the root stays the bot's JSON; only the site's own
    // page paths show the site there.
    const isPage = !url.searchParams.get("type") && !url.searchParams.get("account_id") && !url.searchParams.get("accountId") && (request.method === "GET" || request.method === "HEAD")
      && !OWN_PATH.test(url.pathname) && (SITE_HOSTS.has(url.hostname) || isTestSite(env) || SITE_PATH.test(url.pathname));
    const other = isPage && (SITE_HOSTS.has(url.hostname) || isTestSite(env)) && shortAddress(url.pathname); if (other) return new Response(null, { status: 302, headers: { Location: other + url.search, "Cache-Control": "no-store" } });
    if (isPage && !PREVIEW_BOTS.test(request.headers.get("User-Agent") || "")) return sitePage(url, env, request);
    if (url.pathname.startsWith("/auth/")) return handleAuth(request, url, env);
    if (/^\/(assets|a|i)\//.test(url.pathname)) return siteAsset(url.pathname, env);
    // add-to-home-screen: the site opens full screen like an app
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n", { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" } });
    if (url.pathname === "/manifest.webmanifest") return new Response(JSON.stringify(dressManifest(SITE_MANIFEST, await siteBook(env))), { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=86400" } });
    // Wavelength rooms: the game page's live connection goes straight to that room's Durable Object
    if (url.pathname === "/wavelength/rooms" && env.WAVE) return env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/rooms");
    if (url.pathname === "/wavelength/cards" && env.WAVE) {
      const lobby = env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY));
      if (request.method !== "POST") return lobby.fetch("https://wave/cards");
      const body = await request.json().catch(() => ({})), u = await sessionUser(request, env);
      if (!u) return new Response(JSON.stringify({ error: "Sign in with Discord to change the cards." }), { status: 401, headers: { "Content-Type": "application/json" } });
      if (!await allowed(env, "wave", u)) return new Response(JSON.stringify({ error: NOT_YOURS }), { status: 403, headers: { "Content-Type": "application/json" } });
      body.by = u.name;
      return lobby.fetch("https://wave/cards", { method: "POST", body: JSON.stringify(body) });
    }
    // Snowball fight: who hit whom, kept in the lobby object. Only signed-in squad members can throw, and an auto
    // clicker is out for a day.
    if (url.pathname === "/snowballs" && env.WAVE) {
      const lobby = env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)), j401 = (error, status) => new Response(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      if (request.method !== "POST") return lobby.fetch("https://wave/snow");
      const b = await request.json().catch(() => ({})), names = Object.values(SQUAD_MAP), u = await sessionUser(request, env);
      const from = u?.name, B = await siteBook(env), rule = B.snow;
      if (!from) return j401("Sign in with Discord to throw snowballs.", 401);
      if (rule.off) return j401("No snowballs right now.", 409); if (!mayDo(B, "snow", u)) return j401(NOT_YOURS, 403);
      const hits = {}, times = (Array.isArray(b.times) ? b.times : []).map(Number).filter(v => Number.isFinite(v) && v > 0).slice(-120);
      for (const nm of names) { const c = Math.min(60, Math.max(0, Math.floor(Number(b.hits?.[nm]) || 0))); if (c) hits[nm] = c; }
      return lobby.fetch("https://wave/snow", { method: "POST", body: JSON.stringify({ from, hits, times, free: rule.free === true, hours: ruleOf(B, "ban_hours") }) });
    }
    // Where the hats sit, by picture. Everyone reads them; each of the five moves their own, teacup all of them (checked in the lobby object)
    if (url.pathname === "/winter/settings" && env.WAVE) {
      const u = await sessionUser(request, env), can = !!u?.admin, post = request.method === "POST", no = (error, status) => new Response(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      if (post && !u) return no("Sign in with Discord first. Everyone moves their own hat.", 401); if (post && !await allowed(env, "hats", u)) return no(NOT_YOURS, 403);
      const r = await env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/winter", post ? { method: "POST", body: JSON.stringify({ ...await request.json().catch(() => ({})), who: u.name, admin: can }) } : undefined), v = await r.json();
      return new Response(JSON.stringify(r.ok ? { ...v, can_edit: can, demo: isTestSite(env) || undefined } : v), { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    // The office: teacup's own page to change the site with. Only teacup gets an answer; what may be changed is decided in server/admin.mjs
    if (url.pathname === "/site/admin" && env.WAVE) return handleOffice(request, env, ctx);
    if (url.pathname.startsWith("/site/file/") && env.WAVE) {   // a picture or sound teacup put up. It never changes under the same address
      const id = url.pathname.slice(11), edge = globalThis.caches?.default, key = new Request(`${url.origin}/site/file/${id}`), kept = await edge?.match(key).catch(() => null); if (kept) return kept;
      const r = await env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch(`https://wave/sitefile?id=${encodeURIComponent(id)}`); if (!r.ok) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
      const res = new Response(await r.arrayBuffer(), { headers: { "Content-Type": r.headers.get("Content-Type"), "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
      if (edge) ctx.waitUntil(edge.put(key, res.clone()).catch(() => {})); return res;
    }
    // The yearbook's notes, the cards of Code Name and the builds are kept in the lobby object. Who's asking is decided here, from the cookie,
    // never from what the page says; what they may do is decided in server/*.mjs.
    // the yearbook's notes: everybody reads them, each of the five writes their own, until the year is over
    if (url.pathname === "/yearnotes" && env.WAVE) {
      const u = await sessionUser(request, env), body = request.method === "POST" ? await request.json().catch(() => ({})) : {}, year = almanacYear(request.method === "POST" ? body.year : url.searchParams.get("year"));
      if (request.method === "POST" && u && !await allowed(env, "notes", u)) return new Response(JSON.stringify({ error: NOT_YOURS }), { status: 403, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      const r = await env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/yearnotes", { method: "POST", body: JSON.stringify({ text: body.text, hand: body.hand, ink: body.ink, year, write: request.method === "POST", who: u?.name || null }) }), j = await r.json();
      return new Response(JSON.stringify({ ...j, you: u?.name || null }), { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    // "Whose game?" runs on the page alone and says how it went, for the guest book. Who that was is read from the cookie
    if (url.pathname === "/play/log" && env.WAVE) {
      const out = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }), from = request.headers.get("Origin"); if (request.method !== "POST") return out({ error: "Use POST." }, 405); if (from && new URL(from).host !== url.host) return out({ error: "That came from another site." }, 403);
      const b = await request.json().catch(() => ({})), who = await whoIs(request, env); return out(await visitorsAsk(env, { a: "quiz", who, run: String(b.run || ""), d: { q: b.q, ok: b.ok, pts: b.pts } }));
    }
    if (url.pathname.startsWith("/play/cards") && env.WAVE) {
      const lobby = env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)), pic = /^\/play\/cards\/pic\/([a-z0-9]{1,16})\.\d+$/.exec(url.pathname)?.[1];
      if (pic) {   // a card's picture never changes under the same address
        const r = await lobby.fetch(`https://wave/cardpic?id=${pic}`); if (!r.ok) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
        return new Response(r.body, { headers: { "Content-Type": r.headers.get("Content-Type"), "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" } });
      }
      const u = await sessionUser(request, env), may = await allowed(env, "cards", u);
      if (request.method === "POST" && url.pathname === "/play/cards/pic") {
        if (!may) return new Response(JSON.stringify({ error: u ? NOT_YOURS : "Sign in with Discord to change the cards." }), { status: u ? 403 : 401, headers: { "Content-Type": "application/json" } });
        if (Number(request.headers.get("Content-Length")) > 320000) return new Response(JSON.stringify({ error: "That picture is too heavy." }), { status: 413, headers: { "Content-Type": "application/json" } });
        return lobby.fetch(`https://wave/cardpic?${new URLSearchParams({ id: url.searchParams.get("id") || "", mode: url.searchParams.get("mode") || "", cut: url.searchParams.get("cut") || "", who: u.name })}`, { method: "POST", body: await request.arrayBuffer() });
      }
      if (url.pathname !== "/play/cards") return new Response("Not found", { status: 404 });
      const r = await lobby.fetch("https://wave/codename-cards", { method: "POST", body: JSON.stringify({ ...(request.method === "POST" ? await request.json().catch(() => ({})) : {}), write: request.method === "POST", who: u?.name || null }) }), j = await r.json();
      return new Response(JSON.stringify(request.method === "POST" ? j : { ...j, can: may }), { status: r.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/wavelength/ws") {
      const room = String(url.searchParams.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8), game = url.searchParams.get("game");
      if (!room || !env.WAVE) return new Response("No room", { status: 400 });
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
      const who = await whoIs(request, env);
      if (!who) { const [client, server] = Object.values(new WebSocketPair()); server.accept(); server.send('{"t":"door"}'); server.close(4401, "Sign in or join as a guest"); return new Response(null, { status: 101, webSocket: client }); }
      const req = new Request(request); req.headers.set("X-Who", encodeURIComponent(JSON.stringify(who)));
      const G = (await siteBook(env)).games, gk = game === "codename" || game === "imposter" ? game : "wavelength";
      const shut = shutGames(G).includes(gk);   // teacup is still working on it: only he gets in, and he can play it through on his own
      if ((G.off?.includes(gk) || shut) && !who.admin) { const [client, server] = Object.values(new WebSocketPair()); server.accept(); server.send('{"t":"shut"}'); server.close(4403, "Not open"); return new Response(null, { status: 101, webSocket: client }); }
      req.headers.set("X-Rules", encodeURIComponent(JSON.stringify({ ...G.rules?.[gk], ...(shut ? { solo: true } : {}) })));
      if (game === "codename") return env.WAVE.get(env.WAVE.idFromName(`cw:${room}`)).fetch(req);
      if (game === "imposter") {
        const ref = await siteTimeout(buildWaveReference(env, ctx), 4000, { heroes: [], items: [] });
        req.headers.set("X-Words", encodeURIComponent(JSON.stringify({ heroes: ref.heroes.map(h => h.name), items: ref.items.map(i => i.name) })));
        return env.WAVE.get(env.WAVE.idFromName(`imp:${room}`)).fetch(req);
      }
      return env.WAVE.get(env.WAVE.idFromName(room)).fetch(req);
    }
    await offAgree(env, url.searchParams.get("off"));
    // everything below shows heroes, players' pictures or medals: have the art, the picked pictures and the medal names ready
    await Promise.all([ensureOfficialHeroArt(env, ctx), applyIconOverrides(env), applyMedalItems(env)]);
    const accountId = url.searchParams.get("account_id") || url.searchParams.get("accountId");
    const reqType = url.searchParams.get("type");
    // NEW: "rank" added to the default include list so player lookups get
    // the new seasonal rank data automatically without BotGhost needing to
    // pass a new query param.
    // FIX: url.searchParams.get() only returns the FIRST match for a repeated
    // query param. ?include=rank_history&include=season_peak was silently
    // collapsing to just "rank_history" - the second include was dropped
    // without any error, which is exactly the kind of bug that looks like
    // "season_peak isn't working" when it's actually "season_peak was never
    // read". getAll() + join() combines every repeated ?include=/?lb= into
    // one comma-separated string, so both repeated params (?include=a&include=b)
    // and comma-joined params (?include=a,b) work identically.
    const includeParam = new Set((url.searchParams.getAll("include").join(",") || "card,history,mates,stats,rank").split(",").map(v => v.trim().toLowerCase()).filter(Boolean));
    const lbParam = new Set((url.searchParams.getAll("lb").join(",") || "rank,stats").split(",").map(v => v.trim().toLowerCase()).filter(Boolean));

    const fetchCard = includeParam.has("card");
    const fetchHistory = includeParam.has("history");
    const fetchMates = includeParam.has("mates");
    const fetchStats = includeParam.has("stats");
    const fetchRank = includeParam.has("rank"); // NEW
    // NEW: opt-in only (not in the default include list) - each of these
    // does extra KV reads or extra compute, so they're only pulled when a
    // BotGhost command explicitly asks for them via ?include=...
    const fetchRankHistory = includeParam.has("rank_history");
    const fetchSeasonPeak = includeParam.has("season_peak");
    const fetchEligibility = includeParam.has("eligibility");
    const fetchPersonalRecords = includeParam.has("personal_records"); // NEW: opt-in
    const fetchBadges = includeParam.has("badges"); // NEW: opt-in - per-player badge list, doesn't depend on leaderboard position
    const fetchWeakness = includeParam.has("weakness"); // NEW: opt-in
    const fetchItems = includeParam.has("items"); // NEW: experimental, see match_history.items comment
    const fetchLbRank = lbParam.has("rank");
    const fetchLbStats = lbParam.has("stats");
    const fetchLbCommends = lbParam.has("commends");
    const fetchLbPeak = lbParam.has("peak"); // NEW: opt-in, not in the "rank,stats" default
    const fetchLbMovement = lbParam.has("movement"); // NEW: opt-in
    const fetchLbWeeklyStats = lbParam.has("weekly_stats"); // NEW: opt-in
    const fetchLbWeeklyRecap = lbParam.has("weekly_recap"); // NEW: opt-in
    const fetchLbSquadCarry = lbParam.has("squad_carry"); // NEW: opt-in
    const fetchLbKillRecord = lbParam.has("kill_record"); // NEW: opt-in
    const fetchLbAssistRecord = lbParam.has("assist_record"); // NEW: opt-in
    const fetchLbBadges = lbParam.has("badges"); // NEW: opt-in
    const fetchLbBadgeDirectory = lbParam.has("badge_directory"); // NEW: opt-in
    const fetchLbLineup = lbParam.has("lineup"); // NEW: opt-in
    const fetchLbSynergy = lbParam.has("synergy"); // NEW: opt-in
    const fetchLbWeeklyMoments = lbParam.has("weekly_moments"); // NEW: opt-in

    // FIX: Changed default fallback from "full" to "player"
    if (isPage) return sitePage(url, env, request, await sitePreview(url, env, ctx).catch(() => null));   // a chat app making a link preview
    let mode = reqType ? reqType : (!accountId ? "leaderboard" : "player");

    // Allow Cloudflare Edge network to cache requests natively for 30s
    // to absorb multiple users hitting identical BotGhost buttons simultaneously.
    const RESPONSE_HEADERS = {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=30, s-maxage=30, stale-while-revalidate=60"
    };

    // NEW: ?type=health doesn't need an account_id and bypasses the normal
    // leaderboard/player pipeline entirely - handle it first and return early.
    if (mode === "health") {
      return await handleHealthRequest(env, RESPONSE_HEADERS);
    }
    // a squad member picks their picture for the site (and the bot's images)
    if (mode === "set_icon") {
      if (request.method !== "POST") return new Response(JSON.stringify({ error: "Use POST." }), { status: 405, headers: RESPONSE_HEADERS });
      const body = await request.json().catch(() => ({})), u = await sessionUser(request, env);
      if (!u) return new Response(JSON.stringify({ error: "Sign in with Discord to change your picture." }), { status: 401, headers: RESPONSE_HEADERS });
      if (!await allowed(env, "icon", u)) return new Response(JSON.stringify({ error: NOT_YOURS }), { status: 403, headers: RESPONSE_HEADERS });
      body.name = u.name;
      const r = await setPlayerIcon(env, body);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { ...RESPONSE_HEADERS, "Cache-Control": "no-store" } });
    }
    // medal <-> shop item pairs: anyone can read them, only teacup can change them
    if (mode === "medal_items") {
      if (request.method === "POST") { const r = await saveMedalItems(request, env); return new Response(JSON.stringify(r.body), { status: r.status, headers: { ...RESPONSE_HEADERS, "Cache-Control": "no-store" } }); }
      return new Response(JSON.stringify({ items: await applyMedalItems(env, true), defaults: MEDAL_ITEM_DEFAULT }), { headers: { ...RESPONSE_HEADERS, "Cache-Control": "no-store" } });
    }
    // Memories gallery (clips and pictures in the R2 bucket bound as MEMORIES)
    if (mode.startsWith("memor")) {
      return await handleMemories(mode, request, url, env);
    }
    // ?type=version - which build is live (handy after a deploy)
    if (mode === "version") {
      return new Response(JSON.stringify({ worker_version: CONFIG.CACHE_VERSION, site_build: SITE_BUILD, badges: BADGES_V2.length }), { headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }

    // Best game ever: ?type=best_game&player=teacup  (or no player for the squad board)
    if (mode === "best_game" || mode === "best_game_image") {
      return await handleBestGameRequest(url, env, RESPONSE_HEADERS);
    }
    // Run a few scan pages right now (speeds up the first backfill): ?type=best_game_scan
    if (mode === "badge_lab") {
      return await handleBadgeLab(url, env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "player_card" || mode === "player_card_svg" || mode === "leaderboard_image" || mode === "leaderboard_svg") {
      return await handlePosters(mode, url, env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "game_posts") {
      return await handleGamePosts(url, env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "builds" || mode === "build" || mode === "hero_kit" || mode === "build_image" || mode === "build_svg") return await handleBuilds(mode, request, url, env, ctx, RESPONSE_HEADERS);
    // Discord: new pictures, ready-made bot messages, and posting from the site
    if (/^(vs|pulse|records|whose|milestone|almanac|yearbook)_(image|svg)$/.test(mode)) return await handleDiscordImages(mode.replace(/^yearbook_/, "almanac_"), url, env, ctx, RESPONSE_HEADERS);
    if (mode === "almanac") return new Response(JSON.stringify(await buildAlmanac(almanacYear(url.searchParams.get("year")), env, ctx)), { headers: { ...RESPONSE_HEADERS, "Cache-Control": "public, max-age=300" } });
    if (mode === "discord_card") return await handleDiscordCard(url, env, ctx, RESPONSE_HEADERS);
    if (mode === "discord_post") return await handleDiscordPost(request, env, ctx, RESPONSE_HEADERS);
    if (mode === "badge_image" || mode === "badge_svg" || mode === "week_image" || mode === "week_svg") {
      return await handlePlayerImages(mode, url, env, ctx);
    }
    if (mode === "history_jpg") {
      const k = url.searchParams.get("k") || "";
      const kvB = env.DEADLOCK_KV || env.KV;
      if (k.startsWith("histjpg:v1:") && kvB) {
        let bytes = null; try { bytes = await kvB.get(k, { type: "arrayBuffer" }); } catch (e) {}
        if (bytes) return new Response(bytes, { headers: { ...CORS_HEADERS, "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=172800, immutable" } });
        // not there (expired, or not copied to this location yet): fall back to drawing it
        const [, , id, pg, st] = k.split(":");
        if (SQUAD_MAP[id]) return new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: historyImageUrl(url.origin, encodeURIComponent(SQUAD_MAP[id]), num(pg) || 1, num(st)), "Cache-Control": "no-store" } });
      }
      return new Response(JSON.stringify({ error: "Unknown history picture." }), { status: 404, headers: RESPONSE_HEADERS });
    }
    if (mode === "history_page" || mode === "history_image" || mode === "history_svg") {
      return await handleHistory(mode, url, env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "weekly_report") {
      return await handleWeeklyReport(url, env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "site" || mode === "site_data" || mode === "medal_case" || mode === "off_games" || mode === "match_data" || mode === "site_board" || mode === "live" || mode === "wave_ref" || mode === "items_lib" || mode === "broker" || mode === "history_all" || mode === "history_items" || mode === "player_stats") {
      return await handleSite(mode, url, env, ctx, RESPONSE_HEADERS, request);
    }
    if (mode === "upstream") {
      return await handleUpstreamCheck(env, RESPONSE_HEADERS);
    }
    if (mode === "medal_recount") {
      const r = await medalRecountStep(env, ctx, { reset: url.searchParams.get("reset") === "1", statusOnly: url.searchParams.get("status") === "1", pages: Number(url.searchParams.get("pages")) || 1 });
      return new Response(JSON.stringify(r), { headers: { ...RESPONSE_HEADERS, "Cache-Control": "no-store" } });
    }
    if (mode === "gap_fill") {
      return await handleGapFillStatus(env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "freshness") {
      return await handleFreshness(env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "badge_archive") {
      return await handleBadgeArchive(url, env, ctx, RESPONSE_HEADERS);
    }
    if (mode === "best_game_scan") {
      // the separate best-game scan was merged into the badge index scan (every cron run)
      const st = await readBestGames(env);
      return new Response(JSON.stringify({ merged: true, source: st?.source || "old saved copy (until the automatic medal recount finishes)", complete: !!st?.complete,
        status: "Best games are now kept up to date by the main 10-minute scan - nothing to run." }), { headers: { ...RESPONSE_HEADERS, "Cache-Control": "no-store" } });
    }

    // NEW: ?type=synergy_lookup&player_id=X&hero_name=Y - interactive lookup,
    // separate from the normal leaderboard/player pipeline since it takes
    // its own two params instead of account_id.
    //
    // NEW: ?type=match_scoreboard&match_id=X - fair 1-12 performance
    // ranking for one specific match, peer-relative z-scores across
    // combat/economy/survival/lane/damage/support dimensions (see
    // buildMatchScoreboard's comment block for the full rationale). Like
    // synergy_lookup, this is live-computed per request, not a
    // cron-precompiled leaderboard - a match_id is a one-off lookup.
    // NEW: ?type=match_scoreboard&latest_for=teacup (or &latest_for=<account_id>)
    // as an alternative to passing match_id directly - resolves a squad
    // nickname (case-insensitive) or a raw account_id to that player's most
    // recent match via their already-cached match-history, then builds the
    // scoreboard for that match_id. This is what gives a stable, bookmark-
    // able URL that always shows someone's latest game without needing to
    // look up the match_id by hand each time.
    // ------------------------------------------------------------
    // MATCH PAGE - the sharp way to see the scoreboard.
    // Discord shrinks every chat image to a small preview box, so a detailed
    // picture can never be readable there. This page shows the SAME scoreboard
    // as a vector image in the browser: full width, sharp at any zoom, pinch
    // to zoom on phones. Post the page link (or put it on a link button):
    // Discord unfurls it with the image preview, and tapping opens the page.
    //   ?type=match_page&latest_for=zes   (also: match_id, highlight, game)
    // ------------------------------------------------------------
    if (mode === "match_page") {
      const pass = new URLSearchParams();
      for (const k of ["match_id", "match", "player", "latest_for", "highlight", "game", "layout"]) {
        const v = url.searchParams.get(k);
        if (v) pass.set(k, v);
      }
      if (!pass.get("match_id") && !pass.get("match") && !pass.get("latest_for") && !pass.get("player")) {
        return new Response(JSON.stringify({ error: "Pass match_id=<id> or latest_for=<squad nickname>." }), { status: 400, headers: RESPONSE_HEADERS });
      }
      // A 5-minute bucket so "latest" links refresh but repeat opens stay cached.
      const bucket = `${Math.floor(Date.now() / 300000)}g${picStamp(await medalIndex(env, ctx).catch(() => null))}`;
      const svgUrl = `${url.origin}/?type=bento_svg&${pass}&v=${CONFIG.CACHE_VERSION}&b=${bucket}`;
      const imgUrl = `${url.origin}/?type=bento_image&${pass}`;
      const who = pass.get("latest_for") || pass.get("player") || pass.get("highlight");
      const title = who ? `${who}'s match report` : `Match ${pass.get("match_id") || pass.get("match")}`;
      const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=6">
<title>${escapeXml(title)} · Fairfax Industries</title>
<meta property="og:type" content="website">
<meta property="og:title" content="FAIRFAX INDUSTRIES™ // ${escapeXml(title)}">
<meta property="og:description" content="Tap to open the full-size scoreboard.">
<meta property="og:image" content="${escapeXml(imgUrl)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#A85915">
<style>
  html,body{margin:0;background:#2A241C;color:#EFE6D3;font-family:"DejaVu Sans Mono",ui-monospace,monospace}
  main{max-width:1400px;margin:0 auto;padding:12px}
  img{display:block;width:100%;height:auto;border-radius:6px;box-shadow:0 4px 24px rgba(0,0,0,.5)}
  .bar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:4px 2px 12px;font-size:14px}
  a{color:#E9B872}
  #msg{padding:40px 0;text-align:center;font-size:15px}
</style></head><body><main>
<div class="bar"><span>FAIRFAX INDUSTRIES™ // ${escapeXml(title.toUpperCase())}</span><a href="${escapeXml(imgUrl)}">PNG</a></div>
<div id="msg">Loading the report… (first open can take a few seconds)</div>
<img src="${escapeXml(svgUrl)}" alt="Match scoreboard" onload="document.getElementById('msg').remove()" onerror="document.getElementById('msg').textContent='Could not load the report - try again in a minute.'">
</main></body></html>`;
      return new Response(html, { headers: { ...CORS_HEADERS, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" } });
    }

    if (mode === "match_scoreboard" || mode === "bento_svg" || mode === "bento_image" || mode === "badge_unlocks") {
      // Pick the game:  &player=zes&game=1..5  (1 = latest)   or   &match_id=<id>&player=zes
      // (latest_for / highlight still work as before).
      const matchIdParam = url.searchParams.get("match_id") ?? url.searchParams.get("match");
      const playerParam = url.searchParams.get("player");
      const latestFor = url.searchParams.get("latest_for") ?? (matchIdParam ? null : playerParam);
      const highlight = url.searchParams.get("highlight") ?? (matchIdParam ? playerParam : null);
      const gameIdx = Math.max(0, (parseInt(url.searchParams.get("game") || "1", 10) || 1) - 1);
      let resolvedMatchId = matchIdParam;
      let resolvedFrom = null;

      if (!resolvedMatchId && latestFor) {
        const targetAccountId = resolveSquadIdentifier(latestFor);
        if (!targetAccountId) {
          return new Response(JSON.stringify({ error: `latest_for "${latestFor}" isn't a recognized squad nickname or numeric account_id. Squad nicknames: ${Object.values(SQUAD_MAP).join(", ")}.` }), { status: 400, headers: RESPONSE_HEADERS });
        }

        async function fetchFastJson(apiUrl, timeoutMs = 2800) {
          try {
            const c = new AbortController();
            const t = setTimeout(() => c.abort(), timeoutMs);
            const r = await fetch(apiUrl, { headers: API_HEADERS, signal: c.signal });
            clearTimeout(t);
            // 429 on /match-history still carries the stored history - use it.
            if (r.ok || r.status === 429) return await r.json();
          } catch (e) {}
          return null;
        }

        // ONE live history call (was two - the `only_stored_history` variant
        // no longer exists, so it was just a duplicate request) + the cache.
        if (!memoryCache.get(`history:${targetAccountId}`)) { const e = await edgeGet(`history:${targetAccountId}`); if (e?.data) memoryCache.set(`history:${targetAccountId}`, e); }
        // no copy at all: the cache call below fetches it (one request, not two)
        const needLive = !!memoryCache.get(`history:${targetAccountId}`)?.data && historyAgeMs(targetAccountId) > LIVE_HISTORY_MAX_AGE_MS;
        const [liveHistory, cachedHistoryRes, rankRes] = await Promise.all([
          needLive ? fetchFastJson(historyUrl(targetAccountId), 3200) : null,
          getEndpointData(`history:${targetAccountId}`, historyUrl(targetAccountId), CONFIG.TTL.HISTORY, env, ctx, false, null, { staleOk: true }),
          getRankRaw(targetAccountId, env, ctx)
        ]);

        const byMatchId = new Map();
        for (const m of [...extractMatchList(cachedHistoryRes.data), ...extractMatchList(liveHistory).map(slimHistoryEntry)]) {
          if (m && m.match_id != null) byMatchId.set(String(m.match_id), m);
        }
        const mergedMatches = [...byMatchId.values()].sort((a, b) => Number(b.match_id ?? 0) - Number(a.match_id ?? 0));
        const cachedCount = extractMatchList(cachedHistoryRes.data).length;

        // The live answer becomes this worker's copy (and the edge copy), stamped with the time,
        // so the next view within 2 minutes doesn't ask again.
        if (liveHistory && mergedMatches.length) {
          const newPayload = { data: mergedMatches, error: null, expiresAt: Date.now() + CONFIG.TTL.HISTORY, fetchedAt: Date.now() };
          memoryCache.set(`history:${targetAccountId}`, newPayload);
          if (mergedMatches.length > cachedCount && ctx?.waitUntil) ctx.waitUntil(edgePut(`history:${targetAccountId}`, newPayload));
        }

        const rankPayload = unwrapPayload(rankRes.data);
        const rankLastMatchId = rankPayload?.last_match?.match_id ? String(rankPayload.last_match.match_id) : null;

        const idSet = new Set(mergedMatches.map(m => String(m.match_id)));
        // squad games the badge scan (every ~10 min) already has, even if the history is behind
        try { for (const m of withFreshSquadGames([], targetAccountId, await updateBadgeIndex(env, ctx, -1))) idSet.add(String(m.match_id)); } catch (e) {}
        if (rankLastMatchId && /^\d+$/.test(rankLastMatchId)) idSet.add(rankLastMatchId);
        const orderedIds = [...idSet].sort((a, b) => Number(b) - Number(a));

        if (orderedIds.length === 0) {
          return new Response(JSON.stringify({ error: `No match history found for "${latestFor}" (account_id ${targetAccountId}).` }), { status: 404, headers: RESPONSE_HEADERS });
        }

        const chosenIdx = Math.min(gameIdx, orderedIds.length - 1);
        resolvedMatchId = orderedIds[chosenIdx];
        resolvedFrom = {
          account_id: targetAccountId,
          nickname: SQUAD_MAP[targetAccountId] || null,
          requested_as: latestFor,
          game_number: chosenIdx + 1,
          candidates: orderedIds.slice(chosenIdx, chosenIdx + 5)
        };
      }

      if (!resolvedMatchId || !/^\d+$/.test(resolvedMatchId)) {
        return new Response(JSON.stringify({ error: "Missing or invalid match_id. Pass either match_id=<numeric id> directly, or latest_for=<squad nickname or account_id> to auto-resolve their most recent match." }), { status: 400, headers: RESPONSE_HEADERS });
      }

      let viewerAccountId = null;
      if (highlight) {
        viewerAccountId = resolveSquadIdentifier(highlight);
      } else if (resolvedFrom) {
        viewerAccountId = resolvedFrom.account_id;
      }

      const passNum = Math.max(1, parseInt(url.searchParams.get("pass") || "1", 10) || 1);
      const layoutReq = url.searchParams.get("layout");
      const layout = ["card", "classic", "full"].includes(layoutReq) ? layoutReq : "wide";
      const themeReq = (url.searchParams.get("theme") || "").toLowerCase();
      const theme = ["classic", "paper", "leather", "sunburst", "night", "ledger", "deadlock", "felt", "cards"].includes(themeReq) ? themeReq : null;
      const layoutParam = (layout === "wide" ? "" : `&layout=${layout}`) + (theme ? `&theme=${theme}` : "");
      const svgCacheKey = `svg_handoff:${resolvedMatchId}:${viewerAccountId || "none"}:${layout}:${CONFIG.CACHE_VERSION}${(await offGames(env)).set.has(String(resolvedMatchId)) ? ":out" : ""}`;
      const kvBinding = env.DEADLOCK_KV || env.KV;

      if (mode === "bento_svg" && passNum === 1) {
        let prebuiltSvg = memoryCache.get(svgCacheKey);
        if (!prebuiltSvg && kvBinding) {
          try { prebuiltSvg = await kvBinding.get(svgCacheKey); } catch (e) {}
        }
        if (prebuiltSvg) {
          return new Response(prebuiltSvg, {
            headers: {
              ...CORS_HEADERS,
              "Content-Type": "image/svg+xml; charset=utf-8",
              "Cache-Control": "public, max-age=3600"
            }
          });
        }
      }

      // Fast path for bento_image: don't waste 10s building SVG here when wsrv.nl builds it in Frankfurt!
      if (mode === "bento_image") {
        // No metadata checks here (each one parses a big JSON and could blow the
        // free plan's 10 ms CPU limit). bento_svg gets the fallback list instead
        // and walks it itself if the newest match isn't parsed yet.
        const candParam = resolvedFrom?.candidates?.length > 1 ? `&cands=${resolvedFrom.candidates.slice(0, 3).join(",")}` : "";
        const hlParam = viewerAccountId ? `&highlight=${viewerAccountId}` : "";
        // "latest game" links: a new image link every 10 minutes, so a picture that was drawn
        // while the newest game wasn't downloadable yet can't stay cached for hours
        const freshParam = resolvedFrom ? `&b=${Math.floor(Date.now() / 120000)}` : "";
        const svgUrl = `${url.origin}/?type=bento_svg&match_id=${resolvedMatchId}${hlParam}${candParam}${layoutParam}&v=${CONFIG.CACHE_VERSION}${freshParam}`;
        // &fmt=webp|jpg|png and &dpr=1|2|3 let you A/B test what Discord shows best.
        const fmtRaw = (url.searchParams.get("fmt") || "jpg").toLowerCase();
        const fmt = ["webp", "jpg", "png"].includes(fmtRaw) ? fmtRaw : "jpg";
        const dpr = Math.min(3, Math.max(1, parseInt(url.searchParams.get("dpr") || "2", 10) || 2));
        // wide renders at 1800*dpr px (3600 by default) in one pass - 4800 px hit the
        // image service's 10 s render limit.
        const wsrvPngUrl = layout === "wide"
          ? `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=${1200 * dpr}&dpr=1&output=${fmt}${fmt === "png" ? "" : "&q=86"}`
          : `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=1200&dpr=${dpr}&output=${fmt}${fmt === "png" ? "" : "&q=86"}`;

        // NOTE: no HTML/OpenGraph page for Discordbot any more. Discord's embed
        // image proxy ALSO identifies as Discordbot, so it was being handed an
        // HTML page instead of a picture -> "Image failed to load".
        // For browsers and Embed Image proxies (media.discordapp.net), redirect in <200ms with public cache header
        return new Response(null, {
          status: 302,
          headers: {
            ...CORS_HEADERS,
            "Location": wsrvPngUrl,
            "Cache-Control": resolvedFrom ? "no-store" : "public, max-age=60"
          }
        });
      }

      const skipAccolades = false; // the image shows Valve's awards too
      let result = null;
      const candsParam = (url.searchParams.get("cands") || "").split(",").filter(x => /^\d+$/.test(x));
      const askedMatchId = resolvedMatchId;
      // Images never fall back to an older game any more: the asked-for game is drawn in full, or as a
      // "still processing" picture of that same game (below). JSON answers keep the old fallback.
      const candidatesToTry = mode === "bento_svg" ? [resolvedMatchId]
        : resolvedFrom?.candidates?.length ? resolvedFrom.candidates
        : candsParam.length ? [...new Set([resolvedMatchId, ...candsParam])] : [resolvedMatchId];
      for (const candId of candidatesToTry) {
        const attempt = await buildMatchScoreboard(candId, env, ctx, skipAccolades);
        if (!attempt.error) {
          resolvedMatchId = candId;
          result = attempt;
          break;
        }
        result = attempt;
      }

      if (resolvedFrom) {
        resolvedFrom.match_id_used = resolvedMatchId;
        result.resolved_from = resolvedFrom;
      }
      if (result.error) {
        if (mode === "bento_svg") {
          const pid = viewerAccountId || resolvedFrom?.account_id || null;
          if (pid && SQUAD_MAP[pid]) {
            try {
              const [hres, pidx] = await Promise.all([
                getEndpointData(`history:${pid}`, historyUrl(pid), CONFIG.TTL.HISTORY, env, ctx, false, null, { staleOk: true }).catch(() => ({})),
                updateBadgeIndex(env, ctx, -1).catch(() => null)
              ]);
              const entry = withFreshSquadGames(extractMatchList(hres?.data), pid, pidx).find(x => String(x.match_id) === String(resolvedMatchId));
              if (entry) return new Response(await buildPendingGameSvg(pid, entry, env, ctx), { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=60" } });
            } catch (e) {}
          }
          return new Response(errorCardSvg(`Couldn't load this match yet (${result.error}). New games can take a few minutes to appear - try again shortly.`, resolvedMatchId), { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store" } });
        }
        return new Response(JSON.stringify(result), { status: 502, headers: RESPONSE_HEADERS });
      }

      if (viewerAccountId) {
        const viewerEntry = result.scoreboard.find(p => p.account_id === viewerAccountId) || null;
        result.viewer = viewerEntry;
        result.viewer_note = viewerEntry ? null : `Account ${viewerAccountId} wasn't found in this match's roster.`;
      }

      const viewer = result.viewer;
      if (viewer) {
        result.embed_title = `${viewer.label} ${viewer.outcome_label === "Won" ? "won" : viewer.outcome_label === "Lost" ? "lost" : "played"} as ${viewer.hero}`;
        result.embed_description = [
          `${viewer.kda_line} KDA · ${viewer.net_worth.toLocaleString()} souls · Rating ${Number(viewer.rating ?? viewer.performance_score).toFixed(1)}${viewer.is_official_mvp ? " · 🏆 Official MVP" : ""}`,
          viewer.accolades_count > 0 ? viewer.accolades_text : null,
          viewer.items_build_text,
          viewer.nemesis_text,
          `Duration: ${result.match_duration_formatted}`
        ].filter(Boolean).join("\n");
        result.embed_color_int = viewer.won === true ? 3908957 : viewer.won === false ? 10038562 : 9807270;
        result.embed_thumbnail_url = evenThumb(viewer.hero_icon);
      } else {
        result.embed_title = `${result.winning_team_label} won in ${result.match_duration_formatted}`;
        result.embed_description = result.podium_text;
        result.embed_color_int = 9807270;
        result.embed_thumbnail_url = evenThumb(result.official_mvp?.hero_icon ?? result.mvp?.hero_icon ?? null);
      }

      const hlParam = viewerAccountId ? `&highlight=${viewerAccountId}` : "";
      const svgUrl = `${url.origin}/?type=bento_svg&match_id=${resolvedMatchId}${hlParam}${layoutParam}&v=${CONFIG.CACHE_VERSION}`;
      result.bento_svg_url = svgUrl;
      result.bento_image_url = layout === "wide" ? `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=2400&dpr=1&output=jpg&q=86` : `https://wsrv.nl/?url=${encodeURIComponent(svgUrl)}&w=1200&dpr=2&output=jpg&q=86`;

      if (mode === "badge_unlocks") {
        const idx = await medalIndex(env, ctx);
        const nick = viewerAccountId ? (SQUAD_MAP[viewerAccountId] || viewerAccountId) : null;
        const imageUrl = `${url.origin}/?type=bento_image&match_id=${resolvedMatchId}${nick ? `&player=${encodeURIComponent(nick)}` : ""}`;
        return new Response(JSON.stringify(buildBadgeUnlockMessage(result, viewerAccountId, idx, imageUrl)), { headers: RESPONSE_HEADERS });
      }
      { const fullSvg = svgUrl.replace(/&layout=\w+/, "").replace("&v=", "&layout=full&v="); result.bento_full_image_url = `https://wsrv.nl/?url=${encodeURIComponent(fullSvg)}&w=1200&dpr=2&output=jpg&q=86`; }

      if (mode === "bento_svg") {
        let svg;
        try {
          result._theme = theme;
          svg = await buildBentoMatchSvg(result, viewer, env, ctx, 28, passNum, layout);
        } catch (e) {
          // Show the reason in Discord instead of a broken-image icon.
          return new Response(errorCardSvg(`Image build failed: ${e.message}`, resolvedMatchId), { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store" } });
        }
        if (skippedDueToBudgetThisTurn > 0 && passNum < 4) {
          const nextPassUrl = `${svgUrl}&pass=${passNum + 1}&t=${Date.now()}`;
          return new Response(null, {
            status: 302,
            headers: {
              ...CORS_HEADERS,
              "Location": nextPassUrl,
              "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"
            }
          });
        }
        // the asked-for game wasn't downloadable yet and an older one was drawn instead:
        // cache that only briefly, so the real game shows up as soon as it's ready
        const fellBack = String(askedMatchId) !== String(resolvedMatchId);
        if (skippedDueToBudgetThisTurn === 0 && !fellBack) {
          memoryCache.set(svgCacheKey, svg);

        }
        return new Response(svg, {
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": fellBack ? "public, max-age=120" : "public, max-age=3600, s-maxage=3600"
          }
        });
      }

      return new Response(JSON.stringify(result), { headers: RESPONSE_HEADERS });
    }

    // FIX: hero is now looked up by NAME ONLY, case/space/hyphen-insensitive.
    // `hero_name` is the primary param. `hero_id` is still accepted for any
    // existing BotGhost setups that pass it, but it's ALSO resolved as a
    // name (not a numeric ID) - e.g. `hero_id=Warden` or `hero_id=warden`
    // both work, matching how someone naturally fills in a text/select
    // field. A bare number is no longer required or expected from either
    // param.
    if (mode === "synergy_lookup") {
      const playerId = url.searchParams.get("player_id");
      const heroNameRaw = url.searchParams.get("hero_name") ?? url.searchParams.get("hero_id");
      const heroId = heroNameRaw !== null ? (HERO_NAME_TO_ID[normalizeHeroName(heroNameRaw.trim())] ?? null) : null;

      if (!playerId || !SQUAD_MAP[playerId]) {
        return new Response(JSON.stringify({ error: "Missing or unrecognized player_id. Must be one of the squad's account IDs." }), { status: 400, headers: RESPONSE_HEADERS });
      }
      if (heroId === null) {
        return new Response(JSON.stringify({ error: "Missing or unrecognized hero name. Pass it as hero_name (or hero_id) - any case, with or without spaces/hyphens, e.g. 'Warden', 'warden', 'grey talon', 'grey-talon', 'greytalon' all work." }), { status: 400, headers: RESPONSE_HEADERS });
      }

      const topSynergies = await findTopSynergiesForPlayerHero(env, ctx, playerId, heroId);

      // NEW: pad to a fixed 10 slots so a BotGhost message referencing
      // top_synergies.0 through .9 by index never hits a missing array
      // element (which would render as the raw, unresolved
      // "{synergyapi.response.top_synergies.N.display_line}" placeholder
      // text in the actual Discord message). Missing/empty slots get a
      // friendly explanatory line instead, and the very first slot carries
      // it when there's no data at all so the message never posts blank.
      // NEW: the numbered emojis (1️⃣-🔟) now live server-side, one per
      // ranked row, instead of being hardcoded in the BotGhost message.
      // That was the reason empty/no-data rows still showed a numeral with
      // nothing after it - the template had no way to know a given index
      // was empty. Now rank_emoji is only ever set on rows that actually
      // have a synergy result; every padding row (including the
      // no-data-at-all message row) gets an empty rank_emoji, so nothing
      // renders next to it.
      const NUMBER_EMOJIS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];

      const NO_DATA_LINE = `No matches yet with 5+ shared games alongside another squad member on ${HERO_DICTIONARY[heroId]} - queue up together a bit more and this will fill in.`;
      const hasSynergies = topSynergies.length > 0;
      const paddedSynergies = Array.from({ length: 10 }, (_, i) => {
        if (topSynergies[i]) {
          const entry = topSynergies[i];
          return {
            ...entry,
            rank_emoji: NUMBER_EMOJIS[i],
            // NEW: number + display_line combined, ready to drop straight
            // into a message with zero BotGhost-side formatting.
            numbered_line: `${NUMBER_EMOJIS[i]} ${entry.display_line}`
          };
        }
        // First empty slot when there's zero real data gets the friendly
        // message (no leading number, since it isn't a ranked result);
        // every other empty slot (or overflow past real data when there
        // IS at least one entry) is just a fully blank line - no number,
        // no text.
        const isFirstAndEmpty = i === 0 && !hasSynergies;
        return {
          partner_nickname: null, partner_mention: null, partner_hero: null,
          partner_hero_id: null, partner_hero_emoji: null,
          your_hero: null, your_hero_id: null, your_hero_emoji: null,
          games: null, wins: null, win_rate: null,
          rank_emoji: "",
          display_line: isFirstAndEmpty ? NO_DATA_LINE : "",
          numbered_line: isFirstAndEmpty ? NO_DATA_LINE : ""
        };
      });

      return new Response(JSON.stringify({
        player_id: playerId,
        nickname: SQUAD_MAP[playerId],
        hero_id: heroId,
        hero_name: HERO_DICTIONARY[heroId],
        hero_emoji: heroEmojiTag(heroId), // NEW: so the header line doesn't need to borrow top_synergies.0's emoji
                                         has_synergies: hasSynergies, // NEW: true if there's at least one 5+ game pairing
                                         no_synergies_message: hasSynergies ? null : NO_DATA_LINE, // NEW: same message, for anyone who'd rather gate the whole block with an IF instead of relying on the padded row
                                         top_synergies: paddedSynergies, // always exactly 10 entries now - safe to reference .0 through .9 unconditionally
                                         top_synergies_raw: topSynergies // NEW: the real, unpadded list if you want its true length anywhere
      }), { headers: RESPONSE_HEADERS });
    }

    if ((mode === "player" || mode === "full") && !accountId) {
      return new Response(JSON.stringify({ error: "Missing account_id" }), { status: 400, headers: RESPONSE_HEADERS });
    }

    // FIX: accountId was previously passed straight into the upstream API URL
    // with no validation at all (`.../players/${accountId}/card`). Any junk
    // typed into a BotGhost variable would get forwarded verbatim. Steam64/
    // Deadlock account ids are numeric, so reject anything else up front
    // instead of spending a request round-trip on it.
    if (accountId && !/^\d+$/.test(accountId)) {
      return new Response(JSON.stringify({ error: "Invalid account_id" }), { status: 400, headers: RESPONSE_HEADERS });
    }

    // FIX: an unrecognized `type` used to silently fall through and return an
    // almost-empty 200 response. Now it's a clear 400 instead of a payload
    // that looks successful but has nothing useful in it.
    if (!["leaderboard", "player", "full"].includes(mode)) {
      return new Response(JSON.stringify({ error: `Invalid type "${mode}". Expected leaderboard, player, full, health, synergy_lookup, match_scoreboard, bento_image, match_page, best_game, best_game_scan, badge_lab, badge_unlocks, badge_archive, badge_image, week_image, game_posts, weekly_report, history_page, history_image, freshness, player_card or leaderboard_image.`, worker_version: CONFIG.CACHE_VERSION }), { status: 400, headers: RESPONSE_HEADERS });
    }

    try {
      const payload = {};

      if (accountId) {
        payload.account_id = String(accountId);
        payload.squad = {
          nickname: SQUAD_MAP[String(accountId)] || "Guest Fighter",
          is_member: SQUAD_MAP[String(accountId)] !== undefined,
          photo_url: SQUAD_PHOTOS[String(accountId)] || DEFAULT_PHOTO_URL
        };
      }

      // Read pre-compiled static leaderboards
      if (mode === "leaderboard" || mode === "full") {
        if (fetchLbRank) payload.leaderboard = await getCachedLeaderboard('rank', env, ctx);
        if (fetchLbStats) payload.stats_leaderboard = await getCachedLeaderboard('stats', env, ctx);
        if (fetchLbCommends) payload.commends_leaderboard = await getCachedLeaderboard('commends', env, ctx);
        if (fetchLbPeak) payload.peak_leaderboard = await getCachedLeaderboard('peak', env, ctx); // NEW
        if (fetchLbMovement) payload.movement_leaderboard = await getCachedLeaderboard('movement', env, ctx); // NEW
        if (fetchLbWeeklyStats) payload.weekly_stats_leaderboard = await getCachedLeaderboard('weekly_stats', env, ctx); // NEW
        if (fetchLbWeeklyRecap) {
          payload.weekly_recap_leaderboard = await getCachedLeaderboard('weekly_recap', env, ctx); // exact Friday-checkpoint diff
          payload.weekly_awards = computeWeeklyAwards(payload.weekly_recap_leaderboard); // NEW: fun per-category winners, each sorted independently
        }
        if (fetchLbSquadCarry) payload.squad_carry_leaderboard = await getCachedLeaderboard('squad_carry', env, ctx); // NEW: who carried shared squad games this week
        if (fetchLbKillRecord) payload.kill_record_leaderboard = await getCachedLeaderboard('kill_record', env, ctx); // NEW: true all-time highest kills in any single match
        if (fetchLbAssistRecord) payload.assist_record_leaderboard = await getCachedLeaderboard('assist_record', env, ctx); // NEW: true all-time highest assists in any single match
        if (fetchLbBadges) payload.badges_leaderboard = await getCachedLeaderboard('badges', env, ctx); // NEW: achievement/badge counts
        if (fetchLbBadgeDirectory) payload.badge_directory = await getCachedLeaderboard('badge_directory', env, ctx); // NEW: organized by badge, who's earned each one
        if (fetchLbLineup) payload.lineup_leaderboard = await getCachedLeaderboard('lineup', env, ctx); // NEW: best 3/4/5/6-stack combos
        if (fetchLbSynergy) payload.synergy_leaderboard = await getCachedLeaderboard('synergy', env, ctx); // NEW: best hero-pairing combos
        if (fetchLbWeeklyMoments) payload.weekly_moments = await getCachedLeaderboard('weekly_moments', env, ctx); // NEW: Bloodbath/Marathon/Speedrun/One Trick/Explorer/Power Duo
      }

      if (fetchLbWeeklyRecap) payload.weekly_message = buildWeeklyMessage(payload);

      // Read static player metadata from Memory/KV
      if (mode === "player" || mode === "full") {
        let historyRes = { data: null, error: "Skipped" };
        let mateStatsRes = { data: null, error: "Skipped" };
        let lifetimeRes = { totals: null, error: "Skipped" }; // /players/hero-stats (replaces removed /account-stats)
        let rankRes = { data: null, error: "Skipped" };
        let rankHistoryRaw = null;
        let seasonPeakRaw = null;
        let personalRecordsRaw = null;
        let weeklyEntry = null;
        let badgesRaw = null;

        const tasks = [];

        if (fetchHistory || fetchEligibility || fetchBadges || fetchStats) {
          tasks.push(freshHistory(accountId, env, ctx).then(r => historyRes = r));
        }
        if (fetchStats || fetchCard || fetchWeakness || fetchEligibility) {
          tasks.push(getAccountLifetimeTotals(accountId, env, ctx).then(r => lifetimeRes = r));
        }
        if (fetchMates) tasks.push(getEndpointData(`mates:v2:${accountId}`, matesUrl(accountId), CONFIG.TTL.MATES, env, ctx, false, slimMateStats).then(r => mateStatsRes = r));
        if (fetchRank || fetchCard) tasks.push(getRankRaw(accountId, env, ctx).then(r => rankRes = r));
        if (fetchWeakness && SQUAD_MAP[accountId]) {
          tasks.push(getCachedLeaderboard('weekly_recap', env, ctx).then(board => { weeklyEntry = (board || []).find(m => m.account_id === accountId) || null; }).catch(() => {}));
        }
        // Plain KV reads (cron-maintained, never live-fetched here).
        const kvBinding = env.DEADLOCK_KV || env.KV;
        if (fetchRankHistory && kvBinding) tasks.push(kvBinding.get(`rank_history:${accountId}`).then(raw => { const h = raw ? JSON.parse(raw) : []; rankHistoryRaw = Array.isArray(h) ? h.filter(realRankSnap) : h; }).catch(() => { rankHistoryRaw = []; }));
        if (fetchSeasonPeak && kvBinding) tasks.push(kvBinding.get(`season_peak:${accountId}`).then(raw => { seasonPeakRaw = raw ? JSON.parse(raw) : null; }).catch(() => { seasonPeakRaw = null; }));
        if (fetchPersonalRecords && kvBinding) tasks.push(kvBinding.get(`personal_records_history:v2:${accountId}`).then(raw => { personalRecordsRaw = raw ? JSON.parse(raw) : []; }).catch(() => { personalRecordsRaw = []; }));

        await Promise.all(tasks);
        // add squad games the badge scan has seen but the stored history hasn't caught up on yet
        if (SQUAD_MAP[accountId] && historyRes?.data) {
          try {
            const fidx = await updateBadgeIndex(env, ctx, -1);
            const merged = withFreshSquadGames(extractMatchList(historyRes.data), accountId, fidx);
            if (merged.length !== extractMatchList(historyRes.data).length) historyRes = { ...historyRes, data: merged };
          } catch (e) {}
        }

        const lifetime = lifetimeRes.totals;
        if (fetchStats) {
          // Same field names as before; healing/commends are null because the
          // API no longer exposes them. Scope: Normal mode, ranked + unranked.
          const { heroes, ...totals } = lifetime ?? emptyAccountTotals();
          payload.account_stats = {
            ...totals,
            records: computeMatchRecords(counted(historyRes.data, await offGames(env))),
            top_heroes: heroes.slice(0, 5).map(h => ({ ...h, hero_emoji: heroEmojiTag(h.hero_id), win_rate: h.matches ? Math.round((h.wins / h.matches) * 100) : 0 })),
            scope: "Normal mode, ranked + unranked (no Street Brawl / bots)",
            error_code: lifetimeRes.error
          };
        }

              // NEW: normalized seasonal rank block, independent of player_card so
              // BotGhost can pull it even if `include` doesn't ask for "card".
              let normalizedRank = null;
              if (fetchRank || fetchCard) {
                normalizedRank = normalizeRankData(rankRes.data, null);
                if (fetchRank) {
                  payload.player_rank = {
                    ranked_rank: normalizedRank.ranked_rank,
                    ranked_subrank: normalizedRank.ranked_subrank,
                    rank_points: normalizedRank.rank_points,
                    rank_name: normalizedRank.rank_name,
                    rank_image: rankImageUrl(accountId),
                    rank_image_wiki: normalizedRank.rank_image,
                    season: normalizedRank.season,
                    calibrated: normalizedRank.calibrated,
                    calibration_status: normalizedRank.calibration_status,
                    leaderboard_rank: normalizedRank.leaderboard_rank,
                    last_match_delta: normalizedRank.last_match_delta, // points actually applied by the most recent ranked match
                    last_match_desired_delta: normalizedRank.last_match_desired_delta, // before demotion protection
                    last_ranked_match_id: normalizedRank.last_ranked_match_id,
                    last_ranked_match_time: normalizedRank.last_ranked_match_time,
                    win_streak: normalizedRank.win_streak,
                    win_streak_before_last_match: normalizedRank.win_streak_before_last_match, // NEW: for verification/debugging
                    used_demotion_protection: normalizedRank.used_demotion_protection,
                    points_into_subrank: normalizedRank.points_into_subrank, // NEW: e.g. 125 pts into current subrank
                    points_to_next_subrank: normalizedRank.points_to_next_subrank, // NEW: e.g. 875 pts to rank up
                    next_subrank_cost: normalizedRank.next_subrank_cost, // NEW: 1000 normally, 2000 crossing into a new rank
                    is_percentile_tier: normalizedRank.is_percentile_tier, // NEW: true for Eternus - progress-to-next isn't meaningful there
                    progress_pct: normalizedRank.progress_pct, // NEW: e.g. 37
                    progress_bar: normalizedRank.progress_bar, // NEW: e.g. "▰▰▰▱▱▱▱▱▱▱"
                    source: normalizedRank.source, // "rank_endpoint" or "card_endpoint_fallback" - check this if numbers look off
                    raw: normalizedRank.raw,       // full raw /rank payload for verifying field names once live
                    error_code: rankRes.error
                  };
                }
              }

              // NEW: rank movement history + trend arrow, opt-in via include=rank_history
              if (fetchRankHistory) {
                const history = rankHistoryRaw || [];
                payload.rank_history = {
                  entries: history.slice(-20), // most recent 20 changes, oldest first
                  trend: computeRankTrend(history),
                  total_snapshots: history.length
                };
              }

              // NEW: highest rank reached this season, opt-in via include=season_peak
              if (fetchSeasonPeak) {
                payload.season_peak = seasonPeakRaw; // null if the cron hasn't recorded one yet for this player
              }

              // NEW: personal record change history + trend, opt-in via include=personal_records
              if (fetchPersonalRecords) {
                const history = personalRecordsRaw || [];
                payload.personal_records = {
                  entries: history.slice(-20), // most recent 20 changes, oldest first
                  trend: computePersonalRecordTrend(history), // { changed, broken_records, emoji, text }
                  total_snapshots: history.length
                };
              }

              // NEW: personal weakness spotlight - this week's rate vs own lifetime
              // norm, opt-in via include=weakness. Needs both lifetime account
              // stats and a completed weekly checkpoint diff, so it stays not-ready
              // until the same 2-Friday timeline as the rest of the weekly system.
              if (fetchWeakness) {
                payload.weakness_spotlight = computeWeaknessSpotlight(lifetime, weeklyEntry);
              }

              // Badges 2.0 (include=badges). Same field names the BotGhost player view
              // already uses, now filled from the 72-badge index instead of the old 34 badges.
              if (fetchBadges) {
                const idx = await medalIndex(env, ctx);
                const v2 = buildBadgeArchivePlayer(idx, String(accountId));
                const name = SQUAD_MAP[String(accountId)] || "Player";
                payload.badges = {
                  ...v2,
                  total_badges: BADGES_V2.length,
                  earned_text: TIER_ORDER.map(t => v2.owned_by_tier[t] !== "—" ? `${BADGE_TIERS[t].emoji} ${v2.owned_by_tier[t]}` : null).filter(Boolean).join("\n") || "None yet",
                  embed_title: `🏆 ${name} — Achievements`,
                  embed_summary: `**${v2.badge_count} / ${BADGES_V2.length}** unlocked\n${v2.tier_counts_line}`,
                  embed_flex_value: v2.top_flexes,
                  embed_latest_value: v2.latest_unlock,
                  embed_chase_value: v2.next_goals,
                  embed_footer: "Badges 2.0 · Fairfax Industries · Street Brawl excluded",
                  message: [`### 🏆 ${name} — Achievements`, `**${v2.badge_count}/${BADGES_V2.length}** unlocked · ${v2.tier_counts_line}`, "",
                    "**🔥 TOP FLEXES**", v2.top_flexes, "", "**⭐ LATEST UNLOCK**", v2.latest_unlock, "", "**🎯 NEXT GOALS**", v2.next_goals].join("\n")
                };
              }

              // NEW: best-effort Ranked-mode unlock progress, opt-in via include=eligibility
              if (fetchEligibility) {
                payload.ranked_eligibility = computeRankedEligibility(historyRes.data, await nsMatchLevel(env, ctx, extractMatchList(historyRes.data)).catch(() => null));

                payload.ranked_eligibility.likely_eligible_unconfirmed_heroes = [];   // kept for old templates
                payload.ranked_eligibility.likely_eligible_note = null;

                // Cross-check: Normal ranked+unranked games in match-history vs
                // the games hero-stats has parsed data for. hero-stats only
                // counts matches whose replay metadata was ingested, so a small
                // positive gap = matches without parsed stats, not missing games.
                const historyNormal = extractMatchList(historyRes.data).filter(m => !isStreetBrawlMatch(m) && (m.match_mode === 1 || m.match_mode === 4)).length;
                const parsedGames = lifetime?.matches_played ?? null;
                const gap = parsedGames != null ? historyNormal - parsedGames : null;
                payload.history_completeness = {
                  matches_seen_by_bot: payload.ranked_eligibility.matches_seen,
                  normal_matches_in_history: historyNormal,
                  matches_with_parsed_stats: parsedGames,
                  matches_without_parsed_stats: gap != null ? Math.max(0, gap) : null,
                  // kept for old templates:
                  matches_played_lifetime: parsedGames,
                  missing_matches: gap != null && gap < 0 ? -gap : 0,
                  surplus_matches: gap != null && gap > 0 ? gap : 0,
                  is_complete: gap === null ? null : gap <= 0,
                  note: gap === null
                    ? "hero-stats didn't respond, so this can't be checked right now."
                    : gap > 0
                      ? `${gap} normal match(es) in history have no parsed stats yet (replay not ingested). Totals in account_stats exclude them.`
                      : "Every normal match in history has parsed stats."
                };
              }

              if (fetchCard) {
                // /card was removed upstream. The card is now built from the
                // rank endpoint + hero-stats (featured hero = most played).
                const top = lifetime?.heroes?.[0] ?? null;
                const featuredHeroId = top?.hero_id ?? null;
                payload.player_card = {
                  account_id: Number(accountId),
                  ranked_rank: normalizedRank?.ranked_rank ?? 0,
                  ranked_subrank: normalizedRank?.ranked_subrank ?? 0,
                  rank_points: normalizedRank?.rank_points ?? null,
                  rank_name: normalizedRank?.rank_name ?? "Obscurus",
                  rank_image: rankImageUrl(accountId),
                  rank_image_wiki: normalizedRank?.rank_image ?? null,
                  rank_source: normalizedRank?.source ?? null,
                  featured_hero: featuredHeroId ? (HERO_DICTIONARY[featuredHeroId] || `Unknown (${featuredHeroId})`) : null,
                  featured_hero_id: featuredHeroId,
                  featured_hero_emoji: featuredHeroId ? heroEmojiTag(featuredHeroId) : "",
                  featured_hero_won: featuredHeroId ? (heroArt(featuredHeroId, "won") || null) : null,
                  featured_hero_lost: featuredHeroId ? (heroArt(featuredHeroId, "lost") || null) : null,
                  featured_hero_card: featuredHeroId ? (heroArt(featuredHeroId, "card") || null) : null,
                  featured_hero_matches: top?.matches ?? 0,
                  featured_hero_kills: top?.kills ?? 0,
                  featured_hero_wins: top?.wins ?? 0,
                  error_code: rankRes.error || lifetimeRes.error || null
                };
              }

              if (fetchMates) {
                const mateStatsRaw = mateStatsRes.data || [];
                payload.mate_stats = {
                  summary: mateStatsRaw
                  .filter(mate => SQUAD_MAP[String(mate.mate_id)] !== undefined)
                  .map(mate => {
                    const wins = mate.wins || 0;
                    const matchesPlayed = mate.matches_played || 0;
                    const winRate = matchesPlayed > 0 ? ((wins / matchesPlayed) * 100).toFixed(2) : "0.00";
                    return {
                      mate_id: mate.mate_id, mate_name: SQUAD_MAP[String(mate.mate_id)],
                       wins, matches_played: matchesPlayed, losses: matchesPlayed - wins, win_rate: `${winRate}%`
                    };
                  }),
                  raw_count: mateStatsRaw.length,
                  error_code: mateStatsRes.error
                };
              }

              if (fetchHistory) {
                const matches = extractMatchList(historyRes.data);
                if (!matches.length) {
                  payload.match_history = { has_matches: false, items: [], error_code: historyRes.error };
                } else {
                  const recentMatch = matches[0];

                  // NEW: last 5 games, each with FULL match detail (hero, K/D/A,
                  // outcome, net worth, duration, ranked flag) via the shared
                  // summarizeMatch() helper - not just win/loss. Zero extra API
                  // calls, since `matches` already has everything needed. This is
                  // what powers a "click a button to switch which of your last 5
                  // games is shown" UI: all 5 full datasets are already in this
                  // one response, so a button just needs to swap which
                  // last_5_detailed.N fields the message displays.
                  const last5Full = matches.slice(0, 5).map(m => summarizeMatch(m, accountId, url.origin));
                  const last5WinCount = last5Full.filter(m => m.won).length;
                  const last5Emoji = last5Full.map(m => m.won ? "🟢" : "🔴").join(" ");
                  const last5Letters = last5Full.map(m => m.won ? "W" : "L").join(" ");

                  // FIX: the previous version of this guessed at
                  // /v1/matches/${match_id} with no success - it was hitting the
                  // wrong path entirely. The real endpoint, confirmed from the
                  // Deadlock API project's own documentation (its endpoint list
                  // explicitly names "/matches/{id}/metadata - Detailed match
                  // information"), is /v1/matches/${match_id}/metadata. This is
                  // the same detailed-match data source tracklock/statlocker/
                  // deadlocklabs use for their item builds and per-match stats.
                  // CONFIRMED (Aug 2026 live payload): endpoint path, roster
                  // location (nested under match_info), and the items array shape
                  // are all verified against a real response. Each raw item entry
                  // is {game_time_s, item_id, upgrade_id, sold_time_s, flags,
                  // imbued_ability_id, upgrade_info} - critically, the SAME
                  // item_id can appear multiple times as its upgrade_id changes
                  // (Deadlock's item-tier upgrade system), so a naive list would
                  // show duplicates. This dedupes to the final build: one entry
                  // per item_id (its most recent state), excluding any item whose
                  // latest record shows it was sold with no later repurchase.
                  let matchItems = [];
                  let itemsError = null;
                  let rawMatchDetails = null;
                  if (fetchItems) {
                    try {
                      const itemsRes = await getEndpointData(
                        `matchdetails:${recentMatch.match_id}`,
                        `https://api.deadlock-api.com/v1/matches/${recentMatch.match_id}/metadata`,
                        CONFIG.TTL.HISTORY, env, ctx, false
                      );
                      if (itemsRes.error) {
                        itemsError = `/v1/matches/${recentMatch.match_id}/metadata returned an error: ${itemsRes.error}. This is the confirmed endpoint path, so an error here likely means the match isn't processed yet (replay parsing can lag behind match completion) rather than a wrong URL.`;
                      } else {
                        const rawPayload = unwrapPayload(itemsRes.data);
                        rawMatchDetails = rawPayload;
                        const matchInfo = pickField(rawPayload, ["match_info"]) || rawPayload; // FIX: roster is nested under match_info
                        const playersArr = pickField(matchInfo, ["players", "match_players", "player_info"]) || null;
                        const thisPlayer = Array.isArray(playersArr)
                        ? playersArr.find(p => String(p.account_id) === String(accountId))
                        : null;
                        const rawItems = Array.isArray(thisPlayer?.items) ? thisPlayer.items : null;

                        if (Array.isArray(rawItems)) {
                          const { map: itemAssetMap } = await getItemAssetsMap(env, ctx);
                          // NEW: uses the shared buildPlayerItemBuild() helper
                          // (see its comment near getItemAssetsMap) instead of
                          // this inline dedup logic - now shared with
                          // buildMatchScoreboard instead of duplicated.
                          matchItems = buildPlayerItemBuild(rawItems, itemAssetMap);
                        } else if (!Array.isArray(playersArr)) {
                          itemsError = "Match payload responded but no player roster array was found under match_info - the shape may have changed since this was last verified.";
                        } else if (!thisPlayer) {
                          itemsError = `This account (${accountId}) wasn't found in that match's roster - double check the match_id belongs to this player.`;
                        } else {
                          itemsError = "This player's roster entry has no items array - see raw_match_details to inspect the real shape.";
                        }
                      }
                    } catch (e) {
                      itemsError = `Item lookup failed: ${e.message}`;
                    }
                  }


                  payload.match_history = {
                    has_matches: true,
                    ...summarizeMatch(recentMatch, accountId, url.origin), // most-recent-match fields stay at the top level, unchanged shape for existing templates
                    last_5_results: last5Full.map(m => ({ match_id: m.match_id, hero: m.hero, hero_id: m.hero_id, won: m.won })), // kept lightweight, same shape as before, for anything already using it
                    last_5_detailed: last5Full, // NEW: full stats per game - last_5_detailed.0 through .4, most recent first
                    last_5_emoji: last5Emoji, // e.g. "🟢 🟢 🔴 🟢 🔴"
                    last_5_letters: last5Letters, // e.g. "W W L W L"
                    last_5_record: `${last5WinCount}W - ${last5Full.length - last5WinCount}L`, // e.g. "3W - 2L"
                    items: matchItems, // EXPERIMENTAL field NAMES (endpoint path is confirmed) - only populated when include=items
                    items_build_text: matchItems.length > 0 ? matchItems.map(i => i.item_name).join(", ") : "No item data", // NEW: ready-to-embed string, no loop needed in BotGhost
                    // NEW: emoji row for the build, one per purchased item, in
                    // purchase order. Leading "#" triggers Discord's markdown-
                    // header rendering, which displays emoji noticeably larger -
                    // confirmed by testing in an actual embed. Items without an
                    // ITEM_EMOJIS entry yet just contribute nothing (not a
                    // placeholder box), so the row degrades gracefully as you
                    // fill the table in over time rather than looking broken.
                    items_build_emoji_line: matchItems.some(i => i.item_emoji)
                    ? `# ${matchItems.map(i => i.item_emoji).filter(Boolean).join(" ")}`
                    : "",
                    items_missing_emoji_count: matchItems.filter(i => i.item_id != null && !i.item_emoji).length, // NEW: how many purchased items still need an ITEM_EMOJIS entry - handy while you're filling the table in
                    items_error: fetchItems ? itemsError : "Not requested - add include=items to try this",
                    raw_match_details: fetchItems ? rawMatchDetails : undefined, // full guessed-endpoint response, so you can see the real shape if items came back empty
                    error_code: null
                  };
                }
              }
      }

      return new Response(JSON.stringify(payload), { headers: RESPONSE_HEADERS });

    } catch (error) {
      return new Response(
        JSON.stringify({ error: "Worker Exception", message: error.message, stack: error.stack }),
                          { status: 500, headers: RESPONSE_HEADERS }
      );
    }
  }
};
// Every hero you can pick and every item you can buy, for Wavelength players looking for a hint.
async function buildWaveReference(env, ctx) {
  const art = await ensureOfficialHeroArt(env, ctx) || {};
  const heroes = Object.entries(art).filter(([, h]) => h.live && h.name).map(([id, h]) => ({ id: num(id), name: h.name, image: h.small || h.card, card: h.card, gloat: h.gloat || null, critical: h.critical || null, type: h.type }))
    .sort((a, b) => a.name.localeCompare(b.name));
  let items = [];
  try {
    const res = await getEndpointData("assets:shop:v2", `${API_BASE}/assets/items/by-type/upgrade`, CONFIG.TTL.ITEM_ASSETS, env, ctx, false,
      raw => { const all = (Array.isArray(raw) ? raw : []).filter(it => it.name && !it.disabled && !ITEM_STAND_INS.has(it.class_name)), shop = all.filter(it => it.shopable); return (shop.length >= 20 ? shop : all)
        .map(it => ({ name: itemDisplayName(it.name), image: it.shop_image_small_webp || it.shop_image_webp || it.image_webp || it.image || null, slot: normalizeItemSlot(it.item_slot_type), tier: normalizeItemTier(it.item_tier), cost: it.cost ?? null, active: !!it.is_active_item })); });
    items = (res.data || []).slice().sort((a, b) => (a.tier || 0) - (b.tier || 0) || String(a.slot).localeCompare(String(b.slot)) || a.name.localeCompare(b.name));
  } catch (e) {}
  return { heroes, items };
}


// ---- The item library and build builder: every shop item, what it does, what it costs,
// what it upgrades from and into, plus each hero's investment bonuses ("spikes").
// Items deadlock-api lists without text (new ones, like the Christmas items) get their description and stat
// names from the game's own English text file, as tracked on GitHub. Only read when such an item exists.
const ITEM_TEXT_URL = "https://raw.githubusercontent.com/SteamDatabase/GameTracking-Deadlock/master/game/citadel/resource/localization/citadel_christmas_items/citadel_christmas_items_english.txt";
async function gameItemText() {
  const key = "item_text:v1", hit = memoryCache.get(key);
  if (hit && Date.now() - hit.t < (hit.v ? 21600000 : 300000)) return hit.v;
  let v = null;
  try {
    const r = await siteTimeout(fetch(ITEM_TEXT_URL, { cf: { cacheTtl: 21600, cacheEverything: true } }), 5000, null);
    if (r?.ok) { v = {}; for (const m of (await r.text()).matchAll(/"([A-Za-z0-9_]+)"[ \t]+"((?:[^"\\]|\\.)*)"/g)) v[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\n/g, " "); }
  } catch (e) {}
  memoryCache.set(key, { t: Date.now(), v });
  return v;
}
// {g:citadel_inline_attribute:'FireRate'} -> Fire Rate, {s:MaxStacks} -> the item's own number
function gameTextToPlain(txt, vals) {
  return plainText(String(txt || "").replace(/\{g:[a-z_]+:'([A-Za-z]+)'\}/g, (_, w) => w.replace(/([a-z])([A-Z])/g, "$1 $2"))
    .replace(/\{s:([A-Za-z0-9_]+)\}/g, (_, k) => vals?.[k] ?? ""));
}
const plainText = h => String(h || "").replace(/<svg[\s\S]*?<\/svg>/gi, "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")
  .replace(/\{[^}]*\}/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").replace(/\s+([.,%])/g, "$1").trim();
function libItem(it) {
  const d = it.description, desc = [typeof d === "string" ? d : d?.desc, d?.active, d?.passive].filter(Boolean).map(plainText).filter(Boolean);
  const loc = (it.tooltip_sections || []).flatMap(s => (s.section_attributes || []).map(a => plainText(a.loc_string))).filter(Boolean);
  const stats = [];
  for (const [k, p] of Object.entries(it.properties || {})) {
    if (!p || !(p.tooltip_is_important || p.tooltip_is_elevated || p.tooltip_section === "innate")) continue;
    const v = p.value; if (v == null || v === "" || Number(v) === 0) continue;
    const label = plainText(p.label || "").replace(/^\W+|\W+$/g, ""); if (!label) continue;
    const num = Number(v), val = Number.isFinite(num) ? (num > 0 && p.tooltip_section === "innate" ? "+" : "") + (Math.round(num * 100) / 100) : String(v);
    const post = plainText(p.postfix || "");   // some values already carry their unit ("6m")
    stats.push([label, `${val}${post && val.endsWith(post) ? "" : post}`, p.tooltip_section === "innate" ? 1 : 0]);
    if (stats.length >= 7) break;
  }
  return { id: it.id, cls: it.class_name, name: itemDisplayName(it.name), image: it.shop_image_webp || it.image_webp || it.shop_image || it.image || null, slot: normalizeItemSlot(it.item_slot_type), tier: normalizeItemTier(it.item_tier),
    cost: it.cost ?? null, active: !!it.is_active_item, desc: (desc.length ? desc : loc).join(" ").slice(0, 700), stats,
    // the shop's upgrade links: component_items are what this item is built from
    // no text from the API: keep the raw numbers, so buildItemLibrary can name them from the game's file
    ...(/^upgrade_/.test(it.name || "") ? { raw: Object.fromEntries(Object.entries(it.properties || {}).filter(([, p]) => p && p.value != null && Number(p.value) !== 0 && String(p.value) !== "").map(([k, p]) => [k, [String(p.value), p.tooltip_section || "", p.label ? 1 : 0]])) } : {}),
    up: [...(Array.isArray(it.component_items) ? it.component_items : []), ...(Array.isArray(it.components) ? it.components : []), ...(Array.isArray(it.upgrades) ? it.upgrades : [])].map(u => typeof u === "string" ? u : u?.class_name || u?.name || u?.id).filter(Boolean),
    _keys: undefined };
}
async function buildItemLibrary(env, ctx) {
  const res = await getEndpointData("assets:shoplib:v6", `${API_BASE}/assets/items/by-type/upgrade`, CONFIG.TTL.ITEM_ASSETS, env, ctx, false, raw => {
    const all = (Array.isArray(raw) ? raw : []).filter(it => it.name && !it.disabled && it.shopable && !ITEM_STAND_INS.has(it.class_name));
    const items = all.map(libItem), byCls = Object.fromEntries(items.map(x => [x.cls, x])), byId = Object.fromEntries(items.map(x => [String(x.id), x])), byName = Object.fromEntries(items.map(x => [x.name, x]));
    // "upgrades" can point either way; sort each link by tier into "from" (components) and "into"
    for (const x of items) for (const ref of x.up) { const o = byCls[ref] || byId[String(ref)] || byName[ref]; if (!o || o === x) continue;
      const lo = (o.tier || 0) < (x.tier || 0) ? o : x, hi = lo === o ? x : o; (hi.from ||= []).includes(lo.id) || hi.from.push(lo.id); (lo.into ||= []).includes(hi.id) || lo.into.push(hi.id); }
    return items.map(({ up, cls, _keys, ...x }) => x.raw ? { ...x, cls } : x).sort((a, b) => (a.tier || 0) - (b.tier || 0) || String(a.slot).localeCompare(String(b.slot)) || a.name.localeCompare(b.name));
  });
  const art = await ensureOfficialHeroArt(env, ctx) || {};
  const heroes = Object.entries(art).filter(([, h]) => h.live && h.name).map(([id, h]) => ({ id: num(id), name: h.name, image: h.small || h.card, card: h.card, spikes: h.spikes || {} })).sort((a, b) => a.name.localeCompare(b.name));
  let items = res.data || [];
  if (items.some(x => x.raw)) {
    const txt = await gameItemText();
    items = items.map(({ raw, cls, ...x }) => {
      if (!raw || !txt) return x;
      const vals = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v[0]])), stats = [...x.stats];
      for (const [k, [v, section, named]] of Object.entries(raw)) {
        if (named || !section || !txt[`${k}_label`] || stats.length >= 7) continue;
        const pre = plainText(txt[`${k}_prefix`]), post = plainText(txt[`${k}_postfix`]);
        stats.push([plainText(txt[`${k}_label`]), `${/^-/.test(v) ? "" : pre}${v}${/[a-z%]$/i.test(v) ? "" : post}`, section === "innate" ? 1 : 0]);
      }
      return { ...x, desc: x.desc || gameTextToPlain(txt[`${cls}_desc`], vals).slice(0, 700), stats };
    });
  }
  return { items, heroes };
}
// ---- the Broker's Christmas gifts: which ones the squad took, and how those games went ----
// One request for all five; only games with at least one gift count. Forgiven games are neither won nor lost.
const BROKER_FROM = Date.UTC(2026, 11, 22) / 1000, BROKER_DAYS = 28;
async function buildBroker(env, ctx) {
  const key = "broker:v1", hit = memoryCache.get(key);
  if (hit && Date.now() - hit.t < 900000) return hit.v;
  const { map } = await getItemAssetsMap(env, ctx);
  // stand-ins: 4022609210 = "your item was stolen" (not a gift you took), 3644184391 = Six Geese after hatching
  const STOLEN = "4022609210", HATCHED = "3644184391", GEESE = "1708849286";
  const gift = id => { const a = map[id]; return a && /\/seasonal\/christmas\//.test(a.image || "") && id !== STOLEN && id !== HATCHED ? a : null; };
  const r = await siteTimeout(fetch(`${API_BASE}/matches/metadata?account_ids=${squadIds.join(",")}&only_filtered_players=true&include_player_items=true&include_info=true&include_player_info=true&game_mode=normal&min_unix_timestamp=${BROKER_FROM}&max_unix_timestamp=${BROKER_FROM + BROKER_DAYS * 86400}&limit=500`, { headers: API_HEADERS }), 9000, null);
  if (!r?.ok) { if (hit) return hit.v; throw new Error("deadlock-api didn't answer. Try again in a minute."); }
  const items = {}, players = Object.fromEntries(squadIds.map(id => [id, { name: SQUAD_MAP[id], games: 0, w: 0, l: 0, gifts: {} }])), seen = new Set();
  for (const m of await r.json()) for (const p of m.players || []) {
    const P = players[String(p.account_id)]; if (!P) continue;
    const ids = [...new Set((p.items || []).map(i => String(i.item_id) === HATCHED ? GEESE : String(i.item_id)))].filter(gift); if (!ids.length) continue;
    const o = p.player_match_outcome, w = o === "Win" ? 1 : 0, l = /^(Loss|Penalized)/.test(o || "") ? 1 : 0;
    seen.add(m.match_id); P.games++; P.w += w; P.l += l;
    for (const id of ids) {
      const a = gift(id), x = items[id] ||= { id, name: a.name, image: a.image, slot: a.slot, tier: a.tier, n: 0, w: 0, l: 0, who: {} };
      x.n++; x.w += w; x.l += l; x.who[P.name] = (x.who[P.name] || 0) + 1;
      const g = P.gifts[id] ||= { id, n: 0, w: 0, l: 0 }; g.n++; g.w += w; g.l += l;
    }
  }
  const all = new Map(Object.entries(map).filter(([id]) => gift(id)).map(([id, a]) => [a.name, { id: Number(id), name: a.name, image: a.image, slot: a.slot, tier: a.tier }]));
  const taken = Object.values(items).sort((a, b) => b.n - a.n || (b.w - b.l) - (a.w - a.l) || a.name.localeCompare(b.name)), names = new Set(taken.map(x => x.name));
  const v = { from: BROKER_FROM, games: seen.size, total: all.size, items: taken,
    players: Object.values(players).map(P => ({ ...P, gifts: Object.values(P.gifts).sort((a, b) => b.n - a.n || (b.w - b.l) - (a.w - a.l)) })),
    untried: [...all.values()].filter(x => !names.has(x.name)).sort((a, b) => (a.tier || 0) - (b.tier || 0) || a.name.localeCompare(b.name)) };
  memoryCache.set(key, { t: Date.now(), v });
  return v;
}

// ============================================================
// DISCORD: every part of the site as a bot picture, ready-made bot messages, and "Post to Discord"
// ============================================================
// New pictures (2400 x 1200 posters, same look and size as every other bot image):
//   ?type=vs_image&a=teacup&b=zes                    head to head: tale of the tape, together, rating duel
//   ?type=pulse_image                                squad pulse: hot and cold, milestones, medals within reach
//   ?type=records_image                              the record book: every squad record and who holds it
//   ?type=whose_image[&player=zes&match=123][&reveal=1]   Whose game? quiz card (a random game if none given)
//   ?type=almanac_image[&player=zes][&year=2026]     the year in review: the squad's, or one player's
//   (each has a _svg twin that returns the raw SVG)
// Ready-made messages for BotGhost slash commands (one API request, then use the fields in the reply):
//   ?type=discord_card&card=<card>&...  -> { title, description, image, image_2, url, color, color_hex, footer, answer, content }
//   cards: match (match=, player=), player (player=), week (player=, week=current), medals (player=), history (player=),
//          board (board=), weekly (week=current), vs (a=, b=), pulse, records, whose (player= and match= optional),
//          almanac (player= optional: the squad's year, or one player's; year= optional)
//   match without match= uses that player's newest squad game (or the squad's newest)
// From the site: POST ?type=discord_post {card, ...}  - signed-in squad members only; the bot posts it to the channel.
const SITE_ORIGIN = "https://fairfaxstats.com";
const DC_GOLD = "#C9A227", DC_BLUE = "#2B6FA8";
async function hxRowsFor(id, env, ctx, live = true) {
  const off = await offGames(env), key = `hxrows${live ? "" : "0"}:${id}:${off.key}`, hit = memoryCache.get(key);
  if (hit && Date.now() - hit.t < 60000) return hit.v;
  const h = await buildHistoryAll(id, env, ctx, live);
  const v = { heroes: h.heroes || {}, rows: (h.games || []).map(g => ({ id: g[0], start: g[1], hero: g[2], won: g[3], k: g[4], d: g[5], a: g[6], souls: g[7], dur: g[8], mode: g[9], rating: g[10], rp: g[11], mvp: g[12], badge: g[13] ?? null, ns: g[14] === 1, left: g[15] === 1, void: g[17] === 1, off: off.set.has(String(g[0])) })) };
  memoryCache.set(key, { t: Date.now(), v });
  return v;
}
function dcSummary(rows) {
  // a not-scored game is neither a win nor a loss: out of the win rate and the streaks, still a game played
  // regular matchmade games only: no Street Brawl (its per-game numbers aren't comparable), no custom lobbies
  const g = rows.filter(r => (r.mode === 0 || r.mode === 1) && !r.off), sc = g.filter(r => !r.ns), w = sc.filter(r => r.won).length, rated = g.filter(r => r.rating != null), sum = key => g.reduce((s, r) => s + (r[key] || 0), 0);
  let run = 0, best = 0; [...sc].sort((a, b) => a.start - b.start).forEach(r => { run = r.won ? run + 1 : 0; best = Math.max(best, run); });
  const n0 = Math.max(1, g.length), sl = g.filter(r => r.souls != null);
  return { games: g.length, wins: w, wr: sc.length ? w / sc.length : 0, rating: rated.length ? rated.reduce((s, r) => s + r.rating, 0) / rated.length : 0,
    best: rated.length ? Math.max(...rated.map(r => r.rating)) : 0, kda: (sum("k") + sum("a")) / Math.max(1, sum("d")), k: sum("k") / n0, d: sum("d") / n0, a: sum("a") / n0,
    souls: sl.reduce((s, r) => s + r.souls, 0) / Math.max(1, sl.length), hours: rows.filter(onRecord).reduce((s, r) => s + r.dur, 0) / 3600, mvp: g.filter(r => r.mvp === 1).length, streak: best,
    maxk: g.reduce((m, r) => Math.max(m, r.k), 0) };
}
function dcJoin(ra, rb) {
  const real = r => (r.mode === 0 || r.mode === 1) && !r.ns && !r.off;   // games Valve didn't score don't count either way, nor what teacup took off the books
  const byId = new Map(rb.filter(real).map(r => [r.id, r]));
  const pairs = ra.filter(r => real(r) && byId.has(r.id)).map(r => ({ a: r, b: byId.get(r.id) })).sort((x, y) => y.a.start - x.a.start);
  const same = pairs.filter(x => x.a.won === x.b.won), opp = pairs.filter(x => x.a.won !== x.b.won), duel = same.filter(x => x.a.rating != null && x.b.rating != null);
  return { same, opp, wins: same.filter(x => x.a.won).length, duelA: duel.filter(x => x.a.rating > x.b.rating).length, duelB: duel.filter(x => x.b.rating > x.a.rating).length, duelN: duel.length, oppA: opp.filter(x => x.a.won).length };
}
async function dcVsData(aId, bId, env, ctx) {
  const [ha, hb, rankLb, idx] = await Promise.all([hxRowsFor(aId, env, ctx), hxRowsFor(bId, env, ctx), getCachedLeaderboard("rank", env, ctx).catch(() => []), medalIndex(env, ctx).catch(() => null)]);
  const sa = dcSummary(ha.rows), sb = dcSummary(hb.rows), J = dcJoin(ha.rows, hb.rows);
  const rk = id => (Array.isArray(rankLb) ? rankLb : []).find(r => String(r.account_id) === String(id)) || {};
  const medals = id => BADGES_V2.filter(b => idx?.firsts?.[id]?.[b.id]).length;
  const rows = [
    ["Rank points", rk(aId).rank_points ?? 0, rk(bId).rank_points ?? 0, v => fmtNum(Math.round(v))],
    ["Win rate", sa.wr, sb.wr, v => `${Math.round(v * 100)}%`], ["Avg rating", sa.rating, sb.rating, v => `${v.toFixed(1)}%`],
    ["KDA", sa.kda, sb.kda, v => v.toFixed(2)], ["Kills a game", sa.k, sb.k, v => v.toFixed(1)], ["Deaths a game", sa.d, sb.d, v => v.toFixed(1), true],
    ["Assists a game", sa.a, sb.a, v => v.toFixed(1)], ["Souls a game", sa.souls, sb.souls, v => fmtNum(v)], ["Best rating ever", sa.best, sb.best, v => `${v.toFixed(1)}%`],
    ["Longest win streak", sa.streak, sb.streak, v => fmtNum(v)], ["MVPs", sa.mvp, sb.mvp, v => fmtNum(v)], ["Medals", medals(aId), medals(bId), v => fmtNum(v)]
  ].filter(r => r[1] || r[2]);
  let wa = 0, wb = 0;
  for (const [, va, vb, fmt, low] of rows) { if (fmt(va) === fmt(vb)) continue; if (low ? va < vb : va > vb) wa++; else wb++; }
  return { A: SQUAD_MAP[aId], B: SQUAD_MAP[bId], ra: rk(aId), rb: rk(bId), sa, sb, J, rows, wa, wb };
}
async function buildVsSvg(aId, bId, env, ctx) {
  const kit = posterKit(), { K, T, cut, sunburst, photo, SERIF, MONO } = kit;
  const v = await dcVsData(aId, bId, env, ctx);
  const imgs = await posterImages(env, { a: { url: SQUAD_PHOTOS[aId], w: 640 }, b: { url: SQUAD_PHOTOS[bId], w: 640 } });
  let s = kit.header("HEAD TO HEAD", `${v.A} vs ${v.B} · every game on record`, [posterDate(), `Tape ${v.wa}–${v.wb}`]);
  const side = (x, img, name, r, col, medals) => {
    const y = 206, w = 560, h = PH - 70 - y;
    return `<rect x="${x + 6}" y="${y + 8}" width="${w}" height="${h}" rx="14" fill="#3B2A1A" opacity="0.3"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${K.leather}"/>`
      + sunburst(x + 16, y + 16, w - 32, h - 230, col, 10) + photo(img, name, x + 16, y + 16, w - 32, h - 230, 10)
      + `<rect x="${x + 16}" y="${y + h - 214}" width="${w - 32}" height="4" fill="${col}"/>`
      + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="none" stroke="${col}" stroke-width="6"/>`
      + T(x + w / 2, y + h - 132, cut(name, 12), { anchor: "middle", font: SERIF, size: 76, fill: K.white })
      + T(x + w / 2, y + h - 78, cut(`${r.rank_name || "Unranked"}${r.rank_points ? ` · ${fmtNum(r.rank_points)} pts` : ""}`, 30), { anchor: "middle", size: 32, fill: K.brassLt })
      + T(x + w / 2, y + h - 34, `${medals} medals`, { anchor: "middle", size: 26, weight: "normal", fill: "#CDBB98" });
  };
  const mA = v.rows.find(r => r[0] === "Medals")?.[1] ?? 0, mB = v.rows.find(r => r[0] === "Medals")?.[2] ?? 0;
  s += side(PM, imgs.a, v.A, v.ra, DC_GOLD, mA) + side(PW - PM - 560, imgs.b, v.B, v.rb, DC_BLUE, mB);
  // the tape: value, label, tug-of-war bar, value
  const cx0 = PM + 560 + 46, cx1 = PW - PM - 560 - 46, cw = cx1 - cx0, mid = cx0 + cw / 2, rh = Math.min(58, (PH - 70 - 250 - 300) / Math.max(1, v.rows.length));
  let y = 236;
  s += T(mid, y, "TALE OF THE TAPE", { anchor: "middle", font: SERIF, size: 34, ls: 6 });
  y += 26;
  for (const [label, va, vb, fmt, low] of v.rows) {
    y += rh;
    const tot = va + vb, share = tot ? (low ? vb : va) / tot : 0.5, win = fmt(va) === fmt(vb) ? -1 : (low ? va < vb : va > vb) ? 0 : 1;
    const bx = cx0 + 150, bw = cw - 300, hiA = win !== 1, hiB = win !== 0;
    s += T(cx0 + 136, y + 4, fmt(va), { anchor: "end", size: hiA ? 40 : 34, fill: hiA ? "#8A6510" : K.faint })
      + T(cx1 - 136, y + 4, fmt(vb), { anchor: "start", size: hiB ? 40 : 34, fill: hiB ? "#1F5585" : K.faint })
      + T(mid, y - 14, label, { anchor: "middle", size: 22, fill: K.muted })
      + `<rect x="${bx}" y="${y - 4}" width="${bw}" height="14" rx="7" fill="${DC_BLUE}"/><rect x="${bx}" y="${y - 4}" width="${(bw * share).toFixed(1)}" height="14" rx="7" fill="${DC_GOLD}"/>`
      + `<rect x="${(bx + bw * share - 1.5).toFixed(1)}" y="${y - 6}" width="3" height="18" fill="${K.paper}"/>`;
  }
  // three boxes: together, rating duel, opposite sides
  const J = v.J, n2 = J.same.length, by = PH - 70 - 250, bwid = (cw - 40) / 3;
  const box = (i, title, big, sub, col) => { const x = cx0 + i * (bwid + 20);
    return `<rect x="${x}" y="${by}" width="${bwid}" height="250" rx="16" fill="${K.card}" stroke="${K.rule}" stroke-width="2"/><rect x="${x}" y="${by}" width="${bwid}" height="8" rx="4" fill="${col}"/>`
      + T(x + bwid / 2, by + 56, title, { anchor: "middle", size: 24, fill: K.muted, ls: 3 }) + T(x + bwid / 2, by + 150, big, { anchor: "middle", size: big.length > 7 ? 64 : 76, font: MONO })
      + T(x + bwid / 2, by + 206, sub, { anchor: "middle", size: 24, weight: "normal", fill: K.faint }); };
  s += box(0, "TOGETHER", n2 ? `${J.wins}–${n2 - J.wins}` : "—", n2 ? `${Math.round(100 * J.wins / n2)}% · ${n2} games` : "no games yet", K.win)
    + box(1, "RATING DUEL", J.duelN ? `${J.duelA}–${J.duelB}` : "—", "same game, higher rating", K.brass)
    + box(2, "OPPOSITE SIDES", J.opp.length ? `${J.oppA}–${J.opp.length - J.oppA}` : "—", "wins against each other", K.loss);
  return kit.finish(s);
}
// ---- the record book: the same records as /boards/book on the site (REC in site/more.js) ----
// Ranked and unranked games only. The same number twice belongs to whoever got there first.
async function dcRecords(env, ctx) {
  const hs = await Promise.all(squadIds.map(id => hxRowsFor(id, env, ctx).catch(() => null)));
  const P = squadIds.map((id, i) => hs[i] && ({ id, h: hs[i], g: hs[i].rows.filter(r => (r.mode === 0 || r.mode === 1) && !r.void && !r.off).sort((a, b) => a.start - b.start) })).filter(Boolean);
  const mm = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`, p1 = v => `${v.toFixed(1)}%`, night = s => Math.floor((s + LOCAL_TZ_OFFSET_S - 8 * 3600) / 86400);
  const one = f => g => { let b = null; for (const r of g) { const v = f(r); if (v != null && (!b || v > b.v)) b = { v, r }; } return b; };
  const run = want => g => { let c = 0, b = null; for (const r of g) { if (r.ns) continue; c = !!r.won === want ? c + 1 : 0; if (c && (!b || c > b.v)) b = { v: c, r }; } return b; };
  const DEF = [["Most kills", one(r => r.k), v => `${v}`], ["Most assists", one(r => r.a), v => `${v}`], ["Best rating", one(r => r.rating), p1], ["Most souls", one(r => r.souls), v => fmtNum(v)], ["Best deathless game", one(r => r.d === 0 ? r.k + r.a : null), v => `${v} K+A`],
    ["Longest winning run", run(true), v => `${v} wins`], ["Most games a night", g => { const m = new Map(); let b = null; for (const r of g) { const d = night(r.start), c = (m.get(d) || 0) + 1; m.set(d, c); if (!b || c > b.v) b = { v: c, r }; } return b; }, v => `${v}`], ["Longest game", one(r => r.dur), mm], ["Quickest win", one(r => r.won && !r.ns && r.rating != null && r.dur > 300 ? -r.dur : null), v => mm(-v)],
    ["Most deaths", one(r => r.d), v => `${v}`, 1], ["Lowest rating", one(r => r.rating != null && r.dur >= 900 ? -r.rating : null), v => p1(-v), 1], ["Longest losing run", run(false), v => `${v} losses`, 1]];
  return DEF.map(([title, best, txt, shame]) => {
    const l = P.map(p => { const b = best(p.g); return b && { ...b, p }; }).filter(Boolean).sort((a, b) => b.v - a.v || a.r.start - b.r.start); if (!l.length) return null;
    const top = l[0], x = top.p.h.heroes[top.r.hero] || [];
    return { title, shame: !!shame, txt: txt(top.v), who: l.filter(e => e.v === top.v).map(e => SQUAD_MAP[e.p.id]), id: top.p.id, hero: x[0] || heroName(top.r.hero), art: (shame ? x[3] : x[2]) || x[1] || null, at: top.r.start, k: top.r.k, d: top.r.d, a: top.r.a };
  }).filter(Boolean);
}
async function buildRecordsSvg(env, ctx) {
  const kit = posterKit(), { K, T, cut, avatar, SERIF } = kit, R = await dcRecords(env, ctx), want = {};
  for (const id of squadIds) want[`p${id}`] = { url: SQUAD_PHOTOS[id], w: 160 };
  R.forEach((x, i) => { if (x.art) want[`h${i}`] = { url: x.art, w: 300 }; });
  const imgs = await posterImages(env, want), top = 202, gap = 24, cw = (PW - 2 * PM - 3 * gap) / 4, ch = (PH - 66 - top - 2 * gap) / 3;
  let s = kit.header("THE RECORD BOOK", "Every squad record, and who holds it", [posterDate(), "Ranked and unranked games"]);
  R.slice(0, 12).forEach((x, i) => {
    const X = PM + (i % 4) * (cw + gap), Y = top + Math.floor(i / 4) * (ch + gap), aw = 176, tx = X + aw + 26, max = cw - aw - 44;
    const fs = Math.min(78, Math.floor(max / Math.max(2.2, x.txt.length * .56)));
    s += `<rect x="${X}" y="${Y}" width="${cw}" height="${ch}" rx="14" fill="${K.card}" stroke="${x.shame ? K.loss : K.rule}" stroke-width="${x.shame ? 3 : 2}"/>` + kit.bust(imgs[`h${i}`], X + 8, Y + 8, aw, ch - 16, 9)
      + T(tx, Y + 48, cut(x.title, 24), { size: 27, fill: K.muted }) + T(tx, Y + 132, x.txt, { font: SERIF, size: fs, fill: x.shame ? K.loss : K.ink })
      + avatar(imgs[`p${x.id}`], SQUAD_MAP[x.id], tx + 25, Y + ch - 74, 25, x.shame ? K.loss : K.brass) + T(tx + 62, Y + ch - 64, x.who.length > 2 ? `${x.who[0]} and ${x.who.length - 1} more` : x.who.join(" & "), { size: x.who.length > 1 ? 25 : 31 })
      + T(tx, Y + ch - 20, cut(`${x.hero}, ${recordDay(x.at)}`, 32), { size: 21, weight: "normal", fill: K.muted });
  });
  return kit.finish(s);
}
// ============================================================
// BUILDS: ours (saved on the site) and the ones the five made in the game itself
// ============================================================
//   GET  ?type=builds                      every saved build in short, newest first, plus the squad's in-game builds
//        &player=zes  &hero=Abrams         only theirs / only for that hero;  &bot=1: `list` always has 10 entries (BotGhost)
//   POST ?type=builds  {action:"save", build:{hero,name,desc,cats,ab}, id?}   signed in with Discord, or drop / like / copied
//   GET  ?type=build&id=abc123             one build in full; an id like g607348 is a build made in the game
//   GET  ?type=hero_kit&hero=6             a hero's four abilities and when each ability point comes
//   GET  ?type=build_image&id=…            the build as a picture (and _svg)
// Things from deadlock-api are kept in memory and in Cloudflare's edge cache only, so none of this writes to KV.
async function edgeJson(key, ttlS, make) {
  const hit = memoryCache.get(key); if (hit && Date.now() - hit.t < ttlS * 1000) return hit.v;
  const e = await edgeGet(key); if (e?.t && Date.now() - e.t < ttlS * 1000) { memoryCache.set(key, e); return e.v; }
  let v = null; try { v = await make(); } catch (err) { log("EDGEJSON", key, err.message); }
  if (v == null) return hit?.v ?? e?.v ?? null;                     // couldn't be read: the older copy is better than nothing
  const o = { t: Date.now(), v }; memoryCache.set(key, o); await edgePut(key, o); return v;
}
const apiJson = async path => { const r = await siteTimeout(fetch(`${API_BASE}${path}`, { headers: API_HEADERS }), 7000, null); if (!r?.ok) throw new Error(`HTTP ${r?.status || "timeout"} ${path}`); return r.json(); };
async function heroKit(heroId, env, ctx) {
  const id = num(heroId); if (!id) return null;
  return edgeJson(`hero_kit:v2:${id}`, 86400, async () => {
    const [hero, list] = await Promise.all([apiJson(`/assets/heroes/${id}`), apiJson(`/assets/items/by-hero-id/${id}`)]);
    const by = Object.fromEntries((list || []).map(a => [a.class_name, a])), keys = ["signature1", "signature2", "signature3", "signature4"].map(k => hero.items?.[k]);
    const abilities = keys.map(k => by[k]).filter(Boolean).map(a => {
      const d = a.description || {}, p = a.properties || {}, v = k => p[k]?.value != null && Number(p[k].value) ? String(p[k].value) : null;
      return { id: a.id, name: a.name, image: a.image_webp || a.image || null, ult: a.ability_type === "ultimate", desc: plainText(d.desc).slice(0, 420), quip: plainText(d.quip).slice(0, 120), up: [d.t1_desc, d.t2_desc, d.t3_desc].map(x => plainText(x).slice(0, 160)), cd: v("AbilityCooldown"), charges: v("AbilityCharges") };
    });
    if (abilities.length !== 4) return null;
    // [souls needed, what the level gives: "u" an unlock, "p" an ability point]
    const levels = Object.entries(hero.level_info || {}).sort((a, b) => a[0] - b[0]).map(([, l]) => [num(l.required_gold), (l.bonus_currencies || []).map(c => /Unlock/.test(c) ? "u" : /AbilityPoint/.test(c) ? "p" : "").join("")]);
    return { id, name: hero.name, abilities, levels };
  });
}
const lobbyBuilds = async (env, q = {}) => (await env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/builds", { method: "POST", body: JSON.stringify(q) })).json();
const buildBrief = b => ({ id: b.id, name: b.name, hero: b.hero, hero_name: heroName(b.hero), by: b.by, at: b.at, upd: b.upd, v: b.v, likes: b.likes || [], copies: b.copies || 0, game: b.game, fav: b.fav, items: countItems(b), notes: b.cats.reduce((a, c) => a + c.i.filter(x => x[1]).length, 0), top: b.cats.filter(c => !c.o).concat(b.cats.filter(c => c.o)).flatMap(c => c.i.map(x => x[0])).slice(0, 10) });
// the newest version of every build the five published in the game (nothing private: the game's own build browser shows them)
async function squadGameBuilds() {
  return await edgeJson("game_builds:v2", 3600, async () => {
    const lists = await Promise.all(squadIds.map(id => apiJson(`/builds?author_id=${id}&only_latest=true&limit=60&sort_by=updated_at&sort_direction=desc`).catch(() => null)));
    if (lists.every(l => l === null)) return null;
    const seen = new Set(), out = [];
    squadIds.forEach((id, i) => { for (const row of lists[i] || []) { const b = fromGame(row, [], SQUAD_MAP[id]); if (!b || !countItems(b) || seen.has(b.id)) continue; seen.add(b.id); out.push(buildBrief(b)); } });
    return out.sort((a, b) => b.upd - a.upd);
  }) || [];
}
async function gameBuild(gid, env, ctx) {
  const n = String(gid).replace(/\D/g, ""); if (!n || n.length > 9) return null;
  return edgeJson(`game_build:v2:${n}`, 1800, async () => {
    const row = (await apiJson(`/builds?build_id=${n}&only_latest=true&limit=1`))?.[0]; if (!row?.hero_build) return null;
    const kit = await heroKit(row.hero_build.hero_id, env, ctx), nm = SQUAD_MAP[String(row.hero_build.author_account_id)];
    return fromGame(row, (kit?.abilities || []).map(a => a.id), nm || "");
  });
}
async function findBuild(id, env, ctx) { id = String(id || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 14); return /^g\d+$/.test(id) || /^\d{4,9}$/.test(id) ? gameBuild(id, env, ctx) : id ? (await lobbyBuilds(env, { id })).build : null; }
async function handleBuilds(mode, request, url, env, ctx, headers) {
  const q = url.searchParams, json = (body, status = 200, age = 0) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Cache-Control": age ? `public, max-age=${age}` : "no-store" } });
  if (!env.WAVE) return json({ error: "Storage isn't available." }, 503);
  if (mode === "hero_kit") { const k = await heroKit(q.get("hero"), env, ctx); return k ? json(k, 200, 21600) : json({ error: "That hero's abilities couldn't be read. Try again in a minute." }, 502); }
  if (mode === "build_image" || mode === "build_svg") {
    const b = await findBuild(q.get("id"), env, ctx); if (!b) return json({ error: "No such build." }, 404);
    if (mode === "build_image") return new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, `type=build_svg&id=${b.id}&e=${b.upd}`, 0, { bucketMs: 864e5 * 30 }), "Cache-Control": "no-store" } });
    return new Response(await buildBuildSvg(b, env, ctx), { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=600" } });
  }
  if (request.method === "POST") {
    const u = await sessionUser(request, env), body = await request.json().catch(() => ({}));
    if (body.action !== "copied" && !u) return json({ error: "Sign in with Discord to save builds. Anyone can look at them and share them." }, 401);
    if (body.action === "save" && !await allowed(env, "builds", u)) return json({ error: NOT_YOURS }, 403);
    const r = await lobbyBuilds(env, { ...body, write: true, who: u?.name || null, admin: !!u?.admin });
    return json(r, r.status || 200);
  }
  if (mode === "build") { const b = await findBuild(q.get("id"), env, ctx); return b ? json({ build: b, url: `${SITE_ORIGIN}/b/${b.id}` }, 200, b.game ? 300 : 0) : json({ error: "No such build. It may have been deleted." }, 404); }
  const nm = q.get("player") ? SQUAD_MAP[resolveSquadIdentifier(q.get("player"))] : null, hq = String(q.get("hero") || "").toLowerCase(), hid = hq ? num(hq) || num(Object.keys({ ...HERO_DICTIONARY, ...(OFFICIAL_HERO_ART || {}) }).find(k => heroName(k).toLowerCase() === hq)) : 0;
  if (q.get("player") && !nm) return json({ error: `Pass player=<${Object.values(SQUAD_MAP).join("|")}>.` }, 400);
  const [ours, game] = await Promise.all([lobbyBuilds(env, { by: nm || undefined, hero: hid || undefined }), q.get("game") === "0" ? [] : squadGameBuilds()]);
  const builds = (ours.builds || []).map(buildBrief), mine = game.filter(b => (!nm || b.by === nm) && (!hid || b.hero === hid));
  if (q.get("bot") === "1") {   // BotGhost wants the same number of rows every time
    const all = [...builds, ...mine].sort((a, b) => b.upd - a.upd), row = b => ({ id: b?.id || "", name: b?.name || "", hero: b?.hero_name || "", by: b?.by || "", url: b ? `${SITE_ORIGIN}/b/${b.id}` : "", image: b ? `${PUBLIC_ORIGIN}/?type=build_image&id=${b.id}` : "" });
    return json({ count: all.length, list: Array.from({ length: 10 }, (_, i) => row(all[i])) }, 200, 60);
  }
  return json({ builds, game: mine }, 200, 0);
}
const BUILD_SLOT = { weapon: ["#C9812E", "#7A4A14"], vitality: ["#6E9E3C", "#3E6018"], spirit: ["#8C63C6", "#4E3182"] };
async function buildBuildSvg(b, env, ctx) {
  const kit = posterKit(), { K, T, cut, SERIF } = kit, lib = await buildItemLibrary(env, ctx), items = Object.fromEntries(lib.items.map(x => [String(x.id), x])), hk = await heroKit(b.hero, env, ctx).catch(() => null);
  await loadPersistentImgPack(env);
  const cats = b.cats.map(c => ({ ...c, i: c.i.map(x => ({ x: items[String(x[0])], im: x[2] })).filter(y => y.x) })).filter(c => c.i.length).sort((a, c) => a.o - c.o);
  // place the categories first, then fetch only the pictures that fit
  const L = 620, top = 214, TW = 122, TH = 158, W = PW - PM - L, boxes = []; let X = L, Y = top, rowH = 0, left = 27, more = 0;
  for (const c of cats) {
    const take = c.i.slice(0, Math.max(0, left)); more += c.i.length - take.length; if (!take.length) continue;
    const cols = Math.min(take.length, 13), rows = Math.ceil(take.length / cols), w = Math.max(230, cols * TW + 28), h = rows * TH + 66;
    if (X > L && X + w > L + W) { X = L; Y += rowH + 22; rowH = 0; }
    if (Y + h > PH - 70) { more += take.length; continue; }
    boxes.push({ c, take, cols, X, Y, w, h }); left -= take.length; X += w + 22; rowH = Math.max(rowH, h);
  }
  const imgs = {}, jobs = []; for (const u of new Set(boxes.flatMap(o => o.take.map(y => y.x.image)).filter(Boolean))) jobs.push(async () => { imgs[u] = await fetchImageAsDataUri(u, 40, 128); });
  const heroUrl = heroArt(b.hero, "card"); if (heroUrl) jobs.push(async () => { imgs.hero = await stableImage(env, heroUrl, 512); });
  const maxed = [], n = [0, 0, 0, 0]; for (const a of b.ab) { n[a]++; if (n[a] === 4) maxed.push(a); }
  for (const a of hk && maxed.length ? hk.abilities : []) if (a.image) jobs.push(async () => { imgs[a.image] = await fetchImageAsDataUri(a.image, 44, 128); });
  await runWithConcurrency(jobs, 6);
  let s = kit.header(cut(b.name.toUpperCase(), 40), `${heroName(b.hero)} build${b.by ? ` by ${b.by}` : ""}`, [posterDate(), `${countItems(b)} items`]);
  const PWd = L - PM - 34, PHt = PH - 66 - top;
  s += `<rect x="${PM}" y="${top}" width="${PWd}" height="${PHt}" rx="14" fill="${K.leather}"/>` + kit.rays(PM, top, PWd, PHt, "#D4A62A", .16) + kit.bust(imgs.hero, PM + 8, top + 60, PWd - 16, PHt - (maxed.length ? 210 : 90), 9);
  s += `<rect x="${PM}" y="${top + PHt - (maxed.length ? 158 : 86)}" width="${PWd}" height="${maxed.length ? 158 : 86}" rx="14" fill="#140D08"/>` + T(PM + PWd / 2, top + PHt - (maxed.length ? 106 : 32), heroName(b.hero), { anchor: "middle", font: SERIF, size: 44, fill: K.paper3 });
  if (hk && maxed.length) maxed.forEach((a, i) => { const x = PM + PWd / 2 + (i - (maxed.length - 1) / 2) * 96, y = top + PHt - 50; s += `<circle cx="${x}" cy="${y}" r="33" fill="#5A3E86"/>` + (imgs[hk.abilities[a].image] ? `<image href="${imgs[hk.abilities[a].image]}" x="${x - 25}" y="${y - 25}" width="50" height="50"/>` : T(x, y + 9, String(a + 1), { anchor: "middle", fill: "#fff", size: 26 })) + (i ? T(x - 48, y + 9, "›", { anchor: "middle", fill: K.brassLt, size: 32 }) : ""); });
  for (const o of boxes) {
    s += `<rect x="${o.X}" y="${o.Y}" width="${o.w}" height="${o.h}" rx="10" fill="${K.card}" stroke="${K.rule}" stroke-width="2"${o.c.o ? ` stroke-dasharray="10 7"` : ""}/>` + T(o.X + 16, o.Y + 38, cut(o.c.n || "Items", Math.floor(o.w / 17)), { size: 27, font: SERIF });
    o.take.forEach(({ x }, i) => { const px = o.X + 14 + (i % o.cols) * TW, py = o.Y + 54 + Math.floor(i / o.cols) * TH, [c1, c2] = BUILD_SLOT[x.slot] || ["#8C7A5B", "#4A3D29"], words = x.name.split(" "), l1 = [], l2 = [];
      for (const w of words) (l2.length || [...l1, w].join(" ").length > 11 && l1.length ? l2 : l1).push(w);
      s += `<rect x="${px}" y="${py}" width="${TW - 10}" height="${TH - 10}" rx="8" fill="#FBF4E4" stroke="${c2}" stroke-width="2"/><rect x="${px}" y="${py}" width="${TW - 10}" height="94" rx="8" fill="${c1}"/>`
        + (imgs[x.image] ? kit.pic(imgs[x.image], x.name, px + 11, py + 2, 90, 90, 6, "xMidYMid meet") : "") + T(px + (TW - 10) / 2, py + (l2.length ? 115 : 126), cut(l1.join(" "), 14), { anchor: "middle", size: 17 }) + (l2.length ? T(px + (TW - 10) / 2, py + 135, cut(l2.join(" "), 14), { anchor: "middle", size: 17 }) : ""); });
  }
  if (more) s += T(PW - PM, PH - 44, `and ${more} more on fairfaxstats.com`, { anchor: "end", size: 26, fill: K.muted });
  return kit.finish(s);
}
// ---- squad pulse ----
const DC_MILESTONES = [["games", "games", 100], ["wins", "wins", 50], ["k", "kills", 1000], ["a", "assists", 1000], ["hours", "hours", 50], ["mvp", "MVPs", 25], ["souls", "souls", 5e6]];
// Milestone totals count what the in-game profile counts: every matchmade game, Street Brawl included;
// custom lobbies don't count (checked against deadlock-api's hero-stats totals for all five).
const onRecord = r => r.mode !== 2 && !r.void;   // custom lobbies and called-off matches aren't games played
// One rule for career numbers everywhere (profile, boards, posters, bot), the same as the in-game profile:
// every matchmade game, Street Brawl included, custom lobbies left out. A game Valve didn't score counts as
// played (and its kills count) but is neither a win nor a loss.
function careerOf(rows) {
  const g = (rows || []).filter(onRecord), sc = g.filter(r => !r.ns), wins = sc.filter(r => r.won).length, sum = k => g.reduce((s, r) => s + (r[k] || 0), 0);
  return { games: g.length, scored: sc.length, wins, losses: sc.length - wins, not_scored: g.length - sc.length, wr: sc.length ? wins / sc.length : null,
    k: sum("k"), d: sum("d"), a: sum("a"), secs: sum("dur"), mvp: g.filter(r => r.mvp === 1).length, kda: (sum("k") + sum("a")) / Math.max(1, sum("d")) };
}
// `boards`: without the games teacup took off the books (a profile keeps them: the game's own does too)
async function careersOf(env, ctx, boards = false) {
  const hs = await Promise.all(squadIds.map(id => hxRowsFor(id, env, ctx, false).catch(() => null)));
  return Object.fromEntries(squadIds.map((id, i) => [id, hs[i]?.rows?.length ? careerOf(boards ? hs[i].rows.filter(r => !r.off) : hs[i].rows) : null]));
}
const dcMsVal = (key, r) => !onRecord(r) ? 0 : key === "games" ? 1 : key === "wins" ? (r.won && !r.ns ? 1 : 0) : key === "hours" ? r.dur / 3600 : key === "mvp" ? (r.mvp === 1 ? 1 : 0) : key === "souls" ? r.souls || 0 : r[key] || 0;
const dcMsFmt = (key, v) => key === "souls" ? (v >= 1e6 ? `${(v / 1e6).toFixed(v % 1e6 ? 1 : 0)}M` : fmtNum(v)) : Math.round(v).toLocaleString("en-US");
async function dcPulseData(env, ctx) {
  const hs = await Promise.all(squadIds.map(id => hxRowsFor(id, env, ctx).catch(() => null)));
  const idx = await medalIndex(env, ctx).catch(() => null);
  const weekAgo = Date.now() / 1000 - 7 * 86400;
  const P = squadIds.map((id, i) => {
    const h = hs[i]; if (!h) return null;
    const asc = h.rows.slice().sort((a, b) => a.start - b.start), desc = asc.filter(r => (r.mode === 0 || r.mode === 1) && !r.ns && !r.off).reverse(); // real, scored games: no brawl, no custom lobby, nothing Valve forgave, nothing off the books
    let streak = 0; for (const r of desc) { if (r.won !== desc[0].won) break; streak++; }
    const ahead = [], hits = [];
    for (const [key, unit, step] of DC_MILESTONES) {
      let tot = 0, crossed = null;
      for (const r of asc) { const before = tot; tot += dcMsVal(key, r); if (r.start >= weekAgo && Math.floor(before / step) < Math.floor(tot / step)) crossed = { r, at: Math.floor(tot / step) * step }; }
      const next = (Math.floor(tot / step) + 1) * step, left = next - tot;
      if (tot >= step / 2) ahead.push({ id, key, unit, next, left, prog: 1 - left / step });
      if (crossed) hits.push({ id, key, unit, ...crossed, hero: h.heroes[crossed.r.hero] || [] });
    }
    return { id, name: SQUAD_MAP[id], streak, won: !!desc[0]?.won, form: desc.slice(0, 10).reverse().map(r => r.won), ahead, hits };
  }).filter(Boolean);
  const per = {};
  const ahead = P.flatMap(x => x.ahead).sort((a, b) => b.prog - a.prog).filter(x => (per[x.id] = (per[x.id] || 0) + 1) <= 2).slice(0, 4);
  const hits = P.flatMap(x => x.hits).sort((a, b) => b.r.start - a.r.start).slice(0, 3);
  const near = [];
  if (idx) {
    const mc = buildMedalCase(idx), seen = new Set();
    const all = [];
    for (const b of mc.badges) for (const [nm, x] of Object.entries(b.players)) if (!x.times && x.goal && (x.ratio ?? x.pct / 100) > 0) all.push({ b, nm, x, r: x.ratio ?? x.pct / 100 });
    for (const e of all.sort((a, b) => b.r - a.r)) { if (seen.has(e.b.id)) continue; seen.add(e.b.id); near.push(e); if (near.length >= 4) break; }
  }
  return { P: P.slice().sort((a, b) => (b.won ? b.streak : -b.streak) - (a.won ? a.streak : -a.streak)), ahead, hits, near };
}
async function buildPulseSvg(env, ctx) {
  const kit = posterKit(), { K, T, cut, avatar, bar, badgeTag, SERIF, MONO } = kit;
  const d = await dcPulseData(env, ctx);
  const want = {}; for (const id of squadIds) want[`p${id}`] = { url: SQUAD_PHOTOS[id], w: 200 };
  d.hits.forEach((x, i) => { const u = x.hero[2] || x.hero[1]; if (u) want[`h${i}`] = { url: u, w: 256 }; });
  const imgs = await posterImages(env, want);
  let s = kit.header("SQUAD PULSE", "Who's hot, who's cold, and what's one good game away", [posterDate(), `${d.P.filter(x => x.won && x.streak >= 3).length} on a heater`]);
  const top = 206, colW = (PW - 2 * PM - 2 * 36) / 3, colH = PH - 70 - top;
  const col = (i, title) => { const x = PM + i * (colW + 36);
    return { x, s: `<rect x="${x}" y="${top}" width="${colW}" height="${colH}" rx="16" fill="${K.card}" stroke="${K.rule}" stroke-width="2"/>` + T(x + 30, top + 62, title, { font: SERIF, size: 40 }) }; };
  // hot and cold
  const c1 = col(0, "Hot and cold"); s += c1.s;
  d.P.slice(0, 5).forEach((p, i) => {
    const y = top + 100 + i * 172, x = c1.x;
    s += avatar(imgs[`p${p.id}`], p.name, x + 82, y + 70, 54, p.won ? K.win : K.loss) + T(x + 160, y + 58, cut(p.name, 12), { size: 40 });
    p.form.forEach((w, j) => { s += `<rect x="${x + 162 + j * 32}" y="${y + 82}" width="24" height="24" rx="5" fill="${w ? K.win : K.loss}"/>`; });
    const hot = p.streak >= 3, bw = 150, bx = x + colW - bw - 28;
    s += `<rect x="${bx}" y="${y + 26}" width="${bw}" height="88" rx="16" fill="${hot ? (p.won ? "#D06A22" : "#2F5E86") : p.won ? K.win : K.loss}"/>`
      + (hot ? `<rect x="${bx}" y="${y + 26}" width="${bw}" height="88" rx="16" fill="none" stroke="${p.won ? "#FFC46B" : "#9CCBEA"}" stroke-width="4"/>` : "")
      + T(bx + bw / 2, y + 88, `${p.won ? "W" : "L"}${p.streak}`, { anchor: "middle", size: 52, fill: K.white, font: MONO });
  });
  // milestones: just reached, then coming up
  const c2 = col(1, "Milestones"); s += c2.s;
  let y2 = top + 96;
  for (const [i, x] of d.hits.entries()) {
    const X = c2.x + 24, W = colW - 48;
    s += `<rect x="${X}" y="${y2}" width="${W}" height="132" rx="14" fill="#F3D98A" stroke="#B8862B" stroke-width="3"/>`
      + kit.bust(imgs[`h${i}`], X + 6, y2 + 6, 120, 120, 10)
      + T(X + 146, y2 + 44, `MILESTONE`, { size: 20, fill: "#8A5A12", ls: 3 })
      + T(X + 146, y2 + 88, cut(`${SQUAD_MAP[x.id]} hit ${dcMsFmt(x.key, x.at)} ${x.unit}`, 26), { font: SERIF, size: 36 })
      + T(X + 146, y2 + 118, cut(`in a ${x.r.won ? "win" : "loss"} as ${x.hero[0] || "?"}`, 34), { size: 22, weight: "normal", fill: "#6B4A1E" });
    y2 += 148;
  }
  if (d.hits.length) { s += T(c2.x + 30, y2 + 36, "COMING UP", { size: 22, fill: K.muted, ls: 3 }); y2 += 52; }
  for (const x of d.ahead.slice(0, d.hits.length >= 2 ? 2 : 4)) {
    s += avatar(imgs[`p${x.id}`], SQUAD_MAP[x.id], c2.x + 74, y2 + 52, 40, K.brass)
      + T(c2.x + 132, y2 + 44, `${dcMsFmt(x.key, x.left)} ${x.unit} to go`, { size: 34 })
      + T(c2.x + 132, y2 + 78, cut(`${SQUAD_MAP[x.id]} reaches ${dcMsFmt(x.key, x.next)} ${x.unit}`, 34), { size: 22, weight: "normal", fill: K.muted })
      + bar(c2.x + 132, y2 + 92, colW - 170, 12, x.prog, K.brass);
    y2 += 128;
  }
  // medals within reach
  const c3 = col(2, "Medals within reach"); s += c3.s;
  d.near.forEach((e, i) => {
    const y = top + 104 + i * 196, x = c3.x + 26, b = { ...e.b, color: BADGE_TIERS[e.b.tier]?.color || K.brass };
    const tag = badgeTag(x, y, b, 54, 30, colW - 60, false);
    s += tag.s + T(x + 4, y + 96, cut(e.b.how || e.b.desc || "", 40), { size: 24, weight: "normal", fill: K.muted })
      + avatar(imgs[`p${resolveSquadIdentifier(e.nm)}`], e.nm, x + 22, y + 140, 18, K.brass)
      + T(x + 52, y + 148, cut(`${e.nm}: best ${e.x.best} of ${e.x.goal}`, 34), { size: 26 })
      + bar(x, y + 166, colW - 60, 12, Math.min(1, e.r), b.color);
  });
  if (!d.near.length) s += T(c3.x + 30, top + 140, "Nothing close right now.", { size: 28, weight: "normal", fill: K.muted });
  return kit.finish(s);
}
// ---- Whose game? ----
async function dcWhosePick(env, ctx, who, matchId) {
  let id = who ? resolveSquadIdentifier(String(who)) : null;
  if (id && !SQUAD_MAP[id]) id = null;
  const ok = r => (r.mode === 0 || r.mode === 1) && !r.ns && r.start && r.k + r.a >= 4;
  if (id && matchId) { const h = await hxRowsFor(id, env, ctx); const r = h.rows.find(x => x.id === String(matchId)); if (r) return { id, r, heroes: h.heroes }; }
  const pool = squadIds.slice().sort(() => Math.random() - 0.5);
  for (const pid of id ? [id] : pool) {
    const h = await hxRowsFor(pid, env, ctx).catch(() => null); if (!h) continue;
    const rows = h.rows.filter(ok), recent = rows.filter(r => r.start > Date.now() / 1000 - 400 * 86400), list = recent.length > 30 ? recent : rows;
    if (list.length) return { id: pid, r: list[Math.floor(Math.random() * list.length)], heroes: h.heroes };
  }
  return null;
}
async function buildWhoseSvg(env, ctx, who, matchId, reveal) {
  const kit = posterKit(), { K, T, cut, sunburst, avatar, seal, SERIF, MONO } = kit;
  const pick = await dcWhosePick(env, ctx, who, matchId);
  if (!pick) return kit.finish(kit.header("WHOSE GAME?", "No games to pick from yet", [posterDate(), ""]));
  const { id, r } = pick, hero = pick.heroes[r.hero] || [], art = (r.won ? hero[2] : hero[3]) || hero[1];
  const mates = (await Promise.all(squadIds.filter(x => x !== id).map(x => hxRowsFor(x, env, ctx).catch(() => null)))).filter(h => h && h.rows.some(q => q.id === r.id)).length;
  const want = { art: art ? { url: art, w: 720 } : null }; for (const sid of squadIds) want[`p${sid}`] = { url: SQUAD_PHOTOS[sid], w: 220 };
  const imgs = await posterImages(env, want);
  const mode = r.mode === 1 ? "Ranked" : r.mode === 0 ? "Unranked" : "Custom game", when = new Date(r.start * 1000).toUTCString().slice(5, 16);
  let s = kit.header("WHOSE GAME?", reveal ? `It was ${SQUAD_MAP[id]}` : "A real game from the ledger. Who played it?", [when, `${mode} · ${Math.floor(r.dur / 60)}:${String(r.dur % 60).padStart(2, "0")}`]);
  const ax = PM, ay = 206, aw = 760, ah = PH - 70 - ay, res = r.won ? K.win : K.loss;
  s += `<rect x="${ax + 6}" y="${ay + 8}" width="${aw}" height="${ah}" rx="16" fill="#3B2A1A" opacity="0.3"/><rect x="${ax}" y="${ay}" width="${aw}" height="${ah}" rx="16" fill="${K.leather}"/>`
    + sunburst(ax + 16, ay + 16, aw - 32, ah - 32, r.won ? "#4E9A5B" : "#C0473B", 12)
    + kit.bust(imgs.art, ax + 16, ay + 46, aw - 32, ah - 62, 12)
    + `<rect x="${ax}" y="${ay}" width="${aw}" height="${ah}" rx="16" fill="none" stroke="${K.brass}" stroke-width="6"/>`
    + `<g transform="translate(${ax + 150},${ay + ah - 90}) rotate(-8)"><rect x="-110" y="-46" width="220" height="92" rx="12" fill="${res}" stroke="${K.white}" stroke-width="5"/>`
    + T(0, 24, r.won ? "WIN" : "LOSS", { anchor: "middle", size: 62, fill: K.white, font: SERIF }) + `</g>`;
  const rx = ax + aw + 70, rw = PW - PM - rx;
  s += T(rx, 320, cut(hero[0] || "?", 18), { font: SERIF, size: 104 })
    + T(rx, 382, `${mode} · ${when}${r.mvp === 1 ? " · MVP" : ""} · ${mates ? `with ${mates} of the squad` : "no one else from the squad"}`, { size: 32, weight: "normal", fill: K.muted })
    + `<text x="${rx}" y="590" font-family="${MONO}" font-weight="bold" font-size="190" fill="${K.ink}">${r.k}<tspan fill="${K.rule}"> / </tspan><tspan fill="${K.loss}">${r.d}</tspan><tspan fill="${K.rule}"> / </tspan>${r.a}</text>`;
  let sx = rx;
  if (r.rating != null) { const g = gradeFor(r.rating); s += seal(sx + 56, 690, 56, g.grade_color) + T(sx + 56, 706, g.grade, { anchor: "middle", size: 40, fill: K.white }) + T(sx + 132, 684, `${r.rating.toFixed(1)}`, { size: 54 }) + T(sx + 132, 720, "rating", { size: 24, weight: "normal", fill: K.muted }); sx += 360; }
  if (r.souls != null) { s += T(sx, 684, fmtNum(r.souls), { size: 54 }) + T(sx, 720, "souls", { size: 24, weight: "normal", fill: K.muted }); sx += 260; }
  if (r.rp) s += T(sx, 684, `${r.rp > 0 ? "+" : ""}${r.rp}`, { size: 54, fill: r.rp > 0 ? K.win : K.loss }) + T(sx, 720, "rank points", { size: 24, weight: "normal", fill: K.muted });
  // the five suspects
  const fy = 930, step = rw / 5;
  s += T(rx, 836, reveal ? `It was ${SQUAD_MAP[id]}.` : "Who was it?", { font: SERIF, size: 52, fill: reveal ? K.win : K.ink });
  squadIds.forEach((sid, i) => {
    const cx = rx + step * i + step / 2, hit = sid === id;
    s += `<g opacity="${reveal && !hit ? 0.35 : 1}">` + avatar(imgs[`p${sid}`], SQUAD_MAP[sid], cx, fy, reveal && hit ? 84 : 72, reveal && hit ? K.win : K.brass)
      + T(cx, fy + 128, cut(SQUAD_MAP[sid], 10), { anchor: "middle", size: 34 }) + `</g>`;
  });
  return kit.finish(s);
}
async function handleDiscordImages(mode, url, env, ctx, headers) {
  const svgH = { ...CORS_HEADERS, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=600" };
  const q = url.searchParams, stamp = picStamp(await medalIndex(env, ctx).catch(() => null));
  const redirect = path => new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, path, stamp), "Cache-Control": "no-store" } });
  try {
    if (mode.startsWith("vs_")) {
      const a = resolveSquadIdentifier(q.get("a") || ""), b = resolveSquadIdentifier(q.get("b") || "");
      if (!SQUAD_MAP[a] || !SQUAD_MAP[b] || a === b) return new Response(JSON.stringify({ error: `Pass a= and b= (two different names: ${Object.values(SQUAD_MAP).join(", ")}).` }), { status: 400, headers });
      return mode === "vs_image" ? redirect(`type=vs_svg&a=${encodeURIComponent(SQUAD_MAP[a])}&b=${encodeURIComponent(SQUAD_MAP[b])}`) : new Response(await buildVsSvg(a, b, env, ctx), { headers: svgH });
    }
    if (mode.startsWith("records_")) return mode === "records_image" ? redirect("type=records_svg") : new Response(await buildRecordsSvg(env, ctx), { headers: svgH });
    if (mode.startsWith("pulse_")) return mode === "pulse_image" ? redirect("type=pulse_svg") : new Response(await buildPulseSvg(env, ctx), { headers: svgH });
    if (mode.startsWith("almanac_")) {
      const year = almanacYear(q.get("year")), id = q.get("player") ? resolveSquadIdentifier(q.get("player")) : null;
      if (q.get("player") && !SQUAD_MAP[id]) return new Response(JSON.stringify({ error: `Pass player= (${Object.values(SQUAD_MAP).join(", ")}) or leave it out for the squad.` }), { status: 400, headers });
      const path = `type=almanac_svg&year=${year}${id ? `&player=${encodeURIComponent(SQUAD_MAP[id])}` : ""}`;
      return mode === "almanac_image" ? new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, path, stamp, { bucketMs: 3600000 }), "Cache-Control": "no-store" } })
        : new Response(await buildAlmanacSvg(year, id, env, ctx), { headers: svgH });
    }
    if (mode.startsWith("milestone_")) {
      const id = resolveSquadIdentifier(q.get("player") || ""), key = q.get("key"), at = num(q.get("at")), m = String(q.get("match") || "").replace(/\D/g, "");
      if (!SQUAD_MAP[id] || !MS_UNIT[key] || !at) return new Response(JSON.stringify({ error: "Pass player=, key= (games, wins, k, a, hours, mvp, souls), at= and match=." }), { status: 400, headers });
      const path = `type=milestone_svg&player=${encodeURIComponent(SQUAD_MAP[id])}&key=${key}&at=${at}&match=${m}`;
      return mode === "milestone_image" ? new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, path, 0, { bucketMs: 864e5 * 365 }), "Cache-Control": "no-store" } })
        : new Response(await buildMilestoneSvg(id, key, at, m, env, ctx), { headers: { ...svgH, "Cache-Control": "public, max-age=86400" } });
    }
    if (mode.startsWith("whose_")) {
      const who = q.get("player"), m = String(q.get("match") || "").replace(/\D/g, ""), reveal = q.get("reveal") === "1";
      if (mode === "whose_image") {
        const p = await dcWhosePick(env, ctx, who, m);
        if (!p) return new Response(JSON.stringify({ error: "No games to pick from." }), { status: 404, headers });
        return redirect(`type=whose_svg&player=${encodeURIComponent(SQUAD_MAP[p.id])}&match=${p.r.id}${reveal ? "&reveal=1" : ""}`);
      }
      return new Response(await buildWhoseSvg(env, ctx, who, m, reveal), { headers: { ...svgH, "Cache-Control": who && m ? "public, max-age=86400" : "no-store" } });
    }
  } catch (e) { return new Response(errorCardSvg(`Picture failed: ${e.message}`, ""), { headers: { ...svgH, "Cache-Control": "no-store" } }); }
  return new Response(JSON.stringify({ error: "Unknown picture." }), { status: 404, headers });
}
// ---- milestone posts: the bot celebrates round numbers on its own (cron), with their own picture ----
//   ?type=milestone_image&player=zes&key=wins&at=600&match=123   (+ _svg)   the card
// Steps for posts are bigger than the site's, so the channel gets the big ones only.
const MS_POST_STEPS = { games: 100, wins: 100, k: 1000, a: 2000, hours: 100, mvp: 25, souls: 1e7 };
const MS_UNIT = { games: "games", wins: "wins", k: "kills", a: "assists", hours: "hours", mvp: "MVPs", souls: "souls" };
function msCrossings(rows, sinceS) {
  const asc = rows.slice().sort((a, b) => a.start - b.start), out = [];
  for (const [key, step] of Object.entries(MS_POST_STEPS)) {
    let tot = 0;
    for (const r of asc) { const before = tot; tot += dcMsVal(key, r); if (r.start >= sinceS && Math.floor(before / step) < Math.floor(tot / step)) out.push({ key, at: Math.floor(tot / step) * step, r }); }
  }
  return out;
}
async function buildMilestoneSvg(id, key, at, matchId, env, ctx) {
  const kit = posterKit(), { K, T, cut, sunburst, photo, SERIF } = kit;
  const h = await hxRowsFor(id, env, ctx), r = h.rows.find(x => x.id === String(matchId)) || null, hero = r ? h.heroes[r.hero] || [] : [];
  const imgs = await posterImages(env, { p: { url: SQUAD_PHOTOS[id], w: 640 }, art: r ? { url: (r.won ? hero[2] : hero[3]) || hero[1], w: 640 } : null });
  const name = SQUAD_MAP[id], unit = MS_UNIT[key] || key, big = key === "souls" ? `${Math.round(at / 1e6)}M` : Math.round(at).toLocaleString("en-US");
  let s = kit.header("MILESTONE", `${name} hit ${big} ${unit}`, [r ? new Date(r.start * 1000).toUTCString().slice(5, 16) : posterDate(), "Fairfax honours"]);
  const y = 206, hgt = PH - 70 - y;
  // left: the player
  s += `<rect x="${PM}" y="${y}" width="560" height="${hgt}" rx="14" fill="${K.leather}"/>` + sunburst(PM + 16, y + 16, 528, hgt - 170, "#D4A62A", 10) + photo(imgs.p, name, PM + 16, y + 16, 528, hgt - 170, 10)
    + `<rect x="${PM}" y="${y}" width="560" height="${hgt}" rx="14" fill="none" stroke="${K.gold}" stroke-width="6"/>` + T(PM + 280, y + hgt - 62, cut(name, 12), { anchor: "middle", font: SERIF, size: 80, fill: K.white });
  // middle: the number on a gold medallion
  const cx = PW / 2, cy = 640, R = 330;
  kit.addDefs(`<radialGradient id="msGold" cx="0.4" cy="0.35" r="0.75"><stop offset="0" stop-color="#FFF1BE"/><stop offset="0.5" stop-color="#E2B04A"/><stop offset="1" stop-color="#8A5A12"/></radialGradient>`);
  let rays = ""; for (let i = 0; i < 36; i++) { const a = i * Math.PI / 18, a2 = a + Math.PI / 36; rays += `<polygon points="${cx},${cy} ${(cx + 470 * Math.cos(a)).toFixed(1)},${(cy + 470 * Math.sin(a)).toFixed(1)} ${(cx + 470 * Math.cos(a2)).toFixed(1)},${(cy + 470 * Math.sin(a2)).toFixed(1)}"/>`; }
  s += `<g fill="#D4A62A" opacity="0.16">${rays}</g>` + kit.seal(cx, cy, R, "url(#msGold)", "#8A5A12") + `<circle cx="${cx}" cy="${cy}" r="${R * 0.78}" fill="none" stroke="#FFF6DC" stroke-width="4" opacity="0.7"/>`
    + T(cx, cy + (big.length > 4 ? 40 : 60), big, { anchor: "middle", font: SERIF, size: big.length > 5 ? 150 : big.length > 4 ? 170 : 210, fill: "#2A1505" })
    + T(cx, cy + 150, unit.toUpperCase(), { anchor: "middle", font: SERIF, size: 64, ls: 12, fill: "#5A3A12" });
  // right: the game that did it
  const rx = PW - PM - 560;
  s += `<rect x="${rx}" y="${y}" width="560" height="${hgt}" rx="14" fill="${K.leather}"/>` + sunburst(rx + 16, y + 16, 528, hgt - 170, r?.won ? "#4E9A5B" : "#C0473B", 10)
    + kit.bust(imgs.art, rx + 16, y + 46, 528, hgt - 200, 10) + `<rect x="${rx}" y="${y}" width="560" height="${hgt}" rx="14" fill="none" stroke="${K.brass}" stroke-width="6"/>`
    + T(rx + 280, y + hgt - 100, "THE GAME THAT DID IT", { anchor: "middle", size: 24, fill: K.brassLt, ls: 4 })
    + T(rx + 280, y + hgt - 50, r ? cut(`${hero[0] || "?"} · ${r.k}/${r.d}/${r.a}${r.rating != null ? ` · ${r.rating.toFixed(1)}%` : ""}`, 26) : "—", { anchor: "middle", size: 38, fill: K.white });
  return kit.finish(s);
}
// ---- the rest of the news for Discord (see NEWS FOR DISCORD) ----
function wireMilestone(id, c, heroes, origin = PUBLIC_ORIGIN) {
  const name = SQUAD_MAP[id], r = c.r, hero = heroes?.[r.hero]?.[0] || "?";
  return { v: { player: name, number: c.key === "souls" ? `${Math.round(c.at / 1e6)}M` : Math.round(c.at).toLocaleString("en-US"), what: MS_UNIT[c.key], hero, kda: `${num(r.k)}/${num(r.d)}/${num(r.a)}`, rating: r.rating != null ? wirePct(r.rating) : "", result: wireResult(r), length: fmtTime(num(r.dur)) },
    url: `${SITE_ORIGIN}/match/${r.id}/${name.toLowerCase()}`, pic: [posterImageUrl(origin, `type=milestone_svg&player=${encodeURIComponent(name)}&key=${c.key}&at=${c.at}&match=${r.id}`, 0, { bucketMs: 864e5 * 365 })], at: r.start, who: [SQUAD_DISCORD_IDS[id]].filter(Boolean) };
}
// The lists as they're stored: live ones for all five every ten minutes would use up deadlock-api's hourly limit and leave nothing for people
// opening a "last game". A milestone can be told once more after two weeks: should today's count turn out to have been short of it
// (SamaBv's "1,000 games", December 2026), it's still news on the day it really happens
async function newsMilestones(env, ctx) {
  const on = newsSince(await siteBook(env), "milestone"), since = Math.max(on, Date.now() / 1000 - 2 * 86400), found = []; if (!on) return;
  for (const id of squadIds) { const h = await hxRowsFor(id, env, ctx, false).catch(() => null); if (h) for (const c of msCrossings(h.rows, since - 7200)) if (c.r.start + num(c.r.dur) > since) found.push({ id, c, h, key: `ms:${id}:${c.key}:${c.at}` }); }
  found.sort((a, b) => a.c.r.start - b.c.r.start); if (!found.length) return; const { keys = [] } = await wireAsk(env, { a: "fresh", keys: found.map(x => x.key), again: 14 * 864e5 });
  for (const x of found.filter(x => keys.includes(x.key)).slice(0, 2)) { const r = await wireAsk(env, { a: "send", kind: "milestone", key: x.key, again: 14 * 864e5, x: wireMilestone(x.id, x.c, x.h.heroes) }); if (r.error) { log("NEWS", `${x.key}: ${r.error}`); break; } }
}
const wireYearbook = (A, origin = PUBLIC_ORIGIN, stamp = 0) => ({ v: { year: String(A.year), games: fmtNum(A.squad.games), won: fmtNum(A.squad.wins), lost: fmtNum(A.squad.losses), hours: fmtNum(Math.round(A.squad.hours)), awards: (A.awards || []).slice(0, 6).map(a => { const d = wireWords(a.detail); return `**${a.title}**: ${joinNames(a.who)}, ${String(a.big).replace(/ (W|L|MVP)$/, "")}${d ? `${/^[a-z]/.test(d) ? " " : ", "}${d}` : ""}`; }).join("\n") },
  url: `${SITE_ORIGIN}/yearbook${A.year === almanacYear() ? "" : `/${A.year}`}`, pic: [posterImageUrl(origin, `type=almanac_svg&year=${A.year}`, stamp, { bucketMs: 3600000 })] });
// the book of last year, in the week after it was closed
async function newsYearbook(env, ctx) {
  const on = newsSince(await siteBook(env), "yearbook"), now = Date.now() / 1000, year = new Date(Date.now() + LOCAL_TZ_OFFSET_S * 1000 - 8 * 864e5).getUTCFullYear(), shut = closesAt(year); if (!on || on > shut || now < shut || now > shut + 7 * 86400) return;
  const key = `book:${year}`; if (!(await wireAsk(env, { a: "fresh", keys: [key] })).keys?.length) return; const r = await wireAsk(env, { a: "send", kind: "yearbook", key, x: { ...wireYearbook(await buildAlmanac(year, env, ctx)), at: shut } }); if (r.error) log("NEWS", `${key}: ${r.error}`);
}
// a memory: its cover (or the picture itself), who's in it, and the way to it
function wireMemory(p, origin = PUBLIC_ORIGIN) {
  const others = (p.with || []).filter(n => n !== p.by), idOf = n => Object.keys(SQUAD_MAP).find(id => SQUAD_MAP[id] === n), file = `${origin}/?type=memory_file&id=${p.id}`, own = p.kind === "image" && num(p.size) < 7e6 && (p.type === "image/gif" || !p.poster);
  return { v: { player: p.by || "Somebody", memory: p.title ? `“${wirePlain(p.title)}”` : p.kind === "video" ? "a new clip" : "a new picture", with: others.length ? `With ${joinNames(others)}.` : "", day: p.when ? `From ${wireDay(p.when)}.` : "" },
    url: `${SITE_ORIGIN}/memories/${p.id}`, pic: own ? [file] : p.poster ? [`${file}&part=poster`] : [], at: p.at, who: [...new Set([p.by, ...(p.with || [])])].map(n => SQUAD_DISCORD_IDS[idOf(n)]).filter(Boolean) };
}
async function newsMemory(env, p) { const on = newsSince(await siteBook(env), "memory"); if (!on || p.at < on) return; const r = await wireAsk(env, { a: "send", kind: "memory", key: `mem:${p.id}`, x: wireMemory(p) }); if (r.error) log("NEWS", `memory ${p.id}: ${r.error}`); }
// (told as soon as its cover is in. When no cover ever came, the cron does it a few minutes later)
async function newsMemories(env) {
  const on = newsSince(await siteBook(env), "memory"), now = Date.now() / 1000; if (!on || !env.MEMORIES) return; const { idx } = await memReadIndex(env.MEMORIES), L = idx.posts.filter(p => p.at >= Math.max(on, now - NEWS_OLD) && p.at < now - 300); if (!L.length) return;
  const { keys = [] } = await wireAsk(env, { a: "fresh", keys: L.map(p => `mem:${p.id}`) }); for (const p of L.filter(p => keys.includes(`mem:${p.id}`)).slice(0, 3)) await newsMemory(env, p);
}
// somebody sat down at a party game
const TABLE_ART = { codename: "Wraith_Gloat", imposter: "Mina_Gloat", wavelength: "Sinclair_Gloat" }, TABLE_NAME = { codename: "Code Name", imposter: "Imposter", wavelength: "Wavelength", whose: "Whose game?" };
const TABLE_LINE = { codename: "Two teams, 25 cards, one assassin. It takes four.", imposter: "Everybody knows the secret hero but one. Find the one who's faking it.", wavelength: "One of you knows the spot. Turn your needle to where you think they mean." };
const wireTable = (game, code, who, home) => ({ v: { player: who, game: TABLE_NAME[game], line: TABLE_LINE[game], table: code }, url: `${home}/${game}/${encodeURIComponent(code)}`, thumb: `${home}${ART}${TABLE_ART[game]}.webp`, at: Math.floor(Date.now() / 1000) });
// what one of the five sends from a page
const wireShare = (c, who) => ({ v: { title: wireWords(c.title), text: wireWords(c.description), player: who }, url: c.url, pic: [c.image, c.image_2].filter(Boolean), c: c.color != null ? `#${Number(c.color).toString(16).padStart(6, "0")}` : "", at: Math.floor(Date.now() / 1000) });
// who a message comes from: Fairfax and the site's own little picture, or what teacup gave it
const wireSender = (f, home) => ({ n: f?.n || WIRE_FROM, pic: f?.pic ? `${home}/site/file/${f.pic.slice(4)}` : `${home}${ART}icon-512.png` });
// the pictures go along with a message (server/post.mjs): from the image service, or straight out of the gallery
async function wirePicture(env, address) {
  const u = new URL(address), id = u.searchParams.get("id") || "";
  if (u.searchParams.get("type") === "memory_file" && env.MEMORIES) { const p = (await memReadIndex(env.MEMORIES)).idx.posts.find(x => x.id === id), part = u.searchParams.get("part") === "poster", o = p && await env.MEMORIES.get(part ? `m/${p.id}/poster.jpg` : p.key); return o ? { b: await o.arrayBuffer(), type: part ? "image/jpeg" : p.type } : null; }
  const r = await siteTimeout(fetch(address, { cf: { cacheTtl: 3600 } }), 30000, null); return r?.ok ? { b: await r.arrayBuffer(), type: String(r.headers.get("Content-Type") || "").split(";")[0] } : null;
}
// The office shows every message filled in with something that really happened: the last time there was news like that. { x, of: what it is }
async function wireSample(kind, env, ctx, origin) {
  const idx = await medalIndex(env, ctx), recent = [...(idx?.recent || [])].filter(e => e.start && !e.off).sort((a, b) => b.match_id - a.match_id), said = e => `${squadTogether(e).short}, ${wireDay(e.start)}`, hist = () => Promise.all(squadIds.map(id => hxRowsFor(id, env, ctx, false).catch(() => null)));
  if (NEWS_GAMES.includes(kind)) {
    let e = recent.find(e => gameNews(e).includes(kind) && (kind !== "game" || gameNews(e).length === 1)) || (kind === "game" ? recent[0] : null);
    if (!e) {   // longer ago than the last games: put together again from everybody's own history
      const H = await hist(), entry = mid => { const rows = squadIds.map((id, i) => { const r = H[i]?.rows.find(r => r.id === String(mid)); return r && { id, hero_id: r.hero, k: r.k, d: r.d, a: r.a, rating: r.rating, won: r.won ? 1 : 0, ns: r.ns ? 1 : 0, start: r.start, dur: r.dur, new: BADGES_V2.filter(b => String(idx?.firsts?.[id]?.[b.id]?.[0]) === String(mid)).map(b => b.id) }; }).filter(Boolean); return rows.length ? { match_id: num(mid), start: rows[0].start, dur_s: rows[0].dur, rows } : null; };
      const L = kind === "legendary" || kind === "rare" ? squadIds.flatMap(id => BADGES_V2.filter(b => b.tier === kind && idx?.firsts?.[id]?.[b.id]).map(b => idx.firsts[id][b.id])).sort((a, b) => num(b[2]) - num(a[2])).map(f => f[0]) : H.flatMap(h => (h?.rows || []).filter(r => (r.mode === 0 || r.mode === 1) && !r.ns && !r.off && r.rating != null && (kind === "great" ? r.rating >= houseRule("s_tier") : r.rating <= houseRule("low_tier")))).sort((a, b) => b.start - a.start).map(r => r.id);
      for (const mid of L.slice(0, 5)) if ((e = entry(mid))) break;
    }
    return e ? { x: wireGame(e, idx, kind, origin), of: said(e) } : null;
  }
  if (kind === "rank") {
    const kv = env.DEADLOCK_KV || env.KV, all = []; for (const id of squadIds) { let h = []; try { h = JSON.parse((await kv.get(`rank_history:${id}`)) || "[]").filter(realRankSnap); } catch (e) {} for (let i = 1; i < h.length; i++) if (rankMoved(h[i - 1], h[i])) all.push([id, h[i - 1], h[i]]); }
    const last = all.sort((a, b) => b[2].ts - a[2].ts)[0]; return last ? { x: wireRank(...last, idx, origin), of: `${wkName(last[0])}, ${wireDay(last[2].ts / 1000)}` } : null;
  }
  if (kind === "milestone") { const H = await hist(), last = H.flatMap((h, i) => h ? msCrossings(h.rows, Date.now() / 1000 - 200 * 86400).map(c => ({ id: squadIds[i], c, h })) : []).sort((a, b) => b.c.r.start - a.c.r.start)[0]; return last ? { x: wireMilestone(last.id, last.c, last.h.heroes, origin), of: `${wkName(last.id)}, ${wireDay(last.c.r.start)}` } : null; }
  if (kind === "weekly") { const rep = await buildWeeklyReport(env, ctx, "last"); return { x: wireWeekly(rep, origin, getLastFridayCheckpointSeconds()), of: "Last week's paper" }; }
  if (kind === "yearbook") { const A = await buildAlmanac(almanacYear(), env, ctx); return { x: { ...wireYearbook(A, origin, picStamp(idx)), at: Math.floor(Date.now() / 1000) }, of: Date.now() / 1000 < closesAt(A.year) ? `The book of ${A.year} so far` : `The book of ${A.year}` }; }
  if (kind === "memory") { const p = env.MEMORIES ? (await memReadIndex(env.MEMORIES)).idx.posts.sort((a, b) => b.at - a.at)[0] : null; return p ? { x: wireMemory(p, origin), of: `The newest one, by ${p.by || "somebody"}` } : null; }
  if (kind === "table") return { x: wireTable("imposter", "SQUAD", SQUAD_MAP[ADMIN_ACCOUNT], origin), of: "An example" };
  if (kind === "share") { const c = await discordCard("player", new URLSearchParams({ player: SQUAD_MAP[ADMIN_ACCOUNT] }), env, ctx, origin); return c.error ? null : { x: wireShare(c, SQUAD_MAP[ADMIN_ACCOUNT]), of: "“Post teacup's card” on teacup's page" }; }
  return null;
}
// One message for any part of the site: the same fields whether the site posts it or a BotGhost command asks for it.
// ============================================================
// THE ALMANAC: the squad's year in review
// ============================================================
// Shown as "the Yearbook". Site: /yearbook (the squad) and /yearbook/<name> (one player); /almanac still
// works. Bot: ?type=almanac_image[&player=] (or yearbook_image),
// ?type=discord_card&card=almanac[&player=] (or card=yearbook). Data: ?type=almanac[&year=2026].
// Built from every player's full match list (the same rows as the History tab), so the site and the
// bot always agree. Years run on the squad's clock (UTC+3). Nothing is written to KV: the answer is
// kept in memory for 10 minutes and in the edge cache for an hour.
const ALMANAC_COLORS = { "1226015871": "#C9A227", "1002625397": "#2B6FA8", "1530178825": "#A3262A", "771748301": "#3D8B4F", "1117534927": "#8A4FB5" };
// the year shown by default: this one, except in January, when last year's Almanac is still the news
const almanacYear = q => {
  const d = new Date(Date.now() + LOCAL_TZ_OFFSET_S * 1000), now = d.getUTCFullYear(), y = num(q);
  return y >= 2024 && y <= now ? y : d.getUTCMonth() === 0 ? now - 1 : now;
};
const almanacBounds = y => [Date.UTC(y, 0, 1) / 1000 - LOCAL_TZ_OFFSET_S, Date.UTC(y + 1, 0, 1) / 1000 - LOCAL_TZ_OFFSET_S];
const almanacLocal = s => { const d = new Date((s + LOCAL_TZ_OFFSET_S) * 1000); return { m: d.getUTCMonth(), h: d.getUTCHours(), day: d.toISOString().slice(0, 10), dow: d.getUTCDay() }; };
const ALMANAC_TTL = 600000;

function almanacPlayer(id, h, y0, y1, mc) {
  const name = SQUAD_MAP[id];
  const all = h.rows.filter(r => r.start >= y0 && r.start < y1 && !r.off).sort((a, b) => a.start - b.start);
  const real = all.filter(onRecord); // every game the in-game profile counts (Street Brawl too); custom lobbies are left out
  const sum = k => real.reduce((s, r) => s + (r[k] || 0), 0);
  // records use scored games only: a game Valve didn't score is neither a win nor a loss (it still counts as played)
  const scored = real.filter(r => !r.ns), won = r => r.won && !r.ns;
  const wins = scored.filter(r => r.won).length, rated = real.filter(r => r.rating != null);
  const art = hid => { const x = h.heroes[hid] || []; return { hero: x[0] || heroName(hid), card: x[1] || null, gloat: x[2] || x[1] || null, crit: x[3] || x[1] || null }; };
  const game = r => r ? { id: r.id, start: r.start, hero_id: r.hero, ...art(r.hero), k: r.k, d: r.d, a: r.a, rating: r.rating, won: !!r.won, ns: !!r.ns, mode: r.mode, souls: r.souls } : null;
  // heroes
  const byHero = new Map();
  for (const r of real) { const x = byHero.get(r.hero) || { id: r.hero, games: 0, wins: 0, sc: 0, rs: 0, rn: 0, k: 0, d: 0, a: 0 }; x.games++; x.wins += won(r) ? 1 : 0; x.sc += r.ns ? 0 : 1; if (r.rating != null) { x.rs += r.rating; x.rn++; } x.k += r.k; x.d += r.d; x.a += r.a; byHero.set(r.hero, x); }
  const heroes = [...byHero.values()].sort((a, b) => b.games - a.games || b.wins - a.wins)
    .map(x => ({ id: x.id, ...art(x.id), games: x.games, wins: x.wins, wr: x.sc ? x.wins / x.sc : 0, rating: x.rn ? Math.round(x.rs / x.rn * 10) / 10 : null, kda: Math.round((x.k + x.a) / Math.max(1, x.d) * 100) / 100 }));
  // streaks
  const streak = want => { let run = [], best = []; for (const r of scored) { if (!!r.won === want) { run.push(r); if (run.length > best.length) best = run.slice(); } else run = []; } return best.length ? { n: best.length, from: best[0].start, to: best.at(-1).start } : { n: 0 }; };
  // days, months, hours of the day
  const days = new Map(), months = Array.from({ length: 12 }, () => [0, 0, 0, 0]), clock = Array(24).fill(0), week = Array(7).fill(0);
  // months: [games, wins, hours, scored games]; days carry their losses so "(w–l)" never counts a forgiven game
  for (const r of real) { const L = almanacLocal(r.start); const d = days.get(L.day) || { day: L.day, games: 0, wins: 0, losses: 0 }; d.games++; d.wins += won(r) ? 1 : 0; d.losses += !r.ns && !r.won ? 1 : 0; days.set(L.day, d); months[L.m][0]++; months[L.m][1] += won(r) ? 1 : 0; months[L.m][3] += r.ns ? 0 : 1; clock[L.h]++; week[L.dow]++; }
  for (const r of real) months[almanacLocal(r.start).m][2] += r.dur / 3600;
  const busiest = [...days.values()].sort((a, b) => b.games - a.games || b.wins - a.wins)[0] || null;
  const bestMonth = months.map((m, i) => ({ m: i, g: m[3], w: m[1] })).filter(x => x.g >= 10).sort((a, b) => b.w / b.g - a.w / a.g)[0] || null;
  const night = real.length ? real.filter(r => almanacLocal(r.start).h < 5).length / real.length : 0;
  const favHour = clock.indexOf(Math.max(...clock));
  const best = rated.slice().sort((a, b) => b.rating - a.rating)[0], worst = rated.filter(r => r.dur >= 900).sort((a, b) => a.rating - b.rating)[0];
  const maxBy = k => real.slice().sort((a, b) => (b[k] || 0) - (a[k] || 0) || a.start - b.start)[0]; // the same number twice: the first time
  const ranked = real.filter(r => r.mode === 1);
  const medals = mc ? mc.badges.filter(b => { const x = b.players[name]; return x?.times && num(x.first_time) >= y0 && num(x.first_time) < y1; }).map(b => ({ id: b.id, name: b.name, tier: b.tier, at: b.players[name].first_time })) : [];
  return {
    id, name, photo: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL, color: ALMANAC_COLORS[id] || "#9C8763",
    games: real.length, wins, losses: scored.length - wins, not_scored: real.length - scored.length, wr: scored.length ? wins / scored.length : 0, brawls: all.filter(r => r.mode === 3).length, customs: all.filter(r => r.mode === 2).length,
    hours: Math.round(real.reduce((s, r) => s + r.dur, 0) / 360) / 10, k: sum("k"), d: sum("d"), a: sum("a"), souls: sum("souls"),
    kda: Math.round((sum("k") + sum("a")) / Math.max(1, sum("d")) * 100) / 100, mvps: real.filter(r => r.mvp === 1).length, keys: real.filter(r => r.mvp === 2).length,
    rating: rated.length ? Math.round(rated.reduce((s, r) => s + r.rating, 0) / rated.length * 10) / 10 : null,
    heroes_played: heroes.length, heroes: heroes.slice(0, 12), one_trick: heroes[0] && real.length ? heroes[0].games / real.length : 0,
    best_game: game(best), worst_game: game(worst), most_kills: game(maxBy("k")), most_assists: game(maxBy("a")),
    win_streak: streak(true), loss_streak: streak(false), busiest_day: busiest, best_month: bestMonth,
    months: months.map(([g, w, hrs, sc]) => [g, w, Math.round(hrs * 10) / 10, sc]), clock, week, night: Math.round(night * 1000) / 1000, fav_hour: real.length ? favHour : null,
    ranked: { games: ranked.length, wins: ranked.filter(won).length, losses: ranked.filter(r => !r.ns && !r.won).length, points: h.rows.filter(r => r.mode === 1 && !r.void && r.start >= y0 && r.start < y1).reduce((s, r) => s + (r.rp || 0), 0) },   // Valve's: a game off the books too
    medals, first: real[0]?.start || null, last: real.at(-1)?.start || null,
    _ids: new Map(real.map(r => [r.id, r])), _sc: new Map(scored.map(r => [r.id, r]))
  };
}

async function buildAlmanac(year, env, ctx) {
  const off = (await offGames(env)).key, key = `almanac:v5:${year}${off ? `:${off}` : ""}`, hit = memoryCache.get(key);
  if (hit && Date.now() - hit.t < (hit.sure === false ? 60000 : ALMANAC_TTL)) return hit.v;
  // A finished year is written down for good once the last games of December have come in (three days into January, one KV write):
  // from then on the book always opens the same, whatever happens to old matches, pictures and ranks
  const over = Date.now() / 1000 - closesAt(year), forGood = over > 3 * 86400 && env.DEADLOCK_KV ? `yearbook:final:${year}` : null;
  if (forGood) { const kept = await env.DEADLOCK_KV.get(forGood, "json").catch(() => null); if (kept?.squad) { memoryCache.set(key, { t: Date.now() + 36e5, v: kept }); return kept; } }
  // this year's is kept for 10 minutes
  const edge = await edgeGet(key), maxAge = year < almanacYear() ? 86400 : ALMANAC_TTL / 1000;
  if (edge?.generated_at && Date.now() / 1000 - edge.generated_at < maxAge) { memoryCache.set(key, { t: Date.now(), v: edge }); return edge; }
  const [y0, y1] = almanacBounds(year);
  const [hs, idx, peaks] = await Promise.all([
    Promise.all(squadIds.map(id => hxRowsFor(id, env, ctx).catch(() => null))),
    medalIndex(env, ctx).catch(() => null),
    getCachedLeaderboard("peak", env, ctx).catch(() => [])
  ]);
  const mc = idx ? buildMedalCase(idx) : null;
  const P = squadIds.map((id, i) => hs[i] ? almanacPlayer(id, hs[i], y0, y1, mc) : null).filter(Boolean);
  for (const p of P) { const pk = (Array.isArray(peaks) ? peaks : []).find(r => String(r.account_id) === p.id); p.peak = pk?.has_peak === false || /^Obscurus/.test(pk?.rank_name || "") ? null : pk?.rank_name || null; }
  // teammates: games where both played on the same side (same result), and the times they met as opponents
  const pairs = [];
  for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
    let g = 0, w = 0, opp = 0, oppA = 0;
    for (const [mid, r] of P[i]._sc) { const o = P[j]._sc.get(mid); if (!o) continue; if (!!r.won === !!o.won) { g++; w += r.won ? 1 : 0; } else { opp++; oppA += r.won ? 1 : 0; } }
    pairs.push({ a: P[i].name, b: P[j].name, games: g, wins: w, wr: g ? w / g : 0, opp, opp_a: oppA });
  }
  for (const p of P) {
    const mine = pairs.filter(x => x.a === p.name || x.b === p.name).map(x => ({ name: x.a === p.name ? x.b : x.a, games: x.games, wins: x.wins, wr: x.wr }));
    p.most_with = mine.slice().sort((a, b) => b.games - a.games)[0] || null;
    p.best_mate = mine.filter(x => x.games >= 20).sort((a, b) => b.wr - a.wr || b.games - a.games)[0] || null;
  }
  // the squad as one: every distinct game any of the five played
  const games = new Map();
  // res holds the scored results only: a game where nobody was scored is "not scored", neither a win nor a loss
  for (const p of P) for (const [mid, r] of p._ids) { const g = games.get(mid) || { start: r.start, dur: r.dur, who: [], res: new Set() }; g.who.push(p.name); if (!r.ns) g.res.add(r.won ? 1 : 0); games.set(mid, g); }
  const distinct = [...games.values()], together = distinct.filter(g => g.who.length >= 2 && g.res.size === 1);
  const stacks = [1, 2, 3, 4, 5].map(nn => { const x = distinct.filter(g => g.who.length === nn && g.res.size === 1); return { size: nn, games: x.length, wins: x.filter(g => g.res.has(1)).length }; });
  const lineups = new Map();
  for (const g of together) { if (g.who.length < 3) continue; const k = g.who.slice().sort((a, b) => a.localeCompare(b)).join("|"); const x = lineups.get(k) || { who: k.split("|"), games: 0, wins: 0 }; x.games++; x.wins += g.res.has(1) ? 1 : 0; lineups.set(k, x); }
  const months = Array.from({ length: 12 }, (_, m) => ({ m, total: distinct.filter(g => almanacLocal(g.start).m === m).length, by: Object.fromEntries(P.map(p => [p.name, p.months[m][0]])) }));
  const sq = {
    games: distinct.length, wins: distinct.filter(g => g.res.size === 1 && g.res.has(1)).length, civil: distinct.filter(g => g.res.size > 1).length, not_scored: distinct.filter(g => !g.res.size).length,
    hours: Math.round(P.reduce((s, p) => s + p.hours, 0)), k: P.reduce((s, p) => s + p.k, 0), a: P.reduce((s, p) => s + p.a, 0), souls: P.reduce((s, p) => s + p.souls, 0),
    mvps: P.reduce((s, p) => s + p.mvps, 0), medals: P.reduce((s, p) => s + p.medals.length, 0), together: together.length, together_wins: together.filter(g => g.res.has(1)).length,
    stacks, months, pairs: pairs.sort((a, b) => b.games - a.games),
    lineup_most: [...lineups.values()].sort((a, b) => b.games - a.games)[0] || null,
    lineup_best: [...lineups.values()].filter(x => x.games >= 15).sort((a, b) => b.wins / b.games - a.wins / a.games)[0] || null,
    best_duo: pairs.filter(x => x.games >= 30).sort((a, b) => b.wr - a.wr)[0] || null
  };
  sq.losses = sq.games - sq.wins - sq.civil - sq.not_scored;
  // the year's superlatives: ties name everyone level
  const top = (val, ok = () => true, low = false) => {
    const xs = P.filter(ok).map(p => ({ p, v: val(p) })).filter(x => x.v != null && Number.isFinite(x.v));
    if (!xs.length) return null;
    const bestV = low ? Math.min(...xs.map(x => x.v)) : Math.max(...xs.map(x => x.v));
    return { who: xs.filter(x => Math.abs(x.v - bestV) < 1e-9).map(x => x.p), v: bestV };
  };
  const fmtH = h => `${Math.round(h)} h`, pctS = v => `${Math.round(v * 100)}%`;
  const awards = [];
  // an award everyone shares (or nobody earned) says nothing, so it's left out
  const add = (key, title, t0, big, detail, artOf, shame = false) => { if (!t0 || !t0.who.length || t0.who.length > 3 || !t0.v) return; awards.push({ key, title, who: t0.who.map(p => p.name), big: big(t0.v, t0.who[0]), detail: detail(t0.v, t0.who[0]), art: artOf ? artOf(t0.who[0]) : t0.who[0].photo, shame }); };
  const bestG = top(p => p.best_game?.rating ?? null);
  add("goty", "Game of the year", bestG, v => `${v.toFixed(1)}%`, (v, p) => `${p.best_game.hero} · ${p.best_game.k}/${p.best_game.d}/${p.best_game.a}`, p => p.best_game.won ? p.best_game.gloat : p.best_game.crit);
  if (bestG && awards.at(-1)?.key === "goty") awards.at(-1).match_id = bestG.who[0].best_game.id;
  add("grinder", "The grinder", top(p => p.games), v => `${fmtNum(v)}`, () => "games played", null);
  add("nolife", "No life", top(p => p.hours), v => fmtH(v), () => "in game this year", null);
  add("closer", "The closer", top(p => p.wr, p => p.games >= 100), v => pctS(v), (v, p) => `win rate · ${p.wins}–${p.losses}`, null);
  add("mvp", "MVP machine", top(p => p.mvps), v => `${v} MVP`, () => "end-of-game MVPs", null);
  add("killer", "Kill collector", top(p => p.k), v => fmtNum(v), () => "kills", null);
  add("angel", "Guardian angel", top(p => p.a), v => fmtNum(v), () => "assists", null);
  add("streak", "Unstoppable", top(p => p.win_streak.n), v => `${v} W`, () => "wins in a row", null);
  add("hoarder", "Hero hoarder", top(p => p.heroes_played), v => `${v}`, () => "different heroes", null);
  add("onetrick", "One-trick", top(p => p.one_trick, p => p.games >= 50), v => pctS(v), (v, p) => `of games on ${p.heroes[0]?.hero}`, p => p.heroes[0]?.gloat);
  add("owl", "Night owl", top(p => p.night, p => p.games >= 50), v => pctS(v), () => "of games after midnight", null);
  add("medals", "Medal hunter", top(p => p.medals.length), v => `${v}`, () => "medals unlocked", null);
  add("tilt", "Heartbreak hotel", top(p => p.loss_streak.n), v => `${v} L`, () => "losses in a row", null, true);
  add("deaths", "Respawn enthusiast", top(p => p.d / Math.max(1, p.games)), v => v.toFixed(1), () => "deaths a game", null, true);
  // the years with enough games to fill a book (they stand on the shelf)
  const years = [];
  for (let y = 2024, end = new Date(Date.now() + LOCAL_TZ_OFFSET_S * 1000).getUTCFullYear(); y <= end; y++) { const [a, b] = almanacBounds(y), ids = new Set(); for (const h of hs) for (const r of h?.rows || []) if (r.start >= a && r.start < b) ids.add(r.id); if (ids.size >= 50) years.push({ year: y, games: ids.size }); }
  const out = { year, generated_at: Math.floor(Date.now() / 1000), from: y0, to: y1, years, squad: sq, awards, players: P.map(({ _ids, ...p }) => p) };
  const sure = offSure(off); if (forGood && hs.every(Boolean) && sq.games >= 50 && sure) await env.DEADLOCK_KV.put(forGood, JSON.stringify(out)).catch(e => console.log("yearbook", e.message));
  memoryCache.set(key, { t: Date.now(), v: out, sure });
  if (sure) { if (ctx?.waitUntil) ctx.waitUntil(edgePut(key, out)); else await edgePut(key, out); }
  return out;
}

// ---- the Almanac as bot pictures (2400 x 1200, same look as every other poster) ----
const MONTHS3 = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
function almanacTiles(kit, x, y, w, h, tiles) {
  const { K, T, SERIF, MONO } = kit, gap = 20, tw = (w - gap * (tiles.length - 1)) / tiles.length;
  let s = "";
  tiles.forEach(([label, big, sub, col], i) => {
    const tx = x + i * (tw + gap);
    s += `<rect x="${tx + 4}" y="${y + 5}" width="${tw}" height="${h}" rx="12" fill="#3B2A1A" opacity="0.2"/><rect x="${tx}" y="${y}" width="${tw}" height="${h}" rx="12" fill="${K.card}" stroke="${K.brass}" stroke-width="2.5"/>`
      + `<rect x="${tx}" y="${y}" width="${tw}" height="7" rx="3.5" fill="${col || K.brass}"/>`
      + T(tx + tw / 2, y + 38, label, { anchor: "middle", size: 21, fill: K.muted, ls: 3 })
      + T(tx + tw / 2, y + 98, big, { anchor: "middle", font: MONO, size: big.length > 8 ? 46 : big.length > 6 ? 52 : 58, fill: col && col !== K.brass ? col : K.ink })
      + (sub ? T(tx + tw / 2, y + h - 16, sub, { anchor: "middle", size: 21, weight: "normal", fill: K.faint }) : "");
  });
  return s;
}
async function buildAlmanacSvg(year, playerId, env, ctx) {
  const A = await buildAlmanac(year, env, ctx), kit = posterKit(), { K, T, cut, sunburst, photo, bust, bar, avatar, SERIF, MONO } = kit;
  const pct = v => `${Math.round(v * 100)}%`;
  if (!playerId) {
    const sq = A.squad, P = A.players;
    const want = {};
    P.forEach(p => { want[`p:${p.id}`] = { url: p.photo, w: 520 }; if (p.heroes[0]?.card) want[`h:${p.id}`] = { url: p.heroes[0].card, w: 160 }; });
    A.awards.slice(0, 8).forEach((a, i) => { if (a.art) want[`a:${i}`] = { url: a.art, w: 360 }; });
    const imgs = await posterImages(env, want);
    let s = kit.header("THE FAIRFAX YEARBOOK", `${year} · every game the five of us played`, [posterDate(), `${fmtNum(sq.games)} games`]);
    s += almanacTiles(kit, PM, 186, PW - 2 * PM, 150, [["GAMES", fmtNum(sq.games), `${sq.together} together`], ["RECORD", `${fmtNum(sq.wins)}–${fmtNum(sq.losses)}`, sq.games ? `${pct(sq.wins / Math.max(1, sq.wins + sq.losses))} wins` : ""], ["HOURS", fmtNum(sq.hours), "between us"],
      ["KILLS", fmtNum(sq.k), `${fmtNum(sq.a)} assists`], ["MVPS", fmtNum(sq.mvps), "end-of-game"], ["MEDALS", fmtNum(sq.medals), "unlocked this year"]]);
    // five player cards
    const top = 356, ch = 404, gap = 24, cw = (PW - 2 * PM - gap * 4) / 5;
    P.forEach((p, i) => {
      const x = PM + i * (cw + gap), ph = 262;
      // the whole bust (never a cropped face), standing on the player's own colour
      s += `<rect x="${x + 5}" y="${top + 6}" width="${cw}" height="${ch}" rx="12" fill="#3B2A1A" opacity="0.24"/><rect x="${x}" y="${top}" width="${cw}" height="${ch}" rx="12" fill="${K.card}" stroke="${p.color}" stroke-width="4"/>`
        + sunburst(x + 12, top + 12, cw - 24, ph, p.color, 8) + bust(imgs[`p:${p.id}`], x + 12, top + 18, cw - 24, ph - 6, 8)
        + T(x + cw / 2, top + ph + 56, cut(p.name, 12), { anchor: "middle", font: SERIF, size: 42 })
        + T(x + cw / 2, top + ph + 88, `${fmtNum(p.games)} games · ${fmtNum(Math.round(p.hours))} h`, { anchor: "middle", size: 24, fill: K.muted })
        + bar(x + 28, top + ph + 102, cw - 56, 12, p.wr, p.color) + T(x + cw / 2, top + ph + 134, `${pct(p.wr)} wins · ${p.mvps} MVP`, { anchor: "middle", size: 22, weight: "normal", fill: K.faint });
      if (p.heroes[0]) s += avatar(imgs[`h:${p.id}`], p.heroes[0].hero, x + 46, top + 46, 28, p.color);
    });
    // the year's superlatives
    const ay = top + ch + 24, ah = PH - 64 - ay, cols = 4, agap = 20, aw = (PW - 2 * PM - agap * (cols - 1)) / cols, rowH = (ah - agap) / 2;
    A.awards.slice(0, 8).forEach((a, i) => {
      const x = PM + (i % cols) * (aw + agap), y = ay + Math.floor(i / cols) * (rowH + agap), pw = Math.round(rowH * 0.95);
      s += `<rect x="${x}" y="${y}" width="${aw}" height="${rowH}" rx="10" fill="${K.card}" stroke="${a.shame ? K.loss : K.brass}" stroke-width="2.5"/>`
        + sunburst(x + 8, y + 8, pw, rowH - 16, a.shame ? "#B8382B" : "#C8A24A", 6) + bust(imgs[`a:${i}`], x + 8, y + 12, pw, rowH - 20, 6)
        + T(x + pw + 24, y + 34, a.title.toUpperCase(), { size: 19, ls: 2.5, fill: a.shame ? K.loss : K.brass })
        + T(x + pw + 24, y + 86, cut(a.big, 10), { font: MONO, size: 44, fill: a.shame ? K.loss : K.ink })
        + T(x + pw + 24, y + 122, cut(a.who.join(" & "), 18), { font: SERIF, size: 28 })
        + T(x + pw + 24, y + rowH - 14, cut(a.detail, 28), { font: SERIF, italic: true, weight: "normal", size: 19, fill: K.muted });
    });
    return kit.finish(s);
  }
  const p = A.players.find(x => x.id === playerId);
  if (!p) return errorCardSvg("No games this year", "");
  const want = { p: { url: p.photo, w: 640 } };
  p.heroes.slice(0, 3).forEach((h, i) => { if (h.gloat) want[`h${i}`] = { url: h.gloat, w: 520 }; });
  const imgs = await posterImages(env, want);
  let s = kit.header("THE FAIRFAX YEARBOOK", `${p.name}'s ${year} · every game on record`, [posterDate(), `${fmtNum(p.games)} games`]);
  const y = 190, hgt = PH - 70 - y;
  s += `<rect x="${PM}" y="${y}" width="540" height="${hgt}" rx="14" fill="${K.leather}"/>` + sunburst(PM + 14, y + 14, 512, hgt - 150, p.color, 10) + bust(imgs.p, PM + 14, y + 14, 512, hgt - 150, 10)
    + `<rect x="${PM}" y="${y}" width="540" height="${hgt}" rx="14" fill="none" stroke="${p.color}" stroke-width="6"/>`
    + T(PM + 270, y + hgt - 76, cut(p.name, 12), { anchor: "middle", font: SERIF, size: 72, fill: K.white })
    + T(PM + 270, y + hgt - 30, cut(p.peak ? `Season peak ${p.peak}` : `${p.heroes_played} heroes played`, 30), { anchor: "middle", size: 26, fill: K.brassLt });
  const rx = PM + 540 + 32, rw = PW - PM - rx;
  s += almanacTiles(kit, rx, y, rw, 150, [["GAMES", fmtNum(p.games), `${fmtNum(Math.round(p.hours))} hours`], ["WIN RATE", pct(p.wr), `${p.wins}–${p.losses}`], ["K / D / A", `${fmtNum(p.k)}`, `${fmtNum(p.d)} d · ${fmtNum(p.a)} a`],
    ["AVG RATING", p.rating != null ? `${p.rating.toFixed(1)}%` : "—", `KDA ${p.kda.toFixed(2)}`], ["MVPS", fmtNum(p.mvps), `${p.keys} key player`], ["MEDALS", fmtNum(p.medals.length), "unlocked"]]);
  // top three heroes, whole bust
  const hy = y + 172, hh = 370, hg = 24, hw = (rw - hg * 2) / 3;
  p.heroes.slice(0, 3).forEach((h, i) => {
    const x = rx + i * (hw + hg);
    s += `<rect x="${x}" y="${hy}" width="${hw}" height="${hh}" rx="12" fill="${K.leather}"/>` + sunburst(x + 10, hy + 10, hw - 20, hh - 20, i === 0 ? "#D4A62A" : "#8A6A3E", 8) + bust(imgs[`h${i}`], x + 10, hy + 14, hw - 20, hh - 122, 8)
      + `<rect x="${x}" y="${hy + hh - 108}" width="${hw}" height="108" fill="#1C140D" opacity="0.82"/><rect x="${x}" y="${hy}" width="${hw}" height="${hh}" rx="12" fill="none" stroke="${i === 0 ? K.gold : K.brass}" stroke-width="${i === 0 ? 5 : 3}"/>`
      + T(x + 24, hy + 48, `#${i + 1}`, { font: SERIF, size: 40, fill: K.brassLt })
      + T(x + 24, hy + hh - 66, cut(h.hero, 16), { font: SERIF, size: 40, fill: K.white })
      + T(x + 24, hy + hh - 24, `${h.games} games · ${pct(h.wr)} wins${h.rating != null ? ` · ${h.rating.toFixed(0)}%` : ""}`, { size: 24, weight: "normal", fill: "#E6D8BD" });
  });
  // months
  const my = hy + hh + 24, mh = PH - 64 - my, mw = Math.round(rw * 0.6);
  s += `<rect x="${rx}" y="${my}" width="${mw}" height="${mh}" rx="12" fill="${K.card}" stroke="${K.rule}" stroke-width="2"/>` + T(rx + 24, my + 40, "THE YEAR, MONTH BY MONTH", { size: 22, ls: 3, fill: K.muted });
  const maxG = Math.max(1, ...p.months.map(m => m[0])), bw = (mw - 48) / 12, bh = mh - 110;
  p.months.forEach(([g, w], i) => {
    const bx = rx + 24 + i * bw, h0 = g ? Math.max(6, bh * g / maxG) : 0, wr = g ? w / g : 0;
    s += `<rect x="${(bx + 6).toFixed(1)}" y="${(my + 64 + bh - h0).toFixed(1)}" width="${(bw - 12).toFixed(1)}" height="${h0.toFixed(1)}" rx="4" fill="${wr >= 0.52 ? K.win : wr <= 0.48 ? K.loss : K.brass}" opacity="0.85"/>`
      + (g ? T(bx + bw / 2, my + 58 + bh - h0, String(g), { anchor: "middle", size: 18, fill: K.muted }) : "")
      + T(bx + bw / 2, my + mh - 18, MONTHS3[i], { anchor: "middle", size: 18, weight: "normal", fill: K.faint });
  });
  // highlights
  const lx = rx + mw + 24, lw = rw - mw - 24;
  s += `<rect x="${lx}" y="${my}" width="${lw}" height="${mh}" rx="12" fill="${K.card}" stroke="${K.rule}" stroke-width="2"/>`;
  const dayTxt = s0 => new Date((s0 + LOCAL_TZ_OFFSET_S) * 1000).toUTCString().slice(5, 11).replace(/^0/, "");
  const lines = [
    ["BEST GAME", p.best_game ? `${p.best_game.rating.toFixed(1)}% · ${p.best_game.hero}` : "—"],
    ["LONGEST RUN", p.win_streak.n ? `${p.win_streak.n} wins in a row` : "—"],
    ["BUSIEST DAY", p.busiest_day ? `${p.busiest_day.games} games · ${dayTxt(Date.parse(p.busiest_day.day) / 1000 - LOCAL_TZ_OFFSET_S + 43200)}` : "—"],
    ["BEST TEAMMATE", p.best_mate ? `${p.best_mate.name} · ${pct(p.best_mate.wr)} in ${p.best_mate.games}` : p.most_with ? `${p.most_with.name} · ${p.most_with.games} games` : "—"]
  ];
  const lh = (mh - 30) / lines.length;
  lines.forEach(([k, v], i) => { const ly = my + 22 + i * lh; s += T(lx + 24, ly + 30, k, { size: 20, ls: 3, fill: K.brass }) + T(lx + 24, ly + 70, cut(v, Math.floor((lw - 40) / 17)), { size: 32 }); });
  return kit.finish(s);
}

async function discordCard(card, q, env, ctx, origin = PUBLIC_ORIGIN) {
  const idx = await medalIndex(env, ctx).catch(() => null), stamp = picStamp(idx);
  const img = path => posterImageUrl(origin, path, stamp);
  const P = x => { const id = x ? resolveSquadIdentifier(String(x)) : null; return id && SQUAD_MAP[id] ? { id, name: SQUAD_MAP[id], q: encodeURIComponent(SQUAD_MAP[id]) } : null; };
  const out = (o) => ({ kind: "share", color: 0xD4A62A, image_2: "", answer: "", content: "", ...o });
  if (card === "match") {
    // no match id (a slash command with just a name): that player's newest squad game, or the squad's newest
    const who = P(q.get("player")), recent = (idx?.recent || []).slice().sort((a, b) => num(b.start) - num(a.start));
    let mid = String(q.get("match") || "").replace(/\D/g, "");
    if (!mid) mid = String((who ? recent.find(x => (x.rows || []).some(r => String(r.id) === who.id)) : recent[0])?.match_id || "");
    if (!mid) return { error: "Pass match=<id> or player=<name>." };
    const e = (idx?.recent || []).find(x => String(x.match_id) === mid);
    const g = e ? siteGameEntry(e, {}, await notScoredSet(env, ctx).catch(() => new Set())) : null, focus = who || (g ? P(g.rows[0]?.name) : null), urls = gameImageUrls(mid, focus?.id, origin);
    const lines = g ? g.rows.map(r => `**${r.name}** · ${r.hero} · ${r.k}/${r.d}/${r.a} · **${Number(r.rating).toFixed(1)}** ${r.grade}`) : [];
    return out({ title: g ? `${g.result === "win" ? "🏆 Win" : g.result === "loss" ? "💀 Loss" : g.result === "not_scored" ? "Not scored (loss forgiven)" : "⚔️ Squad vs squad"} · ${g.together} · ${g.duration}` : `Match ${mid}`,
      description: lines.join("\n"), image: urls.image, url: `${SITE_ORIGIN}/match/${mid}${focus ? `/${encodeURIComponent(focus.name.toLowerCase())}` : ""}`,
      color: g?.result === "win" ? 0x2F6B3F : g?.result === "loss" ? 0x9A2B22 : g?.result === "not_scored" ? 0x6A5E4C : 0xD4A62A, footer: `Match ${mid}` });
  }
  if (["player", "week", "medals", "history"].includes(card)) {
    const p = P(q.get("player")); if (!p) return { error: `Pass player=<${Object.values(SQUAD_MAP).join("|")}>.` };
    const cur = q.get("week") === "current";
    const m = { player: [`type=player_card_svg&player=${p.q}`, `🗂️ ${p.name}'s file`, `/p/${p.name.toLowerCase()}`],
      week: [`type=week_svg&player=${p.q}${cur ? "&week=current" : ""}`, `📅 ${p.name}'s week${cur ? " so far" : ""}`, `/p/${p.name.toLowerCase()}/week`],
      medals: [`type=badge_svg&player=${p.q}&page=1`, `🎖️ ${p.name}'s medal case`, `/p/${p.name.toLowerCase()}/album`],
      history: [`type=history_svg&player=${p.q}&page=1`, `📜 ${p.name}'s last games`, `/p/${p.name.toLowerCase()}`] }[card];
    const words = async () => {
      if (card === "week") { const w = (await buildWeeklyReport(env, ctx, cur ? "current" : "last")).players[p.id]; return w?.games ? `**${w.games}** games, **${w.wins}** won and **${w.games - w.wins}** lost, **${w.avg.toFixed(1)}%** on average.` : "No games this week."; }
      if (card === "medals") { const f = idx?.firsts?.[p.id] || {}, own = BADGES_V2.filter(b => f[b.id]), n = t => own.filter(b => b.tier === t).length; return `**${own.length}** of ${BADGES_V2.length} medals: **${n("legendary")}** legendary, **${n("rare")}** rare, **${n("uncommon")}** uncommon and **${n("common")}** common.`; }
      const rows = (await hxRowsFor(p.id, env, ctx, false)).rows, some = card === "history" ? rows.slice().sort((a, b) => b.start - a.start).filter(r => (r.mode === 0 || r.mode === 1) && !r.off).slice(0, 20) : rows, S = dcSummary(some), pct = `${Math.round(S.wr * 100)}%`; if (!S.games) return "No games yet.";
      return card === "history" ? `The last **${S.games}** games: **${pct}** won, **${S.rating.toFixed(1)}%** on average, **${S.k.toFixed(1)}** kills a game.` : `**${fmtNum(S.games)}** games, **${pct}** won, **${S.rating.toFixed(1)}%** on average. Best game **${S.best.toFixed(1)}%**, longest run **${S.streak}** wins in a row.`;
    };
    return out({ title: m[1], description: await siteTimeout(words(), 6000, "") || `Everything about ${p.name} on one card.`, image: card === "history" ? posterImageUrl(origin, m[0], stamp, { bucketMs: 3600000, q: 82 }) : img(m[0]), url: SITE_ORIGIN + m[2], footer: "Fairfax squad ledger" });
  }
  if (card === "board") {
    const b = String(q.get("board") || "squad").toLowerCase(); if (!POSTER_BOARDS[b] || b.startsWith("weekly_report") || b === "weekly_funny") return { error: "Unknown board." };
    return out({ title: `📊 ${POSTER_BOARDS[b]}`, description: SITE_BOARD_SUB[b] || "How the five of us stand.", image: img(`type=leaderboard_svg&board=${b}`), url: `${SITE_ORIGIN}/boards/${b}`, footer: "Fairfax squad ledger" });
  }
  if (card === "weekly") {
    const which = q.get("week") === "current" ? "current" : "last", rep = await buildWeeklyReport(env, ctx, which), pl = buildWeeklyPost(rep, origin, which === "last" ? getLastFridayCheckpointSeconds() : stamp);
    const e = pl.embeds[0];
    return out({ kind: "weekly", title: which === "current" ? `📰 ${rep.title} (so far)` : e.title, description: e.description, image: e.image.url, image_2: pl.embeds[1]?.image?.url || "", url: `${SITE_ORIGIN}/weekly${which === "current" ? "/current" : ""}`, color: e.color, footer: e.footer?.text || "" });
  }
  if (card === "build") {
    const b = await findBuild(q.get("id"), env, ctx); if (!b) return { error: "No such build. Pass id= (the letters at the end of its link)." };
    const lib = await buildItemLibrary(env, ctx).catch(() => null), nmOf = Object.fromEntries((lib?.items || []).map(x => [String(x.id), x.name]));
    return out({ title: `${b.name} · ${heroName(b.hero)}`, description: b.cats.filter(c => c.i.length && !c.o).slice(0, 4).map(c => `**${c.n || "Items"}** ${c.i.slice(0, 9).map(x => nmOf[String(x[0])]).filter(Boolean).join(", ")}${c.i.length > 9 ? "…" : ""}`).join("\n").slice(0, 900),
      image: posterImageUrl(origin, `type=build_svg&id=${b.id}&e=${b.upd}`, 0, { bucketMs: 864e5 * 30 }), url: `${SITE_ORIGIN}/b/${b.id}`, footer: b.by ? `Build by ${b.by}` : "Build from the game" });
  }
  if (card === "vs") {
    const a = P(q.get("a")), b = P(q.get("b")); if (!a || !b || a.id === b.id) return { error: "Pass a= and b= (two different names)." };
    const v = await dcVsData(a.id, b.id, env, ctx), J = v.J, n2 = J.same.length;
    const lead = v.wa === v.wb ? "Dead even on the tape" : `${v.wa > v.wb ? a.name : b.name} takes the tape ${Math.max(v.wa, v.wb)}–${Math.min(v.wa, v.wb)}`;
    return out({ title: `⚔️ ${a.name} vs ${b.name}`, description: [`**${lead}**`, n2 ? `🤝 Together **${J.wins}–${n2 - J.wins}** (${Math.round(100 * J.wins / n2)}%)` : "🤝 No games together yet",
      J.duelN ? `⭐ Rating duel **${J.duelA}–${J.duelB}**` : "", J.opp.length ? `🥊 Opposite sides **${J.oppA}–${J.opp.length - J.oppA}**` : ""].filter(Boolean).join("\n"),
      image: img(`type=vs_svg&a=${a.q}&b=${b.q}`), url: `${SITE_ORIGIN}/vs/${a.name.toLowerCase()}/${b.name.toLowerCase()}`, footer: "Head to head · Fairfax" });
  }
  if (card === "records") {
    const R = await dcRecords(env, ctx), good = R.filter(x => !x.shame);
    return out({ title: "The record book", description: good.map(x => `**${x.title}** · ${x.txt} · ${x.who.join(" & ")}`).join("\n"), image: posterImageUrl(origin, "type=records_svg", stamp, { bucketMs: 1800000 }), url: `${SITE_ORIGIN}/boards/book`, footer: "Fairfax squad ledger" });
  }
  if (card === "pulse") {
    const d = await dcPulseData(env, ctx);
    const hot = d.P.filter(x => x.streak >= 3).map(x => `${x.won ? "🔥" : "🧊"} **${x.name}** ${x.won ? "W" : "L"}${x.streak}`);
    const lines = [hot.length ? hot.join(" · ") : "", ...d.hits.map(x => `🎉 **${SQUAD_MAP[x.id]}** hit ${dcMsFmt(x.key, x.at)} ${x.unit}`), ...d.ahead.slice(0, 2).map(x => `⏳ **${SQUAD_MAP[x.id]}** is ${dcMsFmt(x.key, x.left)} ${x.unit} from ${dcMsFmt(x.key, x.next)} ${x.unit}`),
      ...d.near.slice(0, 2).map(e => `🎖️ **${e.nm}** is ${e.x.best} of ${e.x.goal} from ${e.b.name}`)].filter(Boolean);
    return out({ title: "💓 Squad pulse", description: lines.join("\n"), image: posterImageUrl(origin, "type=pulse_svg", stamp, { bucketMs: 1800000 }), url: `${SITE_ORIGIN}/`, footer: "Fairfax squad ledger" });
  }
  if (card === "almanac" || card === "yearbook") {   // the Yearbook (was the Almanac): both names work
    const year = almanacYear(q.get("year")), p = q.get("player") ? P(q.get("player")) : null;
    if (q.get("player") && !p) return { error: `Pass player=<${Object.values(SQUAD_MAP).join("|")}> or leave it out for the squad.` };
    const A = await buildAlmanac(year, env, ctx), pct = v => `${Math.round(v * 100)}%`, at = year === almanacYear() ? "" : `/${year}`;
    const path = `type=almanac_svg&year=${year}${p ? `&player=${p.q}` : ""}`, img2 = posterImageUrl(origin, path, stamp, { bucketMs: 3600000 });
    if (!p) {
      const sq = A.squad;
      return out({ title: `📰 The Fairfax Yearbook · ${year}`, description: [`**${fmtNum(sq.games)}** games · **${fmtNum(sq.wins)}–${fmtNum(sq.losses)}** · **${fmtNum(sq.hours)}** hours between us`,
        ...A.awards.slice(0, 6).map(a => `${a.shame ? "🍅" : "🏅"} **${a.title}** · ${a.who.join(" & ")} · ${a.big}`)].join("\n"), image: img2, url: `${SITE_ORIGIN}/yearbook${at}`, footer: `The Fairfax Yearbook · ${year}` });
    }
    const x = A.players.find(r => r.id === p.id);
    if (!x) return { error: `${p.name} has no games in ${year}.` };
    return out({ title: `📰 ${p.name}'s ${year}`, description: [`**${fmtNum(x.games)}** games · **${pct(x.wr)}** wins · **${fmtNum(Math.round(x.hours))}** hours`,
      x.heroes[0] ? `🦸 Most played: **${x.heroes[0].hero}** (${x.heroes[0].games} games, ${pct(x.heroes[0].wr)})` : "", x.best_game ? `⭐ Best game: **${x.best_game.rating.toFixed(1)}%** on ${x.best_game.hero}` : "",
      x.win_streak.n ? `🔥 Longest run: **${x.win_streak.n}** wins in a row` : "", x.best_mate ? `🤝 Best teammate: **${x.best_mate.name}** (${pct(x.best_mate.wr)} in ${x.best_mate.games})` : ""].filter(Boolean).join("\n"),
      image: img2, url: `${SITE_ORIGIN}/yearbook${at}/${p.name.toLowerCase()}`, color: parseInt((x.color || "#D4A62A").slice(1), 16), footer: `The Fairfax Yearbook · ${year}` });
  }
  if (card === "whose") {
    const p = await dcWhosePick(env, ctx, q.get("player"), String(q.get("match") || "").replace(/\D/g, ""));
    if (!p) return { error: "No games to pick from." };
    const name = SQUAD_MAP[p.id], hero = p.heroes[p.r.hero]?.[0] || "?", path = `type=whose_svg&player=${encodeURIComponent(name)}&match=${p.r.id}`;
    return out({ title: "🕵️ Whose game was this?", description: `${hero} · ${p.r.k}/${p.r.d}/${p.r.a}${p.r.rating != null ? ` · ${p.r.rating.toFixed(1)}%` : ""} · ${p.r.won ? "win" : "loss"}\nAnswer: ||${name}||`,
      image: posterImageUrl(origin, path, 0, { bucketMs: 864e5 * 365 }), answer: name, answer_spoiler: `||${name}||`, reveal_image: posterImageUrl(origin, `${path}&reveal=1`, 0, { bucketMs: 864e5 * 365 }),
      url: `${SITE_ORIGIN}/play/whose`, color: 0x7A3F98, footer: "Whose game? · play it on fairfaxstats.com" });
  }
  return { error: `Unknown card "${card}". Cards: match, player, week, medals, history, board, weekly, vs, pulse, records, whose, build, yearbook (or almanac).` };
}
// (a message with an empty text, small print or picture is refused by Discord as a whole, so a card always has all of them)
const dcFields = c => ({ ...c, title: c.title || "Fairfax", description: c.description || "fairfaxstats.com", footer: c.footer || "Fairfax squad ledger", url: c.url || SITE_ORIGIN, image: c.image || `${SITE_ORIGIN}${ART}icon-512.png`, color: String(c.color ?? ""), color_int: c.color ?? null, color_hex: c.color != null ? "#" + Number(c.color).toString(16).padStart(6, "0").toUpperCase() : "" });
async function handleDiscordCard(url, env, ctx, headers) {
  const c = await discordCard(String(url.searchParams.get("card") || "").toLowerCase(), url.searchParams, env, ctx, url.origin);
  if (c.error) return new Response(JSON.stringify(c), { status: 400, headers });
  return new Response(JSON.stringify(dcFields(c)), { headers: { ...headers, "Cache-Control": "no-store" } });
}
async function handleDiscordPost(request, env, ctx, headers) {
  const bad = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { ...headers, "Cache-Control": "no-store" } });
  if (request.method !== "POST") return bad(405, "Use POST.");
  const u = await sessionUser(request, env); if (!u) return bad(401, "Sign in with Discord to post to the squad's channel.");
  const B = await siteBook(env), hook = isTestSite(env) ? readCookie(request, HOOK_COOKIE) : undefined; if (!mayDo(B, "discord", u)) return bad(403, NOT_YOURS);
  if (!newsSince(B, "share")) return bad(409, "Posting from the site is switched off for now."); if (isTestSite(env) && !hook) return bad(409, "On the test site this only works in the browser the webhook was pasted in.");
  const last = memoryCache.get(`dcpost:${u.id}`); if (last && Date.now() - last < ruleOf(B, "share_wait") * 1000) return bad(429, `Easy. One post every ${ruleOf(B, "share_wait")} seconds.`);
  const body = await request.json().catch(() => ({})), q = new URLSearchParams(Object.entries(body || {}).filter(([, v]) => v != null && typeof v !== "object").map(([k, v]) => [k, String(v)]));
  const c = await discordCard(String(body?.card || "").toLowerCase(), q, env, ctx, isTestSite(env) ? new URL(request.url).origin : PUBLIC_ORIGIN); if (c.error) return bad(400, c.error);
  memoryCache.set(`dcpost:${u.id}`, Date.now()); const r = await wireAsk(env, { a: "send", kind: "share", key: `hand:${Date.now().toString(36)}:${u.name.toLowerCase()}`, x: wireShare(c, u.name), most: ruleOf(B, "share_day"), hook });
  if (r.skip || r.error) memoryCache.delete(`dcpost:${u.id}`); return r.ok ? new Response(JSON.stringify({ posted: true, title: wireWords(c.title) }), { headers: { ...headers, "Cache-Control": "no-store" } }) : bad(r.status || 502, r.skip ? "Posting from the site is switched off for now." : r.error || "Discord didn't take it. Try again in a minute.");
}

// ============================================================
// WHO'S WHO: the five sign in with Discord, everybody else can join the party games as a guest
// ============================================================
// /auth/discord sends you to Discord; Discord sends you back to /auth/discord/callback with a code;
// the worker swaps it for your Discord user id and, if that id is one of the squad's, sets a signed
// session cookie (HttpOnly, Secure, SameSite=Lax, 90 days). No passwords are stored anywhere.
// Needs: DISCORD_CLIENT_ID (wrangler.jsonc vars), secrets DISCORD_CLIENT_SECRET and SESSION_SECRET.
// Until those exist, the site keeps working the old way (upload password).
const SESSION_COOKIE = "ffx_s", SESSION_DAYS = 90, ADMIN_ACCOUNT = "1226015871"; // teacup
const HOOK_COOKIE = "ffx_wh";   // the test site only: the webhook stays in the browser it was pasted in (see server/post.mjs)
const authConfigured = env => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.SESSION_SECRET);
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uText = s => b64u(new TextEncoder().encode(s));
const unb64uText = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)));
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}
async function makeSession(env, accountId, discordId) {
  const body = b64uText(JSON.stringify({ a: accountId, d: discordId, e: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 }));
  return `${body}.${await hmac(env.SESSION_SECRET, body)}`;
}
const readCookie = (req, name) => { const m = (req.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)); return m ? m[1] : null; };
// The test site has no secrets, so nobody can sign in to Discord there. To try the squad's things, its door lets you
// stand in as one of the five. That cookie is only ever read where TEST_SITE is set: on the real site it does nothing.
const TEST_COOKIE = "ffx_test";
// -> { id, name, admin } for a signed-in squad member, otherwise null
async function sessionUser(request, env) {
  if (isTestSite(env)) { const nm = String(readCookie(request, TEST_COOKIE) || "").toLowerCase(), id = squadIds.find(k => SQUAD_MAP[k].toLowerCase() === nm); return id ? { id, name: SQUAD_MAP[id], admin: id === ADMIN_ACCOUNT } : null; }
  if (!env.SESSION_SECRET) return null;
  const raw = readCookie(request, SESSION_COOKIE); if (!raw || !raw.includes(".")) return null;
  const [body, sig] = raw.split(".");
  if (!sameSecret(sig, await hmac(env.SESSION_SECRET, body))) return null;
  try {
    const p = JSON.parse(unb64uText(body));
    if (!p.a || !SQUAD_MAP[p.a] || p.e < Date.now() / 1000 || SQUAD_DISCORD_IDS[p.a] !== p.d) return null;
    return { id: p.a, name: SQUAD_MAP[p.a], admin: p.a === ADMIN_ACCOUNT };
  } catch (e) { return null; }
}
const cookieAttrs = maxAge => `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
// ---- guests: a name and a hero's picture, good for the party games and nothing else ----
// The cookie holds a random key only that browser knows; what others see of it is a short hash, so nobody can take
// somebody else's seat. A guest can't call themselves one of the five.
const GUEST_COOKIE = "ffx_g";
const lookAlike = v => String(v || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").replace(/0/g, "o").replace(/[1|!]/g, "l").replace(/i/g, "l").replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/8/g, "b").replace(/2/g, "z");
function guestName(raw) {
  const name = String(raw || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 16) return { error: "Use a name of 2 to 16 letters." };
  if (!/^[\p{Script=Latin}\p{Script=Arabic}\p{N} _.'-]+$/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) return { error: "Letters, numbers and spaces only, please." };
  const k = lookAlike(name);
  if (Object.values(SQUAD_MAP).some(n => k === lookAlike(n))) return { error: "That's one of the five. They sign in with Discord, so pick another name." };
  return { name };
}
async function guestOf(request) {
  const raw = readCookie(request, GUEST_COOKIE); if (!raw) return null;
  try {
    const g = JSON.parse(unb64uText(raw)), ok = guestName(g.n);
    if (!ok.name || !/^[\w-]{16,64}$/.test(g.k || "")) return null;
    const h = OFFICIAL_HERO_ART?.[num(g.h)], art = ["card", "gloat", "critical"].includes(g.a) ? g.a : "card";
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ffx:${g.k}`)));
    return { id: `g:${[...digest.slice(0, 7)].map(b => b.toString(16).padStart(2, "0")).join("")}`, name: ok.name, guest: true, hero: num(g.h), art, pic: h?.[art] || h?.card || null };
  } catch (e) { return null; }
}
// whoever is at the party table: one of the five, a guest, or nobody
async function whoIs(request, env) {
  const u = await sessionUser(request, env); if (u) return { id: `squad:${u.name.toLowerCase()}`, name: u.name, admin: u.admin, squad: true };
  return ruleOf(await siteBook(env), "guests") ? guestOf(request) : null;
}
async function handleAuth(request, url, env) {
  const origin = url.origin, redirectUri = `${origin}/auth/discord/callback`;
  const back = (to, cookies = []) => { const h = new Headers({ Location: to, "Cache-Control": "no-store" }); cookies.forEach(c => h.append("Set-Cookie", c)); return new Response(null, { status: 302, headers: h }); };
  if (url.pathname === "/auth/me") {
    const u = await sessionUser(request, env), open = !!ruleOf(await siteBook(env), "guests"), g = u || !open ? null : await guestOf(request);
    if (g && env.WAVE && Date.now() - num(memoryCache.get(`guest:${g.id}`)) > 36e5) { memoryCache.set(`guest:${g.id}`, Date.now()); env.CTX?.waitUntil(visitorsAsk(env, { a: "guest", who: g }).catch(() => {})); }   // somebody with a pass is back
    return new Response(JSON.stringify({ configured: authConfigured(env), user: u, guest: g, guests: open, test: isTestSite(env) ? Object.values(SQUAD_MAP) : undefined }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
  const answer = (body, status = 200, cookies = []) => { const h = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" }); cookies.forEach(c => h.append("Set-Cookie", c)); return new Response(JSON.stringify(body), { status, headers: h }); };
  if (url.pathname === "/auth/guest") {
    if (request.method !== "POST") return answer({ error: "Use POST." }, 405);
    if (!ruleOf(await siteBook(env), "guests")) return answer({ error: "The party games are only for the five of us right now." }, 403);
    const b = await request.json().catch(() => ({})), ok = guestName(b.name); if (!ok.name) return answer(ok, 400);
    const hero = num(b.hero), art = ["card", "gloat", "critical"].includes(b.art) ? b.art : "card", h = OFFICIAL_HERO_ART?.[hero];
    if (h && !h[art]) return answer({ error: "That hero has no such picture." }, 400);
    let key = null; try { key = JSON.parse(unb64uText(readCookie(request, GUEST_COOKIE) || "")).k; } catch (e) {}
    if (!/^[\w-]{16,64}$/.test(key || "")) key = b64u(crypto.getRandomValues(new Uint8Array(18)));
    const cookie = `${GUEST_COOKIE}=${b64uText(JSON.stringify({ k: key, n: ok.name, h: hero, a: art }))}`;
    const g = await guestOf(new Request("https://x/", { headers: { Cookie: cookie } })); if (g && env.WAVE) { memoryCache.set(`guest:${g.id}`, Date.now()); env.CTX?.waitUntil(visitorsAsk(env, { a: "guest", who: g, made: true }).catch(() => {})); }   // into the guest book
    return answer({ ok: true, guest: g }, 200, [`${cookie}; ${cookieAttrs(SESSION_DAYS * 86400)}`]);
  }
  if (url.pathname === "/auth/test" && isTestSite(env)) {   // the test site's stand-in for Discord
    const b = await request.json().catch(() => ({})), nm = Object.values(SQUAD_MAP).find(n => n === b.as); if (!nm) return answer({ error: "Who?" }, 400);
    return answer({ ok: true }, 200, [`${TEST_COOKIE}=${nm}; ${cookieAttrs(30 * 86400)}`]);
  }
  if (url.pathname === "/auth/logout") {
    if (request.method !== "POST") return new Response("Use POST", { status: 405 });
    return answer({ ok: true }, 200, [SESSION_COOKIE, TEST_COOKIE, GUEST_COOKIE].map(c => `${c}=; ${cookieAttrs(0)}`));
  }
  if (!authConfigured(env)) return back("/?signin=off");
  if (url.pathname === "/auth/discord") {
    const state = b64u(crypto.getRandomValues(new Uint8Array(18)));
    const ret = String(url.searchParams.get("return") || "/"); const safe = ret.startsWith("/") && !ret.startsWith("//") ? ret : "/";
    const q = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, response_type: "code", redirect_uri: redirectUri, scope: "identify", state, prompt: "none" });
    return back(`https://discord.com/oauth2/authorize?${q}`, [`ffx_state=${state}.${b64uText(safe)}; Path=/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=600`]);
  }
  if (url.pathname === "/auth/discord/callback") {
    const st = readCookie(request, "ffx_state") || "", [want, retB] = st.split(".");
    const clear = `ffx_state=; Path=/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
    let ret = "/"; try { ret = unb64uText(retB || "") || "/"; } catch (e) {}
    if (!want || !sameSecret(url.searchParams.get("state") || "", want) || !url.searchParams.get("code")) return back("/?signin=failed", [clear]);
    try {
      const tok = await fetch("https://discord.com/api/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: redirectUri }) });
      const t = await tok.json(); if (!t.access_token) return back("/?signin=failed", [clear]);
      const me = await (await fetch("https://discord.com/api/users/@me", { headers: { Authorization: `Bearer ${t.access_token}` } })).json();
      const accountId = Object.keys(SQUAD_DISCORD_IDS).find(a => SQUAD_DISCORD_IDS[a] === String(me.id));
      if (!accountId) return back("/?signin=notsquad", [clear]);
      return back(`${ret}${ret.includes("?") ? "&" : "?"}signin=ok`, [clear, `${SESSION_COOKIE}=${await makeSession(env, accountId, String(me.id))}; ${cookieAttrs(SESSION_DAYS * 86400)}`]);
    } catch (e) { return back("/?signin=failed", [clear]); }
  }
  return new Response("Not found", { status: 404 });
}

// ============================================================
// PASSWORD GUARD: 5 wrong passwords from one address = 15 minutes locked out
// ============================================================
// Counted in a small Durable Object (the same free system as Wavelength), so it holds across
// every copy of the worker. Used before any upload/admin password is checked.
const GUARD_NAME = "__guard__";
async function guardCheck(env, request) {
  if (!env.WAVE) return { locked: false };
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  try { return await (await env.WAVE.get(env.WAVE.idFromName(GUARD_NAME)).fetch(`https://wave/guard?ip=${encodeURIComponent(ip)}`)).json(); } catch (e) { return { locked: false }; }
}
async function guardFail(env, request) {
  if (!env.WAVE) return;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  try { await env.WAVE.get(env.WAVE.idFromName(GUARD_NAME)).fetch(`https://wave/guard?ip=${encodeURIComponent(ip)}`, { method: "POST" }); } catch (e) {}
}

// ============================================================
// WAVELENGTH: a squad party game, one Durable Object per room
// ============================================================
// One player (the psychic) sees where the target sits on a dial between two ideas, e.g. "an item
// you'd want in real life" and "one you'd never want", and gives a hint. Everyone else turns the
// dial to where they think the hint points, then locks it in. Closer = more points for the team.
// Rooms live at fairfaxstats.com/wavelength/CODE; the page talks to this object over a WebSocket.
const WAVE_CARDS = [
  // heroes as people
  ["Hero you'd trust with your life", "Hero you'd never trust"],
  ["Hero who'd be fun at a party", "Hero who'd ruin the party"],
  ["Hero you'd want as a roommate", "Hero you'd move out on"],
  ["Hero who'd survive a zombie outbreak", "Hero who'd be bitten first"],
  ["Hero who'd win a fistfight", "Hero who'd lose a fistfight"],
  ["Hero who'd make a great boss", "Hero who'd be a terrible boss"],
  ["Hero who'd be a good teacher", "Hero who'd be a terrible teacher"],
  ["Hero who belongs in a horror movie", "Hero who belongs in a comedy"],
  ["Hero who'd be a great streamer", "Hero who'd stream to 0 viewers"],
  ["Hero who'd cook you dinner", "Hero who'd burn the kitchen down"],
  ["Hero who's always on time", "Hero who's always late"],
  ["Hero who'd fit right into today's New York", "Hero who'd be lost in today's New York"],
  ["Best-dressed hero", "Worst-dressed hero"],
  ["Hero who smells great", "Hero who smells terrible"],
  ["Hero who'd win a dance-off", "Hero with two left feet"],
  ["Hero you'd date", "Hero you'd never date"],
  ["Hero who'd ace an exam", "Hero who'd fail an exam"],
  ["Wholesome hero", "Unhinged hero"],
  ["Hero who'd be a great pet owner", "Hero who shouldn't own a pet"],
  ["Hero who'd keep your secret", "Hero who'd spill it within the hour"],
  ["Selfless hero", "Selfish hero"],
  ["Hero Fairfax Industries would hire", "Hero Fairfax Industries would fire"],
  // items and abilities
  ["Item you'd want in real life", "Item you'd never want in real life"],
  ["Ability you'd want in real life", "Ability you'd never want in real life"],
  ["Item you buy every game", "Item you've never bought"],
  ["Underrated item", "Overrated item"],
  ["Item that feels like cheating", "Item that feels like a waste of souls"],
  ["Cheap item that punches above its price", "Expensive item that disappoints"],
  ["Item with a cool name", "Item with a boring name"],
  ["Ability that's satisfying to land", "Ability that feels bad even when it hits"],
  ["Most fun ultimate", "Least fun ultimate"],
  ["Ability that's fine to get hit by", "Ability that ruins your day"],
  ["Respectable build", "Troll build"],
  ["Gun build", "Spirit build"],
  ["Coolest-looking weapon", "Silliest-looking weapon"],
  // playing the game
  ["Easy hero for a new player", "Nightmare hero for a new player"],
  ["Hero that's fun to play", "Hero that's a chore to play"],
  ["Fun to play against", "Miserable to play against"],
  ["Hero I'm glad to see on my team", "Hero I'm scared to see on my team"],
  ["Strong at minute 10", "Strong at minute 40"],
  ["Squishy", "Unkillable"],
  ["Underrated hero", "Overrated hero"],
  ["Balanced", "Needed a nerf yesterday"],
  ["Lane partner you want", "Lane partner you dread"],
  ["Calm in voice chat", "Screaming in voice chat"],
  ["Sign you're about to win", "Sign you're about to lose"],
  ["Smart time to take the Mid-Boss", "Throwing time to take the Mid-Boss"],
  ["Good reason to leave lane", "Terrible reason to leave lane"],
  ["Worth dying for", "Not worth dying for"],
  ["Rookie mistake", "Pro move"],
  ["Safe play", "Galaxy-brain gamble"],
  ["Respectable way to die", "Most embarrassing way to die"],
  ["Thing that tilts you", "Thing you laugh off"],
  ["Clip-worthy moment", "Moment nobody will remember"],
  ["Good excuse after a loss", "Terrible excuse after a loss"],
  ["Fun to watch", "Boring to watch"],
  ["Best thing to hear in voice chat", "Worst thing to hear in voice chat"],
  ["Hero you pick to win", "Hero you pick to have fun"],
  ["Comfort pick", "Panic pick"],
  ["Best voice lines", "Most annoying voice lines"],
  // the squad
  ["Peak squad behaviour", "Something the squad has never done"],
  ["Squad's favourite pick", "Squad's most hated pick"],
  ["Great squad lineup idea", "Terrible squad lineup idea"]
];
const WAVE_BANDS = [[2.5, 4], [7.5, 3], [12.5, 2]]; // half-widths on a 0-100 dial
const waveScore = (dial, target) => { const d = Math.abs(dial - target); for (const [w, p] of WAVE_BANDS) if (d <= w) return p; return 0; };
const WAVE_LOBBY = "__lobby__";
// Is somebody using an auto clicker? `times` are the moments of their clicks (ms, newest last). A hand is never
// this even: at ten clicks a second people drift by 10 ms or more, a program by one or two. Three ways to be caught:
//   the last 18 gaps are all but one the same (within 2.5 ms, or 1.2% for slow clicking);
//   the last 30 gaps are only ever one of two lengths (a clicker running on a coarse system timer);
//   20 gaps in a row average under 40 ms, faster than any finger;
//   60 clicks that sit on a perfectly straight beat even if each one is a little off.
function snowCheat(times) {
  const gaps = times.slice(1).map((v, i) => v - times[i]).slice(-40), mid = a => a.slice().sort((x, y) => x - y)[a.length >> 1];
  const tail = n => { const g = gaps.slice(-n); return g.length === n && g.every(x => x > 0 && x < 6000) ? g : null; };
  const tol = m => Math.max(2.5, Math.min(15, m * .012));
  // a browser that rounds its clock to 100 ms makes every hand look even: only the speed rule is fair there
  const coarse = times.slice(-30).every(v => Math.abs(v / 100 - Math.round(v / 100)) < 1e-6);
  const g20 = tail(20); if (g20) { const avg = g20.reduce((a, v) => a + v, 0) / 20; if (avg < 40) return { why: "fast", gap: Math.round(avg) }; }
  if (coarse) return null;
  const g18 = tail(18); if (g18) { const m = mid(g18); if (g18.filter(v => Math.abs(v - m) <= tol(m)).length >= 17) return { why: "even", gap: Math.round(m) }; }
  const g30 = tail(30); if (g30) {
    const m = mid(g30), near = g30.filter(v => Math.abs(v - m) <= tol(m)), rest = g30.filter(v => Math.abs(v - m) > tol(m)), m2 = rest.length ? mid(rest) : m;
    if (near.length + rest.filter(v => Math.abs(v - m2) <= tol(m2)).length >= 29) return { why: "even", gap: Math.round(m) };
  }
  // a clicker on a slow computer: single clicks land early or late, but over 60 of them the beat never drifts.
  // A hand's tempo wanders: even a trained one strays several times further from a straight line than this allows.
  const c = times.slice(-60); if (c.length === 60 && c.every((v, i) => !i || (v > c[i - 1] && v - c[i - 1] < 6000))) {
    let x = 0, y = 0, xx = 0, xy = 0; c.forEach((v, i) => { const t = v - c[0]; x += i; y += t; xx += i * i; xy += i * t; });
    const b = (60 * xy - x * y) / (60 * xx - x * x), a = (y - b * x) / 60, off = mid(c.map((v, i) => Math.abs(v - c[0] - a - b * i)));
    if (off <= b * .014) return { why: "even", gap: Math.round(b) };
  }
  return null;
}
// /site/admin: GET is everything the office shows, a POST is one change ({ a: what, ... }) or, with ?file=<name>, an upload.
async function handleOffice(request, env, ctx) {
  const out = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }), url = new URL(request.url), u = await sessionUser(request, env);
  if (!u?.admin) return out({ error: u ? "Only teacup has the key to this room." : "Sign in with Discord first." }, u ? 403 : 401);
  const from = request.headers.get("Origin"), lobby = env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)); if (request.method === "POST" && from && new URL(from).host !== url.host) return out({ error: "That came from another site." }, 403);
  if (request.method === "POST" && url.searchParams.has("file")) {
    if (num(request.headers.get("Content-Length")) > 1.9e6) return out({ error: "That file is too heavy: 1.8 MB at most." }, 413);
    const r = await lobby.fetch(`https://wave/sitefile?name=${encodeURIComponent(url.searchParams.get("file").slice(0, 120))}`, { method: "POST", body: await request.arrayBuffer() }); return out(await r.json(), r.status);
  }
  const b = request.method === "POST" ? await request.json().catch(() => ({})) : { a: "all" };
  if (b.a === "icon") { await ensureOfficialHeroArt(env, ctx); const r = await setPlayerIcon(env, { name: b.name, hero_id: b.hero_id, art: b.art }); memoryCache.delete("site_data:memo"); return out(r.body, r.status); }
  // the guest book: who made a pass, and who played what with whom. The faces are added here
  if (b.a === "visitors") {
    await ensureOfficialHeroArt(env, ctx); const v = await visitorsAsk(env, { a: "read", before: /^[a-z0-9]{8,16}$/.test(b.before || "") ? b.before : "" }), H = {}; for (const h of [...(v.guests || []), ...(v.tables || []).flatMap(x => x.who.filter(p => p.g))].map(p => num(p.h))) if (h && !H[h]) { const o = OFFICIAL_HERO_ART?.[h] || {}; H[h] = { n: heroName(h), card: o.card || null, gloat: o.gloat || null, critical: o.critical || null }; }
    return out({ ...v, heroes: H });
  }
  if (b.a === "visitors-drop") return out(await visitorsAsk(env, { a: "drop", k: String(b.k || ""), id: String(b.id || ""), all: b.all === true }));
  // Discord: the webhook (what the page gets to see of it is its name and its last letters), the messages with a real example each, a test, a message
  // taken down, and teacup's own words
  if (/^wire(-|$)|^say$/.test(b.a || "")) {
    const test = isTestSite(env), home = test ? url.origin : SITE_ORIGIN, origin = test ? url.origin : PUBLIC_ORIGIN, mine = test ? readCookie(request, HOOK_COOKIE) || undefined : undefined, ask = (what, more = {}) => wireAsk(env, { a: what, hook: mine, home, ...more });
    const done = async (r, cookies = []) => { const { pack, ...body } = r; if (["wire-hook", "wire-unhook"].includes(b.a) && r.ok) { const f = await lobby.fetch("https://wave/book").then(x => x.json()).catch(() => null); if (f) { await edgePut(`office:${test ? "test" : "site"}`, bookTake(f)); body.book = f; } } const h = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" }); for (const c of cookies) h.append("Set-Cookie", c); return new Response(JSON.stringify(body), { status: r.ok || !r.error ? 200 : r.status || 400, headers: h }); };
    const x = async kind => { const k = `wire:x:${kind}`, hit = memoryCache.get(k); if (hit && Date.now() - hit.t < 120000) return hit.v; await Promise.all([ensureOfficialHeroArt(env, ctx), applyMedalItems(env)]); const v = await siteTimeout(wireSample(kind, env, ctx, origin), 25000, null); if (v) memoryCache.set(k, { t: Date.now(), v }); return v; };
    if (b.a === "wire") { const r = await ask("state"); return done({ ok: true, ...r, hook: test && !mine ? null : r.hook }); }
    if (b.a === "wire-x") return WIRE[b.kind] ? done({ ok: true, kind: b.kind, ...(await x(b.kind) || { x: null }) }) : out({ error: "There's no such message." }, 400);
    if (b.a === "wire-hook") { const r = await ask("connect", { url: String(b.url || "").slice(0, 400) }); return done(r, r.pack ? [`${HOOK_COOKIE}=${r.pack}; ${cookieAttrs(30 * 86400).replace("Lax", "Strict")}`] : []); }
    if (b.a === "wire-unhook") return done(await ask("forget"), test ? [`${HOOK_COOKIE}=; ${cookieAttrs(0).replace("Lax", "Strict")}`] : []);
    if (b.a === "wire-drop") return done(await ask("drop", { key: String(b.key || "") }));
    const last = memoryCache.get("office:say"); if (last && Date.now() - last < 2500) return out({ error: "One at a time. Try again in a moment." }, 429); memoryCache.set("office:say", Date.now());
    if (b.a === "wire-hello") return done(await ask("say", { payload: { embeds: [{ title: "The line is open", url: home, description: "This is where Fairfax will write. teacup decides what about.", color: 0xD4A62A, footer: { text: "Fairfax" }, timestamp: new Date().toISOString() }] } }));
    if (b.a === "wire-test") { const v = WIRE[b.kind] && await x(b.kind); if (!v) return out({ error: "There's no example of that yet." }, 404); const c = cleanPosts({ [b.kind]: { ...b.mine, on: true }, from: b.from }); return done(await ask("test", { kind: b.kind, x: v.x, mine: c[b.kind], from: c.from || {} })); }
    if (b.a === "say") {                       // teacup's own words in the squad's channel
      const cut = (v, n) => String(v || "").trim().slice(0, n), title = cut(b.title, 250), text = cut(b.text, 3900), pic = /^own:[a-z0-9]+$/.test(b.image || "") ? `${home}/site/file/${b.image.slice(4)}` : /^https:\/\/\S+$/.test(b.image || "") ? b.image : "", link = /^https:\/\/\S+$/.test(b.link || "") ? b.link : "", all = b.ping === "everyone"; if (!title && !text) return out({ error: "Write something first." }, 400);
      return done(await ask("say", { payload: { content: all ? "@everyone" : "", allowed_mentions: { parse: all ? ["everyone"] : [] }, embeds: [{ title: title || text.split("\n")[0].slice(0, 200), url: link || home, description: title ? text || (link ? link : "fairfaxstats.com") : text.split("\n").slice(1).join("\n") || "fairfaxstats.com", color: /^#[0-9a-f]{6}$/i.test(b.color || "") ? parseInt(b.color.slice(1), 16) : 0xD4A62A, ...(pic ? { image: { url: pic } } : {}), footer: { text: cut(b.footer, 120) || "Fairfax" }, timestamp: new Date().toISOString() }] } }));
    }
    return out({ error: "Unknown request." }, 400);
  }
  const r = await lobby.fetch("https://wave/admin", { method: "POST", body: JSON.stringify({ ...b, who: u.name }) }), j = await r.json();
  if (j.book) { await edgePut(`office:${isTestSite(env) ? "test" : "site"}`, bookTake(j.book)); await applyMedalItems(env); memoryCache.delete("site_data:memo"); }
  if (j.book) j.css = ownCss(j.book);
  if (b.a === "all") Object.assign(j, { build: SITE_BUILD, office: OFFICE, test: isTestSite(env), squad: Object.values(SQUAD_MAP), colors: Object.fromEntries(Object.entries(SQUAD_MAP).map(([id, nm]) => [nm, ALMANAC_COLORS[id] || "#9C8763"])), medals: BADGES_V2.map(x => ({ id: x.id, tier: x.tier, name: { ...MEDAL_ITEM_DEFAULT, ...memoryCache.get(MEDAL_ITEMS_KEY)?.map }[x.id] || x.orig_name, was: x.orig_name, how: BADGE_SHORT[x.id] || x.orig_desc })),
    keys: Object.fromEntries(["DEADLOCK_API_KEY", "STEAM_API_KEY", "CF_API_TOKEN", "DISCORD_CLIENT_SECRET", "SESSION_SECRET"].map(k => [k, !!env[k]])) });
  return out(j, r.status);
}
// Every room tells the lobby who's in it, so the Wavelength page can list live games to join.
async function waveReport(env, info) { try { return (await env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/report", { method: "POST", body: JSON.stringify(info) })).ok; } catch (e) { return false; } }
// the guest book (server/visitors.mjs)
const visitorsAsk = async (env, body) => { const r = await env.WAVE.get(env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/visitors", { method: "POST", body: JSON.stringify(body) }); return r.json().catch(() => ({})); };
// what the ledger object (server/ledger.mjs) needs from in here. It reads KV, it never writes there
function ledgerHelp(env0) {
  const env = isTestSite(env0) ? testSiteEnv(env0) : env0, kv = env0.DEADLOCK_KV, read = async k => JSON.parse((await kv.get(k)) || "null");
  return {
    ids: squadIds, rowObject: labRowObject, add: addRowToBadgeIndex, earned: r => evaluateBadges(r).all.map(b => b.id),
    has: (id, r) => { try { return !!BADGES_V2.find(b => b.id === id)?.test(r); } catch (e) { return false; } }, metric: (k, r) => { try { return BADGE_METRICS[k](r); } catch (e) { return -1; } },
    run: async () => { const st = await read(RECOUNT_KEY); return st?.done ? st.run : null; }, batch: (run, from) => read(RECOUNT_CHUNK(run, from)), weekLog: () => readWeekLog(kv), rated: () => read(RATING_MAP_KEY),
    fetchRows: async ids => {
      useApiKey(env); const { map } = await getItemAssetsMap(env, null), r = await siteTimeout(fetch(labUrl(0).replace(/&min_match_id=.*$/, `&match_ids=${ids.join(",")}&limit=${ids.length}`), { headers: API_HEADERS }), 15000, null), list = r?.ok ? await r.json() : null; if (!Array.isArray(list)) throw new Error(`deadlock-api answered ${r?.status}`);
      return list.flatMap(m => labRowsForMatch(m, map || {}).map(x => [x.id, num(m.match_id), x.row]));
    }
  };
}
export class WaveRoom {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.s = null; }
  async load() {
    if (!this.s) this.s = (await this.ctx.storage.get("s")) || {};
    const d = { code: "", phase: "lobby", players: [], psyTurn: 0, psychic: null, round: 0, card: null, target: null, clue: "", guesses: {}, log: [], deck: [], last: null };
    for (const k in d) if (this.s[k] === undefined) this.s[k] = d[k];
    return this.s;
  }
  async save() { await this.ctx.storage.put("s", this.s); }
  sockets() { return this.ctx.getWebSockets().filter(ws => ws !== this.closing && ws.readyState === 1); }
  // A phone that slept or lost its signal never says goodbye. Everybody's page pings every 20 seconds (once a minute in the
  // background), so a line that has been silent for two and a half minutes is dead: hang up, and tell the others.
  heardFrom(ws) {
    const now = Date.now(), H = this.heard ||= new Map(); H.set(ws, now); let gone = false;
    for (const o of this.sockets()) { const at = H.get(o); if (at == null) H.set(o, now); else if (now - at > 150e3) { H.delete(o); gone = true; try { o.close(4000, "silent"); } catch (e) {} } }
    for (const o of H.keys()) if (o.readyState !== 1) H.delete(o);
    return gone;
  }
  online() { return new Set(this.sockets().map(ws => ws.deserializeAttachment()?.id).filter(Boolean)); }
  guessers() { const on = this.online(); return this.s.players.filter(p => on.has(p.id) && p.id !== this.s.psychic); }
  view(forId) {
    if (this.s.game === "imposter") return this.impView(forId);
    if (this.s.game === "codename") return cnView(this.s, this.online(), forId);
    const s = this.s, on = this.online(), seeAll = s.phase === "reveal" || s.psychic === forId;
    const guesses = {};
    for (const [id, g] of Object.entries(s.guesses)) guesses[id] = seeAll || id === forId ? { v: g.v, locked: !!g.locked, moved: !!g.moved } : { locked: !!g.locked, moved: !!g.moved };
    return { t: "state", code: s.code, phase: s.phase, round: s.round, card: s.card, clue: s.clue,
      target: seeAll ? s.target : null, psychic: s.psychic, you: forId, guesses,
      players: s.players.map(p => ({ id: p.id, name: p.name, pic: p.pic, guest: p.guest, on: on.has(p.id), pts: p.pts || 0, rounds: p.rounds || 0 })), log: s.log.slice(-10), last: s.last };
  }
  broadcast() { for (const ws of this.sockets()) { const id = ws.deserializeAttachment()?.id; if (!id) continue; try { ws.send(JSON.stringify(this.view(id))); } catch (e) {} } }
  // The lobby hears who sits here: it lists the tables for the party page, and writes the office's guest book. What was finished goes along until
  // the lobby says it has it
  report() {
    const on = this.online(), s = this.s;
    if (!s.code) return;
    const who = s.players.filter(p => on.has(p.id)), did = s.did || [];
    this.ctx.waitUntil(waveReport(this.env, { code: s.code, game: s.game || "wavelength", phase: s.phase, round: s.round, players: who.map(p => p.name), at: Date.now(), who: who.map(p => ({ id: p.id, name: p.name, hero: p.hero, art: p.art })), did })
      .then(ok => { if (!ok || !did.length) return; s.did = (s.did || []).filter(d => !did.includes(d)); return this.save(); }));
  }
  note(d) { this.s.did = [...(this.s.did || []), { k: `${Date.now().toString(36)}${this.s.round || 0}`, ...d }].slice(-20); }
  async drawCard() {
    const s = this.s;
    if (!Array.isArray(s.deck) || !s.deck.length || typeof s.deck[0] === "number") {
      let list = WAVE_CARDS;
      try { const r = await this.env.WAVE.get(this.env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/cards"); const j = await r.json(); if (j.cards?.length) list = j.cards.map(c => [c.l, c.r]); } catch (e) {}
      s.deck = list.slice().sort(() => Math.random() - .5);
    }
    const c = s.deck.pop();
    s.card = Math.random() < .5 ? c : [c[1], c[0]];
    s.target = Math.round((4 + Math.random() * 92) * 10) / 10;
  }
  async newRound() {
    const s = this.s, on = this.online(), active = s.players.filter(p => on.has(p.id));
    if (!active.length) return;
    // the psychic role goes round the table in the order people joined
    const psy = active[s.psyTurn % active.length]; s.psyTurn++;
    s.psychic = psy.id; s.round++; s.clue = ""; s.phase = "clue"; s.last = null; s.guesses = {};
    await this.drawCard();
  }
  reveal() {
    const s = this.s, results = [];
    for (const p of this.guessers()) {
      const g = s.guesses[p.id]; if (!g?.moved && !g?.locked) continue;   // never touched the needle: that's no guess
      const pts = waveScore(g.v ?? 50, s.target);
      p.pts = (p.pts || 0) + pts; p.rounds = (p.rounds || 0) + 1;
      results.push({ id: p.id, name: p.name, v: g.v ?? 50, pts, off: Math.round(Math.abs((g.v ?? 50) - s.target)) });
    }
    // the psychic scores the average of what their hint earned everyone (rounded)
    const psy = s.players.find(p => p.id === s.psychic);
    const psyPts = results.length ? Math.round(results.reduce((a, r) => a + r.pts, 0) / results.length) : 0;
    if (psy) { psy.pts = (psy.pts || 0) + psyPts; psy.rounds = (psy.rounds || 0) + 1; }
    results.sort((a, b) => a.off - b.off);
    this.note({ l: s.card?.[0], r: s.card?.[1], c: s.clue, p: s.psychic, v: Object.fromEntries([...results.map(r => [r.id, r.pts]), ...(psy ? [[psy.id, psyPts]] : [])]) });
    s.last = { target: s.target, results, psychic: psy?.name || "", psyPts };
    s.phase = "reveal";
    s.log.push({ round: s.round, card: s.card, clue: s.clue, psychic: psy?.name || "", psyPts, best: results[0] ? { name: results[0].name, pts: results[0].pts } : null });
    if (s.log.length > 40) s.log = s.log.slice(-40);
  }
  // ---------- IMPOSTER ----------
  // Everyone sees the same secret hero (or item) except one imposter, who only knows the category.
  // In turn, each player gives a one-word clue (two times round), then everyone votes. If the
  // imposter is caught they get one guess at the word to steal the round.
  impView(forId) {
    const s = this.s, on = this.online(), I = s.imp || {}, reveal = s.phase === "reveal";
    const amImp = I.imposter === forId;
    return { t: "state", game: "imposter", code: s.code, phase: s.phase, round: s.round, you: forId,
      category: I.category || "heroes", min: s.rules?.min || 3, rounds: I.rounds || s.rules?.rounds || 2, n: I.n || I.rounds || 2, turnAt: I.turnAt || 0, now: Date.now(), cat: s.phase === "lobby" ? null : I.cat || I.category || "heroes",
      secret: reveal || (!amImp && s.phase !== "lobby") ? I.secret || null : null, imposter: reveal ? I.imposter : null, amImposter: s.phase !== "lobby" && amImp,
      order: I.order || [], turn: I.turn || 0, current: s.phase === "clues" ? this.impCurrent() : null, accused: s.phase === "guess" || reveal ? I.accused || null : null, why: reveal ? I.why || null : null, clues: I.clues || [], voted: Object.keys(I.votes || {}), votes: reveal ? I.votes || {} : {},
      guess: reveal ? I.guess || null : null, result: reveal ? I.result || null : null,
      players: s.players.map(p => ({ id: p.id, name: p.name, pic: p.pic, guest: p.guest, on: on.has(p.id), pts: p.pts || 0 })), log: (s.log || []).slice(-10) };
  }
  // whose turn it is to give a clue; anyone who left is skipped
  impCurrent() { const I = this.s.imp, on = this.online(); if (!I?.order?.length) return null; const total = I.order.length * (I.n || I.rounds || 2);
    while (I.turn < total) { const id = I.order[I.turn % I.order.length]; if (on.has(id)) return id; I.turn++; I.turnAt = Date.now(); } return null; }
  impNorm(x) { return String(x || "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, ""); }
  impFinish(result, extra = {}) {
    const s = this.s, I = s.imp; I.result = result; Object.assign(I, extra); s.phase = "reveal";
    const imp = s.players.find(p => p.id === I.imposter);
    if (result === "imposter") { if (imp) imp.pts = (imp.pts || 0) + 3; }
    else for (const p of s.players) if (I.order.includes(p.id) && p.id !== I.imposter) p.pts = (p.pts || 0) + 1;
    this.note({ s: I.secret, i: I.imposter, r: result, y: I.why, o: I.order });
    s.log = s.log || []; s.log.push({ round: s.round, secret: I.secret, imposter: imp?.name || "", result });
    if (s.log.length > 40) s.log = s.log.slice(-40);
  }
  impTally() {
    const s = this.s, I = s.imp, count = {};
    for (const v of Object.values(I.votes)) count[v] = (count[v] || 0) + 1;
    const top = Object.entries(count).sort((a, b) => b[1] - a[1]);
    const caught = top.length && (top.length === 1 || top[0][1] > top[1][1]) ? top[0][0] : null;
    I.accused = caught;
    if (caught === I.imposter) { s.phase = "guess"; I.turnAt = Date.now(); } else this.impFinish("imposter", { why: caught ? "wrong" : "tie" });
  }
  async impMessage(m, me, ws) {
    const s = this.s, on = this.online(), I = s.imp || (s.imp = {});
    const err = text => { try { ws?.send(JSON.stringify({ t: "err", text })); } catch (e) {} return false; };
    // the imposter's browsing during their guess is shown live to everyone, but never saved
    if (m.t === "eye" && s.phase === "guess" && me.id === I.imposter) {
      const out = JSON.stringify({ t: "eye", name: String(m.name || "").slice(0, 40) });
      for (const o of this.ctx.getWebSockets()) { try { o.send(out); } catch (e) {} }
      return false;
    }
    if (m.t === "settings" && (s.phase === "lobby" || s.phase === "reveal")) {
      if (["heroes", "items", "mixed"].includes(m.category)) I.category = m.category;
      if ([1, 2, 3].includes(Number(m.rounds))) I.rounds = Number(m.rounds);
      return true;
    }
    if (m.t === "start" && (s.phase === "lobby" || s.phase === "reveal")) {
      const active = s.players.filter(p => on.has(p.id)).map(p => p.id);
      if (active.length < (s.rules?.min || 3)) return false;
      const W = s.words || {}, cat = I.category || "heroes";
      const pool = cat === "items" ? W.items : cat === "mixed" ? [...(W.heroes || []), ...(W.items || [])] : W.heroes;
      const list = (pool && pool.length ? pool : ["Haze", "Abrams", "Seven", "Lash", "Infernus", "Wraith", "Paradox", "Vyper"]).filter(w => w !== I.secret);
      Object.assign(I, { secret: list[Math.floor(Math.random() * list.length)], imposter: active[Math.floor(Math.random() * active.length)],
        order: active.slice().sort(() => Math.random() - .5), turn: 0, clues: [], votes: {}, guess: null, result: null, accused: null, why: null, rounds: I.rounds || s.rules?.rounds || 2, n: I.rounds || s.rules?.rounds || 2, category: cat, cat, turnAt: Date.now() });
      s.round = (s.round || 0) + 1; s.phase = "clues";
      return true;
    }
    if (m.t === "clue" && s.phase === "clues") {
      const cur = this.impCurrent(); if (cur !== me.id) return false;
      const word = String(m.text || "").trim().split(/\s+/).slice(0, 2).join(" ").slice(0, 24); if (!word) return false;
      if (me.id !== I.imposter) { const c = this.impNorm(word), w = this.impNorm(I.secret), parts = String(I.secret).toLowerCase().split(/[^a-z0-9]+/).filter(x => x.length >= 4);
        if (c && (c === w || (c.length >= 4 && w.includes(c)) || w.length >= 4 && c.includes(w) || parts.some(x => c.includes(x)))) return err("That gives the word away. Pick another clue."); }
      I.clues.push({ id: me.id, text: word, round: Math.floor(I.turn / I.order.length) + 1 }); I.turn++; I.turnAt = Date.now();
      if (this.impCurrent() === null) s.phase = "vote";
      return true;
    }
    if (m.t === "skipturn" && s.phase === "clues") { const cur = this.impCurrent(); if (cur && m.id && m.id !== cur) return false;   // two people pressed it: one turn, not two
      if (cur) { I.turn++; I.turnAt = Date.now(); } if (this.impCurrent() === null) s.phase = "vote"; return true; }
    if (m.t === "vote" && s.phase === "vote" && I.order.includes(me.id) && I.order.includes(m.target) && m.target !== me.id) {
      I.votes[me.id] = m.target;
      const voters = I.order.filter(id => on.has(id));
      if (voters.every(id => I.votes[id])) this.impTally();
      return true;
    }
    if (m.t === "endvote" && s.phase === "vote" && Object.keys(I.votes).length) { this.impTally(); return true; }
    if (m.t === "guess" && s.phase === "guess" && me.id === I.imposter) {
      I.guess = String(m.text || "").trim().slice(0, 40);
      const g = this.impNorm(I.guess), w = this.impNorm(I.secret);
      this.impFinish(g && (g === w || (g.length >= 4 && w.startsWith(g) && g.length >= w.length - 2)) ? "imposter" : "squad", { why: "guessed" });
      return true;
    }
    // the imposter left or is taking forever with their guess: anyone can call the round for the squad
    if (m.t === "endguess" && s.phase === "guess" && (!on.has(I.imposter) || Date.now() - (I.turnAt || 0) > 90e3)) { this.impFinish("squad", { why: "noguess" }); return true; }
    if (m.t === "reset" && (s.phase === "lobby" || s.phase === "reveal")) { s.phase = "lobby"; s.round = 0; s.log = []; for (const p of s.players) p.pts = 0; return true; }
    return false;
  }
  // The day this version goes live the snowballs start from nothing, once ("make sure they are reset while I launch it"). Not on the test
  // site, and never again after that: the office has a button for it. What Secret Santa left behind goes too (it was only on the test site).
  async sweep() {
    if (this.swept) return; this.swept = true; const st = this.ctx.storage, done = (await st.get("swept")) || {};
    if (!done.santa) { const old = ["santa", "site:santa", ...(await st.list({ prefix: "gift:" })).keys()]; for (let i = 0; i < old.length; i += 100) await st.delete(old.slice(i, i + 100)); }
    if (!done.snow && !isTestSite(this.env)) await st.put({ snow: { hits: {}, since: Date.now() }, snowguard: {} });
    if (!done.santa || (!done.snow && !isTestSite(this.env))) await st.put("swept", { santa: Date.now(), snow: isTestSite(this.env) ? 0 : done.snow || Date.now() });
  }
  // the post room (server/post.mjs): the squad's Discord channel, and what was sent there
  async postRoom() { return (this.wire ||= new Wire(this.ctx.storage, { picture: async u => { const own = /\/site\/file\/([a-z0-9]{6,16})$/.exec(u)?.[1], f = own && await this.office?.file(own); return f ? { b: f.b, type: f.type } : own ? null : wirePicture(this.env, u); } })).load(); }
  async wireFetch(b) {
    const O = await (this.office ||= new Office(this.ctx.storage)).load(), W = await this.postRoom(), home = isTestSite(this.env) ? b.home || SITE_ORIGIN : SITE_ORIGIN, P = O.b.posts || {}, hook = b.hook ? unpackHook(b.hook) : null, from = wireSender(b.from || P.from, home);
    const turn = async () => { O.b.rev = Math.max(O.b.rev + 1, Math.floor(Date.now() / 1000)); await this.ctx.storage.put("site:rev", O.b.rev); };       // the pages are told: the buttons for Discord come and go with it
    if (b.a === "state") return W.state(hook);
    if (b.a === "fresh") return { keys: W.open() ? (b.keys || []).filter(k => !W.taken(k, num(b.again), Date.now())) : [] };
    if (b.a === "connect") { const r = await W.connect(b.url, { keep: !isTestSite(this.env) }); if (r.ok) await turn(); return r.ok ? { ok: true, hook: Wire.show(r.hook), ...(isTestSite(this.env) ? { pack: packHook(r.hook) } : {}) } : r; }
    if (b.a === "forget") { await W.forget(); await turn(); return { ok: true, hook: null }; }
    if (b.a === "drop") return W.drop(b.key, { hook });
    if (b.a === "say") return W.say(b.payload, { hook, from });
    if (b.a === "test") return W.send({ kind: b.kind, x: b.x, mine: b.mine, from, hook, test: true });
    if (b.a === "send") { if (b.kind === "share" && b.most && W.handed() >= b.most) return { error: `That's ${b.most} today. Discord gets a rest until tomorrow.`, status: 429 }; return W.send({ kind: b.kind, key: String(b.key), x: b.x, mine: P[b.kind], from, again: num(b.again), hook }); }
    return { error: "Unknown request.", status: 400 };
  }
  // one of the five opened a table: the others hear of it, when they're still there three quarters of a minute later
  async tableNews(r, p) {
    const O = await (this.office ||= new Office(this.ctx.storage)).load(), W = await this.postRoom(); if (!O.b.posts?.table?.on || !W.open() || !TABLE_ART[r.game] || shutGames(O.b.games).includes(r.game) || O.b.games?.off?.includes(r.game)) return;
    await new Promise(ok => setTimeout(ok, 45000)); const now = Object.values((await this.ctx.storage.get("rooms")) || {}).find(x => x.code === r.code && (x.game || "wavelength") === r.game); if (!now?.players?.includes(p.n)) return;
    await W.send({ kind: "table", key: `table:${r.game}`, again: 2 * 36e5, x: wireTable(r.game, r.code, p.n, SITE_ORIGIN), mine: O.b.posts.table, from: wireSender(O.b.posts.from, SITE_ORIGIN) });
  }
  async officeFetch(request, url) {
    const st = this.ctx.storage, out = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }), O = await (this.office ||= new Office(st)).load();
    const W = await this.postRoom(), book = () => ({ ...O.b, hooked: isTestSite(this.env) ? 1 : W.open() ? W.hook.at || 1 : 0 });   // hooked: since when there's a webhook
    if (url.pathname === "/book") { await this.sweep(); return out(book()); }
    if (url.pathname === "/sitefile") {
      if (request.method === "POST") { const r = await O.addFile(url.searchParams.get("name"), await request.arrayBuffer()); return out(r, r.status || 200); }
      const f = await O.file(url.searchParams.get("id") || ""); return f ? new Response(f.b, { headers: { "Content-Type": f.type } }) : new Response("", { status: 404 });
    }
    const b = await request.json().catch(() => ({})), names = Object.values(SQUAD_MAP), now = Date.now(), nm = names.includes(b.name) ? b.name : null; let r = { ok: true };
    const snow = async f => { const s = (await st.get("snow")) || { hits: {}, since: now }, g = (await st.get("snowguard")) || {}; f(s, g); await st.put({ snow: s, snowguard: g }); };
    if (b.a === "all") {}
    else if (b.a === "snow-reset") await st.put("snow", { hits: {}, since: now });
    else if (b.a === "snow-set" && nm && names.includes(b.from) && nm !== b.from) await snow(s => { const n = Math.max(0, Math.min(1e6, Math.floor(num(b.n)))), x = s.hits[nm] ||= {}; if (n) x[b.from] = n; else delete x[b.from]; });
    else if (b.a === "snow-free" && nm) await snow((s, g) => { g[nm] = { times: [], recent: [], until: 0 }; });
    else if (b.a === "snow-ban" && nm) await snow((s, g) => { g[nm] = { times: [], recent: [], until: now + Math.max(1, Math.min(720, num(b.hours) || ruleOf(O.b, "ban_hours"))) * 36e5, why: "office" }; });
    else if (b.a === "note-drop" && nm) r = await noteDrop(st, num(b.year), nm);
    else if (b.a === "rooms-clear") await st.put("rooms", {});
    else r = await O.act(b.who, b);
    if (r.error) return out(r, r.status || 400);
    BOOK_CLOSES.set(O.b.book.closes, O.b.nums?.note_max);
    const state = async () => { const s = (await st.get("snow")) || { hits: {}, since: now }, g = (await st.get("snowguard")) || {}, y = new Date(now + 108e5).getUTCFullYear(), notes = {}; for (const k of [y - 1, y]) { const x = await notesOf(st, k); if (Object.keys(x.notes).length || k === y) notes[k] = x; }
      return { snow: { ...s, bans: Object.entries(g).filter(([, x]) => x.until > now).map(([name, x]) => ({ name, until: x.until, why: x.why })) }, notes, rooms: Object.values((await st.get("rooms")) || {}), files: O.files, held: O.files.reduce((a, f) => a + f.size, 0) }; };
    return out({ ...r, book: book(), log: (await O.log()).map(({ before, ...e }) => ({ ...e, undo: before !== undefined })), ...(/^(set|put|save)$/.test(b.a) ? {} : { state: await state() }) });
  }
  async fetch(request) {
    const url = new URL(request.url);
    // the password guard object: wrong-password counts per address
    if (url.pathname === "/guard") {
      const ip = url.searchParams.get("ip") || "?", now = Date.now(), g = (await this.ctx.storage.get(`g:${ip}`)) || { n: 0, until: 0, first: now };
      if (now - g.first > 15 * 60e3 && now > g.until) { g.n = 0; g.first = now; }
      if (request.method === "POST") { g.n++; if (g.n >= 5) g.until = now + 15 * 60e3; await this.ctx.storage.put(`g:${ip}`, g); }
      return new Response(JSON.stringify({ locked: now < g.until, tries: g.n }), { headers: { "Content-Type": "application/json" } });
    }
    // the ledger object: every squad game's row, to work out the medals without some of them (server/ledger.mjs)
    if (url.pathname.startsWith("/ledger/")) {
      const L = this.ledger ||= new Ledger(this.ctx.storage, ledgerHelp(this.env)), b = await request.json().catch(() => ({})), r = url.pathname === "/ledger/without" ? await L.without(b) : await L.fill(b);
      return new Response(JSON.stringify(r), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    // the office: what teacup changed (/book), one change (/admin) and the files that were put up (/sitefile)
    if (["/book", "/admin", "/sitefile"].includes(url.pathname)) return this.officeFetch(request, url);
    if (["/snow", "/winter"].includes(url.pathname)) await this.sweep();
    // the lobby object also keeps the Wavelength cards: the built-in ones (some may be hidden) plus the squad's own
    if (url.pathname === "/cards") {
      const c = (await this.ctx.storage.get("cards")) || { custom: [], hidden: [] };
      if (request.method === "POST") {
        const b = await request.json().catch(() => ({})), clean = v => String(v || "").replace(/\s+/g, " ").trim().slice(0, 60);
        if (b.action === "add" && clean(b.l) && clean(b.r)) { if (c.custom.length < 300) c.custom.push({ id: crypto.randomUUID().slice(0, 8), l: clean(b.l), r: clean(b.r), by: clean(b.by).slice(0, 24), at: Date.now() }); }
        else if (b.action === "remove") { const before = c.custom.length; c.custom = c.custom.filter(x => x.id !== b.id); if (c.custom.length === before && /^b\d+$/.test(b.id || "")) { const i = Number(b.id.slice(1)); if (!c.hidden.includes(i)) c.hidden.push(i); } }
        else if (b.action === "edit" && clean(b.l) && clean(b.r)) {   // one that was built in is hidden, and the changed one takes its place
          const x = c.custom.find(q => q.id === b.id), i = /^b\d+$/.test(b.id || "") ? Number(b.id.slice(1)) : -1;
          if (x) Object.assign(x, { l: clean(b.l), r: clean(b.r) }); else if (WAVE_CARDS[i] && c.custom.length < 300) { if (!c.hidden.includes(i)) c.hidden.push(i); c.custom.push({ id: crypto.randomUUID().slice(0, 8), l: clean(b.l), r: clean(b.r), by: clean(b.by).slice(0, 24), at: Date.now() }); } }
        else if (b.action === "restore" && /^b\d+$/.test(b.id || "")) c.hidden = c.hidden.filter(i => i !== Number(b.id.slice(1)));
        else return new Response(JSON.stringify({ error: "Write both sides of the card." }), { status: 400, headers: { "Content-Type": "application/json" } });
        await this.ctx.storage.put("cards", c);
      }
      const builtIn = WAVE_CARDS.map(([l, r], i) => ({ id: `b${i}`, l, r, builtin: true, hidden: c.hidden.includes(i) }));
      const all = [...builtIn, ...c.custom];
      return new Response(JSON.stringify({ cards: all.filter(x => !x.hidden), hidden: builtIn.filter(x => x.hidden), custom: c.custom.length }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    // the lobby object also keeps the snowball fight: { target: { thrower: hits } }, and who is sitting out
    if (url.pathname === "/snow") {
      const S = (await this.ctx.storage.get("snow")) || { hits: {}, since: Date.now() }, G = (await this.ctx.storage.get("snowguard")) || {}, now = Date.now();
      if (request.method === "POST") {
        const b = await request.json().catch(() => ({})), me = G[b.from] ||= { times: [], recent: [], until: 0 };
        const n = Object.values(b.hits || {}).reduce((a, v) => a + v, 0);
        if (me.until <= now && (b.times || []).length) {
          me.times = [...me.times, ...b.times.filter(v => v > (me.times.at(-1) || 0))].slice(-60);
          me.recent = me.recent.filter(r => now - r.t < 45000);
          const why = b.free ? null : snowCheat(me.times);
          if (why) {   // out for a day, and what the clicker threw doesn't count
            for (const r of me.recent) for (const [to, c] of Object.entries(r.hits)) if (S.hits[to]?.[b.from]) { S.hits[to][b.from] -= c; if (S.hits[to][b.from] <= 0) delete S.hits[to][b.from]; }
            Object.assign(me, { until: now + (num(b.hours) || 24) * 36e5, why: why.why, gap: why.gap, times: [], recent: [] });
          } else if (n && n <= b.times.length) {
            for (const [to, c] of Object.entries(b.hits)) { const x = S.hits[to] ||= {}; x[b.from] = (x[b.from] || 0) + c; }
            me.recent.push({ t: now, hits: b.hits });
          }
          await this.ctx.storage.put({ snow: S, snowguard: G });
        }
      }
      const bans = Object.entries(G).filter(([, g]) => g.until > now).map(([name, g]) => ({ name, until: g.until, why: g.why, gap: g.gap }));
      return new Response(JSON.stringify({ ...S, bans }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    // The squad's builds and the cards of Code Name (server/*.mjs). `who` was worked out from the cookie.
    if (url.pathname === "/cardpic") {
      const q = Object.fromEntries(url.searchParams);
      if (request.method === "POST") { const O = await (this.office ||= new Office(this.ctx.storage)).load(), r = await cardPicPut(this.ctx.storage, q.who, q, await request.arrayBuffer(), mayDo(O.b, "cards", q.who ? { name: q.who, admin: q.who === SQUAD_MAP[ADMIN_ACCOUNT] } : null)); return new Response(JSON.stringify(r), { status: r.status || 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }); }
      const p = await cardPicGet(this.ctx.storage, q.id || ""); return p ? new Response(p.b, { headers: { "Content-Type": p.type } }) : new Response("", { status: 404 });
    }
    if (["/builds", "/codename-cards", "/yearnotes"].includes(url.pathname)) {
      const b = await request.json().catch(() => ({})), names = Object.values(SQUAD_MAP), out = v => new Response(JSON.stringify(v), { status: v?.status || 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      const O = await (this.office ||= new Office(this.ctx.storage)).load(), mayI = what => mayDo(O.b, what, b.who ? { name: b.who, admin: b.who === SQUAD_MAP[ADMIN_ACCOUNT] } : null);
      if (url.pathname === "/builds") { const B = await (this.builds ||= new Builds(this.ctx.storage, names)).load(); return out(b.write ? await B.act(b.who, b.admin, { ...b, max: ruleOf(O.b, "builds_max") }) : b.id ? { build: B.one(b.id) } : { builds: B.list(b) }); }
      BOOK_CLOSES.set(O.b.book.closes, O.b.nums?.note_max);
      if (url.pathname === "/yearnotes") return out(b.write ? await noteWrite(this.ctx.storage, b.who, b.year, b) : await notesOf(this.ctx.storage, b.year));
      return out(b.write ? await cardsEdit(this.ctx.storage, b.who, b, mayI("cards")) : await cardsOf(this.ctx.storage));
    }
    // The hats: { "Haze_card": where it sits on that picture, "zes/Haze_card": where zes put their own }. `who` was worked out from the cookie
    if (url.pathname === "/winter") {
      const st = this.ctx.storage, W = (await st.get("winter")) || { hats: {} }, out = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      if (request.method === "POST") {
        const b = await request.json().catch(() => ({})), all = b.admin === true, names = Object.values(SQUAD_MAP), clamp = (v, a, z, d) => Number.isFinite(Number(v)) ? Math.round(Math.max(a, Math.min(z, Number(v))) * 10) / 10 : d; let did = 0;
        for (const [key, h] of Object.entries(b.hats || {}).slice(0, 40)) {
          const [ok, own] = /^(?:(\w{1,20})\/)?[\w&()' -]{1,60}$/.exec(key) || []; if (!ok || key === "__proto__" || !(own ? names.includes(own) && (all || own === b.who) : all)) continue;
          delete W.hats[key]; did++;   // the newest at the end: only the last 30 of each person are kept
          if (h && typeof h === "object") W.hats[key] = { x: clamp(h.x, -20, 120, 50), y: clamp(h.y, -30, 110, 12), w: clamp(h.w, 12, 150, 60), r: clamp(h.r, -180, 180, 0), c: clamp(h.c, 0, 20, null), off: h.off === true || undefined };
          if (own) for (const k of Object.keys(W.hats).filter(k => k.startsWith(`${own}/`)).slice(0, -30)) delete W.hats[k];
        }
        if (did) await st.put("winter", { hats: W.hats }); else if (!all) return out({ error: b.hats ? "That's somebody else's hat." : "Only teacup can change that." }, 403);
        if (all && b.unban) { const G = (await st.get("snowguard")) || {}; if (G[b.unban]) { G[b.unban] = { times: [], recent: [], until: 0 }; await st.put("snowguard", G); } }
        if (all && b.reset_hits === true) await st.put("snow", { hits: {}, since: Date.now() });
      }
      return out({ hats: W.hats });
    }
    // the guest book and the post room. Who's asking was checked in worker.js; nobody else gets here
    if (url.pathname === "/visitors") {
      const V = this.visitors ||= new Visitors(this.ctx.storage), b = await request.json().catch(() => ({})), r = b.a === "guest" ? { ok: !!await V.guest(b.who, { made: b.made === true }) } : b.a === "quiz" ? { ok: await V.quiz(b.who, b.run, b.d || {}) } : b.a === "drop" ? { ok: await V.drop(b) } : await V.read(b);
      return new Response(JSON.stringify(r), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/wire") { const r = await this.wireFetch(await request.json().catch(() => ({}))); return new Response(JSON.stringify(r), { status: r.status || 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }); }
    // the lobby object: a small list of rooms with people in them
    if (url.pathname === "/report" || url.pathname === "/rooms") {
      const rooms = (await this.ctx.storage.get("rooms")) || {};
      if (request.method === "POST") {
        const r = await request.json().catch(() => null);
        const rk = r ? `${r.game || "wavelength"}:${r.code}` : null;
        if (r?.code) { const { who, did, ...seen } = r; if (r.players?.length) rooms[rk] = seen; else delete rooms[rk]; delete rooms[r.code]; }
        for (const [k, v] of Object.entries(rooms)) if (Date.now() - v.at > 6 * 3600e3) delete rooms[k];
        await this.ctx.storage.put("rooms", rooms);
        const x = await (this.visitors ||= new Visitors(this.ctx.storage)).report(r); if (x.fresh && x.who?.id.startsWith("squad:")) this.ctx.waitUntil(this.tableNews(r, x.who).catch(e => log("NEWS ERR", e.message)));
        return new Response("ok");
      }
      return new Response(JSON.stringify({ rooms: Object.values(rooms).filter(r => Date.now() - r.at < 6 * 3600e3).sort((a, b) => b.players.length - a.players.length || b.at - a.at) }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    await this.load();
    const code = String(url.searchParams.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    const game = ["imposter", "codename"].includes(url.searchParams.get("game")) ? url.searchParams.get("game") : "wavelength";
    // who this is comes from the worker (a signed session or a guest pass), never from the page
    let who = null; try { who = JSON.parse(decodeURIComponent(request.headers.get("X-Who") || "")); } catch (e) {}
    if (!who?.id) return new Response("Sign in or join as a guest first.", { status: 401 });
    let dirty = false;
    if (code && this.s.code !== code) { this.s.code = code; dirty = true; }
    if (this.s.game !== game) { this.s.game = game; dirty = true; }
    if (game === "codename") cnInit(this.s);
    const rules = request.headers.get("X-Rules"); if (rules) { let R = {}; try { R = JSON.parse(decodeURIComponent(rules)); } catch (e) {} const s = this.s, changed = JSON.stringify(R) !== JSON.stringify(s.rules || {}); s.rules = R;   // the office's clocks and limits for this game
      if (changed && s.cw && s.cw.phase !== "play" && R[s.cw.mode] != null) s.cw.timer = R[s.cw.mode]; if (changed && s.imp && R.rounds && (s.phase === "lobby" || s.phase === "reveal")) s.imp.rounds = R.rounds; if (changed) dirty = true; }
    const words = request.headers.get("X-Words");
    if (words) { try { this.s.words = JSON.parse(decodeURIComponent(words)); dirty = true; } catch (e) {} }
    if (dirty) await this.save();
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: null, who });
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, raw) {
    await this.load();
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const s = this.s, me = ws.deserializeAttachment() || {};
    const gone = this.heardFrom(ws);
    if (m.t === "ping") { try { ws.send('{"t":"pong"}'); } catch (e) {} if (gone) await this.onLeave(null); return; }
    if (m.t === "join") {
      const w = me.who; if (!w?.id) return;
      const id = w.id, taken = nm => s.players.some(x => x.id !== id && x.name === nm); let name = w.name;
      for (let i = 2; taken(name); i++) name = `${w.name} ${i}`;   // two guests with the same name
      ws.serializeAttachment({ id, who: w });
      const p = s.players.find(x => x.id === id), look = { name, pic: w.pic || undefined, guest: w.guest || undefined, hero: w.hero, art: w.art };
      if (p) Object.assign(p, look); else s.players.push({ id, ...look, pts: 0, rounds: 0 });
      if (s.players.length > 24) s.players = s.players.slice(-24);
      await this.save(); this.broadcast(); this.report(); return;
    }
    if (!me.id) return;
    if (s.game === "imposter") { if (await this.impMessage(m, me, ws)) { await this.save(); this.broadcast(); this.report(); } return; }
    if (s.game === "codename") {
      const was = s.cw?.phase, r = cnMessage(s, this.online(), me.id, m), no = text => { try { ws.send(JSON.stringify({ t: "err", text })); } catch (e) {} }; if (!r) return;
      if (r.err) return no(r.err);
      if (r.deal) {
        let cards = null; try { cards = await (await this.env.WAVE.get(this.env.WAVE.idFromName(WAVE_LOBBY)).fetch("https://wave/codename-cards", { method: "POST", body: "{}" })).json(); } catch (e) {}
        if (!cards?.easy) cards = cardsPublic(cardsFirst());
        const why = cnMissing(s, this.online(), cards); if (why) return no(why);
        cnDeal(s, cards);
      }
      if (was === "play" && s.cw.phase === "over") this.note(cnResult(s));
      await this.cwAfter(); return;
    }
    const isPsy = s.psychic === me.id;
    if (m.t === "dial") {
      if (s.phase !== "guess" || isPsy) return;
      const g = s.guesses[me.id] || (s.guesses[me.id] = { v: 50 });
      if (g.locked) return;
      g.v = Math.round(Math.max(0, Math.min(100, Number(m.v) || 0)) * 10) / 10; g.moved = true;
      // only the psychic sees where everyone is pointing while they guess
      const out = JSON.stringify({ t: "dial", id: me.id, v: g.v });
      const firstMove = !g.told; g.told = true;
      for (const o of this.ctx.getWebSockets()) {
        const oid = o.deserializeAttachment()?.id;
        if (oid === s.psychic || (oid === me.id && o !== ws)) { try { o.send(out); } catch (e) {} }
      }
      if (firstMove) this.broadcast(); // everyone sees that this player has started moving
      if (m.end || firstMove) await this.save(); // kept if the room naps while people argue
      return;
    }
    if (m.t === "start" && (s.phase === "lobby" || s.phase === "reveal")) await this.newRound();
    else if (m.t === "reroll" && s.phase === "clue" && isPsy) await this.drawCard();
    else if (m.t === "skip" && s.phase === "clue" && !this.online().has(s.psychic)) { s.round = Math.max(0, s.round - 1); await this.newRound(); }
    else if (m.t === "clue" && s.phase === "clue" && isPsy) { s.clue = String(m.text || "").trim().slice(0, 80) || "(said out loud)"; s.phase = "guess"; s.guesses = {}; }
    else if (m.t === "lock" && s.phase === "guess" && !isPsy) {
      const g = s.guesses[me.id] || (s.guesses[me.id] = { v: 50 });
      if (m.v != null) g.v = Math.round(Math.max(0, Math.min(100, Number(m.v) || 0)) * 10) / 10;
      g.locked = !g.locked;
      const left = this.guessers().filter(p => !s.guesses[p.id]?.locked);
      if (!left.length) this.reveal();
    } else if (m.t === "reveal" && s.phase === "guess") this.reveal();
    else if (m.t === "reset") { Object.assign(s, { phase: "lobby", round: 0, log: [], card: null, target: null, clue: "", last: null, guesses: {}, psychic: null, psyTurn: 0 }); for (const p of s.players) { p.pts = 0; p.rounds = 0; } }
    else return;
    await this.save(); this.broadcast(); this.report();
  }
  // Code Name: save, tell everyone, and set the alarm for when the turn's time is up
  async cwAfter() {
    const cw = this.s.cw; cnSeat(this.s, this.online()); if (cw.phase === "play" && cw.ends && !this.online().size) cw.ends = 0;   // nobody's here: the clock waits
    await this.save(); if (cw.phase === "play" && cw.ends) await this.ctx.storage.setAlarm(cw.ends + 200); else await this.ctx.storage.deleteAlarm?.();
    this.broadcast(); this.report();
  }
  async alarm() { await this.load(); if (this.s.game === "codename" && this.s.cw && cnTimeUp(this.s)) await this.cwAfter(); }
  async onLeave(ws) {
    this.closing = ws;
    await this.load();
    const s = this.s;
    if (s.game === "imposter") {
      const I = s.imp || {};
      if (s.phase === "clues" && this.impCurrent() === null) s.phase = "vote";
      if (s.phase === "vote" && I.order?.filter(id => this.online().has(id)).every(id => I.votes?.[id]) && Object.keys(I.votes || {}).length) this.impTally();
      await this.save(); this.broadcast(); this.report(); this.closing = null; return;
    }
    if (s.game === "codename") { if (s.cw?.phase === "play" && s.cw.ends && !this.online().size) await this.cwAfter(); else { this.broadcast(); this.report(); } this.closing = null; return; }
    // if everyone still here has locked in, don't make them wait for someone who left
    if (s.phase === "guess" && this.guessers().length && this.guessers().every(p => s.guesses[p.id]?.locked)) { this.reveal(); await this.save(); }
    this.broadcast(); this.report();
    this.closing = null;
  }
  async webSocketClose(ws, code) { try { ws.close(code >= 3000 ? code : 1000); } catch (e) {} await this.onLeave(ws); }
  async webSocketError(ws) { await this.onLeave(ws); }
}
