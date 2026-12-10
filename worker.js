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
    out[h.id] = { name: h.name || null, gloat: img.hero_card_gloat || null, critical: img.hero_card_critical || null, card: img.icon_hero_card || null, spikes };
  }
  return out;
}

let heroArtInFlight = null;
async function ensureOfficialHeroArt(env, ctx) {
  if (OFFICIAL_HERO_ART) return OFFICIAL_HERO_ART;
  if (!heroArtInFlight) heroArtInFlight = loadOfficialHeroArt(env, ctx).finally(() => { heroArtInFlight = null; });
  return heroArtInFlight;
}
async function loadOfficialHeroArt(env, ctx) {
  try {
    const res = await getEndpointData("assets:heroes:art:v2", `${API_BASE}/assets/heroes`, CONFIG.TTL.ITEM_ASSETS, env, ctx, false, slimHeroAssets);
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
  const rec = { most_kills: 0, most_assists: 0, most_deaths: 0, most_net_worth: 0, most_last_hits: 0, most_denies: 0, most_obj_damage: null, most_healing: null, most_damage: null };
  for (const m of matches) {
    if (isStreetBrawlMatch(m)) continue; // brawl rounds would distort single-game peaks
    rec.most_kills = Math.max(rec.most_kills, num(m.player_kills));
    rec.most_assists = Math.max(rec.most_assists, num(m.player_assists));
    rec.most_deaths = Math.max(rec.most_deaths, num(m.player_deaths));
    rec.most_net_worth = Math.max(rec.most_net_worth, num(m.net_worth));
    rec.most_last_hits = Math.max(rec.most_last_hits, num(m.last_hits));
    rec.most_denies = Math.max(rec.most_denies, num(m.denies));
  }
  return rec;
}

// Squad ranks in ONE call. Returns { "<account_id>": rankPayload }.
async function getSquadRankMap(env, ctx, force = false) {
  const res = await getEndpointData("rank:squad", SQUAD_RANK_URL, CONFIG.TTL.RANK, env, ctx, force);
  const map = {};
  for (const r of (Array.isArray(res.data) ? res.data : [])) map[String(r.account_id)] = r;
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

async function getItemAssetsMap(env, ctx) {
  const slimKey = "assets:items:slim:v56";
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
          name: pickField(it, ["name", "display_name", "class_name"]) || `Item ${id}`,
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
  const won = matchWon(m);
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
    result_color: won ? "#3BA55D" : "#992D22",
    result_color_int: won ? 3908957 : 10038562,
    // NEW: confirmed directly from BotGhost's own docs - the "Custom Button
    // Style" field on a button action accepts exactly these keywords:
    // PRIMARY (blue), SECONDARY (grey), SUCCESS (green), DANGER (red).
    // Drop this straight into that field so each "Game N" button under a
    // player's profile turns green on a win / red on a loss.
    button_style: won ? "SUCCESS" : "DANGER",
    kills, deaths, assists,
    kd_ratio: Number((deaths > 0 ? (kills / deaths) : kills).toFixed(2)),
    kda_ratio: Number((deaths > 0 ? ((kills + assists) / deaths) : (kills + assists)).toFixed(2)),
    kda_line: `${kills} / ${deaths} / ${assists}`,
    outcome: won ? "Victory" : "Defeat",
    won,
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

// ============================================================
// NEW: RANK-UP / DERANK ALERTS (posts to a Discord webhook from the cron)
// ============================================================
// The cron already snapshots everyone's rank every ~10 min (see
// appendRankHistorySnapshot above). This announces an actual TIER change
// (rank up or derank) to a Discord webhook - your "spam room". Set the
// webhook URL as a Worker environment variable / secret named
// RANK_ALERT_WEBHOOK_URL (Cloudflare dashboard -> your Worker -> Settings ->
// Variables). If it's not set, this is a silent no-op, so nothing breaks
// before you configure it.
//
// Design choices (all deliberate):
//   - Only announces when rank or SUBRANK changed, NOT a pure rank_points
//     wiggle (points move every game; that's not a "rank up").
//   - DEDUP: stores the last-announced change timestamp per player in KV
//     (rank_announce_last:${id}). A change is announced once, never re-posted
//     on the next 10-min tick while the same two snapshots stay newest.
//   - BASELINE on first run: the very first time this sees a player (no
//     stored timestamp yet), it records the current change silently WITHOUT
//     posting - so deploying this doesn't dump a burst of old, already-
//     happened rank changes into the channel. Only changes AFTER that
//     baseline get announced.
//   - The webhook POST is awaited (fire-and-forget network calls in a CF
//     cron can be dropped when the execution context ends - same lesson as
//     the KV writes).
async function maybeAnnounceRankChange(id, history, env) {
  const webhook = env.RANK_ALERT_WEBHOOK_URL;
  if (!webhook) return; // feature off until the secret is set
  if (!Array.isArray(history) || history.length < 2) return;

  const kvBinding = env.DEADLOCK_KV || env.KV;
  if (!kvBinding) return;

  const curr = history[history.length - 1];
  const prev = history[history.length - 2];

  // Only a real tier change - ignore point-only movements.
  const rankChanged = curr.rank !== prev.rank || curr.subrank !== prev.subrank;
  if (!rankChanged) return;

  const dedupKey = `rank_announce_last:${id}`;
  let lastAnnouncedTs = null;
  try {
    const raw = await kvBinding.get(dedupKey);
    if (raw != null) lastAnnouncedTs = Number(raw);
  } catch (e) { /* treat as unset */ }

  // First time we've ever looked at this player: record a baseline and do
  // NOT announce (avoids spamming historical changes on first deploy).
  if (lastAnnouncedTs == null) {
    try { await kvBinding.put(dedupKey, String(curr.ts)); } catch (e) { /* ignore */ }
    return;
  }

  // Already announced this exact change (or an older one)? Skip.
  if (curr.ts <= lastAnnouncedTs) return;

  const up = curr.rank > prev.rank || (curr.rank === prev.rank && curr.subrank > prev.subrank);
  const nickname = SQUAD_MAP[id] || `Player ${id}`;
  const mention = discordMention(id);

  const embed = {
    title: `${up ? "📈" : "📉"} ${nickname} ${up ? "ranked up" : "deranked"}!`,
    description: `${prev.rank_name} → **${curr.rank_name}**`,
    color: up ? 3908957 : 10038562, // green / red
    thumbnail: { url: RANK_BADGE_IMAGES[curr.rank] || undefined }
  };
  const payload = { embeds: [embed] };
  if (mention) payload.content = mention; // ping them in the spam room

  try {
    const resp = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    // Only advance the dedup marker if Discord actually accepted the post
    // (2xx). If it failed, leave the marker so the next cron tick retries.
    if (resp.ok) {
      await kvBinding.put(dedupKey, String(curr.ts));
    } else {
      log("RANK ALERT ERR", `webhook returned ${resp.status} for ${id}`);
    }
  } catch (e) {
    log("RANK ALERT ERR", `webhook post failed for ${id}: ${e.message}`);
  }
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
  const [{ totals, error }, histories, rankHistories] = await Promise.all([
    getSquadWindowTotals(env, ctx, startS, endS, ttlMs),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false))),
    Promise.all(squadIds.map(async id => {
      if (!kvBinding) return [];
      try { const raw = await kvBinding.get(`rank_history:${id}`); const h = raw ? JSON.parse(raw) : []; return Array.isArray(h) ? h : []; }
      catch (e) { return []; }
    }))
  ]);
  const endBound = endS ?? Math.floor(Date.now() / 1000);

  const board = squadIds.map((id, idx) => {
    const base = { account_id: id, nickname: SQUAD_MAP[id], mention: discordMention(id), photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL };
    if (!totals) return { ...base, has_data: false, error_code: error };
    const t = totals[id] ?? emptyAccountTotals();

    // Ranked points come from each ranked match's own ranked_delta.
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
  const historyResults = await Promise.all(
    squadIds.map(id => getEndpointData(
      `history:${id}`,
      `https://api.deadlock-api.com/v1/players/${id}/match-history`,
      CONFIG.TTL.HISTORY, env, ctx, false
    ))
  );

  const board = squadIds.map((id, idx) => {
    const raw = historyResults[idx].data;
    const matches = extractMatchList(raw);

    let best = null;
    for (const m of matches) {
      const value = m[rawField] ?? 0;
      const won = m.match_result === m.player_team;
      if (!best || value > best.value) {
        best = {
          value,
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
                             matches_scanned: matches.length
    };
  });

  board.sort((a, b) => b[resultKey] - a[resultKey]);
  board.forEach((member, idx) => member.position = idx + 1);
  return board;
}

function buildKillRecordLeaderboard(env, ctx) {
  return buildSingleMatchRecordLeaderboard(env, ctx, "player_kills", "best_kills");
}

function buildAssistRecordLeaderboard(env, ctx) {
  return buildSingleMatchRecordLeaderboard(env, ctx, "player_assists", "best_assists");
}

// ============================================================
// NEW: ACHIEVEMENT / BADGE SYSTEM (permanent unlocks)
// ============================================================
// Only built on CONFIRMED raw match fields (player_kills, player_deaths,
// player_assists, denies, net_worth, match_duration_s, hero_id, win/loss).
// No badge here depends on per-match damage or healing - those fields were
// checked and don't exist in the raw match object we've ever seen (only as
// LIFETIME totals in account_stats), so any "40k damage in a game" or
// "10k healing" badge isn't buildable with what we have.

// NEW: for streak-based badges (Free Fall, Giant Slayer) - scans a match
// list in CHRONOLOGICAL order (sorts internally, so caller doesn't need to
// worry about the original order) and returns the match that completed a
// run of `count` consecutive wins/losses, or null if no such run exists.
function findConsecutiveStreak(matches, count, wantWin) {
  const sorted = [...matches].sort((a, b) => (a.start_time ?? 0) - (b.start_time ?? 0));
  let streak = 0;
  for (const m of sorted) {
    if (!badgeHasOutcome(m)) { streak = 0; continue; }
    const won = m.match_result === m.player_team;
    if (won === wantWin) {
      streak++;
      if (streak >= count) return m; // the match that completed the streak
    } else {
      streak = 0;
    }
  }
  return null;
}


// CONFIRMED date (already used elsewhere in this file, e.g. TEAM_NAMES/rank
// tier comments) - Deadlock's ranked overhaul, "Beta Season 1", launched
// July 30, 2026. Used by the Heater badge below to only count streaks from
// the CURRENT season forward, not lifetime ranked history.
const RANKED_SEASON1_START_S = CONFIG.BADGE_RANKED_START_S; // month is 0-indexed: 6 = July

// BADGE NAMES: rewritten to be punchy + clear (Statlocker-style). The `name`
// is short and evocative; the exact unlock condition ALWAYS travels with it
// in `desc` (the badge output shows both together, "emoji Name — desc"), so
// a fun name is never cryptic - you can always read exactly what it takes.
// IMPORTANT: the `id` of each badge is a permanent KV storage key for who's
// already earned it (see scanAndStoreBadges) - the ids are DELIBERATELY
// unchanged so renaming a badge doesn't silently wipe anyone's earned
// history. Only display `name`s (and a few descs) changed here; every
// `check`/`streakCheck` condition is identical to before.
// NEW: every badge now carries an inherent difficulty `tier`
// ("common" / "rare" / "legendary") - a FIXED property of how hard the
// condition is, distinct from the DYNAMIC squad-rarity (holder count). Both
// axes are useful: a legendary badge only 1 squad member has is the ultimate
// flex. BADGE_TIER_META (below the array) maps each tier to an emoji/label
// for display.
const BADGE_DEFINITIONS = [
  // --- Combat ---
  { id: "kills_25", name: "Rampage", emoji: "💥", tier: "uncommon", desc: "25+ kills in a single match", check: m => (m.player_kills ?? 0) >= 25 },
  { id: "bloodbath_40", name: "Bloodbath", emoji: "🩸", tier: "legendary", desc: "40+ kills in a single match", check: m => (m.player_kills ?? 0) >= 40 },
  { id: "kda_perfect", name: "Two-Way Terror", emoji: "⭐", tier: "uncommon", desc: "20+ kills AND 20+ assists in the same match", check: m => (m.player_kills ?? 0) >= 20 && (m.player_assists ?? 0) >= 20 },
  // --- Support / Utility --- (Playmaker < Pure Support, clean ladder; Assist Machine lives further down under "Harder tiers of existing badges")
  { id: "assists_30", name: "Playmaker", emoji: "🤝", tier: "common", desc: "30+ assists in a single match", check: m => (m.player_assists ?? 0) >= 30 },
  { id: "support_machine", name: "Pure Support", emoji: "🫡", tier: "legendary", desc: "25+ assists with 0 kills - fully team-first", check: m => (m.player_kills ?? 0) === 0 && (m.player_assists ?? 0) >= 25 },
  { id: "deny_king_15", name: "Gatekeeper", emoji: "🚫", tier: "uncommon", desc: "15+ denies in a single match", check: m => (m.denies ?? 0) >= 15 },
  { id: "reliable_backup", name: "Reliable Backup", emoji: "🤝", tier: "uncommon", desc: "Win with 20+ assists and no more than 3 deaths", check: m => m.match_result === m.player_team && m.player_assists >= 20 && m.player_deaths <= 3 },
// --- Survival --- (Untouchable < Immortal, clean ladder)
{ id: "flawless_0d", name: "Untouchable", emoji: "🛡️", tier: "common", desc: "Won with 12+ kills and 0 deaths", check: m => m.match_result === m.player_team && (m.player_kills ?? 0) >= 12 && (m.player_deaths ?? 0) === 0 },
{ id: "the_wall", name: "The Wall", emoji: "🧱", tier: "uncommon", desc: "0 deaths across a 40+ minute match", check: m => (m.player_deaths ?? 0) === 0 && (m.match_duration_s ?? 0) >= 40 * 60 },
{ id: "feeding_20", name: "Practice Dummy", emoji: "🍔", tier: "uncommon", desc: "20+ deaths in a single match (oof)", check: m => (m.player_deaths ?? 0) >= 20 },
{ id: "pacifist_win", name: "I Have No Enemies", emoji: "🕊️", tier: "uncommon", desc: "Won a 30+ min match with 0 kills (Street Brawl excluded)", check: m => m.match_result === m.player_team && (m.player_kills ?? 0) === 0 && (m.match_duration_s ?? 0) >= 30 * 60 && !isStreetBrawlMatch(m) },
// --- Wealth / Farming --- (Big Spender < High Roller < Whale, three tiers)
{ id: "net_worth_40k", name: "Big Spender", emoji: "💰", tier: "common", desc: "40,000+ net worth in a single match", check: m => (m.net_worth ?? 0) >= 40000 },
{ id: "net_worth_80k", name: "High Roller", emoji: "💎", tier: "uncommon", desc: "80,000+ net worth in a single match", check: m => (m.net_worth ?? 0) >= 80000 },
{ id: "net_worth_100k", name: "Whale", emoji: "🐋", tier: "legendary", desc: "100,000+ net worth in a single match", check: m => (m.net_worth ?? 0) >= 100000 },
{ id: "last_hits_150", name: "Farmhand", emoji: "💯", tier: "common", desc: "150+ last hits in a single match", check: m => (m.last_hits ?? 0) >= 150 },
{ id: "last_hits_300", name: "Combine Harvester", emoji: "🏹", tier: "legendary", desc: "450+ last hits in a single match", check: m => (m.last_hits ?? 0) >= 450 },
// --- Time-based ---
{ id: "marathon_70", name: "Marathon", emoji: "⏱️", tier: "legendary", desc: "Won a match lasting 70+ minutes", check: m => (m.match_duration_s ?? 0) >= 70 * 60 && m.match_result === m.player_team },
{ id: "night_owl", name: "Night Owl", emoji: "🦉", tier: "common", desc: "Played a match between midnight and 5am (Kuwait time)", check: m => {
  if (!m.start_time) return false;
  const saudiHour = (new Date(m.start_time * 1000).getUTCHours() + 3) % 24; // UTC+3, matches the weekly checkpoint timezone
  return saudiHour >= 0 && saudiHour < 5;
} },
// --- Level ---
// NOTE: the actual hero level cap is 36 (confirmed via deadlockrank.com and
// SteamDB's ability-progression page). The `id` stays "max_level_35" as a
// permanent KV key so nobody's earned badge resets - only name/desc/check
// reflect the correct 36.
{ id: "max_level_35", name: "Maxed Out", emoji: "📈", tier: "common", desc: "Reached hero level 36 (the true cap) in a single match", check: m => (m.hero_level ?? 0) >= 36 },
// --- Harder tiers of existing badges ---
{ id: "god_mode", name: "Immortal", emoji: "🔥", tier: "legendary", desc: "Won with 15+ kills and 0 deaths", check: m => m.match_result === m.player_team && (m.player_kills ?? 0) >= 15 && (m.player_deaths ?? 0) === 0 },
{ id: "denial_master_30", name: "Lockdown", emoji: "⛔", tier: "legendary", desc: "30+ denies in a single match", check: m => (m.denies ?? 0) >= 30 },
{ id: "the_machine_40", name: "Assist Machine", emoji: "🦾", tier: "legendary", desc: "40+ assists in a single match", check: m => (m.player_assists ?? 0) >= 40 },
// --- New single-match badges ---
{ id: "glass_cannon_20", name: "Glass Cannon", emoji: "🔫", tier: "rare", desc: "20+ kills AND 20+ deaths in the same match", check: m => (m.player_kills ?? 0) >= 20 && (m.player_deaths ?? 0) >= 20 },
{ id: "denial_of_service", name: "Lane Ghost", emoji: "😴", tier: "common", desc: "0 last hits and 0 denies - a total lane non-factor", check: m => (m.last_hits ?? 0) === 0 && (m.denies ?? 0) === 0 },
{ id: "iron_curtain", name: "Flawless", emoji: "🚧", tier: "common", desc: "0 deaths in a match of any length", check: m => (m.player_deaths ?? 0) === 0 },
// --- Untapped fields ---
{ id: "street_fighter", name: "Street Fighter", emoji: "🥊", tier: "common", desc: "Won a Street Brawl match", check: m => isStreetBrawlMatch(m) && m.match_result === m.player_team },
// --- Streak badges (scan match order, not one match at a time) ---
// UPDATED: restricted to Beta Season 1 (July 30 2026) and forward - was
// counting ranked win streaks from a player's ENTIRE ranked history,
// which turned out to make this trivially easy (6/6 of the squad had it)
// since old pre-overhaul ranked matches counted too. Same ranked-only
// pre-filter as before, now ALSO requires start_time to be in-season.
{ id: "giant_slayer_streak5", name: "Heater", emoji: "🗡️", tier: "rare", desc: "Won 5 ranked matches in a row (Beta Season 1 and forward)", streakCheck: matches => findConsecutiveStreak(matches.filter(m => isRankedMatch(m) && (m.start_time ?? 0) >= RANKED_SEASON1_START_S), 5, true) },

// ============================================================
// NEW BADGES (added this revision). All buildable from confirmed
// match-history fields. Streak/scan badges use streakCheck (whole-list).
// ============================================================
// --- Legendary combat ---
{ id: "triple_threat", name: "Triple Threat", emoji: "🎖️", tier: "legendary", desc: "15+ kills, 15+ assists AND 15+ denies in one match", check: m => (m.player_kills ?? 0) >= 15 && (m.player_assists ?? 0) >= 15 && (m.denies ?? 0) >= 15 },
// --- Rare combat / farm ---
{ id: "executioner_20k", name: "Executioner", emoji: "🔪", tier: "rare", desc: "20+ kills with under 3 deaths in a match", check: m => (m.player_kills ?? 0) >= 20 && (m.player_deaths ?? 0) < 3 },
// NOTE: `id` stays "efficient_1300" as a permanent KV key so nobody's
// earned badge resets - only name/desc/check reflect the raised 1800 bar.
{ id: "efficient_1300", name: "Efficient", emoji: "⚙️", tier: "rare", desc: "1,800+ souls per minute in a 30+ min match (Street Brawl excluded)", check: m => {
  const dur = m.match_duration_s ?? 0;
  if (dur < 30 * 60) return false; // was 10+ min - too short a window to prove sustained efficiency, not just an early-game lead
  if (isStreetBrawlMatch(m)) return false;
  return (m.net_worth ?? 0) / (dur / 60) >= 1800;
} },
// --- Common survival ---
{ id: "survivor_10d", name: "Survivor", emoji: "🧟", tier: "common", desc: "Won a match despite dying 10+ times", check: m => m.match_result === m.player_team && (m.player_deaths ?? 0) >= 10 },
// --- Whole-history scan badges (use streakCheck: given the full match
//     list, return a representative match if the condition is met, else null) ---
// Unstoppable: filters to RANKED matches first, so standard/brawl/bot games
// in between are invisible and can't break the streak (only a ranked LOSS
// breaks it) - exactly the requested behavior. Same pattern as Heater, x10.
{ id: "unstoppable_streak10", name: "Unstoppable", emoji: "👑", tier: "legendary", desc: "Won 10 ranked matches in a row (Beta Season 1 and forward; non-ranked games do not break the streak)", streakCheck: matches => findConsecutiveStreak(matches.filter(m => isRankedMatch(m) && (m.start_time ?? 0) >= RANKED_SEASON1_START_S), 10, true) },
{ id: "one_trick_150", name: "One-Trick Pony", emoji: "🐴", tier: "rare", desc: "Played 150+ non-Brawl matches on a single hero", streakCheck: matches => {
  const counts = {};
  for (const m of matches) {
    if (!badgeValidStat(m, "hero_id") || m.hero_id <= 0) continue;
    counts[m.hero_id] = (counts[m.hero_id] || 0) + 1;
    if (counts[m.hero_id] >= 150) return m;
  }
  return null;
} },
{ id: "jack_of_all_30", name: "Jack of All Trades", emoji: "🃏", tier: "rare", desc: "Played 30+ different heroes in non-Brawl matches", streakCheck: matches => {
  const seen = new Set();
  for (const m of matches) {
    if (!badgeValidStat(m, "hero_id") || m.hero_id <= 0) continue;
    seen.add(m.hero_id);
    if (seen.size >= 30) return m;
  }
  return null;
} }

];

// Explicit inputs prevent unknown stats from becoming zero-value unlocks.
function badgeValidStat(m, field) {
  return typeof m?.[field] === "number" && Number.isFinite(m[field]) && m[field] >= 0;
}
function badgeHasOutcome(m) {
  return [0, 1].includes(m?.match_result) && [0, 1].includes(m?.player_team);
}
const BADGE_INPUTS = {
  kills_25: ["player_kills"], bloodbath_40: ["player_kills"],
  kda_perfect: ["player_kills", "player_assists"], assists_30: ["player_assists"],
  support_machine: ["player_kills", "player_assists"], deny_king_15: ["denies"],
  reliable_backup: ["player_assists", "player_deaths"],
  flawless_0d: ["player_kills", "player_deaths"], the_wall: ["player_deaths", "match_duration_s"],
  feeding_20: ["player_deaths"], pacifist_win: ["player_kills", "match_duration_s"],
  net_worth_40k: ["net_worth"], net_worth_80k: ["net_worth"], net_worth_100k: ["net_worth"],
  last_hits_150: ["last_hits"], last_hits_300: ["last_hits"], marathon_70: ["match_duration_s"],
  night_owl: ["start_time"], max_level_35: ["hero_level"], god_mode: ["player_kills", "player_deaths"],
  denial_master_30: ["denies"], the_machine_40: ["player_assists"],
  glass_cannon_20: ["player_kills", "player_deaths"], denial_of_service: ["last_hits", "denies"],
  iron_curtain: ["player_deaths"], street_fighter: [],
  triple_threat: ["player_kills", "player_assists", "denies"], executioner_20k: ["player_kills", "player_deaths"],
  efficient_1300: ["net_worth", "match_duration_s"], survivor_10d: ["player_deaths"]
};
const BADGE_NEEDS_WIN = new Set(["reliable_backup", "flawless_0d", "pacifist_win", "marathon_70", "god_mode", "street_fighter", "survivor_10d"]);
const BADGE_JOKE_IDS = new Set(["feeding_20", "glass_cannon_20", "denial_of_service"]);
function badgeModeAllowed(def, m) {
  if (def.mode_policy === "all") return true;
  return def.mode_policy === "street_brawl" ? isStreetBrawlMatch(m) : !isStreetBrawlMatch(m);
}
function badgeHistory(matches) {
  const byId = new Map();
  for (const m of Array.isArray(matches) ? matches : []) {
    if (!m || m.match_id == null) continue;
    const previous = byId.get(String(m.match_id));
    if (!previous || Object.values(m).filter(v => v != null).length > Object.values(previous).filter(v => v != null).length)
      byId.set(String(m.match_id), m);
  }
  return [...byId.values()].sort((a, b) => (a.start_time ?? 0) - (b.start_time ?? 0));
}
for (const def of BADGE_DEFINITIONS) {
  def.mode_policy = def.id === "street_fighter" ? "street_brawl" : def.id === "night_owl" ? "all" : "non_brawl";
  def.mode_label = def.mode_policy === "all" ? "All modes" : def.mode_policy === "street_brawl" ? "Street Brawl only" : "Street Brawl excluded";
  if (def.mode_policy === "non_brawl" && !/Brawl/i.test(def.desc)) def.desc += " (Street Brawl excluded)";
  if (def.check) {
    const check = def.check;
    def.check = m => badgeModeAllowed(def, m)
    && (BADGE_INPUTS[def.id] || []).every(field => badgeValidStat(m, field))
    && (!BADGE_NEEDS_WIN.has(def.id) || badgeHasOutcome(m)) && check(m);
  }
  if (def.streakCheck) {
    const check = def.streakCheck;
    def.streakCheck = matches => {
      const eligible = badgeHistory(matches).filter(m => badgeModeAllowed(def, m));
      if (["giant_slayer_streak5", "unstoppable_streak10"].includes(def.id)
        && eligible.some(m => isRankedMatch(m) && (!badgeValidStat(m,"start_time") || m.start_time <= 0))) return null;
      return check(eligible);
    };
  }
}
function badgeRecordActive(info) {
  return !!info && !["unverified", "invalid_rule"].includes(info.validation_status);
}

// Best observed attempt for single-match goals, observed totals for collection
// goals. Compound goals always measure one match, never mix separate games.

// Tier display metadata - maps each inherent difficulty tier to an emoji +
// label, matching the 🟢/🔴/🟡 legend. Used to tag badges in the output.
// NEW: "uncommon" sits between common and rare - added after real squad
// data showed several "rare" badges were actually being earned by 3-5 of 6
// squad members (Rampage, Two-Way Terror, The Wall, I Have No Enemies,
// High Roller), which is too common for "rare" but clearly harder than
// the always-6/6 "common" badges.
const BADGE_TIER_META = {
  common:    { emoji: "🟢", label: "Common" },
  uncommon:  { emoji: "🔵", label: "Uncommon" },
  rare:      { emoji: "🔴", label: "Rare" },
  legendary: { emoji: "🟡", label: "Legendary" }
};

// Saved evidence lets rule updates verify an unlock even when its match
// is no longer in the API history. Unknown legacy awards stay preserved,
// but are not presented as confirmed until a qualifying match is found.
const BADGE_RULE_VERSION = 4; // v4: ranked streaks re-checked with the fixed isRankedMatch()
async function scanAndStoreBadges(id, matches, env) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return;
  const key = `badges:${id}`;
  let earned = {};
  try {
    const raw = await kv.get(key);
    if (raw) earned = JSON.parse(raw);
  } catch (e) { log("BADGES ERR", `read ${key}: ${e.message}`); return; }
  const history = badgeHistory(matches);
  const newlyEarned = [];
  let dirty = false;
  for (const def of BADGE_DEFINITIONS) {
    const previous = earned[def.id];
    if (previous?.rule_version === BADGE_RULE_VERSION && previous.validation_status === "verified") continue;
    let trigger = null;
    const priorMatch = previous && (history.find(m => String(m.match_id) === String(previous.match_id)) || previous.evidence);
    if (previous && def.check && priorMatch && def.check(priorMatch)) trigger = priorMatch;
    if (!trigger) trigger = def.streakCheck ? def.streakCheck(history) : history.find(m => def.check(m));
    if (trigger) {
      const matchDate = badgeValidStat(trigger,"start_time") && trigger.start_time > 0 ? trigger.start_time * 1000 : null;
      const evidenceFields = new Set([...(BADGE_INPUTS[def.id] || []), "match_id", "hero_id", "start_time", "match_result", "player_team", "game_mode", "brawl_avg_round_time_s", "brawl_score_team0", "brawl_score_team1"]);
      const evidence = Object.fromEntries([...evidenceFields].filter(f => trigger[f] != null).map(f => [f,trigger[f]]));
      earned[def.id] = {
        earned_at: previous?.earned_at || Date.now(), discovered_at: previous?.discovered_at || previous?.earned_at || Date.now(),
        earned_match_at: matchDate, match_id:String(trigger.match_id),
        hero:HERO_DICTIONARY[trigger.hero_id] || `Unknown (${trigger.hero_id})`,
        rule_version:BADGE_RULE_VERSION, validation_status:"verified", evidence
      };
      if (previous && !badgeRecordActive(previous)) earned[def.id].legacy_record = previous.legacy_record || previous;
      if (!previous) newlyEarned.push({...def, ...earned[def.id]});
      dirty = true;
    } else if (previous) {
      // A collection/streak cannot be disproved from a truncated history.
      const knownWrongMode = priorMatch && !badgeModeAllowed(def, priorMatch);
      const beforeRankedPeriod = priorMatch && ["giant_slayer_streak5", "unstoppable_streak10"].includes(def.id)
      && badgeValidStat(priorMatch,"start_time") && priorMatch.start_time < CONFIG.BADGE_RANKED_START_S;
      const inputsKnown = priorMatch && (BADGE_INPUTS[def.id] || []).every(f => badgeValidStat(priorMatch,f))
      && (!BADGE_NEEDS_WIN.has(def.id) || badgeHasOutcome(priorMatch));
      const status = (def.check && inputsKnown) || knownWrongMode || beforeRankedPeriod ? "invalid_rule" : "unverified";
      if (previous.validation_status !== status || previous.rule_version !== BADGE_RULE_VERSION) {
        earned[def.id] = {...previous, validation_status:status, rule_version:BADGE_RULE_VERSION}; dirty = true;
      }
    }
  }
  if (dirty) await kv.put(key,JSON.stringify(earned));
  return {earned,newlyEarned};
}

// NEW: how many of the 6 squad members have earned each badge. This is what
// turns badges from a boring "who has more" count into a PRESTIGE thing -
// a badge only 1 person has is a real flex, one everyone has is wallpaper.
// Reads each member's badges KV once (cheap, cached in memory per isolate).

// Turns a holder count into a rarity label. `isMine` lets the label say
// "Only you" when the requesting player is the sole holder.

// Badges 2.0 points ("reputation"): rarer badges count for more.
const BADGE_POINTS = { legendary: 50, rare: 15, uncommon: 5, common: 1 };
async function buildBadgesLeaderboard(env, ctx) {
  const idx = await updateBadgeIndex(env, ctx, -1);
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
    const matches = extractMatchList(raw);
    const nickname = SQUAD_MAP[id];
    for (const m of matches) {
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
    const matches = extractMatchList(raw);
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
      const matches = extractMatchList(raw);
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
        if (!bloodbath || kills > bloodbath.kills) {
          bloodbath = { nickname, mention: discordMention(id), photo_url: photoUrl, kills, hero: heroName, hero_id: heroId, match_id: String(matchId) };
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
// NEW: RANKED-MODE ELIGIBILITY (best-effort, from /match-history)
// ============================================================
// Beta Season 1 gates Ranked behind 60 Standard-mode wins + 15 Standard
// wins on each of 3 heroes (deadlock.wiki, checked live Aug 2026). There's
// no dedicated "eligibility" endpoint in the API, so this is computed from
// whatever /match-history returns for the account.
//
// CONFIRMED from live match-history entries:
//   - Ranked matches carry `ranked_delta`, `ranked_display_badge`, and
//     `ranked_calibration_match` fields (e.g. ranked_delta: 300 - the Aug 2
//     patch's +20% RP change). Non-ranked matches don't carry these at all.
//   - Every match entry carries `brawl_score_team0`, `brawl_score_team1`,
//     and `brawl_avg_round_time_s` fields, all zero on a confirmed non-
//     Street-Brawl match. Street Brawl is round-based (unlike every other
//     mode), so a non-zero round time or score is a strong signal the match
//     WAS Street Brawl - used here to exclude those from standard_wins per
//     your callout that Street Brawl shouldn't count.
// Classification: ranked_delta present => Ranked. Absent + brawl fields
// non-zero => Street Brawl (excluded entirely). Absent + brawl fields zero
// => counted as Standard.
// Two caveats still surfaced in the output:
//   1. Bot Match still isn't distinguishable from Standard with any field
//      confirmed so far - it also lacks ranked_delta and (presumably) has
//      zero brawl fields, so Bot Match wins may still inflate standard_wins
//      if the account plays that mode. No known field to separate it out yet.
//   2. This can only count matches /match-history actually returns. If
//      that endpoint is capped (e.g. last N matches) rather than full
//      account history, these numbers are a LOWER BOUND, not a guarantee -
//      a "counted 45 wins, need 60" player may already be eligible in-game.
function computeRankedEligibility(historyRaw) {
  const matches = extractMatchList(historyRaw);

  let standardWins = 0, rankedWins = 0, calibrationMatches = 0, streetBrawlMatches = 0, otherModeMatches = 0;
  const heroStandardWins = {};

  // FIX: classified by the confirmed match_mode/game_mode enums. Before,
  // every match looked "ranked" (ranked_calibration_match is 0, not null, on
  // all entries), so standard_wins was undercounted and ranked_wins inflated.
  for (const m of matches) {
    const won = matchWon(m);
    if (isStreetBrawlMatch(m)) { streetBrawlMatches++; continue; }
    if (isRankedMatch(m)) {
      if (m.match_mode === 8 || num(m.ranked_calibration_match) > 0) calibrationMatches++;
      if (won) rankedWins++;
      continue;
    }
    if (!isStandardMatch(m)) { otherModeMatches++; continue; } // bots, private lobbies, hero labs
    if (won) {
      standardWins++;
      const heroId = m.hero_id;
      if (heroId != null) heroStandardWins[heroId] = (heroStandardWins[heroId] || 0) + 1;
    }
  }

  const eligibleHeroes = Object.entries(heroStandardWins)
  .filter(([, wins]) => wins >= 15)
  .map(([heroId, wins]) => ({
    hero_id: Number(heroId),
                            hero_name: HERO_DICTIONARY[Number(heroId)] || `Unknown (${heroId})`,
                            emoji: heroEmojiTag(Number(heroId)), // e.g. "<:dl_pocket:123...>" once IDs are filled, ":dl_pocket:" fallback until then
                            wins
  }))
  .sort((a, b) => b.wins - a.wins);

  // NEW: heroes sitting close to the 15-win threshold, flagged separately.
  // CONFIRMED via a real account (elyas): a hero can show as unlocked
  // in-game while sitting at 13/15 here, because /match-history has a
  // small, consistent gap vs a player's true match count (missing ~3
  // matches per account, likely abandoned/edge-case games) - close enough
  // that 1-2 unseen wins on a borderline hero fully explains the mismatch.
  // Rather than flatly saying "not unlocked" for these, they're called out
  // as likely already earned in-game.
  const nearThresholdHeroes = Object.entries(heroStandardWins)
  .filter(([, wins]) => wins >= 13 && wins < 15)
  .map(([heroId, wins]) => ({
    hero_id: Number(heroId),
                            hero_name: HERO_DICTIONARY[Number(heroId)] || `Unknown (${heroId})`,
                            emoji: heroEmojiTag(Number(heroId)),
                            wins,
                            wins_needed: 15 - wins
  }))
  .sort((a, b) => b.wins - a.wins);

  // NEW: diagnostic - the actual date range covered by the matches we got
  // back. If oldest_match_date lands suspiciously recent (e.g. after Beta
  // Season 1 launched July 30 2026) despite ?limit=1000 and a player having
  // played long before that, it proves /match-history is capped to a
  // recent window rather than truly returning full account history -
  // explaining why hero_standard_wins can undercount heroes a player
  // qualified on using older matches this endpoint can't see.
  const startTimes = matches.map(m => m.start_time).filter(t => t != null);
  const oldestMatchDate = startTimes.length > 0 ? new Date(Math.min(...startTimes) * 1000).toISOString() : null;
  const newestMatchDate = startTimes.length > 0 ? new Date(Math.max(...startTimes) * 1000).toISOString() : null;

  return {
    standard_wins: standardWins,
    ranked_wins: rankedWins,
    calibration_matches_seen: calibrationMatches,
    street_brawl_matches_excluded: streetBrawlMatches, // NEW: visibility into how many were filtered out
    other_mode_matches_excluded: otherModeMatches, // bot / private lobby / hero labs - don't count toward the unlock
    matches_seen: matches.length,
    oldest_match_date: oldestMatchDate, // NEW: diagnostic
    newest_match_date: newestMatchDate, // NEW: diagnostic
    hero_standard_wins: Object.fromEntries(
      Object.entries(heroStandardWins).map(([id, wins]) => [HERO_DICTIONARY[Number(id)] || id, wins])
    ),
    eligible_heroes: eligibleHeroes,
    near_threshold_heroes: nearThresholdHeroes, // NEW: 13-14 wins - likely already unlocked in-game, see note
    eligible_heroes_names: eligibleHeroes.length > 0
    ? eligibleHeroes.map(h => h.hero_name).join(", ")
    : "None yet", // NEW: ready-to-embed string, no loop needed in BotGhost
    eligible_heroes_display: eligibleHeroes.length > 0
    ? eligibleHeroes.map(h => `${h.emoji} ${h.hero_name}`.trim()).join("  ")
    : "None yet", // NEW: emoji-prefixed version, e.g. ":dl_pocket: Pocket  :dl_victor: Victor"
    ranked_unlocked: standardWins >= 60 && eligibleHeroes.length >= 3,
    wins_needed: Math.max(0, 60 - standardWins),
    heroes_needed: Math.max(0, 3 - eligibleHeroes.length),
    note: `Counted from ${matches.length} matches in /match-history. Standard = Unranked Normal mode only (Ranked, Placement, Street Brawl, bot and private games excluded). Heroes at 13-14 wins are flagged in near_threshold_heroes in case a few older matches are missing from the history.`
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
  "team_abandoned", "abandoned_time_s"];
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
    const r = await Promise.race([pend.p, new Promise(res => setTimeout(() => res(SKIP), 4000))]);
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
  const stamp = won ? "CONTRACT FULFILLED" : "CONTRACT DEFAULTED";
  const nameW = Math.min(16, String(focus?.label ?? "").length) * 19;
  svg += `<g transform="translate(${TX + Math.max(150, nameW + 24)},${BY + 112}) rotate(-7)" opacity="0.85"><rect x="0" y="-19" width="${stamp.length * 8.4 + 18}" height="27" rx="3" fill="none" stroke="${RESULT}" stroke-width="2.5"/>${T(9, 0, stamp, { fill: RESULT, size: 14, ls: 0.5 })}</g>`;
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
  svg += T(W / 2, H - 12, "MVP / KEY PLAYER = Valve's pick  ·  GRADE & RATING (0-100) = performance vs this lobby  ·  rows in lane order: yellow, blue, green  ·  dots = item tier", { anchor: "middle", fill: "#EFE6D3", size: 11, weight: "normal" });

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
    const stamp = won ? "CONTRACT FULFILLED" : "CONTRACT DEFAULTED";
    const nameW = Math.min(15, String(focus?.label ?? "").length) * 26;
    svg += `<g transform="translate(${TX + Math.max(150, nameW + 26)},${BY + 118}) rotate(-8)" opacity="0.8"><rect x="0" y="-21" width="${stamp.length * 8.6 + 22}" height="30" rx="2" fill="none" stroke="${RES}" stroke-width="2.5"/><rect x="4" y="-17" width="${stamp.length * 8.6 + 14}" height="22" fill="none" stroke="${RES}" stroke-width="0.8"/>${T(11, 0, stamp, { fill: RES, size: 14, font: MONO, ls: 0.5 })}</g>`;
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
    + T(WW / 2, H - 56, WIDE ? "MVP and key players are Valve's picks. Grade compares each player to this lobby. Rows follow lane order: yellow, blue, green. Gold bar = souls, red bar = hero damage. Dots show item tier." : "MVP and key players are Valve's picks. Grade compares each player to this lobby. Rows follow lane order: yellow, blue, green. Dots show item tier.", { anchor: "middle", font: SERIF, italic: true, weight: "normal", size: 12, fill: K.muted });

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
  const [{ map: itemAssetMap }, { map: accoladeAssetMap }] = await Promise.all([
    getItemAssetsMap(env, ctx),
                                                                               skipAccolades ? Promise.resolve({ map: {} }) : getAccoladeAssetsMap(env, ctx)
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
    for (const sp of scored) {
      const got = sp.is_squad_member ? sb[sp.account_id] : null;
      sp.badges_earned = got?.stamped ?? [];  // everything earned this game (highest rung per ladder)
      sp.badges_all = got?.all ?? [];         // every badge the game qualified for
      sp.badges = idx && got ? firstTimeBadges(idx, sp.account_id, matchId, got.all) : []; // NEW unlocks only - what the image shows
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
  ? `🏆 ${officialMvpEntry.hero_emoji} ${officialMvpEntry.label} was Valve's official match MVP`
  : "No official Valve MVP rank was found on this match's payload.";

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

function bulkMetadataUrl(minMatchId) {
  const extra = BEST_STATS_COLS.map(c => `stats.${c}`).join(",");
  return `${API_BASE}/matches/metadata?account_ids=${SQUAD_IDS_CSV}&game_mode=normal&include_info=true&include_player_info=true`
    + `&extra_player_columns=${extra}&min_match_id=${minMatchId}&limit=${BEST_SCAN_PAGE}`;
}

async function readBestGames(env) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return null;
  try { const raw = await kv.get(BEST_GAMES_KEY); if (raw) return JSON.parse(raw); } catch (e) {}
  return null;
}

// Rates every squad member in one bulk-metadata match. Returns [] when the
// match has no parsed per-player stats (replay not ingested).
function rateBulkMatch(m) {
  const players = Array.isArray(m.players) ? m.players : [];
  if (players.length < 10) return [];
  const durationMin = num(m.duration_s) / 60;
  if (durationMin < 5) return [];
  const entries = players.map(p => {
    const ts = p.stats_time_stamp_s || [];
    const snaps = ts.map((t, i) => ({ time_stamp_s: t, net_worth: p.stats_net_worth?.[i], deaths: p.stats_deaths?.[i] }));
    const fs = Object.fromEntries(BEST_STATS_COLS.map(c => [c, (p[`stats_${c}`] || []).at(-1) ?? 0]));
    return { team: teamNum(p.team), lane: p.assigned_lane ?? null, kills: num(p.kills), deaths: num(p.deaths), assists: num(p.assists),
      net_worth: num(p.net_worth), durationMin, snaps, fs, hasStats: ts.length > 0, raw: p };
  });
  if (entries.filter(e => e.hasStats).length < 10) return [];
  const ratings = rateLobby(entries);
  const winTeam = teamNum(m.winning_team);
  const out = [];
  entries.forEach((e, i) => {
    const id = String(e.raw.account_id);
    if (!SQUAD_MAP[id]) return;
    const { grade } = gradeFor(ratings[i].rating);
    out.push({ account_id: id, game: {
      match_id: String(m.match_id), rating: ratings[i].rating, grade,
      hero_id: e.raw.hero_id, kills: e.kills, deaths: e.deaths, assists: e.assists,
      net_worth: e.net_worth, damage: num(e.fs.player_damage), obj_damage: num(e.fs.boss_damage),
      won: winTeam != null ? e.team === winTeam : null, mvp: e.raw.mvp_rank === 1, key_player: e.raw.mvp_rank === 2 || e.raw.mvp_rank === 3,
      start_time: unixTime(m.start_time) || null, duration_s: num(m.duration_s)
    } });
  });
  return out;
}

// One scan step: up to `pages` bulk calls. Safe to call from the cron and on demand.
async function scanBestGames(env, pages = 3) {
  const kv = env.DEADLOCK_KV || env.KV;
  if (!kv) return { error: "no KV binding" };
  const state = (await readBestGames(env)) || { cursor: 0, matches_seen: 0, complete: false, players: {} };
  const wasComplete = state.complete;
  let fetched = 0, rated = 0, error = null;
  for (let i = 0; i < pages; i++) {
    let list;
    try {
      const res = await fetch(bulkMetadataUrl(state.cursor + 1), { headers: API_HEADERS });
      // 404 = the API has no matches newer than the cursor: we're caught up, not an error.
      if (res.status === 404) { state.complete = true; break; }
      if (!res.ok) { error = res.status; break; }
      list = await res.json();
    } catch (e) { error = e.message; break; }
    if (!Array.isArray(list) || list.length === 0) { state.complete = true; break; }
    list.sort((a, b) => num(a.match_id) - num(b.match_id));
    for (const m of list) {
      for (const { account_id, game } of rateBulkMatch(m)) {
        const pl = state.players[account_id] ??= { games: 0, rating_sum: 0, top: [] };
        pl.games++; pl.rating_sum += game.rating; rated++;
        pl.top.push(game);
        pl.top.sort((a, b) => b.rating - a.rating);
        pl.top.length = Math.min(pl.top.length, BEST_GAMES_TOP_N);
      }
      state.cursor = Math.max(state.cursor, num(m.match_id));
      state.matches_seen++;
    }
    fetched += list.length;
    if (list.length < BEST_SCAN_PAGE) { state.complete = true; break; }
  }
  state.updated_at = Date.now();
  // One write per scan call, and only when something new was read.
  if (fetched > 0 || !wasComplete && state.complete) {
    try { await kv.put(BEST_GAMES_KEY, JSON.stringify(state)); } catch (e) { error = error || e.message; }
  }
  const players = Object.entries(state.players || {}).map(([id, pl]) => `${SQUAD_MAP[id] || id}: ${pl.games} games`).join(", ");
  return { fetched, rated, cursor: state.cursor, complete: state.complete, error,
    total_matches_scanned: state.matches_seen, players_rated: players || "none yet",
    status: error ? `Scan hit an error (${error}) - try again in a minute.` : state.complete ? (fetched ? `Caught up - added ${fetched} new matches.` : "Caught up - no new matches since the last scan.") : `Scanning... ${fetched} matches this call, keep going.` };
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
  "team_rank", "first_blood", "enemy_left", "mb_total"];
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
    set("mb_total", mb.length);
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
      assists: p.assists, net_worth: p.net_worth, assigned_lane: p.assigned_lane, mvp_rank: p.mvp_rank, abandon_match_time_s: p.abandon_match_time_s };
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
      game_mode: 1, net_worth: r.nw ?? null, last_hits: r.lh ?? null, from_badge_scan: true });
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
  const won = matchWon(m), brawl = isStreetBrawlMatch(m), col = won ? K.win : K.loss;
  const name = SQUAD_MAP[accountId] || String(accountId);
  const want = { p: { url: SQUAD_PHOTOS[accountId], w: 512 }, h: { url: heroArt(m.hero_id, won ? "won" : "lost") || heroArt(m.hero_id, "card"), w: 384 } };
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
  s += `<rect x="${tx}" y="${ry + 60}" width="${won ? 250 : 220}" height="64" rx="8" fill="${col}"/>` + T(tx + (won ? 125 : 110), ry + 106, won ? "VICTORY" : "DEFEAT", { anchor: "middle", size: 38, ls: 4, fill: K.white })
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
          const entry = { match_id: num(m.match_id), start: unixTime(m.start_time), dur_s: num(m.duration_s), rows: [] };
          const labRows = labRowsForMatch(m, itemMap || {});
          if (labRows.length) weekNew.push({ id: entry.match_id, s: entry.start, d: entry.dur_s, r: labRows.map(r => [r.id, r.row]) });
          for (const r of labRows) {
            const ro = labRowObject(r.row);
            const fresh = addRowToBadgeIndex(idx, r.id, num(m.match_id), ro);
            entry.rows.push({ id: r.id, hero_id: ro.hero_id, k: ro.kills, d: ro.deaths, a: ro.assists, rating: ro.rating, won: ro.won, nw: ro.nw, lh: ro.lh, new: fresh });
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
const GAP_FILL_MAX_TRIES = 4; // API errors before a game is given up on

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
      if (state.dead[mid] === -1 || num(state.dead[mid]) >= GAP_FILL_MAX_TRIES) continue;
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
    if (res.error || !res.data) {
      state.dead[c.match_id] = num(state.dead[c.match_id]) + 1; stateChanged = true;
      report.failed.push({ match_id: c.match_id, error: String(res.error || "no data") });
      continue;
    }
    const raw = unwrapPayload(res.data);
    const mi = pickField(raw, ["match_info"]) || raw;
    let rows = [];
    try { rows = labRowsForMatch(rawMatchToBulk(mi), itemMap || {}); } catch (e) { rows = []; }
    // only rows not counted yet (a game can be missing for one player and not another)
    rows = rows.filter(r => rmap?.m?.[r.id]?.[c.match_id] == null);
    if (!rows.length) { state.dead[c.match_id] = -1; stateChanged = true; report.failed.push({ match_id: c.match_id, error: "can't be rated (missing player stats)" }); continue; }
    const s = unixTime(mi.start_time) || c.start;
    found.push({ id: c.match_id, s, d: num(mi.duration_s), r: rows.map(r => [r.id, r.row]), bulk: rawMatchToBulk(mi) });
  }

  if (found.length) {
    // re-read the index right before changing it, so a scan that finished meanwhile isn't overwritten
    try { const rawIdx = await kv.get(BADGE_INDEX_KEY); if (rawIdx) { const k = JSON.parse(rawIdx); if (k?.v === 3 && num(k.cursor) >= num(idx?.cursor)) idx = k; } } catch (e) {}
    for (const g of found) {
      const entry = { match_id: g.id, start: g.s, dur_s: g.d, rows: [] };
      for (const [id, row] of g.r) {
        const ro = labRowObject(row);
        const fresh = addRowToBadgeIndex(idx, id, g.id, ro);
        entry.rows.push({ id, hero_id: ro.hero_id, k: ro.kills, d: ro.deaths, a: ro.assists, rating: ro.rating, won: ro.won, nw: ro.nw, lh: ro.lh, new: fresh });
      }
      // keep the 25 NEWEST games (a late game only gets in if it's among them)
      idx.recent = [...(idx.recent || []).filter(x => x.match_id !== g.id), entry].sort((a, b) => a.match_id - b.match_id).slice(-25);
      report.added.push({ match_id: g.id, players: g.r.map(([id]) => SQUAD_MAP[id] || id) });
      state.added = [...state.added, g.id].slice(-200);
    }
    idx.gap_filled = num(idx.gap_filled) + found.length; // the weekly report memo watches this
    await kv.put(BADGE_INDEX_KEY, JSON.stringify(idx));
    BADGE_INDEX_MEM = idx; BADGE_INDEX_MEM_AT = Date.now();
    const weekGames = found.filter(g => g.s >= Date.now() / 1000 - WEEK_LOG_KEEP_S).map(({ bulk, ...g }) => g);
    if (weekGames.length) await appendWeekLog(kv, weekGames);
    await appendRatingMap(kv, found.flatMap(g => g.r.map(([id, row]) => [String(id), g.id, ratingCode(row)])));
    // best-games top 10 (the list only; its game counts come from its own scan)
    try {
      const best = await readBestGames(env);
      if (best?.players) {
        let bestChanged = false;
        for (const g of found) for (const { account_id, game } of rateBulkMatch(g.bulk)) {
          const pl = best.players[account_id]; if (!pl) continue;
          if (pl.top.some(t => String(t.match_id) === String(game.match_id))) continue;
          if (pl.top.length >= BEST_GAMES_TOP_N && game.rating <= pl.top.at(-1).rating) continue;
          pl.top.push(game); pl.top.sort((a, b) => b.rating - a.rating); pl.top.length = Math.min(pl.top.length, BEST_GAMES_TOP_N);
          bestChanged = true;
        }
        if (bestChanged) await kv.put(BEST_GAMES_KEY, JSON.stringify(best));
      }
    } catch (e) { log("GAP BEST ERR", e.message); }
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
      const head = `${b.emoji} **${b.name}** ${BADGE_SHORT[b.id] || b.desc}`;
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
  const idx = await updateBadgeIndex(env, ctx, 0);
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
// AUTOMATIC GAME POSTS (cron -> Discord webhook)
// ============================================================
// Every cron run, new squad games (found by the badge-index scan) are checked:
//   - an S-tier game (any squad member rated 90+, grade S- or better)  -> posted
//   - a new Rare badge     -> posted, pings the player(s) who unlocked it
//   - a new Legendary badge -> posted, pings @everyone
// Webhook: Worker secret GAME_POST_WEBHOOK_URL (falls back to RANK_ALERT_WEBHOOK_URL).
// First run only records a baseline (no backlog dump); games older than 12 h are skipped.
// Max 3 posts per run so the cron stays inside the free plan's subrequest budget.
const PUBLIC_ORIGIN = "https://api.fairfaxstats.com";
const GAME_POST_KEY = "game_posts:v1";
const S_TIER_RATING = 90;
const GAME_POST_MAX_AGE_S = 12 * 3600;

function gamePostQualifies(entry) {
  const s = entry.rows.some(r => r.rating >= S_TIER_RATING);
  const tiers = entry.rows.flatMap(r => r.new.map(id => BADGES_V2.find(b => b.id === id)?.tier)).filter(Boolean);
  return { s_tier: s, legendary: tiers.includes("legendary"), rare: tiers.includes("rare"), any: s || tiers.includes("legendary") || tiers.includes("rare") };
}

function gameImageUrls(matchId, accountId, origin = PUBLIC_ORIGIN) {
  const svgUrl = `${origin}/?type=bento_svg&match_id=${matchId}${accountId ? `&highlight=${accountId}` : ""}&v=${CONFIG.CACHE_VERSION}`;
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

// Every new squad game: a plain message, nobody pinged.
// (S-tier / Rare / Legendary games get the special post from buildGamePost instead.)
function buildNewGamePost(entry, idx, origin = PUBLIC_ORIGIN) {
  const rows = [...entry.rows].sort((a, b) => b.rating - a.rating);
  const name = id => SQUAD_MAP[id] || id;
  const tg = squadTogether(entry);
  const allWon = entry.rows.every(r => r.won === 1), allLost = entry.rows.every(r => r.won !== 1);
  const result = allWon ? "Victory" : allLost ? "Defeat" : "Squad vs squad";
  const emotes = rows.map(r => heroEmojiTag(r.hero_id)).filter(Boolean).join(" ");
  const lines = [`${emotes ? emotes + " " : ""}**${result}** · ${fmtTime(entry.dur_s)}${entry.start ? ` · <t:${entry.start}:R>` : ""}`, tg.line, ""];
  for (const r of rows) {
    const gr = gradeFor(r.rating);
    lines.push(`${heroEmojiTag(r.hero_id) ? heroEmojiTag(r.hero_id) + " " : ""}**${name(r.id)}** · ${heroName(r.hero_id)} · ${r.k}/${r.d}/${r.a} · **${Number(r.rating).toFixed(1)}%** ${gr.grade}`);
  }
  const n = entry.rows.reduce((c, r) => c + r.new.length, 0);
  if (n) lines.push(`-# ${n} new badge${n > 1 ? "s" : ""} unlocked in this game`);
  const { image, page } = gameImageUrls(entry.match_id, rows[0].id, origin);
  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      title: `New game · ${tg.short}`, url: page,
      description: lines.join("\n"),
      color: allWon ? 3908957 : allLost ? 10038562 : 9807270,
      image: { url: image },
      footer: { text: `Match ${entry.match_id} · Fairfax Industries` },
      timestamp: entry.start ? new Date(entry.start * 1000).toISOString() : undefined
    }]
  };
}

// The post a game gets: the special one (S-tier / Rare / Legendary, with pings) or the plain new-game one.
function postForGame(entry, idx, env) {
  const q = gamePostQualifies(entry);
  if (q.any) return { kind: "special", payload: buildGamePost(entry, idx), hook: env.GAME_POST_WEBHOOK_URL || env.RANK_ALERT_WEBHOOK_URL };
  if (env.NEW_GAME_POSTS === "off") return null;
  return { kind: "new_game", payload: buildNewGamePost(entry, idx), hook: env.NEW_GAME_WEBHOOK_URL || env.GAME_POST_WEBHOOK_URL || env.RANK_ALERT_WEBHOOK_URL };
}

function buildGamePost(entry, idx, origin = PUBLIC_ORIGIN) {
  const q = gamePostQualifies(entry);
  const byId = id => BADGES_V2.find(b => b.id === id);
  const rows = [...entry.rows].sort((a, b) => b.rating - a.rating);
  const unlocks = rows.flatMap(r => r.new.map(id => ({ r, b: byId(id) }))).filter(x => x.b)
    .sort((x, y) => y.b.order - x.b.order);
  const big = unlocks.filter(x => x.b.tier === "legendary" || x.b.tier === "rare");
  const focus = big[0]?.r || rows[0];
  const name = id => SQUAD_MAP[id] || id;
  const won = focus.won === 1;
  const g = gradeFor(focus.rating);

  const title = q.legendary ? `🟡 LEGENDARY UNLOCKED · ${name(big[0].r.id)} — ${big[0].b.name}`
    : q.rare ? `🔴 RARE UNLOCKED · ${name(big[0].r.id)} — ${big[0].b.name}${big.length > 1 ? ` +${big.length - 1}` : ""}`
    : `⭐ S-TIER GAME · ${name(focus.id)} — ${Number(focus.rating).toFixed(1)} ${g.grade}`;

  const lines = [`**${won ? "Victory" : "Defeat"}** · ${fmtTime(entry.dur_s)}`, squadTogether(entry).line];
  for (const r of rows) {
    const gr = gradeFor(r.rating);
    lines.push(`${heroEmojiTag(r.hero_id) ? heroEmojiTag(r.hero_id) + " " : ""}**${name(r.id)}** · ${heroName(r.hero_id)} · ${r.k}/${r.d}/${r.a} · **${Number(r.rating).toFixed(1)}** ${gr.grade}${r.rating >= S_TIER_RATING ? " ⭐" : ""}`);
  }
  if (big.length) {
    lines.push("");
    for (const { r, b } of big) {
      const earlier = Object.entries(idx?.firsts || {}).filter(([id, f]) => id !== r.id && f[b.id] && f[b.id][0] < entry.match_id).length;
      lines.push(`${b.emoji} **${b.name}** — ${BADGE_SHORT[b.id] || b.desc} · ${name(r.id)} · ${earlier === 0 ? "🥇 first in the squad" : `${ordinal(earlier + 1)} in the squad`}`);
    }
  }
  const small = unlocks.length - big.length;
  if (small > 0) {
    const c = t => unlocks.filter(x => x.b.tier === t).length;
    lines.push(`-# +${small} more new badge${small > 1 ? "s" : ""}${c("uncommon") ? ` · 🔵 ${c("uncommon")}` : ""}${c("common") ? ` · 🟢 ${c("common")}` : ""}`);
  }

  const rarePeople = [...new Set(big.filter(x => x.b.tier === "rare").map(x => x.r.id))].map(discordMention).filter(Boolean);
  const content = q.legendary ? "@everyone" : q.rare ? rarePeople.join(" ") : "";
  const { image, page } = gameImageUrls(entry.match_id, focus.id, origin);
  return {
    content: content || undefined,
    allowed_mentions: { parse: q.legendary ? ["everyone", "users"] : ["users"] },
    embeds: [{
      title, url: page,
      description: lines.join("\n"),
      color: q.legendary ? BADGE_TIER_INT.legendary : q.rare ? BADGE_TIER_INT.rare : 0x18C8F0,
      image: { url: image },
      footer: { text: `Match ${entry.match_id} · Fairfax Industries` },
      timestamp: entry.start ? new Date(entry.start * 1000).toISOString() : undefined
    }]
  };
}

// ---- BotGhost route ----------------------------------------------------------
// When the Worker secrets BOTGHOST_WEBHOOK_URL + BOTGHOST_API_KEY are set, game posts go to a
// BotGhost webhook event instead of a Discord webhook, so the BOT itself sends the message
// (its hero emotes work, and it looks like every other bot message). The post is handed over
// as BotGhost variables that the custom event's "send message" action uses:
//   {post_content} pings (empty for plain posts)   {post_title}   {post_description}
//   {post_color} embed colour (number)   {post_color_hex}   {post_image} match image link
//   {post_url} match page link   {post_footer}   {post_kind} new_game / special / weekly   {post_match_id}
//   {post_image_2} second image (weekly only: the Hall of Fame & Shame)
const viaBotGhost = env => !!(env.BOTGHOST_WEBHOOK_URL && env.BOTGHOST_API_KEY);
function botGhostVariables(kind, payload) {
  const e = payload.embeds?.[0] || {};
  const v = {
    post_kind: kind, post_content: payload.content || "", post_title: e.title || "", post_description: e.description || "",
    post_color: String(e.color ?? ""), post_color_hex: e.color != null ? "#" + Number(e.color).toString(16).padStart(6, "0").toUpperCase() : "",
    post_image: e.image?.url || "", post_image_2: payload.embeds?.[1]?.image?.url || "", post_url: e.url || "", post_footer: e.footer?.text || "",
    post_match_id: String((e.footer?.text || "").match(/Match (\d+)/)?.[1] || "")
  };
  return Object.entries(v).map(([k, val]) => ({ name: k, variable: `{${k}}`, value: val }));
}
async function sendGamePost(env, kind, hook, payload) {
  const warm = payload.embeds?.[0]?.image?.url;
  if (!viaBotGhost(env)) return postToWebhook(hook, payload, warm);
  if (warm) { try { await fetch(warm, { cf: { cacheTtl: 3600 } }); } catch (e) {} }
  // the Friday report can have its own BotGhost event (two images): BOTGHOST_WEEKLY_WEBHOOK_URL
  const target = kind === "weekly" && env.BOTGHOST_WEEKLY_WEBHOOK_URL ? env.BOTGHOST_WEEKLY_WEBHOOK_URL : env.BOTGHOST_WEBHOOK_URL;
  const res = await fetch(target, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": env.BOTGHOST_API_KEY },
    body: JSON.stringify({ variables: botGhostVariables(kind, payload) }) });
  return res.ok;
}

async function postToWebhook(hook, payload, warmImage) {
  // warm the image first, so Discord finds it ready instead of timing out on the first render
  if (warmImage) { try { await fetch(warmImage, { cf: { cacheTtl: 3600 } }); } catch (e) {} }
  const res = await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  return res.ok;
}

async function runGamePosts(env, ctx, idx) {
  const hook = env.GAME_POST_WEBHOOK_URL || env.RANK_ALERT_WEBHOOK_URL || env.NEW_GAME_WEBHOOK_URL;
  const kv = env.DEADLOCK_KV || env.KV;
  if ((!hook && !viaBotGhost(env)) || !kv || !idx) return { skipped: !hook && !viaBotGhost(env) ? "no webhook set" : "no index" };
  let state = null;
  try { state = JSON.parse((await kv.get(GAME_POST_KEY)) || "null"); } catch (e) {}
  const recent = [...(idx.recent || [])].sort((a, b) => a.match_id - b.match_id);
  if (!state) {
    // first run: baseline only, so the channel doesn't get a pile of old games
    state = { last: recent.at(-1)?.match_id || idx.cursor || 0, posted: [] };
    await kv.put(GAME_POST_KEY, JSON.stringify(state));
    return { baseline: state.last };
  }
  const now = Date.now() / 1000;
  let posted = 0, changed = false;
  for (const e of recent.filter(x => x.match_id > state.last)) {
    const post = postForGame(e, idx, env);
    if (post && (post.hook || viaBotGhost(env)) && (!e.start || now - e.start < GAME_POST_MAX_AGE_S)) {
      if (posted >= 3) break; // the rest go out next run
      const ok = await sendGamePost(env, post.kind, post.hook, post.payload);
      if (!ok) break; // retry next run
      posted++;
      state.posted = [...(state.posted || []), e.match_id].slice(-30);
    }
    state.last = e.match_id; changed = true;
  }
  if (changed) await kv.put(GAME_POST_KEY, JSON.stringify(state));
  return { posted, last: state.last };
}

// ?type=game_posts                     - status: webhook set?, last posted, the recent games and which qualify
// ?type=game_posts&preview=<match_id>  - the exact message that game would post (nothing is sent)
// ?type=game_posts&test=1              - sends the newest qualifying game to the webhook now, marked TEST (once per 10 min)
async function handleGamePosts(url, env, ctx, headers) {
  const kv = env.DEADLOCK_KV || env.KV;
  const idx = await updateBadgeIndex(env, ctx, 0);
  const hook = env.GAME_POST_WEBHOOK_URL || env.RANK_ALERT_WEBHOOK_URL || env.NEW_GAME_WEBHOOK_URL;
  const recent = [...(idx?.recent || [])].sort((a, b) => b.match_id - a.match_id);
  const pv = url.searchParams.get("preview");
  const wantPlain = url.searchParams.get("kind") === "new_game"; // &kind=new_game forces the plain new-game message
  const pick = e => wantPlain ? { kind: "new_game", payload: buildNewGamePost(e, idx) } : (postForGame(e, idx, env) || { kind: "new_game", payload: buildNewGamePost(e, idx) });
  if (pv) {
    const e = pv === "latest" ? recent[0] : recent.find(x => String(x.match_id) === pv);
    if (!e) return new Response(JSON.stringify({ error: `Match ${pv} isn't in the recent games list (it keeps the last 25 squad games).` }), { status: 404, headers });
    const p = pick(e);
    return new Response(JSON.stringify({ kind: p.kind, ...p.payload, botghost_variables: Object.fromEntries(botGhostVariables(p.kind, p.payload).map(x => [x.variable, x.value])) }), { headers });
  }
  if (url.searchParams.get("test") === "1") {
    if (!hook && !viaBotGhost(env)) return new Response(JSON.stringify({ error: "No webhook yet - add BOTGHOST_WEBHOOK_URL + BOTGHOST_API_KEY (or GAME_POST_WEBHOOK_URL) as Worker secrets first." }), { status: 400, headers });
    const last = Number((kv && await kv.get("game_posts:last_test")) || 0);
    if (Date.now() - last < 10 * 60 * 1000) return new Response(JSON.stringify({ error: "A test was sent in the last 10 minutes - try again shortly." }), { status: 429, headers });
    const e = wantPlain ? recent[0] : (recent.find(x => gamePostQualifies(x).any) || recent[0]);
    if (!e) return new Response(JSON.stringify({ error: "No recent squad games to test with yet." }), { status: 404, headers });
    const p = pick(e), payload = p.payload;
    payload.content = "🧪 **TEST POST** (nobody was pinged)";
    payload.allowed_mentions = { parse: [] };
    const testHook = p.kind === "new_game" ? (env.NEW_GAME_WEBHOOK_URL || hook) : hook;
    const ok = await sendGamePost(env, p.kind, testHook, payload);
    if (kv) await kv.put("game_posts:last_test", String(Date.now()));
    return new Response(JSON.stringify({ sent: ok, match_id: e.match_id }), { headers });
  }
  let state = null;
  try { state = JSON.parse((kv && await kv.get(GAME_POST_KEY)) || "null"); } catch (e) {}
  return new Response(JSON.stringify({
    webhook_set: !!hook || viaBotGhost(env),
    sending_via: viaBotGhost(env) ? "BotGhost webhook event (BOTGHOST_WEBHOOK_URL)" : hook ? "Discord channel webhook" : "nothing yet - no webhook secret set",
    webhook_secret_used: env.GAME_POST_WEBHOOK_URL ? "GAME_POST_WEBHOOK_URL" : env.RANK_ALERT_WEBHOOK_URL ? "RANK_ALERT_WEBHOOK_URL (fallback)" : env.NEW_GAME_WEBHOOK_URL ? "NEW_GAME_WEBHOOK_URL" : null,
    new_game_posts: env.NEW_GAME_POSTS === "off" ? "off (NEW_GAME_POSTS = off)" : `on${env.NEW_GAME_WEBHOOK_URL ? " - own channel (NEW_GAME_WEBHOOK_URL)" : ""}`,
    rules: `Every new squad game (Street Brawl not included) gets one post. A plain "new game" message (who played, who with, nobody pinged) - or, if someone rates ${S_TIER_RATING}+ (S- or better) or unlocks a Rare / Legendary, the special post instead (Rare pings the player, Legendary pings @everyone). Checked every cron run (~10 min).`,
    last_checked_match: state?.last ?? null,
    recently_posted: state?.posted ?? [],
    recent_games: recent.slice(0, 10).map(e => {
      const q = gamePostQualifies(e);
      return { match_id: e.match_id, when: e.start ? new Date(e.start * 1000).toUTCString() : null,
        players: e.rows.map(r => `${SQUAD_MAP[r.id]} ${Number(r.rating).toFixed(1)}`).join(", "),
        together: squadTogether(e).short,
        post: q.any ? `special (${[q.legendary && "Legendary", q.rare && "Rare", q.s_tier && "S-tier"].filter(Boolean).join(" + ")})` : env.NEW_GAME_POSTS === "off" ? "none" : "new game" };
    })
  }), { headers: { ...headers, "Cache-Control": "no-store" } });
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
  return { K, SERIF, SANS, MONO, T, cut, clipRect, pic, photo, sunburst, avatar, seal, rays, bar, badgeTag, header, finish, uid, addDefs: d => { defs += d; } };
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
  stats: "Kill record", commends: "Valve MVP awards", kill_record: "Most kills · one game",
  assist_record: "Most assists · one game", weekly_stats: "Last 7 days", weekly_recap: "Weekly recap",
  squad_carry: "Squad carry", badges: "Badge reputation", best_game: "Best game ever",
  lineup: "Best lineups", synergy: "Best hero pairs", weekly_moments: "Weekly moments",
  weekly_report: "The Fairfax Weekly", weekly_funny: "Hall of Fame & Shame"
};

const photoKey = id => `p:${id}`;
const wr = m => m?.matches_played ? `${Math.round(100 * (m.games_won || 0) / m.matches_played)}%` : "—";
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
    rows = rankLb.map(r => ({ account_id: r.account_id, name: r.nickname, label: "Current rank", value: r.rank_name || "Unranked", valueFont: SERIF_FONT, valueSize: 52,
      badge: `r:${r.account_id}`, chips: [["Rank points", fmtNum(r.rank_points)], ["Win streak", r.win_streak ?? 0], ["To next", r.points_to_next_subrank != null ? fmtNum(r.points_to_next_subrank) : "—"], ["Peak", cutStr(r.season_peak?.rank_name || "—", 13)]],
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
    rows = d.map(r => ({ account_id: r.account_id, name: r.nickname, label: "Rank points", value: r.points_delta == null ? "—" : `${r.points_delta > 0 ? "+" : ""}${fmtNum(r.points_delta)}`,
      valueColor: r.points_delta > 0 ? K.win : r.points_delta < 0 ? K.loss : null, pct: Math.abs(r.points_delta || 0) / max,
      chips: [["From", cutStr(r.baseline_rank_name || "—", 13)], ["Now", cutStr(r.current_rank_name || "—", 13)]] }));
  } else if (board === "stats" || board === "commends") {
    const d = (await getCachedLeaderboard(board, env, ctx)) || [];
    const val = r => board === "stats" ? r.metrics?.records?.most_kills ?? 0 : r.metrics?.mvp_count ?? 0;
    const max = Math.max(...d.map(val), 1);
    sub = board === "stats" ? "Lifetime numbers · ranked by most kills in one game" : "Valve's end-of-game MVP awards · all time";
    rows = d.map(r => { const m = r.metrics || {}; return { account_id: r.account_id, name: r.nickname, label: board === "stats" ? "Most kills, one game" : "MVP awards", value: fmtNum(val(r)), pct: val(r) / max,
      chips: board === "stats" ? [["Win rate", wr(m)], ["KDA", m.deaths ? ((m.kills + m.assists) / m.deaths).toFixed(2) : "—"], ["Games", fmtNum(m.matches_played)], ["Kills", fmtNum(m.kills)]]
        : [["Top 3", fmtNum(m.top3_count)], ["Games", fmtNum(m.matches_played)], ["MVP rate", m.matches_played ? `${Math.round(100 * (m.mvp_count || 0) / m.matches_played)}%` : "—"], ["Win rate", wr(m)]],
      foot: r.top_hero ? `main: ${r.top_hero}` : null }; });
  } else if (board === "kill_record" || board === "assist_record") {
    const d = (await getCachedLeaderboard(board, env, ctx)) || [];
    const key = board === "kill_record" ? "best_kills" : "best_assists";
    const max = Math.max(...d.map(r => r[key] || 0), 1);
    sub = board === "kill_record" ? "Most kills in a single game" : "Most assists in a single game";
    rows = d.map(r => ({ account_id: r.account_id, name: r.nickname, label: board === "kill_record" ? "Kills" : "Assists", value: String(r[key] ?? 0), pct: (r[key] || 0) / max,
      chips: [["Hero", cutStr(r.hero || "—", 12)], ["Result", r.outcome || "—"]], tag: r.match_id ? `MATCH ${r.match_id}` : null, tagColor: r.outcome === "Victory" ? "#24502F" : r.outcome === "Defeat" ? "#6E1F18" : null }));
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
    const [st, badgesLb, idx] = await Promise.all([readBestGames(env), buildBadgesLeaderboard(env, ctx), updateBadgeIndex(env, ctx, -1)]);
    const weekAgo = Date.now() / 1000 - 7 * 86400;
    const weekBest = {};
    for (const e of idx?.recent || []) if (!e.start || e.start >= weekAgo) for (const r of e.rows) if (!weekBest[r.id] || r.rating > weekBest[r.id].rating) weekBest[r.id] = { ...r, match_id: e.match_id };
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
  const [rankLb, totalsRes, st, idx, histRes] = await Promise.all([
    getCachedLeaderboard("rank", env, ctx).catch(() => []), getSquadLifetimeTotals(env, ctx).catch(() => ({})), readBestGames(env), updateBadgeIndex(env, ctx, -1),
    freshHistory(accountId, env, ctx).catch(() => ({}))
  ]);
  // games / win rate / KDA without Street Brawl, from the match history
  const nb = { games: 0, wins: 0, k: 0, d: 0, a: 0 };
  const heroGames = {};
  for (const m of extractMatchList(histRes?.data)) {
    if (isStreetBrawlMatch(m)) continue;
    heroGames[m.hero_id] = (heroGames[m.hero_id] || 0) + 1;
    nb.games++; if (matchWon(m)) nb.wins++;
    nb.k += num(m.player_kills); nb.d += num(m.player_deaths); nb.a += num(m.player_assists);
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
    ["Win rate", nb.games ? `${(100 * nb.wins / nb.games).toFixed(1)}%` : t?.matches_played ? `${Math.round(100 * t.games_won / t.matches_played)}%` : "—"],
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
    s += tg.s + T(fx + tg.w + 16, ty + 21, BADGE_SHORT[f.b.id] || f.b.desc, { size: 20, fill: K.ink })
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
    const ry = by + 8 + i * rowH, mid = ry + rowH / 2, won = matchWon(m), brawl = isStreetBrawlMatch(m);
    const col = won ? K.win : K.loss;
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
      + T(gx + gw - 72, mid + 8, won ? "WIN" : "LOSS", { anchor: "middle", font: MONO_FONT, size: 22, fill: K.white });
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
  const memoKey = `weekly_report_memo:${which}:${getLastFridayCheckpointSeconds()}`;
  const memo = memoryCache.get(memoKey);
  const stamp = `${num(BADGE_INDEX_MEM?.cursor)}:${num(BADGE_INDEX_MEM?.gap_filled)}`; // a gap-filled game changes the week too
  if (memo && Date.now() - memo.t < (which === "current" ? 600000 : 3600000) && memo.cursor === stamp) return memo.rep;
  const rep = await computeWeeklyReport(env, ctx, which);
  if (rep.log_complete) memoryCache.set(memoKey, { t: Date.now(), cursor: stamp, rep });
  return rep;
}
async function computeWeeklyReport(env, ctx, which = "last") {
  const kv = env.DEADLOCK_KV || env.KV;
  const lastFri = getLastFridayCheckpointSeconds(), nowS = Math.floor(Date.now() / 1000);
  const [S, E] = which === "current" ? [lastFri, nowS] : [lastFri - WEEK_S, lastFri];
  const idx = await updateBadgeIndex(env, ctx, -1);
  const [log, hist, postState] = await Promise.all([
    seedWeekLog(env, ctx, idx),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false).catch(() => ({})))),
    (async () => { try { return JSON.parse((kv && await kv.get(WEEKLY_POST_KEY)) || "null"); } catch (e) { return null; } })()
  ]);

  // start times the log doesn't have come from the match history
  const startOf = new Map(), brawls = {}, rp = {}, rankedN = {};
  hist.forEach((h, i) => {
    const id = squadIds[i];
    for (const m of extractMatchList(h?.data)) {
      const st = unixTime(m.start_time);
      startOf.set(String(m.match_id), st);
      if (st < S || st >= E) continue;
      if (isStreetBrawlMatch(m)) brawls[id] = (brawls[id] || 0) + 1;
      if (isRankedMatch(m)) { rankedN[id] = (rankedN[id] || 0) + 1; if (Number.isFinite(m.ranked_delta)) rp[id] = (rp[id] || 0) + m.ranked_delta; }
    }
  });
  const games = Object.values(log.games).map(g => ({ ...g, s: g.s || startOf.get(String(g.id)) || 0 }))
    .filter(g => g.s >= S && g.s < E).sort((a, b) => a.id - b.id)
    .map(g => ({ ...g, rows: g.r.map(([id, row]) => ({ id: String(id), ...labRowObject(row) })) }));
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
  if (mvp) serious.push(A("mvp", "🏅", "Valve's Favourite", [mvp.id], `${mvp.mvp} MVP`, `official MVPs · ${mvp.games} games`, `**${wkName(mvp.id)}** · **${mvp.mvp}** official MVPs`));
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
    badges: active.reduce((t, p) => t + p.badges.length, 0), brawls: Object.values(brawls).reduce((t, v) => t + v, 0) };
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

// cron: posts last week's report once, an hour after the Friday checkpoint (late games get scanned first)
async function runWeeklyPost(env, ctx, idx) {
  const kv = env.DEADLOCK_KV || env.KV;
  const hook = env.WEEKLY_WEBHOOK_URL || env.GAME_POST_WEBHOOK_URL || env.RANK_ALERT_WEBHOOK_URL;
  if (!kv || (!hook && !viaBotGhost(env)) || env.WEEKLY_POSTS === "off") return { skipped: true };
  const lastFri = getLastFridayCheckpointSeconds(), now = Date.now() / 1000;
  if (now - lastFri < 3600 || now - lastFri > 36 * 3600) return { waiting: true };
  let state = null;
  try { state = JSON.parse((await kv.get(WEEKLY_POST_KEY)) || "null"); } catch (e) {}
  if (state?.posted_for === lastFri) return { already: true };
  const log = await seedWeekLog(env, ctx, idx);
  if (!log.seed?.done) return { seeding: log.seed };
  const rep = await buildWeeklyReport(env, ctx, "last");
  const ok = await sendGamePost(env, "weekly", hook, buildWeeklyPost(rep, PUBLIC_ORIGIN, lastFri));
  if (ok) await kv.put(WEEKLY_POST_KEY, JSON.stringify({ posted_for: lastFri, summary: rep.summary, prev_summary: state?.posted_for === lastFri - WEEK_S ? state.summary : (state?.summary ?? null) }));
  return { posted: ok };
}

// ?type=weekly_report                    - last week's report (text for the bot + image links)
// ?type=weekly_report&week=current       - this week so far
// ?type=weekly_report&player=zes         - one player's week
// ?type=weekly_report&test=1             - send last week's report to the channel now, marked TEST (once per 10 min)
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
  if (url.searchParams.get("test") === "1") {
    const kv = env.DEADLOCK_KV || env.KV;
    const hook = env.WEEKLY_WEBHOOK_URL || env.GAME_POST_WEBHOOK_URL || env.RANK_ALERT_WEBHOOK_URL;
    if (!hook && !viaBotGhost(env)) return new Response(JSON.stringify({ error: "No webhook set yet." }), { status: 400, headers });
    const last = Number((kv && await kv.get("weekly_post:last_test")) || 0);
    if (Date.now() - last < 10 * 60 * 1000) return new Response(JSON.stringify({ error: "A test was sent in the last 10 minutes - try again shortly." }), { status: 429, headers });
    post.content = "🧪 **TEST POST**";
    const ok = await sendGamePost(env, "weekly", hook, post);
    if (kv) await kv.put("weekly_post:last_test", String(Date.now()));
    return new Response(JSON.stringify({ sent: ok }), { headers });
  }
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
    const brawl = isStreetBrawlMatch(m), won = matchWon(m);
    const rt = brawl ? null : decodeRating(mine[num(m.match_id)]) || (ratingFromIndex(idx, accountId, m.match_id) != null ? { rating: ratingFromIndex(idx, accountId, m.match_id) } : null);
    const mode = brawl ? "Street Brawl" : m.from_badge_scan ? "Normal" : isRankedMatch(m) ? "Ranked" : (MATCH_MODE_NAMES[m.match_mode] || "Normal");
    const img = gameImageUrls(m.match_id, accountId, origin);
    return {
      n: (p - 1) * HISTORY_PAGE_SIZE + i + 1, match_id: String(m.match_id), hero_id: m.hero_id, hero: heroName(m.hero_id), hero_emoji: heroEmojiTag(m.hero_id), hero_image: heroArt(m.hero_id, "card"),
      won, result: won ? "Win" : "Loss", kills: num(m.player_kills), deaths: num(m.player_deaths), assists: num(m.player_assists),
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
  const gs = h.games, w = gs.filter(g => g.won).length, rated = gs.filter(g => g.rating != null);
  const k = gs.reduce((t, g) => t + g.kills, 0), d = gs.reduce((t, g) => t + g.deaths, 0), a = gs.reduce((t, g) => t + g.assists, 0);
  const stats = [["Record", gs.length ? `${w}–${gs.length - w}` : "—"], ["Avg rating", rated.length ? `${(rated.reduce((t, g) => t + g.rating, 0) / rated.length).toFixed(1)}%` : "—"],
    ["KDA", d ? ((k + a) / d).toFixed(2) : gs.length ? `${k + a}` : "—"], ["MVPs", `${gs.filter(g => g.mvp).length}`]];
  stats.forEach(([lab, val], i) => {
    const cx = lx + 30 + (i % 2) * 210, cy = ly + photoH + 160 + Math.floor(i / 2) * 112;
    s += `<rect x="${cx}" y="${cy}" width="190" height="96" rx="8" fill="#3A2A1C" stroke="${K.brass}" stroke-width="1.4"/>`
      + T(cx + 16, cy + 30, lab.toUpperCase(), { size: 16, ls: 2, fill: K.brassLt }) + T(cx + 16, cy + 78, val, { font: MONO_FONT, size: 38, fill: K.white });
  });
  // form strip: this page's ten results at a glance, newest on the left
  { const sq = 26, gp = 8, fw = gs.length * sq + (gs.length - 1) * gp, fx = lx + (lw - fw) / 2, fy = ly + lh - 48;
    gs.forEach((g, i) => { s += `<rect x="${fx + i * (sq + gp)}" y="${fy}" width="${sq}" height="${sq}" rx="5" fill="${g.won ? K.win : K.loss}" stroke="${K.brass}" stroke-opacity="0.5"/>`; }); }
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
    const y = top + i * rowH, mid = y + rowH / 2, c = g.won ? K.win : K.loss;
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
    s += `<rect x="${col.res}" y="${mid - 20}" width="104" height="40" rx="6" fill="${c}"/>` + T(col.res + 52, mid + 8, g.won ? "WIN" : "LOSS", { anchor: "middle", font: MONO_FONT, size: 23, fill: K.white });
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
  const idx = await updateBadgeIndex(env, ctx, -1);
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
  const how = b => BADGE_SHORT[b.id] || b.desc;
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
    const stamp = num((await updateBadgeIndex(env, ctx, -1).catch(() => null))?.cursor);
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
      const stamp = num((await updateBadgeIndex(env, ctx, -1).catch(() => null))?.cursor);
      return new Response(null, { status: 302, headers: { ...CORS_HEADERS, Location: posterImageUrl(url.origin, `type=player_card_svg&player=${encodeURIComponent(SQUAD_MAP[id])}`, stamp), "Cache-Control": "no-store" } });
    }
    try { return new Response(await buildPlayerCardSvg(id, env, ctx), { headers: svgHeaders }); } catch (e) { return errSvg(`Player card failed: ${e.message}`); }
  }
  const board = (url.searchParams.get("board") || "squad").toLowerCase();
  if (!POSTER_BOARDS[board]) return new Response(JSON.stringify({ error: `Unknown board "${board}".`, boards: POSTER_BOARDS }), { status: 400, headers });
  const week = url.searchParams.get("week") === "current" ? "current" : null;
  if (mode === "leaderboard_image") {
    const stamp = num((await updateBadgeIndex(env, ctx, -1).catch(() => null))?.cursor);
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
      message: state ? "No rated games yet for this player - the scan may still be running." : "Best-game scan hasn't run yet. It starts with the next scheduled run, or call ?type=best_game_scan." }), { headers });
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
  const kvBinding = env.DEADLOCK_KV || env.KV;
  const histories = await Promise.all(squadIds.map(async id => {
    if (!kvBinding) return [];
    try {
      const raw = await kvBinding.get(`rank_history:${id}`);
      const history = raw ? JSON.parse(raw) : [];
      return Array.isArray(history) ? history : [];
    } catch (e) { return []; }
  }));

  const cutoff = Date.now() - WEEKLY_MOVEMENT_WINDOW_MS;

  const board = squadIds.map((id, index) => {
    const history = histories[index];
    if (history.length === 0) {
      return {
        account_id: id, nickname: SQUAD_MAP[id], photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
        has_data: false, current_rank_name: null, points_delta: null, direction: null
      };
    }

    // Baseline = oldest snapshot still within the trailing 7-day window. If
    // every snapshot we have is younger than 7 days (e.g. this feature just
    // launched), fall back to the very first snapshot we have and note that
    // it's a shorter window than a full week.
    const inWindow = history.filter(h => h.ts >= cutoff);
    const baseline = inWindow.length > 0 ? inWindow[0] : history[0];
    const current = history[history.length - 1];

    // NEW: uses the shared computeRankSortScore() helper (see its comment
    // near computeRankTrend) instead of hand-rolling this same fallback
    // inline - same formula this function already had, just centralized.
    const baselineScore = computeRankSortScore(baseline.rank, baseline.subrank, baseline.rank_points);
    const currentScore = computeRankSortScore(current.rank, current.subrank, current.rank_points);
    const delta = currentScore - baselineScore;

    return {
      account_id: id,
      nickname: SQUAD_MAP[id],
      photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
      has_data: true,
      current_rank_name: current.rank_name,
      baseline_rank_name: baseline.rank_name,
      points_delta: delta,
      direction: delta > 0 ? "up" : delta < 0 ? "down" : "same",
      window_is_full_week: inWindow.length > 0 && baseline.ts <= cutoff + (24 * 60 * 60 * 1000), // rough sanity check
                             baseline_ts: baseline.ts,
                             current_ts: current.ts
    };
  });

  board.sort((a, b) => (b.points_delta ?? -Infinity) - (a.points_delta ?? -Infinity));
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
  const [{ totals, error }, histories] = await Promise.all([
    getSquadLifetimeTotals(env, ctx),
    Promise.all(squadIds.map(id => getEndpointData(`history:${id}`, historyUrl(id), CONFIG.TTL.HISTORY, env, ctx, false)))
  ]);

  const board = squadIds.map((id, idx) => {
    const t = totals?.[id] ?? emptyAccountTotals();
    const { heroes, ...metrics } = t;
    return {
      account_id: id,
      nickname: SQUAD_MAP[id],
      mention: discordMention(id),
      photo_url: SQUAD_PHOTOS[id] || DEFAULT_PHOTO_URL,
      data_fetched: !!totals,
      error_code: error,
      top_hero: heroes[0]?.hero ?? null,
      top_hero_emoji: heroes[0] ? heroEmojiTag(heroes[0].hero_id) : "",
      metrics: { ...metrics, records: computeMatchRecords(extractMatchList(histories[idx].data)) }
    };
  });

  board.sort(sortFn);
  board.forEach((member, idx) => (member.position = idx + 1));
  return board;
}

// Sorted by highest kills in a single match (true peak, from match history).
function buildStatsLeaderboard(env, ctx) {
  return buildAccountStatsLeaderboard(env, ctx, (a, b) => b.metrics.records.most_kills - a.metrics.records.most_kills);
}

// Commends no longer exist in the API. This board now ranks Valve's official
// MVP awards (metrics.mvp_count) instead - same data source, zero extra calls.
function buildCommendsLeaderboard(env, ctx) {
  return buildAccountStatsLeaderboard(env, ctx, (a, b) => b.metrics.mvp_count - a.metrics.mvp_count || b.metrics.top3_count - a.metrics.top3_count);
}

// Master function to compile and store leaderboards
async function rebuildAndStoreLeaderboard(type, env, ctx) {
  const key = `leaderboard_compiled:${type}:${CONFIG.CACHE_VERSION}`;
  log("LB REBUILD", `Pre-compiling ${key}...`);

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
  : type === 'badge_directory' ? await (async () => { const a = buildBadgeArchiveAll(await updateBadgeIndex(env, ctx, -1)); return { ...a, compact_by_tier: a.tiers }; })() // Badges 2.0 (compact_by_tier kept for old BotGhost variables)
  : type === 'lineup' ? await buildLineupLeaderboard(env, ctx) // NEW: best 3/4/5/6-stack combos
  : type === 'synergy' ? await buildHeroSynergyLeaderboard(env, ctx) // NEW: best hero-pairing combos
  : type === 'weekly_moments' ? await buildWeeklyMomentsLeaderboard(env, ctx) // NEW: Bloodbath/Marathon/Speedrun/One Trick/Explorer/Power Duo
  : await buildStatsLeaderboard(env, ctx);
  const payload = { data, expiresAt: Date.now() + getJitteredTTL(CONFIG.TTL.LEADERBOARD) };

  // Write to KV only when the board actually changed. Isolates are often
  // fresh on each cron run, so compare against the stored copy (a KV read is
  // cheap - 100k/day - a write is not - 1k/day on the free plan).
  const dataJson = JSON.stringify(data);
  const kvBinding = env.DEADLOCK_KV || env.KV;
  let unchanged = memoryCache.get(key)?._json === dataJson;
  if (!unchanged && kvBinding) {
    try { const prev = await kvBinding.get(key); unchanged = !!prev && JSON.stringify(JSON.parse(prev).data) === dataJson; } catch (e) {}
  }
  if (kvBinding && !unchanged) {
    try {
      await kvBinding.put(key, JSON.stringify(payload), { expirationTtl: 7 * 86400 });
    } catch (e) { log("KV LB ERR", e.message); }
  }
  payload._json = dataJson;
  memoryCache.set(key, payload);
  return data;
}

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

  // Cache First Architecture: If we have ANY compiled data, return it instantly.
  if (cachedPayload) {
    const now = Date.now();
    const isExpired = now > cachedPayload.expiresAt;
    // If it's expired, return stale data to user immediately, but trigger background rebuild
    if (isExpired) {
      const rebuildTask = rebuildAndStoreLeaderboard(type, env, ctx).catch(e=>{});
      if (ctx && ctx.waitUntil) ctx.waitUntil(rebuildTask);
    }
    return cachedPayload.data;
  }

  // Absolute cold start fallback (Should only happen on initial deploy)
  return await rebuildAndStoreLeaderboard(type, env, ctx);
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
  const body = {
    ok: cronStatus ? (cronStatus.error === null && cronStatus.tasks_failed === 0) : null,
    cron: cronStatus ? {
      last_run_ts: cronStatus.last_run_ts,
      last_run_ago_seconds: Math.round((now - cronStatus.last_run_ts) / 1000),
      duration_ms: cronStatus.duration_ms,
      tasks_ok: cronStatus.tasks_ok,
      tasks_failed: cronStatus.tasks_failed,
      error: cronStatus.error,
      players: cronStatus.players
    } : { note: "No cron run recorded yet - either the cron trigger hasn't fired since this feature was deployed, or this Worker has never run its scheduled handler." },
    cache_note: "Upstream data is cached in worker memory only (KV is saved for durable state), so 'missing' here just means this worker instance hasn't fetched it yet.",
    cache_summary: summary,
    cache_problems: problems,
    leaderboards: leaderboardPeeks,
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
//   ?type=history_page&warm=0    - match history pages (warm=0: no Discord picture is made or saved)
//   ?type=weekly_report          - the weekly report and its awards
// ============================================================
function siteGameEntry(e) {
  const rows = [...e.rows].sort((a, b) => b.rating - a.rating);
  const allWon = rows.every(r => r.won === 1), allLost = rows.every(r => r.won !== 1);
  const best = rows[0];
  const img = gameImageUrls(e.match_id, best?.id);
  return {
    match_id: String(e.match_id), start: e.start || null, duration: fmtTime(num(e.dur_s)),
    result: allWon ? "win" : allLost ? "loss" : "split", together: squadTogether(e).short,
    image: img.image, page: img.page,
    rows: rows.map(r => ({
      id: String(r.id), name: SQUAD_MAP[r.id] || String(r.id), hero_id: r.hero_id, hero: heroName(r.hero_id), hero_image: heroArt(r.hero_id, "card"),
      k: num(r.k), d: num(r.d), a: num(r.a), rating: Math.round(num(r.rating) * 10) / 10, grade: gradeFor(num(r.rating)).grade, grade_color: gradeFor(num(r.rating)).grade_color, won: r.won === 1,
      souls: r.nw != null ? num(r.nw) : null,
      new_badges: (r.new || []).map(id => BADGES_V2.find(b => b.id === id)).filter(Boolean).map(b => ({ id: b.id, name: b.name, tier: b.tier }))
    }))
  };
}

const siteTimeout = (p, ms, fallback) => Promise.race([Promise.resolve(p).catch(() => fallback), new Promise(r => setTimeout(() => r(fallback), ms))]);
async function buildSiteData(env, ctx) {
  const [idx, rankLb, week] = await Promise.all([
    updateBadgeIndex(env, ctx, -1).catch(() => null),
    siteTimeout(getCachedLeaderboard("rank", env, ctx), 4000, []),
    siteTimeout(buildWeeklyReport(env, ctx, "current"), 4000, null) // the home page never waits long on the week
  ]);
  const recent = [...(idx?.recent || [])].sort((a, b) => b.match_id - a.match_id);
  const games = recent.map(siteGameEntry);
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
      last_game: lr ? { match_id: last.match_id, start: last.start, hero: lr.hero, hero_image: lr.hero_image, won: lr.won, k: lr.k, d: lr.d, a: lr.a, rating: lr.rating, grade: lr.grade, image: gameImageUrls(last.match_id, id).image } : null,
      week: wp ? { games: wp.games, wins: wp.wins, avg_rating: wp.games ? Math.round(wp.avg * 10) / 10 : null, k: wp.k, d: wp.d, a: wp.a, hours: Math.round(wp.secs / 360) / 10, rank_points: wp.rp || 0 } : null
    };
  }).sort((a, b) => num(b.rank?.score) - num(a.rank?.score));
  return {
    version: CONFIG.CACHE_VERSION, generated_at: Math.floor(Date.now() / 1000),
    newest_game_at: games[0]?.start || null,
    players, games,
    week: week ? { period: week.period, start: week.start, end: week.end, summary: week.summary, potw: week.player_of_the_week, awards: (week.awards || []).length } : null,
    boards: POSTER_BOARDS
  };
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
      players[SQUAD_MAP[id]] = f ? { times: num(f[1]) || 1, first_time: f[2] || null }
        : g ? { times: 0, best: fmtGoal(g[0], best), goal: fmtGoal(g[0], g[1]), pct: Math.floor(Math.max(0, Math.min(0.999, best / g[1])) * 100),
                ratio: Math.round(Math.max(0, best / g[1]) * 1e6) / 1e6 } : { times: 0 }; // ratio: unrounded, so 99.4 beats 98.9 even though both show 99%
    }
    return { id: b.id, name: b.name, tier: b.tier, how: BADGE_SHORT[b.id] || b.desc, desc: b.desc, holders: Object.values(players).filter(p => p.times).length, players };
  });
  return { squad: squadIds.map(id => SQUAD_MAP[id]), total: BADGES_V2.length, tiers, badges };
}

// Website build number: changes when only the website changes (the data caches keep their version).
const SITE_BUILD = "4";
const SITE_HOSTS = new Set(["fairfaxstats.com", "www.fairfaxstats.com"]);
const SITE_PATH = /^\/(games|medals|weekly|boards|p|match|site)(\/|$)/;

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
    badges: (p.badges_earned || []).map(b => ({ id: b.id, name: b.name, tier: b.tier })),
    items: (p.items || []).filter(it => slotOrder[it.item_slot] != null)
      .sort((a, b) => slotOrder[a.item_slot] - slotOrder[b.item_slot] || num(b.item_tier) - num(a.item_tier))
      .map(it => ({ name: it.item_name, image: it.item_image_png || it.item_image || null, slot: it.item_slot, tier: it.item_tier ?? null, at: it.bought_at_formatted || null }))
  }));
  const objs = t => Object.entries(sb.objectives_destroyed?.[t] || {}).reduce((n, [, v]) => n + num(v), 0);
  return {
    match_id: String(sb.match_id), duration: sb.match_duration_formatted, start: sb.match_start_time || null, mode: sb.match_mode_label || null,
    winning_team: sb.winning_team, teams: [0, 1].map(t => ({ team: t, name: TEAM_NAMES[t], won: sb.winning_team === t, objectives: objs(t),
      souls: players.filter(p => p.team === t).reduce((n, p) => n + p.souls, 0), kills: players.filter(p => p.team === t).reduce((n, p) => n + p.k, 0) })),
    soul_lead: (sb.soul_timeline?.points || []).map(x => ({ t: num(x.time_s), lead: num(x.team0_souls) - num(x.team1_souls) })),
    lanes: (sb.lane_winners || []).map(l => ({ lane: SITE_LANES[l.lane] || `Lane ${l.lane}`, draw: !!l.is_draw, team: l.winning_team, margin: num(l.margin) })),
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
  assist_record: "Most assists in a single game", stats: "Lifetime numbers, ranked by most kills in one game", commends: "Valve's end-of-game MVP awards, all time",
  weekly_stats: "Rolling last 7 days", weekly_recap: "Last Friday to Friday", squad_carry: "Best player in squad wins this week",
  weekly_moments: "The games worth remembering since Friday", lineup: "Groups of 3 or more who queued together, by win rate",
  synergy: "Two of you, one hero each, by win rate", badges: "Medal points: Legendary 50, Rare 15, Uncommon 5, Common 1"
};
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
    const d = (await getCachedLeaderboard("rank", env, ctx)) || [];
    out.rows = d.map(r => pr(r.account_id, { label: "Current rank", value: r.rank_name || "Unranked", text: true, badge: r.rank_image || r.rank_image_wiki || null,
      chips: [["Rank points", fmtNum(r.rank_points)], ["Win streak", r.win_streak ?? 0], ["To next", r.points_to_next_subrank != null ? fmtNum(r.points_to_next_subrank) : "—"], ["Peak", r.season_peak?.rank_name || "—"]] }));
  } else if (board === "peak") {
    const d = (await getCachedLeaderboard("peak", env, ctx)) || [];
    out.rows = d.map(r => pr(r.account_id, { label: "Season peak", value: r.has_peak === false ? "No data yet" : r.rank_name, text: true, badge: r.rank_image || null,
      chips: [["Rank points", fmtNum(r.rank_points)], ["Reached", r.recorded_at ? new Date(r.recorded_at).toUTCString().slice(5, 16) : "—"]] }));
  } else if (board === "movement") {
    const d = (await getCachedLeaderboard("movement", env, ctx)) || [];
    const max = Math.max(...d.map(r => Math.abs(r.points_delta || 0)), 1);
    out.rows = d.map(r => pr(r.account_id, { label: "Rank points", value: sign(r.points_delta), tone: r.points_delta > 0 ? "win" : r.points_delta < 0 ? "loss" : null, pct: Math.abs(r.points_delta || 0) / max,
      chips: [["From", r.baseline_rank_name || "—"], ["Now", r.current_rank_name || "—"]] }));
  } else if (board === "stats" || board === "commends") {
    const d = (await getCachedLeaderboard(board, env, ctx)) || [];
    const val = r => board === "stats" ? r.metrics?.records?.most_kills ?? 0 : r.metrics?.mvp_count ?? 0;
    const max = Math.max(...d.map(val), 1);
    out.rows = d.map(r => { const m = r.metrics || {}; return pr(r.account_id, { label: board === "stats" ? "Most kills, one game" : "MVP awards", value: fmtNum(val(r)), pct: val(r) / max,
      chips: board === "stats" ? [["Win rate", wr(m)], ["KDA", m.deaths ? ((m.kills + m.assists) / m.deaths).toFixed(2) : "—"], ["Games", fmtNum(m.matches_played)], ["Kills", fmtNum(m.kills)]]
        : [["Top 3", fmtNum(m.top3_count)], ["Games", fmtNum(m.matches_played)], ["MVP rate", m.matches_played ? `${Math.round(100 * (m.mvp_count || 0) / m.matches_played)}%` : "—"], ["Win rate", wr(m)]],
      foot: r.top_hero ? `main: ${r.top_hero}` : null, empty: r.data_fetched === false }); });
  } else if (board === "kill_record" || board === "assist_record") {
    const d = (await getCachedLeaderboard(board, env, ctx)) || [];
    const key = board === "kill_record" ? "best_kills" : "best_assists";
    const max = Math.max(...d.map(r => r[key] || 0), 1);
    out.rows = d.map(r => pr(r.account_id, { label: board === "kill_record" ? "Kills" : "Assists", value: String(r[key] ?? 0), pct: (r[key] || 0) / max, hero_image: r.hero_id ? heroArt(r.hero_id, "card") : null,
      chips: [["Hero", r.hero || "—"], ["Result", r.outcome || "—"]], match_id: r.match_id || null, won: r.outcome === "Victory" ? true : r.outcome === "Defeat" ? false : null }));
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
      .sort((a, b) => (b.best?.rating ?? -1) - (a.best?.rating ?? -1))
      .map(e => pr(e.id, { label: "Best rating", value: e.best ? `${Number(e.best.rating).toFixed(1)}%` : "—", pct: e.best ? e.best.rating / 100 : 0,
        grade: e.best ? gradeFor(e.best.rating).grade : null, grade_color: e.best ? gradeFor(e.best.rating).grade_color : null, hero_image: e.best ? heroArt(e.best.hero_id, "card") : null,
        chips: e.best ? [["K/D/A", `${e.best.kills}/${e.best.deaths}/${e.best.assists}`], ["Hero", heroName(e.best.hero_id)], ["Average", e.avg != null ? `${e.avg.toFixed(1)}%` : "—"]] : [],
        match_id: e.best?.match_id || null, won: e.best ? !!e.best.won : null, foot: e.best ? null : "not rated yet", empty: !e.best }));
  } else {
    const [rankLb, st, badgesLb, idx] = await Promise.all([getCachedLeaderboard("rank", env, ctx).then(x => x || []), readBestGames(env), buildBadgesLeaderboard(env, ctx), updateBadgeIndex(env, ctx, -1)]);
    const weekAgo = Date.now() / 1000 - 7 * 86400, weekBest = {};
    for (const e of idx?.recent || []) if (!e.start || e.start >= weekAgo) for (const r of e.rows) if (!weekBest[r.id] || r.rating > weekBest[r.id].rating) weekBest[r.id] = { ...r, match_id: e.match_id };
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

async function handleSite(mode, url, env, ctx, headers) {
  if (mode === "site") {
    return new Response(SITE_HTML.replace("__VERSION__", `${CONFIG.CACHE_VERSION}.${SITE_BUILD}`), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" } });
  }
  const json = (body, status = 200, maxAge = 30) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Cache-Control": `public, max-age=${maxAge}` } });
  try {
    if (mode === "site_data") {
      const memo = memoryCache.get("site_data:memo");
      if (memo && Date.now() - memo.t < 30000) return json(memo.body);
      const body = await buildSiteData(env, ctx);
      memoryCache.set("site_data:memo", { t: Date.now(), body });
      return json(body);
    }
    if (mode === "site_board") {
      const b = url.searchParams.get("board") || "squad";
      const memoKey = `site_board:${b}`, memo = memoryCache.get(memoKey);
      if (memo && Date.now() - memo.t < 60000) return json(memo.body, 200, 60);
      const body = await buildSiteBoard(b, env, ctx);
      body.boards = SITE_BOARDS.map(([key, group]) => ({ key, group, title: POSTER_BOARDS[key] }));
      memoryCache.set(memoKey, { t: Date.now(), body });
      return json(body, 200, 60);
    }
    if (mode === "match_data") {
      const mid = String(url.searchParams.get("match_id") || "").replace(/\D/g, "");
      if (!mid) return json({ error: "Pass match_id=<number>." }, 400, 0);
      const memoKey = `site_match:${mid}`;
      let body = memoryCache.get(memoKey);
      if (!body) {
        const sb = await buildMatchScoreboard(mid, env, ctx, true);
        if (sb?.error) return json({ error: "This match's full report isn't ready yet. Deadlock's servers usually finish it within a few minutes of the game ending." }, 404, 0);
        body = siteMatchData(sb);
        memoryCache.set(memoKey, body);
      }
      return json(body, 200, 600);
    }
    if (mode === "medal_case") {
      const idx = await updateBadgeIndex(env, ctx, -1);
      if (!idx?.cursor) return json({ error: "The badge record isn't built yet." }, 503, 0);
      return json(buildMedalCase(idx), 200, 60);
    }
  } catch (e) {
    return json({ error: `The ledger couldn't be read: ${e.message}` }, 500, 0);
  }
  return json({ error: "Unknown site request." }, 404, 0);
}

const SITE_HTML = "<!DOCTYPE html>\n<html lang=\"en\" dir=\"ltr\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>Fairfax Squad Ledger</title>\n<meta name=\"description\" content=\"Match history, medals, ranks and the weekly report for the Fairfax squad.\">\n<meta name=\"theme-color\" content=\"#1A110B\">\n<link rel=\"icon\" href=\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cpolygon points='20,2 44,2 62,20 62,44 44,62 20,62 2,44 2,20' fill='%232A1C13' stroke='%23D9B866' stroke-width='4'/%3E%3Ctext x='32' y='42' text-anchor='middle' font-family='Georgia,serif' font-size='26' font-weight='bold' fill='%23F3EAD6'%3EFI%3C/text%3E%3C/svg%3E\">\n<meta property=\"og:type\" content=\"website\">\n<meta property=\"og:title\" content=\"Fairfax Squad Ledger\">\n<meta property=\"og:url\" content=\"https://fairfaxstats.com/\">\n<meta property=\"og:description\" content=\"Match history, medals, ranks and the weekly report for the squad.\">\n<meta property=\"og:image\" content=\"https://api.fairfaxstats.com/?type=leaderboard_image&board=squad\">\n<meta name=\"twitter:card\" content=\"summary_large_image\">\n<link rel=\"preconnect\" href=\"https://fonts.googleapis.com\">\n<link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin>\n<link rel=\"preconnect\" href=\"https://wsrv.nl\" crossorigin>\n<link href=\"https://fonts.googleapis.com/css2?family=Limelight&family=Barlow:wght@400;500;600&family=Barlow+Condensed:wght@500;600;700&family=Reem+Kufi:wght@400..700&family=Cairo:wght@400;500;600;700&display=swap\" rel=\"stylesheet\">\n<script>\n  // pick the language before anything is drawn, so an Arabic visitor never sees the page flip\n  (function () { var l = \"en\"; try { l = localStorage.getItem(\"ffx-lang\") || \"en\"; } catch (e) {}\n    if (l === \"ar\") { document.documentElement.lang = \"ar\"; document.documentElement.dir = \"rtl\"; } })();\n</script>\n<style>\n:root{\n  --desk:#1A110B; --leather:#2A1C13; --leather-2:#3A2818; --leather-3:#4A3420;\n  --paper:#E8DBC0; --paper-hi:#F4ECDA; --paper-lo:#D8C6A3; --rule:#9C8763;\n  --ink:#1C140D; --ink-2:#3A2E21; --ink-3:#5E4F3B;\n  --brass:#B08A3E; --brass-lt:#D9B866; --gold:#D4A62A; --gold-dk:#8A5A12;\n  --win:#2F6B3F; --loss:#9A2B22; --split:#6B5A3E;\n  --display:\"Limelight\", Georgia, serif;\n  --cond:\"Barlow Condensed\", \"Arial Narrow\", sans-serif;\n  --body:\"Barlow\", \"Segoe UI\", sans-serif;\n  --chamfer:polygon(12px 0,calc(100% - 12px) 0,100% 12px,100% calc(100% - 12px),calc(100% - 12px) 100%,12px 100%,0 calc(100% - 12px),0 12px);\n  --line:rgba(156,135,99,.5);\n}\nhtml[lang=\"ar\"]{\n  --display:\"Limelight\", \"Reem Kufi\", serif;\n  --cond:\"Barlow Condensed\", \"Cairo\", sans-serif;\n  --body:\"Barlow\", \"Cairo\", sans-serif;\n}\nhtml[lang=\"ar\"] *{letter-spacing:0!important}\n*{box-sizing:border-box}\nhtml{-webkit-text-size-adjust:100%}\nbody{margin:0;min-height:100vh;color:var(--paper);font:400 16px/1.5 var(--body);\n  background:\n    radial-gradient(1100px 520px at 50% -160px, rgba(217,184,102,.16), transparent 70%),\n    url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='72' height='36' viewBox='0 0 72 36'%3E%3Cg fill='none' stroke='%23D9B866' stroke-opacity='.07' stroke-width='1'%3E%3Cpath d='M0 36a36 36 0 0 1 72 0M8 36a28 28 0 0 1 56 0M16 36a20 20 0 0 1 40 0M24 36a12 12 0 0 1 24 0M-36 18a36 36 0 0 1 72 0M36 18a36 36 0 0 1 72 0'/%3E%3C/g%3E%3C/svg%3E\"),\n    var(--desk);}\na{color:inherit}\nimg{display:block;max-width:100%}\nbutton{font:inherit;color:inherit}\nbdi{unicode-bidi:isolate}\n:focus-visible{outline:3px solid var(--brass-lt);outline-offset:3px;border-radius:4px}\n.wrap{max-width:1240px;margin:0 auto;padding:0 20px}\n.visually-hidden{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}\n\n/* ---------- masthead ---------- */\n.mast{display:flex;align-items:center;gap:18px;padding:26px 0 20px}\n.seal{width:62px;height:62px;flex:none;filter:drop-shadow(0 4px 10px rgba(0,0,0,.5))}\n.mast-name{line-height:1.05}\n.mast-name b{display:block;font:400 36px/1 var(--display);color:var(--paper-hi);letter-spacing:1.5px;text-shadow:0 2px 0 rgba(0,0,0,.35)}\n.mast-name span{display:block;margin-top:6px;font:500 16px var(--cond);color:var(--brass-lt);letter-spacing:.4px}\n.mast-side{margin-inline-start:auto;display:flex;flex-direction:column;align-items:flex-end;gap:10px}\n.status{font:500 15px/1.3 var(--cond);color:var(--paper-lo);text-align:end}\n.status i{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--brass);margin-inline-end:7px;vertical-align:1px}\n.status i.live{background:#6FBF73;box-shadow:0 0 0 0 rgba(111,191,115,.6);animation:pulse 2.4s infinite}\n.status i.stale{background:#C7352B}\n@keyframes pulse{70%{box-shadow:0 0 0 8px rgba(111,191,115,0)}100%{box-shadow:0 0 0 0 rgba(111,191,115,0)}}\n.lang{display:inline-flex;border:1.5px solid rgba(217,184,102,.55);border-radius:20px;overflow:hidden}\n.lang button{border:0;background:transparent;color:var(--paper-lo);cursor:pointer;padding:4px 12px;font:600 14px var(--cond)}\n.lang button[aria-pressed=\"true\"]{background:var(--brass-lt);color:var(--ink)}\n.lang button:nth-child(2){font-family:\"Cairo\",sans-serif}\n\n/* ---------- index tabs ---------- */\n.tabs{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;padding:6px 6px 0}\n.tabs::-webkit-scrollbar{display:none}\n.tabs a{flex:none;text-decoration:none;font:600 18px var(--cond);letter-spacing:.4px;color:var(--paper-lo);\n  padding:11px 22px 10px;border-radius:10px 10px 0 0;background:linear-gradient(var(--leather-3),var(--leather-2));border:1px solid rgba(217,184,102,.28);border-bottom:0;position:relative;top:1px}\n.tabs a:hover{color:var(--paper-hi)}\n.tabs a[aria-current=\"page\"]{background:var(--paper);color:var(--ink);border-color:var(--brass-lt)}\n.tabs a[aria-current=\"page\"]::before{content:\"\";position:absolute;inset-inline:14px;top:5px;height:2px;background:var(--gold);border-radius:2px}\n\n/* ---------- the paper sheet ---------- */\n.sheet{position:relative;background:var(--paper);color:var(--ink);border-radius:10px;border-start-start-radius:0;min-height:60vh;padding:36px 36px 44px;\n  box-shadow:inset 0 0 0 9px var(--paper),inset 0 0 0 10.5px rgba(176,138,62,.55),0 24px 70px rgba(0,0,0,.55);\n  background-image:\n    url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='46' height='46'%3E%3Cg fill='none' stroke='%23B08A3E' stroke-width='1.5'%3E%3Cpath d='M2 44V2h42M7 44V7h37'/%3E%3Cpath d='M7 22a15 15 0 0 1 15-15' stroke-opacity='.8'/%3E%3Cpath d='M7 15a8 8 0 0 1 8-8' stroke-opacity='.8'/%3E%3C/g%3E%3Crect x='10' y='10' width='5' height='5' transform='rotate(45 12.5 12.5)' fill='%23B08A3E'/%3E%3C/svg%3E\"),\n    url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='46' height='46'%3E%3Cg transform='scale(-1 1) translate(-46 0)' fill='none' stroke='%23B08A3E' stroke-width='1.5'%3E%3Cpath d='M2 44V2h42M7 44V7h37'/%3E%3Cpath d='M7 22a15 15 0 0 1 15-15' stroke-opacity='.8'/%3E%3Cpath d='M7 15a8 8 0 0 1 8-8' stroke-opacity='.8'/%3E%3C/g%3E%3C/svg%3E\"),\n    url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='46' height='46'%3E%3Cg transform='scale(1 -1) translate(0 -46)' fill='none' stroke='%23B08A3E' stroke-width='1.5'%3E%3Cpath d='M2 44V2h42M7 44V7h37'/%3E%3Cpath d='M7 22a15 15 0 0 1 15-15' stroke-opacity='.8'/%3E%3Cpath d='M7 15a8 8 0 0 1 8-8' stroke-opacity='.8'/%3E%3C/g%3E%3C/svg%3E\"),\n    url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='46' height='46'%3E%3Cg transform='scale(-1 -1) translate(-46 -46)' fill='none' stroke='%23B08A3E' stroke-width='1.5'%3E%3Cpath d='M2 44V2h42M7 44V7h37'/%3E%3Cpath d='M7 22a15 15 0 0 1 15-15' stroke-opacity='.8'/%3E%3Cpath d='M7 15a8 8 0 0 1 8-8' stroke-opacity='.8'/%3E%3C/g%3E%3C/svg%3E\"),\n    radial-gradient(900px 400px at 100% 0,rgba(255,255,255,.4),transparent 60%),radial-gradient(700px 500px at 0 100%,rgba(156,135,99,.2),transparent 70%);\n  background-repeat:no-repeat;\n  background-position:14px 14px,calc(100% - 14px) 14px,14px calc(100% - 14px),calc(100% - 14px) calc(100% - 14px),0 0,0 0}\nh1,h2,h3{margin:0;font-weight:400}\nh1{font:400 clamp(34px,5vw,56px)/1.08 var(--display);letter-spacing:.4px}\nh1::after{content:\"\";display:block;width:132px;height:12px;margin-top:10px;\n  background:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='132' height='12'%3E%3Cpath d='M0 6h54M78 6h54' stroke='%23B08A3E' stroke-width='2'/%3E%3Cpath d='M66 0l6 6-6 6-6-6z' fill='%23D4A62A'/%3E%3Ccircle cx='58' cy='6' r='1.6' fill='%23B08A3E'/%3E%3Ccircle cx='74' cy='6' r='1.6' fill='%23B08A3E'/%3E%3C/svg%3E\") no-repeat}\nhtml[dir=\"rtl\"] h1::after{margin-inline-start:0}\nh2{font:400 27px/1.2 var(--display);margin-bottom:14px}\nh3{font:600 20px/1.25 var(--cond);letter-spacing:.3px}\n.lede{font:500 17px/1.5 var(--body);color:var(--ink-2);max-width:62ch;margin:10px 0 0}\n.muted{color:var(--ink-3)}\n.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}\n.head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:24px}\n.orn{height:14px;margin:34px 0 26px;display:flex;align-items:center;gap:10px}\n.orn::before,.orn::after{content:\"\";flex:1;height:2px;background:linear-gradient(90deg,transparent,var(--brass) 18%,var(--brass) 82%,transparent)}\n.orn i{width:12px;height:12px;background:var(--gold);transform:rotate(45deg);box-shadow:0 0 0 3px var(--paper),0 0 0 4.5px var(--brass)}\n.num{font-family:var(--cond);font-variant-numeric:tabular-nums}\n\n/* ---------- buttons / chips ---------- */\n.btn{display:inline-flex;align-items:center;gap:8px;text-decoration:none;cursor:pointer;font:600 16px var(--cond);letter-spacing:.3px;\n  padding:9px 16px;border-radius:7px;border:1.5px solid var(--ink-2);background:transparent;color:var(--ink)}\n.btn:hover{background:var(--ink);color:var(--paper-hi)}\n.btn.solid{background:var(--leather);color:var(--paper-hi);border-color:var(--leather)}\n.btn.solid:hover{background:var(--ink)}\n.btn[disabled]{opacity:.35;pointer-events:none}\n.seg{display:inline-flex;border:1.5px solid var(--ink-2);border-radius:8px;overflow:hidden}\n.seg button{border:0;background:transparent;padding:8px 14px;font:600 16px var(--cond);cursor:pointer;color:var(--ink-2)}\n.seg button+button{border-inline-start:1.5px solid var(--ink-2)}\n.seg button[aria-pressed=\"true\"]{background:var(--leather);color:var(--paper-hi)}\n.chip{display:inline-flex;align-items:center;gap:6px;font:600 14px/1.1 var(--cond);padding:5px 9px;border-radius:5px;background:var(--paper-lo);color:var(--ink-2);white-space:nowrap}\n.res{display:inline-block;font:700 14px/1 var(--cond);letter-spacing:.6px;padding:6px 9px;border-radius:4px;color:#FFFDF7;min-width:46px;text-align:center}\n.res.win{background:var(--win)} .res.loss{background:var(--loss)} .res.split{background:var(--split)}\n.grade{display:inline-grid;place-items:center;width:34px;height:34px;border-radius:50%;font:700 14px/1 var(--cond);color:#FFFDF7;background:var(--ink-2);border:2px solid var(--paper-hi);box-shadow:0 0 0 1.5px var(--ink-2);flex:none}\n.card{background:var(--paper-hi);border:1px solid var(--line);border-radius:9px;box-shadow:inset 0 0 0 3px var(--paper-hi),inset 0 0 0 4px rgba(176,138,62,.18)}\n\n/* ---------- operatives (home hero) ---------- */\n.roster{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:20px;margin-top:6px}\n.op{text-decoration:none;color:var(--ink);display:block;position:relative}\n.frame{clip-path:var(--chamfer);background:linear-gradient(160deg,#E8C977,var(--brass) 40%,#7E5F25);padding:3px}\n.frame-in{clip-path:var(--chamfer);background:var(--leather);position:relative;aspect-ratio:3/4;overflow:hidden}\n.frame-in::before{content:\"\";position:absolute;inset:-40%;background:repeating-conic-gradient(from 0deg at 50% 78%,rgba(217,184,102,.22) 0 5deg,transparent 5deg 10deg)}\n.frame-in::after{content:\"\";position:absolute;inset:6px;clip-path:var(--chamfer);box-shadow:inset 0 0 0 1px rgba(232,201,119,.45);pointer-events:none}\n.frame-in img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 12%;opacity:0;transition:opacity .35s}\n.frame-in img.ready{opacity:1}\n.frame-in img.rankb{inset:auto;inset-inline-end:10px;bottom:10px;width:58px;height:58px;object-fit:contain;opacity:1;filter:drop-shadow(0 3px 6px rgba(0,0,0,.6));z-index:1}\n.place{position:absolute;inset-inline-start:12px;top:10px;z-index:1;font:400 28px/1 var(--display);color:var(--paper-hi);text-shadow:0 2px 6px rgba(0,0,0,.7)}\n.op.first .frame{background:linear-gradient(160deg,#FFE7A0,var(--gold) 45%,#8A5A12)}\n.op.first .place{color:#FFE7A0}\n.plaque{margin-top:-2px;background:linear-gradient(var(--leather-2),var(--leather));border:1.5px solid var(--brass);border-top:0;border-radius:0 0 8px 8px;padding:10px 12px 11px;text-align:center;position:relative}\n.plaque::before{content:\"\";position:absolute;inset-inline:8px;top:5px;height:1px;background:rgba(217,184,102,.45)}\n.op-name{font:400 clamp(20px,2.2vw,27px)/1.15 var(--display);color:var(--paper-hi);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.op-rank{font:600 15px var(--cond);color:var(--brass-lt)}\n.op-last{display:flex;align-items:center;gap:8px;margin:10px 2px 0;font:500 15px/1.25 var(--cond);color:var(--ink-3)}\n.op-last img{width:28px;height:28px;border-radius:5px;object-fit:cover;object-position:top;flex:none}\n.op:hover .op-name{text-decoration:underline;text-decoration-thickness:1.5px;text-underline-offset:4px}\n@media (prefers-reduced-motion:no-preference){\n  .roster.enter .op{animation:rise .6s cubic-bezier(.2,.7,.2,1) both}\n  .roster.enter .op:nth-child(2){animation-delay:.07s}.roster.enter .op:nth-child(3){animation-delay:.14s}\n  .roster.enter .op:nth-child(4){animation-delay:.21s}.roster.enter .op:nth-child(5){animation-delay:.28s}\n}\n@keyframes rise{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}\n\n/* ---------- home split ---------- */\n.split{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:34px;align-items:start}\n\n/* ---------- squad game rows ---------- */\n.games{display:flex;flex-direction:column;gap:10px}\n.game{display:grid;grid-template-columns:8px auto 1fr auto;gap:14px;align-items:center;width:100%;text-decoration:none;\n  background:var(--paper-hi);border:1px solid var(--line);border-radius:9px;padding-block:10px;padding-inline:0 14px;color:var(--ink)}\n.game:hover{border-color:var(--ink-2);background:#FFF8E8}\n.game .stripe{align-self:stretch;border-start-start-radius:9px;border-end-start-radius:9px;background:var(--split)}\n.game.win .stripe{background:var(--win)} .game.loss .stripe{background:var(--loss)}\n.faces{display:flex}\n.faces img,.faces .blank{width:46px;height:46px;border-radius:7px;object-fit:cover;object-position:top;border:2px solid var(--paper-hi);background:var(--paper-lo)}\n.faces>*+*{margin-inline-start:-10px}\n.g-main{min-width:0}\n.g-who{display:block;font:600 18px/1.25 var(--cond);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.g-sub{display:block;font:500 15px/1.35 var(--cond);color:var(--ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.g-side{text-align:end;display:flex;flex-direction:column;align-items:flex-end;gap:5px}\n.g-badges{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}\n.dot{width:10px;height:10px;border-radius:50%;display:inline-block;flex:none}\n\n/* ---------- week panel ---------- */\n.ledger{background:var(--leather);color:var(--paper);border-radius:10px;padding:24px;position:relative;overflow:hidden}\n.ledger::after{content:\"\";position:absolute;inset:6px;border:1.5px solid rgba(217,184,102,.45);border-radius:6px;pointer-events:none}\n.ledger::before{content:\"\";position:absolute;inset-inline-end:-60px;top:-60px;width:220px;height:220px;background:repeating-conic-gradient(rgba(217,184,102,.08) 0 6deg,transparent 6deg 12deg);border-radius:50%}\n.ledger h2{color:var(--paper-hi)}\n.ledger .muted{color:var(--paper-lo)}\n.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin:16px 0}\n.stat{background:var(--leather-2);border-radius:7px;padding:10px 12px}\n.stat small{display:block;font:500 14px var(--cond);color:var(--brass-lt)}\n.stat b{font:600 30px/1.15 var(--cond);font-variant-numeric:tabular-nums;color:var(--paper-hi)}\n.potw{display:flex;gap:14px;align-items:center;background:linear-gradient(90deg,rgba(212,166,42,.22),transparent);border-radius:8px;padding:10px;margin:6px 0 16px}\nhtml[dir=\"rtl\"] .potw{background:linear-gradient(270deg,rgba(212,166,42,.22),transparent)}\n.potw img{width:64px;height:64px;border-radius:50%;object-fit:cover;object-position:top;border:3px solid var(--gold)}\n.potw small{font:500 14px var(--cond);color:var(--brass-lt);display:block}\n.potw b{font:400 24px/1.15 var(--display);color:var(--paper-hi)}\n.ledger .btn{border-color:var(--brass-lt);color:var(--paper-hi)}\n.ledger .btn:hover{background:var(--brass-lt);color:var(--ink)}\n\n/* ---------- player file ---------- */\n.file{display:grid;grid-template-columns:260px minmax(0,1fr);gap:32px;align-items:start}\n.file .frame-in{aspect-ratio:4/5}\n.ident h1{margin-top:2px}\n.facts{display:flex;flex-wrap:wrap;gap:10px 26px;margin:14px 0 4px}\n.fact small{display:block;font:500 14px var(--cond);color:var(--ink-3)}\n.fact b{font:600 26px/1.15 var(--cond);font-variant-numeric:tabular-nums}\n.subtabs{display:flex;gap:6px;border-bottom:2px solid var(--ink-2);margin:24px 0 20px;overflow-x:auto;scrollbar-width:none}\n.subtabs a{flex:none;text-decoration:none;font:600 17px var(--cond);padding:8px 14px;border-radius:7px 7px 0 0;color:var(--ink-3)}\n.subtabs a:hover{color:var(--ink)}\n.subtabs a[aria-current=\"page\"]{background:var(--leather);color:var(--paper-hi)}\n.pick{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px}\n.pick a{display:flex;align-items:center;gap:8px;text-decoration:none;font:600 16px var(--cond);padding-block:4px;padding-inline:4px 12px;border-radius:30px;background:var(--paper-lo);color:var(--ink-2)}\n.pick a img{width:28px;height:28px;border-radius:50%;object-fit:cover;object-position:top}\n.pick a[aria-current=\"page\"]{background:var(--leather);color:var(--paper-hi)}\n\n/* ---------- history table ---------- */\n.hist{width:100%;border-collapse:separate;border-spacing:0 6px}\n.hist th{font:600 14px var(--cond);color:var(--ink-3);text-align:start;padding:0 10px 2px;letter-spacing:.3px}\n.hist th.end{text-align:end}\n.hist td{background:var(--paper-hi);padding:8px 10px;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}\n.hist td:first-child{border-inline-start:6px solid var(--split);border-start-start-radius:8px;border-end-start-radius:8px;font:600 15px var(--cond);color:var(--ink-3);width:62px}\n.hist td:last-child{border-inline-end:1px solid var(--line);border-start-end-radius:8px;border-end-end-radius:8px;text-align:end}\n.hist tr.win td:first-child{border-inline-start-color:var(--win)} .hist tr.loss td:first-child{border-inline-start-color:var(--loss)}\n.hist tr.click{cursor:pointer} .hist tr.click:hover td{background:#FFF8E8}\n.hero-cell{display:flex;gap:12px;align-items:center;min-width:0}\n.hero-cell img,.hero-cell .blank{width:44px;height:44px;border-radius:6px;object-fit:cover;object-position:top;background:var(--paper-lo);flex:none}\n.hero-cell b{display:block;font:600 18px/1.2 var(--cond)}\n.hero-cell span{font:500 14px/1.25 var(--cond);color:var(--ink-3)}\n.kda{font:600 19px var(--cond);font-variant-numeric:tabular-nums;white-space:nowrap}\n.rt{display:flex;gap:8px;align-items:center;font:600 18px var(--cond);font-variant-numeric:tabular-nums;white-space:nowrap}\n.rt .grade{width:30px;height:30px;font-size:13px}\n.mvp{font:700 12px var(--cond);color:var(--gold-dk);letter-spacing:.5px}\n.pager{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;margin-top:18px}\n.pager .where{font:600 17px var(--cond);padding:0 10px;font-variant-numeric:tabular-nums}\n.pager input{width:72px;font:600 16px var(--cond);padding:8px;border-radius:7px;border:1.5px solid var(--ink-2);background:var(--paper-hi);color:var(--ink);text-align:center}\n\n/* ---------- medals ---------- */\n.filters{display:flex;gap:8px;flex-wrap:wrap}\n.filters button{cursor:pointer;border:1.5px solid var(--ink-2);background:transparent;border-radius:30px;padding:6px 14px;font:600 15px var(--cond);color:var(--ink-2)}\n.filters button[aria-pressed=\"true\"]{background:var(--ink-2);color:var(--paper-hi)}\n.tiers{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:0 0 14px}\n.tiers a{display:block;text-decoration:none;padding:10px 14px 9px;border-radius:9px;border:1.5px solid rgba(94,79,59,.35);border-top:5px solid var(--tc);background:var(--paper-hi);color:var(--ink)}\n.tiers a b{display:block;font:400 21px/1.25 var(--display)}\n.tiers a span{font:600 15px var(--cond);color:var(--ink-3)}\n.tiers a[aria-current=\"page\"]{background:var(--leather);border-color:var(--leather);border-top-color:var(--tc);color:var(--paper-hi)}\n.tiers a[aria-current=\"page\"] span{color:var(--brass-lt)}\n.toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px}\n.medals{display:grid;grid-template-columns:repeat(auto-fill,minmax(262px,1fr));gap:10px}\n.medal{display:grid;grid-template-columns:46px 1fr;gap:12px;align-items:start;padding:13px 14px;border-radius:9px;background:var(--paper-hi);border:1px solid var(--line)}\n.medal .disc{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;font:700 15px var(--cond);color:#FFFDF7;\n  background:var(--tc);box-shadow:inset 0 0 0 3px rgba(255,255,255,.35),0 0 0 2px var(--tc)}\n.medal b{display:block;font:600 19px/1.25 var(--cond)}\n.medal .how{font:500 15px/1.4 var(--body);color:var(--ink-2)}\n.medal .meta{font:500 14px/1.35 var(--cond);color:var(--ink-3);margin-top:6px}\n.medal.missing{background:transparent;border-style:dashed}\n.medal.missing .disc{background:transparent;color:var(--ink-3);box-shadow:inset 0 0 0 2px rgba(94,79,59,.45)}\n.medal.legendary.have{background:linear-gradient(135deg,#FFF3C9,#F3E2B0);border-color:var(--gold)}\n.bar{height:6px;border-radius:3px;background:rgba(94,79,59,.18);margin-top:6px;overflow:hidden}\n.bar i{display:block;height:100%;background:var(--tc,var(--brass))}\n.holders{display:flex;gap:6px;margin-top:9px;flex-wrap:wrap}\n.holder{position:relative;display:block;text-decoration:none}\n.holder img,.holder .blank{width:30px;height:30px;border-radius:50%;object-fit:cover;object-position:top;border:2px solid var(--tc);background:var(--paper-lo)}\n.holder.no img,.holder.no .blank{filter:grayscale(1);opacity:.32;border-color:rgba(94,79,59,.4)}\n.holder i{position:absolute;inset-inline-end:-5px;bottom:-4px;font:700 11px/1 var(--cond);font-style:normal;background:var(--ink);color:var(--paper-hi);border-radius:8px;padding:2px 4px}\n.collect{display:grid;gap:8px;margin:0 0 26px}\n.collect a{display:grid;grid-template-columns:40px 110px 1fr 70px;gap:12px;align-items:center;text-decoration:none;color:var(--ink)}\n.collect img,.collect .blank{width:40px;height:40px;border-radius:50%;object-fit:cover;object-position:top;border:2px solid var(--brass)}\n.collect b{font:600 18px var(--cond)}\n.collect .num{font:600 17px var(--cond);text-align:end}\n.stack{display:flex;height:14px;border-radius:7px;overflow:hidden;background:rgba(94,79,59,.15)}\n.stack i{display:block;height:100%}\n.collect a:hover b{text-decoration:underline}\n.scroll-x{overflow-x:auto}\n\n/* ---------- weekly ---------- */\n.strip{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;margin:0 0 26px}\n.strip .stat{background:var(--paper-hi);border:1px solid var(--line)}\n.strip .stat small{color:var(--ink-3)} .strip .stat b{color:var(--ink)}\n.delta{font:600 14px var(--cond);margin-inline-start:6px}\n.delta.up{color:var(--win)} .delta.down{color:var(--loss)}\n.awards{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}\n.award{display:grid;grid-template-columns:58px minmax(0,1fr);gap:14px;align-items:start;padding:14px;border-radius:9px;background:var(--paper-hi);border:1px solid var(--line)}\n.cluster{position:relative;width:58px;height:58px}\n.cluster img,.cluster .blank{position:absolute;border-radius:50%;object-fit:cover;object-position:top;border:2px solid var(--paper-hi);background:var(--paper-lo)}\n.cluster.n1 img,.cluster.n1 .blank{inset:0;width:58px;height:58px}\n.cluster.n2 img{width:40px;height:40px}\n.cluster.n2 img:nth-child(1){inset-inline-start:0;top:0}.cluster.n2 img:nth-child(2){inset-inline-end:0;bottom:0}\n.cluster.n3 img,.cluster.n4 img{width:30px;height:30px}\n.cluster.n3 img:nth-child(1),.cluster.n4 img:nth-child(1){inset-inline-start:0;top:0}\n.cluster.n3 img:nth-child(2),.cluster.n4 img:nth-child(2){inset-inline-end:0;top:0}\n.cluster.n3 img:nth-child(3){inset-inline-start:14px;bottom:0}\n.cluster.n4 img:nth-child(3){inset-inline-start:0;bottom:0}.cluster.n4 img:nth-child(4){inset-inline-end:0;bottom:0}\n.award small{display:block;font:600 15px/1.25 var(--cond);color:var(--gold-dk)}\n.award b{display:block;font:400 21px/1.35 var(--display);margin:3px 0 4px;overflow-wrap:anywhere}\n.award .big{font:600 22px/1.25 var(--cond);font-variant-numeric:tabular-nums}\n.award .detail{font:500 14px/1.35 var(--cond);color:var(--ink-3)}\n.award.shame small{color:var(--loss)}\n.award.crown{grid-column:1/-1;grid-template-columns:96px minmax(0,1fr);align-items:center;background:var(--leather);color:var(--paper);border-color:var(--gold);position:relative;overflow:hidden}\n.award.crown::after{content:\"\";position:absolute;inset:5px;border:1px solid rgba(217,184,102,.4);border-radius:6px;pointer-events:none}\n.award.crown .cluster{width:96px;height:96px}\n.award.crown .cluster.n1 img{width:96px;height:96px;border:3px solid var(--gold)}\n.award.crown small{color:var(--gold)} .award.crown b{font-size:34px;color:var(--paper-hi)} .award.crown .detail{color:var(--paper-lo)}\n.sqtable{width:100%;border-collapse:collapse;font-family:var(--cond)}\n.sqtable th{font:600 14px var(--cond);color:var(--ink-3);text-align:end;padding:6px 8px;border-bottom:2px solid var(--ink-2)}\n.sqtable th:first-child,.sqtable td:first-child{text-align:start}\n.sqtable td{font:600 17px var(--cond);text-align:end;padding:8px;border-bottom:1px solid var(--line);font-variant-numeric:tabular-nums;white-space:nowrap}\n.sqtable td:first-child a{display:flex;align-items:center;gap:10px;text-decoration:none}\n.sqtable td:first-child img{width:34px;height:34px;border-radius:50%;object-fit:cover;object-position:top}\n.minis{display:inline-flex;gap:3px;vertical-align:middle}\n.minis img{width:26px;height:26px;border-radius:4px;object-fit:cover;object-position:top}\n\n/* ---------- match ---------- */\n.back{display:inline-flex;font:600 16px var(--cond);color:var(--ink-3);text-decoration:none;margin-bottom:10px}\n.back:hover{color:var(--ink);text-decoration:underline}\n.focus{display:flex;gap:14px;align-items:center;flex-wrap:wrap;background:var(--leather);color:var(--paper-hi);border-radius:10px;padding:12px 16px;margin:0 0 18px}\n.focus img{width:54px;height:54px;border-radius:8px;object-fit:cover;object-position:top;border:2px solid var(--gold)}\n.focus b{font:400 24px/1.2 var(--display)}\n.focus span{font:500 16px var(--cond);color:var(--paper-lo)}\n.focus .grade{border-color:var(--leather);box-shadow:0 0 0 1.5px var(--brass-lt)}\n.focus .score{margin-inline-start:auto;font:600 26px var(--cond);color:var(--paper-hi);display:flex;gap:8px;align-items:center}\n.sides{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:0 0 18px}\n.side{border-radius:9px;padding:12px 16px;background:var(--paper-hi);border:1px solid var(--line);border-top:5px solid var(--team)}\n.side h3{font:400 22px var(--display);display:flex;justify-content:space-between;gap:8px;align-items:baseline}\n.side .row{gap:18px;margin-top:6px;font:600 17px var(--cond);color:var(--ink-2)}\n.side .row small{display:block;font:500 13px var(--cond);color:var(--ink-3)}\n.chart{background:var(--paper-hi);border:1px solid var(--line);border-radius:9px;padding:10px 12px 6px;margin-bottom:22px}\n.chart svg{display:block;width:100%;height:auto;direction:ltr}\n.chart .lbl{font:600 14px var(--cond);display:flex;justify-content:space-between;gap:10px;color:var(--ink-3)}\n.sb{width:100%;border-collapse:separate;border-spacing:0 5px;font-family:var(--cond)}\n.sb th{font:600 14px var(--cond);color:var(--ink-3);text-align:end;padding:0 8px;white-space:nowrap}\n.sb th:nth-child(-n+2){text-align:start}\n.sb td{background:var(--paper-hi);padding:7px 8px;text-align:end;font:600 17px var(--cond);font-variant-numeric:tabular-nums;white-space:nowrap;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}\n.sb td:first-child{border-inline-start:5px solid var(--lane,#9C8763);border-start-start-radius:8px;border-end-start-radius:8px;text-align:center;color:var(--ink-3);width:40px}\n.sb td:last-child{border-inline-end:1px solid var(--line);border-start-end-radius:8px;border-end-end-radius:8px}\n.sb td:nth-child(2){text-align:start}\n.sb tr.squad td{background:#FFF6DF}\n.sb tr.squad td:nth-child(2) b{color:#7A4E0E}\n.sb tr.me td{background:#F6E2B3;border-color:var(--gold)}\n.sb .who{display:flex;gap:10px;align-items:center}\n.sb .who img,.sb .who .blank{width:40px;height:40px;border-radius:6px;object-fit:cover;object-position:top;background:var(--paper-lo);flex:none}\n.sb .who b{display:block;font:600 17px/1.2 var(--cond)}\n.sb .who span{display:block;font:500 13px/1.25 var(--cond);color:var(--ink-3)}\n.sb .who .tag{display:inline-block}\n.sb .rt{justify-content:flex-end}\n.sb .rt .grade{width:28px;height:28px;font-size:12px}\n.build{display:grid;grid-template-columns:repeat(6,22px);gap:2px;justify-content:end}\n.build img{width:22px;height:22px;border-radius:4px;background:var(--leather)}\n.build img.weapon{box-shadow:inset 0 -3px 0 #C97A2B}.build img.vitality{box-shadow:inset 0 -3px 0 #3D8B4F}.build img.spirit{box-shadow:inset 0 -3px 0 #8E5BC7}\n.tag{display:inline-block;font:700 11px/1 var(--cond);letter-spacing:.4px;padding:3px 5px;border-radius:3px;background:var(--gold);color:var(--ink);vertical-align:2px;margin-inline-start:4px}\n.team-h{display:flex;justify-content:space-between;align-items:baseline;margin:20px 0 4px}\n.team-h h3{font:400 22px var(--display)}\n.extra{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-top:22px}\n.extra .box{background:var(--paper-hi);border:1px solid var(--line);border-radius:9px;padding:12px 16px;font:500 16px/1.55 var(--cond)}\n.extra h3{margin-bottom:6px}\n\n/* ---------- boards ---------- */\n.boards{display:grid;grid-template-columns:230px minmax(0,1fr);gap:28px;align-items:start}\n.board-list{position:sticky;top:16px;display:flex;flex-direction:column;gap:2px}\n.board-list h4{margin:14px 12px 4px;font:600 14px var(--cond);color:var(--ink-3)}\n.board-list h4:first-child{margin-top:0}\n.board-list a{text-decoration:none;font:600 17px var(--cond);padding:7px 12px;border-radius:7px;color:var(--ink-2)}\n.board-list a:hover{background:var(--paper-lo)}\n.board-list a[aria-current=\"page\"]{background:var(--leather);color:var(--paper-hi)}\n.lbd{display:flex;flex-direction:column;gap:10px}\n.lb-row{display:grid;grid-template-columns:44px 56px minmax(0,1fr) auto;grid-template-areas:\"place face who value\" \"place face chips value\";column-gap:14px;row-gap:6px;align-items:center;\n  background:var(--paper-hi);border:1px solid var(--line);border-radius:10px;padding:12px 16px;text-decoration:none;color:var(--ink)}\n.lb-row.top{border-color:var(--brass);box-shadow:inset 0 0 0 3px var(--paper-hi),inset 0 0 0 4px rgba(212,166,42,.35)}\n.lb-row.empty{opacity:.6}\na.lb-row:hover{background:#FFF8E8}\n.lb-place{grid-area:place;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;font:400 19px/1 var(--display);color:var(--ink-3);border:1.5px solid var(--line)}\n.lb-row.p1 .lb-place,.pair.p1 .lb-place{background:radial-gradient(circle at 35% 30%,#FFE7A0,#D4A62A 60%,#8A5A12);color:#2A1505;border:0}\n.lb-row.p2 .lb-place,.pair.p2 .lb-place{background:radial-gradient(circle at 35% 30%,#F4F7FA,#A9B3BE 60%,#4D5865);color:#1C2229;border:0}\n.lb-row.p3 .lb-place,.pair.p3 .lb-place{background:radial-gradient(circle at 35% 30%,#F6D2AD,#B8733A 60%,#5E3415);color:#2A1505;border:0}\n.lb-face{grid-area:face;position:relative;width:56px;height:56px}\n.lb-face>img,.lb-face>.blank{width:56px;height:56px;border-radius:50%;object-fit:cover;object-position:top;border:2px solid var(--brass);background:var(--paper-lo)}\n.lb-face .hero{position:absolute;inset-inline-end:-6px;bottom:-4px;width:26px;height:26px;border-radius:6px;border:2px solid var(--paper-hi);object-fit:cover;object-position:top}\n.lb-who{grid-area:who;min-width:0}\n.lb-who b{display:block;font:400 22px/1.2 var(--display);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.lb-who span{display:block;font:500 14px/1.3 var(--cond);color:var(--ink-3)}\n.lb-chips{grid-area:chips;display:flex;flex-wrap:wrap;gap:6px}\n.lb-chips .chip{background:transparent;border:1px solid var(--line);font-weight:500}\n.lb-chips .chip b{font-weight:700;color:var(--ink)}\n.lb-value{grid-area:value;text-align:end;min-width:120px}\n.lb-value small{display:block;font:500 13px var(--cond);color:var(--ink-3)}\n.lb-value b{display:flex;gap:8px;align-items:center;justify-content:flex-end;font:600 32px/1.1 var(--cond);font-variant-numeric:tabular-nums}\n.lb-value b.text{font:400 23px/1.2 var(--display)}\n.lb-value b img{width:40px;height:40px;object-fit:contain}\n.lb-value b.win{color:var(--win)} .lb-value b.loss{color:var(--loss)}\n.lb-value .bar{width:140px;margin-inline-start:auto;margin-top:8px}\n.tiers-mini{display:flex;gap:6px}\n.tiers-mini span{display:inline-flex;gap:4px;align-items:center;font:600 14px var(--cond)}\n.pair{display:grid;grid-template-columns:44px auto minmax(0,1fr) auto;gap:14px;align-items:center;background:var(--paper-hi);border:1px solid var(--line);border-radius:10px;padding:10px 16px}\n.pair .faces img,.pair .faces .blank{width:44px;height:44px;border-radius:50%}\n.pair .info b{display:block;font:600 18px/1.25 var(--cond)}\n.pair .info span{display:block;font:500 14px var(--cond);color:var(--ink-3)}\n.pair .faces{display:flex}\n.pair .lb-place{grid-area:auto}\n.pair .pct{text-align:end;font:600 26px/1.1 var(--cond)}\n.pair .pct small{display:block;font:500 13px var(--cond);color:var(--ink-3)}\n\n/* ---------- pictures ---------- */\n.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}\n.shot{margin:0}\n.shot button{display:block;width:100%;padding:0;border:0;background:var(--leather);border-radius:8px;overflow:hidden;cursor:zoom-in;position:relative;aspect-ratio:2/1}\n.shot button img{width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .35s}\n.shot button img.ready{opacity:1}\n.shot figcaption{display:flex;justify-content:space-between;gap:10px;font:600 16px var(--cond);margin-top:7px}\n.shot figcaption a{font-weight:500;color:var(--ink-3)}\n.drawing{position:absolute;inset:0;display:grid;place-items:center;text-align:center;font:500 16px var(--cond);color:var(--paper-lo);padding:20px}\n.ready+.drawing,.drawing.gone{display:none}\n\n/* ---------- loading / empty / error ---------- */\n.skel{background:linear-gradient(90deg,rgba(156,135,99,.18) 25%,rgba(156,135,99,.32) 50%,rgba(156,135,99,.18) 75%);background-size:300% 100%;animation:shimmer 1.3s linear infinite;border-radius:8px}\n@keyframes shimmer{from{background-position:100% 0}to{background-position:0 0}}\n@media (prefers-reduced-motion:reduce){.skel{animation:none}.status i.live{animation:none}}\n.note{border-inline-start:5px solid var(--brass);background:var(--paper-hi);padding:14px 16px;border-radius:8px;border-start-start-radius:0;border-end-start-radius:0;font:500 16px/1.5 var(--body);color:var(--ink-2)}\n.note.bad{border-inline-start-color:var(--loss)}\n.note .btn{margin-top:10px}\n\n/* ---------- lightbox ---------- */\ndialog.lb{border:0;padding:0;background:transparent;max-width:min(96vw,1700px);width:100%;color:var(--paper)}\ndialog.lb::backdrop{background:rgba(14,9,6,.88)}\n.lb-img{position:relative;background:var(--leather);border-radius:8px;overflow:hidden;min-height:200px}\n.lb-img img{width:100%;height:auto;max-height:84vh;object-fit:contain;opacity:0;transition:opacity .3s}\n.lb-img img.ready{opacity:1}\n.lb-bar{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 2px 0;font:600 17px var(--cond)}\n.lb-bar .row a{color:var(--brass-lt)}\n.lb-close{border:1.5px solid var(--brass-lt);background:transparent;border-radius:7px;padding:6px 14px;cursor:pointer;font:600 16px var(--cond);color:var(--paper-hi)}\n\nfooter{padding:26px 0 40px;font:500 15px var(--cond);color:var(--paper-lo);display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}\nfooter a{color:var(--brass-lt)}\n\n/* ---------- small screens ---------- */\n@media (max-width:1000px){\n  .roster{grid-template-columns:repeat(5,minmax(150px,1fr));overflow-x:auto;padding-bottom:8px;scroll-snap-type:x mandatory}\n  .roster .op{scroll-snap-align:start}\n  .split{grid-template-columns:1fr}\n  .strip{grid-template-columns:repeat(3,minmax(0,1fr))}\n  .boards{grid-template-columns:1fr}\n  .board-list{position:static;flex-direction:row;overflow-x:auto;scrollbar-width:none;gap:6px;padding-bottom:4px}\n  .board-list h4{display:none}\n  .board-list a{flex:none;background:var(--paper-lo)}\n}\n@media (max-width:720px){\n  .wrap{padding:0 12px}\n  .sheet{padding:24px 16px 32px;border-radius:8px;border-start-start-radius:0;background-size:34px 34px,34px 34px,34px 34px,34px 34px,auto,auto;background-position:8px 8px,calc(100% - 8px) 8px,8px calc(100% - 8px),calc(100% - 8px) calc(100% - 8px),0 0,0 0;box-shadow:inset 0 0 0 6px var(--paper),inset 0 0 0 7px rgba(176,138,62,.55),0 18px 50px rgba(0,0,0,.5)}\n  .mast{padding:16px 0 12px;gap:12px;flex-wrap:wrap}\n  .seal{width:46px;height:46px}\n  .mast-name b{font-size:25px}\n  .mast-name span{display:none}\n  .mast-side{flex-direction:row;align-items:center;flex-basis:100%;justify-content:space-between;margin-inline-start:0}\n  .status{font-size:14px;text-align:start}\n  .tabs a{font-size:16px;padding:9px 14px 8px}\n  .roster{grid-template-columns:repeat(5,minmax(140px,1fr));gap:12px}\n  .file{grid-template-columns:1fr;gap:16px}\n  .file > .frame{max-width:130px}\n  .game{grid-template-columns:6px auto 1fr;padding-inline-end:12px}\n  .game .g-side{grid-column:2/-1;flex-direction:row;justify-content:space-between;width:100%}\n  .hist thead{display:none}\n  .hist,.hist tbody{display:block}\n  .hist tr{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:8px 14px;background:var(--paper-hi);border:1px solid var(--line);border-inline-start:6px solid var(--split);border-radius:8px;padding:10px 12px;margin-bottom:8px}\n  .hist tr.win{border-inline-start-color:var(--win)} .hist tr.loss{border-inline-start-color:var(--loss)}\n  .hist td{display:block;background:none!important;border:0!important;padding:0;border-radius:0!important}\n  .hist td:first-child{display:none}\n  .hist td.c-hero{grid-column:1/-1}\n  .hist td.c-souls{display:none}\n  .hist .rt{justify-content:flex-end}\n  .strip{grid-template-columns:repeat(2,minmax(0,1fr))}\n  .shots{grid-template-columns:1fr}\n  .sqtable .hide-s{display:none}\n  .tiers{grid-template-columns:repeat(2,minmax(0,1fr))}\n  .medals{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}\n  .medal{grid-template-columns:1fr;padding:10px}\n  .medal .disc{display:none}\n  .medal b{font-size:17px}\n  .medal .how{font-size:14px}\n  .holders{gap:4px}\n  .holder img,.holder .blank{width:24px;height:24px}\n  .holder i{font-size:10px;inset-inline-end:-6px}\n  .collect a{grid-template-columns:34px 76px 1fr 56px;gap:8px}\n  .collect img{width:34px;height:34px}\n  .sides{grid-template-columns:1fr}\n  .sb .hide-s{display:none}\n  .sb td{font-size:16px;padding:6px}\n  .sb .who img{width:34px;height:34px}\n  .sb td:nth-child(2){white-space:normal}\n  .sb .who span{font-size:12px}\n  .chart svg{height:130px}\n  .chart svg text{display:none}\n  .lb-row{grid-template-columns:34px 46px minmax(0,1fr);grid-template-areas:\"place face who\" \"value value value\" \"chips chips chips\";padding:10px 12px;column-gap:10px;row-gap:8px}\n  .lb-value{display:flex;align-items:center;gap:10px;text-align:start;border-top:1px dashed var(--line);padding-top:8px}\n  .lb-value small{order:0}\n  .lb-value b{order:1;justify-content:flex-start}\n  .lb-value .bar{order:2;flex:1;margin:0}\n  .lb-place{width:32px;height:32px;font-size:16px}\n  .lb-face,.lb-face>img,.lb-face>.blank{width:46px;height:46px}\n  .lb-who b{font-size:19px}\n  .lb-value{min-width:0}\n  .lb-value b{font-size:24px}\n  .lb-value b.text{font-size:18px}\n\n  .pair{grid-template-columns:auto minmax(0,1fr) auto;padding:10px 12px}\n  .pair .lb-place{display:none}\n}\n</style>\n</head>\n<body>\n<div class=\"wrap\">\n  <header class=\"mast\">\n    <svg class=\"seal\" viewBox=\"0 0 64 64\" aria-hidden=\"true\">\n      <defs><linearGradient id=\"sg\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop offset=\"0\" stop-color=\"#FFE7A0\"/><stop offset=\".5\" stop-color=\"#B08A3E\"/><stop offset=\"1\" stop-color=\"#7E5F25\"/></linearGradient></defs>\n      <polygon points=\"20,2 44,2 62,20 62,44 44,62 20,62 2,44 2,20\" fill=\"#2A1C13\" stroke=\"url(#sg)\" stroke-width=\"3\"/>\n      <polygon points=\"22,8 42,8 56,22 56,42 42,56 22,56 8,42 8,22\" fill=\"none\" stroke=\"#B08A3E\" stroke-width=\"1.2\"/>\n      <g stroke=\"#D9B866\" stroke-width=\"1\" opacity=\".45\">\n        <line x1=\"32\" y1=\"10\" x2=\"32\" y2=\"17\"/><line x1=\"32\" y1=\"47\" x2=\"32\" y2=\"54\"/><line x1=\"10\" y1=\"32\" x2=\"17\" y2=\"32\"/><line x1=\"47\" y1=\"32\" x2=\"54\" y2=\"32\"/>\n        <line x1=\"17\" y1=\"17\" x2=\"21\" y2=\"21\"/><line x1=\"47\" y1=\"17\" x2=\"43\" y2=\"21\"/><line x1=\"17\" y1=\"47\" x2=\"21\" y2=\"43\"/><line x1=\"47\" y1=\"47\" x2=\"43\" y2=\"43\"/>\n      </g>\n      <text x=\"32\" y=\"40\" text-anchor=\"middle\" font-family=\"Limelight, Georgia, serif\" font-size=\"21\" fill=\"#F3EAD6\">FI</text>\n    </svg>\n    <div class=\"mast-name\"><b>Fairfax Industries</b><span data-t=\"Squad ledger for five operatives\">Squad ledger for five operatives</span></div>\n    <div class=\"mast-side\">\n      <div class=\"status\" id=\"status\" aria-live=\"polite\"><i></i><span data-t=\"Opening the ledger…\">Opening the ledger…</span></div>\n      <div class=\"lang\" role=\"group\" aria-label=\"Language\"><button type=\"button\" data-lang=\"en\" aria-pressed=\"true\">English</button><button type=\"button\" data-lang=\"ar\" aria-pressed=\"false\" lang=\"ar\">العربية</button></div>\n    </div>\n  </header>\n  <nav class=\"tabs\" aria-label=\"Sections\">\n    <a href=\"/\" data-tab=\"home\" data-t=\"Squad\">Squad</a>\n    <a href=\"/games\" data-tab=\"games\" data-t=\"Squad games\">Squad games</a>\n    <a href=\"/medals\" data-tab=\"medals\" data-t=\"Medals\">Medals</a>\n    <a href=\"/weekly\" data-tab=\"weekly\" data-t=\"Weekly\">Weekly</a>\n    <a href=\"/boards\" data-tab=\"boards\" data-t=\"Boards\">Boards</a>\n  </nav>\n  <main class=\"sheet\" id=\"view\" tabindex=\"-1\"></main>\n  <footer>\n    <span id=\"foot-src\">Match data from <a href=\"https://deadlock-api.com\" rel=\"noopener\">deadlock-api.com</a>. Ratings and medals are worked out by this ledger.</span>\n    <span>Build __VERSION__</span>\n  </footer>\n</div>\n\n<dialog class=\"lb\" id=\"lb\" aria-label=\"Picture\">\n  <div class=\"lb-img\"><img id=\"lb-img\" alt=\"\"><div class=\"drawing\" id=\"lb-wait\"></div></div>\n  <div class=\"lb-bar\"><span id=\"lb-cap\"></span><span class=\"row\"><a id=\"lb-open\" target=\"_blank\" rel=\"noopener\" data-t=\"Open full size\">Open full size</a><button class=\"lb-close\" id=\"lb-close\" type=\"button\" data-t=\"Close\">Close</button></span></div>\n</dialog>\n\n<script>\n(() => {\n\"use strict\";\n// ---------- Arabic ----------\n// UI text is written in English and looked up here. Anything missing simply stays in English.\nconst AR = {\n  \"Squad ledger for five operatives\": \"سجلّ الفرقة لخمسة عملاء\",\n  \"Opening the ledger…\": \"جارٍ فتح السجل…\",\n  \"Squad\": \"الفرقة\", \"Squad games\": \"مباريات الفرقة\", \"Medals\": \"الأوسمة\", \"Weekly\": \"الأسبوعية\", \"Boards\": \"لوحات الترتيب\",\n  \"Open full size\": \"افتح بالحجم الكامل\", \"Close\": \"إغلاق\",\n  \"Newest squad game {t}\": \"آخر مباراة للفرقة {t}\", \"No squad games found yet\": \"لا توجد مباريات للفرقة بعد\",\n  \"That didn't load.\": \"لم يتم التحميل.\", \"Try again\": \"حاول مرة أخرى\",\n  \"The ledger couldn't be reached. Check your connection and try again.\": \"تعذّر الوصول إلى السجل. تحقق من اتصالك وحاول مرة أخرى.\",\n  \"Drawing the picture… the first open can take a few seconds.\": \"جارٍ رسم الصورة… أول فتح قد يستغرق بضع ثوانٍ.\",\n  \"This picture didn't load. Use “Open full size” to try it directly.\": \"لم تُحمَّل الصورة. استخدم «افتح بالحجم الكامل» لتجربتها مباشرة.\",\n  \"Drawing…\": \"جارٍ الرسم…\", \"Link\": \"الرابط\",\n  // home\n  \"The operatives\": \"العملاء\",\n  \"Ranked by their current standing. Pick someone to open their file: match history, medals and their week.\": \"مرتّبون حسب رتبهم الحالية. اختر أحدهم لفتح ملفه: سجل المباريات والأوسمة وأسبوعه.\",\n  \"Unranked\": \"بلا رتبة\", \"{n} pts\": \"{n} نقطة\", \"No recent squad game\": \"لا توجد مباراة حديثة\",\n  \"Latest squad games\": \"آخر مباريات الفرقة\", \"All {n} games\": \"كل المباريات ({n})\",\n  \"No squad games in the ledger yet. New games appear here within about ten minutes of ending.\": \"لا توجد مباريات في السجل بعد. تظهر المباريات الجديدة هنا خلال عشر دقائق تقريبًا من انتهائها.\",\n  \"This week so far\": \"هذا الأسبوع حتى الآن\", \"Games\": \"المباريات\", \"Record\": \"النتيجة\", \"Win rate\": \"نسبة الفوز\", \"Hours played\": \"ساعات اللعب\",\n  \"The week's numbers aren't ready yet.\": \"أرقام الأسبوع ليست جاهزة بعد.\", \"Leading the week\": \"متصدّر الأسبوع\",\n  \"avg {r} over {n} games\": \"متوسط {r} في {n} مباراة\", \"Open the weekly report\": \"افتح التقرير الأسبوعي\",\n  \"Win\": \"فوز\", \"Loss\": \"خسارة\", \"W\": \"ف\", \"L\": \"خ\", \"VS\": \"ضد بعض\", \"Squad vs squad\": \"الفرقة ضد بعضها\", \"best {r}\": \"الأفضل {r}\",\n  \"Open the scoreboard: {who}, {res}\": \"افتح لوحة النتائج: {who}، {res}\",\n  // games\n  \"Every recent game with at least one of the five in it, newest first. Open one for its full scoreboard.\": \"كل مباراة حديثة شارك فيها أحد الخمسة، الأحدث أولًا. افتح أي مباراة لترى لوحة نتائجها كاملة.\",\n  \"No squad games in the ledger yet.\": \"لا توجد مباريات في السجل بعد.\",\n  \"The last {n} squad games are kept here. For older games, open a player's match history.\": \"يُحفظ هنا آخر {n} مباراة للفرقة. للمباريات الأقدم افتح سجل مباريات اللاعب.\",\n  // match\n  \"Scoreboard\": \"لوحة النتائج\", \"Back\": \"رجوع\", \"Back to {name}'s history\": \"العودة إلى سجل {name}\", \"Back to squad games\": \"العودة إلى مباريات الفرقة\",\n  \"{team} won\": \"فاز {team}\", \"Match\": \"مباراة\", \"match {id}\": \"مباراة {id}\", \"Discord picture\": \"صورة ديسكورد\",\n  \"#{p} of 12\": \"المركز {p} من 12\", \"{n} souls\": \"{n} روح\", \"Kills\": \"القتلات\", \"Souls\": \"الأرواح\", \"Objectives taken\": \"الأهداف المدمّرة\",\n  \"Won\": \"فاز\", \"Lost\": \"خسر\", \"{team} ahead\": \"{team} متقدّم\", \"Soul lead over the game · biggest {x}\": \"فارق الأرواح خلال المباراة · الأكبر {x}\",\n  \"Player\": \"اللاعب\", \"Damage\": \"الضرر\", \"Objectives\": \"الأهداف\", \"Healing\": \"العلاج\", \"Last hits\": \"الضربات الأخيرة\", \"Rating\": \"التقييم\", \"Build\": \"العتاد\",\n  \"Place out of 12 by rating\": \"المركز من 12 حسب التقييم\", \"Valve's MVP for this match\": \"أفضل لاعب في المباراة حسب Valve\", \"Valve's key player\": \"لاعب مؤثّر حسب Valve\",\n  \"{lane} lane\": \"المسار {lane}\", \"level {n}\": \"المستوى {n}\", \"bought {t}\": \"اشتُري عند {t}\",\n  \"Rating compares each player to this lobby (0–100). The coloured edge on each row is their lane. Gold rows are the squad.\": \"التقييم يقارن كل لاعب ببقية لاعبي المباراة (0–100). الحافة الملوّنة في كل صف هي مسار اللاعب، والصفوف الذهبية للفرقة.\",\n  \"Lanes at 10:00\": \"المسارات عند الدقيقة 10\", \"{lane}: {team} by {x} souls\": \"{lane}: {team} بفارق {x} روح\", \"{lane}: even\": \"{lane}: متعادل\",\n  \"Medals earned\": \"الأوسمة المكتسبة\", \"Match {id} for Discord\": \"المباراة {id} لديسكورد\",\n  \"This match's full report isn't ready yet. Deadlock's servers usually finish it within a few minutes of the game ending.\": \"التقرير الكامل لهذه المباراة لم يجهز بعد. خوادم Deadlock تنهيه عادةً خلال دقائق من نهاية المباراة.\",\n  // player\n  \"No file for “{name}”\": \"لا يوجد ملف باسم “{name}”\", \"That name isn't in the squad. Pick one of the five:\": \"هذا الاسم ليس في الفرقة. اختر واحدًا من الخمسة:\",\n  \"Operative file · plays {hero}\": \"ملف العميل · يلعب {hero}\", \"Season peak {x}\": \"أعلى رتبة هذا الموسم {x}\", \"{n} wins in a row\": \"{n} انتصارات متتالية\",\n  \"Legendary\": \"أسطوري\", \"This week\": \"هذا الأسبوع\", \"Week avg rating\": \"متوسط تقييم الأسبوع\", \"Last squad game\": \"آخر مباراة للفرقة\",\n  \"Match history\": \"سجل المباريات\", \"Their week\": \"أسبوعه\", \"Pictures\": \"الصور\",\n  \"Game\": \"المباراة\", \"Hero\": \"البطل\", \"Souls · time\": \"الأرواح · المدة\", \"Result\": \"النتيجة\", \"not rated\": \"غير مقيّم\",\n  \"First\": \"الأولى\", \"Newer\": \"الأحدث\", \"Older\": \"الأقدم\", \"Last\": \"الأخيرة\", \"First page\": \"الصفحة الأولى\", \"Last page\": \"الصفحة الأخيرة\",\n  \"Page {p} of {n}\": \"صفحة {p} من {n}\", \"Page number\": \"رقم الصفحة\", \"Go\": \"اذهب\",\n  \"{n} games on record. Pick a game to open its scoreboard.\": \"{n} مباراة مسجّلة. اختر مباراة لفتح لوحة نتائجها.\",\n  \"No games on record for {name} yet.\": \"لا توجد مباريات مسجّلة لـ{name} بعد.\",\n  // medals\n  \"Who in the squad holds each medal. Lit faces have it; the small number is how many times.\": \"من يملك كل وسام في الفرقة. الوجوه المضيئة تملكه، والرقم الصغير عدد المرات.\",\n  \"Rare\": \"نادر\", \"Uncommon\": \"غير شائع\", \"Common\": \"شائع\",\n  \"{a} of {b} claimed\": \"{a} من {b} محقّقة\", \"{a} of {b} unlocked\": \"{a} من {b} مفتوحة\",\n  \"All\": \"الكل\", \"Claimed\": \"محقّقة\", \"Nobody has it\": \"لم يحقّقه أحد\", \"Unlocked\": \"مفتوحة\", \"Still to get\": \"لم تُفتح بعد\",\n  \"Closest: {name} · {best} of {goal}\": \"الأقرب: {name} · {best} من {goal}\", \"Nobody has come close yet.\": \"لم يقترب أحد بعد.\",\n  \"Nothing to show with this filter.\": \"لا شيء لعرضه بهذا الفلتر.\", \"First on {d}\": \"أول مرة {d}\", \"Only one in the squad\": \"الوحيد في الفرقة\",\n  \"{n} of 5 have it\": \"{n} من 5 يملكونه\", \"Best so far {a} of {b}\": \"أفضل نتيجة {a} من {b}\", \"{n} of the squad has it\": \"{n} من الفرقة يملكه\",\n  \"{n} of the squad have it\": \"{n} من الفرقة يملكونه\", \"Nobody has it yet\": \"لا أحد يملكه بعد\", \"{n}% of the way\": \"{n}٪ من الطريق\",\n  \"{name}: earned {n}×\": \"{name}: حقّقه {n} مرة\", \"{name}: best {a} of {b}\": \"{name}: أفضل نتيجة {a} من {b}\", \"{name}: not yet\": \"{name}: ليس بعد\",\n  \"{n} of {m} medals\": \"{n} من {m} وسامًا\", \"Medals collected\": \"الأوسمة المجموعة\", \"Medal tier\": \"فئة الوسام\", \"Show\": \"عرض\",\n  // week\n  \"Last week\": \"الأسبوع الماضي\", \"Avg rating\": \"متوسط التقييم\", \"Kills / deaths / assists\": \"قتل / موت / مساعدة\", \"Hours\": \"الساعات\",\n  \"Rank points\": \"نقاط الرتبة\", \"Valve MVPs\": \"أفضل لاعب من Valve\", \"Awards this week\": \"جوائز هذا الأسبوع\", \"Week picture for Discord\": \"صورة الأسبوع لديسكورد\",\n  \"{name} hasn't played a game since Friday.\": \"{name} لم يلعب أي مباراة منذ الجمعة.\", \"{name} didn't play a game that week.\": \"{name} لم يلعب أي مباراة في ذلك الأسبوع.\",\n  \"{name}'s week\": \"أسبوع {name}\",\n  // pictures\n  \"The pictures the Discord bot posts. Use “Link” to copy one into a message.\": \"الصور التي ينشرها بوت ديسكورد. استخدم «الرابط» لنسخ إحداها في رسالة.\",\n  \"{name}'s card\": \"بطاقة {name}\", \"Medal case: Legendary and Rare\": \"خزانة الأوسمة: الأسطورية والنادرة\", \"Medal case: Uncommon and Common\": \"خزانة الأوسمة: غير الشائعة والشائعة\",\n  \"Match history, page 1\": \"سجل المباريات، الصفحة 1\", \"Open {x}\": \"افتح {x}\",\n  // weekly\n  \"The Fairfax Weekly\": \"نشرة فيرفاكس الأسبوعية\", \"{period} · weeks run Friday to Friday\": \"{period} · الأسبوع من الجمعة إلى الجمعة\",\n  \"still filling in older games\": \"ما زال يُكمل المباريات الأقدم\", \"Which week\": \"أي أسبوع\", \"New medals\": \"أوسمة جديدة\",\n  \"Hall of Fame & Shame\": \"قاعة المجد والعار\", \"The squad this week\": \"الفرقة هذا الأسبوع\", \"KDA\": \"KDA\", \"Rank pts\": \"نقاط الرتبة\", \"Heroes\": \"الأبطال\",\n  \"Pictures for Discord\": \"صور لديسكورد\", \"The weekly report\": \"التقرير الأسبوعي\",\n  \"No squad games since Friday yet. The first game of the week will show up here.\": \"لا توجد مباريات منذ الجمعة. ستظهر هنا أول مباراة في الأسبوع.\",\n  \"No squad games were played that week.\": \"لم تُلعب أي مباراة للفرقة في ذلك الأسبوع.\",\n  // boards\n  \"The squad's leaderboards, with the numbers behind the bot's pictures.\": \"لوحات ترتيب الفرقة، بالأرقام نفسها التي تظهر في صور البوت.\",\n  \"Standings\": \"الترتيب\", \"Records\": \"الأرقام القياسية\", \"Together\": \"معًا\",\n  \"Picture for Discord\": \"صورة لديسكورد\", \"No numbers for this board yet. They fill in as games are played.\": \"لا توجد أرقام لهذه اللوحة بعد. تمتلئ مع لعب المباريات.\",\n  \"{w}–{l} together\": \"{w}–{l} معًا\", \"win rate\": \"نسبة الفوز\",\n  \"Sections\": \"الأقسام\", \"Language\": \"اللغة\", \"Picture\": \"صورة\"\n};\nconst AR_BOARD = {\n  squad: [\"الفرقة\", \"الرتبة ومتوسط التقييم والأوسمة وأفضل مباراة هذا الأسبوع\"],\n  rank: [\"ترتيب الرتب\", \"الرتبة الحالية هذا الموسم\"],\n  peak: [\"أعلى رتبة في الموسم\", \"أعلى رتبة وصل إليها كل لاعب هذا الموسم\"],\n  movement: [\"تحرّك الرتبة\", \"نقاط الرتبة المكتسبة أو المفقودة في آخر 7 أيام\"],\n  best_game: [\"أفضل مباراة على الإطلاق\", \"أعلى مباراة تقييمًا في السجل\"],\n  kill_record: [\"أكثر قتلات في مباراة\", \"أكبر عدد قتلات في مباراة واحدة\"],\n  assist_record: [\"أكثر مساعدات في مباراة\", \"أكبر عدد مساعدات في مباراة واحدة\"],\n  stats: [\"الأرقام مدى الحياة\", \"أرقام اللاعب كلها، مرتبة حسب أكثر قتلات في مباراة\"],\n  commends: [\"جوائز أفضل لاعب\", \"جوائز أفضل لاعب من Valve في نهاية المباريات، على الإطلاق\"],\n  weekly_stats: [\"آخر 7 أيام\", \"آخر سبعة أيام متتالية\"],\n  weekly_recap: [\"ملخّص الأسبوع\", \"من الجمعة الماضية إلى الجمعة\"],\n  squad_carry: [\"حامل الفرقة\", \"أفضل لاعب في انتصارات الفرقة هذا الأسبوع\"],\n  weekly_moments: [\"لحظات الأسبوع\", \"المباريات التي تستحق التذكّر منذ الجمعة\"],\n  lineup: [\"أفضل التشكيلات\", \"مجموعات من 3 أو أكثر لعبوا معًا، حسب نسبة الفوز\"],\n  synergy: [\"أفضل ثنائيات الأبطال\", \"اثنان منكم، كل واحد ببطل، حسب نسبة الفوز\"],\n  badges: [\"نقاط الأوسمة\", \"نقاط الأوسمة: أسطوري 50، نادر 15، غير شائع 5، شائع 1\"]\n};\nconst EN_BOARD = {\n  squad: [\"The squad\", \"Rank, average rating, medals and best game this week\"],\n  rank: [\"Rank standings\", \"Current rank this season\"],\n  peak: [\"Season peak\", \"Highest rank each player has reached this season\"],\n  movement: [\"Rank movement\", \"Rank points gained or lost in the last 7 days\"],\n  best_game: [\"Best game ever\", \"Highest-rated game on record\"],\n  kill_record: [\"Most kills in a game\", \"Most kills in a single game\"],\n  assist_record: [\"Most assists in a game\", \"Most assists in a single game\"],\n  stats: [\"Lifetime numbers\", \"All-time numbers, ranked by most kills in one game\"],\n  commends: [\"Valve MVP awards\", \"Valve's end-of-game MVP awards, all time\"],\n  weekly_stats: [\"Last 7 days\", \"Rolling last seven days\"],\n  weekly_recap: [\"Weekly recap\", \"Last Friday to Friday\"],\n  squad_carry: [\"Squad carry\", \"Best player in squad wins this week\"],\n  weekly_moments: [\"Weekly moments\", \"The games worth remembering since Friday\"],\n  lineup: [\"Best lineups\", \"Groups of 3 or more who queued together, by win rate\"],\n  synergy: [\"Best hero pairs\", \"Two of you, one hero each, by win rate\"],\n  badges: [\"Medal points\", \"Medal points: Legendary 50, Rare 15, Uncommon 5, Common 1\"]\n};\n// words that arrive from the worker inside data\nconst AR_DATA = {\n  \"Ranked\": \"مصنّفة\", \"Unranked\": \"غير مصنّفة\", \"Normal\": \"عادية\", \"Street Brawl\": \"عراك الشوارع\", \"Placement\": \"تحديد المستوى\", \"Bot Match\": \"ضد البوتات\", \"Private Lobby\": \"ردهة خاصة\",\n  \"The Hidden King\": \"الملك الخفي\", \"The Archmother\": \"الأم العليا\", \"Yellow\": \"الأصفر\", \"Blue\": \"الأزرق\", \"Green\": \"الأخضر\",\n  \"Victory\": \"فوز\", \"Defeat\": \"خسارة\", \"No data yet\": \"لا توجد بيانات بعد\",\n  // board labels\n  \"Current rank\": \"الرتبة الحالية\", \"Rank\": \"الرتبة\", \"Season peak\": \"أعلى رتبة\", \"Rank points\": \"نقاط الرتبة\", \"Win streak\": \"سلسلة الفوز\", \"To next\": \"للرتبة التالية\",\n  \"Peak\": \"الأعلى\", \"Reached\": \"تاريخ الوصول\", \"From\": \"من\", \"Now\": \"الآن\", \"Most kills, one game\": \"أكثر قتلات في مباراة\", \"MVP awards\": \"جوائز أفضل لاعب\",\n  \"Win rate\": \"نسبة الفوز\", \"KDA\": \"KDA\", \"Games\": \"المباريات\", \"Kills\": \"القتلات\", \"Top 3\": \"ضمن أفضل 3\", \"MVP rate\": \"نسبة أفضل لاعب\", \"Hero\": \"البطل\",\n  \"Result\": \"النتيجة\", \"Assists\": \"المساعدات\", \"Record\": \"النتيجة\", \"Damage\": \"الضرر\", \"Rank pts\": \"نقاط الرتبة\", \"Carries\": \"مرات الحمل\", \"Squad games\": \"مباريات الفرقة\",\n  \"Squad wins\": \"انتصارات الفرقة\", \"Medal points\": \"نقاط الأوسمة\", \"Best rating\": \"أفضل تقييم\", \"K/D/A\": \"K/D/A\", \"Average\": \"المتوسط\", \"Avg rating\": \"متوسط التقييم\",\n  \"Medals\": \"الأوسمة\", \"Week best\": \"أفضل مباراة بالأسبوع\",\n  // weekly moments\n  \"Bloodbath\": \"حمّام الدم\", \"Marathon\": \"الماراثون\", \"Speedrun\": \"الأسرع\", \"Power Duo\": \"الثنائي القوي\", \"One Trick\": \"بطل واحد\", \"Explorer\": \"المستكشف\",\n  \"Int of the week\": \"المُفرِّط في الأسبوع\", \"Coin Flip\": \"رمية العملة\", \"Stat Padder\": \"منفّخ الأرقام\",\n  // awards\n  \"Player of the Week\": \"لاعب الأسبوع\", \"Game of the Week\": \"مباراة الأسبوع\", \"The Climber\": \"المتسلّق\", \"On Fire\": \"مشتعل\", \"Dream Team\": \"الثنائي الحلم\",\n  \"Valve's Favourite\": \"مفضّل Valve\", \"Badge Hunter\": \"صائد الأوسمة\", \"Lifeguard\": \"المنقذ\", \"Demolition Crew\": \"فريق الهدم\", \"No Life\": \"بلا حياة\",\n  \"Respawn Enthusiast\": \"عاشق الإحياء\", \"Did Everything, Still Lost\": \"فعل كل شيء وخسر\", \"Throw of the Week\": \"تفريط الأسبوع\", \"Back From the Dead\": \"عائد من الموت\",\n  \"Rich & Useless\": \"غني بلا فائدة\", \"Night Owl\": \"بومة الليل\", \"Ice Cold\": \"بارد كالثلج\", \"Identity Crisis\": \"أزمة هوية\",\n  \"Street Brawl Addict\": \"مدمن عراك الشوارع\", \"The Passenger\": \"الراكب\"\n};\n// longer generated phrases from the worker: [pattern, Arabic]\nconst AR_RULES = [\n  [/^(.+) \\(solo\\)$/, \"$1 (منفرد)\"], [/ vs /g, \" ضد \"], [/ & /g, \" و \"], [/, /g, \"، \"],\n  [/^avg rating · (\\d+) games · (.+)$/, \"متوسط التقييم · $1 مباراة · $2\"], [/^rank points · (\\d+) ranked games$/, \"نقاط رتبة · $1 مباراة مصنّفة\"],\n  [/^wins in a row$/, \"انتصارات متتالية\"], [/^together · (\\d+)% wins$/, \"معًا · فوز بنسبة $1٪\"], [/^official MVPs · (\\d+) games$/, \"أفضل لاعب رسميًا · $1 مباراة\"],\n  [/^new badges unlocked$/, \"أوسمة جديدة\"], [/^healing done this week$/, \"علاج هذا الأسبوع\"], [/^objective damage$/, \"ضرر على الأهداف\"],\n  [/^in game · (\\d+) games$/, \"داخل اللعبة · $1 مباراة\"], [/^deaths · one every (\\d+) min$/, \"موت · مرة كل $1 دقيقة\"], [/^rating in a loss · (.+)$/, \"تقييم في خسارة · $1\"],\n  [/^soul lead · still lost$/, \"تقدّم بالأرواح · وخسروا\"], [/^souls behind · still won$/, \"متأخرون بالأرواح · وفازوا\"], [/^kills in a loss · (.+)$/, \"قتلات في خسارة · $1\"],\n  [/^souls in a loss · (.+)$/, \"أرواح في خسارة · $1\"], [/^started a game · (.+)$/, \"بدأ مباراة · $1\"], [/^longest game$/, \"أطول مباراة\"], [/^fastest win$/, \"أسرع فوز\"],\n  [/^losses in a row$/, \"خسائر متتالية\"], [/^games on (.+)$/, \"مباريات بـ$1\"], [/^different heroes$/, \"أبطال مختلفون\"], [/^Street Brawl games$/, \"مباريات عراك الشوارع\"],\n  [/^avg rating · (\\d+) wins anyway$/, \"متوسط التقييم · $1 انتصارات رغم ذلك\"], [/^avg rating$/, \"متوسط التقييم\"],\n  [/^most kills in one game · (.+)$/, \"أكثر قتلات في مباراة · $1\"], [/^longest game · (.+)$/, \"أطول مباراة · $1\"], [/^fastest win · (.+)$/, \"أسرع فوز · $1\"],\n  [/^most wins together$/, \"أكثر انتصارات معًا\"], [/^different heroes played$/, \"أبطال مختلفون لُعبوا\"], [/^worst KDA game · (.+)$/, \"أسوأ مباراة KDA · $1\"],\n  [/^kills swing game to game · (\\d+) games$/, \"تذبذب القتلات بين المباريات · $1 مباراة\"], [/^souls per kill$/, \"أرواح لكل قتلة\"],\n  [/^no games this week$/, \"لا مباريات هذا الأسبوع\"], [/^no wins this week$/, \"لا انتصارات هذا الأسبوع\"],\n  [/^main: (.+)$/, \"البطل الأساسي: $1\"], [/^no data yet$/, \"لا توجد بيانات بعد\"], [/^no games$/, \"لا مباريات\"], [/^not rated yet$/, \"لم يُقيَّم بعد\"],\n  [/^(\\d+) games · (.+) souls$/, \"$1 مباراة · $2 روح\"], [/^(\\d+) of (\\d+) medals$/, \"$1 من $2 وسامًا\"], [/^best this week: (.+)$/, \"الأفضل هذا الأسبوع: $1\"],\n  [/^(\\d)-stack$/, \"مجموعة من $1\"], [/^Rejuvenators: none$/, \"المُجدِّدات: لا شيء\"], [/^Rejuvenators: (.+)$/, \"المُجدِّدات: $1\"], [/^Soul Urn: (.+)$/, \"جرّة الأرواح: $1\"],\n  [/^Mid-Boss: (.+)$/, \"الزعيم الأوسط: $1\"], [/The Hidden King/g, \"الملك الخفي\"], [/The Archmother/g, \"الأم العليا\"]\n];\n// medal names and how to get them\nconst AR_MEDAL = {\n  bloodbath: [\"حمّام الدم\", \"40 قتلة أو أكثر\"], ace: [\"الآس\", \"6 قتلات خلال 20 ثانية\"], one_man_army: [\"جيش من رجل واحد\", \"60 قتلة ومساعدة أو أكثر\"],\n  whole_show: [\"العرض كله\", \"50 مساعدة أو أكثر\"], ghost: [\"الشبح\", \"فوز بدون موت مع 30 قتلة أو أكثر\"], wrecking_ball: [\"كرة الهدم\", \"150 ألف ضرر\"],\n  artillery: [\"المدفعية\", \"3 آلاف ضرر في الدقيقة\"], flawless_contract: [\"عقد بلا عيوب\", \"تقييم 99.5 أو أكثر\"], unpaid_overtime: [\"عمل إضافي بلا أجر\", \"تقييم 92 أو أكثر في خسارة\"],\n  demolition_man: [\"رجل الهدم\", \"45 ألف ضرر على الأهداف\"], whale: [\"الحوت\", \"100 ألف روح\"], the_mint: [\"دار السكّ\", \"ألفا روح في الدقيقة\"],\n  harvest_moon: [\"قمر الحصاد\", \"500 ضربة أخيرة\"], iron_curtain: [\"الستار الحديدي\", \"30 حرمانًا\"], lane_executioner: [\"جلّاد المسار\", \"تقدّم 10 آلاف روح في المسار عند الدقيقة 10\"],\n  saint: [\"القدّيس\", \"65 ألف علاج\"], immovable: [\"الثابت\", \"80 ألف ضرر مخفَّف\"], miracle: [\"المعجزة\", \"فوز بعد تأخر 60 ألف روح\"], endurance: [\"التحمّل\", \"فوز في مباراة 70 دقيقة أو أكثر\"],\n  rampage: [\"الهيجان\", \"30 قتلة أو أكثر\"], double_duty: [\"مهمة مزدوجة\", \"50 قتلة ومساعدة أو أكثر\"], chain_reaction: [\"تفاعل متسلسل\", \"5 قتلات خلال 20 ثانية\"],\n  untouchable: [\"لا يُمسّ\", \"فوز بدون موت مع 12 قتلة أو أكثر\"], surgeon: [\"الجرّاح\", \"20 قتلة أو أكثر مع موتتين أو أقل\"], heavy_hitter: [\"الضارب الثقيل\", \"110 آلاف ضرر\"],\n  firing_line: [\"خط النار\", \"2.5 ألف ضرر في الدقيقة\"], spotless_ledger: [\"سجل نظيف\", \"تقييم 96.6 أو أكثر\"], lone_wolf: [\"الذئب الوحيد\", \"المركز الأول من 12 في خسارة\"],\n  everywhere_at_once: [\"في كل مكان\", \"مشاركة في 90٪ أو أكثر من قتلات الفريق\"], siege_engine: [\"آلة الحصار\", \"30 ألف ضرر على الأهداف\"], monopoly: [\"الاحتكار\", \"كل المُجدِّدات و4 زعماء أو أكثر\"],\n  tycoon: [\"قطب المال\", \"85 ألف روح\"], harvester: [\"الحاصد\", \"400 ضربة أخيرة\"], all_in: [\"كل شيء\", \"50 ألفًا في نوع عتاد واحد\"], gatekeeper: [\"حارس البوابة\", \"20 حرمانًا\"],\n  field_medic: [\"مسعف الميدان\", \"30 ألف علاج\"], bulwark: [\"الحصن\", \"70 ألف ضرر مخفَّف\"], blitz: [\"الخاطف\", \"فوز في أقل من 12 دقيقة\"],\n  killing_spree: [\"سلسلة قتل\", \"20 قتلة أو أكثر\"], team_player: [\"لاعب فريق\", \"45 قتلة ومساعدة أو أكثر\"], ringleader: [\"زعيم العصابة\", \"35 مساعدة أو أكثر\"],\n  s_class: [\"الفئة S\", \"تقييم 93.3 أو أكثر\"], suppressing_fire: [\"نيران كابحة\", \"2.1 ألف ضرر في الدقيقة\"], thick_of_it: [\"في قلب المعركة\", \"مشاركة في 80٪ أو أكثر من قتلات الفريق\"],\n  shock_absorber: [\"ممتص الصدمات\", \"60 ألف ضرر مخفَّف\"], money_printer: [\"آلة طباعة النقود\", \"1.7 ألف روح في الدقيقة\"], comeback_kid: [\"فتى العودة\", \"فوز بعد تأخر 50 ألف روح\"],\n  bruiser: [\"المشاكس\", \"90 ألف ضرر\"], wrecker: [\"المخرّب\", \"20 ألف ضرر على الأهداف\"], patch_up: [\"الترقيع\", \"5 آلاف علاج\"], clean_sheet: [\"شباك نظيفة\", \"فوز بدون موت\"],\n  lane_lead: [\"تقدّم المسار\", \"تقدّم 5 آلاف روح في المسار عند الدقيقة 10\"], lane_bully: [\"متنمّر المسار\", \"تقدّم 8 آلاف روح في المسار عند الدقيقة 10\"],\n  hoarder: [\"المكتنز\", \"كل المُجدِّدات و3 زعماء أو أكثر\"], stacked: [\"مكدّس\", \"40 ألفًا في نوع عتاد واحد\"],\n  double_digits: [\"رقمان\", \"10 قتلات أو أكثر\"], helping_hand: [\"يد العون\", \"20 مساعدة أو أكثر\"], busy_night: [\"ليلة مزدحمة\", \"30 قتلة ومساعدة أو أكثر\"],\n  good_work: [\"عمل جيد\", \"تقييم 75 أو أكثر\"], top_of_team: [\"الأول في الفريق\", \"المركز الأول في فريقك\"], top_of_ledger: [\"الأول في السجل\", \"المركز الأول من 12\"],\n  triple_threat: [\"تهديد ثلاثي\", \"3 قتلات خلال 20 ثانية\"], farmer: [\"المزارع\", \"250 ضربة أخيرة\"], long_shift: [\"وردية طويلة\", \"فوز في مباراة 50 دقيقة أو أكثر\"],\n  full_squad: [\"الفرقة كاملة\", \"فوز كمجموعة من 5\"], lane_won: [\"مسار محسوم\", \"تقدّم 3 آلاف روح في المسار عند الدقيقة 10\"], careful: [\"الحذِر\", \"فوز مع 3 موتات أو أقل\"],\n  big_spender: [\"المسرف\", \"30 ألفًا في نوع عتاد واحد\"], rejuv_run: [\"جولة المُجدِّد\", \"كل المُجدِّدات وزعيمان أو أكثر\"], squad_night: [\"ليلة الفرقة\", \"فوز مع 3 من الفرقة أو أكثر\"],\n  first_blood: [\"الدم الأول\", \"أول قتلة في المباراة\"], pickpocket: [\"النشّال\", \"سرقة مُجدِّد\"]\n};\n\nconst $ = (s, el = document) => el.querySelector(s);\nconst view = $(\"#view\");\nconst TIERS = [\"legendary\", \"rare\", \"uncommon\", \"common\"];\nconst TIER_NAME = { legendary: \"Legendary\", rare: \"Rare\", uncommon: \"Uncommon\", common: \"Common\" };\nconst TIER_COLOR = { legendary: \"#D4A62A\", rare: \"#C7352B\", uncommon: \"#2F6FB5\", common: \"#2E8B57\" };\nconst TEAM_COLOR = { 0: \"#C9A227\", 1: \"#2B6FA8\" };\nconst LANE_COLOR = { Yellow: \"#C9A227\", Blue: \"#2B6FA8\", Green: \"#3D8B4F\" };\nconst LIGHT_SEALS = [\"#A8A8A8\", \"#F2B705\", \"#18C8F0\"];\n\n// ---------- language ----------\nlet LANG = \"en\";\ntry { LANG = localStorage.getItem(\"ffx-lang\") === \"ar\" ? \"ar\" : \"en\"; } catch (e) {}\nconst AR_ON = () => LANG === \"ar\";\nconst fill = (s, v) => s.replace(/\\{(\\w+)\\}/g, (_, k) => v[k] ?? \"\");\nconst t = (s, v = {}) => fill((AR_ON() && AR[s]) || s, v);                       // interface text\nconst rules = s => { let o = s; for (const [re, rep] of AR_RULES) o = o.replace(re, rep); return o; };\nconst tx = s => s == null ? s : AR_ON() ? (AR_DATA[s] ?? rules(String(s))) : s;  // words that come with the data\nconst medalName = (id, en) => AR_ON() && AR_MEDAL[id] ? AR_MEDAL[id][0] : en;\nconst medalHow = (id, en) => AR_ON() && AR_MEDAL[id] ? AR_MEDAL[id][1] : en;\nconst boardText = key => (AR_ON() ? AR_BOARD : EN_BOARD)[key] || [key, \"\"];\nconst arCount = (n, forms) => n === 1 ? forms[0] : n === 2 ? forms[1] : n >= 3 && n <= 10 ? `${n} ${forms[2]}` : `${n} ${forms[3]}`;\nfunction applyLang() {\n  document.documentElement.lang = LANG;\n  document.documentElement.dir = AR_ON() ? \"rtl\" : \"ltr\";\n  document.querySelectorAll(\"[data-t]\").forEach(el => { el.textContent = t(el.dataset.t); });\n  document.querySelectorAll(\"[data-lang]\").forEach(b => b.setAttribute(\"aria-pressed\", String(b.dataset.lang === LANG)));\n  $(\".tabs\").setAttribute(\"aria-label\", t(\"Sections\"));\n  $(\".lang\").setAttribute(\"aria-label\", t(\"Language\"));\n  $(\"#foot-src\").innerHTML = AR_ON()\n    ? `بيانات المباريات من <a href=\"https://deadlock-api.com\" rel=\"noopener\">deadlock-api.com</a>. التقييمات والأوسمة يحسبها هذا السجل.`\n    : `Match data from <a href=\"https://deadlock-api.com\" rel=\"noopener\">deadlock-api.com</a>. Ratings and medals are worked out by this ledger.`;\n}\n\n// ---------- helpers ----------\nconst esc = v => String(v ?? \"\").replace(/[&<>\"']/g, c => ({ \"&\": \"&amp;\", \"<\": \"&lt;\", \">\": \"&gt;\", '\"': \"&quot;\", \"'\": \"&#39;\" }[c]));\nconst L = s => `<bdi dir=\"ltr\">${s}</bdi>`;              // keeps \"9 / 4 / 6\", \"+120\", \"32–16\" in the right order inside Arabic\nconst n = v => Number(v ?? 0).toLocaleString(\"en-US\");\nconst k = v => { v = Number(v || 0); return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : n(v); };\nconst signed = v => `${v > 0 ? \"+\" : \"\"}${v}`;\nconst thumb = (u, w, h) => u ? `https://wsrv.nl/?url=${encodeURIComponent(u)}&w=${w}${h ? `&h=${h}&fit=cover&a=top` : \"\"}&output=webp&q=82` : \"\";\nconst day = t0 => new Date(t0 * 1000).toLocaleDateString(AR_ON() ? \"ar-u-nu-latn\" : \"en-GB\", { day: \"numeric\", month: \"short\", year: \"numeric\" });\nconst ago = t0 => {\n  if (!t0) return \"\";\n  const s = Math.max(0, Date.now() / 1000 - t0);\n  const m = Math.max(1, Math.round(s / 60)), h = Math.round(s / 3600), d = Math.round(s / 86400);\n  if (AR_ON()) {\n    if (s < 3600) return `قبل ${arCount(m, [\"دقيقة\", \"دقيقتين\", \"دقائق\", \"دقيقة\"])}`;\n    if (s < 86400) return `قبل ${arCount(h, [\"ساعة\", \"ساعتين\", \"ساعات\", \"ساعة\"])}`;\n    return d < 31 ? `قبل ${arCount(d, [\"يوم\", \"يومين\", \"أيام\", \"يومًا\"])}` : day(t0);\n  }\n  if (s < 3600) return `${m} min ago`;\n  if (s < 86400) return `${h} h ago`;\n  return d < 31 ? `${d} day${d === 1 ? \"\" : \"s\"} ago` : day(t0);\n};\nconst slug = name => encodeURIComponent(String(name).toLowerCase());\nconst img = (src, alt, cls = \"\") => src ? `<img src=\"${esc(src)}\" alt=\"${esc(alt)}\" ${cls ? `class=\"${cls}\"` : \"\"} loading=\"lazy\" decoding=\"async\" onload=\"this.classList.add('ready')\" onerror=\"this.style.visibility='hidden'\">` : `<span class=\"blank\" aria-hidden=\"true\"></span>`;\nconst pct = v => v == null ? \"—\" : L(`${Number(v).toFixed(1)}%`);\nconst seal = (g, c) => g ? `<span class=\"grade\" dir=\"ltr\" style=\"background:${esc(c || \"#3A2E21\")};color:${LIGHT_SEALS.includes(c) ? \"#1C140D\" : \"#FFFDF7\"}\">${esc(g)}</span>` : \"\";\nconst resWord = r => t(r === \"win\" ? \"Win\" : r === \"loss\" ? \"Loss\" : \"Squad vs squad\");\n\n// fetch with a short memory, so going back and forth is instant\nconst memo = new Map();\nasync function api(q, ttl = 60000) {\n  const hit = memo.get(q);\n  if (hit && Date.now() - hit.t < ttl) return hit.data;\n  let res, body;\n  try { res = await fetch(`/?${q}`, { headers: { Accept: \"application/json\" } }); }\n  catch (e) { throw new Error(t(\"The ledger couldn't be reached. Check your connection and try again.\")); }\n  try { body = await res.json(); } catch (e) { throw new Error(`HTTP ${res.status}`); }\n  if (!res.ok || body?.error) throw new Error(t(body?.error || `HTTP ${res.status}`));\n  memo.set(q, { t: Date.now(), data: body });\n  return body;\n}\n\nlet site = null;\nasync function siteData(force) {\n  if (!site || force) site = await api(\"type=site_data\", force ? 0 : 30000);\n  setStatus(site);\n  return site;\n}\nfunction setStatus(d) {\n  const t0 = d?.newest_game_at, s = $(\"#status\");\n  if (!t0) { s.innerHTML = `<i></i>${esc(t(\"No squad games found yet\"))}`; return; }\n  const age = Date.now() / 1000 - t0;\n  s.innerHTML = `<i class=\"${age < 3 * 3600 ? \"live\" : age > 36 * 3600 ? \"stale\" : \"\"}\"></i>${esc(t(\"Newest squad game {t}\", { t: ago(t0) }))}`;\n}\nconst player = name => site?.players.find(p => p.name.toLowerCase() === String(name).toLowerCase());\nconst photoOf = name => player(name)?.photo;\n\nfunction skeleton(lines = 4, h = 64) {\n  return `<div class=\"games\" aria-hidden=\"true\">${Array.from({ length: lines }, () => `<div class=\"skel\" style=\"height:${h}px\"></div>`).join(\"\")}</div>`;\n}\nfunction errorBox(err, retry = true) {\n  return `<div class=\"note bad\" role=\"alert\"><b>${esc(t(\"That didn't load.\"))}</b> ${esc(err.message || err)}${retry ? `<br><button class=\"btn\" type=\"button\" data-retry>${esc(t(\"Try again\"))}</button>` : \"\"}</div>`;\n}\nconst orn = () => `<div class=\"orn\" role=\"separator\"><i></i></div>`;\n\n// ---------- picture viewer (only for the Discord pictures) ----------\nconst lb = $(\"#lb\"), lbImg = $(\"#lb-img\"), lbWait = $(\"#lb-wait\");\nfunction openPicture(src, caption, full) {\n  lbImg.classList.remove(\"ready\");\n  lbWait.classList.remove(\"gone\");\n  lbWait.textContent = t(\"Drawing the picture… the first open can take a few seconds.\");\n  lbImg.onload = () => { lbImg.classList.add(\"ready\"); lbWait.classList.add(\"gone\"); };\n  lbImg.onerror = () => { lbWait.textContent = t(\"This picture didn't load. Use “Open full size” to try it directly.\"); };\n  lbImg.src = src; lbImg.alt = caption || \"\";\n  $(\"#lb-cap\").textContent = caption || \"\";\n  $(\"#lb-open\").href = full || src;\n  if (typeof lb.showModal === \"function\") lb.showModal(); else window.open(full || src, \"_blank\");\n}\n$(\"#lb-close\").addEventListener(\"click\", () => lb.close());\nlb.addEventListener(\"click\", e => { if (e.target === lb) lb.close(); });\nlb.addEventListener(\"close\", () => { lbImg.removeAttribute(\"src\"); });\n\n// ---------- pieces ----------\nfunction rankLine(p) {\n  const r = p.rank;\n  if (!r?.name) return esc(t(\"Unranked\"));\n  return `${esc(r.name)}${r.points != null ? ` · ${esc(t(\"{n} pts\", { n: n(r.points) }))}` : \"\"}`;\n}\nfunction rankBadge(p, cls = \"rankb\") {\n  const u = p.rank?.image_live || p.rank?.image, alt = p.rank?.image_live && p.rank?.image ? p.rank.image : \"\";\n  return u ? `<img class=\"${cls}\" src=\"${esc(u)}\" data-alt=\"${esc(alt)}\" alt=\"${esc(p.rank?.name || \"\")}\" loading=\"lazy\" onerror=\"if(this.dataset.alt){this.src=this.dataset.alt;this.dataset.alt=''}else{this.remove()}\">` : \"\";\n}\nconst matchHref = (id, who) => `/match/${encodeURIComponent(id)}${who ? `/${slug(who)}` : \"\"}`;\nfunction gameRow(g) {\n  const lead = g.rows[0];\n  const sub = g.rows.map(r => `${esc(r.name)} ${esc(r.hero)} ${L(`${r.k}/${r.d}/${r.a}`)}`).join(\" · \");\n  const badges = g.rows.flatMap(r => r.new_badges.map(b => ({ ...b, who: r.name })));\n  const word = resWord(g.result);\n  return `<a class=\"game ${g.result}\" href=\"${matchHref(g.match_id, lead?.name)}\" aria-label=\"${esc(t(\"Open the scoreboard: {who}, {res}\", { who: tx(g.together), res: word }))}\">\n    <span class=\"stripe\"></span>\n    <span class=\"faces\">${g.rows.slice(0, 5).map(r => img(thumb(r.hero_image, 92, 92), r.hero)).join(\"\")}</span>\n    <span class=\"g-main\">\n      <span class=\"g-who\">${esc(tx(g.together))}</span>\n      <span class=\"g-sub\">${sub}</span>\n      ${badges.length ? `<span class=\"g-badges\">${badges.slice(0, 4).map(b => `<span class=\"chip\"><span class=\"dot\" style=\"background:${TIER_COLOR[b.tier]}\"></span>${esc(b.who)}: ${esc(medalName(b.id, b.name))}</span>`).join(\"\")}${badges.length > 4 ? `<span class=\"chip\">+${badges.length - 4}</span>` : \"\"}</span>` : \"\"}\n    </span>\n    <span class=\"g-side\">\n      <span class=\"res ${g.result}\">${esc(g.result === \"split\" ? t(\"VS\") : word)}</span>\n      <span class=\"g-sub\">${esc(ago(g.start))} · ${L(esc(g.duration))}${lead ? ` · ${esc(t(\"best {r}\", { r: \"\" }))}${pct(lead.rating)}` : \"\"}</span>\n    </span>\n  </a>`;\n}\n\nconst shortDay = t0 => new Date(t0 * 1000).toLocaleDateString(AR_ON() ? \"ar-u-nu-latn\" : \"en-GB\", { day: \"numeric\", month: \"short\" });\nconst periodText = w => !w ? \"\" : w.start && w.end ? `${shortDay(w.start)} – ${shortDay(Math.min(w.end, Date.now() / 1000) - 1)}` : (w.period || \"\");\n// ---------- views ----------\nasync function viewHome(soft) {\n  const intro = `<div class=\"head\"><div><h1>${esc(t(\"The operatives\"))}</h1><p class=\"lede\">${esc(t(\"Ranked by their current standing. Pick someone to open their file: match history, medals and their week.\"))}</p></div></div>`;\n  if (!soft) view.innerHTML = intro + `<div class=\"roster\">${Array.from({ length: 5 }, () => `<div><div class=\"skel\" style=\"aspect-ratio:3/4\"></div><div class=\"skel\" style=\"height:56px;margin-top:6px\"></div></div>`).join(\"\")}</div>`;\n  const d = await siteData();\n  const roster = d.players.map((p, i) => `<a class=\"op ${i === 0 && p.rank?.name ? \"first\" : \"\"}\" href=\"/p/${slug(p.name)}\">\n      <div class=\"frame\"><div class=\"frame-in\">${img(thumb(p.photo, 480, 640), p.name)}<span class=\"place\">${p.rank?.name ? i + 1 : \"\"}</span>${rankBadge(p)}</div></div>\n      <div class=\"plaque\"><div class=\"op-name\">${esc(p.name)}</div><div class=\"op-rank\">${rankLine(p)}</div></div>\n      <div class=\"op-last\">${p.last_game ? `${img(thumb(p.last_game.hero_image, 56, 56), p.last_game.hero)}<span><span class=\"res ${p.last_game.won ? \"win\" : \"loss\"}\" style=\"min-width:0;padding:3px 6px;font-size:12px\">${esc(t(p.last_game.won ? \"W\" : \"L\"))}</span> ${esc(p.last_game.hero)} · ${esc(ago(p.last_game.start))}</span>` : `<span>${esc(t(\"No recent squad game\"))}</span>`}</div>\n    </a>`).join(\"\");\n  const w = d.week, s = w?.summary, potw = w?.potw ? player(w.potw.nickname) : null;\n  const wr = s && s.wins + s.losses ? Math.round(100 * s.wins / (s.wins + s.losses)) : null;\n  view.innerHTML = intro + `<div class=\"roster ${soft ? \"\" : \"enter\"}\">${roster}</div>\n    ${orn()}\n    <div class=\"split\">\n      <section aria-labelledby=\"h-latest\">\n        <div class=\"head\" style=\"margin-bottom:14px\"><h2 id=\"h-latest\" style=\"margin:0\">${esc(t(\"Latest squad games\"))}</h2><a class=\"btn\" href=\"/games\">${esc(t(\"All {n} games\", { n: d.games.length }))}</a></div>\n        <div class=\"games\">${d.games.length ? d.games.slice(0, 6).map(gameRow).join(\"\") : `<div class=\"note\">${esc(t(\"No squad games in the ledger yet. New games appear here within about ten minutes of ending.\"))}</div>`}</div>\n      </section>\n      <aside class=\"ledger\" aria-labelledby=\"h-week\">\n        <h2 id=\"h-week\">${esc(t(\"This week so far\"))}</h2>\n        <div class=\"muted num\">${esc(periodText(w))}</div>\n        ${s ? `<div class=\"stats\">\n          <div class=\"stat\"><small>${esc(t(\"Games\"))}</small><b>${n(s.games)}</b></div>\n          <div class=\"stat\"><small>${esc(t(\"Record\"))}</small><b>${L(`${n(s.wins)}–${n(s.losses)}`)}</b></div>\n          <div class=\"stat\"><small>${esc(t(\"Win rate\"))}</small><b>${wr == null ? \"—\" : L(wr + \"%\")}</b></div>\n          <div class=\"stat\"><small>${esc(t(\"Hours played\"))}</small><b>${(s.secs / 3600).toFixed(1)}</b></div>\n        </div>` : `<p class=\"muted\">${esc(t(\"The week's numbers aren't ready yet.\"))}</p>`}\n        ${w?.potw ? `<div class=\"potw\">${img(thumb(potw?.photo, 128, 128), w.potw.nickname)}<div><small>${esc(t(\"Leading the week\"))}</small><b>${esc(w.potw.nickname)}</b><div class=\"muted num\">${t(\"avg {r} over {n} games\", { r: pct(w.potw.avg_rating), n: w.potw.games })}</div></div></div>` : \"\"}\n        <a class=\"btn\" href=\"/weekly/current\">${esc(t(\"Open the weekly report\"))}</a>\n      </aside>\n    </div>`;\n}\n\nasync function viewGames(soft) {\n  const intro = `<div class=\"head\"><div><h1>${esc(t(\"Squad games\"))}</h1><p class=\"lede\">${esc(t(\"Every recent game with at least one of the five in it, newest first. Open one for its full scoreboard.\"))}</p></div></div>`;\n  if (!soft) view.innerHTML = intro + skeleton(8);\n  const d = await siteData();\n  view.innerHTML = intro + `<div class=\"games\">${d.games.length ? d.games.map(gameRow).join(\"\") : `<div class=\"note\">${esc(t(\"No squad games in the ledger yet.\"))}</div>`}</div>\n    <p class=\"muted num\" style=\"margin-top:16px\">${esc(t(\"The last {n} squad games are kept here. For older games, open a player's match history.\", { n: d.games.length }))}</p>`;\n}\n\n// ---------- the match scoreboard ----------\nfunction soulChart(points, duration) {\n  if (!points || points.length < 2) return \"\";\n  const W = 1000, H = 190, mid = H / 2, T = points[points.length - 1].t || 1;\n  const max = Math.max(2000, ...points.map(p => Math.abs(p.lead)));\n  const x = t0 => (t0 / T) * W, y = v => mid - (v / max) * (mid - 12);\n  const line = points.map((p, i) => `${i ? \"L\" : \"M\"}${x(p.t).toFixed(1)},${y(p.lead).toFixed(1)}`).join(\" \");\n  const area = `${line} L${W},${mid} L0,${mid} Z`;\n  const ticks = [];\n  for (let m = 10; m * 60 < T; m += 10) ticks.push(`<line x1=\"${x(m * 60)}\" x2=\"${x(m * 60)}\" y1=\"0\" y2=\"${H}\" stroke=\"#9C8763\" stroke-opacity=\".35\" stroke-dasharray=\"3 5\"/><text x=\"${x(m * 60) + 4}\" y=\"${H - 6}\" font-size=\"13\" fill=\"#5E4F3B\" font-family=\"Barlow Condensed, sans-serif\">${m}:00</text>`);\n  const peak = points.reduce((a, b) => Math.abs(b.lead) > Math.abs(a.lead) ? b : a);\n  return `<div class=\"chart\"><div class=\"lbl\"><span style=\"color:${TEAM_COLOR[0]}\">${esc(t(\"{team} ahead\", { team: tx(\"The Hidden King\") }))}</span><span>${esc(t(\"Soul lead over the game · biggest {x}\", { x: k(Math.abs(peak.lead)) }))}</span></div>\n    <svg viewBox=\"0 0 ${W} ${H}\" preserveAspectRatio=\"none\" role=\"img\" aria-label=\"${esc(t(\"Soul lead over the game · biggest {x}\", { x: k(Math.abs(peak.lead)) }))}\">\n      <defs><clipPath id=\"up\"><rect x=\"0\" y=\"0\" width=\"${W}\" height=\"${mid}\"/></clipPath><clipPath id=\"dn\"><rect x=\"0\" y=\"${mid}\" width=\"${W}\" height=\"${mid}\"/></clipPath></defs>\n      ${ticks.join(\"\")}\n      <path d=\"${area}\" fill=\"${TEAM_COLOR[0]}\" fill-opacity=\".28\" clip-path=\"url(#up)\"/><path d=\"${area}\" fill=\"${TEAM_COLOR[1]}\" fill-opacity=\".28\" clip-path=\"url(#dn)\"/>\n      <line x1=\"0\" x2=\"${W}\" y1=\"${mid}\" y2=\"${mid}\" stroke=\"#3A2E21\" stroke-width=\"1.5\" vector-effect=\"non-scaling-stroke\"/>\n      <path d=\"${line}\" fill=\"none\" stroke=\"#3A2E21\" stroke-width=\"2.5\" stroke-linejoin=\"round\" vector-effect=\"non-scaling-stroke\"/>\n    </svg><div class=\"lbl\"><span style=\"color:${TEAM_COLOR[1]}\">${esc(t(\"{team} ahead\", { team: tx(\"The Archmother\") }))}</span><span>${L(esc(duration))}</span></div></div>`;\n}\nfunction teamTable(m, team, focusId) {\n  const rows = m.players.filter(p => p.team === team).sort((a, b) => (a.place ?? 99) - (b.place ?? 99));\n  const side = m.teams[team];\n  return `<div class=\"team-h\"><h3 style=\"color:${TEAM_COLOR[team]}\">${esc(tx(side.name))}</h3><span class=\"res ${side.won ? \"win\" : \"loss\"}\">${esc(t(side.won ? \"Won\" : \"Lost\"))}</span></div>\n  <div class=\"scroll-x\"><table class=\"sb\"><thead><tr><th title=\"${esc(t(\"Place out of 12 by rating\"))}\">#</th><th>${esc(t(\"Player\"))}</th><th>K / D / A</th><th class=\"hide-s\">${esc(t(\"Souls\"))}</th><th class=\"hide-s\">${esc(t(\"Damage\"))}</th><th class=\"hide-s\">${esc(t(\"Objectives\"))}</th><th class=\"hide-s\">${esc(t(\"Healing\"))}</th><th class=\"hide-s\">${esc(t(\"Last hits\"))}</th><th>${esc(t(\"Rating\"))}</th><th class=\"hide-s\">${esc(t(\"Build\"))}</th></tr></thead><tbody>\n  ${rows.map(p => `<tr class=\"${p.squad ? \"squad\" : \"\"} ${p.id === focusId ? \"me\" : \"\"}\" style=\"--lane:${LANE_COLOR[p.lane_name] || \"#9C8763\"}\">\n    <td>${p.place ?? \"\"}</td>\n    <td><div class=\"who\">${img(thumb(p.hero_image, 80, 80), p.hero)}<div><b>${p.squad && p.name ? `<a href=\"/p/${slug(p.name)}\" style=\"text-decoration:none\">${esc(p.name)}</a>` : esc(p.hero)}${p.mvp ? `<span class=\"tag\" title=\"${esc(t(\"Valve's MVP for this match\"))}\">MVP</span>` : p.mvp_rank ? `<span class=\"tag\" style=\"background:var(--paper-lo)\" title=\"${esc(t(\"Valve's key player\"))}\">KEY</span>` : \"\"}</b>\n      <span>${p.squad && p.name ? `${esc(p.hero)} · ` : \"\"}${p.lane_name ? esc(t(\"{lane} lane\", { lane: tx(p.lane_name) })) : \"\"}${p.level ? ` · ${esc(t(\"level {n}\", { n: p.level }))}` : \"\"}</span></div></div></td>\n    <td>${L(`${p.k} / ${p.d} / ${p.a}`)}</td>\n    <td class=\"hide-s\">${k(p.souls)}</td>\n    <td class=\"hide-s\">${k(p.dmg)}</td>\n    <td class=\"hide-s\">${k(p.obj)}</td>\n    <td class=\"hide-s\">${k(p.heal)}</td>\n    <td class=\"hide-s\">${L(`${n(p.lh)}<span class=\"muted\"> / ${n(p.denies)}</span>`)}</td>\n    <td>${p.rating != null ? `<span class=\"rt\">${seal(p.grade, p.grade_color)}${Number(p.rating).toFixed(1)}</span>` : \"—\"}</td>\n    <td class=\"hide-s\"><div class=\"build\">${p.items.slice(0, 12).map(it => it.image ? `<img class=\"${esc(it.slot)}\" src=\"${esc(it.image)}\" alt=\"${esc(it.name)}\" title=\"${esc(it.name)}${it.at ? ` · ${esc(t(\"bought {t}\", { t: it.at }))}` : \"\"}\" loading=\"lazy\" onerror=\"this.style.visibility='hidden'\">` : \"\").join(\"\")}</div></td>\n  </tr>`).join(\"\")}</tbody></table></div>`;\n}\nasync function viewMatch(soft, id, who) {\n  if (!soft) view.innerHTML = `<a class=\"back\" href=\"${who ? `/p/${slug(who)}` : \"/games\"}\">${esc(t(\"Back\"))}</a><h1>${esc(t(\"Scoreboard\"))}</h1><div style=\"height:18px\"></div>${skeleton(12, 48)}`;\n  const [, m] = await Promise.all([siteData(), api(`type=match_data&match_id=${encodeURIComponent(id)}`, 600000)]);\n  const fp = who ? m.players.find(p => p.squad && p.name && p.name.toLowerCase() === String(who).toLowerCase()) : null;\n  const winner = m.teams.find(x => x.won);\n  const squadHere = m.players.filter(p => p.squad);\n  const order = fp ? [fp.team, 1 - fp.team] : [0, 1];\n  view.innerHTML = `<a class=\"back\" href=\"${fp ? `/p/${slug(fp.name)}` : \"/games\"}\">${esc(fp ? t(\"Back to {name}'s history\", { name: fp.name }) : t(\"Back to squad games\"))}</a>\n    <div class=\"head\"><div><h1>${esc(winner ? t(\"{team} won\", { team: tx(winner.name) }) : t(\"Match\"))}</h1>\n      <p class=\"lede num\">${L(esc(m.duration))} · ${esc(tx(m.mode) || t(\"Match\"))}${m.start ? ` · ${esc(day(m.start))}${Date.now() / 1000 - m.start < 31 * 86400 ? `${AR_ON() ? \"، \" : \", \"}${esc(ago(m.start))}` : \"\"}` : \"\"} · ${esc(t(\"match {id}\", { id: m.match_id }))}</p></div>\n      ${m.image ? `<button class=\"btn\" type=\"button\" data-pic=\"${esc((fp && m.images?.[fp.id]) || m.image)}\" data-cap=\"${esc(t(\"Match {id} for Discord\", { id: m.match_id }))}\">${esc(t(\"Discord picture\"))}</button>` : \"\"}</div>\n    ${fp ? `<div class=\"focus\">${img(thumb(fp.hero_image, 108, 108), fp.hero)}<div><b>${esc(fp.name)} · ${esc(t(fp.won ? \"Win\" : \"Loss\"))}</b><br><span>${esc(fp.hero)} · ${L(`${fp.k}/${fp.d}/${fp.a}`)} · ${esc(t(\"{n} souls\", { n: k(fp.souls) }))} · ${esc(t(\"#{p} of 12\", { p: fp.place ?? \"—\" }))}</span></div>\n      <span class=\"score\">${seal(fp.grade, fp.grade_color)}${fp.rating != null ? Number(fp.rating).toFixed(1) : \"\"}</span></div>` : \"\"}\n    <div class=\"sides\">${m.teams.map(x => `<div class=\"side\" style=\"--team:${TEAM_COLOR[x.team]}\"><h3><span>${esc(tx(x.name))}</span><span class=\"res ${x.won ? \"win\" : \"loss\"}\">${esc(t(x.won ? \"Won\" : \"Lost\"))}</span></h3>\n      <div class=\"row\"><div><small>${esc(t(\"Kills\"))}</small>${n(x.kills)}</div><div><small>${esc(t(\"Souls\"))}</small>${k(x.souls)}</div><div><small>${esc(t(\"Objectives taken\"))}</small>${n(x.objectives)}</div></div></div>`).join(\"\")}</div>\n    ${soulChart(m.soul_lead, m.duration)}\n    ${order.map(x => teamTable(m, x, fp?.id)).join(\"\")}\n    <p class=\"muted num\" style=\"margin:8px 0 0\">${esc(t(\"Rating compares each player to this lobby (0–100). The coloured edge on each row is their lane. Gold rows are the squad.\"))}</p>\n    <div class=\"extra\">\n      ${m.lanes.length ? `<div class=\"box\"><h3>${esc(t(\"Lanes at 10:00\"))}</h3>${m.lanes.map(l => `<div><span class=\"dot\" style=\"background:${LANE_COLOR[l.lane] || \"#9C8763\"}\"></span> ${esc(l.draw ? t(\"{lane}: even\", { lane: tx(l.lane) }) : t(\"{lane}: {team} by {x} souls\", { lane: tx(l.lane), team: tx(m.teams[l.team]?.name || \"\"), x: k(l.margin) }))}</div>`).join(\"\")}</div>` : \"\"}\n      ${m.notes.length ? `<div class=\"box\"><h3>${esc(t(\"Objectives\"))}</h3>${m.notes.map(x => `<div>${esc(tx(x))}</div>`).join(\"\")}</div>` : \"\"}\n      ${squadHere.some(p => p.badges.length) ? `<div class=\"box\"><h3>${esc(t(\"Medals earned\"))}</h3>${squadHere.filter(p => p.badges.length).map(p => `<div><b>${esc(p.name)}:</b> ${p.badges.map(b => `<span class=\"chip\" style=\"margin:2px 0\"><span class=\"dot\" style=\"background:${TIER_COLOR[b.tier] || \"#999\"}\"></span>${esc(medalName(b.id, b.name))}</span>`).join(\" \")}</div>`).join(\"\")}</div>` : \"\"}\n    </div>`;\n}\n\n// ---------- player file ----------\nconst PTABS = [[\"history\", \"Match history\"], [\"medals\", \"Medals\"], [\"week\", \"Their week\"], [\"pictures\", \"Pictures\"]];\nasync function viewPlayer(soft, name, tab = \"history\", arg) {\n  const d = await siteData();\n  const p = player(name);\n  if (!p) { view.innerHTML = `<h1>${esc(t(\"No file for “{name}”\", { name }))}</h1><p class=\"lede\">${esc(t(\"That name isn't in the squad. Pick one of the five:\"))}</p><div class=\"pick\" style=\"margin-top:14px\">${d.players.map(x => `<a href=\"/p/${slug(x.name)}\">${img(thumb(x.photo, 56, 56), x.name)}${esc(x.name)}</a>`).join(\"\")}</div>`; return; }\n  if (!PTABS.some(x => x[0] === tab)) tab = \"history\";\n  const wk = p.week;\n  if (soft && view.dataset.file === p.id && $(\"#ptab\")) {\n    // same file: only the tab content changes, the header and scroll position stay put\n    view.querySelectorAll(\".subtabs a\").forEach(a => { if (a.getAttribute(\"href\").split(\"/\")[3] === tab) a.setAttribute(\"aria-current\", \"page\"); else a.removeAttribute(\"aria-current\"); });\n    view.querySelectorAll(\".pick a\").forEach(a => { a.href = a.getAttribute(\"href\").split(\"/\").slice(0, 3).join(\"/\") + \"/\" + tab; });\n    const box = $(\"#ptab\");\n    if (box.dataset.tab === tab) box.style.opacity = \".55\"; else { box.style.minHeight = box.offsetHeight + \"px\"; box.innerHTML = skeleton(6, 58); }\n    return fillTab(box, p, tab, arg);\n  }\n  view.dataset.file = p.id;\n  view.innerHTML = `\n    <div class=\"pick\" aria-label=\"${esc(t(\"Squad\"))}\">${d.players.map(x => `<a href=\"/p/${slug(x.name)}/${tab}\" ${x.id === p.id ? 'aria-current=\"page\"' : \"\"}>${img(thumb(x.photo, 56, 56), x.name)}${esc(x.name)}</a>`).join(\"\")}</div>\n    <div class=\"file\" style=\"margin-top:18px\">\n      <div class=\"frame\"><div class=\"frame-in\">${img(thumb(p.photo, 520, 650), p.name)}${rankBadge(p)}</div></div>\n      <div class=\"ident\">\n        <div class=\"muted num\" style=\"font:600 16px var(--cond)\">${esc(t(\"Operative file · plays {hero}\", { hero: p.identity_hero }))}</div>\n        <h1>${esc(p.name)}</h1>\n        <div class=\"row\" style=\"margin-top:8px;font:600 19px var(--cond)\">${rankLine(p)}${p.rank?.peak ? `<span class=\"chip\">${esc(t(\"Season peak {x}\", { x: p.rank.peak }))}</span>` : \"\"}${p.rank?.win_streak > 1 ? `<span class=\"chip\">${esc(t(\"{n} wins in a row\", { n: p.rank.win_streak }))}</span>` : \"\"}</div>\n        <div class=\"facts\">\n          <div class=\"fact\"><small>${esc(t(\"Medals\"))}</small><b>${L(`${p.medals.count}<span class=\"muted\" style=\"font-size:18px\"> / ${p.medals.total}</span>`)}</b></div>\n          <div class=\"fact\"><small>${esc(t(\"Legendary\"))}</small><b style=\"color:var(--gold-dk)\">${p.medals.legendary}</b></div>\n          <div class=\"fact\"><small>${esc(t(\"This week\"))}</small><b>${wk?.games ? L(`${wk.wins}–${wk.games - wk.wins}`) : \"—\"}</b></div>\n          <div class=\"fact\"><small>${esc(t(\"Week avg rating\"))}</small><b>${wk?.games ? pct(wk.avg_rating) : \"—\"}</b></div>\n          ${p.last_game ? `<div class=\"fact\"><small>${esc(t(\"Last squad game\"))}</small><b><a class=\"btn\" style=\"padding:3px 10px;font-size:16px\" href=\"${matchHref(p.last_game.match_id, p.name)}\">${esc(t(p.last_game.won ? \"Win\" : \"Loss\"))} · ${esc(p.last_game.hero)} · ${esc(ago(p.last_game.start))}</a></b></div>` : \"\"}\n        </div>\n        <nav class=\"subtabs\" aria-label=\"${esc(p.name)}\">${PTABS.map(([key, l]) => `<a href=\"/p/${slug(p.name)}/${key}\" ${key === tab ? 'aria-current=\"page\"' : \"\"}>${esc(t(l))}</a>`).join(\"\")}</nav>\n        <div id=\"ptab\">${skeleton(6, 58)}</div>\n      </div>\n    </div>`;\n  return fillTab($(\"#ptab\"), p, tab, arg);\n}\nasync function fillTab(box, p, tab, arg) {\n  box.dataset.tab = tab;\n  try {\n    if (tab === \"history\") await tabHistory(box, p, Math.max(1, parseInt(arg, 10) || 1));\n    else if (tab === \"medals\") await tabMedals(box, p, TIERS.includes(arg) ? arg : \"legendary\");\n    else if (tab === \"week\") await tabWeek(box, p, arg === \"last\" ? \"last\" : \"current\");\n    else tabPictures(box, p);\n  } catch (e) { box.innerHTML = errorBox(e); }\n  box.style.opacity = \"\"; box.style.minHeight = \"\";\n}\n\nasync function tabHistory(box, p, page) {\n  const h = await api(`type=history_page&player=${encodeURIComponent(p.name)}&page=${page}&warm=0`, 60000);\n  const go = num => `/p/${slug(p.name)}/history/${num}`;\n  const off = 'disabled aria-disabled=\"true\" tabindex=\"-1\"';\n  const rows = h.games.map(g => `<tr class=\"${g.won ? \"win\" : \"loss\"}${g.street_brawl ? \"\" : \" click\"}\" ${g.street_brawl ? \"\" : `data-href=\"${matchHref(g.match_id, p.name)}\"`}>\n      <td>#${g.n}</td>\n      <td class=\"c-hero\"><div class=\"hero-cell\">${img(thumb(g.hero_image, 88, 88), g.hero)}<div><b>${g.street_brawl ? esc(g.hero) : `<a href=\"${matchHref(g.match_id, p.name)}\" style=\"text-decoration:none\">${esc(g.hero)}</a>`}</b><span>${esc(tx(g.mode))}${g.start_time ? ` · ${esc(Date.now() / 1000 - g.start_time > 30 * 86400 ? `${day(g.start_time)}` : ago(g.start_time))}` : \"\"}</span></div></div></td>\n      <td><span class=\"kda\">${L(esc(g.kda_line))}</span></td>\n      <td class=\"c-souls num\">${g.souls ? `${esc(t(\"{n} souls\", { n: n(g.souls) }))}<br>` : \"\"}<span class=\"muted\">${L(esc(g.duration))}</span></td>\n      <td>${g.rating != null ? `<span class=\"rt\">${seal(g.grade, g.grade_color)}${pct(g.rating)}${g.mvp ? ` <span class=\"mvp\">MVP</span>` : g.key_player ? ` <span class=\"mvp\">KEY</span>` : \"\"}</span>` : `<span class=\"muted num\">${g.street_brawl ? esc(t(\"not rated\")) : \"—\"}</span>`}</td>\n      <td><span class=\"res ${g.won ? \"win\" : \"loss\"}\">${esc(t(g.won ? \"Win\" : \"Loss\"))}</span>${g.rank_change ? `<div class=\"num\" style=\"font-weight:600;color:${g.rank_change > 0 ? \"var(--win)\" : \"var(--loss)\"}\">${L(signed(g.rank_change) + \" RP\")}</div>` : \"\"}</td>\n    </tr>`).join(\"\");\n  box.innerHTML = h.games.length ? `\n    <table class=\"hist\"><thead><tr><th>${esc(t(\"Game\"))}</th><th>${esc(t(\"Hero\"))}</th><th>K / D / A</th><th class=\"c-souls\">${esc(t(\"Souls · time\"))}</th><th>${esc(t(\"Rating\"))}</th><th class=\"end\">${esc(t(\"Result\"))}</th></tr></thead><tbody>${rows}</tbody></table>\n    <div class=\"pager\">\n      <a class=\"btn\" href=\"${go(1)}\" ${h.page <= 1 ? off : \"\"} aria-label=\"${esc(t(\"First page\"))}\">${esc(t(\"First\"))}</a>\n      <a class=\"btn\" href=\"${go(h.page - 1)}\" ${h.page <= 1 ? off : \"\"}>${esc(t(\"Newer\"))}</a>\n      <span class=\"where\">${esc(t(\"Page {p} of {n}\", { p: h.page, n: h.pages }))}</span>\n      <a class=\"btn\" href=\"${go(h.page + 1)}\" ${h.page >= h.pages ? off : \"\"}>${esc(t(\"Older\"))}</a>\n      <a class=\"btn\" href=\"${go(h.pages)}\" ${h.page >= h.pages ? off : \"\"} aria-label=\"${esc(t(\"Last page\"))}\">${esc(t(\"Last\"))}</a>\n      <form class=\"row\" id=\"jump\" style=\"gap:6px\"><label class=\"visually-hidden\" for=\"jp\">${esc(t(\"Page number\"))}</label><input id=\"jp\" type=\"number\" inputmode=\"numeric\" min=\"1\" max=\"${h.pages}\" placeholder=\"${h.page}\"><button class=\"btn solid\" type=\"submit\">${esc(t(\"Go\"))}</button></form>\n    </div>\n    <p class=\"muted num\" style=\"text-align:center;margin:10px 0 0\">${esc(t(\"{n} games on record. Pick a game to open its scoreboard.\", { n: n(h.total_games) }))}</p>`\n    : `<div class=\"note\">${esc(t(\"No games on record for {name} yet.\", { name: p.name }))}</div>`;\n  const f = $(\"#jump\", box);\n  if (f) f.addEventListener(\"submit\", e => { e.preventDefault(); const v = parseInt($(\"#jp\", box).value, 10); if (v >= 1) navigate(go(Math.min(v, h.pages))); });\n  // flipping pages from the buttons under the table: bring the table's top back into view\n  if (box.getBoundingClientRect().top < 0) box.scrollIntoView({ block: \"start\", behavior: matchMedia(\"(prefers-reduced-motion: reduce)\").matches ? \"auto\" : \"smooth\" });\n  if (h.page < h.pages) api(`type=history_page&player=${encodeURIComponent(p.name)}&page=${h.page + 1}&warm=0`).catch(() => {});\n}\n\n// medals: one tier at a time, so the page stays short\nfunction tierTabs(tier, hrefOf, countOf) {\n  return `<nav class=\"tiers\" aria-label=\"${esc(t(\"Medal tier\"))}\">${TIERS.map(x => `<a href=\"${hrefOf(x)}\" style=\"--tc:${TIER_COLOR[x]}\" ${x === tier ? 'aria-current=\"page\"' : \"\"}><b>${esc(t(TIER_NAME[x]))}</b><span>${countOf(x)}</span></a>`).join(\"\")}</nav>`;\n}\nfunction holderRow(b, squad) {\n  return `<div class=\"holders\">${squad.map(nm => { const x = b.players[nm] || {};\n    const title = x.times ? t(\"{name}: earned {n}×\", { name: nm, n: x.times }) : x.goal ? t(\"{name}: best {a} of {b}\", { name: nm, a: x.best, b: x.goal }) : t(\"{name}: not yet\", { name: nm });\n    return `<a class=\"holder ${x.times ? \"\" : \"no\"}\" href=\"/p/${slug(nm)}/medals/${b.tier}\" title=\"${esc(title)}\" aria-label=\"${esc(title)}\">${img(thumb(photoOf(nm), 68, 68), nm)}${x.times > 1 ? `<i>×${x.times}</i>` : \"\"}</a>`; }).join(\"\")}</div>`;\n}\nfunction closest(b) {\n  // compare the exact distance to the goal (not the rounded %), and name everyone tied for it\n  let best = null;\n  for (const [nm, x] of Object.entries(b.players)) {\n    if (x.times || !x.goal) continue;\n    const r = x.ratio != null ? x.ratio : x.pct / 100;\n    if (!(r > 0)) continue;\n    if (!best || r > best.r + 1e-9) best = { ...x, r, names: [nm] };\n    else if (Math.abs(r - best.r) <= 1e-9) best.names.push(nm);\n  }\n  if (best) best.nm = best.names.join(\" & \");\n  return best;\n}\nlet squadShow = \"all\";\nasync function viewMedals(soft, tier) {\n  if (!TIERS.includes(tier)) tier = \"legendary\";\n  const intro = `<div class=\"head\"><div><h1>${esc(t(\"Medals\"))}</h1><p class=\"lede\">${esc(t(\"Who in the squad holds each medal. Lit faces have it; the small number is how many times.\"))}</p></div></div>`;\n  if (!soft) view.innerHTML = intro + skeleton(6, 70);\n  const [, m] = await Promise.all([siteData(), api(\"type=medal_case\", 120000)]);\n  const own = nm => m.badges.filter(b => b.players[nm]?.times);\n  const standings = m.squad.map(nm => ({ nm, all: own(nm) })).sort((a, b) => b.all.length - a.all.length);\n  const draw = () => {\n    const list = m.badges.filter(b => b.tier === tier && (squadShow === \"all\" || (squadShow === \"unclaimed\" ? !b.holders : b.holders)));\n    const claimed = x => m.badges.filter(b => b.tier === x && b.holders).length;\n    view.innerHTML = intro + `\n      <div class=\"collect\" aria-label=\"${esc(t(\"Medals collected\"))}\">${standings.map(({ nm, all }) => `<a href=\"/p/${slug(nm)}/medals\">${img(thumb(photoOf(nm), 80, 80), nm)}<b>${esc(nm)}</b>\n        <span class=\"stack\" role=\"img\" aria-label=\"${esc(t(\"{n} of {m} medals\", { n: all.length, m: m.total }))}\">${TIERS.map(x => `<i style=\"width:${(100 * all.filter(b => b.tier === x).length / m.total).toFixed(2)}%;background:${TIER_COLOR[x]}\"></i>`).join(\"\")}</span>\n        <span class=\"num\">${L(`${all.length} / ${m.total}`)}</span></a>`).join(\"\")}</div>\n      ${tierTabs(tier, x => `/medals/${x}`, x => esc(t(\"{a} of {b} claimed\", { a: claimed(x), b: m.tiers[x].total })))}\n      <div class=\"toolbar\"><div class=\"filters\" role=\"group\" aria-label=\"${esc(t(\"Show\"))}\">${[[\"all\", \"All\"], [\"claimed\", \"Claimed\"], [\"unclaimed\", \"Nobody has it\"]].map(([key, l]) => `<button type=\"button\" data-f=\"${key}\" aria-pressed=\"${squadShow === key}\">${esc(t(l))}</button>`).join(\"\")}</div></div>\n      <div class=\"medals\">${list.map(b => {\n        const c = b.holders ? null : closest(b);\n        return `<div class=\"medal ${b.holders ? \"have\" : \"missing\"} ${b.tier}\" style=\"--tc:${TIER_COLOR[b.tier]}\"><span class=\"disc\">${b.holders ? L(`${b.holders}/5`) : \"?\"}</span><div><b>${esc(medalName(b.id, b.name))}</b><div class=\"how\">${esc(medalHow(b.id, b.how))}</div>\n          ${holderRow(b, m.squad)}\n          ${c ? `<div class=\"meta\">${esc(t(\"Closest: {name} · {best} of {goal}\", { name: c.nm, best: c.best, goal: c.goal }))}</div><div class=\"bar\"><i style=\"width:${c.pct}%\"></i></div>` : !b.holders ? `<div class=\"meta\">${esc(t(\"Nobody has come close yet.\"))}</div>` : \"\"}</div></div>`;\n      }).join(\"\") || `<div class=\"note\">${esc(t(\"Nothing to show with this filter.\"))}</div>`}</div>`;\n    view.querySelectorAll(\"[data-f]\").forEach(btn => btn.addEventListener(\"click\", () => { squadShow = btn.dataset.f; draw(); }));\n  };\n  draw();\n}\n\nlet medalShow = \"all\";\nasync function tabMedals(box, p, tier) {\n  const m = await api(\"type=medal_case\", 120000);\n  const mine = x => m.badges.filter(b => b.tier === x && b.players[p.name]?.times).length;\n  const draw = () => {\n    const list = m.badges.filter(b => b.tier === tier && (medalShow === \"all\" || (medalShow === \"have\" ? b.players[p.name]?.times : !b.players[p.name]?.times)));\n    box.innerHTML = tierTabs(tier, x => `/p/${slug(p.name)}/medals/${x}`, x => esc(t(\"{a} of {b} unlocked\", { a: mine(x), b: m.tiers[x].total }))) + `\n      <div class=\"toolbar\"><div class=\"filters\" role=\"group\" aria-label=\"${esc(t(\"Show\"))}\">${[[\"all\", \"All\"], [\"have\", \"Unlocked\"], [\"missing\", \"Still to get\"]].map(([key, l]) => `<button type=\"button\" data-f=\"${key}\" aria-pressed=\"${medalShow === key}\">${esc(t(l))}</button>`).join(\"\")}</div></div>\n      <div class=\"medals\">${list.map(b => medalTile(b, p.name)).join(\"\") || `<div class=\"note\">${esc(t(\"Nothing to show with this filter.\"))}</div>`}</div>`;\n    box.querySelectorAll(\"[data-f]\").forEach(btn => btn.addEventListener(\"click\", () => { medalShow = btn.dataset.f; draw(); }));\n  };\n  draw();\n}\nfunction medalTile(b, who) {\n  const me = b.players[who] || { times: 0 };\n  const others = b.holders - (me.times ? 1 : 0);\n  const style = `style=\"--tc:${TIER_COLOR[b.tier]}\"`;\n  const head = `<b>${esc(medalName(b.id, b.name))}</b><div class=\"how\">${esc(medalHow(b.id, b.how))}</div>`;\n  if (me.times) {\n    return `<div class=\"medal have ${b.tier}\" ${style}><span class=\"disc\">×${me.times}</span><div>${head}\n      <div class=\"meta\">${me.first_time ? `${esc(t(\"First on {d}\", { d: day(me.first_time) }))} · ` : \"\"}${esc(b.holders === 1 ? t(\"Only one in the squad\") : t(\"{n} of 5 have it\", { n: b.holders }))}</div></div></div>`;\n  }\n  return `<div class=\"medal missing ${b.tier}\" ${style}><span class=\"disc\" aria-hidden=\"true\">?</span><div>${head}\n    ${me.goal ? `<div class=\"meta\">${esc(t(\"Best so far {a} of {b}\", { a: me.best, b: me.goal }))}</div><div class=\"bar\" role=\"img\" aria-label=\"${esc(t(\"{n}% of the way\", { n: me.pct }))}\"><i style=\"width:${me.pct}%\"></i></div>` : \"\"}\n    <div class=\"meta\">${esc(others ? t(others === 1 ? \"{n} of the squad has it\" : \"{n} of the squad have it\", { n: others }) : t(\"Nobody has it yet\"))}</div></div></div>`;\n}\n\nasync function tabWeek(box, p, which) {\n  const w = await api(`type=weekly_report&player=${encodeURIComponent(p.name)}${which === \"current\" ? \"&week=current\" : \"\"}`, 60000);\n  const seg = `<div class=\"seg\" role=\"group\" aria-label=\"${esc(t(\"Which week\"))}\"><button type=\"button\" data-w=\"current\" aria-pressed=\"${which === \"current\"}\">${esc(t(\"This week\"))}</button><button type=\"button\" data-w=\"last\" aria-pressed=\"${which === \"last\"}\">${esc(t(\"Last week\"))}</button></div>`;\n  box.innerHTML = `<div class=\"head\" style=\"margin-bottom:6px\"><div class=\"num muted\" style=\"font:600 17px var(--cond)\">${L(esc(w.period))}</div>${seg}</div>\n    ${w.games ? `<div class=\"strip\" style=\"grid-template-columns:repeat(4,minmax(0,1fr));margin-top:10px\">\n      <div class=\"stat\"><small>${esc(t(\"Games\"))}</small><b>${w.games}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Record\"))}</small><b>${L(`${w.wins}–${w.losses}`)}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Avg rating\"))}</small><b>${pct(w.avg_rating)}</b></div>\n      <div class=\"stat\"><small>KDA</small><b>${w.kda == null ? \"—\" : Number(w.kda).toFixed(2)}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Kills / deaths / assists\"))}</small><b>${L(`${w.kills}/${w.deaths}/${w.assists}`)}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Hours\"))}</small><b>${w.hours}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Rank points\"))}</small><b style=\"color:${w.rank_points > 0 ? \"var(--win)\" : w.rank_points < 0 ? \"var(--loss)\" : \"inherit\"}\">${L(signed(w.rank_points || 0))}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Valve MVPs\"))}</small><b>${w.mvps || 0}</b></div>\n    </div>\n    ${w.awards_won?.length ? `<h3 style=\"margin:4px 0 10px\">${esc(t(\"Awards this week\"))}</h3><div class=\"row\">${w.awards_won.map(a => `<span class=\"chip\" style=\"font-size:16px;padding:7px 11px\">${esc(tx(a.replace(/^\\S+\\s/, \"\")))}</span>`).join(\"\")}</div>` : \"\"}\n    <div class=\"row\" style=\"margin-top:20px\">\n      <button class=\"btn\" type=\"button\" data-pic=\"${esc(w.week_image_url)}\" data-cap=\"${esc(t(\"{name}'s week\", { name: p.name }))}\">${esc(t(\"Week picture for Discord\"))}</button>\n    </div>` : `<div class=\"note\" style=\"margin-top:12px\">${esc(t(which === \"current\" ? \"{name} hasn't played a game since Friday.\" : \"{name} didn't play a game that week.\", { name: p.name }))}</div>`}`;\n  box.querySelectorAll(\"[data-w]\").forEach(b => b.addEventListener(\"click\", () => navigate(`/p/${slug(p.name)}/week/${b.dataset.w}`)));\n}\n\nfunction shot(src, cap, full) {\n  return `<figure class=\"shot\"><button type=\"button\" data-pic=\"${esc(src)}\" data-cap=\"${esc(cap)}\" data-full=\"${esc(full || src)}\" aria-label=\"${esc(t(\"Open {x}\", { x: cap }))}\">${img(src, cap)}<div class=\"drawing\">${esc(t(\"Drawing…\"))}</div></button>\n    <figcaption><span>${esc(cap)}</span><a href=\"${esc(full || src)}\" target=\"_blank\" rel=\"noopener\">${esc(t(\"Link\"))}</a></figcaption></figure>`;\n}\nfunction tabPictures(box, p) {\n  const q = encodeURIComponent(p.name), A = \"https://api.fairfaxstats.com\";\n  box.innerHTML = `<p class=\"lede\" style=\"margin:0 0 16px\">${esc(t(\"The pictures the Discord bot posts. Use “Link” to copy one into a message.\"))}</p>\n    <div class=\"shots\">\n      ${shot(`/?type=player_card&player=${q}`, t(\"{name}'s card\", { name: p.name }), `${A}/?type=player_card&player=${q}`)}\n      ${shot(`/?type=badge_image&player=${q}&page=1`, t(\"Medal case: Legendary and Rare\"), `${A}/?type=badge_image&player=${q}&page=1`)}\n      ${shot(`/?type=badge_image&player=${q}&page=2`, t(\"Medal case: Uncommon and Common\"), `${A}/?type=badge_image&player=${q}&page=2`)}\n      ${shot(`/?type=week_image&player=${q}&week=current`, t(\"This week\"), `${A}/?type=week_image&player=${q}&week=current`)}\n      ${shot(`/?type=history_image&player=${q}&page=1`, t(\"Match history, page 1\"), `${A}/?type=history_image&player=${q}&page=1`)}\n    </div>`;\n}\n\n// weekly\nconst cluster = names => { const l = (names || []).slice(0, 4); return `<span class=\"cluster n${Math.max(1, l.length)}\" aria-hidden=\"true\">${l.map(nm => img(thumb(photoOf(nm), 192, 192), nm)).join(\"\") || `<span class=\"blank\"></span>`}</span>`; };\nconst awardCard = (a, crown) => `<div class=\"award ${a.shame ? \"shame\" : \"\"} ${crown ? \"crown\" : \"\"}\">${cluster(a.who)}<div><small>${esc(tx(a.title))}</small><b>${esc(tx(a.name || (a.who || []).join(\" & \")))}</b><div><span class=\"big\">${L(esc(a.big ?? \"\"))}</span> <span class=\"detail\">${esc(tx(a.detail))}</span></div></div></div>`;\nasync function viewWeekly(soft, which = \"last\") {\n  const title = t(which === \"current\" ? \"This week so far\" : \"The Fairfax Weekly\");\n  if (!soft) view.innerHTML = `<div class=\"head\"><div><h1>${esc(title)}</h1></div></div>${skeleton(5, 90)}`;\n  const [, r] = await Promise.all([siteData(), api(`type=weekly_report${which === \"current\" ? \"&week=current\" : \"\"}`, 60000)]);\n  const s = r.summary || {}, prev = r.previous_summary;\n  const wr = s.wins + s.losses ? Math.round(100 * s.wins / (s.wins + s.losses)) : null;\n  const delta = key => prev && prev[key] != null && prev[key] !== s[key] ? `<span class=\"delta ${s[key] > prev[key] ? \"up\" : \"down\"}\">${s[key] > prev[key] ? \"▲\" : \"▼\"} ${Math.abs(s[key] - prev[key])}</span>` : \"\";\n  const potw = r.awards.find(a => a.key === \"potw\");\n  const seg = `<div class=\"seg\" role=\"group\" aria-label=\"${esc(t(\"Which week\"))}\"><button type=\"button\" data-w=\"last\" aria-pressed=\"${which === \"last\"}\">${esc(t(\"Last week\"))}</button><button type=\"button\" data-w=\"current\" aria-pressed=\"${which === \"current\"}\">${esc(t(\"This week so far\"))}</button></div>`;\n  const table = (r.squad_table || []).filter(x => x.games).sort((a, b) => (b.avg_rating ?? 0) - (a.avg_rating ?? 0));\n  const period = periodText(r);\n  view.innerHTML = `<div class=\"head\"><div><h1>${esc(title)}</h1><p class=\"lede num\">${esc(t(\"{period} · weeks run Friday to Friday\", { period }))}${r.log_complete === false ? ` · ${esc(t(\"still filling in older games\"))}` : \"\"}</p></div>${seg}</div>\n    ${s.games ? `<div class=\"strip\">\n      <div class=\"stat\"><small>${esc(t(\"Games\"))}</small><b>${n(s.games)}</b>${delta(\"games\")}</div>\n      <div class=\"stat\"><small>${esc(t(\"Record\"))}</small><b>${L(`${n(s.wins)}–${n(s.losses)}`)}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Win rate\"))}</small><b>${wr == null ? \"—\" : L(wr + \"%\")}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Hours\"))}</small><b>${(s.secs / 3600).toFixed(1)}</b></div>\n      <div class=\"stat\"><small>${esc(t(\"Kills\"))}</small><b>${n(s.kills)}</b>${delta(\"kills\")}</div>\n      <div class=\"stat\"><small>${esc(t(\"New medals\"))}</small><b>${n(s.badges)}</b>${delta(\"badges\")}</div>\n    </div>\n    <div class=\"awards\">${potw ? awardCard(potw, true) : \"\"}${r.awards.filter(a => a !== potw).map(a => awardCard(a)).join(\"\")}</div>\n    ${r.funny_awards.length ? `${orn()}<h2>${esc(t(\"Hall of Fame & Shame\"))}</h2><div class=\"awards\">${r.funny_awards.map(a => awardCard(a)).join(\"\")}</div>` : \"\"}\n    ${table.length ? `${orn()}<h2>${esc(t(\"The squad this week\"))}</h2><div class=\"scroll-x\"><table class=\"sqtable\"><thead><tr><th>${esc(t(\"Player\"))}</th><th>${esc(t(\"Games\"))}</th><th>${esc(t(\"Record\"))}</th><th>${esc(t(\"Avg rating\"))}</th><th class=\"hide-s\">KDA</th><th class=\"hide-s\">${esc(t(\"Hours\"))}</th><th>${esc(t(\"Rank pts\"))}</th><th class=\"hide-s\">${esc(t(\"Heroes\"))}</th></tr></thead><tbody>\n      ${table.map(x => `<tr><td><a href=\"/p/${slug(x.name)}/week/${which}\">${img(thumb(photoOf(x.name), 68, 68), x.name)}${esc(x.name)}</a></td><td>${x.games}</td><td>${L(`${x.wins}–${x.games - x.wins}`)}</td><td>${pct(x.avg_rating)}</td><td class=\"hide-s\">${x.kda == null ? \"—\" : Number(x.kda).toFixed(2)}</td><td class=\"hide-s\">${x.hours}</td>\n        <td style=\"color:${x.rank_points > 0 ? \"var(--win)\" : x.rank_points < 0 ? \"var(--loss)\" : \"inherit\"}\">${L(signed(x.rank_points))}</td><td class=\"hide-s\"><span class=\"minis\">${x.top_heroes.map(h => img(thumb(h.hero_image, 52, 52), `${h.hero} ×${h.games}`)).join(\"\")}</span></td></tr>`).join(\"\")}\n      </tbody></table></div>` : \"\"}\n    ${orn()}<h2>${esc(t(\"Pictures for Discord\"))}</h2>\n    <div class=\"shots\">${shot(r.report_image_url, t(\"The weekly report\"), r.report_image_url)}${shot(r.funny_image_url, t(\"Hall of Fame & Shame\"), r.funny_image_url)}</div>`\n    : `<div class=\"note\">${esc(t(which === \"current\" ? \"No squad games since Friday yet. The first game of the week will show up here.\" : \"No squad games were played that week.\"))}</div>`}`;\n  view.querySelectorAll(\"[data-w]\").forEach(b => b.addEventListener(\"click\", () => navigate(`/weekly/${b.dataset.w}`)));\n}\n\n// boards: real tables, the picture is one button away\nconst GROUPS = [[\"standings\", \"Standings\"], [\"records\", \"Records\"], [\"week\", \"This week\"], [\"together\", \"Together\"], [\"medals\", \"Medals\"]];\nfunction boardRows(b) {\n  if (b.kind === \"moments\") return b.rows.length ? `<div class=\"awards\">${b.rows.map(a => awardCard(a)).join(\"\")}</div>` : \"\";\n  if (b.kind === \"pairs\") return b.rows.length ? `<div class=\"lbd\">${b.rows.map((r, i) => `<div class=\"pair ${i < 3 ? \"p\" + (i + 1) : \"\"}\">\n      <span class=\"lb-place\">${i + 1}</span>\n      <span class=\"faces\">${r.people.map(x => img(thumb(x.image, 88, 88), x.hero || x.name)).join(\"\")}</span>\n      <div class=\"info\" style=\"min-width:0\"><b>${esc(r.people.map(x => x.hero ? `${x.name} (${x.hero})` : x.name).join(\" · \"))}</b><span>${L(`${r.wins}–${r.losses}`)}${r.note ? ` · ${esc(tx(r.note))}` : \"\"}</span><div class=\"bar\"><i style=\"width:${r.win_rate}%\"></i></div></div>\n      <div class=\"pct\">${L(r.win_rate + \"%\")}<small>${esc(t(\"win rate\"))}</small></div></div>`).join(\"\")}</div>` : \"\";\n  const live = b.rows.filter(r => !r.empty);\n  if (!live.length) return \"\";\n  return `<div class=\"lbd\">${b.rows.map((r, i) => {\n    const place = r.empty ? \"–\" : i + 1;\n    const tag = r.match_id ? \"a\" : \"div\";\n    return `<${tag} class=\"lb-row ${!r.empty && i < 3 ? `p${i + 1}` : \"\"} ${!r.empty && i === 0 ? \"top\" : \"\"} ${r.empty ? \"empty\" : \"\"}\" ${r.match_id ? `href=\"${matchHref(r.match_id, r.name)}\"` : \"\"}>\n      <span class=\"lb-place\">${place}</span>\n      <span class=\"lb-face\">${img(thumb(r.photo, 112, 112), r.name)}${r.hero_image ? img(thumb(r.hero_image, 52, 52), \"\", \"hero\") : \"\"}</span>\n      <span class=\"lb-who\"><b>${esc(r.name)}</b>${r.foot ? `<span>${esc(tx(r.foot))}</span>` : \"\"}</span>\n      <span class=\"lb-chips\">${r.tiers ? `<span class=\"tiers-mini\">${r.tiers.map(x => `<span><span class=\"dot\" style=\"background:${TIER_COLOR[x.tier]}\"></span>${L(`${x.have}/${x.of}`)}</span>`).join(\"\")}</span>` : \"\"}${(r.chips || []).map(([l, v]) => `<span class=\"chip\">${esc(tx(l))} <b>${L(esc(tx(String(v))))}</b></span>`).join(\"\")}</span>\n      <span class=\"lb-value\"><small>${esc(tx(r.label))}</small><b class=\"${r.text ? \"text\" : \"\"} ${r.tone || \"\"}\">${r.badge ? `<img src=\"${esc(r.badge)}\" alt=\"\" loading=\"lazy\" onerror=\"this.remove()\">` : \"\"}${r.grade ? seal(r.grade, r.grade_color) : \"\"}${r.text ? esc(tx(r.value)) : L(esc(r.value))}</b>${r.pct != null && !r.empty ? `<div class=\"bar\"><i style=\"width:${Math.round(100 * r.pct)}%\"></i></div>` : \"\"}</span>\n    </${tag}>`; }).join(\"\")}</div>`;\n}\nasync function viewBoards(soft, key) {\n  const intro = `<div class=\"head\"><div><h1>${esc(t(\"Boards\"))}</h1><p class=\"lede\">${esc(t(\"The squad's leaderboards, with the numbers behind the bot's pictures.\"))}</p></div></div>`;\n  const panel = $(\"#board-panel\");\n  if (soft && panel) panel.style.opacity = \".55\";\n  else view.innerHTML = intro + `<div class=\"boards\"><div></div><div id=\"board-panel\">${skeleton(5, 80)}</div></div>`;\n  const [, b] = await Promise.all([siteData(), api(`type=site_board&board=${encodeURIComponent(key || \"squad\")}`, 60000)]);\n  const [title, sub] = boardText(b.key);\n  const list = `<nav class=\"board-list\" aria-label=\"${esc(t(\"Boards\"))}\">${GROUPS.map(([g, gl]) => { const items = b.boards.filter(x => x.group === g); return items.length ? `<h4>${esc(t(gl))}</h4>${items.map(x => `<a href=\"/boards/${x.key}\" ${x.key === b.key ? 'aria-current=\"page\"' : \"\"}>${esc(boardText(x.key)[0])}</a>`).join(\"\")}` : \"\"; }).join(\"\")}</nav>`;\n  const body = boardRows(b) || `<div class=\"note\">${esc(t(\"No numbers for this board yet. They fill in as games are played.\"))}</div>`;\n  const content = `<div id=\"board-panel\"><div class=\"head\" style=\"margin-bottom:16px\"><div><h2 style=\"margin:0\">${esc(title)}</h2><p class=\"lede\" style=\"margin-top:4px\">${esc(sub)}</p></div>\n      <button class=\"btn\" type=\"button\" data-pic=\"${esc(b.picture)}\" data-cap=\"${esc(title)}\" data-full=\"${esc(b.picture)}\">${esc(t(\"Picture for Discord\"))}</button></div>${body}</div>`;\n  if (soft && $(\"#board-panel\") && $(\".board-list\")) {\n    $(\".board-list\").outerHTML = list;\n    $(\"#board-panel\").outerHTML = content;\n  } else view.innerHTML = intro + `<div class=\"boards\">${list}${content}</div>`;\n  const cur = $(\".board-list a[aria-current]\");\n  if (cur && matchMedia(\"(max-width: 1000px)\").matches) cur.scrollIntoView({ inline: \"center\", block: \"nearest\" });\n}\n\n// ---------- router: real addresses (fairfaxstats.com/weekly, /p/teacup/medals …) ----------\nlet token = 0, lastSection = null;\nconst sectionOf = parts => { const top = parts[0] || \"\"; return top === \"p\" ? `p:${(parts[1] || \"\").toLowerCase()}` : top === \"match\" ? `match:${parts[1]}` : top === \"site\" ? \"\" : top; };\nfunction navigate(href, replace) {\n  try { history.replaceState({ ...(history.state || {}), y: scrollY }, \"\"); } catch (e) {}\n  if (replace) history.replaceState({ y: 0 }, \"\", href); else history.pushState({ y: 0 }, \"\", href);\n  route();\n}\nasync function route(restoreY) {\n  const parts = location.pathname.split(\"/\").filter(Boolean).map(decodeURIComponent);\n  const top = parts[0] === \"site\" ? \"\" : (parts[0] || \"\");\n  const section = sectionOf(parts);\n  const soft = section === lastSection;          // same page, different tab/filter: keep the scroll position\n  lastSection = section;\n  const tab = top === \"match\" ? \"games\" : top === \"p\" ? \"home\" : top || \"home\";\n  document.querySelectorAll(\".tabs a\").forEach(a => { if (a.dataset.tab === tab) a.setAttribute(\"aria-current\", \"page\"); else a.removeAttribute(\"aria-current\"); });\n  const me = ++token;\n  if (!soft && restoreY == null) window.scrollTo({ top: 0 });\n  if (!soft) { delete view.dataset.file; }\n  try {\n    if (top === \"p\" && parts[1]) await viewPlayer(soft, parts[1], parts[2], parts[3]);\n    else if (top === \"games\") await viewGames(soft);\n    else if (top === \"match\" && parts[1]) await viewMatch(soft, parts[1], parts[2]);\n    else if (top === \"medals\") await viewMedals(soft, parts[1]);\n    else if (top === \"weekly\") await viewWeekly(soft, parts[1] === \"current\" ? \"current\" : \"last\");\n    else if (top === \"boards\") await viewBoards(soft, parts[1]);\n    else await viewHome(soft);\n    const titles = { games: \"Squad games\", medals: \"Medals\", weekly: \"Weekly\", boards: \"Boards\", match: \"Scoreboard\" };\n    document.title = `${top === \"p\" && parts[1] ? parts[1] + \" · \" : titles[top] ? t(titles[top]) + \" · \" : \"\"}Fairfax Squad Ledger`;\n    if (restoreY != null && me === token) window.scrollTo({ top: restoreY });\n  } catch (e) {\n    if (me !== token) return;\n    view.innerHTML = errorBox(e);\n  }\n}\n// in-site links change the page without reloading\ndocument.addEventListener(\"click\", e => {\n  const pic = e.target.closest(\"[data-pic]\");\n  if (pic) { e.preventDefault(); openPicture(pic.dataset.pic, pic.dataset.cap, pic.dataset.full); return; }\n  const lang = e.target.closest(\"[data-lang]\");\n  if (lang) {\n    if (lang.dataset.lang === LANG) return;\n    LANG = lang.dataset.lang;\n    try { localStorage.setItem(\"ffx-lang\", LANG); } catch (err) {}\n    applyLang(); setStatus(site);\n    lastSection = sectionOf(location.pathname.split(\"/\").filter(Boolean)); // redraw in place, same scroll\n    route();\n    return;\n  }\n  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;\n  const a = e.target.closest(\"a[href]\");\n  const row = !a && e.target.closest(\"tr[data-href]\");\n  const href = a ? a.getAttribute(\"href\") : row ? row.dataset.href : null;\n  if (!href || !href.startsWith(\"/\") || href.startsWith(\"//\") || href.startsWith(\"/?\") || (a && (a.target || a.hasAttribute(\"download\")))) return;\n  if (a && a.hasAttribute(\"disabled\")) { e.preventDefault(); return; }\n  e.preventDefault();\n  if (href !== location.pathname) navigate(href);\n});\nview.addEventListener(\"click\", e => { if (e.target.closest(\"[data-retry]\")) { memo.clear(); site = null; lastSection = null; route(); } });\nview.addEventListener(\"keydown\", e => {\n  const tt = e.target.closest(\"[data-pic][tabindex]\");\n  if (tt && (e.key === \"Enter\" || e.key === \" \")) { e.preventDefault(); openPicture(tt.dataset.pic, tt.dataset.cap, tt.dataset.full); }\n});\nwindow.addEventListener(\"popstate\", e => { lastSection = null; route(e.state?.y ?? 0); });\nif (\"scrollRestoration\" in history) history.scrollRestoration = \"manual\";\n// old links like ...#/weekly still work\nif (location.hash.startsWith(\"#/\")) history.replaceState({ y: 0 }, \"\", location.hash.slice(1));\napplyLang();\n// keep the status line honest while the page stays open\nsetInterval(() => { siteData(true).catch(() => {}); }, 120000);\nroute();\n})();\n\n</script>\n</body>\n</html>\n";

// ============================================================
// WORKER EXECUTION MODULE
// ============================================================
export default {
  // --- PROACTIVE BACKGROUND CRON ---
  // The absolute core of the Cache-First architecture. Runs every X minutes.
  async scheduled(event, env, ctx) {
    useApiKey(env);
    const cronStartedAt = Date.now();
    await ensureOfficialHeroArt(env, ctx);
    // new squad games -> badge index -> automatic Discord posts (S-tier / Rare / Legendary)
    let cronIdx = null;
    try { const idx = await updateBadgeIndex(env, ctx, 0); cronIdx = idx; await runGamePosts(env, ctx, idx); await runWeeklyPost(env, ctx, idx); await warmHistoryForNewGames(env, ctx, idx); await prefillImageSlots(env); } catch (e) { log("GAME POST ERR", e.message); }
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
          await maybeAnnounceRankChange(id, history, env);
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

      // Best-game scan: a few bulk pages per run until the whole history is
      // rated, then just the new games.
      try { await scanBestGames(env, 2); } catch (e) { log("BEST SCAN ERR", e.message); }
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
        players: squadIds.length
      };
      // At most one write per hour (or when something failed).
      try {
        const prev = JSON.parse((await kvBinding.get("_meta:cron_status")) || "null");
        if (!prev || cronStartedAt - prev.last_run_ts > 55 * 60 * 1000 || status.tasks_failed || status.error) {
          await kvBinding.put("_meta:cron_status", JSON.stringify(status));
        }
      } catch (e) { log("CRON META ERR", e.message); }
    }
  },

  // --- DISCORD / BOTGHOST REQUEST HANDLER ---
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    useApiKey(env);
    await ensureOfficialHeroArt(env, ctx);

    const url = new URL(request.url);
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
    // THE WEBSITE: https://fairfaxstats.com/ (and every page under it, e.g. /weekly, /p/teacup).
    // On api.fairfaxstats.com the root stays the bot's JSON; only the site's own page paths show the site there.
    if (!reqType && !accountId && (request.method === "GET" || request.method === "HEAD")
      && (SITE_HOSTS.has(url.hostname) || SITE_PATH.test(url.pathname))) {
      return await handleSite("site", url, env, ctx, {});
    }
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
    if (mode === "site" || mode === "site_data" || mode === "medal_case" || mode === "match_data" || mode === "site_board") {
      return await handleSite(mode, url, env, ctx, RESPONSE_HEADERS);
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
      const r = await scanBestGames(env, 4);
      return new Response(JSON.stringify(r), { headers: { ...RESPONSE_HEADERS, "Cache-Control": "no-store" } });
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
      const bucket = `${Math.floor(Date.now() / 300000)}g${num((await updateBadgeIndex(env, ctx, -1).catch(() => null))?.cursor)}`;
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
      const svgCacheKey = `svg_handoff:${resolvedMatchId}:${viewerAccountId || "none"}:${layout}:${CONFIG.CACHE_VERSION}`;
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
        const idx = await updateBadgeIndex(env, ctx, -1);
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
        let unrankedHeroRes = { totals: null, error: "Skipped" }; // standard-mode (unranked) per-hero wins, for eligibility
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
        if (fetchEligibility) {
          tasks.push(getEndpointData(`herostats:unranked:${accountId}`, heroStatsUrl(accountId, "&match_mode=unranked"), CONFIG.TTL.STATS, env, ctx, false, slimHeroStatsRows)
            .then(r => { unrankedHeroRes = { totals: r.data ? (aggregateHeroStatsRows(r.data)[accountId] ?? emptyAccountTotals()) : null, error: r.error }; }));
        }
        if (fetchMates) tasks.push(getEndpointData(`mates:v2:${accountId}`, matesUrl(accountId), CONFIG.TTL.MATES, env, ctx, false, slimMateStats).then(r => mateStatsRes = r));
        if (fetchRank || fetchCard) tasks.push(getRankRaw(accountId, env, ctx).then(r => rankRes = r));
        if (fetchWeakness && SQUAD_MAP[accountId]) {
          tasks.push(getCachedLeaderboard('weekly_recap', env, ctx).then(board => { weeklyEntry = (board || []).find(m => m.account_id === accountId) || null; }).catch(() => {}));
        }
        // Plain KV reads (cron-maintained, never live-fetched here).
        const kvBinding = env.DEADLOCK_KV || env.KV;
        if (fetchRankHistory && kvBinding) tasks.push(kvBinding.get(`rank_history:${accountId}`).then(raw => { rankHistoryRaw = raw ? JSON.parse(raw) : []; }).catch(() => { rankHistoryRaw = []; }));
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
            records: computeMatchRecords(extractMatchList(historyRes.data)),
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
                const idx = await updateBadgeIndex(env, ctx, -1);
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
                payload.ranked_eligibility = computeRankedEligibility(historyRes.data);

                // Second opinion from /players/hero-stats?match_mode=unranked:
                // per-hero Standard wins counted from parsed match data
                // (independent of the match-history list). Flagged, not merged.
                const alreadyEligibleIds = new Set(payload.ranked_eligibility.eligible_heroes.map(h => String(h.hero_id)));
                const likelyEligibleUnconfirmed = (unrankedHeroRes.totals?.heroes ?? [])
                  .filter(h => h.wins >= 15 && !alreadyEligibleIds.has(String(h.hero_id)))
                  .map(h => ({ hero_id: h.hero_id, hero_name: h.hero, emoji: heroEmojiTag(h.hero_id), standard_wins_hero_stats: h.wins }))
                  .sort((x, y) => y.standard_wins_hero_stats - x.standard_wins_hero_stats);
                payload.ranked_eligibility.likely_eligible_unconfirmed_heroes = likelyEligibleUnconfirmed;
                payload.ranked_eligibility.likely_eligible_note = likelyEligibleUnconfirmed.length > 0
                  ? `${likelyEligibleUnconfirmed.length} more hero(es) have 15+ Standard wins in /players/hero-stats but not in the match-history count - very likely already unlocked in-game.`
                  : null;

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