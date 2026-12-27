
(() => {
"use strict";
const EN_BOARD = { book: ["Record book", "Every squad record, who holds it, and how close the rest of us are."],
  squad: ["The squad", "Rank, average rating, medals and best game this week"],
  rank: ["Rank standings", "Current rank this season"],
  peak: ["Season peak", "Highest rank each player has reached this season"],
  movement: ["Rank movement", "Rank points gained or lost in the last 7 days"],
  best_game: ["Best game ever", "Highest-rated game on record"],
  kill_record: ["Most kills in a game", "Most kills in a single game"],
  assist_record: ["Most assists in a game", "Most assists in a single game"],
  stats: ["Lifetime numbers", "All-time numbers, ranked by most kills in one game"],
  commends: ["MVP awards", "End-of-game MVP awards, all time"],
  weekly_stats: ["Last 7 days", "Rolling last seven days"],
  weekly_recap: ["Weekly recap", "Last Friday to Friday"],
  squad_carry: ["Squad carry", "Best player in squad wins this week"],
  weekly_moments: ["Weekly moments", "The games worth remembering since Friday"],
  lineup: ["Best lineups", "Groups of 3 or more who queued together, by win rate"],
  synergy: ["Best hero pairs", "Two of you, one hero each, by win rate"],
  badges: ["Medal points", "Medal points: Legendary 50, Rare 15, Uncommon 5, Common 1"]
};
// words that arrive from the worker inside data
const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const TIERS = ["legendary", "rare", "uncommon", "common"];
const TIER_NAME = { legendary: "Legendary", rare: "Rare", uncommon: "Uncommon", common: "Common" };
// colours that stand for something; teacup can mix his own in the office (PAINT in server/house.mjs), and then they are mixed again
const TIER_COLOR = {}, TEAM_COLOR = {}, LANE_COLOR = {}, SLOT_COLOR = {}, VS_COLOR = [], inked = (k0, was) => self.$site?.paint?.[k0] || was;
function inks() {
  Object.assign(TIER_COLOR, { legendary: inked("legendary", "#B8862B"), rare: inked("rare", "#A3262A"), uncommon: inked("uncommon", "#2C4F8F"), common: inked("common", "#2F6B4A") });
  Object.assign(TEAM_COLOR, { 0: inked("team0", "#C9A227"), 1: inked("team1", "#2B6FA8") }); Object.assign(LANE_COLOR, { Yellow: inked("yellow", "#C9A227"), Blue: inked("blue", "#2B6FA8"), Green: inked("green", "#3D8B4F") });
  Object.assign(SLOT_COLOR, { weapon: inked("weapon", "#DE8A1F"), vitality: inked("vitality", "#4F9F3C"), spirit: inked("spirit", "#8F55D8") }); Object.assign(VS_COLOR, [inked("vs0", "#C9A227"), inked("vs1", "#2B6FA8")]);
}
inks();
const LIGHT_SEALS = ["#A8A8A8", "#F2B705", "#18C8F0"];

// ---------- language ----------
const LANG = "en";
// what teacup changed in the office (words, pictures, sounds, colours...); the server puts it in the page. See server/admin.mjs
const SITE = self.$site || {}, FRAMED = self !== self.top;                          // FRAMED: this page is being looked at from inside the office
if (FRAMED) { SITE.rec = new Map(); self.Element.prototype.scrollIntoView = () => {}; }   // that would scroll the office around it as well
const rule = (key, was) => SITE.nums?.[key] ?? was;                                // one of the house rules, or how the site was built
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? "");
// interface text, or teacup's own words for it. While words are being changed on the page itself, every text says which one it came from
const t = (s, v = {}) => { const r = fill(SITE.words?.[s] ?? s, v); SITE.rec?.set(r.trim(), s); return r; };
const tx = s => s;                                                                 // words that come with the data
const noAnswer = r => t("The server answered {n}. Try again in a minute.", { n: r.status });
const medalSays = (id, f, was) => { const r = SITE.medals?.[id]?.[f] || was; SITE.rec?.set(String(r).trim(), { part: "medals", id, f, was }); return r; };
const medalName = (id, en) => medalSays(id, "n", (typeof MEDAL_ITEM !== "undefined" && MEDAL_ITEM[id]) || en);
const medalHow = (id, en) => medalSays(id, "d", en);
const boardText = key => (EN_BOARD[key] || [key, ""]).map(x => x && t(x));
function applyLang() {
  document.documentElement.lang = LANG;
  document.documentElement.dir = "ltr";
  document.querySelectorAll("[data-t]").forEach(el => { el.textContent = t(el.dataset.t); });
  document.querySelectorAll("[data-tl]").forEach(el => el.setAttribute(el.tagName === "IMG" ? "alt" : "aria-label", t(el.dataset.tl)));
  $("#foot-src").innerHTML = `${esc(t("Match data from"))} <a href="https://deadlock-api.com" rel="noopener">${esc(t("deadlock-api.com"))}</a>. ${esc(t("Ratings and medals are worked out by this ledger. A fan site, not affiliated with Valve."))}`;
}

// ---------- helpers ----------
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const L = s => `<bdi dir="ltr">${s}</bdi>`;              // numbers like "9 / 4 / 6" kept together
const n = v => Number(v ?? 0).toLocaleString("en-US");
const k = v => { v = Number(v || 0); return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : n(v); };
const signed = v => `${v > 0 ? "+" : ""}${v}`;
// the squad's own pictures (the PNG files next to worker.js) are part of the site, already small: whole, or a square from the
// top for the round and square icons. tools/build.mjs makes them; anything else is shrunk by wsrv.nl
const OURS = /^https:\/\/raw\.githubusercontent\.com\/teacup4k\/deadlock-proxy\/refs\/heads\/main\/([^?#]+)\.png/, GAME_ART = /^https:\/\/assets-bucket\.deadlock-api\.com\/assets-api-res\/images\/heroes\/(\w+)\.(?:png|webp)/;
const SAME = new Set("__SAME_ART__".split(" "));   // the game's own hero pictures that look exactly like ours
const oursName = u => { const m = OURS.exec(u || ""); if (m) return decodeURIComponent(m[1]).replace(/[^\w-]+/g, "_"); const g = GAME_ART.exec(u || ""); return g && SAME.has(g[1]) ? g[1] : null; };
// a picture teacup put another one in place of
const swapped = k => { const f = SITE.pics?.[k]; return f ? `/site/file/${f.slice(4)}` : null; };
const own = (u, cut = "") => { const nm = oursName(u), x = SITE.pics && swapped(nm || u); return x ? x : nm ? `__ART__${nm}${cut}.webp` : u; };
// the name a picture on the page goes by: ours by the file, anything else by its address
const picName = src => { let u = src || ""; const w = /^https:\/\/wsrv\.nl\/\?url=([^&]+)/.exec(u); if (w) u = decodeURIComponent(w[1]); return u.startsWith("__ART__") ? u.slice("__ART__".length).replace(/(-[sq])?\.\w+$/, "") : oursName(u) || u.replace(/[?#].*$/, ""); };
const thumb = (u, w, h) => !u ? "" : SITE.pics && swapped(oursName(u) || u) ? swapped(oursName(u) || u) : oursName(u) ? own(u, h && w / h > .95 ? (w > 150 ? "-q" : "-s") : "") : `https://wsrv.nl/?url=${encodeURIComponent(u)}&w=${w}${h ? `&h=${h}&fit=cover&a=top` : ""}&output=webp&q=82`;
const day = t0 => new Date(t0 * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const ago = t0 => {
  if (!t0) return "";
  const s = Math.max(0, Date.now() / 1000 - t0);
  const m = Math.max(1, Math.round(s / 60)), h = Math.round(s / 3600), d = Math.round(s / 86400);
  if (s < 3600) return t("{n} min ago", { n: m });
  if (s < 86400) return t("{n} h ago", { n: h });
  return d < 31 ? t(d === 1 ? "{n} day ago" : "{n} days ago", { n: d }) : day(t0);
};
const slug = name => encodeURIComponent(String(name).toLowerCase());
const img = (src, alt, cls = "") => src ? `<img src="${esc(src)}" alt="${esc(alt)}" ${cls ? `class="${cls}"` : ""} loading="lazy" decoding="async" onload="this.classList.add('ready')" onerror="this.style.visibility='hidden'">` : `<span class="blank" aria-hidden="true"></span>`;
const pct = v => v == null ? "—" : L(`${Number(v).toFixed(1)}%`);
const seal = (g, c) => g ? `<span class="grade" dir="ltr" style="background:${esc(c || "#3A2E21")};color:${LIGHT_SEALS.includes(c) ? "#1C140D" : "#FFFDF7"}">${esc(g)}</span>` : "";
const resWord = r => t(r === "win" ? "Win" : r === "loss" ? "Loss" : r === "not_scored" ? "Not scored" : "Squad vs squad");
// A game Valve didn't score (someone on the team left, so the loss was forgiven) was played, but it is
// neither a win nor a loss: it stays out of every record, win rate and streak, like in game.
const scored = r => !r.ns;
const resOf = r => r.ns ? "ns" : r.won ? "win" : "loss";
const resTxt = r => t(r.ns ? "Not scored" : r.won ? "Win" : "Loss");

// ---------- the rest of this script comes in parts ----------
// tools/build.mjs cuts the script up. What the front page needs is in app.js; every other page has a part of its own, with its
// styles, fetched the first time the page is opened (or a moment before: see warm). A function that lives in a part is called like
// any other, it just answers with a promise: $go fetches the part and calls it. $x is how a part reaches the things in app.js.
const BUILD = "__VERSION__", FILES = "__FILES__", PARTS = "__PARTS__", $x = Object.create(null), $fn = {}, $got = {};
const addFile = (tag, set) => new Promise((ok, no) => { const el = document.createElement(tag); el.onload = ok; el.onerror = () => { el.remove(); no(new Error("part")); }; Object.assign(el, set); document.head.append(el); });
// a file that isn't there: most likely a new version went live while this page was open. Its files have new names, so take the new page
// (once in half a minute, so it can never go round in circles)
const lostFile = async () => {
  const v = await fetch("/?type=version").then(r => r.json()).catch(() => null);
  let last = Date.now(); try { last = Number(sessionStorage.getItem("ffx-took")) || 0; sessionStorage.setItem("ffx-took", String(Date.now())); } catch (e) {}
  if (v && `${v.worker_version}.${v.site_build}` !== BUILD && Date.now() - last > 30000) { location.reload(); return new Promise(() => {}); }
  throw new Error(t("This page couldn't be fetched. Check your connection and try again."));
};
const part = nm => $got[nm] ||= (async () => {
  const P = PARTS[nm];
  try { await Promise.all([...(P.on || []).map(part), addFile("script", { src: P.js }), P.css && addFile("link", { rel: "stylesheet", href: SITE.css?.[P.css] || P.css })]); }
  catch (e) { delete $got[nm]; await lostFile(); }
  const [open, shared] = self.$parts[nm]($x);
  Object.assign($fn, open); Object.defineProperties($x, Object.getOwnPropertyDescriptors(shared));
})();
function $go(nm, fn, a) {
  if ($fn[fn]) return $fn[fn](...a);
  const me = token, page = fn.startsWith("view"), wait = page ? setTimeout(() => { if (me === token) view.innerHTML = skeleton(4, 120); }, 220) : 0;
  return part(nm).finally(() => clearTimeout(wait)).then(() => page && me !== token ? undefined : $fn[fn](...a));   // somebody who has moved on isn't pulled back
}

// ---------- the data ----------
// What the pages showed last time is kept on this device (the shelf), so a page opens at once with what we already knew. The fresh
// answer is fetched behind it, and when something really changed the page is drawn again where it stands.
//   api(q)          what we have, newer than ttl; an older copy is handed over right away and renewed behind it
//   api(q, 0)       always asks the server
//   forget(q)       after a change of our own: the old copy is gone, the next api(q) waits for the server
const SHELF = "ffx-data-1";   // another number when the answers change shape
const KEEP = /^type=(site_data|memories|history_all|medal_case|weekly_report|items_lib|site_board|almanac|player_stats|broker|wave_ref|match_data|hero_kit)(&|$)/;
const memo = new Map(), flying = new Map(), shelf = "caches" in window && !/Lighthouse/.test(navigator.userAgent) ? caches.open(SHELF).catch(() => null) : Promise.resolve(null);
const shelfKey = q => `/kept?${q.replace(/&b=[^&]*/, "")}`, same = x => x.replace(/"(generated_at|updated_at|checked_at|age_s)":\d+,?/g, "");
// ---- games off the books: teacup took them out, so they give no medals and count on no board (worker.js, offGames) ----
// SITE.off = { match id: { r: why, at } }. The answers it makes a difference to are asked for with the key of the games we know about.
const OFF_DATA = /^type=(site_data|medal_case|weekly_report|site_board|almanac|match_data|off_games)\b/, isOff = id => !!SITE.off?.[id];
const offQ = q => OFF_DATA.test(q) ? `&off=${offKey(SITE.off) || 0}` : "";
function offTake(off) { if (!off || offKey(off) === offKey(SITE.off)) return false; SITE.off = off; for (const q of [...memo.keys()]) if (OFF_DATA.test(q) && !q.startsWith("type=site_data")) forget(q); return true; }
// teacup switched some: whatever is on this page about them is asked for again
const offNews = off => { if (offTake(off || {})) { forget("type=site_data"); siteData(true).catch(() => {}); } };
const offWhy = id => SITE.off?.[id]?.r || "", offTag = id => isOff(id) ? `<span class="mode nocount" title="${esc(t("No medals and no boards from this one"))}">${esc(t("Doesn't count"))}</span>` : "";
async function grab(q) {
  if (flying.has(q)) return flying.get(q);
  const p = (async () => {
    let res, text, body;
    try { res = await fetch(`/?${q}${offQ(q)}`); }
    catch (e) { throw new Error(t("The ledger couldn't be reached. Check your connection and try again.")); }
    try { text = await res.text(); body = JSON.parse(text); } catch (e) { throw new Error(noAnswer(res)); }
    if (!res.ok || body?.error) throw new Error(t(body?.error || noAnswer(res)));
    const was = memo.get(q); memo.set(q, { t: Date.now(), data: body, text: KEEP.test(q) ? same(text) : null });
    if (q === "type=site_data") document.cookie = "ffx_k=1;path=/;max-age=1814400;samesite=lax";   // tells the server this browser already has something to show
    if (KEEP.test(q) && !(body.week_ready === false)) shelf.then(c => c?.put(shelfKey(q), new Response(text, { headers: { "X-T": String(Date.now()), "X-O": offQ(q), "Content-Type": "application/json" } }))).catch(() => {});
    if (q === "type=site_data") siteTake(body);
    return { data: body, changed: !!was && was.text !== same(text) };
  })().finally(() => flying.delete(q));
  flying.set(q, p); return p;
}
async function kept(q) {
  if (!KEEP.test(q)) return null;
  try { const r = await (await shelf)?.match(shelfKey(q)); if (!r || (OFF_DATA.test(q) && (r.headers.get("X-O") || "&off=0") !== offQ(q))) return null; const at = Number(r.headers.get("X-T")) || 0, text = await r.text(); return Date.now() - at < 21 * 864e5 ? { t: at, data: JSON.parse(text), text: same(text) } : null; } catch (e) { return null; }
}
async function api(q, ttl = 60000, good) {
  let hit = memo.get(q);
  if (!hit && ttl) { hit = await kept(q); if (memo.has(q)) hit = memo.get(q); else if (hit) memo.set(q, hit); }
  if (hit && Date.now() - hit.t < ttl) return hit.data;
  if (hit && ttl) { if (!good?.(hit.data, Date.now() - hit.t)) grab(q).then(r => { if (r.changed) redraw(); }).catch(() => {}); return hit.data; }
  return (await grab(q)).data;
}
// A finger is on a link, or the mouse rests on it: get the page's part and its data now, and it's there when the click comes
const WARM = { games: ["games"], medals: ["medals", "type=medal_case"], weekly: ["weekly", "type=weekly_report"], boards: ["boards", "type=site_board&board=squad"], items: ["items"], memories: ["memories", "type=memories"], play: ["party"], yearbook: ["book", "type=almanac"], vs: ["vs"], match: ["match"], p: ["player"], b: ["builds"] };
function warm(a) {
  if (!a || a.origin !== location.origin || a.pathname === location.pathname) return;
  const [x, y] = a.pathname.split("/").filter(Boolean), w = x === "items" && y === "build" ? ["builds"] : WARM[x]; if (!w) return;
  part(w[0]).catch(() => {}); const qs = w.slice(1);
  if (x === "match" && /^\d+$/.test(y || "")) qs.push(`type=match_data&match_id=${y}`); if (x === "boards" && y) qs[0] = `type=site_board&board=${encodeURIComponent(y === "book" ? "kill_record" : y)}`;
  if (x === "yearbook" && /^20\d\d$/.test(y || "")) qs[0] = `type=almanac&year=${y}`;
  if (x === "p" && y) { const p = player(decodeURIComponent(y)); if (p) hxAll(p.name).catch(() => {}); }
  for (const q of qs) api(q).catch(() => {});
}
{ let over = 0; document.addEventListener("pointerover", e => { if (e.pointerType !== "mouse") return; clearTimeout(over); const a = e.target.closest?.("a[href]"); if (a) over = setTimeout(warm, 70, a); }, { passive: true });
  document.addEventListener("touchstart", e => warm(e.target.closest?.("a[href]")), { passive: true, capture: true }); }
// with nothing else to do, fetch the other pages' parts, so they open at once (not on a phone that saves data)
function warmAll() {
  if (navigator.connection?.saveData || /2g/.test(navigator.connection?.effectiveType || "")) return;
  const files = ["common", "player", "match", "games", "medals", "boards", "weekly", "memories", "items", "party", "codename", "book", "vs", "builds", "door", ...Object.keys(PARTS).filter(nm => nm.includes("-"))].flatMap(nm => PARTS[nm] ? [PARTS[nm].js, PARTS[nm].css] : []).filter(Boolean).concat(SFX.on ? FILES["snd-ui"] : []);
  const idle = window.requestIdleCallback || (f => setTimeout(f, 300)), next = () => { const u = files.shift(); if (u) fetch(u, { priority: "low" }).then(r => r.arrayBuffer()).catch(() => { files.length = 0; }).finally(() => idle(next)); };
  idle(next); document.fonts?.load('40px "UnifrakturMaguntia"').catch(() => {});
}
addEventListener("load", () => setTimeout(warmAll, 2500));
function forget(q) { if (q) { memo.delete(q); shelf.then(c => c?.delete(shelfKey(q))).catch(() => {}); } else { memo.clear(); if ("caches" in window) caches.delete(SHELF).catch(() => {}); } }
// Something changed behind the page: draw it again where it stands, once everything that was asked for is here. Not under
// somebody's hands: a page that has been used, or has a window open over it, keeps what it shows until the next visit.
let redrawT = 0, touched = false;
const REDRAW = /^\/($|games|memories|medals(?!\/edit)|weekly|boards|p\/|vs|yearbook(?!(\/\d+)?\/book)|items(\/(broker|christmas))?\/?$)/;
function redraw() { clearTimeout(redrawT); redrawT = setTimeout(() => { if (flying.size && !flying.has("type=live")) return redraw(); if (!touched && !SB.on && REDRAW.test(location.pathname) && !document.querySelector("dialog[open]") && !document.hidden) route(); }, 80); }
for (const e of ["pointerdown", "keydown"]) view.addEventListener(e, () => { touched = true; }, { passive: true });
// a loading picture only when there's nothing to show within a blink
const waitWith = html => { const was = view.firstElementChild, me = token; setTimeout(() => { if (me === token && view.firstElementChild === was) view.innerHTML = html; }, was ? 140 : 70); };

// WHAT NOBODY SEES STANDS STILL: animated parts further than a finger's width off the screen are paused
const stillEye = "IntersectionObserver" in window ? new IntersectionObserver(es => { for (const e of es) e.target.classList.toggle("still", !e.isIntersecting); }, { rootMargin: "60px" }) : null;
const STILL = ".roster>.op,.lgs,.pl-card,.case.velvet,.slot.legendary,.ident,.skel";
let stillT = 0;
function watchStill() { stillT = 0; view.querySelectorAll(STILL).forEach(el => { if (el.eyed) return; el.eyed = true; stillEye.observe(el); }); }
if (stillEye) new MutationObserver(() => { stillT ||= setTimeout(watchStill, 250); }).observe(view, { childList: true, subtree: true });

let site = null;
function siteTake(d) { site = d; offTake(d.off); syncMedalItems(site.medal_items); setStatus(site); meChip(); }
async function siteData(force) {
  if (force) return (await grab("type=site_data")).data;
  if (!site) { const d = await api("type=site_data", 30000); if (!site) siteTake(d); }
  return site;
}
function setStatus(d) {
  const t0 = d?.newest_game_at, s = $("#status");
  if (!t0) { s.innerHTML = `<i></i>${esc(t("No squad games found yet"))}`; return; }
  const age = Date.now() / 1000 - t0;
  s.innerHTML = `<i class="${age < 3 * 3600 ? "st-live" : age > 36 * 3600 ? "st-stale" : ""}"></i>${esc(t("Newest squad game {t}", { t: ago(t0) }))}`;
}
const player = name => site?.players.find(p => p.name.toLowerCase() === String(name).toLowerCase());
const photoOf = name => player(name)?.photo;

function skeleton(lines = 4, h = 64) {
  return `<div class="games" aria-hidden="true">${Array.from({ length: lines }, () => `<div class="skel" style="height:${h}px"></div>`).join("")}</div>`;
}
function errorBox(err, retry = true) {
  return `<div class="note bad" role="alert"><b>${esc(t("That didn't load."))}</b> ${esc(err.message || err)}${retry ? `<br><button class="btn" type="button" data-retry>${esc(t("Try again"))}</button>` : ""}</div>`;
}
const orn = () => `<div class="orn" role="separator"><i></i></div>`;

// ---------- picture viewer (only for the Discord pictures) ----------
const lb = $("#lb"), lbImg = $("#lb-img"), lbWait = $("#lb-wait");
function openPicture(src, caption, full) {
  lbImg.classList.remove("ready");
  lbWait.classList.remove("gone");
  lbWait.textContent = t("Drawing the picture… the first open can take a few seconds.");
  lbImg.onload = () => { lbImg.classList.add("ready"); lbWait.classList.add("gone"); };
  lbImg.onerror = () => { lbWait.textContent = t("This picture didn't load. Use “Open full size” to try it directly."); };
  lbImg.src = src; lbImg.alt = caption || "";
  $("#lb-cap").textContent = caption || "";
  $("#lb-open").href = full || src;
  if (typeof lb.showModal === "function") lb.showModal(); else window.open(full || src, "_blank");
}
$("#lb-close").addEventListener("click", () => lb.close());
lb.addEventListener("click", e => { if (e.target === lb) lb.close(); });
lb.addEventListener("close", () => { lbImg.removeAttribute("src"); });

// ---------- pieces ----------
// Obscurus is Valve's "not placed yet" badge: it has no points, so don't print "0 pts" under it
const placed = r => !!r?.name && !/^Obscurus/.test(r.name);
function rankLine(p) {
  const r = p.rank;
  if (!r?.name) return esc(t("Unranked"));
  const two = x => `${esc(r.name)}<span class="rk-dot"> · </span><span class="nb">${esc(x)}</span>`;
  return !placed(r) ? two(t("not placed yet")) : r.points != null ? two(t("{n} pts", { n: n(r.points) })) : esc(r.name);
}
function rankBadge(p, cls = "rankb") {
  const u = own(p.rank?.image_live || p.rank?.image), alt = p.rank?.image_live && p.rank?.image ? p.rank.image : "";
  return u ? `<img class="${cls}" src="${esc(u)}" data-alt="${esc(alt)}" alt="${esc(p.rank?.name || "")}" loading="lazy" onerror="if(this.dataset.alt){this.src=this.dataset.alt;this.dataset.alt=''}else{this.remove()}">` : "";
}
const matchHref = (id, who) => `/match/${encodeURIComponent(id)}${who ? `/${slug(who)}` : ""}`;
// One squad game as a "dispatch slip": a fan of the heroes the squad played (fading into the paper),
// who played what, and the result as an ink stamp. The whole card clips to its rounded corners.
const MODE_WORD = { ranked: "Ranked", unranked: "Unranked", private: "Custom game", other: "Custom game" };
const modeTag = mode => mode && MODE_WORD[mode] ? `<span class="mode ${mode}">${esc(t(MODE_WORD[mode]))}</span>` : "";
const modeOf = label => { const x = String(label || "").toLowerCase(); return !x ? null : x.includes("unranked") ? "unranked" : x.includes("ranked") || x.includes("placement") ? "ranked" : x.includes("private") ? "private" : "other"; };
const sizeWord = n => n === 1 ? t("Solo") : n === 2 ? t("Duo") : n >= 5 ? t("Full squad") : t("Squad of {n}", { n });
function gameSlip(g, compact = false) {
  const lead = g.rows[0], n = g.rows.length;
  const badges = g.rows.flatMap(r => r.new_badges.map(b => ({ ...b, who: r.name })));
  const word = resWord(g.result);
  const stamp = g.result === "split" ? t("VS") : word;
  // the whole hero card art (no server-side crop); CSS shows head and shoulders
  const fan = g.rows.slice(0, 5).map((r, i) => `<span class="panel" style="--i:${i}">${img(thumb(r.hero_image, compact ? 160 : 220), r.hero)}</span>`).join("");
  const lines = g.rows.map(r => `<li${compact && g.rows.length > 3 ? ' class="tight"' : ""}><b>${esc(r.name)}</b><span class="hero">${esc(r.hero)}</span><span class="kda">${L(`${r.k}/${r.d}/${r.a}`)}</span>${seal(r.grade, r.grade_color) || "<span></span>"}<span class="rt">${pct(r.rating)}</span><span class="rbar" aria-hidden="true">${r.rating == null ? "" : `<i style="width:${Math.max(3, Math.min(100, r.rating || 0)).toFixed(1)}%;background:${esc(r.grade_color || "#9C8763")}"></i>`}</span><span class="souls">${r.souls != null ? `${k(r.souls)} <small>${esc(t("souls"))}</small>` : ""}</span></li>`).join("");
  return `<a class="slip ${g.result} ${compact ? "compact" : ""}" href="${matchHref(g.match_id, lead?.name)}" style="--n:${Math.min(n, 5)}" aria-label="${esc(t("Open the scoreboard: {who}, {res}", { who: tx(g.together), res: word }))}">
    <span class="fan" aria-hidden="true">${fan}</span>
    <span class="slip-body">
      <span class="slip-head"><span class="size">${esc(sizeWord(n))}</span>${modeTag(g.mode)}${offTag(g.match_id)}${g.late ? `<span class="mode late" title="${esc(t("The full report for this game isn't in yet. The rating comes with it."))}">${esc(t("Not rated yet"))}</span>` : ""}<span class="when">${esc(ago(g.start))} · ${L(esc(g.duration))}</span></span>
      <ul class="who">${lines}</ul>
      ${badges.length ? `<span class="g-badges">${badges.slice(0, 4).map(b => `<span class="chip"><span class="dot" style="background:${TIER_COLOR[b.tier]}"></span>${esc(b.who)}: ${esc(medalName(b.id, b.name))}</span>`).join("")}${badges.length > 4 ? `<span class="chip">+${badges.length - 4}</span>` : ""}</span>` : ""}
    </span>
    <span class="stamp" aria-hidden="true"><span>${esc(stamp)}</span></span>
  </a>`;
}

const shortDay = t0 => new Date(t0 * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const periodText = w => !w ? "" : w.start && w.end ? `${shortDay(w.start)} – ${shortDay(Math.min(w.end, Date.now() / 1000) - 1)}` : (w.period || "");
// ---------- views ----------
// ---------- home: since you were last here ----------
// This device remembers when you last looked. Coming back after 2+ hours starts a new visit, and the strip
// covers everything since then (two weeks at most). A first visit gets the last 24 hours.
const TIERS_BY = tier => -TIERS.indexOf(tier);   // bigger = rarer
let weekTries = 0;
// ---------- pages the way teacup set them up in the office: their sections in his order, and boxes of his own ----------
// (a section he took out is hidden by the styles the server puts in the page, server/admin.mjs)
let AT = "home", atEye = null;
const ownBox = b => `<section class="own-box n-${b.look} ${b.pic ? "pic" : ""}" data-box="${esc(b.id)}" data-own="box:${esc(b.id)}">${b.pic ? `<img src="/site/file/${esc(b.pic.slice(4))}" alt="">` : ""}<div>${b.h ? `<h2>${esc(b.h)}</h2>` : ""}${b.p ? `<p>${esc(b.p)}</p>` : ""}${b.link ? `<a class="btn" href="${esc(b.link)}" ${b.link.startsWith("/") ? "" : `target="_blank" rel="noopener"`}>${esc(b.label || t("Open"))}</a>` : ""}</div></section>`;
function arrange() {
  for (const G of SITE.pages?.[AT] || []) {
    const by = new Map(); for (const el of G.flatMap(s => [...view.querySelectorAll(s)])) (by.get(el.parentNode) || by.set(el.parentNode, []).get(el.parentNode)).push(el);
    for (const [box, want] of by) {
      const now = [...want].sort((p, q) => p.compareDocumentPosition(q) & 4 ? -1 : 1); if (now.every((el, i) => el === want[i])) continue;
      const pin = document.createComment(""); now[0].before(pin); for (const el of want) box.insertBefore(el, pin); pin.remove(); }
  }
  if (!view.firstElementChild) return;
  for (const b of SITE.blocks || []) if (b.at === AT && !view.querySelector(`:scope>[data-box="${b.id}"]`)) { const head = !b.end && view.querySelector(":scope>.head"); head ? head.insertAdjacentHTML("afterend", ownBox(b)) : view.insertAdjacentHTML(b.end ? "beforeend" : "afterbegin", ownBox(b)); }
}
// it only watches when there is something to put in place; also called after a change in the office
function arrangeOn() { atEye?.disconnect(); if (!SITE.pages && !SITE.blocks) return; atEye ||= new MutationObserver(arrange); atEye.observe(view, { childList: true, subtree: true }); arrange(); }
async function viewHome(soft) {
  const mine = token, intro = `<div class="fp-date"><span>${esc(new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }))}</span><a class="btn vs-btn" href="/vs">${esc(t("Head to head"))}</a></div>${soft && $("#legend") ? `<i id="lg-here"></i>` : legendWait()}
    <div class="fp-top"><div><h1 id="fp-head" class="${FP.head ? "" : "wait"}">${esc(FP.head || t("Setting the type"))}</h1><p class="lede" id="fp-sub">${esc(FP.sub)}</p><a class="fp-link" id="fp-go" href="/games" hidden></a></div><a class="fp-art" id="fp-art" href="/games" tabindex="-1" aria-hidden="true"></a></div>`;
  if (!soft) waitWith(intro + `<div class="roster">${Array.from({ length: 5 }, () => `<div><div class="skel" style="aspect-ratio:3/4"></div><div class="skel" style="height:56px;margin-top:6px"></div></div>`).join("")}</div>`);
  const d = await siteData();
  // everything on this page is asked for at once, so it comes up in one piece; whatever takes longer fills its place later
  await Promise.race([Promise.all([squadRows(), api("type=medal_case"), api("type=memories"), itemLib(), store.get("ffx-knows") ? 0 : authReady]).catch(() => {}), new Promise(r => setTimeout(r, 1300))]);
  if (mine !== token) return;
  const roster = d.players.map((p, i) => `<a class="op ${i === 0 && p.rank?.name ? "first" : ""}" href="/p/${slug(p.name)}" data-who="${esc(p.name)}">${hatFor(p)}
      <div class="frame"><div class="frame-in">${img(thumb(p.photo, 480, 640), p.name)}${rankBadge(p)}</div></div>${p.rank?.name ? `<span class="place">${i + 1}</span>` : ""}
      <div class="plaque"><div class="op-name">${esc(p.name)}</div><div class="op-rank">${rankLine(p)}</div></div>
      ${p.week?.games ? `<div class="op-week" ${tip(esc(t("This week: {w} wins, {l} losses, average rating {r}%", { w: p.week.wins, l: p.week.games - p.week.wins, r: Number(p.week.avg_rating).toFixed(1) })))}><span class="wl">${p.week.wins}<i>–</i>${p.week.games - p.week.wins}</span><span class="bar"><i style="width:${Math.round(100 * p.week.wins / p.week.games)}%"></i></span>${p.week.rank_points ? `<b class="${p.week.rank_points > 0 ? "up" : "down"}">${p.week.rank_points > 0 ? "▲" : "▼"}${Math.abs(p.week.rank_points)}</b>` : ""}</div>` : `<div class="op-week quiet">${esc(t(d.week_ready === false ? "Counting this week…" : "No games this week"))}</div>`}
      <div class="op-last">${p.last_game ? `${img(thumb(p.last_game.hero_image, 56, 56), p.last_game.hero)}<span><span class="res ${p.last_game.ns ? "ns" : p.last_game.won ? "win" : "loss"}" style="min-width:0;padding:3px 6px;font-size:12px" ${p.last_game.ns ? `title="${esc(t("Not scored"))}"` : ""}>${esc(t(p.last_game.ns ? "Void" : p.last_game.won ? "W" : "L"))}</span> <span class="lg">${esc(p.last_game.hero)} · </span>${esc(ago(p.last_game.start))}</span>` : `<span>${esc(t("No recent squad game"))}</span>`}</div>
    </a>`).join("");
  const w = d.week, s = w?.summary, potw = w?.potw ? player(w.potw.nickname) : null;
  const wr = s && s.wins + s.losses ? Math.round(100 * s.wins / (s.wins + s.losses)) : null;
  const stage = soft && $("#legend");   // a refresh in the background keeps the stage as it is
  view.innerHTML = intro + `<div id="live" hidden></div><div class="roster ${soft ? "" : "enter"}">${roster}</div>
    ${WINTER && !SITE.snow?.off ? `<div class="sb-row"><button class="btn snowball" type="button" id="sb-go" aria-pressed="${SB.on}">${esc(t("Throw snowballs"))}</button><div class="sb-tally" id="sb-tally"></div></div>` : ""}
    <section class="front" id="front" aria-label="${esc(t("The latest night"))}"><div class="skel" style="height:300px"></div><div class="skel" style="height:300px"></div></section>
    <section class="chase" id="chase" hidden></section>
    <section class="pulse" id="pulse" aria-label="${esc(t("Squad pulse"))}"><div class="pl-grid">${Array.from({ length: 3 }, () => `<div class="skel" style="height:300px"></div>`).join("")}</div></section>
    ${almSeason() ? `<a class="alm-ribbon" href="/yearbook${ribbonNote() ? "#notes" : ""}" id="alm-ribbon"><span class="alm-rbusts">${d.players.map((p, i) => `<span style="--i:${i}">${img(thumb(p.photo, 200), p.name)}</span>`).join("")}</span>
      <span class="alm-rtxt"><small>${esc(ybEnd(almSeason()) > Date.now() / 1000 ? t("{n} until it's closed", { n: almLeft(ybEnd(almSeason())) }) : t("Closed, and on the shelf"))}</small><b>${esc(t("The Fairfax Yearbook {y}", { y: almSeason() }))}</b><span id="alm-rnums">${esc(t("Our year in review: every game, the superlatives, the duos."))}</span></span><span class="alm-rgo">${esc(t(ribbonNote() ? "Write your note" : ybEnd(almSeason()) > Date.now() / 1000 ? "Read the year" : "Open the book"))}</span></a>` : ""}
    ${orn()}
    <section aria-labelledby="h-latest" class="home-latest">
      <div class="head" style="margin-bottom:14px"><h2 id="h-latest" style="margin:0">${esc(t("Latest squad games"))}</h2><a class="btn" href="/games">${esc(t("All {n} games", { n: d.games.length }))}</a></div>
      <div class="slips">${d.games.length ? d.games.slice(0, rule("front_games", 8)).map(g => gameSlip(g)).join("") : `<div class="note">${esc(t("No squad games in the ledger yet. New games appear here within about ten minutes of ending."))}</div>`}</div>
    </section>`;
  if (stage) $("#lg-here")?.replaceWith(stage);
  startLive();
  if (WINTER && $("#sb-go")) { $("#sb-go").addEventListener("click", sbToggle); sbTally(); sbButton(); if (!soft) sbLoad(); }
  // the week wasn't counted yet (the server had just woken up): ask again shortly, a few times at most
  if (d.week_ready === false && weekTries < 4) { weekTries++; setTimeout(async () => { try { await siteData(true); if (location.pathname === "/" && site.week_ready) viewHome(true); else if (location.pathname === "/") viewHome(true); } catch (e) {} }, 4000); }
  homeFront(d).catch(() => { $("#front")?.remove(); const h = $("#fp-head"); if (h?.classList.contains("wait")) { h.textContent = t("The Fairfax five"); h.classList.remove("wait"); } });
  homePulse($("#pulse"), d).catch(() => $("#pulse")?.remove());
  if (almSeason()) authReady.then(() => { const r = $("#alm-ribbon"); if (r && ribbonNote()) { r.href = "/yearbook#notes"; r.querySelector(".alm-rgo").textContent = t("Write your note"); } }).catch(() => {});
  if (almSeason()) api("type=almanac", 1800000).then(A => { const el = $("#alm-rnums"); if (el) el.textContent = t("{g} games, {h} hours and {w} wins between us. Who carried? Who tilted?", { g: n(A.squad.games), h: n(A.squad.hours), w: n(A.squad.wins) }); }).catch(() => {});
}

let gamesWho = "", gamesRes = "all";
// a day runs from 8 to 8, the same as on the front page: a night's games stay together
function dayLabel(games) {
  const at = nightOf(games[0].start), q = nightOf(Date.now() / 1000) - at, late = games.some(g => Math.floor((g.start + 10800) / 86400) > at);
  return q <= 0 ? t("Today") : q === 1 ? t(late ? "Last night" : "Yesterday") : new Date((at * 86400 + 43200) * 1000).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}
async function viewGames(soft) {
  const mine = token;
  const intro = `<div class="head"><div><h1>${esc(t("History"))}</h1><p class="lede">${esc(t("Every recent game with at least one of the five in it, newest first. Open one for its full scoreboard."))}</p></div></div>`;
  if (!soft) waitWith(intro + skeleton(8, 120));
  const d = await siteData();
  if (mine !== token) return;
  const draw = () => {
    const list = d.games.filter(g => (!gamesWho || g.rows.some(r => r.name === gamesWho)) && (gamesRes === "all" || g.result === gamesRes));
    const days = [];
    for (const g of list) { const key = nightOf(g.start); let dd = days.at(-1); if (!dd || dd.key !== key) days.push(dd = { key, games: [] }); dd.games.push(g); }
    const faces = `<div class="who-pick" role="group" aria-label="${esc(t("Show games with"))}">
      <button type="button" data-who="" aria-pressed="${!gamesWho}" class="all">${esc(t("Everyone"))}</button>
      ${d.players.map(p => `<button type="button" data-who="${esc(p.name)}" aria-pressed="${gamesWho === p.name}" title="${esc(p.name)}">${img(thumb(p.photo, 72, 72), p.name)}<span>${esc(p.name)}</span></button>`).join("")}</div>`;
    const res = `<div class="filters" role="group" aria-label="${esc(t("Result"))}">${[["all", "All"], ["win", "Wins"], ["loss", "Losses"]].map(([key, l]) => `<button type="button" data-res="${key}" aria-pressed="${gamesRes === key}">${esc(t(l))}</button>`).join("")}</div>`;
    view.innerHTML = intro + `<div class="toolbar games-tools">${faces}${res}</div>
      ${days.length ? days.map(dd => { const [w, l] = ["win", "loss"].map(x => dd.games.filter(g => g.result === x && !isOff(g.match_id)).length);
        return `<section class="day"><h3 class="day-head"><span>${esc(dayLabel(dd.games))}</span><small>${w + l ? L(esc(t("{w}–{l} that day", { w, l }))) : ""}</small></h3><div class="slips">${dd.games.map(g => gameSlip(g)).join("")}</div></section>`; }).join("")
        : `<div class="note">${esc(d.games.length ? t("No games match this filter.") : t("No squad games in the ledger yet."))}</div>`}
      <p class="muted num" style="margin-top:18px">${esc(t("The last {n} squad games are kept here. For older games, open a player's match history.", { n: d.games.length }))}</p>`;
    view.querySelectorAll("[data-who]").forEach(btn => btn.addEventListener("click", () => { gamesWho = btn.dataset.who; draw(); }));
    view.querySelectorAll("[data-res]").forEach(btn => btn.addEventListener("click", () => { gamesRes = btn.dataset.res; draw(); }));
  };
  draw();
}

// ---------- the match scoreboard ----------

// ---------- live: squad games being played right now ----------
// From the in-game Watch tab via deadlock-api, so only games on that list (the top ~200 live) show.
let liveTimer = null, liveTick = null;
function liveCard(m) {
  const side = tm => m.players.filter(p => p.team === tm);
  const sq = m.players.filter(p => p.squad);
  const sq0 = sq[0]?.team ?? 0;
  const sl = m.souls || [], tot = (sl[0] || 0) + (sl[1] || 0);
  const lead = tot ? (sl[sq0] || 0) - (sl[1 - sq0] || 0) : null;
  return `<article class="live-card" data-start="${m.start || ""}" data-secs="${m.secs || 0}">
    <div class="live-top"><span class="live-dot"></span><b>${esc(t("Live"))}</b><span class="live-clock">${mmss(m.secs || 0)}</span>
      <span class="muted">${esc([m.mode, m.spectators ? t("{n} watching", { n: m.spectators }) : ""].filter(Boolean).join(" · "))}</span>
      <span class="live-who">${esc(sq.map(p => p.name).join(" & "))}</span></div>
    <div class="live-teams">${[0, 1].map(tm => `<div class="live-side ${tm === sq0 ? "ours" : ""}" style="--team:${TEAM_COLOR[tm]}">
        <small>${esc(m.teams?.[tm] || "")}${sl[tm] != null ? ` · ${esc(t("{n} souls", { n: k(sl[tm]) }))}` : ""}</small>
        <div>${side(tm).map(p => `<span class="lv-h ${p.squad ? "sq" : ""}" title="${esc(p.squad ? `${p.name} · ${p.hero || ""}` : p.hero || "")}">${img(thumb(p.hero_image, 96, 96), p.hero || "")}${p.squad ? `<i>${esc(p.name)}</i>` : ""}</span>`).join("")}</div></div>`).join(`<span class="live-vs">${esc(t("vs"))}</span>`)}</div>
    ${tot ? `<div class="live-bar"><i style="width:${(100 * (sl[0] || 0) / tot).toFixed(1)}%;background:${TEAM_COLOR[0]}"></i><i style="background:${TEAM_COLOR[1]}"></i></div>
      <div class="live-lead">${lead === 0 ? esc(t("Even on souls")) : esc(t(lead > 0 ? "The squad's side is {x} souls ahead" : "The squad's side is {x} souls behind", { x: k(Math.abs(lead)) }))}</div>` : ""}
  </article>`;
}
async function startLive() {
  clearTimeout(liveTimer); clearInterval(liveTick);
  const box = $("#live");
  if (!box) return;
  let data = null;
  try { data = await api("type=live", 0); } catch (e) { data = null; }
  if (!box.isConnected) return;
  const ms = data?.matches || [], playing = data?.playing || [];
  box.hidden = !ms.length && !playing.length;
  box.innerHTML = ms.length || playing.length ? `<section class="live" aria-live="polite"><h2>${esc(t("Playing right now"))}</h2>${ms.map(liveCard).join("")}
    ${playing.length ? `<div class="live-steam">${playing.map(nm => { const p = player(nm); return `<a class="live-op" href="/p/${slug(nm)}">${img(thumb(p?.photo, 96, 96), nm)}<span><b>${esc(nm)}</b><small><span class="live-dot"></span>${esc(t("In Deadlock"))}</small></span></a>`; }).join("")}</div>` : ""}
    <p class="muted live-note">${esc(playing.length && !ms.length ? t("Steam shows them in Deadlock (in a match or the menus). The full report appears once the game ends.") : t("Updates every minute; the full report appears once the game ends."))}</p></section>` : "";
  // the clocks tick every second; the data refreshes every minute while this page is open
  liveTick = setInterval(() => {
    if (!box.isConnected) { clearInterval(liveTick); return; }
    box.querySelectorAll(".live-card").forEach(c => { const st = +c.dataset.start; const s = st ? Date.now() / 1000 - st : (+c.dataset.secs || 0); c.querySelector(".live-clock").textContent = mmss(Math.max(0, s)); });
  }, 1000);
  liveTimer = setTimeout(() => { if (box.isConnected) startLive(); }, 60000);
}

// ---------- one match: the full report ----------
// Order: banner → scoreboard → the squad (compact cards that open on hover) → how the game went
// (soul lead with objectives on the line, then every squad kill and death) → the lobby side by side
// → the lanes at 10:00. Everything with detail has a hover card (data-tip).
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const TIER_NUM = ["", "I", "II", "III", "IV", "V"];
const MX_METRICS = [["dmg", "Hero damage"], ["souls", "Souls"], ["obj", "Objective damage"], ["heal", "Healing"], ["taken", "Damage taken"], ["ka", "Kills + assists"]];
let mxMetric = "dmg";
const mxVal = (p, key) => key === "ka" ? p.k + p.a : (p[key] || 0);
const lobbyPlace = (m, p, key) => 1 + m.players.filter(q => mxVal(q, key) > mxVal(p, key)).length;
const pname = p => p.squad && p.name ? p.name : p.steam || p.hero;
const heroById = (m, id) => m.players.find(q => q.hero_id === id);
// a few drawn icons, defined once and reused with <use>
function mxIcons() {
  if (document.getElementById("mx-icons")) return "";
  document.body.insertAdjacentHTML("beforeend", `<svg id="mx-icons" width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
    <symbol id="i-kill" viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M12 1.5v6M12 16.5v6M1.5 12h6M16.5 12h6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="12" r="2" fill="currentColor"/></symbol>
    <symbol id="i-skull" viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="M12 2C6.9 2 3.5 5.6 3.5 10.2c0 2.7 1.3 4.6 3 5.6V19.5c0 .6.4 1 1 1H9v-2.2h1.6v2.2h2.8v-2.2H15v2.2h1.5c.6 0 1-.4 1-1v-3.7c1.7-1 3-2.9 3-5.6C20.5 5.6 17.1 2 12 2zM8.6 13.6a2.1 2.1 0 110-4.2 2.1 2.1 0 010 4.2zm6.8 0a2.1 2.1 0 110-4.2 2.1 2.1 0 010 4.2zM12 14.2l1.2 2h-2.4z"/></symbol>
    <symbol id="i-boss" viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="M3 3l3.6 4.2L9 4.5l3 4 3-4 2.4 2.7L21 3v8.5c0 5-4 9.5-9 9.5s-9-4.5-9-9.5zm5.5 10.3a1.9 1.9 0 100-3.8 1.9 1.9 0 000 3.8zm7 0a1.9 1.9 0 100-3.8 1.9 1.9 0 000 3.8zM9 16.5h6l-1 1.8h-4z"/></symbol>
    <symbol id="i-urn" viewBox="0 0 24 24"><path fill="currentColor" d="M7.5 2h9v2h-1.2v1.4c3 1.3 5 4.1 5 7.4 0 3.3-2 6-4.8 7.2V21H8.5v-1C5.7 18.8 3.7 16.1 3.7 12.8c0-3.3 2-6.1 5-7.4V4H7.5z"/><path d="M6 11.5h12M6.6 15h10.8" stroke="#1F150E" stroke-width="1.3" opacity=".55"/></symbol>
  </defs></svg>`);
  return "";
}
const ico = (id, cls = "") => `<svg class="ico ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
// hover cards: any element with data-tip (text, may contain <b>) and optionally data-tip-img
let tipEl = null, tipOn = null;
// One hover card for the whole site. It follows the pointer and hides the moment the pointer is
// over anything without a tip, scrolls, clicks, or leaves the window, so it can never get stuck.
function hideTip() { if (tipEl) tipEl.hidden = true; tipOn = null; }
function wireTips() {
  if (tipEl) return;
  tipEl = document.createElement("div"); tipEl.className = "mx-tip"; tipEl.hidden = true; document.body.appendChild(tipEl);
  const place = e => {
    const r = tipEl.getBoundingClientRect(), pad = 14;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - pad;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - pad;
    tipEl.style.transform = `translate(${Math.round(Math.max(4, x))}px,${Math.round(Math.max(4, y))}px)`;
  };
  const track = e => {
    if (e.pointerType === "touch") return;
    const el = e.target.closest?.("[data-tip]");
    if (!el || !el.isConnected) return hideTip();
    if (el !== tipOn) {
      tipOn = el;
      tipEl.innerHTML = `${el.dataset.tipImg ? `<img src="${esc(el.dataset.tipImg)}" alt="">` : ""}<span>${el.dataset.tip}</span>`;
      tipEl.hidden = false;
    }
    place(e);
  };
  document.addEventListener("pointerover", track);
  document.addEventListener("pointermove", track, { passive: true });
  document.addEventListener("pointerout", e => { if (!e.relatedTarget) hideTip(); });
  document.addEventListener("pointerdown", hideTip);
  addEventListener("scroll", hideTip, { passive: true, capture: true });
  addEventListener("blur", hideTip);
  addEventListener("popstate", hideTip);
}
const tip = (html, imgUrl) => `data-tip="${esc(html)}"${imgUrl ? ` data-tip-img="${esc(imgUrl)}"` : ""}`;

function mxBanner(m, fp) {
  const side = tm => {
    const x = m.teams[tm], ps = m.players.filter(p => p.team === tm).sort((a, b) => (a.place ?? 99) - (b.place ?? 99));
    return `<div class="mx-side t${tm} ${x.won ? "won" : "lost"}" style="--team:${TEAM_COLOR[tm]}">
      <span class="mx-team">${esc(x.name)}</span>
      <span class="mx-res">${esc(t(x.won ? "Won" : "Lost"))}</span>
      <div class="mx-heroes" style="--hn:${ps.length}">${ps.map(p => `<span class="mx-h ${p.squad ? "sq" : ""}" ${tip(`<b>${esc(pname(p))}</b> · ${esc(p.hero)}`)}>${img(thumb(p.hero_image, 96, 96), p.hero)}${p.squad ? `<i>${esc(p.name)}</i>` : ""}</span>`).join("")}</div>
      <div class="mx-tot"><span><b>${k(x.souls)}</b> ${esc(t("souls"))}</span><span><b>${n(x.objectives)}</b> ${esc(t("objectives"))}</span></div></div>`;
  };
  const verdict = fp ? t(fp.won ? "Victory" : "Defeat") : t("{team} won", { team: m.teams.find(x => x.won)?.name || "" });
  // a teammate left: the team lost, but Valve didn't count it against the squad players on it
  const nsWho = m.players.filter(p => p.squad && p.ns).map(p => p.name);
  return `<section class="mx-banner ${fp ? (fp.won ? "is-win" : "is-loss") : ""}">
    ${side(0)}
    <div class="mx-mid">
      <h1 class="mx-verdict">${esc(verdict)}</h1>${nsWho.length ? `<span class="mx-ns" ${tip(esc(t("Someone on the team left, so Valve didn't count this game as a loss for {who}. It isn't in their record or win rate.", { who: nsWho.join(", ") })))}>${esc(t("Not scored"))}</span>` : ""}${isOff(m.match_id) ? offStamp(m.match_id) : ""}
      <div class="mx-score"><b style="color:${TEAM_COLOR[0]}">${m.teams[0].kills}</b><i></i><b style="color:${TEAM_COLOR[1]}">${m.teams[1].kills}</b></div>
      <span class="mx-sub">${esc(t("kills"))}</span>
      <div class="mx-meta"><span>${esc(m.duration)}</span><span>${modeTag(modeOf(m.mode)) || esc(m.mode || t("Match"))}</span>${m.start ? `<span>${esc(day(m.start))}</span>` : ""}${m.avg_rank ? `<span>${esc(t("Lobby avg {r}", { r: m.avg_rank }))}</span>` : ""}</div>
    </div>
    ${side(1)}
  </section>`;
}
// ---- items: always in the order they were bought, left to right ----
const itemSecs = it => it.s != null ? Number(it.s) : /^\d+:\d\d$/.test(it.at || "") ? it.at.split(":").reduce((a, b) => a * 60 + Number(b), 0) : 1e9;
const byBuy = items => (items || []).slice().sort((a, b) => itemSecs(a) - itemSecs(b));
const itemTipHtml = it => `<b>${esc(it.name)}</b><br>${esc(t("Tier {n}", { n: TIER_NUM[it.tier] || "?" }))} ${esc(it.slot || "")}${it.cost ? ` · ${n(it.cost)} ${esc(t("souls"))}` : ""}${it.at ? `<br>${esc(t("Bought at {t}", { t: it.at }))}` : ""}`;
const itemTile = (it, extra = "") => `<span class="it t${it.tier || 0}" style="--slot:${SLOT_COLOR[it.slot] || "#7A6B55"}" ${tip(itemTipHtml(it), it.image)}>${it.image ? `<img src="${esc(it.image)}" alt="${esc(it.name)}" loading="lazy" onerror="this.remove()">` : `<b>${esc(it.name.slice(0, 2))}</b>`}${it.tier ? `<em>${TIER_NUM[it.tier] || it.tier}</em>` : ""}${extra}</span>`;
function itemRow(p, withTimes) {
  const items = byBuy(p.items);
  if (!items.length) return "";
  return `<div class="mx-items">${items.map(it => itemTile(it, withTimes && it.at ? `<small>${esc(it.at)}</small>` : "")).join("")}</div>`;
}
// the scoreboard cell: 12 fixed slots, first bought on the left, empty slots shown
function itemSlots(p) {
  const items = byBuy(p.items), n12 = Math.max(12, items.length);
  return `<div class="slots">${Array.from({ length: n12 }, (_, i) => items[i] ? itemTile(items[i]) : `<span class="it empty" aria-hidden="true"></span>`).join("")}</div>`;
}
// abilities: the order they were maxed, StatLocker-style (icon, level, arrow)
const abInit = x => esc(String(x.name || "?").split(/\s+/).map(w => w[0]).join("").slice(0, 2));
const abTile = x => `<span class="ab lv${x.level}" ${tip(`<b>${esc(x.name || t("Ability"))}</b><br>${esc(x.level ? t("Level {n} of 3", { n: x.level }) : t("Unlocked, never upgraded"))}${x.ups?.length ? `<br>${esc(t("Upgrades at {t}", { t: x.ups.map(mmss).join(", ") }))}` : ""}`, x.image)}>${x.image ? `<img src="${esc(x.image)}" alt="${esc(x.name || "")}" loading="lazy" onerror="this.remove()">` : `<b>${abInit(x)}</b>`}<em>${x.level}</em></span>`;
function abilOrder(p) {
  const a = p.abilities || [];
  if (!a.length) return `<span class="faint">—</span>`;
  return `<div class="ab-ord">${a.map((x, i) => `${i ? `<i class="ab-arr" aria-hidden="true"></i>` : ""}${abTile(x)}`).join("")}</div>`;
}
// every ability point in time order: one column per point spent
function abilGrid(p) {
  const a = (p.abilities || []).slice().sort((x, y) => (x.unlock ?? 1e9) - (y.unlock ?? 1e9));
  const ev = a.flatMap((x, ai) => (x.ups || []).map((s, j) => ({ ai, s, lv: j + 1 }))).sort((x, y) => x.s - y.s);
  if (!ev.length) return `<span class="muted">${esc(t("No ability data for this game."))}</span>`;
  return `<div class="ab-grid" style="--cols:${ev.length}">${a.map((x, ai) => `<div class="ab-name">${abTile(x)}<span>${esc(x.name || t("Ability"))}</span></div>${ev.map(e => e.ai === ai
    ? `<span class="ab-pt on" ${tip(`<b>${esc(x.name || "")}</b> → ${esc(t("level {n}", { n: e.lv }))}<br>${esc(mmss(e.s))}`)}>${e.lv}</span>` : `<span class="ab-pt"></span>`).join("")}`).join("")}
    <div class="ab-name ab-foot">${esc(t("time"))}</div>${ev.map(e => `<small class="ab-t">${esc(mmss(e.s))}</small>`).join("")}</div>`;
}
// the build on a clock: each item sits at the minute it was bought
function itemTimeline(p, T) {
  const items = byBuy(p.items).filter(it => itemSecs(it) < 1e9);
  if (!items.length) return "";
  const trackPx = Math.max(300, Math.min(innerWidth, 1240) - 110), lanes = [], gap = 44 / trackPx * 100; // % of width one icon + its time needs
  const placed = items.map(it => {
    const x = Math.min(100, itemSecs(it) / T * 100);
    let r = lanes.findIndex(end => x - end >= gap); if (r < 0) { r = lanes.length; lanes.push(-99); }
    lanes[r] = x; return { it, x, r };
  });
  const ticks = []; for (let s = 300; s < T; s += 300) ticks.push(s);
  return `<div class="tl" style="--rows:${lanes.length}">
    <div class="tl-track">${ticks.map(s => `<i class="tl-tick" style="left:${(s / T * 100).toFixed(2)}%"><small>${s / 60}:00</small></i>`).join("")}
    ${placed.map(({ it, x, r }) => `<span class="tl-it" style="left:${x.toFixed(2)}%;--r:${r}">${itemTile(it)}<small>${esc(it.at || "")}</small></span>`).join("")}</div></div>`;
}
function goldBar(p) {
  const g = (p.gold || []).filter(x => x.gold > 0);
  if (!g.length) return "";
  const tot = g.reduce((s, x) => s + x.gold, 0), cols = ["#C9A227", "#B0603A", "#5E9E3A", "#2B6FA8", "#8C5FC8", "#7A6B55", "#A39684"];
  return `<div class="gold"><div class="gold-bar">${g.map((x, i) => `<i style="width:${(100 * x.gold / tot).toFixed(2)}%;background:${cols[i % cols.length]}" ${tip(`<b>${esc(x.label)}</b> · ${n(x.gold)} (${Math.round(100 * x.gold / tot)}%)`)}></i>`).join("")}</div>
    <div class="gold-key">${g.slice(0, 4).map((x, i) => `<span><i style="background:${cols[i % cols.length]}"></i>${esc(x.label)} <b>${k(x.gold)}</b></span>`).join("")}</div></div>`;
}
function nwSpark(p, T, w = 220, h = 40) {
  const pts = (p.nw || []).filter(x => x[0] <= T + 5);
  if (pts.length < 2) return "";
  const max = Math.max(...pts.map(x => x[1]), 1);
  const d = pts.map((x, i) => `${i ? "L" : "M"}${(x[0] / T * w).toFixed(1)},${(h - 3 - x[1] / max * (h - 8)).toFixed(1)}`).join("");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}L${w},${h}L0,${h}Z" fill="var(--team)" fill-opacity=".16"/><path d="${d}" fill="none" stroke="var(--team)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}
const placeTag = (m, p, key) => { const pl = lobbyPlace(m, p, key); return `<em class="${pl <= 3 ? "top" : ""}">#${pl}</em>`; };

// ---- scoreboard: a ledger sheet per team (or the whole lobby), sortable, a row opens the breakdown ----
let sbSort = { key: "place", dir: 1 }, sbMode = "team";
const SB_STATS = [
  { key: "souls", label: "Souls", bar: true },
  { key: "k", label: "K", full: "Kills", fmt: n },
  { key: "d", label: "D", full: "Deaths", fmt: n, low: true },
  { key: "a", label: "A", full: "Assists", fmt: n },
  { key: "dmg", label: "DMG", full: "Hero damage", bar: true },
  { key: "obj", label: "OBJ", full: "Objective damage", bar: true },
  { key: "heal", label: "HEAL", full: "Healing", bar: true },
];
const sbVal = (p, key) => key === "place" ? (p.place ?? 99) : key === "rating" ? Number(p.rating ?? -1) : key === "build" ? (p.items || []).reduce((s, it) => s + (Number(it.cost) || 0), 0) : mxVal(p, key);
const rankTierOf = p => p.rank_name ? RANK_TIERS.indexOf(String(p.rank_name).split(/\s+/)[0]) : -1;
// real in-game icons (the minimap markers), kept in our own repo so they always load
const OBJ_IMG = { midboss: "__ART__Mid_Boss.webp", urn: "__ART__Soul_Urn.webp" };
const objImg = (kind, cls = "obj-ic") => `<img class="${cls}" src="${OBJ_IMG[kind === "midboss" ? "midboss" : "urn"]}" alt="" aria-hidden="true">`;
const rankImgFor = nm => RANK_REPO.has(nm) ? `__ART__${nm}.webp` : null;
function sbCell(m, p, c) {
  const v = mxVal(p, c.key), all = m.players.map(q => mxVal(q, c.key)), max = Math.max(...all, 1);
  const place = c.low ? 1 + all.filter(x => x < v).length : lobbyPlace(m, p, c.key);
  const lead = place === 1 && (c.low ? true : v > 0);
  const label = c.low ? (lead ? t("Fewest in the lobby") : t("#{n} fewest of {m}", { n: place, m: m.players.length })) : (lead ? t("Most in the lobby") : t("#{n} of {m} in the lobby", { n: place, m: m.players.length }));
  return `<td class="num c-${c.key} ${lead ? "lead" : ""}" data-l="${esc(t(c.label))}" ${tip(`<b>${esc(t(c.full || c.label))}: ${n(v)}</b><br>${esc(label)}`)}><b>${(c.fmt || k)(v)}</b>${c.bar ? `<i class="hb" style="width:${(100 * v / max).toFixed(1)}%"></i>` : ""}</td>`;
}
function sbRow(m, p, focusId, lobby) {
  // our own copy of the badge first (deadlock.wiki blocks images shown on other sites), then the wiki one through a proxy
  const rnm = p.rank_name ? String(p.rank_name).split(/\s+/)[0] : null, sub = p.rank_name ? String(p.rank_name).split(/\s+/)[1] || "" : "";
  const rsrc = (rnm && rankImgFor(rnm)) || (p.rank_img ? thumb(p.rank_img, 64) : null), ralt = p.rank_img ? thumb(p.rank_img, 64) : "";
  const rk = rsrc ? `<span class="lgr-rank"><img src="${esc(rsrc)}" data-alt="${esc(ralt !== rsrc ? ralt : "")}" alt="${esc(p.rank_name || "")}" loading="lazy" onerror="if(this.dataset.alt){this.src=this.dataset.alt;this.dataset.alt=''}else{this.remove()}">${sub ? `<em>${esc(sub)}</em>` : ""}</span>` : `<span class="lgr-rank none"></span>`;
  const pl = p.place ?? null;
  return `<tr class="lgr-r ${p.squad ? "squad" : ""} ${p.id === focusId ? "me" : ""} ${p.won ? "won" : "lost"}" style="--team:${TEAM_COLOR[p.team]}" data-pid="${esc(p.id + ":" + p.slot)}" tabindex="0" aria-expanded="false">
    <td class="c-pl"><div class="lgr-who"><span class="lgr-rk" ${tip(`<b>${esc(p.rank_name || t("Unranked"))}</b><br>${esc(t("current rank"))}`, rsrc)}>${rk}</span>${img(thumb(p.hero_image, 88, 88), p.hero, "lgr-hero")}
      <div class="lgr-nm"><b title="${esc(pname(p))}">${p.squad && p.name ? `<a class="nmx" href="/p/${slug(p.name)}">${esc(p.name)}</a>` : `<span class="nmx">${esc(pname(p))}</span>`}${p.mvp ? `<span class="tag">${esc(t("MVP"))}</span>` : ""}</b>
      <span>${p.lane_name ? `<i class="lane-dot" style="background:${LANE_COLOR[p.lane_name] || "#9C8763"}" title="${esc(t("{lane} lane", { lane: p.lane_name }))}"></i>` : ""}${esc(p.hero)}</span></div></div></td>
    <td class="c-place"><span class="pc ${pl && pl <= 3 ? `p${pl}` : ""}" ${tip(`<b>${esc(t("#{n} in the lobby", { n: pl ?? "?" }))}</b><br>${esc(t("by rating"))}`)}>${pl ?? "–"}</span></td>
    <td class="c-rating">${p.rating != null ? `<span class="rt">${seal(p.grade, p.grade_color)}${Number(p.rating).toFixed(1)}</span>` : "—"}</td>
    ${SB_STATS.map(c => sbCell(m, p, c)).join("")}
    <td class="c-build">${itemSlots(p)}</td>
    <td class="c-ab">${abilOrder(p)}</td>
    <td class="chev" aria-hidden="true"></td>
  </tr>`;
}
const SB_NCOLS = 7 + SB_STATS.length;
function sbHead(m, lobby) {
  const th = (key, label, cls, full, more = "") => {
    const on = sbSort.key === key;
    return `<th class="${cls} ${on ? "on" : ""}" data-sort="${key}" ${full ? `title="${esc(t(full))}"` : ""} aria-sort="${on ? (sbSort.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button">${esc(t(label))}${more}${on ? `<i class="${sbSort.dir > 0 ? "up" : "dn"}"></i>` : ""}</button></th>`;
  };
  return `<thead><tr><th class="c-pl">${lobby ? `<span class="lgr-key">${[0, 1].map(x => `<span><i style="background:${TEAM_COLOR[x]}"></i>${esc(m.teams[x].name)}</span>`).join("")}</span>` : esc(t("Player"))}</th>${th("place", "#", "c-place", "Place in the lobby")}${th("rating", "Rating", "c-rating")}
    ${SB_STATS.map(c => th(c.key, c.label, `num c-${c.key}`, c.full)).join("")}${th("build", "Items", "c-build", "In the order they were bought. Click to sort by what the build cost.")}<th class="c-ab">${esc(t("Ability order"))}</th><th class="chev"></th></tr></thead>`;
}
function sbSorted(rows) {
  const { key, dir } = sbSort;
  return rows.slice().sort((a, b) => (sbVal(a, key) - sbVal(b, key)) * dir || (a.place ?? 99) - (b.place ?? 99));
}
function sbTeamHead(m, team) {
  const side = m.teams[team], ps = m.players.filter(p => p.team === team);
  const tiers = ps.map(rankTierOf).filter(x => x > 0), avg = tiers.length ? RANK_TIERS[Math.round(tiers.reduce((s, x) => s + x, 0) / tiers.length)] : null;
  const ai = avg && rankImgFor(avg);
  return `<header class="lgr-head" style="--team:${TEAM_COLOR[team]}">
    <h3>${esc(side.name)}</h3><span class="lgr-stamp ${side.won ? "win" : "loss"}">${esc(t(side.won ? "Victory" : "Defeat"))}</span>
    ${avg ? `<span class="lgr-avg" ${tip(esc(t("Average current rank of the {n} ranked players", { n: tiers.length })))}>${ai ? `<img src="${esc(ai)}" alt="">` : ""}${esc(t("avg {r}", { r: avg }))}</span>` : ""}
    <div class="lgr-sum"><span><b>${n(side.kills)}</b>${esc(t("kills"))}</span><span><b>${k(side.souls)}</b>${esc(t("souls"))}</span><span><b>${n(side.objectives)}</b>${esc(t("objectives"))}</span></div>
  </header>`;
}
function sbTotals(m, rows) {
  const sum = key => rows.reduce((s, p) => s + mxVal(p, key), 0);
  const avgR = rows.filter(p => p.rating != null), r = avgR.length ? avgR.reduce((s, p) => s + Number(p.rating), 0) / avgR.length : null;
  return `<tfoot><tr><td class="c-pl">${esc(t("Team total"))}</td><td></td><td class="c-rating">${r != null ? `<span class="muted">${esc(t("avg"))}</span> ${r.toFixed(1)}` : ""}</td>
    ${SB_STATS.map(c => `<td class="num">${(c.fmt || k)(sum(c.key))}</td>`).join("")}<td class="c-build" title="${esc(t("Souls the team spent on items"))}">${k(rows.reduce((s, p) => s + sbVal(p, "build"), 0))} <span class="muted">${esc(t("on items"))}</span></td><td></td><td></td></tr></tfoot>`;
}
function sbTable(m, rows, focusId, lobby) {
  return `<div class="lgr-scroll"><table class="lgr m-flex">${sbHead(m, lobby)}<tbody>${sbSorted(rows).map(p => sbRow(m, p, focusId, lobby)).join("")}</tbody>${lobby ? "" : sbTotals(m, rows)}</table></div>`;
}
function mxBoard(m, fp) {
  const order = fp ? [fp.team, 1 - fp.team] : [0, 1];
  const bar = `<div class="lgr-bar"><div class="seg" role="group" aria-label="${esc(t("Scoreboard layout"))}">
      <button type="button" data-mode="team" aria-pressed="${sbMode === "team"}">${esc(t("By team"))}</button><button type="button" data-mode="lobby" aria-pressed="${sbMode === "lobby"}">${esc(t("Whole lobby"))}</button></div>
    <span class="muted">${esc(t("Click a column to sort it. Click a player for their build order, ability order and souls."))}</span></div>`;
  if (sbMode === "lobby") return `${bar}<section class="lgr-sheet lobby">${sbTable(m, m.players, fp?.id, true)}</section>`;
  return bar + order.map(tm => `<section class="lgr-sheet" style="--team:${TEAM_COLOR[tm]}">${sbTeamHead(m, tm)}${sbTable(m, m.players.filter(p => p.team === tm), fp?.id, false)}</section>`).join("");
}
function mxDetail(m, p) {
  const T = m.secs || 1, N = m.players.length;
  const stat = (key, label, v, low) => {
    const pl = key ? (low ? 1 + m.players.filter(q => mxVal(q, key) < mxVal(p, key)).length : lobbyPlace(m, p, key)) : null;
    return `<div class="ps"><small>${esc(t(label))}</small><b>${v}</b>${pl ? `<span class="${pl <= 3 ? "top" : ""}">${esc(t("#{n} of {m}", { n: pl, m: N }))}</span>` : ""}</div>`;
  };
  const kda = ((p.k + p.a) / Math.max(1, p.d)).toFixed(2);
  return `<div class="mx-detail" style="--team:${TEAM_COLOR[p.team]}">
    <div class="ps-grid">${stat("souls", "Souls", k(p.souls))}${stat(null, "KDA", kda)}${stat("dmg", "Hero damage", k(p.dmg))}${stat("obj", "Objective damage", k(p.obj))}${stat("heal", "Healing", k(p.heal))}${stat("taken", "Damage taken", k(p.taken))}${stat("lh", "Last hits", n(p.lh))}${stat(null, "Accuracy", p.acc != null ? `${Math.round(p.acc)}%` : "—")}</div>
    ${p.items?.length ? `<h4>${esc(t("Build order: each item at the minute it was bought"))}</h4>${itemTimeline(p, T)}` : ""}
    <div class="mx-detail-2">
      <div><h4>${esc(t("Ability points, in the order they were spent"))}</h4>${abilGrid(p)}</div>
      <div><h4>${esc(t("Souls over the game"))}</h4>${nwSpark(p, T, 300, 50) || `<span class="muted">—</span>`}
        <h4 style="margin-top:12px">${esc(t("Where the souls came from"))}</h4>${goldBar(p) || `<span class="muted">—</span>`}</div>
    </div>
  </div>`;
}

// ---- the squad: compact cards, more on hover ----
function squadCard(m, p, isFocus) {
  const kda = ((p.k + p.a) / Math.max(1, p.d)).toFixed(2);
  const nemP = p.nemesis?.hero ? m.players.find(q => q.hero === p.nemesis.hero && q.team !== p.team) : null;
  const fresh = p.new_badges || [];
  return `<article class="sq-card ${p.won ? "won" : "lost"} ${isFocus ? "me" : ""}" style="--team:${TEAM_COLOR[p.team]}" tabindex="0">
    <div class="sq-art">${img(thumb(p.hero_image, 220, 280), p.hero)}<span class="sq-place">#${p.place ?? "–"}</span>${p.mvp ? `<span class="sq-mvp">${esc(t("MVP"))}</span>` : ""}</div>
    <div class="sq-main">
      <div class="sq-head"><div><a class="sq-name" href="/p/${slug(p.name)}">${esc(p.name)}</a><span class="sq-hero">${esc(p.hero)}${p.lane_name ? ` · ${esc(t("{lane} lane", { lane: p.lane_name }))}` : ""}</span></div>
        <span class="sq-grade">${seal(p.grade, p.grade_color)}<b>${p.rating != null ? Number(p.rating).toFixed(1) : "—"}</b></span></div>
      <div class="sq-kda">${L(`<b>${p.k}</b><i>/</i><b class="d">${p.d}</b><i>/</i><b>${p.a}</b>`)}<span>${esc(t("KDA {x}", { x: kda }))}</span></div>
      <div class="sq-stats">
        <span><small>${esc(t("Souls"))}</small><b>${k(p.souls)}</b>${placeTag(m, p, "souls")}</span>
        <span><small>${esc(t("Damage"))}</small><b>${k(p.dmg)}</b>${placeTag(m, p, "dmg")}</span>
        <span><small>${esc(t("Healing"))}</small><b>${k(p.heal)}</b>${placeTag(m, p, "heal")}</span>
        <span><small>${esc(t("Accuracy"))}</small><b>${p.acc != null ? `${Math.round(p.acc)}%` : "—"}</b></span>
      </div>
      ${fresh.length ? `<div class="sq-new">${fresh.map(b => `<span class="sq-medal" style="--tc:${TIER_COLOR[b.tier]}">${medalArt(b.tier, "have", "", b.cat, b.id)}${esc(t("First time: {m}", { m: medalName(b.id, b.name) }))}</span>`).join("")}</div>` : ""}
    </div>
    <div class="sq-more"><div>
      <div class="sq-more-grid">
        <div><h4>${esc(t("Souls over the game"))}</h4>${nwSpark(p, m.secs || 1, 260, 40) || `<span class="muted">—</span>`}</div>
        <div><h4>${esc(t("Where the souls came from"))}</h4>${goldBar(p) || `<span class="muted">—</span>`}</div>
      </div>
      <div class="sq-foot">${nemP ? `<span class="sq-nem">${img(thumb(nemP.hero_image, 48, 48), nemP.hero)}${esc(t("Died most to {hero} ×{n}", { hero: p.nemesis.hero, n: p.nemesis.count }))}</span>` : ""}
        <span class="muted">${esc(t("Damage taken {x} · {n} last hits", { x: k(p.taken), n: n(p.lh) }))}</span></div>
      ${itemRow(p, false)}
    </div></div>
  </article>`;
}

// ---- how the game went ----
function mxLead(m, beats = [], turn = null) {
  const T = m.secs || (m.soul_lead.at(-1)?.t) || 1;
  const pts = m.soul_lead || [];
  const max = Math.max(2000, ...pts.map(p => Math.abs(p.lead)));
  const W = 1000, H = 220, mid = H / 2, x = s => s / T * W, y = v => mid - v / max * (mid - 14);
  const leadAt = s => { if (!pts.length) return 0; let a = pts[0]; for (const p of pts) { if (p.t <= s) a = p; else return a.lead + (p.lead - a.lead) * ((s - a.t) / Math.max(1, p.t - a.t)); } return a.lead; };
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.lead).toFixed(1)}`).join("");
  const step = T > 2400 ? 600 : 300, ticks = []; for (let s = step; s < T - Math.max(90, T * .12); s += step) ticks.push(s);
  const pct = s => `${Math.max(0, Math.min(100, s / T * 100)).toFixed(2)}%`;
  const ytop = v => `${(y(v) / H * 100).toFixed(2)}%`;
  const scale = max >= 10000 ? `${Math.round(max / 1000)}k` : k(max);
  const ev = (m.events || []).map(e => {
    const who = m.teams[e.team]?.name || "";
    const what = e.kind === "midboss" ? t("Mid-Boss") : t("Soul Urn");
    return `<span class="mx-ev ${e.kind}" style="left:${pct(e.t)};top:${ytop(leadAt(e.t))};--team:${TEAM_COLOR[e.team]}" ${tip(`<b>${esc(what)}</b> · ${esc(t("taken by {team}", { team: who }))}<br>${esc(t("between {a} and {b}", { a: mmss(e.from), b: mmss(e.t) }))}`)}>${objImg(e.kind)}</span>`;
  }).join("");
  return `${mxIcons()}<div class="mx-story" data-T="${T}">
    <div class="mx-story-key"><span><i style="background:${TEAM_COLOR[0]}"></i>${esc(t("Above the line: {team} has more souls", { team: m.teams[0].name }))}</span><span><i style="background:${TEAM_COLOR[1]}"></i>${esc(t("Below: {team}", { team: m.teams[1].name }))}</span>
      <span>${objImg("midboss")} ${esc(t("Mid-Boss"))}</span><span>${objImg("urn")} ${esc(t("Soul Urn"))}</span></div>
    <div class="mx-chart">
      <span class="mx-y top">+${esc(scale)}</span><span class="mx-y mid">0</span><span class="mx-y bot">−${esc(scale)}</span>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="${esc(t("Soul lead over the game"))}">
        <defs><clipPath id="mx-up"><rect width="${W}" height="${mid}"/></clipPath><clipPath id="mx-dn"><rect y="${mid}" width="${W}" height="${mid}"/></clipPath></defs>
        ${ticks.map(s => `<line x1="${x(s)}" x2="${x(s)}" y1="0" y2="${H}" class="tick"/>`).join("")}
        ${line ? `<path d="${line}L${W},${mid}L0,${mid}Z" fill="${TEAM_COLOR[0]}" fill-opacity=".32" clip-path="url(#mx-up)"/><path d="${line}L${W},${mid}L0,${mid}Z" fill="${TEAM_COLOR[1]}" fill-opacity=".32" clip-path="url(#mx-dn)"/>` : ""}
        <line x1="0" x2="${W}" y1="${mid}" y2="${mid}" class="mid"/>
        ${line ? `<path d="${line}" class="lead"/>` : ""}
      </svg>
      <div class="mx-events">${ev}${beats.map((b, i) => `<span class="mx-beat b-${b.kind}" style="left:${pct(b.t)};top:${ytop(leadAt(b.t))};--up:${beats.slice(0, i).reverse().findIndex(q => Math.abs(q.t - b.t) / T > .032) < 0 ? i : beats.slice(0, i).reverse().findIndex(q => Math.abs(q.t - b.t) / T > .032)}" ${tip(`<b>${esc(b.head)}</b> · ${esc(mmss(b.t))}<br>${esc(b.text)}`)}>${i + 1}</span>`).join("")}</div>
      <div class="mx-cursor" hidden><i></i><span></span></div>
    </div>
    <div class="mx-axis">${ticks.map(s => `<span style="left:${pct(s)}">${mmss(s)}</span>`).join("")}<span class="end" style="left:100%">${esc(m.duration)}</span></div>
  </div>`;
}
// every squad kill and death on one time line
function mxTracks(m) {
  const T = m.secs || (m.soul_lead?.at(-1)?.t) || 1, step = T > 2400 ? 600 : 300, ticks = []; for (let s = step; s < T - Math.max(90, T * .12); s += step) ticks.push(s);
  const pct = s => `${Math.max(0, Math.min(100, s / T * 100)).toFixed(2)}%`;
  const squad = m.players.filter(p => p.squad).sort((a, b) => a.team - b.team || (a.place ?? 99) - (b.place ?? 99));
  if (!squad.length) return "";
  return `<div class="mx-story mx-only-tracks">
    ${squad.length ? `<div class="mx-tracks">${squad.map(p => `<div class="mx-track" style="--team:${TEAM_COLOR[p.team]}">
        <span class="who">${img(thumb(p.hero_image, 56, 56), p.hero)}<b>${esc(p.name)}</b></span>
        <span class="lane">${ticks.map(s => `<i class="grid" style="left:${pct(s)}"></i>`).join("")}
          ${(p.kills_at || []).map(([s, h]) => { const v = heroById(m, h); return `<span class="mk kill" style="left:${pct(s)}" ${tip(`<b>${esc(mmss(s))}</b> · ${esc(t("{name} killed {hero}", { name: p.name, hero: v ? pname(v) + " (" + v.hero + ")" : "?" }))}`, v ? thumb(v.hero_image, 64, 64) : "")}>${ico("i-kill")}</span>`; }).join("")}
          ${(p.deaths_at || []).map(([s, h]) => { const v = heroById(m, h); return `<span class="mk death" style="left:${pct(s)}" ${tip(`<b>${esc(mmss(s))}</b> · ${esc(t("{name} died to {hero}", { name: p.name, hero: v ? pname(v) + " (" + v.hero + ")" : t("the game") }))}`, v ? thumb(v.hero_image, 64, 64) : "")}>${ico("i-skull")}</span>`; }).join("")}</span>
        <span class="tally">${ico("i-kill", "k")}${p.kills_at?.length ?? p.k} ${ico("i-skull", "d")}${p.deaths_at?.length ?? p.d}</span></div>`).join("")}</div>` : ""}
    <div class="mx-axis tr">${ticks.map(s => `<span style="left:${pct(s)}">${mmss(s)}</span>`).join("")}<span class="end" style="left:100%">${esc(m.duration)}</span></div></div>`;
}

// ---- who carried: each side's souls, damage, fights and objectives split between its six players ----
const SHARE_COLS = ["#C9A227", "#B0603A", "#5E9E3A", "#2B6FA8", "#8C5FC8", "#8E7C61"];
const SHARE_KEYS = [["souls", "Souls"], ["dmg", "Hero damage"], ["ka", "Kills + assists"], ["obj", "Objective damage"], ["heal", "Healing"], ["taken", "Damage taken"]];
function mxShare(m, fp) {
  const order = fp ? [fp.team, 1 - fp.team] : [0, 1];
  return `<div class="sh-teams">${order.map(tm => {
    const ps = m.players.filter(p => p.team === tm).sort((a, b) => (a.place ?? 99) - (b.place ?? 99));
    const col = new Map(ps.map((p, i) => [p, SHARE_COLS[i % SHARE_COLS.length]]));
    return `<section class="sh-team" style="--team:${TEAM_COLOR[tm]}"><h3>${esc(m.teams[tm].name)} <span class="lgr-stamp ${m.teams[tm].won ? "win" : "loss"}">${esc(t(m.teams[tm].won ? "Victory" : "Defeat"))}</span></h3>
      <div class="sh-key">${ps.map(p => `<span class="${p.squad ? "sq" : ""}" style="--c:${col.get(p)}">${img(thumb(p.hero_image, 64, 64), p.hero)}<b>${esc(pname(p))}</b></span>`).join("")}</div>
      ${SHARE_KEYS.map(([key, label]) => { const tot = ps.reduce((s, p) => s + mxVal(p, key), 0); if (!tot) return "";
        return `<div class="sh-row"><small>${esc(t(label))}</small><div class="sh-bar">${ps.map(p => { const v = mxVal(p, key), f = v / tot; return f > 0 ? `<i class="${p.squad ? "sq" : ""}" style="flex:${f.toFixed(4)};--c:${col.get(p)}" ${tip(`<b>${esc(pname(p))}</b> · ${esc(p.hero)}<br>${esc(t(label))}: ${key === "ka" ? n(v) : k(v)} (${Math.round(f * 100)}%)`)}>${f >= .11 ? `${img(thumb(p.hero_image, 48, 48), "")}<em>${Math.round(f * 100)}%</em>` : ""}</i>` : ""; }).join("")}</div></div>`; }).join("")}
    </section>`; }).join("")}</div>`;
}

// ---- the lobby side by side ----
function mxCompare(m) {
  const rows = m.players.slice().sort((a, b) => mxVal(b, mxMetric) - mxVal(a, mxMetric));
  const max = Math.max(1, ...rows.map(p => mxVal(p, mxMetric)));
  return `<div class="filters mx-metrics" role="group" aria-label="${esc(t("Compare by"))}">${MX_METRICS.map(([key, l]) => `<button type="button" data-metric="${key}" aria-pressed="${key === mxMetric}">${esc(t(l))}</button>`).join("")}</div>
    <div class="mx-bars" style="--rows:${Math.ceil(rows.length / 2)}">${rows.map((p, i) => { const v = mxVal(p, mxMetric); return `<div class="mx-bar ${p.squad ? "sq" : ""}" style="--team:${TEAM_COLOR[p.team]}">
      <span class="n">${i + 1}</span>
      <span class="face">${img(thumb(p.hero_image, 104, 104), p.hero)}</span>
      <span class="who"><b>${esc(pname(p))}</b><small>${esc(p.hero)}</small></span>
      <span class="track"><i style="width:${(100 * v / max).toFixed(1)}%"><b>${mxMetric === "ka" ? v : k(v)}</b></i></span></div>`; }).join("")}</div>`;
}

// ---- lanes at 10:00: Gloat art for the side that won the lane, Critical for the side that lost ----
function mxLanes(m) {
  if (!m.lanes?.length) return "";
  return `<div class="mx-lanes">${m.lanes.map(l => {
    const sides = [0, 1].map(tm => l.sides?.find(s => s.team === tm) || { team: tm, souls: 0, heroes: [] });
    const tot = Math.max(1, sides[0].souls + sides[1].souls);
    const art = (s, tm) => `<div class="ln-art t${tm}" style="--team:${TEAM_COLOR[tm]}">${s.heroes.map(h => { const p = m.players.find(q => q.hero_id === h.hero_id && q.team === tm); const won = !l.draw && l.team === tm, lost = !l.draw && l.team !== tm;
      return `<span class="ln-hero ${won ? "won" : lost ? "lost" : ""} ${p?.squad ? "sq" : ""}" ${tip(`<b>${esc(p ? pname(p) : "")}</b> · ${esc(p?.hero || "")}<br>${esc(t("{n} souls at 10:00", { n: n(h.souls) }))}`)}>${img(thumb(h.img || p?.hero_image, 180, 220), p?.hero || "")}${p?.squad ? `<i>${esc(p.name)}</i>` : ""}</span>`; }).join("")}</div>`;
    return `<div class="mx-lane" style="--lane:${LANE_COLOR[l.lane] || "#9C8763"}">
      <span class="ln-name">${esc(t("{lane} lane", { lane: l.lane }))}</span>
      ${art(sides[0], 0)}
      <div class="ln-mid">
        <div class="ln-nums"><b style="color:${TEAM_COLOR[0]}">${k(sides[0].souls)}</b><span>${esc(l.draw ? t("Even") : t("{team} won the lane", { team: m.teams[l.team]?.name || "" }))}</span><b style="color:${TEAM_COLOR[1]}">${k(sides[1].souls)}</b></div>
        <div class="ln-tug"><i style="width:${(100 * sides[0].souls / tot).toFixed(1)}%;background:${TEAM_COLOR[0]}"></i><i style="background:${TEAM_COLOR[1]}"></i></div>
        <small>${esc(t("souls at 10:00"))}${l.draw ? "" : ` · ${esc(t("margin {x}", { x: k(l.margin) }))}`}</small>
      </div>
      ${art(sides[1], 1)}
    </div>`;
  }).join("")}</div>`;
}

// ---- a game that doesn't count: the stamp on it, and the button and the window only teacup gets (the server checks it: server/admin.mjs, "off") ----
const offStamp = (id, why = offWhy(id)) => `<span class="mx-off" ${tip(esc(t("It stays in the history and in everybody's totals, but gives no medals and counts on no board.")))}><b>${esc(t("Doesn't count"))}</b><i ${why ? "" : "hidden"} data-own="off">${esc(why)}</i></span>`;
const OFF_WHY = ["Someone threw it", "Someone left", "Just for fun", "A cheater in the lobby"];
async function offSet(id, v, label) {   // v: { r: why }, or null: it counts again
  const r = await fetch("/site/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ a: "set", part: "off", put: { [id]: v }, label }) }), j = await r.json().catch(() => ({}));
  if (!r.ok || !j.book) throw new Error(t(j.error || "That wasn't saved. Try again."));
  document.cookie = `ffx_rev=${j.book.rev};path=/;max-age=240;samesite=lax`; offNews(j.book.off);
}
function offButton(m, fresh) {
  const row = $(".mx-topbar .dc-row"), id = String(m.match_id), off = isOff(id); if (!row || !AUTH.user?.admin || !m.players.some(p => p.squad) || (!off && ["private", "other"].includes(modeOf(m.mode)))) return;
  row.querySelector(".mx-offb")?.remove(); row.insertAdjacentHTML("beforeend", `<button type="button" class="btn mx-offb">${esc(t(off ? "Count this game again" : "Don't count this game"))}</button>`);
  const label = `${m.start ? day(m.start) : `Game ${id}`}, ${m.players.filter(p => p.squad).map(p => p.name).join(" & ")}`;
  // the stamp comes down (or off) at once; the numbers on the page follow when the server has worked them out
  const seen = say => { $(".mx-banner .mx-off")?.remove(); if (!off) { ($(".mx-banner .mx-ns") || $(".mx-verdict"))?.insertAdjacentHTML("afterend", offStamp(id)); $(".mx-banner .mx-off")?.classList.add("hit"); wireTips($(".mx-mid")); } toast(t(say)); offButton(m, fresh); fresh(); };
  row.querySelector(".mx-offb").addEventListener("click", async e => {
    if (!off) return openOff(m, why => offSet(id, { r: why }, `Doesn't count: ${label}`), () => seen("Out of the medals and the boards."));
    const b = e.currentTarget; b.disabled = true; try { await offSet(id, null, `Counts again: ${label}`); play("remove"); seen("It counts again."); } catch (x) { b.disabled = false; play("error"); toast(x.message); }
  });
}
// why it doesn't count, and what that takes away. `save(why)` keeps it, `then()` comes after the window has closed
async function openOff(m, save, then) {
  const id = String(m.match_id), mc = await api("type=medal_case", 120000).catch(() => null), gone = {}, stay = {};
  for (const b of mc?.badges || []) for (const [nm, x] of Object.entries(b.players || {})) if (String(x.first_match) === id) ((x.times > 1 ? stay : gone)[nm] ||= []).push(medalName(b.id, b.name));
  const says = (o, f) => Object.entries(o).map(([nm, L]) => t(f, { name: nm, m: and(L) })).join(" "), dlg = document.createElement("dialog"); dlg.className = "off-dlg"; dlg.setAttribute("aria-labelledby", "off-h"); document.body.append(dlg);
  dlg.innerHTML = `<form><div class="off-top"><h2 id="off-h">${esc(t("Don't count this game?"))}</h2>${offStamp(id, "")}</div>
      <p>${esc(t("It gives no medals, and no board, record, award or yearbook counts it. It stays in the history, in everybody's in-game totals and in their rank."))}</p>
      ${Object.keys(gone).length ? `<p class="off-lose">${esc(says(gone, "{name} loses {m}."))}</p>` : ""}${Object.keys(stay).length ? `<p class="muted">${esc(says(stay, "{name} keeps {m}, from another game."))}</p>` : ""}
      <fieldset><legend>${esc(t("Why? Everybody can read it."))}</legend><div class="off-why">${OFF_WHY.map(w => `<button type="button" class="btn" data-why="${esc(t(w))}" aria-pressed="false">${esc(t(w))}</button>`).join("")}</div>
      <input name="why" maxlength="80" autocomplete="off" placeholder="${esc(t("Or in your own words"))}" aria-label="${esc(t("Why it doesn't count"))}"></fieldset>
      <p class="off-msg" role="status"></p><div class="row"><button class="btn solid" type="submit">${esc(t("Don't count it"))}</button><button class="btn" type="button" data-shut>${esc(t("Cancel"))}</button></div></form>`;
  const box = dlg.querySelector("input"), says1 = dlg.querySelector(".mx-off i"), msg = dlg.querySelector(".off-msg");
  const show = () => { const v = box.value.trim(); says1.textContent = v; says1.hidden = !v; dlg.querySelectorAll("[data-why]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.why === v))); };
  dlg.addEventListener("click", e => { if (e.target === dlg || e.target.closest("[data-shut]")) return dlg.close(); const w = e.target.closest("[data-why]"); if (w) { box.value = box.value.trim() === w.dataset.why ? "" : w.dataset.why; play("tap"); show(); } });
  box.addEventListener("input", show); dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("submit", async e => { e.preventDefault(); const b = dlg.querySelector("[type=submit]"); b.disabled = true; msg.textContent = t("Saving…"); try { await save(box.value.trim()); play("save"); dlg.close(); then(); } catch (x) { b.disabled = false; msg.textContent = x.message; play("error"); } });
  dlg.showModal(); play("open");
}
async function viewMatch(soft, id, who) {
  const mine = token;
  if (!soft) waitWith(`<a class="back" href="${who ? `/p/${slug(who)}` : "/games"}">${esc(t("Back"))}</a><div style="height:14px"></div>${skeleton(3, 150)}`);
  const [, m] = await Promise.all([siteData(), api(`type=match_data&match_id=${encodeURIComponent(id)}`, 600000)]);
  if (mine !== token) return;
  const fp = who ? m.players.find(p => p.squad && p.name && p.name.toLowerCase() === String(who).toLowerCase()) : null;
  const squad = m.players.filter(p => p.squad).sort((a, b) => (b === fp) - (a === fp) || (a.place ?? 99) - (b.place ?? 99));
  const order = fp ? [fp.team, 1 - fp.team] : [0, 1];
  view.innerHTML = `${mxIcons()}<div class="mx-topbar"><a class="back" href="${fp ? `/p/${slug(fp.name)}` : "/games"}">${esc(fp ? t("Back to {name}'s file", { name: fp.name }) : t("Back to the history"))}</a>
      <span class="dc-row">${m.image ? `<button class="btn" type="button" data-pic="${esc((fp && m.images?.[fp.id]) || m.image)}" data-cap="${esc(t("Match {id} for Discord", { id: m.match_id }))}">${esc(t("Discord picture"))}</button>` : ""}${dcBtn("match", { match: m.match_id, player: fp?.name })}</span></div>
    ${mxBanner(m, fp)}
    ${mxTaleHtml(m)}
    <div id="mx-mem"></div>
    <h2 class="mx-h2">${esc(t("Scoreboard"))}</h2>
    <div id="mx-board">${mxBoard(m, fp)}</div>
    ${squad.length ? `<h2 class="mx-h2">${esc(t(squad.length === 1 ? "The squad member in this game" : "The squad in this game"))}</h2><p class="muted mx-note">${esc(t("Hover a card for their souls, build and who got them most."))}</p><div class="sq-cards">${squad.map(p => squadCard(m, p, p === fp)).join("")}</div>` : ""}
    <h2 class="mx-h2">${esc(t("Who carried"))}</h2>${mxShare(m, fp)}
    ${squad.length ? `<h2 class="mx-h2">${esc(t("Every squad kill and death"))}</h2>${mxTracks(m)}` : ""}
    <h2 class="mx-h2">${esc(t("The lobby side by side"))}</h2><div id="mx-compare">${mxCompare(m)}</div>
    ${m.lanes?.length ? `<h2 class="mx-h2">${esc(t("Lanes at 10:00"))}</h2>${mxLanes(m)}` : ""}
    <p class="muted mx-note" style="margin-top:22px">${esc(t("Match {id}", { id: m.match_id }))}${m.notes?.length ? ` · ${m.notes.map(esc).join(" · ")}` : ""}</p>`;
  wireTips(view); inkLead(m, mxTale(m)?.turn); inkMarks(view);
  authReady.then(() => mine === token && offButton(m, () => siteData().then(() => mine === token && viewMatch(true, id, who)).catch(() => {})));
  const cmp = $("#mx-compare");
  cmp.addEventListener("click", e => { const b = e.target.closest("[data-metric]"); if (!b) return; mxMetric = b.dataset.metric; cmp.innerHTML = mxCompare(m); });
  // clips and pictures the squad linked to this game
  api("type=memories", 15000).then(mm => {
    const box = $("#mx-mem"), list = (mm.posts || []).filter(x => x.match_id === String(m.match_id));
    if (!box || !list.length) return;
    box.innerHTML = `<h2 class="mx-h2">${esc(t(list.length === 1 ? "A memory from this game" : "Memories from this game"))}</h2><div class="mem-grid mx-memgrid">${list.map(memCard).join("")}</div>`;
    box.querySelectorAll("[data-mem]").forEach(b => b.addEventListener("click", () => memOpen(list.find(x => x.id === b.dataset.mem), null, list)));
  }).catch(() => {});
  const board = $("#mx-board");
  const toggle = tr => {
    const open = tr.getAttribute("aria-expanded") === "true", nx = tr.nextElementSibling;
    if (open) { nx?.classList.contains("mx-xrow") && nx.remove(); tr.setAttribute("aria-expanded", "false"); return; }
    const [pid, slot] = tr.dataset.pid.split(":"), p = m.players.find(q => q.id === pid && String(q.slot) === slot);
    tr.insertAdjacentHTML("afterend", `<tr class="mx-xrow" style="--team:${TEAM_COLOR[p.team]}"><td colspan="${SB_NCOLS}">${mxDetail(m, p)}</td></tr>`);
    tr.setAttribute("aria-expanded", "true");
  };
  board.addEventListener("click", e => {
    const md = e.target.closest("[data-mode]");
    if (md) { sbMode = md.dataset.mode; board.innerHTML = mxBoard(m, fp); return; }
    const th = e.target.closest("th[data-sort]");
    if (th) {
      const key = th.dataset.sort, lowFirst = key === "place" || key === "d";
      sbSort = sbSort.key === key ? { key, dir: -sbSort.dir } : { key, dir: lowFirst ? 1 : -1 };
      board.innerHTML = mxBoard(m, fp); board.querySelector(`th[data-sort="${key}"] button`)?.focus(); return;
    }
    const tr = e.target.closest(".lgr-r");
    if (tr && !e.target.closest("a")) toggle(tr);
  });
  board.addEventListener("keydown", e => { const tr = e.target.closest(".lgr-r"); if (tr && e.target === tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(tr); } });
  // touch screens can't hover: a tap opens a squad card instead
  view.querySelectorAll(".sq-card").forEach(c => c.addEventListener("click", e => { if (!e.target.closest("a") && matchMedia("(hover: none)").matches) c.classList.toggle("open"); }));
  // the chart reads out the soul lead under the pointer
  const chart = $(".mx-chart"), cur = $(".mx-cursor"), pts = m.soul_lead || [], T = m.secs || pts.at(-1)?.t || 1;
  if (chart && pts.length > 1) {
    chart.addEventListener("pointermove", e => {
      if (e.target.closest(".mx-ev,.mx-beat")) { cur.hidden = true; return; }
      const r = chart.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), s = f * T;
      const p = pts.reduce((a, b) => Math.abs(b.t - s) < Math.abs(a.t - s) ? b : a);
      cur.hidden = false; cur.style.left = `${(p.t / T * 100).toFixed(2)}%`;
      const tm = p.lead >= 0 ? 0 : 1;
      cur.lastElementChild.innerHTML = `${esc(mmss(p.t))} · ${p.lead === 0 ? esc(t("even")) : `<b style="color:${TEAM_COLOR[tm]}">${esc(m.teams[tm].name)}</b> ${esc(t("ahead by {x}", { x: k(Math.abs(p.lead)) }))}`}`;
      cur.classList.toggle("flip", f > .7);
    });
    chart.addEventListener("pointerleave", () => { cur.hidden = true; });
  }
}

// ---------- player file ----------
const PTABS = [["file", "The file"], ["history", "Match history"], ["rank", "Rank"], ["heroes", "Heroes"], ["stats", "Every stat"], ["album", "Stamp album"], ["rivals", "Rivals"], ["week", "Their week"], ["pictures", "Pictures"]];
async function viewPlayer(soft, name, tab = "file", arg) {
  const mine = token;
  const d = await siteData();
  if (mine !== token) return;
  // /p/elyas?rank=Phantom%203 previews a rank in the real profile (from the test bench)
  const testRank = new URLSearchParams(location.search).get("rank") || "";
  const fake = testRank ? fakeRank(testRank) : null, real = player(name);
  const p = real && fake ? { ...real, rank: fake } : real;
  if (!p) { view.innerHTML = `<h1>${esc(t("No file for “{name}”", { name }))}</h1><p class="lede">${esc(t("That name isn't in the squad. Pick one of the five:"))}</p><div class="pick" style="margin-top:14px">${d.players.map(x => `<a href="/p/${slug(x.name)}">${img(thumb(x.photo, 56, 56), x.name)}${esc(x.name)}</a>`).join("")}</div>`; return; }
  if (tab === "medals") tab = "album";
  if (!PTABS.some(x => x[0] === tab)) tab = "file";
  const wk = p.week;
  if (soft && view.dataset.file === p.id && view.dataset.rank === (fake ? testRank : "") && $("#ptab")) {
    // same file: only the tab content changes, the header and scroll position stay put
    view.querySelectorAll(".subtabs a").forEach(a => { if ((a.getAttribute("href").split("/")[3] || "file") === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    view.querySelectorAll(".pick a").forEach(a => { a.href = a.getAttribute("href").split("/").slice(0, 3).join("/") + "/" + tab; });
    const box = $("#ptab");
    if (box.dataset.tab === tab) box.style.opacity = ".55"; else { box.style.minHeight = box.offsetHeight + "px"; box.innerHTML = skeleton(6, 58); }
    return fillTab(box, p, tab, arg);
  }
  view.dataset.file = p.id; view.dataset.rank = fake ? testRank : "";
  view.innerHTML = `${fake ? `<div class="note test-note">${esc(t("Test preview: {name} shown as {rank}. Nothing is saved.", { name: p.name, rank: fake.name }))} <a href="/test">${esc(t("Back to the test bench"))}</a> · <a href="/p/${slug(p.name)}">${esc(t("Real profile"))}</a></div>` : ""}
    <div class="pick" aria-label="${esc(t("Squad"))}">${d.players.map(x => `<a href="/p/${slug(x.name)}/${tab}" ${x.id === p.id ? 'aria-current="page"' : ""}>${img(thumb(x.photo, 56, 56), x.name)}${esc(x.name)}</a>`).join("")}</div>
    <div class="file">
      <div class="pf-pic">${hatFor(p)}<div class="frame"><div class="frame-in">${img(thumb(p.photo, 480, 640), p.name)}${rankBadge(p)}</div></div></div>
      <div class="ident">
        ${rankShow(p)}
        <div class="muted num" style="font:600 16px var(--cond)">${esc(t("Operative file · plays {hero}", { hero: p.identity_hero }))}</div>
        <h1>${esc(p.name)}</h1>
        <div class="row" style="margin-top:8px;font:600 19px var(--cond)"><span>${rankLine(p)}</span>${p.rank?.peak ? `<span class="chip">${esc(t("Season peak {x}", { x: p.rank.peak }))}</span>` : ""}${p.rank?.win_streak > 1 ? `<span class="chip">${esc(t("{n} ranked wins in a row", { n: p.rank.win_streak }))}</span>` : ""}</div>
        <div class="facts">
          <div class="fact"><small>${esc(t("Medals"))}</small><b>${L(`${p.medals.count}<span class="muted" style="font-size:18px"> / ${p.medals.total}</span>`)}</b></div>
          <div class="fact"><small>${esc(t("Legendary"))}</small><b style="color:var(--gold-dk)">${p.medals.legendary}</b></div>
          <div class="fact"><small>${esc(t("This week"))}</small><b>${wk?.games ? L(`${wk.wins}–${wk.games - wk.wins}`) : "—"}</b></div>
          <div class="fact"><small>${esc(t("Week avg rating"))}</small><b>${wk?.games ? pct(wk.avg_rating) : "—"}</b></div>
          ${p.last_game ? `<div class="fact"><small>${esc(t("Last squad game"))}</small><b><a class="btn" style="padding:3px 10px;font-size:16px" href="${matchHref(p.last_game.match_id, p.name)}">${esc(resTxt(p.last_game))} · ${esc(p.last_game.hero)} · ${esc(ago(p.last_game.start))}</a></b></div>` : ""}
        </div>
        <div class="dc-row pf-dc">${dcBtn("player", { player: p.name }, "Post {name}'s card".replace("{name}", p.name))}${dcBtn("week", { player: p.name, week: "current" }, "Post their week")}<a class="btn alm-btn" href="/yearbook/${slug(p.name)}">${esc(t("Their year"))}</a></div>
        <div class="pf-form" id="pf-form" aria-label="${esc(t("Recent games"))}"></div>
      </div>
    </div>
    <nav class="subtabs ptabs" aria-label="${esc(p.name)}">${PTABS.map(([key, l]) => `<a href="/p/${slug(p.name)}/${key}" ${key === tab ? 'aria-current="page"' : ""}>${esc(t(l))}</a>`).join("")}</nav>
    <div id="ptab">${skeleton(6, 58)}</div>`;
  startRankFx($(".rank-show"));
  api("type=live", 45000).then(lv => {
    const on = (lv?.playing || []).includes(p.name) || (lv?.matches || []).some(m => m.players.some(q => q.squad && q.name === p.name));
    const row = view.dataset.file === p.id && $(".ident .row");
    if (on && row && !row.querySelector(".live-chip")) row.insertAdjacentHTML("beforeend", `<span class="chip live-chip"><span class="live-dot"></span>${esc(t("Playing right now"))}</span>`);
  }).catch(() => {});
  if (!fake) { pfForm(p); if (WINTER) Promise.all([authReady, winterReady]).then(() => view.dataset.file === p.id && pfHat(p)).catch(() => {}); }
  return fillTab($("#ptab"), p, tab, arg);
}
// the last 12 games as a strip of hero tiles under the player's name
// your own page has a button for your hat; teacup has one on everybody's
function pfHat(p) {
  const el = $(".pf-pic"), mine = me() === p.name; el?.querySelector(".pf-hat")?.remove(); if (!el || !WINTER || !(mine && mayI("hats") || AUTH.user?.admin)) return;
  el.insertAdjacentHTML("beforeend", `<button type="button" class="btn pf-hat">${esc(t(hatSpec(p).off ? "Put a hat on" : mine ? "Move my hat" : "Move their hat"))}</button>`);
  el.querySelector(".pf-hat").addEventListener("click", () => openHat(p.name));
}
async function pfForm(p) {
  const el = $("#pf-form"); if (!el) return;
  try {
    const h = await playerHistory(p), last = h.rows.filter(r => r.mode === 0 || r.mode === 1).sort((a, b) => b.start - a.start).slice(0, 12);
    if (!last.length || !$("#pf-form")) return;
    const sc = last.filter(r => scored(r) && !r.off), w = sc.filter(r => r.won).length;
    let streak = 0; for (const r of sc) { if (r.won !== sc[0].won) break; streak++; }
    el.innerHTML = `<div class="pf-head"><b>${esc(t("Last {n} games", { n: last.length }))}</b><span>${w}–${sc.length - w}</span>${streak >= 3 ? `<em class="${sc[0].won ? "up" : "down"}">${esc(t(sc[0].won ? "{n} wins in a row" : "{n} losses in a row", { n: streak }))}</em>` : ""}</div>
      <div class="pf-strip">${last.slice().reverse().map((r, i) => { const hero = h.heroes[r.hero] || [];
        return `<a href="${matchHref(r.id, p.name)}" class="${r.ns || r.off ? "v" : r.won ? "w" : "l"}" style="--i:${i}" ${tip(`<b>${esc(resTxt(r))}</b>${r.off ? ` · ${esc(t("doesn't count"))}` : ""}${r.ns ? ` · ${esc(t("a teammate left, so it didn't count"))}` : ""} · ${esc(hero[0] || "")}<br>${r.k}/${r.d}/${r.a}${r.rating != null ? ` · ${r.rating.toFixed(1)}%` : ""} · ${esc(ago(r.start))}`)}>${img(thumb(hero[1], 80, 80), hero[0] || "")}<i>${esc(t(r.ns || r.off ? "–" : r.won ? "W" : "L"))}</i></a>`; }).join("")}</div>`;
    wireTips();
  } catch (e) { el.remove(); }
}
async function fillTab(box, p, tab, arg) {
  box.dataset.tab = tab;
  try {
    if (tab === "file") await tabFile(box, p);
    else if (tab === "history") await tabHistory(box, p, Math.max(1, parseInt(arg, 10) || 1));
    else if (tab === "heroes") await tabHeroes(box, p);
    else if (tab === "rank") await tabRank(box, p);
    else if (tab === "stats") await tabStats(box, p);
    else if (tab === "album") await tabAlbum(box, p);
    else if (tab === "rivals") await tabRivals(box, p);
    else if (tab === "week") await tabWeek(box, p, arg === "last" ? "last" : "current", arg == null);
    else tabPictures(box, p);
  } catch (e) { box.innerHTML = errorBox(e); }
  box.style.opacity = ""; box.style.minHeight = "";
}

// ---------- a player's page: every game, heroes, every stat, stamp album ----------
// History loads every game the player has on record once; filters, sorting and pages all run here.
const HS = { who: null, mode: "all", result: "all", hero: 0, sort: "date", dir: -1, per: 20 };
const HX_ITEMS = new Map(); // "player:match" -> items in buy order
const hxRow = g => ({ id: g[0], start: g[1], hero: g[2], won: g[3], k: g[4], d: g[5], a: g[6], souls: g[7], dur: g[8], mode: g[9], rating: g[10], rp: g[11], mvp: g[12], badge: g[13] ?? null, ns: g[14] === 1, left: g[15] === 1, pts: g[16] ?? null, void: g[17] === 1, get off() { return isOff(g[0]); } });
// Ranked hero points, like the Heroes tab of the in-game profile: 30 points unlock a hero for ranked.
// The server works out what each game gave (win 2, loss 1; Street Brawl, custom lobbies, abandoned and
// low-priority games give nothing; checked hero by hero against the game), so the site just adds them up.
const HERO_PTS = 30;
const heroPts = r => r.pts != null ? r.pts : (r.mode !== 0 && r.mode !== 1) || r.left ? 0 : r.ns ? (r.dur > 180 ? 1 : 0) : r.won ? 2 : 1;
const hxModeOf = { 1: "ranked", 0: "unranked", 2: "other", 3: "brawl" };
const HX_SORTS = [["date", "Date"], ["rating", "Rating"], ["k", "Kills"], ["d", "Deaths"], ["a", "Assists"], ["kda", "KDA"], ["souls", "Souls"], ["dur", "Game length"], ["rp", "Rank points"], ["hero", "Hero"]];
const hxItems = it => it?.length ? itemSlots({ items: it }) : `<span class="gc-noitems">${esc(t("No build recorded"))}</span>`;
// One game as a card: the hero's Gloat art for a win, Critical for a loss, the line, the rating and the build.
function hxCards(rows, h, p) {
  let day = "";
  return rows.map((r, i) => {
    const hero = h.heroes[r.hero] || [], art = (r.ns ? hero[1] : r.won ? hero[2] : hero[3]) || hero[1], brawl = r.mode === 3, href = brawl ? "" : matchHref(r.id, p.name);
    const kda = (r.k + r.a) / Math.max(1, r.d), dt = r.start ? new Date(r.start * 1000) : null;
    // a day heading whenever the date changes (only when the list is in date order)
    let head = "";
    if (HS.sort === "date" && dt) { const label = dt.toLocaleDateString(undefined, innerWidth < 600 ? { weekday: "short", day: "numeric", month: "short" } : { weekday: "long", day: "numeric", month: "long" }); if (label !== day) { day = label; const same = rows.filter(x => x.start && new Date(x.start * 1000).toLocaleDateString(undefined, innerWidth < 600 ? { weekday: "short", day: "numeric", month: "short" } : { weekday: "long", day: "numeric", month: "long" }) === label); const sc = same.filter(x => scored(x) && !x.off), w = sc.filter(x => x.won).length; head = `<div class="gc-day"><b>${esc(label)}</b><span>${sc.length ? esc(t("{w}–{l} on this page", { w, l: sc.length - w })) : ""}</span></div>`; } }
    const tag = href ? "a" : "div", rating = r.rating != null ? gradeOf(r.rating) : null;
    return `${head}<${tag} class="gc ${r.ns ? "ns" : r.won ? "won" : "lost"} ${brawl ? "brawl" : ""} ${r.off ? "nc" : ""}" ${href ? `href="${href}"` : ""} style="--i:${i}" ${r.ns ? `title="${esc(t("Not scored: someone on the team left, so the game didn't count"))}"` : ""}>
      <div class="gc-art">${img(thumb(art, 300), hero[0] || "")}<span class="gc-res">${esc(resTxt(r))}</span></div>
      <div class="gc-main"><div class="gc-hero"><b>${esc(hero[0] || "?")}</b>${r.mvp === 1 ? `<span class="tag">${esc(t("MVP"))}</span>` : r.mvp === 2 ? `<span class="tag key">${esc(t("KEY"))}</span>` : ""}</div>
        <div class="gc-meta">${hxModeTag(r)}${offTag(r.id)}<span>${esc(r.start ? ago(r.start) : "")}</span><span class="dot">·</span><span>${clock(r.dur)}</span></div></div>
      <div class="gc-kda"><div class="gc-line"><b>${r.k}</b><i>/</i><b class="d">${r.d}</b><i>/</i><b>${r.a}</b></div><small>${esc(t("KDA {x}", { x: kda.toFixed(1) }))}${r.souls != null ? ` · ${esc(t("{n} souls", { n: k(r.souls) }))}` : ""}</small></div>
      <div class="gc-rate">${rating ? `<span class="gc-seal" style="--g:${rating.color}">${esc(rating.grade)}</span><span><b>${r.rating.toFixed(1)}</b><small>${esc(t("rating"))}</small></span>` : `<span class="gc-seal none">–</span><span><b>—</b><small>${esc(t(brawl ? "not rated" : "no rating"))}</small></span>`}${r.rp != null && r.rp !== 0 ? `<em class="gc-rp ${r.rp > 0 ? "up" : "down"}">${r.rp > 0 ? "▲" : "▼"} ${Math.abs(r.rp)} ${esc(t("pts"))}</em>` : ""}</div>
      <div class="gc-items" data-items="${esc(r.id)}">${brawl ? `<span class="gc-noitems">${esc(t("Street Brawl has no shop build"))}</span>` : HX_ITEMS.has(`${p.name}:${r.id}`) ? hxItems(HX_ITEMS.get(`${p.name}:${r.id}`)) : `<span class="hx-load"></span>`}</div>
    </${tag}>`;
  }).join("");
}
const hxModeTag = r => r.mode === 3 ? `<span class="mode other">${esc(t("Street Brawl"))}</span>` : modeTag(hxModeOf[r.mode]);
async function playerHistory(p) {
  const h = await api(`type=history_all&player=${encodeURIComponent(p.name)}`, 60000);
  if (HS.who !== p.name) Object.assign(HS, { who: p.name, mode: "all", result: "all", hero: 0, sort: "date", dir: -1 });
  return { ...h, rows: h.games.map(hxRow) };
}
// "All" is every game on record, like the career numbers; custom lobbies have their own chip
const hxModeOk = r => r.void ? false : HS.mode === "ranked" ? r.mode === 1 : HS.mode === "unranked" ? r.mode === 0 : HS.mode === "brawl" ? r.mode === 3 : HS.mode === "custom" ? r.mode === 2 : onRecord(r);
function hxFilter(h, modeOnly = false) {
  return h.rows.filter(r => hxModeOk(r) && (modeOnly || ((HS.result === "all" || (HS.result === "win" ? r.won && !r.ns : HS.result === "ns" ? r.ns : HS.result === "off" ? r.off : !r.won && !r.ns)) && (!HS.hero || r.hero === HS.hero))));
}
const hxVal = (r, k) => k === "date" ? r.start : k === "hero" ? 0 : k === "kda" ? (r.k + r.a) / Math.max(1, r.d) : k === "rating" ? (r.rating ?? -1) : k === "rp" ? (r.rp ?? -1e9) : k === "dur" ? r.dur : (r[k] ?? -1);
function hxSummary(list) {
  if (!list.length) return "";
  const sc = list.filter(scored), w = sc.filter(r => r.won).length, rated = list.filter(r => r.rating != null), sum = k => list.reduce((s, r) => s + (r[k] || 0), 0);
  const cell = (l, v) => `<div><small>${esc(t(l))}</small><b>${v}</b></div>`;
  return `<div class="hx-sum">${cell("Games", n(list.length))}${cell("Record", L(`${w}–${sc.length - w}`))}${cell("Win rate", sc.length ? `${Math.round(100 * w / sc.length)}%` : "—")}
    ${cell("Avg K / D / A", L(`${(sum("k") / list.length).toFixed(1)} / ${(sum("d") / list.length).toFixed(1)} / ${(sum("a") / list.length).toFixed(1)}`))}
    ${cell("KDA", ((sum("k") + sum("a")) / Math.max(1, sum("d"))).toFixed(2))}${cell("Avg rating", rated.length ? Math.round(rated.reduce((s, r) => s + r.rating, 0) / rated.length) + "%" : "—")}
    ${cell("Hours", Math.round(sum("dur") / 3600))}</div>`;
}
// the builds for these games, in one request
function hxFillItems(box, rows, p) {
  const need = rows.filter(r => r.mode !== 3 && !HX_ITEMS.has(`${p.name}:${r.id}`)).map(r => r.id); if (!need.length || !box) return;
  api(`type=history_items&player=${encodeURIComponent(p.name)}&ids=${need.join(",")}`, 3600000).then(res => {
    for (const id of need) HX_ITEMS.set(`${p.name}:${id}`, res.items?.[id] || []);
    box.querySelectorAll("[data-items]").forEach(td => { const it = HX_ITEMS.get(`${p.name}:${td.dataset.items}`); if (it && td.querySelector(".hx-load")) td.innerHTML = hxItems(it); });
  }).catch(() => box.querySelectorAll(".hx-load").forEach(x => x.replaceWith(Object.assign(document.createElement("span"), { className: "muted", textContent: "—" }))));
}
async function tabHistory(box, p, page) {
  const h = await playerHistory(p);
  const draw = () => {
    const list = hxFilter(h).sort((a, b) => HS.sort === "hero" ? (h.heroes[a.hero]?.[0] || "").localeCompare(h.heroes[b.hero]?.[0] || "") * -HS.dir : (hxVal(a, HS.sort) - hxVal(b, HS.sort)) * HS.dir || b.start - a.start);
    const pages = Math.max(1, Math.ceil(list.length / HS.per)), pg = Math.min(Math.max(1, page), pages), rows = list.slice((pg - 1) * HS.per, pg * HS.per);
    // games per hero in the chosen mode, so the numbers in the menu match the list
    const heroCounts = {}; hxFilter({ rows: h.rows }, true).forEach(r => heroCounts[r.hero] = (heroCounts[r.hero] || 0) + 1);
    if (HS.hero && !heroCounts[HS.hero]) heroCounts[HS.hero] = 0;
    const seg = (k, opts) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button type="button" data-hs="${k}" data-v="${v}" aria-pressed="${HS[k] === v}">${esc(t(l))}</button>`).join("")}</div>`;
    const th = ([k, l]) => `<th class="h-${k} ${HS.sort === k ? "on" : ""}" aria-sort="${HS.sort === k ? (HS.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" data-sort="${k}">${esc(t(l))}${HS.sort === k ? `<i class="${HS.dir > 0 ? "up" : "dn"}"></i>` : ""}</button></th>`;
    const go = num => `/p/${slug(p.name)}/history/${num}`, off = 'disabled aria-disabled="true" tabindex="-1"';
    box.innerHTML = `<div class="hx-bar">${seg("mode", [["all", "All"], ["ranked", "Ranked"], ["unranked", "Unranked"], ["custom", "Custom"], ["brawl", "Street Brawl"]])}${seg("result", [["all", "All"], ["win", "Wins"], ["loss", "Losses"], ...(h.rows.some(r => r.ns) ? [["ns", "Not scored"]] : []), ...(h.rows.some(r => r.off) ? [["off", "Doesn't count"]] : [])])}
        <select data-hs="hero" aria-label="${esc(t("Hero"))}"><option value="0">${esc(t("Every hero"))}</option>${Object.keys(heroCounts).sort((a, b) => heroCounts[b] - heroCounts[a]).map(id => `<option value="${id}" ${HS.hero === Number(id) ? "selected" : ""}>${esc(h.heroes[id]?.[0] || id)} (${heroCounts[id]})</option>`).join("")}</select>
        <div class="hx-sort"><label><span>${esc(t("Sort"))}</span><select data-sortsel aria-label="${esc(t("Sort by"))}">${HX_SORTS.map(([k2, l]) => `<option value="${k2}" ${HS.sort === k2 ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select></label>
          <button type="button" class="btn" data-sortdir aria-label="${esc(t("Flip the order"))}">${esc(HS.sort === "date" ? t(HS.dir < 0 ? "Newest first" : "Oldest first") : HS.sort === "hero" ? t(HS.dir > 0 ? "A to Z" : "Z to A") : t(HS.dir < 0 ? "Highest first" : "Lowest first"))}</button></div></div>
      ${hxSummary(list)}
      ${rows.length ? `<div class="gc-list">${hxCards(rows, h, p)}</div>
      <div class="pager"><a class="btn" href="${go(1)}" ${pg <= 1 ? off : ""}>${esc(t("First"))}</a><a class="btn" href="${go(pg - 1)}" ${pg <= 1 ? off : ""}>${esc(t("Newer"))}</a>
        <span class="where">${esc(t("Page {p} of {n}", { p: pg, n: pages }))}</span><a class="btn" href="${go(pg + 1)}" ${pg >= pages ? off : ""}>${esc(t("Older"))}</a><a class="btn" href="${go(pages)}" ${pg >= pages ? off : ""}>${esc(t("Last"))}</a></div>`
      : `<div class="note">${esc(t("No games match these filters."))}</div>`}`;
    hxFillItems(box, rows, p);
  };
  draw();
  box.onclick = e => {
    const s = e.target.closest("[data-sort]");
    if (s) { const key = s.dataset.sort; HS.dir = HS.sort === key ? -HS.dir : (key === "d" || key === "hero" ? 1 : -1); if (key === "d" && HS.sort !== key) HS.dir = 1; HS.sort = key; page = 1; draw(); return; }
    const b = e.target.closest("button[data-hs]"); if (b) { HS[b.dataset.hs] = b.dataset.v; page = 1; draw(); return; }
    if (e.target.closest("[data-sortdir]")) { HS.dir = -HS.dir; page = 1; draw(); return; }
  };
  box.onchange = e => {
    if (e.target.matches("select[data-hs]")) { HS.hero = Number(e.target.value); page = 1; draw(); }
    if (e.target.matches("select[data-sortsel]")) { HS.sort = e.target.value; HS.dir = HS.sort === "d" || HS.sort === "hero" ? 1 : -1; page = 1; draw(); }
  };
}
// same bands as the worker's ratings
const GRADE_BANDS = [[96.6, "S+", "#18C8F0"], [93.3, "S", "#18C8F0"], [90, "S-", "#18C8F0"], [85, "A+", "#F2B705"], [80, "A", "#F2B705"], [75, "A-", "#F2B705"], [70, "B+", "#A8A8A8"], [65, "B", "#A8A8A8"], [57.5, "B-", "#A8A8A8"],
  [50, "C+", "#B0603A"], [45, "C", "#B0603A"], [40, "C-", "#B0603A"], [35, "D+", "#7A4A24"], [30, "D", "#7A4A24"], [25, "D-", "#7A4A24"], [20, "E+", "#5A3420"], [15, "E", "#5A3420"], [10, "E-", "#5A3420"], [0, "F", "#2B2620"]];
const gradeOf = r => { const b = GRADE_BANDS.find(([x]) => r >= x) || GRADE_BANDS[GRADE_BANDS.length - 1]; return { grade: b[1], color: b[2] }; };

// Heroes: games, record and averages per hero from every game on record, plus per-minute numbers from deadlock-api
const HZ = { sort: "games", dir: -1 };
async function tabHeroes(box, p) {
  const [h, st] = await Promise.all([playerHistory(p), api(`type=player_stats&player=${encodeURIComponent(p.name)}`, 1800000).catch(() => ({ heroes: [] }))]);
  const per = {}, ext = Object.fromEntries((st.heroes || []).map(x => [x.hero_id, x])), pts = {};
  for (const r of h.rows) { const v = heroPts(r); if (v || r.mode === 0 || r.mode === 1) pts[r.hero] = (pts[r.hero] || 0) + v; }
  for (const r of h.rows.filter(onRecord)) {   // like the in-game hero page: Street Brawl games count too
    const e = per[r.hero] || (per[r.hero] = { id: r.hero, n: 0, w: 0, sc: 0, k: 0, d: 0, a: 0, souls: 0, sn: 0, rs: 0, rn: 0, last: 0, mvp: 0 });
    e.n++; if (!r.ns) { e.sc++; e.w += r.won; } e.k += r.k; e.d += r.d; e.a += r.a; if (r.souls != null) { e.souls += r.souls; e.sn++; } if (r.rating != null && !r.off) { e.rs += r.rating; e.rn++; } e.last = Math.max(e.last, r.start); e.mvp += r.mvp === 1;
  }
  const COLS = [["hero", "Hero"], ["games", "Games"], ["pts", "Ranked points"], ["wr", "Win rate"], ["kda", "K / D / A"], ["souls", "Avg souls"], ["rating", "Avg rating"], ["spm", "Souls / min"], ["dpm", "Damage / min"], ["acc", "Accuracy"], ["last", "Last played"]];
  const val = (e, k) => { const x = ext[e.id] || {}; return k === "games" ? e.n : k === "pts" ? pts[e.id] || 0 : k === "wr" ? e.w / Math.max(1, e.sc) : k === "kda" ? (e.k + e.a) / Math.max(1, e.d) : k === "souls" ? (e.sn ? e.souls / e.sn : -1) : k === "rating" ? (e.rn ? e.rs / e.rn : -1) : k === "spm" ? x.networth_per_min ?? -1 : k === "dpm" ? x.damage_per_min ?? -1 : k === "acc" ? x.accuracy ?? -1 : k === "last" ? e.last : 0; };
  // the in-game Heroes tab: every hero by points, a tick once it can be played in ranked
  const rankedHeroes = () => {
    const list = Object.entries(pts).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]), ok = list.filter(([, v]) => v >= HERO_PTS).length;
    if (!list.length) return "";
    return `<section class="rkh-box"><div class="rkh-head"><b>${esc(t("Ranked heroes"))}</b><span>${esc(t("{ok} of {n} unlocked", { ok, n: list.length }))}</span>
      <small>${esc(t("{p} points unlock a hero for ranked. A win is 2 points, a loss 1.", { p: HERO_PTS }))}</small></div>
      <div class="rkh-grid ${HZ.allPts ? "all" : ""}">${list.map(([id, v], i) => { const hero = h.heroes[id] || [], on = v >= HERO_PTS;
        return `<button type="button" class="rkh ${on ? "on" : ""} ${!on && i >= ok + 6 ? "more" : ""}" data-hero="${id}" style="--i:${i}" ${tip(`<b>${esc(hero[0] || "?")}</b> · ${v} ${esc(t("points"))}${on ? ` · ${esc(t("unlocked for ranked"))}` : `<br>${esc(t("{n} more points to unlock", { n: HERO_PTS - v }))}`}`)}>
          <span class="rkh-img">${img(thumb(hero[1], 88, 88), hero[0] || "")}</span><span class="rkh-nm">${esc(hero[0] || "?")}</span>
          <span class="rkh-pt"><b>${v}</b> ${esc(t("pts"))}</span>${on ? "" : `<i class="rkh-bar"><i style="width:${Math.round(100 * v / HERO_PTS)}%"></i></i>`}</button>`; }).join("")}</div>
      ${list.length > ok + 6 && !HZ.allPts ? `<button type="button" class="rkh-all" data-pts-all="1">${esc(t("Show all {n} heroes", { n: list.length }))}</button>` : ""}</section>`;
  };
  const draw = () => {
    const list = Object.values(per).sort((a, b) => HZ.sort === "hero" ? (h.heroes[a.id]?.[0] || "").localeCompare(h.heroes[b.id]?.[0] || "") * -HZ.dir : (val(a, HZ.sort) - val(b, HZ.sort)) * HZ.dir);
    const maxN = Math.max(1, ...list.map(e => e.n));
    const th = ([k, l]) => `<th class="z-${k} ${HZ.sort === k ? "on" : ""}"><button type="button" data-zs="${k}">${esc(t(l))}${HZ.sort === k ? `<i class="${HZ.dir > 0 ? "up" : "dn"}"></i>` : ""}</button></th>`;
    const accTxt = v => v == null ? "—" : `${Math.round(v > 1 ? v : v * 100)}%`;
    // their three most-played heroes as big cards, with a mastery level from games played
    const top3 = Object.values(per).sort((a, b) => b.n - a.n).slice(0, 3);
    const mastery = n => [[200, "5"], [100, "4"], [50, "3"], [25, "2"], [10, "1"]].find(([x]) => n >= x) || null;
    const nextM = n => [10, 25, 50, 100, 200].find(x => n < x);
    box.innerHTML = `<div class="hz-top">${top3.map((e, i) => { const hero = h.heroes[e.id] || [], m = mastery(e.n), nx = nextM(e.n), wr = e.w / Math.max(1, e.sc), art = (wr >= .5 ? hero[2] : hero[3]) || hero[1];
        return `<button type="button" class="hz-card ${i === 0 ? "first" : ""}" data-hero="${e.id}" style="--i:${i}">
          <span class="hz-art">${img(thumb(art, 420), hero[0] || "")}</span>
          <span class="hz-rank">#${i + 1}</span>${m ? `<span class="hz-m" title="${esc(t("Mastery level {m}: {n} games", { m: m[1], n: e.n }))}"><small>${esc(t("Mastery"))}</small><b>${esc(t("Lv {m}", { m: m[1] }))}</b></span>` : ""}
          <span class="hz-body"><b class="hz-name">${esc(hero[0] || "?")}</b>
            <span class="hz-stats"><span><b>${e.n}</b><small>${esc(t("games"))}</small></span><span><b class="${wr >= .55 ? "up" : wr <= .45 ? "down" : ""}">${Math.round(100 * wr)}%</b><small>${e.w}–${e.sc - e.w}</small></span><span><b>${((e.k + e.a) / Math.max(1, e.d)).toFixed(1)}</b><small>${esc(t("KDA"))}</small></span><span><b>${e.rn ? Math.round(e.rs / e.rn) + "%" : "—"}</b><small>${esc(t("rating"))}</small></span></span>
            ${nx ? `<span class="hz-next"><i style="width:${Math.round(100 * e.n / nx)}%"></i><small>${esc(t("{n} more games to mastery level {m}", { n: nx - e.n, m: (mastery(nx) || [0, "1"])[1] }))}</small></span>` : `<span class="hz-next max"><small>${esc(t("Top mastery"))}</small></span>`}</span>
        </button>`; }).join("")}</div>
      ${rankedHeroes()}
      <p class="muted hz-note">${esc(t("Every hero {name} has played, Street Brawl included. Click a hero to see those games.", { name: p.name }))}</p>
      <div class="lgr-sheet"><div class="lgr-scroll"><table class="lgr hz m-flex"><thead><tr>${COLS.map(th).join("")}</tr></thead><tbody>${list.map(e => { const x = ext[e.id] || {}, hero = h.heroes[e.id] || [];
        return `<tr class="lgr-r click" data-hero="${e.id}"><td class="c-pl"><div class="lgr-who">${img(thumb(hero[1], 88, 88), hero[0], "lgr-hero")}<div class="lgr-nm"><b><span class="nmx">${esc(hero[0] || "?")}</span>${e.mvp ? `<span class="tag">${e.mvp}× ${esc(t("MVP"))}</span>` : ""}</b></div></div></td>
          <td class="num" data-l="${esc(t("Games"))}"><b>${e.n}</b><i class="hb" style="width:${(100 * e.n / maxN).toFixed(1)}%"></i></td>
          <td class="num ${(pts[e.id] || 0) >= HERO_PTS ? "good" : ""}" data-l="${esc(t("Ranked points"))}"><b>${pts[e.id] || 0}</b>${(pts[e.id] || 0) >= HERO_PTS ? `<small class="hz-rec">${esc(t("unlocked"))}</small>` : `<small class="hz-rec">${esc(t("{n} to go", { n: HERO_PTS - (pts[e.id] || 0) }))}</small>`}</td>
          <td class="num ${e.w / Math.max(1, e.sc) >= .55 ? "good" : e.w / Math.max(1, e.sc) <= .45 ? "bad" : ""}" data-l="${esc(t("Win rate"))}"><b>${e.sc ? Math.round(100 * e.w / e.sc) : 0}%</b><small class="hz-rec">${e.w}–${e.sc - e.w}</small></td>
          <td class="num" data-l="${esc(t("K / D / A"))}">${L(`${(e.k / e.n).toFixed(1)} / ${(e.d / e.n).toFixed(1)} / ${(e.a / e.n).toFixed(1)}`)}</td>
          <td class="num" data-l="${esc(t("Avg souls"))}">${e.sn ? k(e.souls / e.sn) : "—"}</td>
          <td class="num" data-l="${esc(t("Rating"))}">${e.rn ? `${Math.round(e.rs / e.rn)}%<small class="hz-rec">${e.rn}</small>` : "—"}</td>
          <td class="num" data-l="${esc(t("Souls/min"))}">${x.networth_per_min != null ? Math.round(x.networth_per_min) : "—"}</td><td class="num" data-l="${esc(t("Dmg/min"))}">${x.damage_per_min != null ? Math.round(x.damage_per_min) : "—"}</td>
          <td class="num" data-l="${esc(t("Accuracy"))}">${accTxt(x.accuracy)}</td><td class="num" data-l="${esc(t("Last played"))}"><small>${esc(e.last ? ago(e.last) : "—")}</small></td></tr>`; }).join("")}</tbody></table></div></div>`;
  };
  draw();
  box.onclick = e => {
    if (e.target.closest("[data-pts-all]")) { HZ.allPts = true; draw(); return; }
    const s = e.target.closest("[data-zs]"); if (s) { const kk = s.dataset.zs; HZ.dir = HZ.sort === kk ? -HZ.dir : kk === "hero" ? 1 : -1; HZ.sort = kk; draw(); return; }
    const tr = e.target.closest("[data-hero]"); if (tr) { Object.assign(HS, { who: p.name, hero: Number(tr.dataset.hero), mode: "all", result: "all", sort: "date", dir: -1 }); navigate(`/p/${slug(p.name)}/history`); }
  };
}

// Every stat: career totals from every game, then each stat's average next to the squad's and everyone at their rank
const STAT_ROWS = [
  ["Fighting", [["kills", "Kills"], ["deaths", "Deaths", "low"], ["assists", "Assists"], ["kills_plus_assists", "Kills + assists"], ["kd", "Kills per death"], ["kda", "KDA"]]],
  ["Souls", [["net_worth", "Souls"], ["net_worth_per_min", "Souls per minute"], ["last_hits", "Last hits"], ["denies", "Denies"]]],
  ["Damage", [["player_damage", "Hero damage"], ["player_damage_per_min", "Hero damage per minute"], ["player_damage_per_health", "Hero damage per point of health"], ["player_damage_taken_per_min", "Damage taken per minute", "neutral"],
    ["boss_damage", "Objective damage"], ["boss_damage_per_min", "Objective damage per minute"], ["neutral_damage", "Jungle damage"], ["neutral_damage_per_min", "Jungle damage per minute"]]],
  ["Shooting", [["accuracy", "Accuracy", "pct"], ["crit_shot_rate", "Headshot rate", "pct"]]],
  ["Healing", [["healing", "All healing"], ["healing_per_min", "Healing per minute"], ["self_healing", "Healing yourself"], ["teammate_healing", "Healing teammates"], ["teammate_barriering", "Shields on teammates"], ["heal_prevented", "Healing you stopped"]]]
];
function statFmt(v, kind) {
  if (v == null || !Number.isFinite(v)) return "—";
  if (kind?.includes("pct")) return `${(v > 1 ? v : v * 100).toFixed(1)}%`;
  return Math.abs(v) >= 10000 ? `${(v / 1000).toFixed(1)}k` : Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : v.toFixed(Math.abs(v) < 10 ? 2 : 1);
}
// ---- Rank: the season's climb from every ranked game, named by Valve's own badge at each game ----
// Valve's rank no longer follows a fixed points ladder (the squad's own snapshots show Emissary 1 at
// 39,700 and Ritualist 3 at 37,900), so rank names never come from the points total. Each ranked game
// carries the badge it was played at (history_all, element 13); the rank after a game is the badge of
// the next ranked game, or the current rank for the newest one.
const badgeOf = (tier, sub) => tier > 0 ? tier * 10 + (sub || 0) : 0;
const badgeLabel = b => !b ? "Obscurus" : `${RANK_TIERS[Math.floor(b / 10)] || "?"} ${b % 10}`;
const nextBadge = b => { const tier = Math.floor(b / 10), sub = b % 10; return tier >= 11 || !tier ? null : sub < 6 ? b + 1 : (tier + 1) * 10 + 1; };
const RK = { span: 50 };
async function tabRank(box, p) {
  const h = await playerHistory(p);
  const now = p.rank?.points, tierNow = rankTier(p.rank?.name), cur = badgeOf(tierNow, p.rank?.subrank);
  if (now == null || !p.rank?.subrank || !tierNow) { box.innerHTML = `<div class="note">${esc(t("{name} has no ranked points yet this season. Play a ranked game and the climb shows up here.", { name: p.name }))}</div>`; return; }
  // walk back from today's total through every ranked game with a known point change
  const ranked = h.rows.filter(r => r.mode === 1 && !r.ns).sort((a, b) => b.start - a.start), climb = [];
  let pts = now;
  for (const r of ranked) { if (r.rp == null) break; const before = pts - r.rp; if (before < 0) break; climb.push({ ...r, after: pts, before }); pts = before; }
  climb.reverse();
  climb.forEach((g, i) => { g.bBefore = g.badge || null; g.bAfter = i < climb.length - 1 ? (climb[i + 1].badge || null) : cur; });
  const eternus = tierNow >= 11;
  const wins = climb.filter(g => g.won), losses = climb.filter(g => !g.won);
  const avg = a => a.length ? Math.round(a.reduce((s, g) => s + g.rp, 0) / a.length) : null;
  const perWin = avg(wins), perLoss = avg(losses);
  const peakPts = climb.reduce((m, g) => Math.max(m, g.after), now);
  const peakBadge = Math.max(cur, ...climb.map(g => g.bAfter || 0), ...climb.map(g => g.bBefore || 0));
  let streak = 0; for (let i = climb.length - 1; i >= 0 && climb[i].won === climb[climb.length - 1]?.won; i--) streak++;
  // how long they've been at the current rank: the newest run of games that ended on it
  let since = climb.length; while (since > 0 && climb[since - 1].bAfter === cur) since--;
  const atNow = since < climb.length ? climb.slice(since) : [], reachedAt = atNow.length ? atNow[0] : null;
  const gainedHere = reachedAt ? now - reachedAt.after : null, winsHere = atNow.slice(1).filter(g => g.won).length, gamesHere = Math.max(0, atNow.length - 1);
  const nb = nextBadge(cur);
  // days: best climb and worst slide
  const byDay = {}; climb.forEach(g => { const d = new Date(g.start * 1000).toDateString(); (byDay[d] ||= { d, net: 0, n: 0, t: g.start }).net += g.rp; byDay[d].n++; });
  const days = Object.values(byDay), bestDay = days.reduce((a, b) => b.net > (a?.net ?? -1e9) ? b : a, null), worstDay = days.reduce((a, b) => b.net < (a?.net ?? 1e9) ? b : a, null);
  // heroes that climb and heroes that sink
  const hero = {}; climb.forEach(g => { const x = hero[g.hero] ||= { id: g.hero, net: 0, n: 0, w: 0 }; x.net += g.rp; x.n++; x.w += g.won ? 1 : 0; });
  const heroes = Object.values(hero).filter(x => x.n >= 2).sort((a, b) => b.net - a.net);
  // the luck of the draw: played well and lost, or won while struggling
  const unlucky = losses.filter(g => g.rating != null && g.rating >= 60).length, carried = wins.filter(g => g.rating != null && g.rating < 40).length;
  const heroArt = id => h.heroes[id] || [];
  const ladder = `<span class="rk-ladder" aria-hidden="true">${[1, 2, 3, 4, 5, 6].map(i => `<i class="${i < p.rank.subrank ? "done" : i === p.rank.subrank ? "on" : ""}"></i>`).join("")}</span>`;
  box.innerHTML = `<div class="rk">
    <div class="rk-top">
      <div class="rk-now" style="--rc:${RANK_COLOR[tierNow]}">${rankImgFor(RANK_TIERS[tierNow]) ? `<img src="${esc(rankImgFor(RANK_TIERS[tierNow]))}" alt="">` : ""}
        <div><small>${esc(t("Now"))}</small><b>${esc(p.rank.name)}</b><span>${esc(t("{n} points", { n: n(now) }))}</span></div></div>
      ${eternus || !nb ? `<div class="rk-next"><small>${esc(t("Next"))}</small><b>${esc(t("Eternus is ranked by percentile"))}</b><span>${esc(t("Valve recalculates it daily, so there's no fixed target."))}</span></div>`
        : `<div class="rk-next" style="--rc:${RANK_COLOR[Math.floor(nb / 10)]}"><small>${esc(t("Next up"))}</small><b class="rk-goal">${esc(badgeLabel(nb))}</b>${ladder}
          <span>${reachedAt ? esc(t(gamesHere === 1 ? "At {r} since {d}: {g} game, {sign} pts" : "At {r} since {d}: {g} games, {sign} pts", { r: p.rank.name, d: new Date(reachedAt.start * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }), g: gamesHere, sign: signed(gainedHere) })) : esc(t("Valve doesn't publish the points a division needs, so the ladder shows where you stand."))}</span></div>`}
      <div class="rk-facts">
        <div><small>${esc(t("Ranked record"))}</small><b>${wins.length}–${losses.length}</b><span>${climb.length ? `${Math.round(100 * wins.length / climb.length)}%` : "—"}</span></div>
        <div><small>${esc(t("Per win"))}</small><b class="up">${perWin != null ? signed(perWin) : "—"}</b><span>${esc(t("per loss {n}", { n: perLoss != null ? signed(perLoss) : "—" }))}</span></div>
        <div><small>${esc(t("Season peak"))}</small><b>${esc(p.rank.peak || badgeLabel(peakBadge))}</b><span>${esc(t("best {n} pts", { n: n(peakPts) }))}</span></div>
        <div><small>${esc(t("Ranked streak"))}</small><b class="${climb.at(-1)?.won ? "up" : "down"}">${climb.length ? `${streak}${climb.at(-1).won ? "W" : "L"}` : "—"}</b><span>${esc(climb.length ? t("last ranked game {t}", { t: ago(climb.at(-1).start) }) : "")}</span></div>
      </div>
    </div>
    ${climb.length >= 2 ? `<div class="rk-chart-head"><h3>${esc(t("The climb"))}</h3><div class="seg">${[[25, "Last 25"], [50, "Last 50"], [100, "Last 100"], [0, "Whole season"]].map(([v, l]) => `<button type="button" data-rk="${v}" aria-pressed="${RK.span === v}">${esc(t(l))}</button>`).join("")}</div></div><div class="rk-chart" id="rk-chart"></div>` : `<div class="note">${esc(t("Not enough ranked games with point changes yet to draw the climb."))}</div>`}
    <div class="rk-cards">
      <div class="rk-card"><h4>${esc(t("Climbing heroes"))}</h4>${heroes.filter(x => x.net > 0).length ? `<ul>${heroes.filter(x => x.net > 0).slice(0, 3).map(x => `<li>${img(thumb(heroArt(x.id)[1], 64, 64), heroArt(x.id)[0] || "")}<b>${esc(heroArt(x.id)[0] || "?")}</b><span>${x.w}–${x.n - x.w}</span><em class="${x.net >= 0 ? "up" : "down"}">${signed(x.net)}</em></li>`).join("")}</ul>` : `<p class="muted">${esc(t("Play a hero twice in ranked to see it here."))}</p>`}</div>
      <div class="rk-card"><h4>${esc(t("Sinking heroes"))}</h4>${heroes.filter(x => x.net < 0).length ? `<ul>${heroes.filter(x => x.net < 0).slice(-3).reverse().map(x => `<li>${img(thumb(heroArt(x.id)[1], 64, 64), heroArt(x.id)[0] || "")}<b>${esc(heroArt(x.id)[0] || "?")}</b><span>${x.w}–${x.n - x.w}</span><em class="down">${signed(x.net)}</em></li>`).join("")}</ul>` : `<p class="muted">${esc(t("No hero is costing points. Nice."))}</p>`}</div>
      <div class="rk-card"><h4>${esc(t("Best and worst days"))}</h4>${bestDay ? `<ul class="rk-days"><li><b>${esc(new Date(bestDay.t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }))}</b><span>${esc(t(bestDay.n === 1 ? "{n} game" : "{n} games", { n: bestDay.n }))}</span><em class="up">${signed(bestDay.net)}</em></li><li><b>${esc(new Date(worstDay.t * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }))}</b><span>${esc(t(worstDay.n === 1 ? "{n} game" : "{n} games", { n: worstDay.n }))}</span><em class="${worstDay.net >= 0 ? "up" : "down"}">${signed(worstDay.net)}</em></li></ul>` : ""}</div>
      <div class="rk-card"><h4>${esc(t("Rank luck"))}</h4><ul class="rk-days"><li><b>${esc(t("Unlucky losses"))}</b><span>${esc(t("rated 60%+ and still lost"))}</span><em class="down">${unlucky}</em></li><li><b>${esc(t("Carried wins"))}</b><span>${esc(t("rated under 40% and won"))}</span><em class="up">${carried}</em></li></ul></div>
    </div></div>`;
  const draw = () => { const el = $("#rk-chart"); if (el) el.innerHTML = rankChart(RK.span ? climb.slice(-RK.span) : climb, h, p, el.clientWidth - 16); };
  let rw = innerWidth; addEventListener("resize", function again() { if (!$("#rk-chart")) return removeEventListener("resize", again); if (Math.abs(innerWidth - rw) > 40) { rw = innerWidth; draw(); } });
  draw(); wireTips();
  box.onclick = e => { const b = e.target.closest("[data-rk]"); if (!b) return; RK.span = Number(b.dataset.rk); box.querySelectorAll("[data-rk]").forEach(x => x.setAttribute("aria-pressed", String(x === b))); draw(); };
}
// The climb: points on the left axis, each rank's stretch tinted in its own colour, and a flag wherever
// the badge changed (a promotion in the rank's colour, a drop in red).
function rankChart(games, h, p, width = 1000) {
  // drawn at the real width so the labels stay readable on a phone
  const W = Math.max(300, Math.round(width)), small = W < 600, H = small ? 270 : 360, L = small ? 46 : 58, R = 14, B = 30;
  const vals = games.flatMap(g => [g.before, g.after]);
  const span0 = Math.max(400, Math.max(...vals) - Math.min(...vals)), step = [250, 500, 1000, 2000, 5000, 10000].find(s => span0 / s <= 6) || 10000;
  let lo = Math.floor((Math.min(...vals) - step * .3) / step) * step, hi = Math.ceil((Math.max(...vals) + step * .3) / step) * step; lo = Math.max(0, lo);
  const x = i => L + (W - L - R) * (games.length < 2 ? .5 : i / (games.length - 1));
  // flags where the badge changed; with many games only tier changes get one, so they never pile up
  const many = games.length > (small ? 25 : 60), flags = [];
  games.forEach((g, i) => {
    if (!g.bBefore || !g.bAfter || g.bBefore === g.bAfter) return;
    if (many && Math.floor(g.bBefore / 10) === Math.floor(g.bAfter / 10)) return;
    flags.push({ i, up: g.bAfter > g.bBefore, b: g.bAfter });
  });
  // each flag takes the first row where it doesn't touch the one before it (up to three rows)
  const rowH = small ? 19 : 22, ends = [];
  for (const f of flags) {
    f.w = badgeLabel(f.b).length * (small ? 7 : 8) + 26;
    f.tx = Math.min(W - R - f.w, Math.max(2, x(f.i) - f.w / 2));
    let row = ends.findIndex(e => f.tx > e + 4);
    if (row < 0 && ends.length < 3) row = ends.length;
    if (row < 0) { f.skip = true; continue; }   // no room: leave it out rather than pile flags on top of each other
    ends[row] = f.tx + f.w; f.row = row;
  }
  const T = (small ? 14 : 16) + Math.max(1, ends.length) * rowH + 4;
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const half = games.length > 1 ? (x(1) - x(0)) / 2 : 20, kfmt = v => v >= 1000 ? `${(v / 1000).toFixed(v % 1000 ? 1 : 0)}k` : String(v);
  let grid = "";
  for (let v = lo; v <= hi; v += step) grid += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="rk-gl"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" class="rk-yv">${kfmt(v)}</text>`;
  // a tinted band for each stretch of games played at the same rank tier
  let bands = "", from = 0;
  const tierAt = g => Math.floor((g.bAfter || g.bBefore || 0) / 10);
  for (let i = 1; i <= games.length; i++) {
    if (i < games.length && tierAt(games[i]) === tierAt(games[from])) continue;
    const tier = tierAt(games[from]), x0 = Math.max(L, x(from) - half), x1 = Math.min(W - R, x(i - 1) + half);
    if (tier) bands += `<rect x="${x0.toFixed(1)}" y="${T - 6}" width="${(x1 - x0).toFixed(1)}" height="${H - B - T + 6}" fill="${RANK_COLOR[tier]}" opacity=".13"/>`
      + (x1 - x0 > 70 ? `<text x="${((x0 + x1) / 2).toFixed(1)}" y="${H - B - 8}" text-anchor="middle" class="rk-band" style="fill:color-mix(in srgb,${RANK_COLOR[tier]} 55%,#2A1C13)">${esc(RANK_TIERS[tier])}</text>` : "");
    from = i;
  }
  let flagSvg = "";
  for (const f of flags) {
    if (f.skip) continue;
    const fx = x(f.i), fy = 6 + f.row * rowH, col = f.up ? RANK_COLOR[Math.floor(f.b / 10)] : "#A3262A";
    flagSvg += `<line x1="${fx}" x2="${fx}" y1="${fy + 16}" y2="${y(games[f.i].after)}" class="rk-fl" style="stroke:${col}"/>`
      + `<g class="rk-flag ${f.up ? "up" : "down"}"><rect x="${f.tx.toFixed(1)}" y="${fy}" width="${f.w}" height="${small ? 16 : 18}" rx="9" style="fill:color-mix(in srgb,${col} ${f.up ? 32 : 88}%,#FBF6EA);stroke:${col}"/>`
      + `<text x="${(f.tx + f.w / 2).toFixed(1)}" y="${fy + (small ? 12 : 13.5)}" text-anchor="middle">${f.up ? "▲" : "▼"} ${esc(badgeLabel(f.b))}</text></g>`;
  }
  const pts = games.map((g, i) => [x(i), y(g.after)]);
  const line = [`M${x(0) - (games.length > 1 ? half : 0)},${y(games[0].before)}`, ...pts.map(([a, b]) => `L${a},${b}`)].join(" ");
  const area = `${line} L${pts.at(-1)[0]},${H - B} L${x(0) - (games.length > 1 ? half : 0)},${H - B} Z`;
  const months = []; let last = "";
  games.forEach((g, i) => { const m = new Date(g.start * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }); if (i === 0 || (i % Math.ceil(games.length / (small ? 3 : 6)) === 0 && m !== last && i < games.length - games.length / 8) || i === games.length - 1) { months.push(`<text x="${x(i)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === games.length - 1 ? "end" : "middle"}" class="rk-xl">${esc(m)}</text>`); last = m; } });
  const r = (games.length > 60 ? 3 : games.length > 30 ? 4.5 : 6) * (small ? .75 : 1);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t("Rank points over the last {n} ranked games", { n: games.length }))}">
    <defs><linearGradient id="rkfill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#D4A62A" stop-opacity=".38"/><stop offset="1" stop-color="#D4A62A" stop-opacity="0"/></linearGradient></defs>
    ${bands}${grid}<path d="${area}" fill="url(#rkfill)"/><path d="${line}" class="rk-line"/>${flagSvg}
    ${games.map((g, i) => { const hr = h.heroes[g.hero] || []; return `<a href="${matchHref(g.id, p.name)}"><circle cx="${x(i)}" cy="${y(g.after)}" r="${r}" class="${g.won ? "w" : "l"}" ${tip(`<b>${esc(t(g.won ? "Win" : "Loss"))} ${signed(g.rp)}</b> · ${esc(hr[0] || "")}<br>${g.bAfter ? `${esc(badgeLabel(g.bAfter))} · ` : ""}${esc(n(g.after))} ${esc(t("pts"))}<br>${esc(new Date(g.start * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}`, hr[1] ? thumb(hr[1], 64, 64) : null)}/></a>`; }).join("")}
    ${months.join("")}</svg>`;
}
async function tabStats(box, p) {
  const [h, st] = await Promise.all([playerHistory(p), api(`type=player_stats&player=${encodeURIComponent(p.name)}`, 1800000)]);
  // career totals match the in-game profile: every matchmade game, Street Brawl included, custom lobbies left out
  const rows = h.rows, normal = rows.filter(onRecord), sc = normal.filter(scored), w = sc.filter(r => r.won).length;
  // the bests and the averages leave out what's off the books
  const fair = normal.filter(r => !r.off), offN = normal.length - fair.length, rated = fair.filter(r => r.rating != null);
  let streak = 0, best = 0; fair.filter(scored).sort((a, b) => a.start - b.start).forEach(r => { streak = r.won ? streak + 1 : 0; best = Math.max(best, streak); });
  const nsN = normal.length - sc.length;
  const top = (key, fn = r => r[key]) => fair.reduce((b, r) => (fn(r) ?? -1) > (fn(b) ?? -1) ? r : b, fair[0] || {});
  const hs = st.heroes || [], hsum = key => hs.reduce((s, x) => s + (Number(x[key]) || 0), 0);
  const career = [
    ["Games played", n(normal.length)], ["Wins", n(w)], ["Losses", n(sc.length - w)], ["Win rate", sc.length ? `${Math.round(100 * w / sc.length)}%` : "—"], ["Hours played", n(Math.round(normal.reduce((s, r) => s + r.dur, 0) / 3600))],
    ["Street Brawls", n(rows.filter(r => r.mode === 3).length)], ...(nsN ? [["Not scored (a teammate left)", n(nsN)]] : []), ["Custom games (not counted)", n(rows.filter(r => r.mode === 2).length)], ...(offN ? [["Games that don't count", n(offN)]] : []), ...(rows.some(r => r.void) ? [["Called-off matches (not counted)", n(rows.filter(r => r.void).length)]] : []),
    ["Ranked games", n(rows.filter(r => r.mode === 1).length)], ["Rank points won and lost", signed(rows.reduce((s, r) => s + (r.rp || 0), 0))],
    ["Kills", n(normal.reduce((s, r) => s + r.k, 0))], ["Deaths", n(normal.reduce((s, r) => s + r.d, 0))], ["Assists", n(normal.reduce((s, r) => s + r.a, 0))],
    ["Souls earned", k(normal.reduce((s, r) => s + (r.souls || 0), 0))], ["MVPs", n(normal.filter(r => r.mvp === 1).length)], ["Longest win streak", n(best)],
    ["Most kills in a game", n(top("k").k ?? 0)], ["Most assists in a game", n(top("a").a ?? 0)], ["Best rating", rated.length ? `${Math.max(...rated.map(r => r.rating)).toFixed(1)}%` : "—"],
    ["Average rating", rated.length ? `${(rated.reduce((s, r) => s + r.rating, 0) / rated.length).toFixed(1)}%` : "—"],
    ...(hs.length ? [["Hero damage, all time", k(hsum("total_player_damage"))], ["Objective damage, all time", k(hsum("total_boss_damage"))], ["Damage taken, all time", k(hsum("total_player_damage_taken"))], ["Heroes played", n(hs.length)]] : [])
  ];
  const M = st.metrics || {}, me = M.me || {}, sq = M.squad || {}, rk = M.rank || {};
  const cmp = (mine, other, kind) => { if (mine == null || other == null || !other) return ""; const d = (mine - other) / Math.abs(other); if (kind === "neutral" || Math.abs(d) < .04) return "even"; return (kind === "low" ? d < 0 : d > 0) ? "good" : "bad"; };
  box.innerHTML = `<h3 class="st-h">${esc(t("Career"))}</h3><div class="st-career">${career.map(([l, v]) => `<div><small>${esc(t(l))}</small><b>${L(esc(v))}</b></div>`).join("")}</div>
    ${me.kills ? `<h3 class="st-h">${esc(t("Every stat, per game"))}</h3>
    <p class="muted st-note">${esc(t("Your average next to the squad's and everyone at {rank} over the last 30 days. Green means better than players at your rank. Best 10% is what your top games reach.", { rank: st.rank_label || t("your rank") }))}</p>
    <div class="lgr-sheet"><div class="lgr-scroll"><table class="lgr st"><thead><tr><th class="c-pl">${esc(t("Stat"))}</th><th>${esc(t("Your average"))}</th><th>${esc(t("Typical game"))}</th><th>${esc(t("Your best 10%"))}</th><th>${esc(t("Squad average"))}</th><th>${esc(t(st.rank_label ? `${st.rank_label} average` : "Rank average"))}</th></tr></thead>
      ${STAT_ROWS.map(([group, list]) => `<tbody><tr class="st-group"><td colspan="6">${esc(t(group))}</td></tr>${list.map(([key, label, kind]) => { const m = me[key] || {}, low = kind === "low";
        return `<tr><td class="c-pl">${esc(t(label))}</td><td class="num st-me ${cmp(m.avg, rk[key]?.avg, kind)}"><b>${statFmt(m.avg, kind)}</b></td><td class="num" data-l="${esc(t("Typical"))}">${statFmt(m.percentile50, kind)}</td>
          <td class="num" data-l="${esc(t("Best 10%"))}">${statFmt(low ? m.percentile10 : m.percentile90, kind)}</td><td class="num" data-l="${esc(t("Squad"))}">${statFmt(sq[key]?.avg, kind)}</td><td class="num" data-l="${esc(st.rank_label || t("Rank"))}">${statFmt(rk[key]?.avg, kind)}</td></tr>`; }).join("")}</tbody>`).join("")}
    </table></div></div>` : `<div class="note">${esc(t("deadlock-api didn't send the per-game numbers just now. Try again in a minute."))}</div>`}`;
}

// Stamp album: every medal as a stamp mounted on an album page, with the date it was first earned. A stamp opens the game it came from.
async function tabAlbum(box, p) {
  const m = await api("type=medal_case", 120000);
  const owned = m.badges.filter(b => b.players[p.name]?.times).length;
  box.innerHTML = `<div class="album-head"><b>${L(`${owned} / ${m.total}`)}</b><span>${esc(t("stamps in {name}'s album", { name: p.name }))}</span><i class="album-bar"><s style="width:${(100 * owned / m.total).toFixed(1)}%"></s></i></div>
    ${TIERS.map(tier => { const list = m.badges.filter(b => b.tier === tier), have = list.filter(b => b.players[p.name]?.times).length;
      return `<section class="album-page ${tier}" style="--ink:${STAMP_INK[tier]}"><header><h3>${esc(t(TIER_NAME[tier]))}</h3><span>${esc(t("{a} of {b} · worth {v} points each", { a: have, b: list.length, v: STAMP_VALUE[tier] }))}</span></header>
        <div class="album-grid">${list.map((b, i) => { const me = b.players[p.name] || {}, got = me.times > 0, game = got && me.first_match ? matchHref(me.first_match, p.name) : "", M = game ? `a href="${game}" tabindex="-1" aria-hidden="true"` : "div";
          return `<figure class="slot ${got ? "got" : "empty"} ${b.tier}" style="--tilt:${[-2, 1.5, -1, 2.2, -1.6, .8][i % 6]}deg">
            <${M} class="mount">${got ? (b.tier === "legendary" ? holo(medalArt(b.tier, "have", me.times > 1 ? `×${me.times}` : "", b.cat, b.id)) : medalArt(b.tier, "have", me.times > 1 ? `×${me.times}` : "", b.cat, b.id)) : `<span class="ghost">${medalArt(b.tier, "have", "", b.cat, b.id)}</span>`}</${game ? "a" : "div"}>
            <figcaption>${game ? `<a href="${game}" title="${esc(t("Open the game"))}">` : ""}<b>${esc(medalName(b.id, b.name))}</b><span>${esc(medalHow(b.id, b.how))}</span>${got ? `<span class="slot-first"><u>${esc(me.first_time ? t("First on {d}", { d: day(me.first_time) }) : t("Earned"))}</u>${me.times > 1 ? ` · ${esc(t("{n} times", { n: me.times }))}` : ""}</span>` : ""}${game ? "</a>" : ""}
              ${!got && me.goal ? `<span class="slot-best">${L(esc(t("Best {a} of {b}", { a: me.best, b: me.goal })))}</span>` : ""}</figcaption></figure>`; }).join("")}</div></section>`; }).join("")}`;
}

// ---------- medals as postage stamps ----------
// Each medal is a Fairfax stamp: perforated paper, an engraved picture of what it is for, the tier's
// ink, and its worth in medal points as the stamp's value. A claimed one carries a postmark.
const STAMP_INK = { legendary: "#B8862B", rare: "#A3262A", uncommon: "#2C4F8F", common: "#2F6B4A" };
const STAMP_VALUE = { legendary: 50, rare: 15, uncommon: 5, common: 1 };
const STAMP_PERF = (() => {
  // perforations: half-circle bites along each edge, walking clockwise (the bite curls into the paper)
  const W = 60, H = 72, r = 2.1, step = 6, f = x => +x.toFixed(2);
  const edge = (len, ux, uy) => {
    const n = Math.floor(len / step), g0 = (len - n * step) / 2 + (step - 2 * r) / 2;
    let d = `l${f(ux * g0)} ${f(uy * g0)} `;
    for (let i = 0; i < n; i++) { d += `a${r} ${r} 0 0 0 ${f(ux * 2 * r)} ${f(uy * 2 * r)} `; const g = i === n - 1 ? g0 : step - 2 * r; d += `l${f(ux * g)} ${f(uy * g)} `; }
    return d;
  };
  return `M0 0 ${edge(W, 1, 0)}${edge(H, 0, 1)}${edge(W, -1, 0)}${edge(H, 0, -1)}Z`;
})();
const STAMP_ICON = {
  kills: `<circle cx="12" cy="12" r="7"/><path d="M12 2v6M12 16v6M2 12h6M16 12h6"/>`,
  multi: `<path class="f" d="M13.5 2L5 13.5h6L9.5 22 19 10h-6.5z"/>`,
  ka: `<path d="M5 5l14 14M19 5L5 19M15 18.5l3.5-3.5M5.5 15l3.5 3.5"/>`,
  assists: `<circle cx="8.5" cy="12" r="5.5"/><circle cx="15.5" cy="12" r="5.5"/>`,
  deathless: `<path d="M6 20.5V11a6 6 0 0 1 12 0v9.5l-2-1.8-2 1.8-2-1.8-2 1.8-2-1.8z"/><circle class="f" cx="9.8" cy="11" r="1.3"/><circle class="f" cx="14.2" cy="11" r="1.3"/>`,
  rating: `<path class="f" d="M12 2.5l2.9 6.2 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/>`,
  lane: `<path d="M8 3L5 21M16 3l3 18M12 4v3M12 10.5v3M12 17v3"/>`,
  top: `<path class="f" d="M3 18.5h18l-1.3-11-5 4.2L12 5l-2.7 6.7-5-4.2z"/><path d="M3.5 21h17"/>`,
  spike: `<path d="M3 18l6-6 4 4 8-9M15 7h6v6"/>`,
  rejuv: `<path class="f" d="M12 1.5l6.5 9.5L12 22.5 5.5 11z"/><path class="c" d="M12 5v14M8.5 11h7"/>`,
  obj: `<path d="M7 21V10h10v11M5.5 10V5h3v2.5h2V5h3v2.5h2V5h3v5M10 21v-5h4v5"/>`,
  mitig: `<path d="M12 2.8l8 3v6.4c0 5-3.6 8.2-8 9.4-4.4-1.2-8-4.4-8-9.4V5.8z"/><path d="M12 7v10"/>`,
  lh: `<ellipse cx="12" cy="6.5" rx="7" ry="3"/><path d="M5 6.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5M5 11.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/>`,
  heal: `<path class="f" d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>`,
  dpm: `<path class="f" d="M12 1.5c1.2 4.3 6.5 6.4 6.5 12.6a6.5 6.5 0 0 1-13 0c0-3.3 2-5.4 3.2-7.4.2 2.3 1.1 3.4 2.3 3.6 0-3.3-1.3-5.4 1-8.8z"/>`,
  dmg: `<path class="f" d="M12 1l2.4 6.6L21 5l-3.4 6.1L23 12.5l-5.6 1.7 3.2 6.3-6.5-2.6L12 23l-2.1-5.1-6.5 2.6 3.2-6.3L1 12.5l5.4-1.4L3 5l6.6 2.6z"/>`,
  squad: `<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2.5 20c0-3.8 2.5-6 5.5-6s5.5 2.2 5.5 6M10.5 20c0-3.8 2.5-6 5.5-6s5.5 2.2 5.5 6"/>`,
  spm: `<circle cx="12" cy="12" r="8.5"/><path d="M12 6.5c2.4 2 2.4 3.6 0 5.2s-2.4 3.4 0 5.6"/>`,
  souls: `<circle cx="12" cy="12" r="8.5"/><circle class="f" cx="12" cy="12" r="3.5"/>`,
  long: `<circle cx="12" cy="12" r="9"/><path d="M12 6.5V12l3.5 3"/>`,
  kp: `<rect x="2" y="8.5" width="11.5" height="7" rx="3.5"/><rect x="10.5" y="8.5" width="11.5" height="7" rx="3.5"/>`,
  denies: `<circle cx="12" cy="12" r="9"/><path d="M5.8 5.8l12.4 12.4"/>`,
  comeback: `<path d="M18 21V10a5 5 0 0 0-10 0v5M4 11l4 4.5 4-4.5"/>`,
  surgeon: `<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle class="f" cx="12" cy="12" r="1.4"/>`,
  pickpocket: `<path d="M5.5 9h13l1 12h-15zM9 9V6.5a3 3 0 0 1 6 0V9"/>`,
  loss_rating: `<path d="M12 2.8l2.8 6 6.5.8-4.8 4.5 1.3 6.4L12 17.3 6.2 20.5l1.3-6.4-4.8-4.5 6.5-.8z"/><path d="M12.5 5.5l-1.6 5 2.2 2.6-1.4 4.2"/>`,
  first_blood: `<path class="f" d="M12 2c3.2 5 7 8.6 7 13a7 7 0 0 1-14 0c0-4.4 3.8-8 7-13z"/>`,
  blitz: `<path class="f" d="M2.5 5l9.5 7-9.5 7zM12 5l9.5 7-9.5 7z"/>`,
  legendary: `<path class="f" d="M12 2.5l2.9 6.2 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/>`,
  rare: `<path class="f" d="M12 2l8.5 10L12 22 3.5 12z"/>`,
  uncommon: `<path d="M4 8l8 6 8-6M4 13l8 6 8-6"/>`,
  common: `<circle class="f" cx="12" cy="12" r="6"/>`
};
// engraving: fine lines across the picture, drawn once
const STAMP_LINES = Array.from({ length: 13 }, (_, i) => `M9 ${10.5 + i * 3}h42`).join("");
// Each medal is matched with a shop item of the same tier (Common = Tier 1 ... Legendary = Tier 4),
// picked because it fits what the medal is for. The item's art is the picture on the stamp.
const MEDAL_ITEM = {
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
const ITEM_MEDAL = Object.fromEntries(Object.entries(MEDAL_ITEM).map(([m, i]) => [i, m]));
const MEDAL_ITEM_FIRST = { ...MEDAL_ITEM };
// the live pairs (teacup can change them on /medals/edit) arrive with the site data
function syncMedalItems(map) {
  if (!map) return;
  Object.assign(MEDAL_ITEM, map);
  for (const k of Object.keys(ITEM_MEDAL)) delete ITEM_MEDAL[k];
  for (const [m, i] of Object.entries(MEDAL_ITEM)) ITEM_MEDAL[i] = m;
}
let ITEM_LIB = null, ITEM_LIB_P = null, ITEM_BY_NAME = {}, ITEM_BY_ID = {};
// browsers keep the item list for 6 hours, so the build number is in the address: an update shows right away
const itemLib = () => ITEM_LIB_P ||= api(`type=items_lib&b=${encodeURIComponent(BUILD)}`, 21600000).then(r => {
  ITEM_LIB = r; ITEM_BY_NAME = Object.fromEntries((r.items || []).map(x => [x.name, x])); ITEM_BY_ID = Object.fromEntries((r.items || []).map(x => [String(x.id), x])); return r;
}).catch(e => { ITEM_LIB_P = null; throw e; });
const medalItem = id => ITEM_BY_NAME[MEDAL_ITEM[id]] || null;
function medalArt(tier, state, label = "", cat = "", id = "") {
  if (state === "missing") return `<svg class="medal-art stamp-art blind" viewBox="-2 -2 64 76" aria-hidden="true">
    <path d="${STAMP_PERF}" class="b-d"/><text x="30" y="43" text-anchor="middle" class="b-q">?</text></svg>`;
  const ink = STAMP_INK[tier] || STAMP_INK.common, icon = STAMP_ICON[cat] || STAMP_ICON[tier] || STAMP_ICON.common;
  const post = label ? `<g class="pm"><circle cx="44" cy="19" r="12.5"/><circle cx="44" cy="19" r="9.5" stroke-dasharray="1.6 1.6"/>
      <path d="M2 14.5q4.5-3 9 0t9 0 9 0M2 19q4.5-3 9 0t9 0 9 0M2 23.5q4.5-3 9 0t9 0 9 0"/><text x="44" y="22.6" text-anchor="middle">${esc(label)}</text></g>` : "";
  const gold = tier === "legendary" ? `<defs><linearGradient id="lg-paper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFF6D2"/><stop offset=".45" stop-color="#F3D98A"/><stop offset=".7" stop-color="#FFF1BE"/><stop offset="1" stop-color="#D9AE4E"/></linearGradient>
    <linearGradient id="lg-frame" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F7D774"/><stop offset=".35" stop-color="#B8862B"/><stop offset=".6" stop-color="#FFE59A"/><stop offset="1" stop-color="#8A5A12"/></linearGradient></defs>` : "";
  return `<svg class="medal-art stamp-art ${tier}" viewBox="-2 -2 64 76" aria-hidden="true" style="--ink:${ink}">${gold}
    <path d="${STAMP_PERF}" class="s-paper"/>
    <rect x="5" y="5" width="50" height="62" rx="1" class="s-frame"/>
    <rect x="8.5" y="8.5" width="43" height="41" class="s-pic"/>
    <path d="${STAMP_LINES}" class="s-eng"/>
    ${medalItem(id)?.image ? `<image href="${esc(medalItem(id).image)}" x="11" y="10.5" width="38" height="37" preserveAspectRatio="xMidYMid meet" class="s-item"/>` : `<g class="s-icon" transform="translate(18 17)">${icon}</g>`}
    <text x="10" y="61.8" class="s-word">${esc(t("FAIRFAX"))}</text><text x="50.5" y="62.6" text-anchor="end" class="s-val">${STAMP_VALUE[tier] ?? ""}</text>
    ${tier === "legendary" ? `<path d="M5 5h50L30 36z" class="s-foil"/>` : ""}
    ${post}</svg>`;
}
// a player's collection by tier: one small stamp per tier with how many they hold
function ribbonRack(counts) {
  return `<span class="rack">${TIERS.map(x => `<span class="rk ${counts[x] ? "" : "none"}" title="${esc(t(TIER_NAME[x]))}: ${counts[x] || 0}">${medalArt(x, counts[x] ? "have" : "missing")}<b>${counts[x] || 0}</b></span>`).join("")}</span>`;
}

function tierTabs(tier, hrefOf, countOf) {
  return `<nav class="tiers" aria-label="${esc(t("Medal tier"))}">${TIERS.map(x => `<a href="${hrefOf(x)}" style="--tc:${TIER_COLOR[x]}" ${x === tier ? 'aria-current="page"' : ""}>${medalArt(x, "have")}<span class="tt"><b>${esc(t(TIER_NAME[x]))}</b><span>${countOf(x)}</span></span></a>`).join("")}</nav>`;
}
function holderRow(b, squad) {
  const have = squad.filter(nm => b.players[nm]?.times).sort((x, y) => b.players[y].times - b.players[x].times);
  if (!have.length) return "";
  return `<div class="holders">${have.map(nm => { const x = b.players[nm];
    return `<a class="hchip" href="/p/${slug(nm)}/medals/${b.tier}" title="${esc(t("{name}: earned {n}×", { name: nm, n: x.times }))}">${img(thumb(photoOf(nm), 60, 60), nm)}<span>${esc(nm)}</span>${x.times > 1 ? `<i>${L("×" + x.times)}</i>` : ""}</a>`; }).join("")}</div>`;
}
// the medal hangs from the card's top edge; claimed ones tilt and catch the light under the mouse
// a legendary stamp you own: gold foil that catches the light and tilts in 3D under the pointer
const holo = art => `<span class="holo"><i class="holo-sh"><i></i></i><span class="holo-in">${art}<i class="holo-foil"></i><i class="holo-glare"></i><i class="spark s1"></i><i class="spark s2"></i><i class="spark s3"></i></span></span>`;
(() => {
  try { document.documentElement.style.setProperty("--stamp-mask", `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='-2 -2 64 76'><path d='${STAMP_PERF}'/></svg>`)}")`); } catch (e) {}
  let on = null;
  const off = () => { if (!on) return; on.classList.remove("on"); on.style.removeProperty("--hrx"); on.style.removeProperty("--hry"); on.style.removeProperty("--hmx"); on.style.removeProperty("--hmy"); on = null; };
  document.addEventListener("pointermove", e => {
    const card = e.target.closest?.(".lgc"), h = e.target.closest?.(".holo") || card?.querySelector(".holo") || null; if (h !== on) off(); if (!h) return;   // on a card of the legendary stage the whole card moves the stamp
    on = h; h.classList.add("on");
    const r = (card || h).getBoundingClientRect(), x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    h.style.setProperty("--hry", `${((x - .5) * 34).toFixed(1)}deg`); h.style.setProperty("--hrx", `${((.5 - y) * 30).toFixed(1)}deg`);
    h.style.setProperty("--hmx", `${(x * 100).toFixed(1)}%`); h.style.setProperty("--hmy", `${(y * 100).toFixed(1)}%`);
  }, { passive: true });
  document.addEventListener("pointerleave", off); document.addEventListener("pointerdown", e => { if (!e.target.closest?.(".holo,.lgc")) off(); });
  // it rings when you come near it: the mouse over the stamp, its velvet or its card, or a finger on it
  let rang = null; const near = e => { const c = e.target.closest?.(".holo,.case.velvet,.lgc"), h = c?.matches(".holo") ? c : c?.querySelector(".holo") || null; if (h === rang) return; rang = h; if (h && sndFree(performance.now() - 150) && (SND.ctx?.state === "running" || e.type === "pointerdown")) play("foil", { vol: .3 }); };
  document.addEventListener("pointerover", e => { if (e.pointerType === "mouse") near(e); }, { passive: true }); document.addEventListener("pointerdown", e => { if (e.pointerType !== "mouse") { rang = null; near(e); } }, { passive: true });
})();
const hang = (tier, state, label, cat, id) => `<span class="hang ${state}">${medalArt(tier, state, label, cat, id)}<span class="shine"></span></span>`;
// The top of a medal card. Claimed: the medal on velvet under a spotlight (it turns toward the mouse).
// Not claimed: a ring that fills with how close the best attempt is, with that player's face inside.
function medalCase(tier, have, label, ring, cat, id) {
  if (have) return `<div class="case velvet" aria-hidden="true"><span class="spot"></span>${tier === "legendary" ? holo(medalArt(tier, "have", label, cat, id)) : hang(tier, "have", label, cat, id)}</div>`;
  const pctv = Math.max(0, Math.min(99.9, ring?.pct || 0)), C = 2 * Math.PI * 40;
  return `<div class="case blank" aria-hidden="true"><svg class="ring" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" class="track"/><circle cx="50" cy="50" r="40" class="fill" stroke-dasharray="${(C * pctv / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 50 50)"/></svg>
    <span class="ring-in">${ring?.faces?.length ? `<span class="ring-faces n${Math.min(2, ring.faces.length)}">${ring.faces.slice(0, 2).map(nm => img(thumb(photoOf(nm), 96, 96), nm)).join("")}</span>` : `<span class="ring-q">?</span>`}</span>
    ${ring?.pct ? `<span class="ring-pct">${L(Math.floor(pctv) + "%")}</span>` : ""}</div>`;
}
function closest(b) {
  // compare the exact distance to the goal (not the rounded %), and name everyone tied for it
  let best = null;
  for (const [nm, x] of Object.entries(b.players)) {
    if (x.times || !x.goal) continue;
    const r = x.ratio != null ? x.ratio : x.pct / 100;
    if (!(r > 0)) continue;
    if (!best || r > best.r + 1e-9) best = { ...x, r, names: [nm] };
    else if (Math.abs(r - best.r) <= 1e-9) best.names.push(nm);
  }
  if (best) best.nm = best.names.join(" & ");
  return best;
}
let squadShow = "all";
async function viewMedals(soft, tier) {
  const mine = token;
  if (!TIERS.includes(tier)) tier = "legendary";
  const intro = `<div class="head"><div><h1>${esc(t("Medals"))}</h1><p class="lede">${esc(t("Who in the squad holds each medal and how many times, and who's closest to the ones nobody has yet."))}</p></div>${AUTH.user?.admin ? `<a class="btn ghost" href="/medals/edit">${esc(t("Edit medal items"))}</a>` : ""}</div>`;
  if (!soft) waitWith(intro + skeleton(6, 70));
  const [, m] = await Promise.all([siteData(), api("type=medal_case", 120000)]);
  if (mine !== token) return;
  const own = nm => m.badges.filter(b => b.players[nm]?.times);
  const standings = m.squad.map(nm => ({ nm, all: own(nm) })).sort((a, b) => b.all.length - a.all.length);
  const draw = () => {
    const list = m.badges.filter(b => b.tier === tier && (squadShow === "all" || (squadShow === "unclaimed" ? !b.holders : b.holders)));
    const claimed = x => m.badges.filter(b => b.tier === x && b.holders).length;
    view.innerHTML = intro + `
      <div class="cabinet" aria-label="${esc(t("Medals collected"))}">${standings.map(({ nm, all }, i) => `<a class="cab ${i === 0 ? "lead" : ""}" href="/p/${slug(nm)}/medals" aria-label="${esc(t("{n} of {m} medals", { n: all.length, m: m.total }))}">
        <span class="cab-top">${img(thumb(photoOf(nm), 96, 96), nm)}<span><b>${esc(nm)}</b><span class="cab-n">${L(`${all.length}<small> / ${m.total}</small>`)}</span></span></span>
        <span class="col-bar" aria-hidden="true">${TIERS.map(x => { const c = all.filter(b => b.tier === x).length, tot = m.tiers[x].total; return `<span style="flex:${tot};--tc:${TIER_COLOR[x]}"><i style="width:${(100 * c / tot).toFixed(1)}%"></i></span>`; }).join("")}</span>
        <span class="col-tiers">${TIERS.map(x => { const c = all.filter(b => b.tier === x).length; return `<span class="${c ? "" : "none"}" style="--tc:${TIER_COLOR[x]}" title="${esc(t("{t}: {c} of {n}", { t: t(TIER_NAME[x]), c, n: m.tiers[x].total }))}"><b>${c}</b><small>${esc(t({ legendary: "Leg", rare: "Rare", uncommon: "Unc", common: "Com" }[x]))}</small></span>`; }).join("")}</span></a>`).join("")}</div>
      ${tierTabs(tier, x => `/medals/${x}`, x => esc(t("{a} of {b} claimed", { a: claimed(x), b: m.tiers[x].total })))}
      <div class="toolbar"><div class="filters" role="group" aria-label="${esc(t("Show"))}">${[["all", "All"], ["claimed", "Claimed"], ["unclaimed", "Nobody has it"]].map(([key, l]) => `<button type="button" data-f="${key}" aria-pressed="${squadShow === key}">${esc(t(l))}</button>`).join("")}</div></div>
      <div class="tickets">${list.map(b => {
        const c = b.holders ? null : closest(b);
        return medalTicket(b, { label: `${b.holders}/5`, holders: holderRow(b, m.squad), close: c, owned: !!b.holders });
      }).join("") || `<div class="note">${esc(t("Nothing to show with this filter."))}</div>`}</div>`;
    view.querySelectorAll("[data-f]").forEach(btn => btn.addEventListener("click", () => { squadShow = btn.dataset.f; draw(); }));
    offNote(() => mine === token && view);
  };
  draw();
}

// ---------- /medals/edit: teacup picks the shop item behind each medal ----------
// The medal takes the item's name and picture. Changes are kept on the server for everyone.
async function viewMedalEdit() {
  const head = `<div class="head"><div><h1>${esc(t("Medal items"))}</h1><p class="lede">${esc(t("Pick the shop item for each medal. The medal takes the item's name and picture everywhere, the bot too."))}</p></div><a class="btn ghost" href="/medals">${esc(t("Back to medals"))}</a></div>`;
  view.innerHTML = head + skeleton(6, 70);
  await authReady.catch(() => {});
  if (!AUTH.user?.admin) {
    view.innerHTML = head + `<div class="note">${AUTH.user ? esc(t("Only teacup can change the medal items.")) : `${esc(t("Sign in with Discord as teacup to change the medal items."))} <a href="/auth/discord?return=/medals/edit">${esc(t("Sign in"))}</a>`}</div>`;
    return;
  }
  const [, m, lib] = await Promise.all([siteData(true), api("type=medal_case", 0), itemLib()]);
  const saved = { ...MEDAL_ITEM }, draft = { ...MEDAL_ITEM };
  const items = (lib.items || []).slice().sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name));
  const tierNum = { common: 1, uncommon: 2, rare: 3, legendary: 4 };
  const st = { tier: "legendary", open: null, q: "", any: false, busy: false, msg: "" };
  const usedBy = name => Object.keys(draft).filter(k => draft[k] === name);
  const changed = () => Object.keys(draft).filter(k => draft[k] !== saved[k]);
  const medalById = Object.fromEntries(m.badges.map(b => [b.id, b]));
  const picker = b => {
    const want = tierNum[b.tier], q = st.q.trim().toLowerCase();
    const list = items.filter(x => (st.any || x.tier === want) && (!q || x.name.toLowerCase().includes(q)));
    return `<div class="me-pick"><div class="me-pick-bar"><input type="search" id="me-q" placeholder="${esc(t("Search items"))}" value="${esc(st.q)}" autocomplete="off">
        <label class="me-any"><input type="checkbox" id="me-any" ${st.any ? "checked" : ""}> ${esc(t("Any tier"))}</label></div>
      <div class="me-items">${list.map(x => { const u = usedBy(x.name).filter(k => k !== b.id);
        return `<button type="button" class="me-it ${draft[b.id] === x.name ? "on" : ""} ${u.length ? "used" : ""}" data-pick="${esc(x.name)}" title="${esc(u.length ? t("Already on {m}", { m: u.map(k => medalById[k]?.how || k).join(", ") }) : x.name)}">${itemIcon(x)}<b>${esc(x.name)}</b><small>${esc(t("Tier {n}", { n: x.tier }))}${u.length ? ` · ${esc(t("in use"))}` : ""}</small></button>`; }).join("") || `<p class="note">${esc(t("No items match."))}</p>`}</div></div>`;
  };
  const draw = () => {
    const list = m.badges.filter(b => b.tier === st.tier);
    const ch = changed(), dupes = Object.values(draft).filter((v, i, a) => a.indexOf(v) !== i);
    view.innerHTML = head + `
      ${tierTabs(st.tier, x => `#${x}`, x => esc(t("{n} medals", { n: m.badges.filter(b => b.tier === x).length })))}
      <div class="me-bar ${ch.length ? "dirty" : ""}"><span>${ch.length ? esc(t("{n} unsaved changes", { n: ch.length })) : esc(t(st.msg || "Everything is saved."))}${dupes.length ? ` · <b class="me-warn">${esc(t("{n} items are on two medals", { n: new Set(dupes).size }))}</b>` : ""}</span>
        <span class="me-btns"><button type="button" class="btn ghost" id="me-undo" ${ch.length ? "" : "disabled"}>${esc(t("Undo changes"))}</button><button type="button" class="btn" id="me-save" ${ch.length && !st.busy ? "" : "disabled"}>${esc(t(st.busy ? "Saving…" : "Save"))}</button></span></div>
      <div class="me-list">${list.map(b => { const x = ITEM_BY_NAME[draft[b.id]], was = saved[b.id], first = MEDAL_ITEM_FIRST[b.id];
        const prev = MEDAL_ITEM[b.id]; MEDAL_ITEM[b.id] = draft[b.id]; const art = medalArt(b.tier, "have", "", b.cat, b.id); MEDAL_ITEM[b.id] = prev;
        return `<article class="me-row ${draft[b.id] !== was ? "changed" : ""} ${st.open === b.id ? "open" : ""}" style="--tc:${TIER_COLOR[b.tier]}">
          <div class="me-main"><span class="me-st">${art}</span>
            <div class="me-txt"><h3>${esc(draft[b.id] || b.name)}</h3><p>${esc(medalHow(b.id, b.how))}</p>
              <small>${x ? esc(t("{slot} · Tier {n}", { slot: t(ITEM_SLOTS.find(s => s[0] === x.slot)?.[1] || ""), n: x.tier })) : `<b class="me-warn">${esc(t("Not in the shop list"))}</b>`}${draft[b.id] !== was ? ` · ${esc(t("was {n}", { n: was }))}` : ""}</small></div>
            <span class="me-act">${draft[b.id] !== first ? `<button type="button" class="linkish" data-reset="${b.id}">${esc(t("Default"))}</button>` : ""}<button type="button" class="btn ghost" data-open="${b.id}">${esc(t(st.open === b.id ? "Close" : "Change item"))}</button></span></div>
          ${st.open === b.id ? picker(b) : ""}</article>`; }).join("")}</div>`;
    view.querySelectorAll(".tiers a").forEach(a => a.addEventListener("click", e => { e.preventDefault(); st.tier = a.getAttribute("href").slice(1); st.open = null; draw(); }));
    view.querySelectorAll("[data-open]").forEach(btn => btn.addEventListener("click", () => { st.open = st.open === btn.dataset.open ? null : btn.dataset.open; st.q = ""; draw(); view.querySelector(".me-row.open")?.scrollIntoView({ block: "nearest" }); }));
    view.querySelectorAll("[data-reset]").forEach(btn => btn.addEventListener("click", () => { draft[btn.dataset.reset] = MEDAL_ITEM_FIRST[btn.dataset.reset]; draw(); }));
    view.querySelectorAll("[data-pick]").forEach(btn => btn.addEventListener("click", () => { draft[st.open] = btn.dataset.pick; st.open = null; draw(); }));
    const q = $("#me-q"); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); q.addEventListener("input", () => { st.q = q.value; draw(); }); }
    $("#me-any")?.addEventListener("change", e => { st.any = e.target.checked; draw(); });
    $("#me-undo")?.addEventListener("click", () => { Object.assign(draft, saved); st.open = null; draw(); });
    $("#me-save")?.addEventListener("click", async () => {
      st.busy = true; draw();
      try {
        const res = await fetch("/?type=medal_items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: draft }) });
        const r = await res.json().catch(() => ({}));
        if (!res.ok || r.error) throw new Error(r.error || noAnswer(res));
        syncMedalItems(r.items); Object.assign(saved, r.items); Object.assign(draft, r.items);
        forget("type=medal_case"); forget("type=site_data"); st.msg = "Saved. Everyone sees the new names now.";
      } catch (e) { st.msg = String(e.message || e); toast?.(st.msg); }
      st.busy = false; draw();
    });
  };
  draw();
}

// one medal as a ticket: the stamp large on a mount in its tier colour, the words beside it
function medalTicket(b, { label = "", holders = "", close = null, owned = false, meta = "" } = {}) {
  const it = medalItem(b.id), art = medalArt(b.tier, "have", "", b.cat, b.id); // no postmark on tickets
  const stamp = owned ? (b.tier === "legendary" ? holo(art) : `<span class="tk-st">${art}</span>`) : `<span class="tk-st ghost">${art}</span>`;
  const pctv = close ? Math.max(0, Math.min(99.9, close.r * 100)) : 0, C = 2 * Math.PI * 16;
  return `<article class="ticket ${b.tier} ${owned ? "have" : "missing"}" style="--tc:${TIER_COLOR[b.tier]}">
    <div class="tk-mount">${stamp}
      ${!owned && close ? `<span class="tk-close" title="${esc(t("Closest: {n}", { n: close.names.join(", ") }))}"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" class="tr"/><circle cx="20" cy="20" r="16" class="fl" stroke-dasharray="${(C * pctv / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 20 20)"/></svg><span class="tk-faces n${Math.min(2, close.names.length)}">${close.names.slice(0, 2).map(nm => img(thumb(photoOf(nm), 64, 64), nm)).join("")}</span><b>${Math.floor(pctv)}%</b></span>` : ""}</div>
    <div class="tk-info"><span class="tk-tier">${esc(t(TIER_NAME[b.tier]))} · ${esc(t("{n} pts", { n: STAMP_VALUE[b.tier] }))}${it ? ` · ${esc(t("Tier {n} item", { n: it.tier }))}` : ""}</span>
      <h3>${esc(medalName(b.id, b.name))}</h3><p class="tk-how">${esc(medalHow(b.id, b.how))}</p>
      ${holders}${close ? `<p class="tk-meta">${L(esc(t("Closest: {who} · best {a} of {b}", { who: close.names.join(" & "), a: close.best, b: close.goal })))}</p>` : !owned && !meta ? `<p class="tk-meta">${esc(t("Nobody has come close yet."))}</p>` : ""}${meta}</div></article>`;
}
function medalTile(b, who) {
  const me = b.players[who] || { times: 0 };
  const others = b.holders - (me.times ? 1 : 0);
  const style = `style="--tc:${TIER_COLOR[b.tier]}"`;
  const head = `<b>${esc(medalName(b.id, b.name))}</b><div class="how">${esc(medalHow(b.id, b.how))}</div>`;
  if (me.times) {
    return `<div class="medal have ${b.tier}" ${style}>${medalCase(b.tier, true, `×${me.times}`, null, b.cat, b.id)}<div class="label">${head}
      <div class="meta">${me.first_time ? `${esc(t("First on {d}", { d: day(me.first_time) }))} · ` : ""}${esc(b.holders === 1 ? t("Only one in the squad") : t("{n} of 5 have it", { n: b.holders }))}</div></div></div>`;
  }
  return `<div class="medal missing ${b.tier}" ${style}>${medalCase(b.tier, false, "", me.goal ? { pct: me.ratio != null ? me.ratio * 100 : me.pct, faces: [who] } : null)}<div class="label">${head}
    ${me.goal ? `<div class="meta">${L(esc(t("Best so far {a} of {b}", { a: me.best, b: me.goal })))}</div>` : ""}
    <div class="meta">${esc(others ? t(others === 1 ? "{n} of the squad has it" : "{n} of the squad have it", { n: others }) : t("Nobody has it yet"))}</div></div></div>`;
}

async function tabWeek(box, p, which, auto = false, fellBack = false) {
  const w = await api(`type=weekly_report&player=${encodeURIComponent(p.name)}${which === "current" ? "&week=current" : ""}`, 60000);
  if (auto && which === "current" && !w.games) return tabWeek(box, p, "last", false, true);
  if (fellBack && !w.games) return tabWeek(box, p, "current");
  const seg = `<div class="seg" role="group" aria-label="${esc(t("Which week"))}"><button type="button" data-w="current" aria-pressed="${which === "current"}">${esc(t("This week"))}</button><button type="button" data-w="last" aria-pressed="${which === "last"}">${esc(t("Last week"))}</button></div>`;
  box.innerHTML = `${fellBack ? `<div class="note" style="margin-bottom:10px">${esc(t("{name} hasn't played since Friday, so here's last week.", { name: p.name }))}</div>` : ""}<div class="head" style="margin-bottom:6px"><div class="num muted" style="font:600 17px var(--cond)">${L(esc(w.period))}</div>${seg}</div>
    ${w.games ? `<div class="strip" style="grid-template-columns:repeat(4,minmax(0,1fr));margin-top:10px">
      <div class="stat"><small>${esc(t("Games"))}</small><b>${w.games}</b></div>
      <div class="stat"><small>${esc(t("Record"))}</small><b>${L(`${w.wins}–${w.losses}`)}</b></div>
      <div class="stat"><small>${esc(t("Avg rating"))}</small><b>${pct(w.avg_rating)}</b></div>
      <div class="stat"><small>${esc(t("KDA"))}</small><b>${w.kda == null ? "—" : Number(w.kda).toFixed(2)}</b></div>
      <div class="stat"><small>${esc(t("Kills / deaths / assists"))}</small><b>${L(`${w.kills}/${w.deaths}/${w.assists}`)}</b></div>
      <div class="stat"><small>${esc(t("Hours"))}</small><b>${w.hours}</b></div>
      <div class="stat"><small>${esc(t("Rank points"))}</small><b style="color:${w.rank_points > 0 ? "var(--win)" : w.rank_points < 0 ? "var(--loss)" : "inherit"}">${L(signed(w.rank_points || 0))}</b></div>
      <div class="stat"><small>${esc(t("MVPs"))}</small><b>${w.mvps || 0}</b></div>
    </div>
    ${w.awards_won?.length ? `<h3 style="margin:4px 0 10px">${esc(t("Awards this week"))}</h3><div class="row">${w.awards_won.map(a => `<span class="chip" style="font-size:16px;padding:7px 11px">${esc(tx(a.replace(/^\S+\s/, "")))}</span>`).join("")}</div>` : ""}
    <div class="row" style="margin-top:20px">
      <button class="btn" type="button" data-pic="${esc(w.week_image_url)}" data-cap="${esc(t("{name}'s week", { name: p.name }))}">${esc(t("Week picture for Discord"))}</button>
    </div>` : `<div class="note" style="margin-top:12px">${esc(t(which === "current" ? "{name} hasn't played a game since Friday." : "{name} didn't play a game that week.", { name: p.name }))}</div>`}`;
  box.querySelectorAll("[data-w]").forEach(b => b.addEventListener("click", () => navigate(`/p/${slug(p.name)}/week/${b.dataset.w}`)));
}

function shot(src, cap, full, share) {
  return `<figure class="shot"><button type="button" data-pic="${esc(src)}" data-cap="${esc(cap)}" data-full="${esc(full || src)}" aria-label="${esc(t("Open {x}", { x: cap }))}">${img(src, cap)}<div class="drawing">${esc(t("Drawing…"))}</div></button>
    <figcaption><span>${esc(cap)}</span>${share ? dcBtn(share[0], share[1], "Post", "sm") : ""}<a href="${esc(full || src)}" target="_blank" rel="noopener">${esc(t("Link"))}</a></figcaption></figure>`;
}
function tabPictures(box, p) {
  const q = encodeURIComponent(p.name), A = "https://api.fairfaxstats.com";
  box.innerHTML = `<p class="lede" style="margin:0 0 16px">${esc(t("The pictures the Discord bot posts. Use “Link” to copy one into a message."))}</p>
    <div class="shots">
      ${shot(`/?type=player_card&player=${q}`, t("{name}'s card", { name: p.name }), `${A}/?type=player_card&player=${q}`, ["player", { player: p.name }])}
      ${shot(`/?type=badge_image&player=${q}&page=1`, t("Medal case: Legendary and Rare"), `${A}/?type=badge_image&player=${q}&page=1`, ["medals", { player: p.name }])}
      ${shot(`/?type=badge_image&player=${q}&page=2`, t("Medal case: Uncommon and Common"), `${A}/?type=badge_image&player=${q}&page=2`)}
      ${shot(`/?type=week_image&player=${q}&week=current`, t("This week"), `${A}/?type=week_image&player=${q}&week=current`, ["week", { player: p.name, week: "current" }])}
      ${shot(`/?type=history_image&player=${q}&page=1`, t("Match history, page 1"), `${A}/?type=history_image&player=${q}&page=1`, ["history", { player: p.name }])}
    </div>`;
}

// weekly
const cluster = names => { const l = (names || []).slice(0, 4); return `<span class="cluster n${Math.max(1, l.length)}" aria-hidden="true">${l.map(nm => img(thumb(photoOf(nm), 192, 192), nm)).join("") || `<span class="blank"></span>`}</span>`; };
const awardCard = (a, crown) => `<div class="award ${a.shame ? "shame" : ""} ${crown ? "crown" : ""}">${cluster(a.who)}<div><small>${esc(tx(a.title))}</small><b>${esc(tx(a.name || (a.who || []).join(" & ")))}</b><div><span class="big">${L(esc(a.big ?? ""))}</span> <span class="detail">${esc(tx(a.detail))}</span></div></div></div>`;
// ---------- The Fairfax Weekly: a front page ----------
const SEASON_FRI = Date.UTC(2026, 6, 31, 8) / 1000; // issue No. 1 = the first Friday-to-Friday week of the season
const STORY = {
  gotw: "Game of the week belonged to {name}: {big} on {detail}.",
  climber: "{name} climbed {big} rank points.",
  hot: "{name} won {num} games in a row.",
  duo: "The pair to queue with was {name}: {big} together.",
  mvp: "{name} was the MVP {big} times.",
  badges: "{name} unlocked {big} new medals.",
  medic: "{name} kept everyone standing with {big} healing.",
  demo: "{name} knocked down {big} objective damage.",
  grind: "{name} spent {big} in game, more than anyone."
};
function weeklyHeadline(s, potw, which) {
  const rec = L(`${s.wins}–${s.losses}`), wr = s.wins + s.losses ? s.wins / (s.wins + s.losses) : 0, name = esc(potw?.name || "");
  if (wr >= .62 && name) return t("{name} leads a {rec} rampage", { name, rec });
  if (wr >= .52 && name) return t("{name} carries the squad to {rec}", { name, rec });
  if (wr >= .45) return t("A coin-flip week: {rec}", { rec });
  return t(which === "current" ? "Rough start to the week: {rec}" : "Rough week at Fairfax: {rec}", { rec });
}
async function viewWeekly(soft, which = "last") {
  const mine = token;
  const title = t("The Fairfax Weekly");
  if (!soft) waitWith(`<div class="head"><div><h1>${esc(title)}</h1></div></div>${skeleton(5, 90)}`);
  const [, r] = await Promise.all([siteData(), api(`type=weekly_report${which === "current" ? "&week=current" : ""}`, 60000)]);
  if (mine !== token) return;
  const s = r.summary || {}, prev = r.previous_summary;
  const wr = s.wins + s.losses ? Math.round(100 * s.wins / (s.wins + s.losses)) : null;
  const delta = key => prev && prev[key] != null && prev[key] !== s[key] ? `<span class="delta ${s[key] > prev[key] ? "up" : "down"}">${s[key] > prev[key] ? "▲" : "▼"} ${Math.abs(s[key] - prev[key])}</span>` : "";
  const potw = r.awards.find(a => a.key === "potw");
  const A = key => r.awards.find(a => a.key === key);
  const pw = r.player_of_the_week;
  const seg = `<div class="seg" role="group" aria-label="${esc(t("Which week"))}"><button type="button" data-w="last" aria-pressed="${which === "last"}">${esc(t("Last week"))}</button><button type="button" data-w="current" aria-pressed="${which === "current"}">${esc(t("This week so far"))}</button></div>`;
  const table = (r.squad_table || []).filter(x => x.games).sort((a, b) => (b.avg_rating ?? 0) - (a.avg_rating ?? 0));
  const period = periodText(r), issue = Math.max(1, Math.floor((r.start - SEASON_FRI) / 604800) + 1);
  const mast = `<header class="wk-mast"><div><h1 class="wk-title">${esc(title)}</h1><p class="wk-sub"><b>${esc(t("No. {n}", { n: issue }))}</b> · ${esc(period)} · ${esc(t(which === "current" ? "the week so far" : "Friday to Friday"))}${r.log_complete === false ? ` · ${esc(t("still filling in older games"))}` : ""}</p></div>${seg}</header>`;
  if (!s.games) {
    view.innerHTML = `<article class="wk">${mast}<div class="note" style="margin-top:20px">${esc(t(which === "current" ? "No squad games since Friday yet. The first game of the week will show up here." : "No squad games were played that week."))}</div></article>`;
    view.querySelectorAll("[data-w]").forEach(b => b.addEventListener("click", () => navigate(`/weekly/${b.dataset.w}`)));
    return;
  }
  const climber = A("climber"), hot = A("hot");
  // deck: HTML - names escaped
  const deck = [pw ? t("{name} averaged {avg} over {n} games ({rec}).", { name: esc(pw.nickname), avg: L(`${pw.avg_rating}%`), n: pw.games, rec: L(`${pw.wins}–${pw.games - pw.wins}`) }) : "",
    climber && climber.who[0] !== pw?.nickname ? t("{name} climbed {rp} rank points.", { name: esc(tx(climber.name)), rp: L(esc(climber.big)) }) : "",
    t("The squad logged {n} games and {h} hours, {k} kills in all.", { n: s.games, h: (s.secs / 3600).toFixed(1), k: n(s.kills) }),
    s.not_scored ? t(s.not_scored === 1 ? "One game didn't count: someone left, so Valve scored it as neither a win nor a loss." : "{n} games didn't count: someone left, so Valve scored them as neither a win nor a loss.", { n: s.not_scored }) : ""].filter(Boolean).join(" ");
  const LEAD_KEYS = ["gotw", "climber", "hot", "duo", "mvp", "grind"];
  const leads = LEAD_KEYS.map(A).filter(Boolean).slice(0, 3);
  const story = r.awards.filter(a => a.key !== "potw" && STORY[a.key]).map(a => `<p>${t(STORY[a.key], { name: `<b>${esc(tx(a.name))}</b>`, big: `<b>${L(esc(a.big))}</b>`, num: `<b>${esc(String(a.big).replace(/\D/g, ""))}</b>`, detail: esc(tx(a.detail)) })}</p>`).join("");
  const nums = [["Games", n(s.games), delta("games")], ["Record", L(`${n(s.wins)}–${n(s.losses)}`), ""], ["Win rate", wr == null ? "—" : L(wr + "%"), ""],
    ["Hours", (s.secs / 3600).toFixed(1), ""], ["Kills", n(s.kills), delta("kills")], ["New medals", n(s.badges), delta("badges")]];
  const clip = (a, i) => `<div class="clip ${a.shame ? "shame" : ""}" style="--r:${[-1.4, .9, -.6, 1.3, -1, .5][i % 6]}deg">${cluster(a.who)}<div><small>${esc(tx(a.title))}</small><b>${esc(tx(a.name || (a.who || []).join(" & ")))}</b><span class="big">${L(esc(a.big ?? ""))}</span><span class="detail">${esc(tx(a.detail))}</span></div></div>`;
  const gossip = a => `<div class="gos ${a.shame ? "shame" : "fame"}">${cluster(a.who)}<div class="gos-t"><small>${esc(tx(a.title))}</small><span class="gbig">${L(esc(a.big ?? ""))}</span><span class="gwho"><b>${esc(tx(a.name))}</b> · ${esc(tx(a.detail))}</span></div><span class="gstamp" aria-hidden="true"><span>${esc(t(a.shame ? "Shame" : "Fame"))}</span></span></div>`;
  const tiles = [["Games", n(s.games), delta("games")], ["Record", L(`<span class="w">${n(s.wins)}</span>–<span class="l">${n(s.losses)}</span>`), ""], ["Win rate", wr == null ? "—" : L(wr + "%"), ""], ["Hours", (s.secs / 3600).toFixed(1), ""], ["Kills", n(s.kills), delta("kills")], ["New medals", n(s.badges), delta("badges")]];
  // award cards: the hero's bust when the award is about one game (Gloat for glory, Critical for shame), else the player's picture
  const ref = await api("type=wave_ref", 21600000).catch(() => ({ heroes: [] }));
  const heroIn = detail => { const d0 = ` ${String(detail || "").toLowerCase().replace(/[^a-z0-9&' ]+/g, " ")} `;
    return (ref.heroes || []).filter(h => d0.includes(` ${h.name.toLowerCase()} `)).sort((x, y) => y.name.length - x.name.length)[0] || null; };
  const award = (a, i, side) => { const h = heroIn(a.detail), who = (a.who || []).slice(0, 2), bad = a.shame || side === "shame";
    const pic = h ? img(thumb((bad ? h.critical : h.gloat) || h.card, 300), h.name) : who.map(nm => img(thumb(photoOf(nm), 300, 360), nm)).join("");
    return `<article class="wk-aw2 ${bad ? "shame" : side === "fame" ? "fame" : ""} ${h ? "hero" : `n${who.length || 1}`}" style="--i:${i}">
      <span class="aw-pic">${pic}${h && who[0] ? `<span class="aw-who">${img(thumb(photoOf(who[0]), 80, 80), who[0])}</span>` : ""}</span>
      <div class="aw-txt"><small>${esc(tx(a.title))}</small><span class="aw-big">${L(esc(a.big ?? ""))}</span><b>${esc(tx(a.name || who.join(" & ")))}</b>${a.detail ? `<i>${esc(tx(a.detail))}</i>` : ""}</div>
      ${side ? `<span class="aw-stamp" aria-hidden="true"><span>${esc(t(bad ? "Shame" : "Fame"))}</span></span>` : ""}</article>`; };
  const awards = r.awards.filter(a => a !== potw);
  view.innerHTML = `<article class="wk">${mast}
    <section class="wk-top">
      ${pw ? `<a class="wk-potw" href="/p/${slug(pw.nickname)}/week/${which}">${img(thumb(photoOf(pw.nickname), 460), pw.nickname)}<span class="wk-potw-t"><small>${esc(t("Player of the week"))}</small><b>${esc(pw.nickname)}</b><span><em>${L(`${pw.avg_rating}%`)}</em> ${esc(t("avg rating"))} · ${L(`${pw.wins}–${pw.games - pw.wins}`)}</span></span></a>` : ""}
      <div class="wk-main"><p class="wk-kicker">${esc(t(which === "current" ? "The week so far" : "The week in review"))}</p><h2 class="wk-head">${weeklyHeadline(s, pw ? { name: pw.nickname } : null, which)}</h2>
        <div class="wk-wl" aria-label="${esc(t("{w} wins, {l} losses", { w: s.wins, l: s.losses }))}"><i style="flex:${s.wins || 0}"></i><i style="flex:${s.losses || 0}"></i></div>
        <div class="wk-tiles">${tiles.map(([l, v, d]) => `<div class="wk-tile"><small>${esc(t(l))}</small><b>${v}</b>${d}</div>`).join("")}</div></div>
    </section>
    ${awards.length ? `<h2 class="wk-sec">${esc(t("Awards"))}</h2><div class="wk-awards2">${awards.map((a, i) => award(a, i)).join("")}</div>` : ""}
    ${r.funny_awards.length ? `<h2 class="wk-sec">${esc(t("Hall of Fame & Shame"))}</h2><div class="wk-fs">${["fame", "shame"].map(k => { const xs = r.funny_awards.filter(a => (a.shame ? "shame" : "fame") === k); return xs.length ? `<div class="wk-col ${k}"><h3>${esc(t(k === "fame" ? "Fame" : "Shame"))}</h3>${xs.map((a, i) => award(a, i, k)).join("")}</div>` : ""; }).join("")}</div>` : ""}
    ${table.length ? `<h2 class="wk-sec">${esc(t("Box score"))}</h2><div class="scroll-x"><table class="sqtable box wk-box"><thead><tr><th>${esc(t("Player"))}</th><th>${esc(t("Games"))}</th><th>${esc(t("Record"))}</th><th>${esc(t("Avg rating"))}</th><th>${esc(t("Rank pts"))}</th><th class="hide-s">${esc(t("Heroes"))}</th></tr></thead><tbody>
      ${table.map(x => `<tr><td><a href="/p/${slug(x.name)}/week/${which}">${img(thumb(photoOf(x.name), 68, 68), x.name)}${esc(x.name)}</a></td><td>${x.games}</td><td><span class="wk-rec"><i style="flex:${x.wins}"></i><i style="flex:${x.games - x.wins}"></i></span>${L(`${x.wins}–${x.games - x.wins}`)}</td><td>${pct(x.avg_rating)}</td>
        <td style="color:${x.rank_points > 0 ? "var(--win)" : x.rank_points < 0 ? "var(--loss)" : "inherit"};font-weight:700">${L(signed(x.rank_points))}</td><td class="hide-s"><span class="minis">${x.top_heroes.map(h => img(thumb(h.hero_image, 52, 52), `${h.hero}`)).join("")}</span></td></tr>`).join("")}
      </tbody></table></div>` : ""}
    <h2 class="wk-sec">${esc(t("Pictures for Discord"))}</h2><div class="dc-row wk-dc">${dcBtn("weekly", { week: which === "current" ? "current" : "" }, which === "current" ? "Post the week so far to Discord" : "Post the Weekly to Discord")}</div>
    <div class="shots">${shot(r.report_image_url, t("The weekly report"), r.report_image_url)}${shot(r.funny_image_url, t("Hall of Fame & Shame"), r.funny_image_url)}</div>
  </article>`;
  wireTips(); offNote(() => mine === token && view.querySelector(".wk"), r.start, r.end);
  view.querySelectorAll("[data-w]").forEach(b => b.addEventListener("click", () => navigate(`/weekly/${b.dataset.w}`)));
}

// ---------- rank showcase (player file, top right) ----------
// The emblem on a halo. The higher the rank, the stronger the aura, the more embers rise from it;
// Oracle and up also throw light rays. Hover: the emblem lifts toward the mouse and the embers speed up.
const RANK_TIERS = ["Obscurus", "Initiate", "Seeker", "Acolyte", "Sentinel", "Mystic", "Ritualist", "Emissary", "Oracle", "Phantom", "Ascendant", "Eternus"];
const RANK_COLOR = ["#7A746C", "#A39684", "#C58D5C", "#8FB8A2", "#CDAA68", "#72B4DE", "#E2B04A", "#A3D6F2", "#E8605A", "#A487FF", "#FFD873", "#7FF6FF"];
const rankTier = name => Math.max(0, RANK_TIERS.findIndex(x => String(name || "").startsWith(x)));
function rankShow(p) {
  const r = p.rank;
  if (!r?.name) return "";
  const tier = rankTier(r.name), lvl = (tier / 11).toFixed(3), src = own(r.image_live || r.image);
  const pips = r.subrank ? `<span class="rs-pips" aria-hidden="true">${[1, 2, 3, 4, 5, 6].map(i => `<i class="${i <= r.subrank ? "on" : ""}"></i>`).join("")}</span>` : "";
  return `<div class="rank-show t${tier}${tier >= 9 ? " hi" : ""}" style="--rc:${RANK_COLOR[tier]};--lvl:${lvl}" data-tier="${tier}" tabindex="0" aria-label="${esc(t("Rank: {r}", { r: r.name }))}">
    <canvas class="rs-fx" aria-hidden="true"></canvas>${tier >= 9 ? `<svg class="rs-cracks" aria-hidden="true"></svg>` : ""}
    <span class="rs-stage" aria-hidden="true">${tier >= 8 ? `<span class="rs-rays"></span>` : ""}<span class="rs-halo"></span>
      ${src ? `<img class="rs-emblem" src="${esc(src)}" data-alt="${esc(r.image_live && r.image ? r.image : "")}" alt="" onerror="if(this.dataset.alt){this.src=this.dataset.alt;this.dataset.alt=''}else{this.remove()}">` : ""}</span>
    <span class="rs-label"><span class="rs-name">${esc(r.name)}</span>${pips}
    <span class="rs-pts">${!placed(r) ? esc(t("not placed yet")) : r.points != null ? esc(t("{n} pts", { n: n(r.points) })) : ""}</span></span>
  </div>`;
}
// Phantom and up: the aura has broken the plaque.
//   Phantom   - three chunks knocked out of the frame, floating off
//   Ascendant - one big fracture splits the plaque in two, plus two chunks
//   Eternus   - the plaque is shattered into four pieces that drift apart and follow the mouse
// The plate is its own layer (clip-path), so holes show the page and splits show the light behind.
const BREAKS = {
  9: { notches: [["t", .76, 17, 19], ["l", .34, 15, 18], ["r", .72, 15, 17]], rays: null },
  10: { notches: [["t", .86, 14, 16], ["r", .62, 13, 15]], rays: { at: [-6, 6], ends: [["t", .6], ["l", .66]] } },
  11: { notches: [["t", .84, 12, 14], ["r", .7, 12, 14]], rays: { at: [4, 8], ends: [["t", .44], ["r", .42], ["l", .88], ["l", .36]] } }
};
function breakBox(el) {
  const svg = el.querySelector(".rs-cracks"), stage = el.querySelector(".rs-stage");
  if (!svg || !stage) return null;
  el.querySelectorAll(".rs-plate,.rs-aura,.rs-core,.rs-chunk,.rs-flare").forEach(x => x.remove());
  const tier = Math.min(11, +el.dataset.tier), plan = BREAKS[tier], W = el.offsetWidth, H = el.offsetHeight, P = 60;
  const sr = stage.getBoundingClientRect(), er = el.getBoundingClientRect();
  const cx = sr.left - er.left + sr.width / 2, cy = sr.top - er.top + sr.height / 2;
  let seed = tier * 7919 + 13;
  const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const f = v => v.toFixed(1);
  // the plate outline: a rounded rectangle, clockwise from the top-left, densely sampled with distance s
  const R = 14, base = [];
  const pushLine = (x0, y0, x1, y1) => { const k = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 4)); for (let i = 0; i < k; i++) base.push({ x: x0 + (x1 - x0) * i / k, y: y0 + (y1 - y0) * i / k }); };
  const pushArc = (x, y, a0) => { for (let i = 0; i < 6; i++) { const a = a0 + i * Math.PI / 12; base.push({ x: x + Math.cos(a) * R, y: y + Math.sin(a) * R }); } };
  pushLine(R, 0, W - R, 0); pushArc(W - R, R, -Math.PI / 2); pushLine(W, R, W, H - R); pushArc(W - R, H - R, 0);
  pushLine(W - R, H, R, H); pushArc(R, H - R, Math.PI / 2); pushLine(0, H - R, 0, R); pushArc(R, R, Math.PI);
  let acc = 0; base.forEach((p, i) => { if (i) acc += Math.hypot(p.x - base[i - 1].x, p.y - base[i - 1].y); p.s = acc; });
  const total = acc + Math.hypot(base[0].x - base.at(-1).x, base[0].y - base.at(-1).y);
  const sOf = (x, y) => base.reduce((best, p) => { const d = (p.x - x) ** 2 + (p.y - y) ** 2; return d < best.d ? { d, s: p.s } : best; }, { d: Infinity, s: 0 }).s;
  const edgePt = (side, fr) => side === "t" ? { x: W * fr, y: 0 } : side === "b" ? { x: W * fr, y: H } : side === "l" ? { x: 0, y: H * fr } : { x: W, y: H * fr };
  const normal = side => side === "l" ? [-1, 0] : side === "r" ? [1, 0] : side === "t" ? [0, -1] : [0, 1];
  // chunks knocked out of the edge
  const notches = plan.notches.map(([side, fr, w0, d0]) => {
    const e = edgePt(side, fr), [nx, ny] = normal(side), tx = -ny, ty = nx;
    const w = w0 + rnd() * 4, d = d0 + rnd() * 5;
    const a1 = { x: e.x - tx * w, y: e.y - ty * w }, a2 = { x: e.x + tx * w, y: e.y + ty * w };
    const tip = { x: e.x - nx * d + tx * (rnd() - .5) * w * .5, y: e.y - ny * d + ty * (rnd() - .5) * w * .5 };
    const m1 = { x: (a1.x + tip.x) / 2 - nx * rnd() * 4 + tx * (rnd() - .5) * 4, y: (a1.y + tip.y) / 2 - ny * rnd() * 4 + ty * (rnd() - .5) * 4 };
    const m2 = { x: (a2.x + tip.x) / 2 - nx * rnd() * 4 + tx * (rnd() - .5) * 4, y: (a2.y + tip.y) / 2 - ny * rnd() * 4 + ty * (rnd() - .5) * 4 };
    return { ...e, side, nx, ny, pts: [a1, m1, tip, m2, a2], tip, sa: sOf(a1.x, a1.y), sb: sOf(a2.x, a2.y), drift: 16 + rnd() * 14, rot: (rnd() - .5) * 46 };
  });
  // outline with the notches cut in (each notch replaces the stretch of edge it spans)
  const outline = [];
  for (const p of base) {
    const nt = notches.find(n => p.s >= n.sa && p.s <= n.sb);
    if (!nt) { outline.push(p); continue; }
    if (!nt.done) { nt.done = true; nt.pts.forEach((q, i) => outline.push({ ...q, s: nt.sa + (nt.sb - nt.sa) * i / 4 })); }
  }
  const poly = pts => `polygon(${pts.map(p => `${f(p.x)}px ${f(p.y)}px`).join(",")})`;
  const jag = (x0, y0, x1, y1, step, amp) => {
    const len = Math.hypot(x1 - x0, y1 - y0), k = Math.max(2, Math.round(len / step)), nx = -(y1 - y0) / len, ny = (x1 - x0) / len, out = [];
    for (let i = 0; i <= k; i++) { const tt = i / k, j = i === 0 || i === k ? 0 : (rnd() - .5) * 2 * amp; out.push({ x: x0 + (x1 - x0) * tt + nx * j, y: y0 + (y1 - y0) * tt + ny * j }); }
    return out;
  };
  // split the plate into pieces along rays from one point near the emblem
  let pieces = [{ pts: outline, ox: 0, oy: 0, k: 0 }], rays = [];
  if (plan.rays) {
    const X = { x: cx + plan.rays.at[0], y: cy + plan.rays.at[1] };
    rays = plan.rays.ends.map(([side, fr]) => { const e = edgePt(side, fr); return { e, s: sOf(e.x, e.y), path: jag(X.x, X.y, e.x, e.y, 13, 4.5) }; }).sort((p, q) => p.s - q.s);
    pieces = rays.map((r, i) => {
      const nx = rays[(i + 1) % rays.length], from = r.s, to = nx.s > from ? nx.s : nx.s + total;
      const edge = outline.filter(p => { const ss = p.s < from ? p.s + total : p.s; return ss > from && ss < to; }).sort((p, q) => ((p.s < from ? p.s + total : p.s) - (q.s < from ? q.s + total : q.s)));
      const pts = [X, ...r.path.slice(1), ...edge, ...nx.path.slice(1).reverse()];
      const mx = pts.reduce((t, p) => t + p.x, 0) / pts.length, my = pts.reduce((t, p) => t + p.y, 0) / pts.length;
      const len = Math.hypot(mx - X.x, my - X.y) || 1;
      return { pts, ox: (mx - X.x) / len, oy: (my - X.y) / len, k: (tier >= 11 ? 3 + rnd() * 4 : 1.5 + rnd() * 2) * (rnd() < .5 ? -1 : 1) };
    });
  }
  // cracks: tapered filled shapes, wide at the start and a hairline at the end
  const taper = (pts, w0, w1) => {
    const L = [], Rr = [];
    pts.forEach((p, i) => {
      const q = pts[Math.min(pts.length - 1, i + 1)], o = pts[Math.max(0, i - 1)];
      let dx = q.x - o.x, dy = q.y - o.y; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
      const w = (w0 + (w1 - w0) * (i / (pts.length - 1))) / 2;
      L.push(`${f(p.x - dy * w + P)},${f(p.y + dx * w + P)}`); Rr.push(`${f(p.x + dy * w + P)},${f(p.y - dx * w + P)}`);
    });
    return `M${L.join("L")}L${Rr.reverse().join("L")}Z`;
  };
  const cracks = [], R0 = 86;
  for (const nt of notches) {
    const a = Math.atan2(nt.tip.y - cy, nt.tip.x - cx);
    const main = jag(cx + Math.cos(a) * R0, cy + Math.sin(a) * R0, nt.tip.x, nt.tip.y, 11, 3);
    cracks.push({ d: taper(main, 3.4, 1.4), big: 1 });
  }
  svg.setAttribute("viewBox", `0 0 ${W + 2 * P} ${H + 2 * P}`);
  svg.style.cssText = `left:${-P}px;top:${-P}px;width:${W + 2 * P}px;height:${H + 2 * P}px`;
  const uid = `rs${tier}${Math.random().toString(36).slice(2, 7)}`;
  // light beams out of the holes stay on the page layer
  svg.innerHTML = `<defs>${notches.map((nt, i) => `<linearGradient id="${uid}b${i}" gradientUnits="userSpaceOnUse" x1="${f(nt.x + P)}" y1="${f(nt.y + P)}" x2="${f(nt.x + nt.nx * 70 + P)}" y2="${f(nt.y + nt.ny * 70 + P)}"><stop offset="0" stop-color="var(--rc)" stop-opacity=".75"/><stop offset="1" stop-color="var(--rc)" stop-opacity="0"/></linearGradient>`).join("")}</defs>
    <g class="rs-beams">${notches.map((nt, i) => { const p1 = nt.pts[0], p2 = nt.pts[4]; return `<path d="M${f(p1.x + P)},${f(p1.y + P)}L${f(p2.x + P)},${f(p2.y + P)}L${f(p2.x + nt.nx * 64 + (p2.x - nt.x) * 1.8 + P)},${f(p2.y + nt.ny * 64 + (p2.y - nt.y) * 1.8 + P)}L${f(p1.x + nt.nx * 64 + (p1.x - nt.x) * 1.8 + P)},${f(p1.y + nt.ny * 64 + (p1.y - nt.y) * 1.8 + P)}Z" fill="url(#${uid}b${i})"/>`; }).join("")}</g>`;
  // every piece carries the cracks (its clip shows only its own part), so cracks move with their piece
  const crackArt = `<g class="rs-crack-ink">${cracks.map(c => `<path d="${c.d}"/>`).join("")}</g><g class="rs-crack-glow">${cracks.map(c => `<path d="${c.d}"/>`).join("")}</g><g class="rs-crack-core">${cracks.filter(c => c.big).map(c => `<path d="${c.d}"/>`).join("")}</g>`;
  const glass = pts => `<polygon class="rs-edge" points="${pts.map(p => `${f(p.x + P)},${f(p.y + P)}`).join(" ")}"/>`;
  const label = { x: W / 2, y: H - 46 };
  const inside = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b2 = poly[j]; if ((a.y > pt.y) !== (b2.y > pt.y) && pt.x < (b2.x - a.x) * (pt.y - a.y) / (b2.y - a.y) + a.x) c = !c; } return c; };
  const host = pieces.find(pc => inside(label, pc.pts)) || pieces[0];
  el.style.setProperty("--lox", host.ox.toFixed(3)); el.style.setProperty("--loy", host.oy.toFixed(3)); el.style.setProperty("--lk", `${host.k.toFixed(2)}px`);
  el.insertAdjacentHTML("afterbegin", `<div class="rs-aura" aria-hidden="true"></div><div class="rs-core" aria-hidden="true" style="clip-path:${poly(outline)}"></div>` +
    pieces.map((pc, i) => `<div class="rs-plate ${pieces.length > 1 ? "piece" : ""}" aria-hidden="true" style="clip-path:${poly(pc.pts)};--ox:${pc.ox.toFixed(3)};--oy:${pc.oy.toFixed(3)};--k:${pc.k.toFixed(2)}px;--sh:${(i * 37 % 100) - 50}px">
      <svg class="rs-cracks-in" viewBox="0 0 ${W + 2 * P} ${H + 2 * P}" style="left:${-P}px;top:${-P}px;width:${W + 2 * P}px;height:${H + 2 * P}px">${crackArt}${pieces.length > 1 ? glass(pc.pts) : ""}</svg><i class="rs-sheen"></i></div>`).join(""));
  // chunks and glows as their own elements, so the GPU moves them without redrawing anything
  el.insertAdjacentHTML("beforeend", notches.map((nt, i) => {
    const xs = nt.pts.map(p => p.x), ys = nt.pts.map(p => p.y), x0 = Math.min(...xs) - 3, y0 = Math.min(...ys) - 3, w = Math.max(...xs) - x0 + 3, h = Math.max(...ys) - y0 + 3;
    return `<span class="rs-chunk" aria-hidden="true" style="left:${f(x0)}px;top:${f(y0)}px;width:${f(w)}px;height:${f(h)}px;--nx:${nt.nx};--ny:${nt.ny};--dx:${f(nt.nx * nt.drift + (rnd() - .5) * 6)}px;--dy:${f(nt.ny * nt.drift + (rnd() - .5) * 6 - 3)}px;--rot:${f(nt.rot)}deg;--d:${(3.2 + rnd() * 1.8).toFixed(2)}s;--i:${i}"><svg viewBox="0 0 ${f(w)} ${f(h)}"><polygon points="${nt.pts.map(p => `${f(p.x - x0)},${f(p.y - y0)}`).join(" ")}"/><polyline class="rim" points="${f(nt.pts[0].x - x0)},${f(nt.pts[0].y - y0)} ${f(nt.pts[4].x - x0)},${f(nt.pts[4].y - y0)}"/></svg></span>`;
  }).join("") + [...notches.map(nt => [nt.x, nt.y]), ...rays.map(r => [r.e.x, r.e.y])].map(([x, y], i) => `<span class="rs-flare" aria-hidden="true" style="left:${f(x)}px;top:${f(y)}px;--i:${i}"></span>`).join(""));
  return { notches: [...notches, ...rays.map(r => { const side = r.e.y < .5 ? "t" : r.e.y > H - .5 ? "b" : r.e.x < .5 ? "l" : "r"; const [nx, ny] = normal(side); return { x: r.e.x, y: r.e.y, nx, ny }; })], cx, cy, W, H };
}
function startRankFx(el) {
  if (!el) return;
  const tier = +el.dataset.tier;
  if (tier < 9) return;                      // below Phantom the plaque stays still
  const broken = breakBox(el);
  el.querySelector(".rs-fx")?.remove();
  if (!broken || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // sparks and smoke as a few dozen small elements the GPU animates on its own (no per-frame script)
  const power = tier - 8, W = broken.W, H = broken.H, cx = broken.cx, cy = broken.cy, br = broken.notches;
  const rn = (a, b) => a + Math.random() * (b - a), f = v => v.toFixed(1);
  const parts = [];
  for (let i = 0; i < 6 + power * 3; i++) {             // smoke rolling up off the edges and out of the breaks
    const nt = br.length && i % 3 === 0 ? br[i % br.length] : null;
    const x = nt ? nt.x : (i % 2 ? rn(10, W - 10) : (i % 4 < 2 ? 4 : W - 4)), y = nt ? nt.y : (i % 2 ? rn(0, 20) : rn(20, H * .7));
    const dx = nt ? nt.nx * rn(20, 40) : rn(-16, 16), dy = nt ? nt.ny * rn(20, 40) - rn(30, 50) : -rn(60, 100);
    parts.push(`<b class="sm" style="left:${f(x)}px;top:${f(y)}px;--dx:${f(dx)}px;--dy:${f(dy)}px;--d:${rn(2.8, 4.4).toFixed(2)}s;--del:-${rn(0, 4).toFixed(2)}s;--a:${(rn(.35, .55) + power * .06).toFixed(2)};--s:${rn(.8, 1.3).toFixed(2)}"></b>`);
  }
  for (let i = 0; i < 12 + power * 7; i++) {            // sparks round the emblem and spitting out of the breaks
    const nt = br.length && i % 4 === 0 ? br[i % br.length] : null;
    let x, y, dx, dy;
    if (nt) { x = nt.x; y = nt.y; const sp = rn(50, 110); dx = nt.nx * sp + rn(-20, 20); dy = nt.ny * sp + rn(-20, 10) - 30; }
    else { const a = rn(0, Math.PI * 2), r0 = rn(60, 108); x = cx + Math.cos(a) * r0; y = cy + Math.sin(a) * r0 * .85; dx = rn(-18, 18); dy = -rn(50, 110) * (.8 + power * .15); }
    parts.push(`<i class="em" style="left:${f(x)}px;top:${f(y)}px;--dx:${f(dx)}px;--dy:${f(dy)}px;--d:${rn(1.2, 2.6).toFixed(2)}s;--del:-${rn(0, 2.6).toFixed(2)}s;--s:${(rn(.6, 1.2) + power * .12).toFixed(2)}"></i>`);
  }
  el.insertAdjacentHTML("afterbegin", `<span class="rs-parts" aria-hidden="true">${parts.join("")}</span>`);
  // nothing animates while the plaque is off screen
  const io = new IntersectionObserver(es => { if (!el.isConnected) return io.disconnect(); el.classList.toggle("rs-off", !es.some(e => e.isIntersecting)); });
  io.observe(el);
}

// boards: real tables, the picture is one button away
const GROUPS = [["standings", "Standings"], ["records", "Records"], ["week", "This week"], ["together", "Together"], ["medals", "Medals"]];
// Five-player boards as the Discord poster: portrait cards with a numbered seal, the main number
// and a grid of stats. Cards tilt toward the mouse (see the pointer-follow at the bottom).
function boardPoster(b) {
  const live = b.rows.filter(r => !r.empty);
  if (!live.length) return "";
  return `<div class="poster" style="--cols:${b.rows.length}">${b.rows.map((r, i) => {
    const place = r.empty ? "" : i + 1, tag = r.match_id ? "a" : "div";
    const cls = `pcard ${!r.empty && i < 3 ? `p${i + 1}` : "pn"} ${r.empty ? "empty" : ""}`;
    return `<${tag} class="${cls}" ${r.match_id ? `href="${matchHref(r.match_id, r.name)}"` : ""} style="--d:${i}">
      ${!r.empty && i === 0 ? `<span class="pc-star" aria-hidden="true"></span>` : ""}
      <span class="pc-frame"><span class="pc-sun" aria-hidden="true"></span>${img(thumb(r.photo, 360, 420), r.name, "pc-photo")}
        ${place ? `<span class="pc-num">${place}</span>` : ""}
        ${r.badge ? `<img class="pc-badge" src="${esc(r.badge)}" alt="" loading="lazy" onerror="this.remove()">` : r.hero_image ? `<span class="pc-hero">${img(thumb(r.hero_image, 96, 96), "")}</span>` : ""}</span>
      <span class="pc-body">
        <span class="pc-name">${esc(r.name)}</span>
        <span class="pc-label">${esc(tx(r.label))}</span>
        <span class="pc-value ${r.text ? "text" : ""} ${r.tone || ""}">${r.grade ? seal(r.grade, r.grade_color) : ""}${r.text ? esc(tx(r.value)) : L(esc(r.value))}</span>
        ${r.pct != null && !r.empty ? `<span class="bar"><i style="width:${Math.round(100 * r.pct)}%"></i></span>` : ""}
        ${r.tiers ? `<span class="pc-rack">${ribbonRack(Object.fromEntries(r.tiers.map(x => [x.tier, x.have])), r.tiers.reduce((a, x) => a + x.of, 0))}</span>` : ""}
        ${(r.chips || []).length ? `<dl class="pc-stats">${r.chips.map(([l, v]) => `<div><dt>${esc(tx(l))}</dt><dd>${L(esc(tx(String(v))))}</dd></div>`).join("")}</dl>` : ""}
        ${r.foot ? `<span class="pc-foot">${esc(tx(r.foot))}</span>` : ""}
      </span>
    </${tag}>`; }).join("")}</div>`;
}
function boardRows(b) {
  if (b.kind === "moments") return b.rows.length ? `<div class="awards">${b.rows.map(a => awardCard(a)).join("")}</div>` : "";
  if (b.kind === "pairs") return b.rows.length ? `<div class="lbd">${b.rows.map((r, i) => `<div class="pair ${i < 3 ? "p" + (i + 1) : ""}">
      <span class="lb-place">${i + 1}</span>
      <span class="faces">${r.people.map(x => img(thumb(x.image, 88, 88), x.hero || x.name)).join("")}</span>
      <div class="info" style="min-width:0"><b>${esc(r.people.map(x => x.hero ? `${x.name} (${x.hero})` : x.name).join(" · "))}</b><span>${L(`${r.wins}–${r.losses}`)}${r.note ? ` · ${esc(tx(r.note))}` : ""}</span><div class="bar"><i style="width:${r.win_rate}%"></i></div></div>
      <div class="pct">${L(r.win_rate + "%")}<small>${esc(t("win rate"))}</small></div></div>`).join("")}</div>` : "";
  const live = b.rows.filter(r => !r.empty);
  if (!live.length) return "";
  if (b.rows.length <= 6) return boardPoster(b);
  return `<div class="lbd">${b.rows.map((r, i) => {
    const place = r.empty ? "–" : i + 1;
    const tag = r.match_id ? "a" : "div";
    return `<${tag} class="lb-row ${!r.empty && i < 3 ? `p${i + 1}` : ""} ${!r.empty && i === 0 ? "top" : ""} ${r.empty ? "empty" : ""}" ${r.match_id ? `href="${matchHref(r.match_id, r.name)}"` : ""}>
      <span class="lb-place">${place}</span>
      <span class="lb-face">${img(thumb(r.photo, 112, 112), r.name)}${r.hero_image ? img(thumb(r.hero_image, 52, 52), "", "hero") : ""}</span>
      <span class="lb-who"><b>${esc(r.name)}</b>${r.foot ? `<span>${esc(tx(r.foot))}</span>` : ""}</span>
      <span class="lb-chips">${r.tiers ? `<span class="tiers-mini">${r.tiers.map(x => `<span><span class="dot" style="background:${TIER_COLOR[x.tier]}"></span>${L(`${x.have}/${x.of}`)}</span>`).join("")}</span>` : ""}${(r.chips || []).map(([l, v]) => `<span class="chip">${esc(tx(l))} <b>${L(esc(tx(String(v))))}</b></span>`).join("")}</span>
      <span class="lb-value"><small>${esc(tx(r.label))}</small><b class="${r.text ? "text" : ""} ${r.tone || ""}">${r.badge ? `<img src="${esc(r.badge)}" alt="" loading="lazy" onerror="this.remove()">` : ""}${r.grade ? seal(r.grade, r.grade_color) : ""}${r.text ? esc(tx(r.value)) : L(esc(r.value))}</b>${r.pct != null && !r.empty ? `<div class="bar"><i style="width:${Math.round(100 * r.pct)}%"></i></div>` : ""}</span>
    </${tag}>`; }).join("")}</div>`;
}
// ---------- together: lineups, duos and hero pairs, filtered any way ----------
// The worker sends every game two or more of the squad played on the same team; everything here
// (who, mode, time, size, minimum games, sort) is worked out in the browser.
const TG = { view: null, mode: "normal", period: 0, who: [], size: 0, min: 3, sort: "proven", hero: "", shown: 20 };
const TG_PERIODS = [[0, "All time"], [90, "90 days"], [30, "30 days"], [7, "7 days"]];
const TG_MODES = [["normal", "Ranked + unranked"], ["ranked", "Ranked"], ["unranked", "Unranked"], ["all", "Every mode"]];
const TG_SORTS = [["proven", "Best, with enough games"], ["rate", "Win rate"], ["games", "Most games"], ["wins", "Most wins"], ["recent", "Played most recently"]];
// Wilson lower bound: a 9–1 record beats 2–0, the way it should
const wilson = (w, n) => { if (!n) return 0; const z = 1.64, p = w / n; return (p + z * z / (2 * n) - z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / (1 + z * z / n); };
function tgGames(d) {
  const since = TG.period ? Date.now() / 1000 - TG.period * 86400 : 0;
  return d.games.filter(g => g[0] >= since && (TG.mode === "all" || (TG.mode === "normal" ? g[1] <= 1 : TG.mode === "ranked" ? g[1] === 1 : g[1] === 0)));
}
const combos = (arr, k, start = 0, pick = [], out = []) => { if (pick.length === k) { out.push(pick.slice()); return out; } for (let i = start; i < arr.length; i++) { pick.push(arr[i]); combos(arr, k, i + 1, pick, out); pick.pop(); } return out; };
function tgRows(d, view) {
  const map = new Map(), add = (key, base, g) => { let r = map.get(key); if (!r) map.set(key, r = { ...base, n: 0, w: 0, last: 0 }); r.n++; r.w += g[2]; r.last = Math.max(r.last, g[0]); };
  for (const g of tgGames(d)) {
    const who = g[3], heroes = g[4];
    if (view === "lineups") {
      if (who.length < 3) continue;
      for (let k = 3; k <= who.length; k++) for (const c of combos(who.map((_, j) => j), k)) {
        const ids = c.map(j => who[j]);
        if (TG.size && ids.length !== TG.size) continue;
        add(ids.join(","), { ids }, g);
      }
    } else for (const [a, b] of combos(who.map((_, j) => j), 2)) {
      const ids = [who[a], who[b]];
      if (view === "duos") add(ids.join(","), { ids }, g);
      else add(`${ids[0]}:${heroes[a]},${ids[1]}:${heroes[b]}`, { ids, heroes: [heroes[a], heroes[b]] }, g);
    }
  }
  const q = TG.hero.trim().toLowerCase();
  let rows = [...map.values()].filter(r => r.n >= TG.min && TG.who.every(i => r.ids.includes(i))
    && (!q || view !== "pairs" || r.heroes.some(h => (d.heroes[h]?.[0] || "").toLowerCase().includes(q))));
  for (const r of rows) { r.rate = r.w / r.n; r.score = wilson(r.w, r.n); }
  const by = { proven: (a, b) => b.score - a.score, rate: (a, b) => b.rate - a.rate || b.n - a.n, games: (a, b) => b.n - a.n || b.rate - a.rate, wins: (a, b) => b.w - a.w || b.rate - a.rate, recent: (a, b) => b.last - a.last };
  return rows.sort(by[TG.sort] || by.proven);
}
const tgRate = r => Math.round(100 * r.rate);
const tgTone = rate => rate >= .55 ? "good" : rate <= .45 ? "bad" : "even";
function tgRow(d, r, i, view) {
  const people = r.ids.map((id, j) => ({ name: d.squad[id].name, photo: d.squad[id].photo, hero: r.heroes ? d.heroes[r.heroes[j]] : null }));
  const faces = view === "pairs"
    ? people.map(p => `<span class="tg-hero">${img(thumb(p.hero?.[1], 96, 96), p.hero?.[0] || "")}<em>${img(thumb(p.photo, 40, 40), p.name)}</em></span>`).join("")
    : people.map(p => img(thumb(p.photo, 88, 88), p.name)).join("");
  const title = view === "pairs" ? people.map(p => `<span>${esc(p.name)} <i>${esc(t("on"))}</i> ${esc(p.hero?.[0] || "?")}</span>`).join(`<span class="amp">&amp;</span>`) : people.map(p => esc(p.name)).join(" · ");
  return `<div class="tg-row ${i < 3 ? "p" + (i + 1) : ""}">
    <span class="lb-place">${i + 1}</span>
    <span class="tg-faces ${view}">${faces}</span>
    <div class="tg-info"><b>${title}</b>
      <span>${L(`${r.w}–${r.n - r.w}`)} · ${esc(t(r.n === 1 ? "{n} game" : "{n} games", { n: r.n }))}${view === "lineups" ? ` · ${esc(t("{n}-stack", { n: r.ids.length }))}` : ""} · ${esc(t("last {when}", { when: ago(r.last) }))}</span>
      <div class="tg-bar ${tgTone(r.rate)}"><i style="width:${(100 * r.rate).toFixed(1)}%"></i><s></s></div></div>
    <div class="pct ${tgTone(r.rate)}">${L(tgRate(r) + "%")}<small>${esc(t("win rate"))}</small></div></div>`;
}
// who wins with whom: every duo in one grid
function tgMatrix(d) {
  const N = d.squad.length, cell = Array.from({ length: N }, () => Array.from({ length: N }, () => ({ n: 0, w: 0 })));
  for (const g of tgGames(d)) for (const [a, b] of combos(g[3], 2)) { for (const [x, y] of [[a, b], [b, a]]) { cell[x][y].n++; cell[x][y].w += g[2]; } }
  const head = d.squad.map((p, i) => `<th scope="col">${img(thumb(p.photo, 56, 56), p.name)}<span>${esc(p.name)}</span></th>`).join("");
  return `<div class="tg-matrix-wrap"><table class="tg-matrix"><thead><tr><th></th>${head}</tr></thead><tbody>${d.squad.map((p, i) => `<tr><th scope="row">${img(thumb(p.photo, 56, 56), p.name)}<span>${esc(p.name)}</span></th>${d.squad.map((q, j) => {
    if (i === j) return `<td class="self"></td>`;
    const c = cell[i][j];
    if (!c.n) return `<td class="none">—</td>`;
    const rate = c.w / c.n;
    return `<td><button type="button" class="${tgTone(rate)}" data-duo="${i},${j}" style="--a:${Math.min(1, Math.abs(rate - .5) * 4).toFixed(2)}" ${tip(`<b>${esc(p.name)} + ${esc(q.name)}</b><br>${c.w}–${c.n - c.w} · ${Math.round(100 * rate)}%<br>${esc(t("Click for their best hero pairs"))}`)}><b>${Math.round(100 * rate)}%</b><small>${c.n}</small></button></td>`;
  }).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function togetherView(d, startView) {
  if (!TG.view) TG.view = startView;
  const view = TG.view, rows = tgRows(d, view), list = rows.slice(0, TG.shown);
  const seg = (name, opts, cur) => `<div class="seg tg-seg" role="group">${opts.map(([v, l]) => `<button type="button" data-tg="${name}" data-v="${v}" aria-pressed="${String(cur) === String(v)}">${esc(t(l))}</button>`).join("")}</div>`;
  const people = `<div class="tg-who" role="group" aria-label="${esc(t("Must include"))}">${d.squad.map((p, i) => `<button type="button" data-tg="who" data-v="${i}" aria-pressed="${TG.who.includes(i)}">${img(thumb(p.photo, 56, 56), p.name)}<span>${esc(p.name)}</span></button>`).join("")}</div>`;
  const total = tgGames(d).length;
  return `<div class="tg">
    <div class="tg-tabs" role="tablist">${[["lineups", "Lineups of 3+"], ["duos", "Duos"], ["pairs", "Hero pairs"]].map(([v, l]) => `<button type="button" role="tab" data-tg="view" data-v="${v}" aria-selected="${view === v}">${esc(t(l))}</button>`).join("")}</div>
    <div class="tg-filters">
      <label class="tg-f"><span>${esc(t("With"))}</span>${people}</label>
      <label class="tg-f"><span>${esc(t("Games"))}</span>${seg("mode", TG_MODES, TG.mode)}</label>
      <label class="tg-f"><span>${esc(t("When"))}</span>${seg("period", TG_PERIODS, TG.period)}</label>
      <label class="tg-f"><span>${esc(t("At least"))}</span>${seg("min", [[1, "1 game"], [3, "3"], [10, "10"], [25, "25"]], TG.min)}</label>
      ${view === "lineups" ? `<label class="tg-f"><span>${esc(t("Size"))}</span>${seg("size", [[0, "Any"], [3, "3"], [4, "4"], [5, "5"]], TG.size)}</label>` : ""}
      ${view === "pairs" ? `<label class="tg-f"><span>${esc(t("Hero"))}</span><input class="tg-q" type="search" placeholder="${esc(t("Any hero"))}" value="${esc(TG.hero)}" data-tg="hero"></label>` : ""}
      <label class="tg-f"><span>${esc(t("Sort"))}</span><select data-tg="sort">${TG_SORTS.map(([v, l]) => `<option value="${v}" ${TG.sort === v ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select></label>
    </div>
    ${view === "duos" ? `<h3 class="tg-h">${esc(t("Who wins with whom"))}</h3>${tgMatrix(d)}<h3 class="tg-h">${esc(t("Every duo"))}</h3>` : ""}
    <p class="tg-count">${esc(t("{n} results from {g} games together", { n: rows.length, g: total }))}${TG.sort === "proven" ? ` · ${esc(t("“Best” weighs win rate by how many games back it up"))}` : ""}</p>
    <div class="lbd">${list.map((r, i) => tgRow(d, r, i, view)).join("") || `<div class="note">${esc(t("Nothing matches these filters. Try fewer games or a longer time."))}</div>`}</div>
    ${rows.length > TG.shown ? `<button class="btn tg-more" type="button" data-tg="more">${esc(t("Show {n} more", { n: Math.min(20, rows.length - TG.shown) }))}</button>` : ""}
  </div>`;
}
function wireTogether(box, d, startView) {
  const draw = () => { const y = scrollY; box.innerHTML = togetherView(d, startView); scrollTo(0, y); };
  box.addEventListener("click", e => {
    const duo = e.target.closest("[data-duo]");
    if (duo) { TG.view = "pairs"; TG.who = duo.dataset.duo.split(",").map(Number); TG.shown = 20; draw(); box.scrollIntoView({ block: "start", behavior: "smooth" }); return; }
    const b = e.target.closest("button[data-tg]"); if (!b) return;
    const k = b.dataset.tg, v = b.dataset.v;
    if (k === "more") TG.shown += 20;
    else if (k === "who") { const i = Number(v); TG.who = TG.who.includes(i) ? TG.who.filter(x => x !== i) : [...TG.who, i]; TG.shown = 20; }
    else if (k === "view") { TG.view = v; TG.shown = 20; }
    else { TG[k] = k === "mode" ? v : Number(v); TG.shown = 20; }
    draw();
  });
  box.addEventListener("change", e => { if (e.target.matches("select[data-tg]")) { TG.sort = e.target.value; TG.shown = 20; draw(); } });
  let qt; box.addEventListener("input", e => { if (!e.target.matches("input[data-tg]")) return; clearTimeout(qt); qt = setTimeout(() => { TG.hero = e.target.value; TG.shown = 20; draw(); const q = box.querySelector(".tg-q"); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }, 220); });
}

// under a board, the medals or a week: the games that aren't counted in it, and why. `into()` finds the place once the answer is here
async function offNote(into, from = 0, to = 1e12) {
  if (!Object.keys(SITE.off || {}).length) return; const d = await api("type=off_games", 60000).catch(() => null), box = into(), L = (d?.games || []).filter(g => !g.start || (g.start >= from && g.start < to));
  box?.querySelector(":scope>.off-note")?.remove(); if (!box || !L.length) return; const how = g => { const s = new Set(g.rows.filter(r => !r.ns).map(r => r.won)); return t(!s.size ? "Not scored" : s.size > 1 ? "Squad vs squad" : s.has(true) ? "Win" : "Loss"); };
  box.insertAdjacentHTML("beforeend", `<details class="off-note"><summary>${esc(t(L.length === 1 ? "One game doesn't count here" : "{n} games don't count here", { n: L.length }))}</summary><ul>${L.map(g => `<li><a href="${matchHref(g.match_id, g.rows[0]?.name)}"><span class="off-f">${g.rows.map(r => face(r.name, 56)).join("")}</span><span><b>${esc(and(g.rows.map(r => r.name)) || t("Match {id}", { id: g.match_id }))}</b><small>${esc([g.start && day(g.start), g.rows.length && how(g)].filter(Boolean).join(" · "))}</small></span>${g.why ? `<i data-own="off">${esc(g.why)}</i>` : ""}</a></li>`).join("")}</ul></details>`);
}
async function viewBoards(soft, key) {
  const mine = token;
  const bookOn = key === "book";
  const intro = `<div class="head"><div><h1>${esc(t("Boards"))}</h1><p class="lede">${esc(t("The squad's leaderboards, with the numbers behind the bot's pictures."))}</p></div></div>`;
  const panel = $("#board-panel");
  if (soft && panel) panel.style.opacity = ".55";
  else waitWith(intro + `<div class="boards"><div></div><div id="board-panel">${skeleton(5, 80)}</div></div>`);
  const [, b] = await Promise.all([siteData(), api(`type=site_board&board=${encodeURIComponent(bookOn ? "kill_record" : key || "squad")}`, 60000)]);
  if (mine !== token) return;
  const bs = b.boards.some(x => x.key === "book") ? b.boards : (() => { const i = b.boards.findIndex(x => x.group === "records"); return [...b.boards.slice(0, i), { key: "book", group: "records" }, ...b.boards.slice(i)]; })(), at = bookOn ? "book" : b.key;
  const [title, sub] = boardText(at);
  const cg = (bs.find(x => x.key === at) || {}).group || "standings", link = (x, on, cls = "") => `<a href="/boards/${x.key}" ${cls} ${on ? 'aria-current="page"' : ""}>${esc(boardText(x.key)[0])}</a>`;
  const list = `<nav class="bmenu" aria-label="${esc(t("Boards"))}">
    <div class="bm-groups">${GROUPS.map(([g, gl]) => { const first = bs.find(x => x.group === g); return first ? `<a href="/boards/${first.key}" ${g === cg ? 'aria-current="true"' : ""}>${esc(t(gl))}</a>` : ""; }).join("")}</div>
    ${bs.filter(x => x.group === cg).length > 1 ? `<div class="bm-items">${bs.filter(x => x.group === cg).map(x => link(x, x.key === at)).join("")}</div>` : ""}</nav>`;
  const tgStart = b.key === "synergy" ? "pairs" : "lineups";
  if (b.together) TG.view = tgStart;
  const body = b.together?.games?.length ? `<div id="tg-box">${togetherView(b.together, tgStart)}</div>` : boardRows(b) || `<div class="note">${esc(t("No numbers for this board yet. They fill in as games are played."))}</div>`;
  const content = `<div id="board-panel"><div class="head" style="margin-bottom:16px"><div><h2 style="margin:0">${esc(title)}</h2><p class="lede" style="margin-top:4px">${esc(sub)}</p></div>
      <span class="dc-row"><button class="btn" type="button" data-pic="${esc(b.picture)}" data-cap="${esc(title)}" data-full="${esc(b.picture)}">${esc(t("Picture for Discord"))}</button>${dcBtn("board", { board: b.key })}</span></div>${body}</div>`;
  if (soft && $("#board-panel") && $(".bmenu")) {
    $(".bmenu").outerHTML = list;
    $("#board-panel").outerHTML = content;
  } else view.innerHTML = intro + `<div class="boards">${list}${content}</div>`;
  if (bookOn) { const pn = $("#board-panel"); pn.innerHTML = `<div class="head" style="margin-bottom:16px"><div><h2 style="margin:0">${esc(title)}</h2><p class="lede" style="margin-top:4px">${esc(sub)}</p></div><span class="dc-row"><button class="btn" type="button" data-pic="/?type=records_image" data-cap="${esc(title)}">${esc(t("Picture for Discord"))}</button>${dcBtn("records")}</span></div><div id="rb">${skeleton(4, 130)}</div>`; offNote(() => mine === token && $("#board-panel")); return viewRecordBook($("#rb")); }
  if (!["rank", "peak", "movement"].includes(at)) offNote(() => mine === token && $("#board-panel"));   // rank comes from Valve: every game is in it
  if (b.together?.games?.length) wireTogether($("#tg-box"), b.together, tgStart);
}

// ---------- memories: the squad's clips and pictures ----------
// Kept in R2 by the worker. The five post, signed in with Discord; only teacup can delete.
["ffx-mem-key", "ffx-mem-admin", "ffx-mem-by"].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });   // the old shared passwords: Discord sign-in replaced them
const store = { get: k => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }, set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} } };
// when this device last had the site open (the home page's "since you were last here", see homeSince)
const SEEN_KEY = "ffx-seen", SINCE_KEY = "ffx-since";
(() => {
  const now = Math.floor(Date.now() / 1000), seen = Number(store.get(SEEN_KEY)) || 0;
  if (seen && now - seen > 2 * 3600) store.set(SINCE_KEY, String(seen));
  const mark = () => store.set(SEEN_KEY, String(Math.floor(Date.now() / 1000)));
  mark(); addEventListener("pagehide", mark);
  document.addEventListener("visibilitychange", () => {
    const s0 = Number(store.get(SEEN_KEY)) || 0, t1 = Math.floor(Date.now() / 1000);
    // a tab left open and opened again later is a new visit too
    if (!document.hidden && s0 && t1 - s0 > 2 * 3600) { store.set(SINCE_KEY, String(s0)); mark(); if (location.pathname === "/") siteData(true).then(() => viewHome(true)).catch(() => {}); }
    else mark();
  });
})();
const memFile = (id, poster, v) => `/?type=memory_file&id=${encodeURIComponent(id)}${poster ? "&part=poster" : ""}${v ? `&v=${v}` : ""}`;
const memSrc = p => p.local || memFile(p.id), memCoverSrc = p => p.local_cover || (p.poster ? memFile(p.id, true, p.cover_v) : p.kind === "image" ? memSrc(p) : "");
// a cover that came out black (a file this small has nothing on it): show the clip itself, stopped halfway
const memPic = p => p.kind === "video" && p.poster && !p.local && (p.poster_size || 9e9) < 8000 ? `<video src="${esc(memSrc(p))}#t=${((p.secs || 8) * .5).toFixed(1)}" muted playsinline preload="metadata" tabindex="-1" aria-hidden="true" data-still></video>` : `<img src="${esc(memCoverSrc(p))}" alt="" loading="lazy" decoding="async">`;
// …and once that moment is there it becomes a picture: a film costs far more to show than a photo, even one that stands still
for (const k of ["loadeddata", "seeked"]) document.addEventListener(k, e => {
  const v = e.target; if (!v.dataset || v.dataset.still !== "" || v.seeking || v.readyState < 2 || !v.videoWidth || Math.abs(v.currentTime - (/#t=([\d.]+)/.exec(v.src)?.[1] || 0)) > 1.5) return;
  try { v.dataset.still = "1"; const c = document.createElement("canvas"), q = Math.min(1, 960 / v.videoWidth); c.width = v.videoWidth * q; c.height = v.videoHeight * q; c.getContext("2d").drawImage(v, 0, 0, c.width, c.height); c.toBlob(b => { if (!b) return; const i = new Image(); i.alt = ""; i.className = v.className; i.onload = () => v.isConnected && v.replaceWith(i); i.src = URL.createObjectURL(b); }, "image/jpeg", .85); } catch (x) {}
}, true);
const FLAKE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9.5 3.5L12 6l2.5-2.5M9.5 20.5L12 18l2.5 2.5M3.4 10.6l3.4-.9-.9-3.4M20.6 13.4l-3.4.9.9 3.4M3.4 13.4l3.4.9-.9 3.4M20.6 10.6l-3.4-.9.9-3.4"/></svg>`;
// how the gallery is sorted and filtered; the order is remembered on this device
const MEM_SORTS = [["added", "Recently added"], ["new", "Newest first"], ["old", "Oldest first"], ["long", "Longest clips"], ["title", "Title, A to Z"], ["mix", "Shuffle"]];
const MEMV = { sort: store.get("ffx-mem-sort") || "added", kind: "all", who: [], every: true, mix: {} };
function memList(posts) {
  const at = p => p.when || p.at, by = { added: (a, b) => b.at - a.at, new: (a, b) => at(b) - at(a) || b.at - a.at, old: (a, b) => at(a) - at(b) || a.at - b.at,
    long: (a, b) => (b.secs || 0) - (a.secs || 0) || b.at - a.at, title: (a, b) => String(a.title || "~").localeCompare(String(b.title || "~"), undefined, { numeric: true, sensitivity: "base" }), mix: (a, b) => MEMV.mix[a.id] - MEMV.mix[b.id] };
  if (MEMV.sort === "mix") for (const p of posts) MEMV.mix[p.id] ??= Math.random();
  return posts.filter(p => (MEMV.kind === "all" || (MEMV.kind === "event" ? !!p.event : p.kind === MEMV.kind)) && (!MEMV.who.length || MEMV.who[MEMV.every ? "every" : "some"](nm => (p.with || []).includes(nm)))).sort(by[MEMV.sort] || by.added);
}
function memBar(d, m, shown) {
  const c = k => k === "all" ? m.posts.length : k === "event" ? m.posts.filter(p => p.event).length : m.posts.filter(p => p.kind === k).length;
  const kinds = [["all", "All"], ["video", "Clips"], ["image", "Pictures"], ["event", "Winter event"]].filter(([k]) => k === "all" || c(k) || (k === "event" && m.event?.open));
  return `<div class="mem-bar2">
    <div class="mem-kinds" role="group" aria-label="${esc(t("Show"))}">${kinds.map(([k, l]) => `<button type="button" data-mk="${k}" aria-pressed="${MEMV.kind === k}">${k === "event" ? FLAKE : ""}${esc(t(l))} <small>${c(k)}</small></button>`).join("")}</div>
    <div class="who-pick mem-who" role="group" aria-label="${esc(t("Who's in it"))}">${d.players.map(p => `<button type="button" data-mw="${esc(p.name)}" aria-pressed="${MEMV.who.includes(p.name)}" title="${esc(p.name)}">${img(thumb(p.photo, 56, 56), p.name)}<span>${esc(p.name)}</span></button>`).join("")}${MEMV.who.length > 1 ? `<button type="button" class="mem-any" data-many aria-pressed="false">${esc(t(MEMV.every ? "All of them in it" : "Any of them in it"))}</button>` : ""}${MEMV.who.length ? `<button type="button" class="mem-any" data-mclear>${esc(t("Clear"))}</button>` : ""}</div>
    <label class="mem-sort"><span>${esc(t("Sort"))}</span><select id="mem-sort">${MEM_SORTS.map(([v, l]) => `<option value="${v}" ${MEMV.sort === v ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select></label></div>`;
}
const mb = b => t("{n} MB", { n: (b / 1048576).toFixed(b < 10485760 ? 1 : 0) });
const clock = s => s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "";
let memState = { list: null, open: false, admin: false };
// after coming back from Discord: say how it went once, then tidy the address
(() => {
  const q = new URLSearchParams(location.search), r = q.get("signin"); if (!r) return;
  const msg = { ok: "Signed in with Discord.", failed: "Discord sign-in didn't finish. Try again.", notsquad: "That Discord account isn't one of the squad's five. You can still come in as a guest.", off: "Discord sign-in isn't set up yet." }[r];
  q.delete("signin"); history.replaceState(history.state, "", location.pathname + (q.toString() ? `?${q}` : ""));
  if (msg) setTimeout(() => toast(t(msg)), 300);
})();
function toast(text) { document.querySelectorAll(".toast").forEach(e => e.remove()); const el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); el.textContent = text; document.body.appendChild(el); setTimeout(() => el.classList.add("out"), 3200); setTimeout(() => el.remove(), 3800); }
// ---------- Post to Discord: the bot posts this page's picture in the squad's channel ----------
// Signed-in squad members only (checked by the worker). One tap, no copying links.
const DC_ICON = `<svg class="dc-ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20.3 4.4A19.7 19.7 0 0 0 15.4 3l-.6 1.3a18.3 18.3 0 0 0-5.5 0L8.7 3a19.6 19.6 0 0 0-4.9 1.5C.7 9.1-.2 13.6.3 18a19.8 19.8 0 0 0 6 3l1.3-2a12.8 12.8 0 0 1-2-1l.5-.4a14.1 14.1 0 0 0 12 0l.5.4c-.6.4-1.3.7-2 1l1.3 2a19.7 19.7 0 0 0 6-3c.5-5.1-.8-9.6-3.6-13.6ZM8.1 15.3c-1.2 0-2.1-1.1-2.1-2.4s.9-2.4 2.1-2.4 2.2 1.1 2.1 2.4c0 1.3-.9 2.4-2.1 2.4Zm7.8 0c-1.2 0-2.1-1.1-2.1-2.4s.9-2.4 2.1-2.4 2.2 1.1 2.1 2.4c0 1.3-.9 2.4-2.1 2.4Z"/></svg>`;
// (only there while teacup lets the five post from the site: the office, Discord)
const dcBtn = (card, params = {}, label = "Post to Discord", cls = "") => !SITE.dc ? "" : `<button type="button" class="btn dc-btn ${cls}" data-share="${esc(JSON.stringify({ card, ...Object.fromEntries(Object.entries(params).filter(([, v]) => v != null && v !== "")) }))}">${DC_ICON}<span>${esc(t(label))}</span></button>`;
async function dcShare(btn) {
  if (btn.disabled) return;
  await authReady;
  if (!AUTH.user && !await needSquad(t("Posting in our channel is for the five of us."))) return; if (!mayI("discord")) return toast(notYours());
  const label = btn.querySelector("span"), old = label.textContent;
  btn.disabled = true; btn.classList.add("busy"); label.textContent = t("Posting…");
  try {
    const r = await fetch("/?type=discord_post", { method: "POST", headers: { "Content-Type": "application/json" }, body: btn.dataset.share });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || noAnswer(r));
    btn.classList.add("done"); play("ok"); label.textContent = t("Posted"); toast(t("It's in the channel: {x}", { x: j.title || "" }));
  } catch (e) { label.textContent = old; btn.classList.remove("busy"); btn.disabled = false; play("error"); toast(e.message); return; }
  setTimeout(() => { btn.classList.remove("busy", "done"); label.textContent = old; btn.disabled = false; }, 15000);
}
document.addEventListener("click", e => { const b = e.target.closest("[data-share]"); if (b) { e.preventDefault(); dcShare(b); } });
async function memPost(q, body, headers) {
  const res = await fetch(`/?${q}`, { method: "POST", headers, body });
  let j = {}; try { j = await res.json(); } catch (e) {}
  if (!res.ok || j.error) throw new Error(t(j.error || noAnswer(res)));
  return j;
}
// a still frame (videos) or a small copy (pictures) for the gallery grid, as a JPEG
function memCover(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file), done = v => { URL.revokeObjectURL(url); resolve(v); };
    const draw = (src, w, h, extra) => {
      const scale = Math.min(1, 960 / Math.max(w, h)), c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
      try { c.getContext("2d").drawImage(src, 0, 0, c.width, c.height); c.toBlob(b => done(b ? { blob: b, w, h, ...extra } : { w, h, ...extra }), "image/jpeg", .82); }
      catch (e) { done({ w, h, ...extra }); }
    };
    setTimeout(() => done(null), 15000);
    if (file.type.startsWith("image/")) {
      const im = new Image(); im.onload = () => draw(im, im.naturalWidth, im.naturalHeight, {}); im.onerror = () => done(null); im.src = url; return;
    }
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    // a moment with something on it: clips often fade in, or start on a loading screen
    const at = [], bright = () => { try { const c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true }); c.width = 32; c.height = 18; g.drawImage(v, 0, 0, 32, 18); const d = g.getImageData(0, 0, 32, 18).data; let q = 0; for (let i = 0; i < d.length; i += 4) q += d[i] * .3 + d[i + 1] * .6 + d[i + 2] * .1; return q / (d.length / 4); } catch (e) { return 99; } };
    let tries = 0, best = [-1, 0]; const next = () => { v.currentTime = at[tries++]; };
    v.onloadedmetadata = () => { at.push(Math.min(Math.max(.1, v.duration * .3), 4), v.duration * .5, v.duration * .7, v.duration * .2, v.duration * .9); next(); };
    v.onseeked = () => { const b = bright(); if (b > best[0]) best = [b, v.currentTime]; if (b < 18 && tries < at.length) return next(); if (b < 18 && best[1] !== v.currentTime && tries === at.length) { tries++; v.currentTime = best[1]; return; } draw(v, v.videoWidth, v.videoHeight, { secs: v.duration }); };
    v.onerror = () => done(null);
    v.src = url;
  });
}
function memUpload(file, meta, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/?type=memory_upload");
    x.setRequestHeader("Content-Type", file.type);
    x.setRequestHeader("X-Memory-Meta", encodeURIComponent(JSON.stringify(meta)));
    x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} x.status < 300 && !j.error ? resolve(j) : reject(new Error(j.error ? t(j.error) : noAnswer(x))); };
    x.onerror = () => reject(new Error(t("The upload stopped. Check your connection and try again.")));
    x.send(file);
  });
}

function memCard(p, i) {
  const tilt = [-1.6, 1.1, -0.6, 1.8, -1.2, 0.7][i % 6];
  const cover = memCoverSrc(p);
  const faces = p.with || [];
  return `<article class="mem ${p.kind} ${p.event ? "ev" : ""}" style="--tilt:${tilt}deg">${p.event ? `<span class="mem-ev" title="${esc(t("Winter event 2026"))}">${FLAKE}</span>` : ""}
    <button class="mem-shot" type="button" data-mem="${esc(p.id)}" ${p.title ? "data-own" : ""} aria-label="${esc(p.title || t(p.kind === "video" ? "Play clip" : "Open picture"))}">
      ${cover ? memPic(p) : `<span class="mem-none">${esc(t(p.kind === "video" ? "Clip" : "Picture"))}</span>`}
      ${p.kind === "video" ? `<span class="mem-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg></span>${p.secs ? `<span class="mem-len">${L(clock(p.secs))}</span>` : ""}` : ""}
    </button>
    <div class="mem-cap">
      <b ${p.title ? `data-own="mem:${esc(p.id)}"` : ""}>${esc(p.title || t(p.kind === "video" ? "Untitled clip" : "Untitled picture"))}</b>
      <span class="mem-meta">${faces.length ? `<span class="mem-faces">${faces.map(nm => img(thumb(photoOf(nm), 56, 56), nm)).join("")}</span>` : ""}<span>${esc(faces.join(", "))}${faces.length ? " · " : ""}${esc(day(p.when || p.at))}</span></span>
      ${p.by ? `<span class="mem-by">${esc(t("Posted by {name}", { name: p.by }))}</span>` : ""}
      ${p.match_id ? `<a class="mem-game" href="${matchHref(p.match_id)}">${esc(t("Open the game"))}</a>` : ""}
    </div>
    ${memState.admin ? `<button class="mem-del" type="button" data-del="${esc(p.id)}">${esc(t("Delete"))}</button>` : ""}
  </article>`;
}
// the squad's recent games as choices: "11 Dec · Win · teacup Drifter, zes Vyper"
function memGameOptions(d, cur) {
  const games = (d.games || []).slice(0, 25);
  const label = g => `${day(g.start)} · ${t(g.result === "win" ? "Win" : g.result === "loss" ? "Loss" : g.result === "not_scored" ? "Not scored" : "Split")} · ${g.rows.map(r => `${r.name} ${r.hero}`).join(", ")}`;
  return `<option value="">${esc(t("Not from a game"))}</option>` + games.map(g => `<option value="${esc(g.match_id)}" ${g.match_id === cur ? "selected" : ""}>${esc(label(g))}</option>`).join("")
    + (cur && !games.some(g => g.match_id === cur) ? `<option value="${esc(cur)}" selected>${esc(t("Game {id}", { id: cur }))}</option>` : "");
}
function memForm(d, m) {
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  return `<form class="mem-form" id="mem-form" novalidate>
    <label class="mem-drop" id="mem-drop"><input type="file" id="mem-file" accept="video/mp4,video/webm,video/quicktime,image/jpeg,image/png,image/webp,image/gif">
      <span class="mem-drop-in" id="mem-pick"><b>${esc(t("Choose a clip or picture"))}</b><span>${esc(t("or drop it here · MP4, WebM, MOV, JPG, PNG, WebP or GIF · up to {n}", { n: "95 MB" }))}</span></span></label>
    <div class="mem-fields">
      <label class="fld wide"><span>${esc(t("Title"))}</span><input id="mem-title" maxlength="90" placeholder="${esc(t("What happened?"))}"></label>
      <label class="fld"><span>${esc(t("Date"))}</span><input id="mem-when" type="date" value="${today}" max="${today}"></label>
      ${m.event?.open ? `<label class="mem-evbox wide"><input type="checkbox" id="mem-event"><i>${FLAKE}</i><span><b>${esc(t("Winter event memory"))}</b><small>${esc(t("Gets the snowflake stamp. This box closes when the event ends on {d}.", { d: eventEnds() }))}</small></span></label>` : ""}
      <label class="fld wide"><span>${esc(t("From which game? (optional)"))}</span><select id="mem-match">${memGameOptions(d, "")}</select></label>
      <div class="fld"><span>${esc(t("Posting as"))}</span><span class="mem-saved">${face(me(), 56)}<b>${esc(me())}</b></span></div>
      <div class="fld wide"><span>${esc(t("Who's in it"))}</span><div class="who-pick" id="mem-with">${d.players.map(p => `<button type="button" aria-pressed="false" data-who="${esc(p.name)}">${img(thumb(p.photo, 56, 56), p.name)}${esc(p.name)}</button>`).join("")}</div></div>
    </div>
    <div class="mem-go"><button class="btn solid" type="submit" id="mem-send">${esc(t("Post it"))}</button><span class="mem-progress" id="mem-progress" hidden><i></i></span><span class="mem-msg" id="mem-msg" role="status"></span></div>
  </form>`;
}
async function viewMemories(soft, one = "") {   // /memories/<id>: the page, with that one open
  const mine = token;
  const intro = `<div class="head"><div><h1>${esc(t("Memories"))}</h1><p class="lede">${esc(t("The squad's clips and screenshots: the plays, the throws and the nights worth keeping."))}</p></div>`;
  if (!soft) waitWith(intro + `</div>` + skeleton(3, 160));
  const [d, m] = await Promise.all([siteData(), api("type=memories", 15000)]);
  await authReady;
  if (mine !== token) return;
  memState.admin = mayI("mem_del") && m.can?.delete;
  const used = m.bytes || 0, cap = m.limit_bytes || 10737418240;
  const grid = () => { const l = memList(m.posts); return l.length ? `<div class="mem-grid">${l.map(memCard).join("")}</div>` : `<div class="mem-empty"><b>${esc(t("Nothing here yet"))}</b><span>${esc(t(MEMV.kind === "event" ? "Tick “Winter event memory” when you add one and it lands here." : "Nobody caught that on film yet. Take someone off the list, or show everything."))}</span></div>`; };
  const redraw = () => { const el = $("#mem-list"); if (!el) return draw(); el.innerHTML = memBar(d, m) + grid(); wireCards(); };
  const draw = () => {
    view.innerHTML = intro + `${m.ready && m.can?.upload ? `<button class="btn solid" type="button" id="mem-add" aria-expanded="${memState.open}">${esc(t(memState.open ? "Close the form" : "Add a memory"))}</button>` : ""}</div>
      ${!m.ready ? `<div class="note">${esc(t("The gallery's storage isn't connected yet. Once the R2 bucket is linked, uploads open here."))}</div>`
        : m.can?.demo ? `<div class="note">${esc(t("Test site: try the form and the event box. What you add shows only on this page and is never saved."))}</div>`
        : !m.can?.upload ? `<div class="note">${esc(t("Uploads aren't switched on yet."))}</div>` : ""}
      ${memState.open ? (!AUTH.user ? `<div class="note">${esc(t("Memories are posted by the five of us."))} ${memberBtn()}</div>` : mayI("mem_post") ? memForm(d, m) : `<div class="note">${esc(notYours())}</div>`) : ""}
      ${m.posts?.length ? `<div id="mem-list">${memBar(d, m)}${grid()}</div>`
        : m.ready ? `<div class="mem-empty"><b>${esc(t("Nothing here yet"))}</b><span>${esc(t("Post the first clip: a clutch, a team wipe, a disaster. It all counts."))}</span></div>` : ""}
      <div class="mem-foot"><span>${esc(t("{a} of {b} used", { a: mb(used), b: "10 GB" }))}</span><span class="mem-bar"><i style="width:${Math.min(100, 100 * used / cap).toFixed(1)}%"></i></span>
      </div>`;
    wire();
  };
  const refresh = async () => { const fresh = await api("type=memories", 0); Object.assign(m, fresh); memState.admin = mayI("mem_del") && m.can?.delete; draw(); };
  const wire = () => {
    $("#mem-add")?.addEventListener("click", () => { memState.open = !memState.open; draw(); if (memState.open) $("#mem-form")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); });
    wireCards();
    wireRest();
  };
  const wireCards = () => {
    view.querySelectorAll("[data-mk]").forEach(b => b.addEventListener("click", () => { MEMV.kind = b.dataset.mk; redraw(); }));
    view.querySelectorAll("[data-mw]").forEach(b => b.addEventListener("click", () => { const nm = b.dataset.mw; MEMV.who = MEMV.who.includes(nm) ? MEMV.who.filter(x => x !== nm) : [...MEMV.who, nm]; redraw(); view.querySelector(`[data-mw="${CSS.escape(nm)}"]`)?.focus({ preventScroll: true }); }));
    view.querySelector("[data-many]")?.addEventListener("click", () => { MEMV.every = !MEMV.every; redraw(); });
    view.querySelector("[data-mclear]")?.addEventListener("click", () => { MEMV.who = []; redraw(); });
    $("#mem-sort")?.addEventListener("change", e => { MEMV.sort = e.target.value; MEMV.mix = {}; if (MEMV.sort !== "mix") store.set("ffx-mem-sort", MEMV.sort); redraw(); });
    view.querySelectorAll("[data-mem]").forEach(b => b.addEventListener("click", () => memOpen(m.posts.find(p => p.id === b.dataset.mem), refresh, memList(m.posts))));
    view.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = t("Sure? Delete for good"); b.classList.add("sure"); setTimeout(() => { if (b.isConnected) { b.dataset.sure = ""; b.textContent = t("Delete"); b.classList.remove("sure"); } }, 4000); return; }
      b.disabled = true; b.textContent = t("Deleting…");
      try { await memPost(`type=memory_delete&id=${encodeURIComponent(b.dataset.del)}`, null, {}); await refresh(); }
      catch (e) { b.disabled = false; b.textContent = e.message; }
    }));
  };
  const wireRest = () => {
    const form = $("#mem-form");
    if (!form) return;
    const fileIn = $("#mem-file"), drop = $("#mem-drop"), msg = $("#mem-msg");
    let chosen = null;
    const pick = f => {
      chosen = f || null;
      if (!f) return;
      const big = f.size > (m.max_file || 99614720);
      $("#mem-pick").innerHTML = `<b>${esc(f.name)}</b><span class="${big ? "bad" : ""}">${esc(big ? t("That's {s}: over the 95 MB limit. Trim or compress it first.", { s: mb(f.size) }) : mb(f.size))}</span>`;
      if (!$("#mem-title").value) $("#mem-title").value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 90);
    };
    fileIn.addEventListener("change", () => pick(fileIn.files[0]));
    ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", e => pick(e.dataTransfer.files[0]));
    form.querySelectorAll("[data-who]").forEach(b => b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))));
    // only something from the event itself can be an event memory
    const evBox = $("#mem-event"), evDate = () => { if (!evBox) return; const v = $("#mem-when").value, ok = !v || new Date(v + "T12:00:00").getTime() / 1000 >= EVENT.from; evBox.disabled = !ok; if (!ok) evBox.checked = false; evBox.closest("label").classList.toggle("off", !ok); };
    $("#mem-when")?.addEventListener("change", evDate); evDate();
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const send = $("#mem-send"), bar = $("#mem-progress");
      if (!chosen) { msg.textContent = t("Pick a clip or picture first."); return; }
      if (!/^(video\/(mp4|webm|quicktime)|image\/(jpeg|png|webp|gif))$/.test(chosen.type)) { msg.textContent = t("Only videos (MP4, WebM, MOV) and pictures (JPG, PNG, WebP, GIF) can be added."); return; }
      if (chosen.size > (m.max_file || 99614720)) { msg.textContent = t("That's {s}: over the 95 MB limit. Trim or compress it first.", { s: mb(chosen.size) }); return; }
      if (!await needSquad(t("Memories are posted by the five of us."))) return;
      send.disabled = true; msg.textContent = t("Getting it ready…");
      try {
        const cover = await memCover(chosen);
        const when = $("#mem-when").value ? Math.floor(new Date($("#mem-when").value + "T12:00:00").getTime() / 1000) : 0;
        const meta = { event: !!$("#mem-event")?.checked, title: $("#mem-title").value.trim(), by: me(), match_id: $("#mem-match")?.value || undefined, with: [...form.querySelectorAll('[data-who][aria-pressed="true"]')].map(b => b.dataset.who), when, w: cover?.w, h: cover?.h, secs: cover?.secs };
        bar.hidden = false; msg.textContent = t("Uploading…");
        if (m.can?.demo) { // the test site: the server answers as usual but keeps nothing, so the file itself stays here
          const small = new File(["x"], chosen.name, { type: chosen.type }), r0 = await memUpload(small, { ...meta, size: chosen.size }, () => {});
          m.posts.unshift({ ...r0.post, poster: !!cover?.blob, local: URL.createObjectURL(chosen), local_cover: cover?.blob ? URL.createObjectURL(cover.blob) : "" });
          memState.open = false; draw(); toast(t("Added on this page only: the test site doesn't save.")); return;
        }
        const r = await memUpload(chosen, meta, f => { bar.firstElementChild.style.width = `${(f * 100).toFixed(1)}%`; msg.textContent = t("Uploading… {p}%", { p: Math.round(f * 100) }); });
        if (cover?.blob) { msg.textContent = t("Saving the cover…"); try { await memPost(`type=memory_poster&id=${encodeURIComponent(r.post.id)}`, cover.blob, { "Content-Type": "image/jpeg" }); } catch (err) {} }
        memState.open = false; await refresh();
      } catch (err) { msg.textContent = err.message; send.disabled = false; bar.hidden = true; }
    });
  };
  draw();
  const p = one && !soft && m.posts?.find(x => x.id === one); if (one && !soft) try { history.replaceState(history.state, "", "/memories"); } catch (e) {}
  if (p) { const L = memList(m.posts); memOpen(p, refresh, L.some(x => x.id === p.id) ? L : [p]); }
}
// ---------- test bench: every rank, slip and medal state in one place ----------
const RANK_REPO = new Set(["Obscurus", "Seeker", "Acolyte", "Sentinel", "Mystic", "Ritualist", "Emissary", "Oracle", "Phantom", "Ascendant", "Eternus"]);
const RANK_WIKI = { Obscurus: "a/aa", Initiate: "5/59", Seeker: "6/64", Acolyte: "f/f9", Sentinel: "a/a7", Mystic: "0/08", Ritualist: "6/6a", Emissary: "7/7d", Oracle: "0/08", Phantom: "3/3b", Ascendant: "c/cb", Eternus: "4/47" };
function fakeRank(label) {
  const [nm, subRaw] = String(label).split(/\s+/), tier = RANK_TIERS.indexOf(nm);
  if (tier < 0) return null;
  const sub = Math.max(1, Math.min(6, Number(subRaw) || 3));
  return { name: `${nm} ${sub}`, subrank: sub, points: tier * 4800 + sub * 700, position: null, peak: null,
    image_live: RANK_REPO.has(nm) ? `https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/${nm}.png` : null,
    image: `https://deadlock.wiki/images/thumb/${RANK_WIKI[nm]}/Rank_${nm}_Badge.webp/120px-Rank_${nm}_Badge.webp` };
}
let benchSub = 3, benchWho = "";
// ---------- Wavelength: the squad party game ----------
// The psychic sees where the target is between two ideas and gives a hint. Everyone else turns their
// OWN dial and locks it in; the psychic watches every needle move live. Each guess scores on its own,
// and the psychic gets the average of what their hint earned. Rooms are live (one WebSocket per page).
const WV = { game: "wavelength", ws: null, room: null, st: null, retry: 0, timer: null, ping: null, dead: 0, sendAt: 0, pending: null, drag: false, mine: 50, who: null };
const WV_COLORS = ["#2E6F8E", "#3F7F4E", "#8C5FC8", "#C27C1C", "#1F8A8A", "#B04A7A", "#5E6E2A", "#7A4E2C"];
const wvCode = () => Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("");
function wvHang() { clearTimeout(WV.timer); clearTimeout(WV.dead); clearInterval(WV.ping); WV.dead = 0; const ws = WV.ws; WV.ws = null; if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; try { ws.close(); } catch (e) {} } }
function wvClose() { wvHang(); WV.room = null; WV.st = null; }
// A double click is one click: the button under the mouse may already be another one ("Lock it in" turns into "Change my guess").
const wvTwice = () => { const now = performance.now(), twice = now - (WV.clicked || -1e4) < 450; if (!twice) WV.clicked = now; return twice; };
const WV_QUIET = new Set(["ping", "join", "dial", "eye"]);
function wvSend(m) {
  const quiet = WV_QUIET.has(m.t); if (WV.ws?.readyState !== 1) { if (!quiet) toast(t("One moment, reconnecting…")); return; }
  WV.ws.send(JSON.stringify(m)); if (!quiet) wvPing(3500);   // a move that gets no answer: the line is dead
}
// A line can go dead without a word: a phone that slept, another Wi-Fi. A ping that nobody answers gives it away.
function wvPing(wait = 5000) { const ws = WV.ws; if (ws?.readyState !== 1) return; ws.send('{"t":"ping"}'); WV.dead ||= setTimeout(() => { WV.dead = 0; if (WV.ws === ws && WV.room) { const room = WV.room; wvHang(); wvConnect(room); wvStatus(t("Reconnecting…")); } }, wait); }
// what just happened at the table, as sounds
function wvSounds(prev, m) {
  if (!prev) return;
  const locked = s => Object.values(s.guesses || {}).filter(g => g.locked).length;
  if (m.phase === "clue" && (prev.phase !== "clue" || prev.round !== m.round)) play("deal");
  if (prev.phase === "clue" && m.phase === "guess") play("turn");
  if (m.phase === "guess" && prev.phase === "guess" && locked(m) > locked(prev)) play("clue");
  if (prev.phase === "guess" && m.phase === "reveal") { const p = m.psychic === m.you ? m.last?.psyPts : m.last?.results?.find(r => r.id === m.you)?.pts; play("drum", { rate: 1.9, dur: .62 }); if (p != null) play(p >= 3 ? "right" : p >= 1 ? "near" : "wrong", { at: .64 }); }
}
function wvConnect(room) {
  WV.room = room; sndReady("ui", WV.game === "codename" ? "codename" : "party");
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/wavelength/ws?room=${encodeURIComponent(room)}${WV.game === "wavelength" ? "" : `&game=${WV.game}`}`);
  WV.ws = ws;
  ws.onopen = () => { WV.retry = 0; wvSend({ t: "join" }); clearInterval(WV.ping); WV.ping = setInterval(wvPing, 20000); wvStatus(""); };
  ws.onmessage = e => {
    clearTimeout(WV.dead); WV.dead = 0; let m; try { m = JSON.parse(e.data); } catch (x) { return; }
    if (m.t === "door") { wvHang(); WV.room = null; AUTH.user = null; AUTH.guest = null; meChip(); wvWho().then(w => { if (w) { WV.who = w; wvConnect(room); } }); return; }
    if (m.t === "shut") { const k = WV.game; wvClose(); view.innerHTML = shutNote(k); return; }
    if (m.t === "state" && m.game === "codename") cwOnState(m);
    else if (m.t === "state" && m.game === "imposter") impOnState(m);
    else if (m.t === "eye") impOnEye(m.name);
    else if (m.t === "err") { if (!(WV.game === "codename" && cwErr(m.text))) { toast(t(m.text)); sfx.error(); } }
    else if (m.t === "state") {
      const prev = WV.st; WV.st = m; WV.lift = m.phase === "reveal" && (prev?.phase === "guess" || WV.lift && prev?.round === m.round); wvSounds(prev, m);
      const g = m.guesses[m.you];
      const news = !!prev && (prev.phase !== m.phase || prev.round !== m.round); if (!prev || news) WV.mine = g?.v ?? 50;
      wvDraw(); if (news && (m.phase === "clue" && m.psychic === m.you || m.phase === "guess" && m.psychic !== m.you)) wvTitle(true); if (news && m.phase !== "lobby") wvIntoView($("#wv-top"), $(".wv-board"));
    } else if (m.t === "dial" && WV.st) {
      Object.assign(WV.st.guesses[m.id] ||= {}, { v: m.v, moved: true });
      if (m.id === WV.st.you) { if (!WV.drag) { WV.mine = m.v; wvNeedles(); } } else wvNeedles();
    }
  };
  ws.onclose = () => { clearInterval(WV.ping); if (WV.room !== room) return; wvStatus(t("Reconnecting…")); WV.timer = setTimeout(() => WV.room === room && wvConnect(room), Math.min(8000, 600 * 2 ** WV.retry++)); };
}
// phones drop the connection when the browser goes to the background: reconnect the moment it's back
// the table is in another tab: its title says it's up to you
function wvTitle(on) { if (on && document.hidden && !WV.title) { WV.title = document.title; tabName(`${t("Your turn")} · ${t(GAMES[WV.game].name)}`); } else if (!on && WV.title) { document.title = WV.title; WV.title = ""; } }
const wvAwake = () => { if (document.visibilityState !== "visible") return; wvTitle(false); if (!WV.room || !WV.who) return; if (!WV.ws || WV.ws.readyState > 1) { const room = WV.room; wvHang(); WV.retry = 0; wvConnect(room); } else wvPing(2500); };
// @part party
{ document.addEventListener("visibilitychange", wvAwake); addEventListener("online", wvAwake); addEventListener("offline", () => { if (WV.room) wvStatus(t("Reconnecting…")); }); }
// a new round, or it's up to you: the table comes into view when part of it is off the screen
function wvIntoView(top, all) {
  if (!top || !all) return; const a = top.getBoundingClientRect(), b = all.getBoundingClientRect(); if (a.top >= -4 && b.bottom <= innerHeight + 4) return;
  scrollTo({ top: Math.max(0, scrollY + a.top - 10), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
function wvStatus(msg) { const el = $("#wv-status"); if (el) { el.textContent = msg; el.hidden = !msg; } }
const WVC = { cx: 200, cy: 212, R: 186 };
const wvPt = (v, r = WVC.R) => { const a = Math.PI * (1 - v / 100); return [WVC.cx + r * Math.cos(a), WVC.cy - r * Math.sin(a)]; };
const wvWedge = (a, b, r = WVC.R) => { a = Math.max(0, Math.min(100, a)); b = Math.max(0, Math.min(100, b)); if (b <= a) return ""; const [x1, y1] = wvPt(a, r), [x2, y2] = wvPt(b, r); return `M${WVC.cx} ${WVC.cy}L${x1.toFixed(1)} ${y1.toFixed(1)}A${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}Z`; };
function wvBands(tg) {
  return [[12.5, 7.5, "b2"], [7.5, 2.5, "b3"]].map(([o, i, c]) => `<path class="${c}" d="${wvWedge(tg - o, tg - i)}"/><path class="${c}" d="${wvWedge(tg + i, tg + o)}"/>`).join("")
    + `<path class="b4" d="${wvWedge(tg - 2.5, tg + 2.5)}"/>`
    + [[tg - 10, "2"], [tg - 5, "3"], [tg, "4"], [tg + 5, "3"], [tg + 10, "2"]].filter(([v]) => v > 1 && v < 99).map(([v, n]) => { const [x, y] = wvPt(v, WVC.R - 22); return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" class="bn">${n}</text>`; }).join("");
}
const wvColor = (st, id) => WV_COLORS[Math.max(0, st.players.findIndex(p => p.id === id)) % WV_COLORS.length];
const wvInit = nm => esc(String(nm || "?").slice(0, 2));
// a player's face: their squad photo, or their initials for guests
const seatPic = nm => photoOf(nm) || WV.st?.players?.find(p => p.name === nm)?.pic || null;   // ours, or the face a guest picked
const wvPhoto = nm => { const ph = seatPic(nm); return ph ? thumb(ph, 72, 72) : null; };
const wvAv = (nm, extra = "") => { const ph = wvPhoto(nm); return ph ? `<img class="wv-av" src="${esc(ph)}" alt="" ${extra}>` : `<i ${extra}>${wvInit(nm)}</i>`; };
// one needle per player that we may see: yours (while guessing), everyone's (psychic, or after the reveal)
function wvNeedleList(st) {
  const mk = (id, name, v, extra = {}) => ({ id, name, v, me: id === st.you, color: wvColor(st, id), ...extra });
  if (st.phase === "reveal") return (st.last?.results || []).map(r => mk(r.id, r.name, r.v, { locked: true }));
  if (st.phase !== "guess") return [];
  if (st.psychic === st.you) return st.players.filter(p => p.on && p.id !== st.psychic)
    .map(p => { const g = st.guesses[p.id] || {}; return mk(p.id, p.name, g.v ?? 50, { locked: !!g.locked, idle: !g.moved }); });
  return [mk(st.you, st.players.find(p => p.id === st.you)?.name, WV.mine, { locked: !!st.guesses[st.you]?.locked })];
}
// a needle stands straight up and is turned to its place, so it can glide there; the face on it is turned back
const wvTilt = v => `${(1.8 * v - 90).toFixed(1)}deg`;
function wvNeedleSvg(n) {
  const L0 = 4 - WVC.R, r = n.me ? 16 : 14, ph = wvPhoto(n.name), cid = "wvc-" + String(n.id).replace(/[^a-z0-9]/gi, "");
  return `<g class="ndl ${n.me ? "me" : ""} ${n.locked ? "locked" : ""} ${n.idle ? "idle" : ""}" data-id="${esc(n.id)}" style="--c:${n.color};--a:${wvTilt(n.v)}">
    <line class="halo" y2="${L0}"/><line y2="${L0}"/><g transform="translate(0 ${L0})"><g class="hd"><circle class="disc" r="${r}"/>
    ${ph ? `<clipPath id="${cid}"><circle r="${r - 2}"/></clipPath><image href="${esc(ph)}" x="${2 - r}" y="${2 - r}" width="${2 * r - 4}" height="${2 * r - 4}" preserveAspectRatio="xMidYMin slice" clip-path="url(#${cid})"/>` : `<text>${wvInit(n.name)}</text>`}</g></g></g>`;
}
function wvNeedles() {
  const g = $(".wv-dial .ndls"), st = WV.st; if (!g || !st) return;
  const N = wvNeedleList(st), who = N.map(n => n.id).join(); if (g._w !== who) { g._w = who; g.innerHTML = N.map(wvNeedleSvg).join(""); }
  else N.forEach((n, i) => { const e = g.children[i]; e.style.setProperty("--a", wvTilt(n.v)); e.classList.toggle("locked", !!n.locked); e.classList.toggle("idle", !!n.idle); });
  $(".wv-dial")?.setAttribute("aria-valuenow", Math.round(WV.mine));
}
function wvDialSvg(st, canTurn) {
  const ticks = Array.from({ length: 21 }, (_, i) => { const [x1, y1] = wvPt(i * 5, WVC.R + 4), [x2, y2] = wvPt(i * 5, WVC.R + (i % 5 ? 10 : 16)); return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}"/>`; }).join("");
  const show = st.target != null, covered = !show && st.phase !== "lobby", lift = st.phase === "reveal" && WV.lift;   // the screen is drawn away while the drum rolls
  return `<svg class="wv-dial ${canTurn ? "turn" : ""} ${lift ? "lift" : ""}" viewBox="-12 -12 424 246" role="slider" aria-label="${esc(t("Your guess"))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(WV.mine)}" tabindex="${canTurn ? 0 : -1}">
    <path class="face" d="${wvWedge(0, 100)}"/>
    <g class="bands">${show ? wvBands(st.target) : ""}</g>
    ${lift ? `<clipPath id="wv-top-half"><path d="M-12-12h424v224H-12z"/></clipPath><g clip-path="url(#wv-top-half)"><g transform="translate(${WVC.cx} ${WVC.cy})"><path class="screen" d="M${2 - WVC.R} 0A${WVC.R - 2} ${WVC.R - 2} 0 0 1 ${WVC.R - 2} 0Z"/></g></g>` : ""}
    ${covered ? `<path class="screen" d="${wvWedge(0, 100, WVC.R - 2)}"/><text x="200" y="168" class="screen-t">${esc(t(st.phase === "clue" ? "The psychic is looking…" : "Where does the hint point?"))}</text>` : ""}
    <g class="ticks">${ticks}</g>
    <g class="ndls" transform="translate(${WVC.cx} ${WVC.cy})"></g>
    <circle cx="200" cy="212" r="15" class="hub"/>
  </svg>`;
}
// The table is drawn in parts, and a part only when it changed: the hint somebody is typing and the needle in somebody's
// hand live through whatever the others are doing.
function wvDraw() {
  const box = $("#wv-room"), st = WV.st; if (!box || !st) return;
  const meId = st.you, psy = st.players.find(p => p.id === st.psychic), iAmPsy = st.psychic === meId;
  const online = st.players.filter(p => p.on), myG = st.guesses[meId] || {}, canTurn = st.phase === "guess" && !iAmPsy && !myG.locked;
  const guessers = online.filter(p => p.id !== st.psychic), lockedN = guessers.filter(p => st.guesses[p.id]?.locked).length;
  const card = st.card ? `<div class="wv-card"><span class="l">←\u00A0${esc(st.card[0])}</span><span class="r">${esc(st.card[1])}\u00A0→</span></div>` : "";
  let panel = "";
  if (st.phase === "lobby") panel = `<p>${esc(t(online.length < 2 ? "Waiting for the squad. Anyone on the Wavelength page can see this game and join it." : "{n} players here. Start when you're ready.", { n: online.length }))}</p><button class="btn wv-go" data-wv="start" type="button">${esc(t("Start the first round"))}</button>`;
  else if (st.phase === "clue") panel = iAmPsy
    ? `<p><b>${esc(t("You're the psychic."))}</b> ${esc(t("Only you can see the target. Give a hint that points to it between the two ideas: a hero, an item, a moment from a game, anything."))}</p>
       <form class="wv-clue" data-wv-form><input name="clue" maxlength="80" placeholder="${esc(t("Your hint, e.g. Healing Rite"))}" autocomplete="off" required><button class="btn wv-go" type="submit">${esc(t("Give the hint"))}</button></form>
       <button class="btn link" data-wv="reroll" type="button">${esc(t("Different card"))}</button>`
    : `<p>${esc(t("{name} is the psychic and is thinking of a hint…", { name: psy?.name || "?" }))}</p>${psy && !psy.on ? `<button class="btn" data-wv="skip" type="button">${esc(t("{name} left. Skip to the next psychic", { name: psy.name }))}</button>` : ""}`;
  else if (st.phase === "guess") panel = `<p class="wv-hint">${esc(t("Hint"))}: <b>“${esc(st.clue)}”</b> <small>${esc(t("from {name}", { name: psy?.name || "?" }))}</small></p>`
    + (iAmPsy ? `<p>${esc(t("Everyone's needle is on your dial. {a} of {b} have locked in.", { a: lockedN, b: guessers.length }))}</p><button class="btn" data-wv="reveal" type="button">${esc(t("Reveal now"))}</button>`
      : myG.locked ? `<p>${esc(t("Locked in. Waiting for {n} more…", { n: guessers.length - lockedN }))}</p><button class="btn" data-wv="lock" type="button">${esc(t("Change my guess"))}</button>`
      : `<p>${esc(t("Drag your needle to where the hint points, then lock it in. Nobody else sees your needle until the reveal."))}</p><button class="btn wv-go" data-wv="lock" type="button">${esc(t("Lock it in"))}</button>`);
  else if (st.phase === "reveal") {
    const L2 = st.last || { results: [] }, mine = L2.results.find(r => r.id === meId);
    const word = p => p === 4 ? t("Bullseye!") : p === 3 ? t("So close.") : p === 2 ? t("In the zone.") : t("Missed it.");
    panel = `<div class="${WV.lift ? "wv-after" : ""}"><p class="wv-pts p${iAmPsy ? L2.psyPts : mine?.pts ?? 0}"><b>+${iAmPsy ? L2.psyPts : mine?.pts ?? 0}</b> ${esc(iAmPsy ? t("for your hint (the average of everyone's points)") : mine ? word(mine.pts) : t("You watched this one."))}</p>
      <ol class="wv-results">${L2.results.map(r => `<li style="--c:${wvColor(st, r.id)}">${wvAv(r.name)}<b>${esc(r.name)}</b><span>${esc(t("off by {n}", { n: r.off }))}</span><em class="p${r.pts}">+${r.pts}</em></li>`).join("")}
        <li class="psy">${wvAv(L2.psychic)}<b>${esc(L2.psychic)} ★</b><span>${esc(t("psychic"))}</span><em class="p${L2.psyPts}">+${L2.psyPts}</em></li></ol>
      <button class="btn wv-go" data-wv="start" type="button">${esc(t("Next round"))}</button></div>`;
  }
  const table = st.players.filter(p => p.on || p.pts).sort((a, b) => b.pts - a.pts);
  if (!$("#wv-panel")) box.innerHTML = `<div class="wv-top" id="wv-top"></div><p id="wv-status" class="wv-status" hidden></p>
    <div class="wv-main"><div class="wv-board"><div id="wv-face"></div><div id="wv-card"></div><div class="wv-panel" id="wv-panel"></div></div><aside class="wv-side" id="wv-side"></aside></div>`;
  impSet("#wv-top", `<div><span class="wv-code">${esc(t("Room"))} <b>${esc(WV.room)}</b></span><button class="btn" data-wv="copy" type="button">${esc(t("Copy link"))}</button><a class="btn link" href="/play">${esc(t("All games"))}</a></div>
    <div class="wv-score">${st.round ? `<span>${esc(t("Round {n}", { n: st.round }))}</span>` : ""}${table[0]?.pts ? `<b>${esc(table[0].name)}</b><small>${esc(t("leads with {n}", { n: table[0].pts }))}</small>` : ""}</div>`);
  const face = $("#wv-face"), key = [st.phase, st.round, canTurn, st.target].join("|");
  if (face._k !== key) { face._k = key; WV.drag = false; face.innerHTML = wvDialSvg(st, canTurn); wvNeedles(); if (canTurn) wvTurn(face.firstElementChild); } else wvNeedles();
  impSet("#wv-card", card); impSet("#wv-panel", panel);
  impSet("#wv-side", `<h3>${esc(t("Players"))}</h3>
    <ul class="wv-players">${table.map(p => { const g = st.guesses[p.id], isP = p.id === st.psychic && st.phase !== "lobby";
      const state = st.phase === "guess" && !isP && p.on ? (g?.locked ? `<em class="ok">${esc(t("locked"))}</em>` : g?.moved ? `<em class="mv">${esc(t("turning"))}</em>` : `<em class="wait">${esc(t("thinking"))}</em>`) : isP ? `<em>${esc(t("psychic"))}</em>` : `<em class="none"></em>`;
      return `<li class="${p.on ? "on" : "off"}" style="--c:${wvColor(st, p.id)}">${wvAv(p.name)}<b>${esc(p.name)}${p.id === meId ? ` <small>${esc(t("you"))}</small>` : ""}</b>${state}<span class="pp">${p.pts}</span></li>`; }).join("")}</ul>
    <p class="wv-rule">${esc(t("Guessers score their own needle: 4 for a bullseye, then 3, then 2. The psychic scores the average."))}</p>
    ${st.log.length ? `<h3>${esc(t("Last rounds"))}</h3><ol class="wv-log">${st.log.slice().reverse().map(l => `<li><span class="lp p${l.best?.pts ?? 0}">+${l.best?.pts ?? 0}</span><span><b>“${esc(l.clue)}”</b> ${esc(t("by {name}", { name: l.psychic }))}<small>${esc(l.card[0])} ↔ ${esc(l.card[1])}${l.best ? ` · ${esc(t("closest: {name}", { name: l.best.name }))}` : ""}</small></span></li>`).join("")}</ol>` : ""}
    ${st.round ? `<button class="btn link" data-wv="reset" type="button">${esc(t("New game (scores to 0)"))}</button>` : ""}`);
}
// your needle in your hand: mouse, finger or the arrow keys
function wvTurn(dial) {
  const at = e => { const r = dial.getBoundingClientRect(), sx = 424 / r.width, x = (e.clientX - r.left) * sx - 12, y = (e.clientY - r.top) * sx - 12; let a = Math.atan2(WVC.cy - y, x - WVC.cx); if (a < 0) a = x < WVC.cx ? Math.PI : 0; return Math.max(0, Math.min(100, 100 * (1 - a / Math.PI))); };
  const set = (v, end) => { if (Math.floor(v / 4) !== Math.floor(WV.mine / 4)) play("dial", { rate: .8 + v / 160 }); WV.mine = v; wvNeedles(); const now = Date.now(); clearTimeout(WV.pending); if (end || now - WV.sendAt > 60) { WV.sendAt = now; wvSend({ t: "dial", v, end }); } else WV.pending = setTimeout(() => { WV.sendAt = Date.now(); wvSend({ t: "dial", v: WV.mine }); }, 70); };
  dial.addEventListener("pointerdown", e => { if (e.button > 0) return; WV.drag = true; dial.classList.add("held"); try { dial.setPointerCapture(e.pointerId); } catch (x) {} set(at(e)); });
  dial.addEventListener("pointermove", e => { if (!WV.drag) return; if (e.pointerType === "mouse" && !e.buttons) return void end(); set(at(e)); });
  const end = () => { if (WV.drag) { WV.drag = false; set(WV.mine, true); } };
  dial.addEventListener("pointerup", end); dial.addEventListener("pointercancel", end);
  dial.addEventListener("keydown", e => { const d = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0; if (d) { e.preventDefault(); set(Math.max(0, Math.min(100, WV.mine + d * (e.shiftKey ? 5 : 1))), true); } });
}
// every hero and item in the game, to jog your memory while you think of a hint
const WVR = { tab: "heroes", q: "", slot: "", tier: 0, data: null };
async function wvRef(box) {
  if (!box) return;
  box.innerHTML = `<div class="wv-ref-head"><h2>${esc(t("Need a hint idea?"))}</h2><p class="muted">${esc(t("Every hero and every item in the game. Hover one for its name."))}</p></div><div class="note">${esc(t("Loading the heroes and items…"))}</div>`;
  try { WVR.data = WVR.data || await api("type=wave_ref", 3600000); } catch (e) { box.innerHTML = ""; return; }
  const SLOTS = [["", "All"], ["weapon", "Weapon"], ["vitality", "Vitality"], ["spirit", "Spirit"]];
  const draw = () => {
    const d = WVR.data, q = WVR.q.trim().toLowerCase();
    const heroes = d.heroes.filter(h => !q || h.name.toLowerCase().includes(q));
    const items = d.items.filter(it => (!q || it.name.toLowerCase().includes(q)) && (!WVR.slot || it.slot === WVR.slot) && (!WVR.tier || it.tier === WVR.tier));
    const body = WVR.tab === "heroes"
      ? `<div class="wv-ref-grid heroes">${heroes.map(h => `<div class="ref-hero">${img(thumb(h.card || h.image, 160, 200), h.name)}<b>${esc(h.name)}</b></div>`).join("") || `<p class="muted">${esc(t("No hero by that name."))}</p>`}</div>`
      : TIERS_ITEM.filter(x => !WVR.tier || x === WVR.tier).map(x => { const list = items.filter(it => it.tier === x); return list.length ? `<h3 class="ref-tier">${esc(t("Tier {n}", { n: TIER_NUM[x] }))}<small>${esc(t("{n} items", { n: list.length }))}</small></h3>
          <div class="wv-ref-grid items">${list.map(it => `<div class="ref-item ${it.slot || ""}" style="--slot:${SLOT_COLOR[it.slot] || "#7A6B55"}">
            <span class="ri-art">${it.image ? `<img src="${esc(it.image)}" alt="" loading="lazy" onerror="this.remove()">` : `<b>${esc(it.name.slice(0, 2))}</b>`}</span>
            <span class="ri-txt"><b>${esc(it.name)}</b><span>${esc(t(it.slot ? it.slot[0].toUpperCase() + it.slot.slice(1) : "Item"))}${it.cost ? ` · ${n(it.cost)} ${esc(t("souls"))}` : ""}</span>${it.active ? `<em>${esc(t("Active"))}</em>` : ""}</span></div>`).join("")}</div>` : ""; }).join("") || `<p class="muted">${esc(t("No item matches."))}</p>`;
    box.innerHTML = `<div class="wv-ref-head"><h2>${esc(t("Need a hint idea?"))}</h2><p class="muted">${esc(t("Every hero you can pick and every item you can buy right now."))}</p></div>
      <div class="wv-ref-bar"><div class="tg-tabs" role="tablist">${[["heroes", `${t("Heroes")} (${d.heroes.length})`], ["items", `${t("Items")} (${d.items.length})`]].map(([v, l]) => `<button type="button" role="tab" data-rt="${v}" aria-selected="${WVR.tab === v}">${esc(t(l))}</button>`).join("")}</div>
        <input class="tg-q" type="search" id="wv-ref-q" placeholder="${esc(t("Search by name"))}" value="${esc(WVR.q)}">
        ${WVR.tab === "items" ? `<div class="seg tg-seg">${SLOTS.map(([v, l]) => `<button type="button" data-rs="${v}" aria-pressed="${WVR.slot === v}">${esc(t(l))}</button>`).join("")}</div>
          <div class="seg tg-seg">${[[0, "All tiers"], ...TIERS_ITEM.map(x => [x, TIER_NUM[x]])].map(([v, l]) => `<button type="button" data-rtier="${v}" aria-pressed="${WVR.tier === v}">${esc(t(String(l)))}</button>`).join("")}</div>` : ""}</div>
      ${body}`;
  };
  draw();
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-rt],[data-rs],[data-rtier]"); if (!b) return;
    if (b.dataset.rt) WVR.tab = b.dataset.rt; else if (b.dataset.rs != null) WVR.slot = b.dataset.rs; else WVR.tier = Number(b.dataset.rtier);
    draw();
  });
  let qt; box.addEventListener("input", e => { if (e.target.id !== "wv-ref-q") return; clearTimeout(qt); qt = setTimeout(() => { WVR.q = e.target.value; draw(); const q = $("#wv-ref-q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 180); });
}
const TIERS_ITEM = [1, 2, 3, 4, 5];
const wvWho = () => needPlayer(t("Everyone at the table needs a name. Sign in, or come in as a guest."));
// the Wavelength question deck, on its own page
function viewQuestions() {
  wvClose();
  view.innerHTML = `<div class="head"><div><h1>${esc(t("Wavelength questions"))}</h1><p class="lede">${esc(t("Add your own two-sided questions or take out the ones nobody likes. Built-in questions you remove can be brought back."))}</p></div></div>
    <p><a class="btn link" href="/play">${esc(t("Back to party games"))}</a></p>
    <section class="wv-cards" id="wv-cards"><div class="muted">${esc(t("Loading…"))}</div></section>`;
  wvCards($("#wv-cards"));
}
// add and remove Wavelength questions; built-in ones can be removed and brought back
async function wvCards(box) {
  if (!box) return;
  await authReady;
  let data, shown = 12, q = "", at = "";
  const canEdit = () => mayI("wave");
  const post = async body => {
    const r = await fetch("/wavelength/cards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || "failed"); data = j; draw();
  };
  const draw = () => {
    const list = data.cards.filter(c => !q || `${c.l} ${c.r}`.toLowerCase().includes(q.toLowerCase())).slice().reverse();
    box.innerHTML = `<p class="muted">${esc(t("{n} cards in the deck ({c} added by the squad). New ones are used from the next new deck at any table.", { n: data.cards.length, c: data.custom }))}</p>
      ${canEdit() ? `<form class="card-add" id="card-add"><input name="l" maxlength="60" placeholder="${esc(t("Left side, e.g. Item you'd want in real life"))}" required><span>↔</span><input name="r" maxlength="60" placeholder="${esc(t("Right side, e.g. Item you'd never want"))}" required><button class="btn wv-go" type="submit">${esc(t("Add question"))}</button></form>`
        : `<div class="note">${AUTH.user ? esc(notYours()) : `${esc(t("Only the five of us can add or remove questions."))} ${memberBtn()}`}</div>`}
      <input class="tg-q card-q" type="search" placeholder="${esc(t("Search the questions"))}" value="${esc(q)}">
      <ul class="card-list">${list.slice(0, shown).map(c => at === c.id && canEdit() ? `<li class="at"><form class="card-add" data-ed="${esc(c.id)}"><input name="l" maxlength="60" value="${esc(c.l)}" aria-label="${esc(t("Left side"))}" required><span>↔</span><input name="r" maxlength="60" value="${esc(c.r)}" aria-label="${esc(t("Right side"))}" required><button class="btn wv-go" type="submit">${esc(t("Save"))}</button><button class="btn" type="button" data-edno>${esc(t("Cancel"))}</button></form></li>` : `<li><span class="l">${esc(c.l)}</span><span class="r">${esc(c.r)}</span><small>${esc(c.builtin ? t("built in") : t("added by {name}", { name: c.by || "?" }))}</small>${canEdit() ? `<button type="button" data-ed="${esc(c.id)}">${esc(t("Change"))}</button><button type="button" data-rm="${esc(c.id)}" aria-label="${esc(t("Remove"))}">${esc(t("Remove"))}</button>` : ""}</li>`).join("")}</ul>
      ${list.length > shown ? `<button class="btn" type="button" data-more>${esc(t("Show more ({n} left)", { n: list.length - shown }))}</button>` : ""}
      ${data.hidden?.length ? `<details class="card-hidden"><summary>${esc(t("Removed built-in questions ({n})", { n: data.hidden.length }))}</summary><ul class="card-list">${data.hidden.map(c => `<li><span class="l">${esc(c.l)}</span><span class="r">${esc(c.r)}</span>${canEdit() ? `<button type="button" data-restore="${esc(c.id)}">${esc(t("Bring back"))}</button>` : ""}</li>`).join("")}</ul></details>` : ""}`;
  };
  try { data = await (await fetch("/wavelength/cards", { cache: "no-store" })).json(); if (!data?.cards) throw 0; } catch (e) { box.innerHTML = `<div class="note">${esc(t("Couldn't load the questions. Refresh the page to try again."))}</div>`; return; }
  draw();
  box.addEventListener("submit", async e => { e.preventDefault(); const f = new FormData(e.target); if (e.target.dataset.ed) { const id = at; at = ""; try { await post({ action: "edit", id, l: f.get("l"), r: f.get("r") }); play("save"); } catch (err) { at = id; draw(); toast(err.message); } return; } if (!e.target.matches("#card-add")) return; try { await post({ action: "add", l: f.get("l"), r: f.get("r") }); toast(t("Question added.")); } catch (err) { toast(err.message); } });
  box.addEventListener("click", async e => {
    const rm = e.target.closest("[data-rm]"), rs = e.target.closest("[data-restore]");
    if (e.target.closest("[data-more]")) { shown += 60; draw(); }
    const ed = e.target.closest("button[data-ed]"); if (ed) { at = ed.dataset.ed; draw(); return box.querySelector(".at input")?.focus(); } if (e.target.closest("[data-edno]")) { at = ""; return draw(); }
    if (rm) { if (rm.dataset.sure !== "1") { rm.dataset.sure = "1"; rm.textContent = t("Sure?"); return; } try { await post({ action: "remove", id: rm.dataset.rm }); } catch (err) { toast(err.message); } }
    if (rs) try { await post({ action: "restore", id: rs.dataset.restore }); } catch (err) { toast(err.message); }
  });
  let qt; box.addEventListener("input", e => { if (!e.target.matches(".card-q")) return; clearTimeout(qt); qt = setTimeout(() => { q = e.target.value; draw(); const el = box.querySelector(".card-q"); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 180); });
}

// a game teacup is still working on (or has put away): everybody else reads this instead of the table. The server says no as well
const isShut = k => !!SITE.games?.shut?.includes(k) && !AUTH.user?.admin;
const shutNote = k => `<div class="head"><div><h1>${esc(t(GAMES[k].name))}</h1></div></div><div class="note">${esc(t("This one isn't open yet. teacup is still working on it."))} <a class="btn" href="/play">${esc(t("All games"))}</a>${k === "codename" && AUTH.user?.name === "zes" ? ` <a class="btn solid" href="/edit">${esc(t("Change the cards"))}</a>` : ""}</div>`;
// closed the door without coming in
const noSeat = (game, room) => `<div class="head"><div><h1>${esc(t(GAMES[game].name))}</h1></div></div><div class="note">${esc(t("You need a name to sit down at this table."))} <button class="btn solid" type="button" data-door="">${esc(t("Come in"))}</button> <a class="btn" href="/play">${esc(t("All games"))}</a></div>`;
// ---------- Imposter ----------
// The room is drawn in parts (role card, clues, the action panel, players) and a part is only redrawn when it
// actually changes, so typing, animations and focus survive everyone else's moves.
const IMP = { ref: null, q: "", pick: null, tab: "all", eye: null, queue: [], busy: false, lastTick: -1 };
const impName = (st, id) => st.players.find(p => p.id === id)?.name || "?";
const IMP_TURN_S = rule("imposter_secs", 45);
const SLOT_INK = SLOT_COLOR;
const SFX = { on: store.get("ffx-sound") !== "off" };   // the sounds themselves are in sound.js; a page inside the office keeps quiet there
// ---- art: hero cards and item tiles ----
function impThing(name) {
  const h = IMP.ref?.heroes?.find(x => x.name === name); if (h) return { kind: "hero", name, img: h.card || h.image || h.small };
  const it = IMP.ref?.items?.find(x => x.name === name); if (it) return { kind: "item", name, img: it.image, slot: it.slot, tier: it.tier };
  return { kind: "word", name };
}
function impArtHtml(name, cls = "") {
  const x = impThing(name);
  if (x.kind === "hero") return `<figure class="art hero ${cls}">${x.img ? `<img src="${esc(thumb(x.img, 240, 300))}" alt="">` : `<b>${wvInit(name)}</b>`}<figcaption>${esc(name)}</figcaption></figure>`;
  if (x.kind === "item") return `<figure class="art item ${cls}" style="--slot:${SLOT_INK[x.slot] || "#8C7A5B"}">${x.img ? `<img src="${esc(thumb(x.img, 160))}" alt="">` : `<b>${esc(name.split(/\s+/).map(w => w[0]).join("").slice(0, 3))}</b>`}<i class="pips">${"◆".repeat(x.tier || 0)}</i><figcaption>${esc(name)}</figcaption></figure>`;
  return `<figure class="art word ${cls}"><b>${esc(name || "?")}</b></figure>`;
}
const impBigAv = nm => { const ph = seatPic(nm); return ph ? `<img src="${esc(thumb(ph, 260, 260))}" alt="">` : `<b>${wvInit(nm)}</b>`; };
// ---- big moments: one at a time, each fades out before the next ----
function impMoment(html, kind, ms, sound) { IMP.queue.push({ html, kind, ms, sound }); if (!IMP.busy) impNextMoment(); }
function impNextMoment() {
  const m = IMP.queue.shift(); if (!m) { IMP.busy = false; hush(false); return; }
  IMP.busy = true; hush(true);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const el = document.createElement("div"); el.className = `imp-moment ${m.kind}`; el.innerHTML = `<div class="imp-m-in">${m.html}</div>`;
  const born = performance.now(); el.addEventListener("click", () => performance.now() - born > 700 && done()); document.body.appendChild(el);   // not by the second half of a double click
  if (m.sound) m.sound();
  let gone = false; const done = () => { if (gone) return; gone = true; el.classList.add("out"); setTimeout(() => { el.remove(); impNextMoment(); }, reduce ? 50 : 320); };
  setTimeout(done, reduce ? Math.min(m.ms, 1600) : m.ms);
}
function impConfetti(n = 36) { return `<div class="confetti">${Array.from({ length: n }, (_, i) => `<i style="--x:${(Math.random() * 100).toFixed(1)}%;--d:${(Math.random() * .6).toFixed(2)}s;--r:${Math.round(Math.random() * 720 - 360)}deg;--s:${(0.7 + Math.random() * .8).toFixed(2)};--c:${["#E8DBC0", "#D4A62A", "#1C140D", "#B8342B", "#F4ECDA"][i % 5]}"></i>`).join("")}</div>`; }
// what changed between two states decides which moments and sounds play
function impEvents(prev, st) {
  if (!prev || prev.game !== "imposter") return;
  const meId = st.you, nm = id => impName(st, id);
  if (st.phase === "clues" && (prev.phase === "lobby" || prev.phase === "reveal" || st.round !== prev.round)) {
    IMP.pick = null; IMP.q = ""; IMP.eye = null; IMP.myVote = null;
    const face = st.amImposter ? `<div class="imp-card-face back imposter"><small>${esc(t("Round {n}", { n: st.round }))}</small><b>${esc(t("Imposter"))}</b><span>${esc(t("You don't know the word. Blend in."))}</span></div>`
      : `<div class="imp-card-face back"><small>${esc(t("Round {n} · the secret", { n: st.round }))}</small>${impArtHtml(st.secret, "big")}</div>`;
    impMoment(`<div class="imp-flip"><div class="imp-card-face front"><span>${esc(t("Top secret"))}</span></div>${face}</div><p class="imp-m-sub">${esc(st.amImposter ? t("Everyone else knows the word.") : t("One of you doesn't know this."))}</p>`, "deal", 3000, () => { sfx.flip(); setTimeout(() => st.amImposter ? sfx.caught() : sfx.call(), 750); });
  }
  if (st.clues.length > prev.clues.length && st.phase !== "lobby") sfx.clue();
  if ((st.phase === "clues" && st.current === meId && prev.current !== meId) || (prev.phase !== st.phase && (st.phase === "vote" || st.phase === "guess" && st.accused === meId))) wvTitle(true);
  if (st.phase === "clues" && st.current === meId && prev.current !== meId) setTimeout(sfx.turn, st.round !== prev.round ? 3100 : st.clues.length > prev.clues.length ? 180 : 0);   // the first one hears it when the card is put away
  if (prev.phase === "clues" && st.phase === "vote") impMoment(`<h2 class="imp-m-big">${esc(t("Vote!"))}</h2><p class="imp-m-sub">${esc(t("Who doesn't know the word?"))}</p>`, "vote", 1700, sfx.call);
  if (st.phase === "vote" && st.voted.length > prev.voted.length) sfx.vote();
  if (prev.phase === "vote" && st.phase === "guess") {
    impMoment(`<div class="imp-wanted">${impBigAv(nm(st.accused))}<b>${esc(nm(st.accused))}</b></div><div class="imp-stamp red">${esc(t("Caught!"))}</div><p class="imp-m-sub">${esc(st.accused === meId ? t("One guess at the word steals the round.") : t("…but one right guess steals the round."))}</p>`, "caught", 3200, () => { sfx.drum(); setTimeout(sfx.caught, 760); });
  }
  if (st.phase === "reveal" && prev.phase !== "reveal") {
    const impWin = st.result === "imposter", impN = nm(st.imposter), iWon = impWin === (st.imposter === meId);
    if (prev.phase === "vote") {
      if (st.why === "tie") impMoment(`<h2 class="imp-m-big">${esc(t("Tie vote"))}</h2><p class="imp-m-sub">${esc(t("Nobody is thrown out…"))}</p>`, "tie", 2200, sfx.innocent);
      else impMoment(`<div class="imp-wanted">${impBigAv(nm(st.accused))}<b>${esc(nm(st.accused))}</b></div><div class="imp-stamp blue">${esc(t("Innocent"))}</div><p class="imp-m-sub">${esc(t("Wrong person. The real imposter was…"))}</p>`, "innocent", 3000, () => { sfx.drum(); setTimeout(sfx.innocent, 760); });
    }
    if (prev.phase === "guess" && st.why === "guessed") impMoment(`<p class="imp-m-sub">${esc(t("{name} guessed", { name: impN }))}</p><div class="imp-guessflip ${impWin ? "right" : "wrong"}">${impArtHtml(st.guess, "big")}</div><div class="imp-stamp ${impWin ? "red" : "green"}">${esc(impWin ? t("Right!") : t("Wrong!"))}</div>`, "guessed", 3000, () => { sfx.drum(); setTimeout(impWin ? sfx.caught : sfx.innocent, 760); });
    impMoment(`${impConfetti()}<div class="imp-wanted small">${impBigAv(impN)}<b>${esc(impN)}</b><small>${esc(t("the imposter"))}</small></div><h2 class="imp-m-big">${esc(impWin ? t("The imposter wins") : t("The squad wins"))}</h2><div class="imp-m-word"><small>${esc(t("The word was"))}</small>${impArtHtml(st.secret)}</div>`, `end ${impWin ? "imp" : "squad"}`, 3600, iWon ? sfx.win : sfx.lose);
  }
}
async function viewImposter(room) {
  room = String(room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  if (WV.room === room && WV.game === "imposter" && $("#imp-panel")) { impDraw(); return; }
  wvClose(); WV.game = "imposter"; IMP.queue = []; IMP.pick = null; IMP.q = "";
  view.innerHTML = `<div class="head"><div><h1>${esc(t("Imposter"))}</h1><p class="lede">${esc(t(GAMES.imposter.blurb))}</p></div></div><div id="wv-room" class="wv imp"><div class="note">${esc(t("Joining {r}…", { r: room }))}</div></div>`;
  api("type=wave_ref", 3600000).then(r => { IMP.ref = r; if (WV.st?.game === "imposter") { impReset(); impDraw(); } }).catch(() => {});
  const who = await wvWho();
  if (!who) { view.innerHTML = noSeat("imposter", room); return; }
  WV.who = who; await siteData().catch(() => {}); wvConnect(room);
  const box = $("#wv-room");
  // last five seconds of your clue turn tick quietly
  clearInterval(IMP.iv); IMP.iv = setInterval(() => {
    const st = WV.st; if (!$("#imp-panel") || WV.game !== "imposter") { if (!$("#wv-room")) clearInterval(IMP.iv); return; }
    if (st?.phase !== "clues" || st.current !== st.you) return;
    const left = Math.ceil(IMP_TURN_S - (Date.now() + (IMP.off || 0) - st.turnAt) / 1000);
    if (left > 0 && left <= 5 && left !== IMP.lastTick) { IMP.lastTick = left; play("tick", { vol: 1.7 }); }
  }, 250);
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-imp]"); if (!b) return;
    const k = b.dataset.imp; if (["start", "endvote", "endguess", "skipturn", "lockguess"].includes(k) && wvTwice()) return;
    if (k === "copy") { navigator.clipboard?.writeText(`${location.origin}/imposter/${WV.room}`).then(() => { b.textContent = t("Link copied"); setTimeout(() => b.textContent = t("Copy link"), 1500); }); return; }
    if (k === "vote") { IMP.myVote = b.dataset.id; box.querySelectorAll(".imp-vote button").forEach(x => x.classList.toggle("on", x === b)); return wvSend({ t: "vote", target: b.dataset.id }); }
    if (k === "cat") return wvSend({ t: "settings", category: b.dataset.v });
    if (k === "rounds") return wvSend({ t: "settings", rounds: Number(b.dataset.v) });
    if (k === "tab") { IMP.tab = b.dataset.v; return impPickerGrid(); }
    if (k === "pick") { IMP.pick = b.dataset.v; sfx.vote(); wvSend({ t: "eye", name: IMP.pick }); impPickerGrid(); return; }
    if (k === "lockguess") { if (IMP.pick) wvSend({ t: "guess", text: IMP.pick }); return; }
    if (k === "skipturn") return wvSend({ t: k, id: b.dataset.id });
    wvSend({ t: k });
  });
  box.addEventListener("submit", e => {
    e.preventDefault(); const f = new FormData(e.target);
    if (e.target.matches("[data-imp-clue]")) wvSend({ t: "clue", text: f.get("w") });
  });
  box.addEventListener("input", e => { if (e.target.matches("#imp-q")) { IMP.q = e.target.value; impPickerGrid(); } });
}
function impReset() { ["#imp-role", "#imp-clues", "#imp-panel", "#imp-side"].forEach(s => { const el = $(s); if (el) el._h = null; }); }
function impSet(sel, html) {
  const el = $(sel); if (!el || el._h === html) return false;
  const a = document.activeElement, keep = a && el.contains(a) && a.id ? { id: a.id, v: a.value, s: a.selectionStart } : null;
  el._h = html; el.innerHTML = html;
  if (keep) { const n = document.getElementById(keep.id); if (n) { if (n.value !== undefined && keep.v !== undefined) n.value = keep.v; n.focus(); try { n.setSelectionRange(keep.s, keep.s); } catch (e) {} } }
  return true;
}
function impOnState(m) { const prev = WV.st; WV.st = m; IMP.off = (m.now || Date.now()) - Date.now(); impDraw(prev); try { impEvents(prev, m); } catch (e) { console.error(e); } }
function impOnEye(name) { IMP.eye = name; const el = $("#imp-eye"); if (el) { el.innerHTML = `<small>${esc(t("Looking at"))}</small>${impArtHtml(name)}`; el.classList.remove("pop"); void el.offsetWidth; el.classList.add("pop"); } }
function impDraw(prev) {
  const box = $("#wv-room"), st = WV.st; if (!box || !st || st.game !== "imposter") return;
  if (!$("#imp-panel")) {
    box.innerHTML = `<div class="wv-top"><div><span class="wv-code">${esc(t("Room"))} <b>${esc(WV.room)}</b></span><button class="btn" data-imp="copy" type="button">${esc(t("Copy link"))}</button><button class="btn imp-snd" data-snd type="button" aria-pressed="${SFX.on}"><span>${esc(SFX.on ? t("Sound on") : t("Sound off"))}</span></button><a class="btn link" href="/play">${esc(t("All games"))}</a></div><div class="wv-score" id="imp-round"></div></div>
      <p id="wv-status" class="wv-status" hidden></p>
      <div class="wv-main"><div class="wv-board imp-board"><div id="imp-role"></div><div id="imp-clues"></div><div id="imp-panel" class="wv-panel"></div></div><aside class="wv-side" id="imp-side"></aside></div>`;
  }
  const meId = st.you, online = st.players.filter(p => p.on), nm = id => impName(st, id);
  $("#imp-round").innerHTML = st.round ? `<span>${esc(t("Round"))}</span><b>${st.round}</b>` : "";
  // role card
  const catWord = { heroes: "a hero", items: "an item", mixed: "a hero or an item" }[st.cat || st.category] || "a hero";
  const role = st.phase === "lobby" ? "" : st.phase === "reveal" ? `<div class="imp-role done"><div><small>${esc(t("The word was"))}</small><b>${esc(st.secret || "")}</b><span>${esc(t("{name} was the imposter.", { name: nm(st.imposter) }))}</span></div>${impArtHtml(st.secret)}</div>`
    : st.amImposter ? `<div class="imp-role imp-is"><div><small>${esc(t("Your role"))}</small><b>${esc(t("You're the imposter"))}</b><span>${esc(t("The secret is {what}. Listen to the clues, blend in, and don't get voted out.", { what: t(catWord) }))}</span></div><div class="imp-mask" aria-hidden="true">?</div></div>`
    : `<div class="imp-role"><div><small>${esc(t("The secret word"))}</small><b>${esc(st.secret || "")}</b><span>${esc(t("One of you doesn't know this. Prove you do, without making it easy."))}</span></div>${impArtHtml(st.secret)}</div>`;
  impSet("#imp-role", role);
  // clue board
  const newest = prev && prev.clues && st.clues.length > prev.clues.length ? st.clues[st.clues.length - 1] : null;
  const curRound = st.order.length ? Math.floor(st.turn / st.order.length) : 0, elapsed = Math.max(0, (st.now - st.turnAt) / 1000);
  const clues = st.phase === "lobby" || !st.order.length ? "" : `<div class="imp-clues">${Array.from({ length: st.n }, (_, r) => `<div class="imp-round ${st.phase === "clues" && r > curRound ? "later" : ""}"><small>${esc(t("Clue round {n}", { n: r + 1 }))}</small><ol>${st.order.map(id => {
      const c = st.clues.find(x => x.id === id && x.round === r + 1), now = st.phase === "clues" && st.current === id && curRound === r;
      return `<li class="${now ? "now" : ""} ${c && newest && c.id === newest.id && c.round === newest.round ? "new" : ""} ${st.players.find(p => p.id === id)?.on ? "" : "off"}">${wvAv(nm(id))}<b>${esc(nm(id))}</b><span>${c ? `“${esc(c.text)}”` : now ? `<em class="dots">${esc(t("thinking"))}</em>` : st.phase !== "clues" ? `<em class="skip">${esc(t("skipped"))}</em>` : ""}</span>${now ? `<i class="ring" style="animation-delay:-${elapsed.toFixed(1)}s"></i>` : ""}</li>`; }).join("")}</ol></div>`).join("")}</div>`;
  impSet("#imp-clues", clues);
  // the action panel
  const seg = (k, opts, cur) => `<div class="seg">${opts.map(([v, l]) => `<button type="button" data-imp="${k}" data-v="${v}" aria-pressed="${String(cur) === String(v)}">${esc(t(l))}</button>`).join("")}</div>`;
  const settings = `<div class="imp-set"><label><span>${esc(t("Secret word"))}</span>${seg("cat", [["heroes", "Heroes"], ["items", "Items"], ["mixed", "Both"]], st.category)}</label><label><span>${esc(t("Clues each"))}</span>${seg("rounds", [[1, "1"], [2, "2"], [3, "3"]], st.rounds)}</label></div>`;
  let panel = "";
  if (st.phase === "lobby") panel = `<div class="imp-lobby"><h2>${esc(t(online.length < (st.min || 3) ? "Waiting for the squad" : "Ready when you are"))}</h2>
      <ul class="imp-seats">${online.map(p => `<li class="${p.id === meId ? "me" : ""}">${impBigAv(p.name)}<b>${esc(p.name)}</b></li>`).join("")}${Array.from({ length: Math.max(0, 3 - online.length) }, () => `<li class="empty"><b>?</b></li>`).join("")}</ul>
      <ol class="imp-how"><li>${esc(t("Everyone sees the same secret hero or item, except the imposter."))}</li><li>${esc(t("Take turns giving one-word clues. Too obvious and the imposter catches on."))}</li><li>${esc(t("Vote out who you think is faking. If you catch them, they get one guess at the word."))}</li></ol>
      ${settings}<button class="btn wv-go big" data-imp="start" type="button" ${online.length < (st.min || 3) ? "disabled" : ""}>${esc(online.length < (st.min || 3) ? t("Needs {n} more", { n: (st.min || 3) - online.length }) : t("Deal the cards"))}</button></div>`;
  else if (st.phase === "clues") panel = st.current === meId
    ? `<div class="imp-turn"><h2>${esc(t("Your turn"))}</h2><form class="wv-clue" data-imp-clue><input id="imp-clue" name="w" maxlength="24" placeholder="${esc(t("One word"))}" autocomplete="off" required><button class="btn wv-go" type="submit">${esc(t("Give my clue"))}</button></form><p class="muted">${esc(st.amImposter ? t("Say something that fits what you've heard so far.") : t("Don't say the word itself."))}</p></div>`
    : `<p class="imp-wait">${wvAv(nm(st.current))} ${esc(t("{name} is thinking of a clue…", { name: nm(st.current) }))}</p><button class="btn link" data-imp="skipturn" data-id="${esc(st.current)}" type="button">${esc(t("Skip {name}", { name: nm(st.current) }))}</button>`;
  else if (st.phase === "vote") {
    const voters = st.order.filter(id => st.players.find(p => p.id === id)?.on);
    panel = st.order.includes(meId)
      ? `<h2 class="imp-h">${esc(t("Who's the imposter?"))}</h2><div class="imp-vote">${st.order.filter(id => id !== meId).map(id => `<button type="button" data-imp="vote" data-id="${esc(id)}" class="${IMP.myVote === id && st.voted.includes(meId) ? "on" : ""}">${impBigAv(nm(id))}<b>${esc(nm(id))}</b><span>${st.clues.filter(c => c.id === id).map(c => `“${esc(c.text)}”`).join(" ")}</span></button>`).join("")}</div>
        <div class="imp-votebar"><i style="width:${Math.round(100 * st.voted.length / Math.max(1, voters.length))}%"></i><span>${esc(t("{a} of {b} voted", { a: st.voted.length, b: voters.length }))}${st.voted.includes(meId) ? ` · ${esc(t("you can change your vote until everyone's in"))}` : ""}</span></div><button class="btn link" data-imp="endvote" type="button">${esc(t("Count the votes now"))}</button>`
      : `<p class="imp-wait">${esc(t("The squad is voting…"))}</p>`;
  } else if (st.phase === "guess") {
    const impOn = st.players.find(p => p.id === st.accused)?.on;
    panel = st.amImposter
      ? `<div class="imp-picker"><h2 class="imp-h">${esc(t("You were caught! Pick the secret word"))}</h2><p class="muted">${esc(t("Everyone can see what you're looking at. Get it right and you steal the round."))}</p><div id="imp-grid"></div></div>`
      : `<div class="imp-watch"><p class="imp-wait">${wvAv(nm(st.accused))} ${esc(t("{name} is choosing their guess…", { name: nm(st.accused) }))}</p><div id="imp-eye" class="imp-eye">${IMP.eye ? `<small>${esc(t("Looking at"))}</small>${impArtHtml(IMP.eye)}` : `<small>${esc(t("Watching what they look at"))}</small>`}</div>${!impOn ? `<button class="btn" data-imp="endguess" type="button">${esc(t("They left: end the round"))}</button>` : ""}</div>`;
  } else if (st.phase === "reveal") {
    const impWins = st.result === "imposter", impN = nm(st.imposter);
    const why = st.why === "guessed" ? t(impWins ? "{name} was caught but guessed the word." : "{name} was caught and guessed wrong.", { name: impN })
      : st.why === "tie" ? t("The vote was a tie, so nobody was thrown out.") : st.why === "noguess" ? t("{name} was caught and didn't guess.", { name: impN }) : t("You voted out {name}, who wasn't the imposter.", { name: nm(st.accused) });
    const tally = {}; Object.values(st.votes).forEach(v => tally[v] = (tally[v] || 0) + 1);
    const most = Math.max(1, ...Object.values(tally));
    panel = `<div class="imp-result ${impWins ? "imp" : "squad"}"><b>${esc(impWins ? t("The imposter wins") : t("The squad wins"))}</b><span>${esc(why)}</span></div>
      ${st.why === "guessed" ? `<div class="imp-vs"><div><small>${esc(t("Their guess"))}</small>${impArtHtml(st.guess)}</div><em>${impWins ? "=" : "≠"}</em><div><small>${esc(t("The word"))}</small>${impArtHtml(st.secret)}</div></div>` : ""}
      <ul class="imp-tally">${st.order.map(id => `<li class="${id === st.imposter ? "is-imp" : ""}">${wvAv(nm(id))}<b>${esc(nm(id))}</b><span class="bar"><i style="width:${Math.round(100 * (tally[id] || 0) / most)}%"></i></span><span>${esc(t(tally[id] === 1 ? "{n} vote" : "{n} votes", { n: tally[id] || 0 }))}</span>${id === st.imposter ? `<em>${esc(t("imposter"))}</em>` : "<i></i>"}</li>`).join("")}</ul>
      ${settings}<button class="btn wv-go big" data-imp="start" type="button" ${online.length < (st.min || 3) ? "disabled" : ""}>${esc(t("Next round"))}</button>`;
  }
  if (impSet("#imp-panel", panel) && st.phase === "guess" && st.amImposter) impPickerGrid();
  const needsMe = (st.phase === "clues" && st.current === meId && (!prev || prev.current !== meId || prev.phase !== "clues")) || (prev && prev.phase !== st.phase && ["vote", "guess", "reveal"].includes(st.phase));
  if (needsMe) setTimeout(() => { const pn = $("#imp-panel"); if (!pn) return; const r = pn.getBoundingClientRect(); if (r.top > innerHeight - 160 || r.bottom < 80) pn.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" }); $("#imp-clue")?.focus({ preventScroll: true }); }, 80);
  // players
  const table = st.players.filter(p => p.on || p.pts).sort((a, b) => b.pts - a.pts);
  impSet("#imp-side", `<h3>${esc(t("Players"))}</h3><ul class="wv-players">${table.map(p => `<li class="${p.on ? "on" : "off"}">${wvAv(p.name)}<b>${esc(p.name)}${p.id === meId ? ` <small>${esc(t("you"))}</small>` : ""}</b>${st.phase === "vote" && st.voted.includes(p.id) ? `<em class="ok">${esc(t("voted"))}</em>` : st.phase === "clues" && st.current === p.id ? `<em class="mv">${esc(t("clue"))}</em>` : `<em class="none"></em>`}<span class="pp">${p.pts}</span></li>`).join("")}</ul>
    <p class="wv-rule">${esc(t("Catch the imposter: 1 point each. Imposter gets away or guesses the word: 3 points. Just for fun."))}</p>
    ${st.log.length ? `<h3>${esc(t("Last rounds"))}</h3><ol class="wv-log imp-log">${st.log.slice().reverse().map(l => `<li><span class="lp ${l.result === "imposter" ? "p4" : "p2"}">${l.result === "imposter" ? "✗" : "✓"}</span><span><b>${esc(l.secret || "")}</b><small>${esc(t(l.result === "imposter" ? "{name} got away" : "{name} was caught", { name: l.imposter }))}</small></span></li>`).join("")}</ol>` : ""}`);
}
// the imposter's guess: a searchable wall of hero cards and item tiles
function impPickerGrid() {
  const el = $("#imp-grid"), st = WV.st; if (!el || !st) return;
  if (!IMP.ref) { el.innerHTML = `<p class="muted">${esc(t("Loading heroes and items…"))}</p>`; return; }
  const cat = st.cat || st.category, q = IMP.q.trim().toLowerCase();
  const tabs = cat === "heroes" ? [] : cat === "items" ? [["all", "All"], ["weapon", "Weapon"], ["vitality", "Vitality"], ["spirit", "Spirit"]] : [["all", "All"], ["heroes", "Heroes"], ["weapon", "Weapon"], ["vitality", "Vitality"], ["spirit", "Spirit"]];
  const tab = tabs.some(x => x[0] === IMP.tab) ? IMP.tab : "all";
  let pool = [];
  if (cat !== "items" && (tab === "all" || tab === "heroes")) pool.push(...IMP.ref.heroes.map(h => h.name));
  if (cat !== "heroes" && tab !== "heroes") pool.push(...IMP.ref.items.filter(i => tab === "all" || i.slot === tab).map(i => i.name));
  if (q) pool = pool.filter(n => n.toLowerCase().includes(q));
  if (!$("#imp-q")) el.innerHTML = `<div class="imp-pick-top"><input id="imp-q" type="search" placeholder="${esc(t("Search"))}" value="${esc(IMP.q)}" autocomplete="off"><div id="imp-tabs"></div></div><div class="imp-wall" id="imp-wall"></div><div class="imp-lock" id="imp-lock"></div>`;
  $("#imp-tabs").innerHTML = tabs.length ? `<div class="seg">${tabs.map(([v, l]) => `<button type="button" data-imp="tab" data-v="${v}" aria-pressed="${tab === v}">${esc(t(l))}</button>`).join("")}</div>` : "";
  const wall = $("#imp-wall"), top = wall.scrollTop;
  wall.innerHTML = pool.map(n => `<button type="button" data-imp="pick" data-v="${esc(n)}" class="${IMP.pick === n ? "on" : ""}">${impArtHtml(n)}</button>`).join("") || `<p class="muted">${esc(t("Nothing matches."))}</p>`;
  wall.scrollTop = top;
  const lock = $("#imp-lock"); lock.classList.toggle("ready", !!IMP.pick);
  lock.innerHTML = `${IMP.pick ? impArtHtml(IMP.pick, "mini") : ""}<span>${esc(IMP.pick ? t("Your guess: {w}", { w: IMP.pick }) : t("Tap a card to choose"))}</span><button class="btn wv-go" data-imp="lockguess" type="button" ${IMP.pick ? "" : "disabled"}>${esc(t("Lock in guess"))}</button>`;
}

// ============================================================
// WINTER (html.winter, switched on by SITE_SEASON in worker.js): snow, lights, hats, snowballs
// ============================================================
const WINTER = document.documentElement.classList.contains("winter");
const SNOW = { on: store.get("ffx-snow") !== "off", fall: null };
// a clip or a winning moment has the stage: the snow and the lamps behind it hold still, so that it gets the whole computer
const hush = on => { SNOW.fall?.run(!on && SNOW.on); document.documentElement.classList.toggle("hush", on); };
// ---------- what is painted in a thread of its own (draw.js) ----------
// stage(canvas, "snow" | "gold" | "glow", what it needs to know) hands the canvas over. It paints only while somebody can see it,
// follows the canvas when its size changes, and is thrown away with it. Somebody who asked for less motion gets one still picture.
const HANDS_OVER = "Worker" in window && "OffscreenCanvas" in window && "transferControlToOffscreen" in HTMLCanvasElement.prototype;
let handP = null, handN = 0;
const theHand = () => handP ||= (HANDS_OVER ? Promise.resolve(new Worker(FILES["draw.js"])).then(w => (m, mv = []) => w.postMessage(m, mv)) : addFile("script", { src: FILES["draw.js"] }).then(() => m => self.$draw(m)))
  .then(post => { if (matchMedia("(hover:none)").matches) post({ pace: 28 }); return post; });
function stage(c, kind, tell = () => ({})) {
  const id = ++handN; let post = null, ro = null, io = null, want = true, seen = true;
  const fit = () => { const w = c.clientWidth, h = c.clientHeight; if (w && h) post({ id, size: [w, h, Math.min(devicePixelRatio || 1, Math.max(1, Math.min(2, Math.sqrt(2.4e6 / (w * h)))))], o: tell() }); };
  const end = () => { ro?.disconnect(); io?.disconnect(); post?.({ id, end: true }); post = null; };
  theHand().then(p => {
    if (!c.isConnected) return; post = p; const oc = HANDS_OVER ? c.transferControlToOffscreen() : c; post({ id, kind, canvas: oc, once: calm(), o: tell() }, HANDS_OVER ? [oc] : []);
    ro = new ResizeObserver(() => post && fit()); ro.observe(c); c.fit = () => post && fit();
    io = new IntersectionObserver(es => { if (!c.isConnected) return end(); seen = es.at(-1).isIntersecting; if (!calm()) post?.({ id, run: want && seen }); }, { rootMargin: "80px" }); io.observe(c);
  }).catch(e => console.warn("draw", e));
  return { say: m => post?.({ id, say: m }), run: v => { want = v; post?.({ id, run: want && seen }); }, end };
}
// The letters of an element, cut out of nothing: every word where the page itself has put it. draw.js lets colours run through them.
// The element's own text stays underneath (it can be read, copied and found, and it's there before the colours are)
function lettersOf(el, c) {
  const box = c.getBoundingClientRect(), w = c.clientWidth, h = c.clientHeight; if (!w || !h) return Promise.resolve(null);   // out of sight: they get cut once they can be seen
  const k = box.width / w || 1, q = Math.min(3, devicePixelRatio || 1), s = getComputedStyle(el), m = document.createElement("canvas"); m.width = Math.ceil(w * q); m.height = Math.ceil(h * q);
  const g = m.getContext("2d"), r = document.createRange(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); g.scale(q, q); g.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; if (s.letterSpacing !== "normal" && "letterSpacing" in g) g.letterSpacing = s.letterSpacing;
  const up = g.measureText("Mg").fontBoundingBoxAscent, put = (n, a, b) => { r.setStart(n, a); r.setEnd(n, b); const at = [...r.getClientRects()].filter(x => x.width); if (at.length > 1 && b - a > 1) { for (let i = a; i < b; i++) put(n, i, i + 1); return; } if (at[0]) g.fillText(n.data.slice(a, b), (at[0].left - box.left) / k, (at[0].top - box.top) / k + up); };
  for (let n; (n = walk.nextNode());) for (const x of n.data.matchAll(/\S+/g)) put(n, x.index, x.index + x[0].length);
  return createImageBitmap(m);
}
// colours that run through a name (gold on the legendary stage)
async function runColours(el, o) {
  if (!el || el.querySelector(".run")) return; await document.fonts?.ready; if (!el.isConnected) return;
  const c = document.createElement("canvas"); c.className = "run"; c.setAttribute("aria-hidden", "true"); el.append(c); let cut = await lettersOf(el, c), was = cut ? c.clientWidth : 0;
  return stage(c, "run", () => { if (c.clientWidth && c.clientWidth !== was) { was = c.clientWidth; lettersOf(el, c).then(b => { if (b) { cut = b; c.fit?.(); } }); } return { ...o, cut }; });
}
// each player's own winter colours: their hat, their present
const WCOLOR = { teacup: ["#C9932B", "#FFF3D2"], zes: ["#2B6FA8", "#E8F3FB"], SamaBv: ["#B0302F", "#FBEDEA"], ali: ["#2F7A52", "#EAF6EE"], elyas: ["#7A4AA6", "#F3EAFB"] };
function snowInit() {
  if (!WINTER) return;
  document.body.insertAdjacentHTML("afterbegin", `<canvas class="snowfall" aria-hidden="true"></canvas><div class="lights" aria-hidden="true"></div>`);
  const side = $("#me-chip")?.parentElement;
  // it starts to fall as soon as the page itself is up
  const run = () => { document.documentElement.classList.toggle("snow-off", !SNOW.on); SNOW.fall?.run(SNOW.on); };
  if (!calm()) { const start = () => setTimeout(() => { SNOW.fall = stage($(".snowfall"), "snow", () => ({ flakes: SITE.flakes ?? 1 })); SNOW.fall.run(SNOW.on); }, 60); document.readyState === "complete" ? start() : addEventListener("load", start); }
  // moving the mouse stirs the air a little
  let mx = null, push = 0, due = 0; addEventListener("pointermove", e => { if (e.pointerType !== "mouse") return; if (mx != null) push += (e.clientX - mx) * .004; mx = e.clientX; due ||= setTimeout(() => { due = 0; if (push && SNOW.on) SNOW.fall?.say({ wind: push }); push = 0; }, 40); }, { passive: true });
  if (side) {
    const row = document.createElement("div"); row.className = "mast-tools"; side.prepend(row);
    row.innerHTML = `<button class="snow-btn snd-btn" type="button" data-snd>${SPEAKER}<span></span></button><button class="snow-btn" id="snow-btn" type="button">${FLAKE}<span></span></button>`; row.append($("#me-chip")); sfxPaint(row.querySelector("[data-snd]"));
    const btn = $("#snow-btn"), paint = () => { btn.setAttribute("aria-pressed", String(SNOW.on)); const l = t(SNOW.on ? "Snow on" : "Snow off"); btn.querySelector("span").textContent = l; btn.setAttribute("aria-label", l); btn.title = t(SNOW.on ? "Stop the snow" : "Let it snow"); };
    btn.addEventListener("click", () => { SNOW.on = !SNOW.on; store.set("ffx-snow", SNOW.on ? "" : "off"); play(SNOW.on ? "on" : "off", { late: 2 }); paint(); run(); });
    paint();
  }
  run();
}
// ---- hats: where each picture's head is, as a share of the frame (x, y, width, tilt). An unlisted picture goes without.
const HAT_AT = { "Mina_card": [50, 20, 66, -5], "Pocket_card": [60, 20, 58, 8], "Silver_Gloat": [54, 14, 60, 7], "synth_card": [60, 20, 58, 8], "Doorman_card": [44, 12.5, 60, -9], "Venator_Critical_Health": [55, 17, 58, 6] };
// ---------- Items: the library (every item, what it does, its medal) and the build builder ----------
const ITEM_SLOTS = [["spirit", "Spirit"], ["vitality", "Vitality"], ["weapon", "Weapon"]];
const TIER_MEDAL = { 1: "common", 2: "uncommon", 3: "rare", 4: "legendary" };
const SPIKE_WORD = { weapon: "% weapon damage", vitality: "% bonus health", spirit: " spirit power" };
const IT_SHOP = { slot: "all", tier: 0, q: "", medal: false }, IT_GIFTS = { slot: "all", tier: 0, q: "", medal: false, found: "all" };
let MEDALS_BY_ID = null;
const medalsById = () => MEDALS_BY_ID ? Promise.resolve(MEDALS_BY_ID) : api("type=medal_case", 600000).then(m => (MEDALS_BY_ID = Object.fromEntries((m.badges || []).map(b => [b.id, b])))).catch(() => ({}));
const itemIcon = (x, size = 64) => `<span class="ii s-${x.slot}" style="--sc:${SLOT_COLOR[x.slot] || "#8C7A5B"}">${x.image ? `<img src="${esc(x.image)}" alt="" loading="lazy">` : `<b>${esc(x.name.split(/\s+/).map(w => w[0]).join("").slice(0, 3))}</b>`}<i>${"◆".repeat(x.tier || 0)}</i></span>`;
const costTxt = c => c == null ? "—" : n(c);
// the winter event: Valve runs it from 10 December 2026 to 12 January 2027, 22:00 UTC
const EVENT = { from: Date.UTC(2026, 11, 10) / 1000, to: rule("event_to", Date.UTC(2027, 0, 12, 22) / 1000) };
const eventLeft = () => { const s = EVENT.to - Date.now() / 1000, d = Math.floor(s / 86400), h = Math.floor(s / 3600);
  return s <= 0 ? "" : d >= 1 ? t(d === 1 ? "1 day left" : "{n} days left", { n: d }) : t(h === 1 ? "1 hour left" : "{n} hours left", { n: Math.max(1, h) }); };
const eventEnds = () => new Date(EVENT.to * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
const isGift = x => /\/seasonal\/christmas\//.test(x?.image || "");
const ITEMS_LEDE = { build: "Make builds like the game's own, see what they cost and which bonuses they unlock, and send them to anyone.",
  gifts: "The winter event's own items and what each one does. The faces are who in the squad has played with it.",
  broker: "What we took from the Broker, and how those games went.",
  lib: "Every item in the shop and what it does. The ones with a stamp are the item on that medal." };
function itemsTabs(cur) {
  const tab = (key, href, full, short) => `<a href="${href}" ${cur === key ? 'aria-current="page"' : ""}><span class="lg">${esc(t(full))}</span><span class="sm">${esc(t(short))}</span></a>`;
  return `<div class="head"><div><h1>${esc(t("Items"))}</h1><p class="lede">${esc(t(ITEMS_LEDE[cur] || ITEMS_LEDE.lib))}</p></div></div>
    <nav class="subtabs it-tabs" aria-label="${esc(t("Items"))}">${tab("lib", "/items", "Item library", "Library")}${tab("gifts", "/items/christmas", "Christmas items", "Christmas")}${tab("broker", "/items/broker", "The Broker", "Broker")}${tab("build", "/items/build", "Build builder", "Builds")}</nav>`;
}
function itemFilters(st, extra = "") {
  return `<div class="it-bar"><input class="it-q" type="search" placeholder="${esc(t("Search items"))}" value="${esc(st.q)}" aria-label="${esc(t("Search items"))}">
    <div class="seg" role="group">${[["all", "All"], ...ITEM_SLOTS].map(([v, l]) => `<button type="button" data-f="slot" data-v="${v}" aria-pressed="${st.slot === v}" ${v !== "all" ? `style="--sc:${SLOT_COLOR[v]}"` : ""}>${esc(t(l))}</button>`).join("")}</div>
    <div class="seg" role="group">${[0, 1, 2, 3, 4, 5].map(v => `<button type="button" data-f="tier" data-v="${v}" aria-pressed="${st.tier === v}">${v ? `T${v}` : esc(t("Every tier"))}</button>`).join("")}</div>${extra}</div>`;
}
const itemMatch = (x, st) => (st.slot === "all" || x.slot === st.slot) && (!st.tier || x.tier === st.tier) && (!st.medal || ITEM_MEDAL[x.name]) && (!st.q || `${x.name} ${x.desc}`.toLowerCase().includes(st.q.toLowerCase()));
// ---------- the Broker's Christmas gifts (from 22 Dec 2026): who took what, and how it went ----------
async function viewBroker() {
  view.innerHTML = itemsTabs("broker") + `<div id="bk">${skeleton(3, 160)}</div>`;
  const [b] = await Promise.all([api("type=broker", 300000), itemLib(), siteData()]);
  const box = $("#bk"); if (!box) return;
  if (!b.games) { box.innerHTML = `<div class="note">${esc(t("Nobody in the squad has a game with a Broker gift yet."))}</div>`; return; }
  const byId = Object.fromEntries(b.items.map(x => [x.id, x])), face = nm => img(thumb(photoOf(nm), 72, 72), nm), wl = x => L(`${x.w}–${x.l}`);
  const btn = (x, inner, cls) => `<button type="button" class="${cls}" data-item="${x.id}" style="--sc:${SLOT_COLOR[x.slot] || "#8C7A5B"}">${itemIcon(x)}${inner}</button>`;
  const P = b.players.filter(p => p.games).sort((a, c) => c.games - a.games);
  box.innerHTML = `<div class="bk-top"><div><b>${n(b.games)}</b><small>${esc(t("games with gifts"))}</small></div><div><b>${b.items.length}<i>/${b.total}</i></b><small>${esc(t("gifts tried"))}</small></div><div><b>${esc(b.items[0].name)}</b><small>${esc(t("taken most, {n} times", { n: b.items[0].n }))}</small></div></div>
    <h2 class="bk-h">${esc(t("Favourite gifts"))}</h2>
    <div class="bk-ppl">${P.map(p => `<section class="bk-p"><header>${face(p.name)}<div><b>${esc(p.name)}</b><small>${wl(p)} · ${esc(t(p.games === 1 ? "1 game" : "{n} games", { n: p.games }))}</small></div></header>
      ${p.gifts.slice(0, 4).map(g => { const x = byId[g.id]; return btn(x, `<span><b>${esc(x.name)}</b><small>×${g.n} · ${wl(g)}</small></span>`, "bk-g"); }).join("")}</section>`).join("")}</div>
    <h2 class="bk-h">${esc(t("Every gift we've taken"))}</h2>
    <div class="bk-all">${b.items.map(x => btn(x, `<span><b>${esc(x.name)}</b><small>×${x.n} · ${wl(x)}</small></span><span class="bk-who">${Object.keys(x.who).map(face).join("")}</span>`, "bk-g")).join("")}</div>
    ${b.untried.length ? `<h2 class="bk-h">${esc(t("Nobody has tried these"))}</h2><div class="bk-un">${b.untried.map(x => btn(x, `<span>${esc(x.name)}</span>`, "bk-u")).join("")}</div>` : ""}
    <p class="muted" style="margin-top:16px">${esc(t("Ranked and unranked games since 22 December. The record is how the games with that gift went; a handful of games doesn't prove a gift is good or bad."))}</p>`;
  box.onclick = e => { const c = e.target.closest("[data-item]"); if (c) openItem(c.dataset.item); };
}
// The list is a shop with three shelves next to each other: spirit on the left, vitality in the middle, weapon on the right. Every
// line is as high as the next one, so the shelves run in step; inside a price the items stand in the order of the alphabet.
const SHELVES = [["spirit", "Spirit", `<path d="M12 1.500c1.200 4.200 6.900 6.100 6.900 12.400A6.900 6.900 0 0 1 12 21a6.900 6.900 0 0 1-6.900-7.100c0-3 1.500-5 3.100-6.500.200 1.500.700 2.500 1.700 3.200C9.800 6.900 10.300 4 12 1.500zM12 18.600a3 3 0 0 0 3-3.200c0-2-1.700-2.900-2.400-4.700-1.500 1.600-3.600 2.600-3.600 4.900a3 3 0 0 0 3 3z"/>`],
  ["vitality", "Vitality", `<path d="M12 21.500C5.500 16.700 1.800 13.300 1.800 8.900A5.400 5.400 0 0 1 7.200 3.400c2 0 3.700 1 4.800 2.700 1.100-1.700 2.800-2.700 4.800-2.700a5.400 5.400 0 0 1 5.400 5.500c0 4.400-3.700 7.800-10.200 12.600zM10.600 8v2.600H8v2.800h2.600V16h2.800v-2.600H16v-2.800h-2.600V8z"/>`],
  ["weapon", "Weapon", `<path d="M3.200 20.800l3.600-.600 1.900-1.900-3-3-1.900 1.900zM6.800 14.200l3 3L18 9c2.200-2.200 3-5 3-7-2 0-4.800.800-7 3z"/>`]];
// a little postage stamp: this item is the one on a medal
const STAMP_MINI = `<path class="p" fill-rule="evenodd" d="M0 0${"h.8a1.200 1.200 0 0 0 2.400 0h.8".repeat(5)}${"v.8a1.200 1.200 0 0 0 0 2.400v.8".repeat(6)}${"h-.8a1.200 1.200 0 0 0-2.400 0h-.8".repeat(5)}${"v-.8a1.200 1.200 0 0 0 0-2.400v-.8".repeat(6)}z"/><path class="f" d="M3 3h14v18H3z"/><path class="p" d="M10 5.600l1.700 3.900 4.200.400-3.200 2.800 1 4.100L10 14.600l-3.700 2.200 1-4.100-3.200-2.800 4.200-.400z"/>`;
const shelfRow = (x, more) => { const mid = ITEM_MEDAL[x.name], tm = mid && (MEDALS_BY_ID?.[mid]?.tier || TIER_MEDAL[x.tier]);
  return `<li><button type="button" class="sl-it" data-item="${x.id}"><span class="sl-pic">${x.image ? `<img src="${esc(x.image)}" alt="" loading="lazy" decoding="async">` : `<b>${esc(x.name.split(/\s+/).map(w => w[0]).join("").slice(0, 3))}</b>`}</span><span class="sl-tx"><b>${esc(x.name)}</b><em>${esc(x.desc || x.stats.slice(0, 2).map(s => `${s[1]} ${s[0]}`).join(", "))}</em></span><span class="sl-end">${x.active ? `<span class="sl-act">${esc(t("Active"))}</span>` : ""}${tm ? `<svg class="sl-st ${tm}" viewBox="0 0 20 24" role="img" aria-label="${esc(t("On a medal"))}">${STAMP_MINI}</svg>` : ""}${more}</span></button></li>`; };
async function viewItems(gifts = false) {
  const mine = token; view.innerHTML = itemsTabs(gifts ? "gifts" : "lib") + `<div id="it-body"><div class="skel" style="height:300px"></div></div>`;
  const [lib, b] = await Promise.all([itemLib(), gifts ? api("type=broker", 300000).catch(() => null) : null, medalsById(), siteData().catch(() => null)]);
  const body = $("#it-body"); if (!body || mine !== token) return;
  // who has played with a Christmas item (by name: some items exist twice in the game's files)
  const who = Object.fromEntries((b?.items || []).map(x => [x.name, x])), all = lib.items.filter(x => isGift(x) === gifts), IT = gifts ? IT_GIFTS : IT_SHOP;
  const faces = x => gifts && who[x.name] ? `<span class="sl-who" ${tip(`${Object.entries(who[x.name].who).sort((p, q) => q[1] - p[1]).map(([nm, k]) => `${esc(nm)} <b>${n(k)}</b>`).join("<br>")}`)}>${Object.entries(who[x.name].who).sort((p, q) => q[1] - p[1]).slice(0, 3).map(([nm]) => img(thumb(photoOf(nm), 56, 56), nm)).join("")}<small>${L(`${who[x.name].w}–${who[x.name].l}`)}</small></span>` : "";
  const draw = () => {
    const list = all.filter(x => itemMatch(x, IT) && (!gifts || IT.found === "all" || (IT.found === "yes") === !!who[x.name])).sort((p, q) => p.tier - q.tier || p.name.localeCompare(q.name)), tiers = [...new Set(list.map(x => x.tier))], cols = SHELVES.filter(s => IT.slot === "all" || s[0] === IT.slot);
    body.querySelector(".sl-shop")?.remove();
    body.insertAdjacentHTML("beforeend", `<div class="sl-shop ${cols.length === 1 ? "one" : ""}">${tiers.length ? `<div class="sl-heads">${cols.map(([k, nm, ic]) => `<h2 class="s-${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg>${esc(t(nm))}<small>${n(list.filter(x => x.slot === k).length)}</small></h2>`).join("")}</div>`
      + tiers.map(tr => { const xs = list.filter(x => x.tier === tr), cost = xs[0].cost, md = !gifts && TIER_MEDAL[tr];
        return `<section class="sl-tier" aria-label="${esc(t("Tier {n}", { n: tr }))}"><header><b>${cost > 9000 ? esc(t("Street Brawl")) : esc(costTxt(cost))}</b>${cost > 9000 ? "" : `<span>${esc(t("souls"))}</span>`}<small>${esc(md ? t("Tier {n}, like the {m} medals", { n: tr, m: t(TIER_NAME[md]) }) : t("Tier {n}", { n: tr }))}</small></header>
          <div class="sl-cols">${cols.map(([k, nm]) => { const ys = xs.filter(x => x.slot === k); return `<ul class="sl s-${k}" aria-label="${esc(t(nm))}">${ys.map(x => shelfRow(x, faces(x))).join("") || `<li class="sl-no">${esc(t("None at this price"))}</li>`}</ul>`; }).join("")}</div></section>`; }).join("") : `<div class="note">${esc(t("No items match."))}</div>`}</div>`);
  };
  const names = new Set(all.map(x => x.name)), tried = [...names].filter(nm => who[nm]).length, left = eventLeft();
  body.innerHTML = (gifts ? `<div class="ev-bar"><b>${esc(t("{a} of {b} played", { a: tried, b: names.size }))}</b><span>${esc(t("by the squad since 22 December"))}</span>${left ? `<span class="ev-left">${esc(t("Event ends {d}: {left}", { d: eventEnds(), left }))}</span>` : `<span class="ev-left">${esc(t("The event is over"))}</span>`}</div>` : "")
    + itemFilters(IT, gifts ? `<div class="seg" role="group">${[["all", "All"], ["yes", "Played"], ["no", "Not yet"]].map(([v, l]) => `<button type="button" data-f="found" data-v="${v}" aria-pressed="${IT.found === v}">${esc(t(l))}</button>`).join("")}</div>` : `<label class="it-check"><input type="checkbox" data-f="medal" ${IT.medal ? "checked" : ""}> ${esc(t("Only items on a medal"))}</label>`);
  draw();
  wireItemFilters(body, IT, draw);
  body.addEventListener("click", e => { const c = e.target.closest("[data-item]"); if (c) openItem(c.dataset.item); });
}
function wireItemFilters(box, st, draw) {
  let qt;
  box.addEventListener("input", e => { if (e.target.matches(".it-q")) { clearTimeout(qt); qt = setTimeout(() => { st.q = e.target.value; draw(); }, 150); } });
  box.addEventListener("change", e => { if (e.target.matches('[data-f="medal"]')) { st.medal = e.target.checked; draw(); } });
  box.addEventListener("click", e => { const b = e.target.closest("button[data-f]"); if (!b) return; st[b.dataset.f] = b.dataset.f === "tier" ? Number(b.dataset.v) : b.dataset.v; b.parentElement.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); draw(); });
}
// one item, in full
async function openItem(id) {
  const x = ITEM_BY_ID[String(id)]; if (!x) return;
  await medalsById();
  const mid = ITEM_MEDAL[x.name], md = mid && MEDALS_BY_ID?.[mid];
  const dlg = document.createElement("dialog"); dlg.className = "it-dlg";
  dlg.innerHTML = `<button type="button" class="it-x" aria-label="${esc(t("Close"))}">×</button>
    <div class="it-hero" style="--sc:${SLOT_COLOR[x.slot]}">${itemIcon(x)}<div><h2>${esc(x.name)}</h2><p>${esc(t(ITEM_SLOTS.find(s => s[0] === x.slot)?.[1] || ""))} · ${esc(t("Tier {n}", { n: x.tier }))} · <b>${esc(t("{c} souls", { c: costTxt(x.cost) }))}</b>${x.active ? ` · <span class="it-act">${esc(t("Active"))}</span>` : ""}</p></div></div>
    ${x.desc ? `<p class="it-desc">${esc(x.desc)}</p>` : ""}
    ${x.stats.length ? `<dl class="it-stats">${x.stats.map(([l, v, innate]) => `<div class="${innate ? "innate" : ""}"><dt>${esc(l)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
    ${(x.from || []).length || (x.into || []).length ? `<div class="it-tree">${(x.from || []).map(c => ITEM_BY_ID[c]).filter(Boolean).map(c => `<button type="button" data-goto="${c.id}" style="--sc:${SLOT_COLOR[c.slot]}">${itemIcon(c)}<span><small>${esc(t("Built from"))}</small><b>${esc(c.name)}</b><em>${esc(t("saves {n} if you own it", { n: n(c.cost || 0) }))}</em></span></button>`).join("")}${(x.into || []).map(c => ITEM_BY_ID[c]).filter(Boolean).map(c => `<button type="button" data-goto="${c.id}" style="--sc:${SLOT_COLOR[c.slot]}">${itemIcon(c)}<span><small>${esc(t("Upgrades into"))}</small><b>${esc(c.name)}</b><em>${esc(t("Tier {n} · {c} souls", { n: c.tier, c: costTxt(c.cost) }))}</em></span></button>`).join("")}</div>` : ""}
    ${mid ? `<a class="it-onmedal" href="/medals/${TIER_MEDAL[x.tier]}">${medalArt(TIER_MEDAL[x.tier], "have", "", md?.cat || "", mid)}<span><small>${esc(t("The item on this medal"))}</small><b>${esc(medalName(mid, md?.name || mid))}</b><em>${esc(medalHow(mid, md?.how || ""))}</em></span></a>` : ""}
    ${isGift(x) ? `<p class="muted" style="margin:14px 0 0">${esc(t("Only in the winter event, which ends {d}.", { d: eventEnds() }))}</p>` : `<div class="row"><a class="btn wv-go" href="/items/build/edit?add=${x.id}">${esc(t("Add to my build"))}</a></div>`}`;
  document.body.appendChild(dlg); dlg.showModal();
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("click", e => { const g = e.target.closest("[data-goto]"); if (g) { dlg.close(); return openItem(g.dataset.goto); } if (e.target === dlg || e.target.closest(".it-x") || e.target.closest("a")) dlg.close(); });
}

function openHeroPick(lib, done) {
  const dlg = document.createElement("dialog"); dlg.className = "it-dlg hero-dlg";
  dlg.innerHTML = `<button type="button" class="it-x" aria-label="${esc(t("Close"))}">×</button><h2>${esc(t("Pick a hero"))}</h2><div class="hero-grid">${lib.heroes.map(h => `<button type="button" data-h="${h.id}" class="${h.id === BE?.b.hero ? "on" : ""}">${img(thumb(h.card || h.image, 160, 200), h.name)}<span>${esc(h.name)}</span></button>`).join("")}</div>`;
  document.body.appendChild(dlg); dlg.showModal();
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("click", e => { const b = e.target.closest("[data-h]"); if (b) { done(Number(b.dataset.h)); dlg.close(); } else if (e.target === dlg || e.target.closest(".it-x")) dlg.close(); });
}


async function viewWavelength(soft, room) {
  const intro = `<div class="head"><div><h1>${esc(t("Wavelength"))}</h1><p class="lede">${esc(t("One of you sees where the target is between two ideas and gives a hint. Everyone else turns their own needle to where they think it points. The closer you land, the more points you get."))}</p></div></div>`;
  room = String(room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  siteData().catch(() => {});
  if (!room) {
    wvClose();
    view.innerHTML = intro + `<div class="wv-lobby">
      <div class="wv-card-big squad"><h2>${esc(t("The squad table"))}</h2><p>${esc(t("The squad's own game. Just click in: no code, no password."))}</p><a class="btn wv-go" href="/wavelength/SQUAD">${esc(t("Join the squad table"))}</a></div>
      <div class="wv-card-big"><h2>${esc(t("Games going on now"))}</h2><div id="wv-rooms"><p class="muted">${esc(t("Looking…"))}</p></div>
        <button class="btn link" type="button" id="wv-new">${esc(t("Or start a separate table"))}</button></div>
      <div class="wv-card-big how"><h2>${esc(t("How a round goes"))}</h2><ol><li>${esc(t("The psychic sees a card, like “Hero who'd survive a zombie outbreak ↔ Hero who'd be bitten first”, and a hidden target on the dial."))}</li><li>${esc(t("They give one hint, like “Wraith”."))}</li><li>${esc(t("Everyone else drags their own needle and locks it in. The psychic watches every needle move."))}</li><li>${esc(t("When everyone has locked in, the target is shown: 4 points for a bullseye, then 3, then 2 (the zones are narrow). The psychic gets the average, so good hints pay."))}</li><li>${esc(t("The psychic role moves round the table every round."))}</li></ol></div></div>`;
    $("#wv-new").addEventListener("click", () => navigate(`/wavelength/${wvCode()}`));
    const load = async () => {
      const el = $("#wv-rooms"); if (!el) return;
      try {
        const r = await (await fetch("/wavelength/rooms", { cache: "no-store" })).json();
        el.innerHTML = r.rooms?.length ? `<ul class="wv-roomlist">${r.rooms.map(x => `<li><a href="/wavelength/${esc(x.code)}"><b>${esc(x.code === "SQUAD" ? t("Squad table") : t("Table {c}", { c: x.code }))}</b><span>${esc(x.players.join(", "))}</span><small>${esc(x.phase === "lobby" ? t("waiting to start") : t("round {n}", { n: x.round }))}</small><em>${esc(t("Join"))}</em></a></li>`).join("")}</ul>`
          : `<p class="muted">${esc(t("Nobody is playing right now. Join the squad table and send the link."))}</p>`;
      } catch (e) { el.innerHTML = `<p class="muted">${esc(t("Couldn't load the list."))}</p>`; }
    };
    load(); const iv = setInterval(() => { if (!$("#wv-rooms")) clearInterval(iv); else load(); }, 8000);
    return;
  }
  if (WV.room === room && WV.game === "wavelength" && $("#wv-room")) { wvDraw(); return; }
  wvClose(); WV.game = "wavelength";
  view.innerHTML = intro + `<div id="wv-room" class="wv"><div class="note">${esc(t("Joining {r}…", { r: room }))}</div></div><section id="wv-ref" class="wv-ref"></section>`;
  wvRef($("#wv-ref"));
  const who = await wvWho();
  if (!who) { view.innerHTML = noSeat("wavelength", room); return; }
  WV.who = who; await siteData().catch(() => {}); wvConnect(room);
  $("#wv-room").addEventListener("click", async e => {
    const b = e.target.closest("[data-wv]"); if (!b || wvTwice()) return;
    const k = b.dataset.wv;
    if (k === "copy") { navigator.clipboard?.writeText(`${location.origin}/wavelength/${WV.room}`).then(() => { b.textContent = t("Link copied"); setTimeout(() => b.textContent = t("Copy link"), 1500); }); }
    else if (k === "reset") { if (b.dataset.sure === "1") return wvSend({ t: "reset" }); b.dataset.sure = "1"; b.textContent = t("Sure? Everybody goes back to 0"); setTimeout(() => { if (b.isConnected) { b.dataset.sure = ""; b.textContent = t("New game (scores to 0)"); } }, 3000); }
    else if (k === "lock") wvSend({ t: "lock", v: WV.mine });
    else wvSend({ t: k });
  });
  $("#wv-room").addEventListener("submit", e => { if (!e.target.matches("[data-wv-form]")) return; e.preventDefault(); wvSend({ t: "clue", text: new FormData(e.target).get("clue") }); });
}

// the free-plan limits, from ?type=health: green until something gets close
let HEALTH_HTML = "";
async function benchHealth() {
  const box = $("#health"); if (!box) return;
  try {
    const h = await (await fetch("/?type=health", { cache: "no-store" })).json(), u = h.usage || {};
    const bar = (label, used, limit, note) => { const pc = limit ? Math.min(100, 100 * used / limit) : 0; return `<div class="hl ${pc >= 80 ? "bad" : pc >= 50 ? "warn" : ""}"><div class="hl-top"><b>${esc(t(label))}</b><span>${L(`${n(used ?? 0)} / ${n(limit)}`)}</span></div><i><s style="width:${pc.toFixed(1)}%"></s></i><small>${esc(t(note))}</small></div>`; };
    const rows = u.configured === false ? `<div class="note">${esc(u.how || "")}</div>` : [
      u.kv_today_utc ? bar("Saves today (KV writes)", u.kv_today_utc.writes_deletes_lists, u.kv_today_utc.limit, "Resets at 3 am Saudi time. Saves fail at the limit.") : "",
      u.wavelength_today_utc ? bar("Wavelength today", u.wavelength_today_utc.requests, u.wavelength_today_utc.limit, "Durable Object requests, resets daily.") : "",
      u.memories_this_month ? bar("Memories uploads this month (R2 writes)", u.memories_this_month.writes, u.memories_this_month.write_limit, "Resets on the 1st.") : "",
      h.memories ? "" : "",
      u.worker_last_24h ? `<div class="hl"><div class="hl-top"><b>${esc(t("Worker, last 24 h"))}</b><span>${esc(t("slowest runs {ms} ms of CPU", { ms: u.worker_last_24h.cpu_p99_ms }))}</span></div><small>${esc(Object.entries(u.worker_last_24h.by_status || {}).map(([k2, v]) => `${k2}: ${n(v)}`).join(" · "))}</small></div>` : ""
    ].join("");
    box.innerHTML = `<h2 class="bench-h">${esc(t("Site health"))}</h2>${(u.warnings || []).length ? `<div class="note bad">${u.warnings.map(esc).join("<br>")}</div>` : `<p class="ok-line">${esc(t("Everything is inside the free limits."))}</p>`}<div class="hl-grid">${rows}</div>${u.error || u.extra_error ? `<p class="muted">${esc(u.error || u.extra_error)}</p>` : ""}`;
    HEALTH_HTML = box.innerHTML;
  } catch (e) { box.querySelector(".muted").textContent = t("Couldn't reach the health check."); }
}
async function viewTest() {
  const [d, m] = await Promise.all([siteData(), api("type=medal_case", 120000).catch(() => null)]);
  if (!benchWho) benchWho = d.players[0]?.name || "";
  const games = d.games || [];
  const pickGames = [games.find(g => g.result === "win"), games.find(g => g.result === "loss"), games.slice().sort((a, b) => b.rows.length - a.rows.length)[0]].filter(Boolean)
    .filter((g, i, a) => a.indexOf(g) === i);
  const medalPicks = m ? TIERS.flatMap(tr => { const all = m.badges.filter(b => b.tier === tr); const mine = all.find(b => b.players[benchWho]?.times), not = all.find(b => !b.players[benchWho]?.times); return [mine, not].filter(Boolean); }) : [];
  const draw = () => {
    view.innerHTML = `<div class="head"><div><h1>${esc(t("Test bench"))}</h1><p class="lede">${esc(t("Every rank plaque, game slip and medal state in one place. The ranks here are made up; nothing on this page changes real data."))}</p></div></div><p class="row"><a class="btn" href="/play/questions">${esc(t("Wavelength questions"))}</a></p>
      <section class="health" id="health">${HEALTH_HTML || `<h2 class="bench-h">${esc(t("Site health"))}</h2><div class="muted">${esc(t("Checking Cloudflare's free-plan limits…"))}</div>`}</section>
      <h2 class="bench-h">${esc(t("Rank plaques"))}</h2>
      <div class="toolbar"><div class="filters" role="group" aria-label="${esc(t("Sub-rank"))}">${[1, 2, 3, 4, 5, 6].map(s => `<button type="button" data-sub="${s}" aria-pressed="${s === benchSub}">${esc(t("Sub-rank {n}", { n: s }))}</button>`).join("")}</div>
        <div class="pick">${d.players.map(p => `<a href="#" data-benchwho="${esc(p.name)}" ${p.name === benchWho ? 'aria-current="page"' : ""}>${img(thumb(p.photo, 56, 56), p.name)}${esc(p.name)}</a>`).join("")}</div></div>
      <p class="muted bench-tip">${esc(t("Phantom and up move and crack the box; everything below stays still. Open any rank inside {name}'s real profile to see it in place.", { name: benchWho }))}</p>
      <div class="bench-ranks">${RANK_TIERS.map((nm, i) => `<div class="bench-rank">${rankShow({ rank: fakeRank(`${nm} ${benchSub}`) })}
        <a class="btn" href="/p/${slug(benchWho)}?rank=${encodeURIComponent(`${nm} ${benchSub}`)}">${esc(t("In {name}'s profile", { name: benchWho }))}</a></div>`).join("")}</div>
      <h2 class="bench-h">${esc(t("Squad game slips"))}</h2>
      <p class="muted bench-tip">${esc(t("A recent win, a recent loss and the biggest squad game, full size and compact."))}</p>
      <div class="games">${pickGames.map(g => gameSlip(g)).join("")}</div>
      <div class="games" style="margin-top:14px">${pickGames.map(g => gameSlip(g, true)).join("")}</div>
      ${medalPicks.length ? `<h2 class="bench-h">${esc(t("Medals"))}</h2><p class="muted bench-tip">${esc(t("One medal {name} has and one they don't, for each tier.", { name: benchWho }))}</p>
        <div class="medals">${medalPicks.map(b => medalTile(b, benchWho)).join("")}</div>` : ""}
      <h2 class="bench-h">${esc(t("Other pages"))}</h2>
      <div class="row">${[["/weekly", "The Weekly (newspaper)"], ["/weekly/current", "This week so far"], ["/boards", "Boards"], ["/memories", "Memories"], ["/medals", "Medals"]].map(([h, l]) => `<a class="btn" href="${h}">${esc(t(l))}</a>`).join("")}</div>`;
    view.querySelectorAll("[data-sub]").forEach(b => b.addEventListener("click", () => { benchSub = +b.dataset.sub; draw(); }));
    view.querySelectorAll("[data-benchwho]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); benchWho = a.dataset.benchwho; draw(); }));
    view.querySelectorAll(".rank-show").forEach(startRankFx);
  };
  draw(); benchHealth();
}

// ---------- router: real addresses (fairfaxstats.com/weekly, /p/teacup/medals …) ----------
// ---------- party: Whose game? A real game from the ledger, one clue at a time ----------
// The clues get easier as they go, and the order comes from our own games (Dec 2026): over 2,000 of the
// squad's games, how often a guess built on only what's shown picks the right one of the five (20% is a
// blind guess): 3 items from the build 53% · 6 items 66% · the whole build with K/D/A and souls 75% ·
// when and with whom 81% · the hero 84%. The hero alone is 72%, the strongest single clue, so it's last.
// The first items are the cheapest of their final build: they give the least away. Guess early for more points.
// for the office's guest book: after the first answer, now and then, at the end, and when somebody leaves in the middle of it
function wgTell(leaving) {
  const q = WG.log.length; if (!WG.run || !q || WG.told === q) return; WG.told = q; const b = JSON.stringify({ run: WG.run, q, ok: WG.right, pts: WG.score });
  try { if (!leaving || !navigator.sendBeacon?.("/play/log", b)) fetch("/play/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: b, keepalive: true }).catch(() => {}); } catch (e) {}
}
// @part party
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") wgTell(true); });
const WG = { rounds: 10, round: 0, score: 0, right: 0, streak: 0, cur: null, next: null, done: false, log: [] }, WG_BEST = "ffx-whose-best";
const WG_CLUES = ["Three items from their build", "Three more items", "The whole build, K/D/A and souls", "When, and with whom", "The hero"];
const wgSteps = () => WG_CLUES.length;
const wgWorth = c => wgSteps() - c.step + 1;   // 5 points at the first clue, 1 at the last
const wgBestKey = () => "ffx-whose-pts-normal";
let WG_POOL = null;
async function wgPool(d) {
  if (WG_POOL) return WG_POOL;
  const hs = await Promise.all(d.players.map(p => hxAll(p.name).catch(() => null)));
  WG_POOL = d.players.map((p, i) => ({ p, h: hs[i], ids: new Set(hs[i] ? hs[i].rows.map(r => r.id) : []), rows: hs[i] ? hs[i].rows.filter(r => (r.mode === 0 || r.mode === 1) && !r.ns && r.start && r.k + r.d + r.a > 0) : [] })).filter(x => x.rows.length);
  return WG_POOL;
}
function wgPick(pool) {
  // every player equally likely, so the one with the most games isn't always the answer
  const who = pool[Math.floor(Math.random() * pool.length)], recent = who.rows.filter(r => r.start > Date.now() / 1000 - 400 * 86400);
  const list = recent.length > 30 ? recent : who.rows, r = list[Math.floor(Math.random() * list.length)];
  return { who: who.p, r, hero: who.h.heroes[r.hero] || [], mates: pool.filter(x => x !== who && x.ids.has(r.id)).length, step: 1 };
}
// a game whose build is on record (the match report has their final items); a few tries, then whatever we have
async function wgNext(pool) {
  let c = null;
  for (let i = 0; i < 5; i++) {
    c = wgPick(pool);
    try { const md = await api(`type=match_data&match_id=${c.r.id}`, 3600000); c.items = ((md.players || []).find(p => p.id === String(c.who.id))?.items || []).filter(x => x.name); } catch (e) { c.items = []; }
    if (c.items.length >= 6) break;
  }
  if (c.items.length < 6) c.step = 3;   // no build to show: start at the stats
  c.byCost = c.items.slice().sort((a, b) => (a.cost || 0) - (b.cost || 0) || (a.s ?? 0) - (b.s ?? 0));
  return c;
}
const wgBuyOrder = list => list.slice().sort((a, b) => (a.s ?? 1e9) - (b.s ?? 1e9));
function wgCard(c, answered) {
  const r = c.r, hero = c.hero, open = answered ? 99 : c.step, heroOn = answered || open >= 5;
  const art = (r.won ? hero[2] : hero[3]) || hero[1], g = r.rating != null ? gradeOf(r.rating) : null, statsOn = open >= 3;
  const items = list => `<div class="wg-items">${wgBuyOrder(list).map(x => itemTile(x)).join("")}</div>`;
  const named = list => `<div class="wg-items named">${wgBuyOrder(list).map(x => `<span class="wg-itm">${itemTile(x)}<span>${esc(x.name)}</span></span>`).join("")}</div>`;
  const clue = (n, body) => {
    if (n > wgSteps() && !answered) return "";
    const on = open >= n;
    return `<div class="wg-clue ${on ? "on" : ""}" style="--i:${n}"><small>${esc(t("Clue {n}", { n }))} · ${esc(t(WG_CLUES[n - 1]))}</small>${on ? body() : `<span class="wg-lock">${esc(t("Not yet"))}</span>`}</div>`;
  };
  const when = new Date(r.start * 1000);
  return `<div class="wg-card ${statsOn ? (r.won ? "won" : "lost") : "veiled"}">
    <div class="wg-art ${heroOn ? "" : "blank"}">${heroOn ? img(thumb(art, 360), hero[0] || "") : `<b class="wg-qm" aria-hidden="true">?</b>`}${statsOn ? `<span class="wg-res">${esc(t(r.won ? "Win" : "Loss"))}</span>` : ""}</div>
    <div class="wg-info">
      <div class="wg-hero">${heroOn ? `<b>${esc(hero[0] || "?")}</b>` : `<b class="wg-mys">${esc(t("Mystery game"))}</b>`}${statsOn && r.mvp === 1 ? `<span class="tag">${esc(t("MVP"))}</span>` : ""}${!answered ? `<span class="wg-worth">${esc(t(wgWorth(c) === 1 ? "Worth 1 point" : "Worth {n} points", { n: wgWorth(c) }))}</span>` : ""}</div>
      ${c.items.length >= 6 ? clue(1, () => named(c.byCost.slice(0, 3))) + clue(2, () => named(c.byCost.slice(3, 6))) : ""}
      ${clue(3, () => `${c.items.length ? items(c.items) : ""}<div class="wg-stat"><div class="wg-kda"><b>${r.k}</b><i>/</i><b class="d">${r.d}</b><i>/</i><b>${r.a}</b></div>
        <div class="wg-row">${g ? `<span class="gc-seal" style="--g:${g.color}">${esc(g.grade)}</span><span><b>${r.rating.toFixed(1)}</b><small>${esc(t("rating"))}</small></span>` : ""}${r.souls != null ? `<span><b>${k(r.souls)}</b><small>${esc(t("souls"))}</small></span>` : ""}<span><b>${clock(r.dur)}</b><small>${esc(t("long"))}</small></span></div></div>`)}
      ${clue(4, () => `<div class="wg-meta">${hxModeTag(r)}<span>${esc(day(r.start))}</span><span>· ${esc(when.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }))}</span>${r.rp ? `<span>· <b class="${r.rp > 0 ? "up" : "down"}">${signed(r.rp)}</b> ${esc(t("rank pts"))}</span>` : ""}<span class="wg-hint">${esc(c.mates ? t(c.mates === 1 ? "With 1 of the squad" : "With {n} of the squad", { n: c.mates }) : t("No one else from the squad"))}</span></div>`)}
      ${clue(5, () => `<div class="wg-meta"><b class="wg-heroname">${esc(hero[0] || "?")}</b></div>`)}
    </div></div>`;
}
function wgDraw(d) {
  const box = $("#wg"); if (!box) return;
  const best = Number(store.get(WG_BEST)) || 0, bestPts = Number(store.get(wgBestKey())) || 0, max = WG.rounds * 5;
  if (WG.done) {
    const v = WG.score / max, verdict = v >= .8 ? "Squad historian" : v >= .6 ? "You know the squad" : v >= .4 ? "Not bad" : v >= .2 ? "Do you even play with them?" : "Stranger danger";
    box.innerHTML = `<div class="wg-end"><small>${esc(t("Final score"))}</small><b class="wg-final">${WG.score}<i>/</i>${max}</b><h2>${esc(t(verdict))}</h2>
      <div class="wg-dots">${WG.log.map(x => `<i class="${x ? "ok" : "no"}" ${x ? `title="${x}"` : ""}>${x ? x : ""}</i>`).join("")}</div>
      <p class="muted">${esc(t("{r} of {n} right. Best score on this device: {b}", { r: WG.right, n: WG.rounds, b: bestPts }))}</p>
      <div class="row" style="justify-content:center"><button class="btn primary" type="button" data-wg="again">${esc(t("Play again"))}</button></div></div>`;
    return;
  }
  const c = WG.cur, ans = c.answer, ok = ans && ans === c.who.name, last = c.step >= wgSteps();
  box.innerHTML = `<div class="wg-top"><span>${esc(t("Round {n} of {m}", { n: WG.round, m: WG.rounds }))}</span><span class="wg-pips">${Array.from({ length: WG.rounds }, (_, i) => `<i class="${WG.log[i] > 0 ? "ok" : WG.log[i] === 0 ? "no" : i === WG.round - 1 ? "on" : ""}"></i>`).join("")}</span>
      <span><b>${WG.score}</b> ${esc(t("points"))}</span><span class="wg-streak ${WG.streak >= 3 ? "hot" : ""}">${esc(t("Streak {n}", { n: WG.streak }))}</span><span class="muted">${esc(t("Best {n} in a row", { n: best }))}</span></div>
    ${wgCard(c, !!ans)}
    ${ans ? "" : `<div class="row wg-more"><button class="btn" type="button" data-wg="clue" ${last ? "disabled" : ""}>${esc(last ? t("That's every clue") : t("Next clue: {c} (worth {n})", { c: t(WG_CLUES[c.step]), n: wgWorth(c) - 1 }))}</button></div>`}
    <p class="wg-q">${ans ? `${esc(t(ok ? "Right!" : "Nope."))} <span>${esc(ok ? t(c.got === 1 ? "+1 point. It was {name}." : "+{n} points. It was {name}.", { n: c.got, name: c.who.name }) : t("It was {name}.", { name: c.who.name }))}</span>` : esc(t("Whose game was this?"))}</p>
    <div class="wg-faces">${d.players.map(p => `<button type="button" class="wg-face ${ans ? (p.name === c.who.name ? "right" : p.name === ans ? "wrong" : "dim") : ""}" data-who="${esc(p.name)}" ${ans ? "disabled" : ""}>${img(thumb(p.photo, 200, 200), p.name)}<span>${esc(p.name)}</span></button>`).join("")}</div>
    ${ans ? `<div class="row wg-next"><button class="btn primary" type="button" data-wg="next">${esc(t(WG.round >= WG.rounds ? "See the score" : "Next game"))}</button><a class="btn" href="${matchHref(c.r.id, c.who.name)}">${esc(t("Open this game"))}</a></div>` : ""}`;
}
async function viewWhose() {
  sndReady("ui", "party");
  wvClose();
  view.innerHTML = `<div id="wg-page"><a class="back" href="/play">${esc(t("Party games"))}</a><div class="head"><div><h1>${esc(t("Whose game?"))}</h1><p class="lede">${esc(t("A real game from the ledger, one clue at a time: three of their items first, the hero last. Guess early for more points. Ten rounds."))}</p></div>
      <div class="wg-acts">${dcBtn("whose", {}, "Quiz the squad in Discord")}</div></div>
    <div id="wg">${skeleton(2, 220)}</div></div>`;
  const d = await siteData(), pool = await wgPool(d);
  if (!$("#wg")) return;
  if (!pool.length) { $("#wg").innerHTML = `<div class="note">${esc(t("No games to play with yet."))}</div>`; return; }
  let busy = false;
  const deal = async () => {   // the next game (already being fetched in the background), then fetch the one after
    busy = true;
    const c = await (WG.next || wgNext(pool)); WG.next = wgNext(pool);
    busy = false; WG.cur = c; return c;
  };
  const start = async () => { Object.assign(WG, { round: 1, score: 0, right: 0, streak: 0, done: false, log: [], cur: null, told: 0, run: Math.random().toString(36).slice(2, 12).padEnd(8, "0") }); $("#wg").innerHTML = skeleton(2, 220); await deal(); wgDraw(d); };
  await start();
  $("#wg-page").onclick = async e => {
    if (busy) return;
    const f = e.target.closest("[data-who]");
    if (f && WG.cur && !WG.cur.answer) {
      const c = WG.cur, ok = f.dataset.who === c.who.name; c.answer = f.dataset.who; c.got = ok ? wgWorth(c) : 0; WG.log.push(c.got);
      if (ok) { WG.score += c.got; WG.right++; WG.streak++; if (WG.streak > (Number(store.get(WG_BEST)) || 0)) store.set(WG_BEST, String(WG.streak)); } else WG.streak = 0;
      play(ok ? "right" : "wrong"); if ([1, 3, 6, WG.rounds].includes(WG.log.length)) wgTell();
      if (WG.round >= WG.rounds && WG.score > (Number(store.get(wgBestKey())) || 0)) store.set(wgBestKey(), String(WG.score));
      wgDraw(d); return;
    }
    const b = e.target.closest("[data-wg]"); if (!b) return;
    const act = b.dataset.wg;
    if (act === "clue" && WG.cur && !WG.cur.answer && WG.cur.step < wgSteps()) { WG.cur.step++; play("card"); wgDraw(d); }
    else if (act === "next") {
      if (WG.round >= WG.rounds) { WG.done = true; play(WG.right >= WG.rounds / 2 ? "win" : "lose"); wgDraw(d); return; }
      b.disabled = true; b.textContent = t("Shuffling the ledger…");
      WG.round++; await deal(); play("deal"); wgDraw(d); $("#wg")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    else if (act === "again") start();
  };
}

// ---------- home: the squad pulse - who's hot, who's cold, milestones coming up and just reached ----------
const MILESTONES = [["games", "games", 100], ["wins", "wins", 50], ["k", "kills", 1000], ["a", "assists", 1000], ["hours", "hours", 50], ["mvp", "MVPs", 25], ["souls", "souls", 5e6]];
const msFmt = (key, v) => key === "souls" ? (v >= 1e6 ? `${(v / 1e6).toFixed(v % 1e6 ? 1 : 0)}M` : k(v)) : n(Math.round(v));
// Totals count what the game's own profile counts: every matchmade game (normal, ranked AND Street Brawl).
// Custom lobbies don't count in game, so they don't count here. (Leaving Street Brawl out made zes
// "hit 14,000 assists" when her profile already said 15,100.)
const onRecord = r => r.mode !== 2 && !r.void;   // custom lobbies and called-off matches (not scored for anyone) aren't games played
const msVal = (key, r) => !onRecord(r) ? 0 : key === "games" ? 1 : key === "wins" ? (r.won && !r.ns ? 1 : 0) : key === "hours" ? r.dur / 3600 : key === "mvp" ? (r.mvp === 1 ? 1 : 0) : key === "souls" ? r.souls || 0 : r[key] || 0;
function pulseOf(p, h) {
  // streaks and form count real, scored games only: no Street Brawl, no custom lobbies, nothing Valve forgave, nothing off the books
  const asc = h.rows.slice().sort((a, b) => a.start - b.start), normal = asc.filter(r => (r.mode === 0 || r.mode === 1) && !r.ns && !r.off), desc = normal.slice().reverse();
  let streak = 0; for (const r of desc) { if (r.won !== desc[0].won) break; streak++; }
  const weekAgo = Date.now() / 1000 - 7 * 86400, ahead = [], hits = [];
  for (const [key, unit, step] of MILESTONES) {
    let tot = 0, crossed = null;
    for (const r of asc) { const before = tot; tot += msVal(key, r); if (r.start >= weekAgo && Math.floor(before / step) < Math.floor(tot / step)) crossed = { r, at: Math.floor(tot / step) * step }; }
    const next = (Math.floor(tot / step) + 1) * step, left = next - tot;
    if (tot >= step / 2) ahead.push({ p, key, unit, next, left, prog: 1 - left / step });
    if (crossed) hits.push({ p, key, unit, ...crossed, hero: h.heroes[crossed.r.hero] || [] });
  }
  return { p, streak, won: desc[0]?.won, form: desc.slice(0, 10), ahead, hits };
}
async function homePulse(box, d) {
  const [hs, mc] = await Promise.all([Promise.all(d.players.map(p => hxAll(p.name).catch(() => null))), api("type=medal_case").catch(() => null), itemLib().catch(() => null)]);
  if (!box.isConnected) return;
  const P = d.players.map((p, i) => hs[i] && pulseOf(p, hs[i])).filter(Boolean);
  if (!P.length) { box.remove(); return; }
  const hits = P.flatMap(x => x.hits).sort((a, b) => b.r.start - a.r.start).slice(0, 4);
  const streaks = P.slice().sort((a, b) => (b.won ? b.streak : -b.streak) - (a.won ? a.streak : -a.streak));
  const perP = {}, ahead = P.flatMap(x => x.ahead).sort((a, b) => b.prog - a.prog).filter(x => (perP[x.p.name] = (perP[x.p.name] || 0) + 1) <= 2).slice(0, 5);
  const reach = [];
  for (const b of mc?.badges || []) for (const [nm, x] of Object.entries(b.players || {})) if (!x.times && x.goal && (x.ratio ?? x.pct / 100) > 0) reach.push({ b, nm, x, r: x.ratio ?? x.pct / 100 });
  const seen = new Set(), near = reach.sort((a, b) => b.r - a.r).filter(e => !seen.has(e.b.id) && seen.add(e.b.id)).slice(0, 4);
  // two people level on the same medal both get named (and both faces)
  near.forEach(e => { e.tied = reach.filter(o => o.b.id === e.b.id && Math.abs(o.r - e.r) < 1e-9).map(o => o.nm); });
  const face = p => img(thumb(p.photo, 80, 80), p.name);
  box.innerHTML = `<div class="head pl-head"><h2>${esc(t("Squad pulse"))}</h2><span class="muted">${esc(t("Streaks, milestones and medals one good game away"))}</span><span class="dc-row pl-dc"><button class="btn" type="button" data-pic="/?type=pulse_image" data-cap="${esc(t("Squad pulse for Discord"))}">${esc(t("Discord picture"))}</button>${dcBtn("pulse")}</span></div>
    ${hits.length ? `<div class="pl-hits">${hits.map(x => `<a class="pl-hit" href="${matchHref(x.r.id, x.p.name)}">${img(thumb(x.hero[2] || x.hero[1], 176, 210), x.hero[0] || "")}
      <span><small>${esc(t("Milestone"))} · ${esc(ago(x.r.start))}</small><b>${esc(t("{name} hit {n} {unit}", { name: x.p.name, n: msFmt(x.key, x.at), unit: t(x.unit) }))}</b><i>${esc(t("in a {res} as {hero}", { res: t(x.r.won ? "win" : "loss"), hero: x.hero[0] || "" }))}</i></span></a>`).join("")}</div>` : ""}
    <div class="pl-grid">
      <section class="pl-card pl-streaks"><h3>${esc(t("Hot and cold"))}</h3>${streaks.map(x => `<a class="pl-st ${x.won ? "w" : "l"} ${x.streak >= 3 ? "big" : ""}" href="/p/${slug(x.p.name)}">${face(x.p)}<span class="pl-nm">${esc(x.p.name)}</span>
        <span class="pl-form">${x.form.slice().reverse().map(r => `<i class="${r.won ? "w" : "l"}"></i>`).join("")}</span><b>${esc(t(x.won ? "W" : "L"))}${x.streak}</b></a>`).join("")}
        <p class="pl-note">${esc(t("Current run and the last 10 games, oldest on the left"))}</p></section>
      <section class="pl-card pl-next"><h3>${esc(t("Milestones ahead"))}</h3>${ahead.map(x => `<a class="pl-ms" href="/p/${slug(x.p.name)}/stats">${face(x.p)}<span><b>${esc(t("{n} {unit} to go", { n: msFmt(x.key, x.left), unit: msFmt(x.key, x.left) === "1" ? t(x.unit).replace(/s$/, "") : t(x.unit) }))}</b><small>${esc(t("{name} reaches {n} {unit}", { name: x.p.name, n: msFmt(x.key, x.next), unit: t(x.unit) }))}</small><span class="pl-bar"><i style="width:${(x.prog * 100).toFixed(1)}%"></i></span></span></a>`).join("")}</section>
      <section class="pl-card pl-reach"><h3>${esc(t("Medals within reach"))}</h3>${near.length ? near.map(e => `<a class="pl-md" href="/medals/${e.b.tier}" style="--tc:${TIER_COLOR[e.b.tier]}">${medalArt(e.b.tier, "have", "", e.b.cat, e.b.id)}
        <span><b>${esc(medalName(e.b.id, e.b.name))}</b><small>${esc(e.b.how)}</small><span class="pl-who">${(e.tied || [e.nm]).slice(0, 2).map(nm => img(thumb(photoOf(nm), 48, 48), nm)).join("")}${esc(t("{name}: best {best} of {goal}", { name: (e.tied || [e.nm]).join(" & "), best: e.x.best, goal: e.x.goal }))}</span><span class="pl-bar"><i style="width:${Math.min(100, e.r * 100).toFixed(1)}%"></i></span></span></a>`).join("") : `<p class="muted">${esc(t("Nothing close right now."))}</p>`}</section>
    </div>`;
}

// ---------- the Yearbook (was "the Almanac"): the year in review ----------
const almInks = A => { for (const p of A.players || []) p.color = SITE.squad?.c?.[p.name] || (p.was ||= p.color); };                 // everyone's colour, or the one teacup gave them
// One answer from the worker (?type=almanac) feeds the squad's year (/yearbook) and each player's
// (/yearbook/<name>), so the pages and the bot's pictures always say the same thing.
// December and January: the home page carries the Almanac's ribbon (the year it covers)
const almSeason = () => { const d = new Date(Date.now() + 10800000), m = d.getUTCMonth(); return m === 11 ? d.getUTCFullYear() : m === 0 ? d.getUTCFullYear() - 1 : 0; };
const ybEnd = y => SITE.book?.closes?.[y] || Date.UTC(y + 1, 0, 1) / 1000 - 10800;   // when the book of a year is closed
const almLeft = end => { const s = end - Date.now() / 1000, d = Math.floor(s / 86400), h = Math.max(1, Math.floor(s / 3600)); return d >= 1 ? t(d === 1 ? "1 day" : "{n} days", { n: d }) : t(h === 1 ? "1 hour" : "{n} hours", { n: h }); };
const ribbonNote = () => !!AUTH.user && ybEnd(almSeason()) > Date.now() / 1000 && !store.get(`ffx-note-${almSeason()}`);
const ALM_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const almPct = v => `${Math.round((v || 0) * 100)}%`;
const almK = v => v >= 1000 ? `${(v / 1000).toFixed(1)}k` : n(v);
const almDay = s => new Date((s + 10800) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const almIsoDay = iso => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const almHour = h => t(h < 12 ? "{n} am" : "{n} pm", { n: h % 12 || 12 });
const almFaces = nm => `<span class="alm-face" style="--c:${esc(ALM.color[nm] || "#9C8763")}">${img(thumb(photoOf(nm), 120, 120), nm)}</span>`;
const ALM = { color: {} };
// the picker: five faces in their own colours, the squad's year first
function almPick(A, cur) {
  return `<nav class="alm-pick" aria-label="${esc(t("Whose year"))}"><a href="${ybHref(A)}" ${!cur ? 'aria-current="page"' : ""} class="alm-all"><span>${esc(t("Squad"))}</span></a>${A.players.map(p => `<a href="${ybHref(A, slug(p.name))}" ${cur === p.name ? 'aria-current="page"' : ""} style="--c:${esc(p.color)}">${img(thumb(p.photo, 96, 96), p.name)}<span>${esc(p.name)}</span></a>`).join("")}</nav>`;
}
function almTiles(list) {
  return `<div class="alm-tiles">${list.map(([l, v, sub, cls]) => `<div class="alm-tile ${cls || ""}"><small>${esc(t(l))}</small><b>${v}</b>${sub ? `<span>${sub}</span>` : ""}</div>`).join("")}</div>`;
}
// award cards: the same look as the Weekly's, always the whole bust
function almAward(a, i) {
  const pic = img(thumb(a.art || photoOf(a.who[0]), 300), a.who[0]);
  const body = `<span class="aw-pic">${pic}${a.art && a.art !== photoOf(a.who[0]) ? `<span class="aw-who">${img(thumb(photoOf(a.who[0]), 80, 80), a.who[0])}</span>` : ""}</span>
    <div class="aw-txt"><small>${esc(t(a.title))}</small><span class="aw-big">${L(esc(a.big))}</span><b>${esc(a.who.join(" & "))}</b><i>${esc(a.detail)}</i></div>`;
  return a.match_id ? `<a class="wk-aw2 hero ${a.shame ? "shame" : ""}" style="--i:${i}" href="${matchHref(a.match_id, a.who[0])}">${body}</a>` : `<article class="wk-aw2 hero ${a.shame ? "shame" : ""}" style="--i:${i}">${body}</article>`;
}
// a month-by-month bar chart. Stacked by player for the squad; win-rate coloured for one player.
function almMonths(cols, { stacked = false, P = [] } = {}) {
  const max = Math.max(1, ...cols.map(c => c.total));
  const best = cols.reduce((b, c, i) => c.total > (cols[b]?.total ?? -1) ? i : b, 0);
  return `<div class="alm-months ${stacked ? "stacked" : ""}">${cols.map((c, i) => {
    const h = c.total ? Math.max(4, 100 * c.total / max) : 0;
    const tone = c.wr >= .52 ? "w" : c.wr <= .48 ? "l" : "e";
    const segs = stacked ? P.map(p => c.by[p.name] ? `<i style="flex:${c.by[p.name]};background:${esc(p.color)}"></i>` : "").join("") : c.total ? `<i class="${tone}" style="flex:1"></i>` : "";
    const tipTxt = stacked ? `<b>${esc(ALM_MON[i])}</b> · ${c.total} ${esc(t("games"))}<br>${P.filter(p => c.by[p.name]).map(p => `${esc(p.name)} ${c.by[p.name]}`).join(" · ")}` : `<b>${esc(ALM_MON[i])}</b> · ${c.total} ${esc(t("games"))}${c.total ? ` · ${almPct(c.wr)} ${esc(t("wins"))} · ${c.hours} h` : ""}`;
    return `<div class="alm-mcol ${i === best && c.total ? "best" : ""}" ${tip(tipTxt)}><span class="alm-mwrap"><em>${c.total || ""}</em><span class="alm-bar" style="height:${(h * .86).toFixed(1)}%">${segs}</span></span><small>${esc(ALM_MON[i])}</small></div>`;
  }).join("")}</div>`;
}
function almTogether(A) {
  const sq = A.squad, pairs = sq.pairs.filter(x => x.games).slice(0, 6);
  const size = ["Solo", "Duo", "Trio", "Four-stack", "Full squad"];
  const maxS = Math.max(1, ...sq.stacks.map(s => s.games));
  return `<div class="alm-two">
    <section class="alm-card"><h3>${esc(t("How we queued"))}</h3><ul class="alm-stacks">${sq.stacks.map((s, i) => `<li><b>${esc(t(size[i]))}</b><span class="alm-sbar"><i style="width:${(100 * s.games / maxS).toFixed(1)}%"></i></span><em>${n(s.games)}</em><span class="alm-wr ${s.games && s.wins / s.games >= .5 ? "up" : "down"}">${s.games ? almPct(s.wins / s.games) : "—"}</span></li>`).join("")}</ul>
      ${sq.lineup_most ? `<p class="alm-note">${esc(t("Most played lineup"))}: <b>${esc(sq.lineup_most.who.join(", "))}</b> · ${sq.lineup_most.games} ${esc(t("games"))} · ${almPct(sq.lineup_most.wins / sq.lineup_most.games)}</p>` : ""}
      ${sq.lineup_best && sq.lineup_best.who.join() !== sq.lineup_most?.who.join() ? `<p class="alm-note">${esc(t("Best lineup"))}: <b>${esc(sq.lineup_best.who.join(", "))}</b> · ${almPct(sq.lineup_best.wins / sq.lineup_best.games)} ${esc(t("in {n}", { n: sq.lineup_best.games }))}</p>` : ""}</section>
    <section class="alm-card"><h3>${esc(t("The duos"))}</h3><ul class="alm-duos">${pairs.map(x => `<li><a href="/vs/${slug(x.a)}/${slug(x.b)}">${almFaces(x.a)}${almFaces(x.b)}<span><b>${esc(x.a)} & ${esc(x.b)}</b><small>${n(x.games)} ${esc(t("games together"))}</small></span><em class="${x.wr >= .5 ? "up" : "down"}">${almPct(x.wr)}</em></a></li>`).join("")}</ul></section>
  </div>`;
}
async function viewAlmanac(soft, who, year = 0) {
  const mine = token; YB.given = year; if (!soft) YB.draft = null;
  if (!soft) waitWith(`<div class="head"><div><h1>${esc(t("The Fairfax Yearbook"))}</h1></div></div>${skeleton(5, 110)}`);
  const [d, A] = await Promise.all([siteData(), api(`type=almanac${year ? `&year=${year}` : ""}`, 300000), authReady]); await ybSoon(A.year); almInks(A);
  if (mine !== token) return;
  A.players.forEach(p => { ALM.color[p.name] = p.color; });
  if (ybShut(A) && A.squad.games < 50) { view.innerHTML = `<div class="head"><div><h1>${esc(t("No yearbook of {y}", { y: A.year }))}</h1><p class="lede">${esc(t("The five of us hadn't played enough games that year to fill one."))}</p></div></div><div class="row"><a class="btn" href="/yearbook">${esc(t("To the yearbook"))}</a></div>`; return; }
  if (who) { const p = A.players.find(x => x.name.toLowerCase() === String(who).toLowerCase()); if (p) return almPlayer(A, p, d); }
  if (!year && ybShut(A)) return viewShelf(A, A.players);
  const sq = A.squad, P = A.players, decided = sq.wins + sq.losses;
  const asOf = A.to * 1000 > Date.now() ? t("so far, as of {d}", { d: almDay(A.generated_at) }) : t("the whole year");
  const months = sq.months.map(m => ({ total: m.total, by: m.by }));
  const busiest = sq.months.reduce((b, m) => m.total > b.total ? m : b, sq.months[0]);
  view.innerHTML = `<article class="alm">
    <header class="wk-mast alm-mast"><div><p class="wk-kicker">${esc(t("Year in review"))}</p><h1 class="wk-title">${esc(t("The Fairfax Yearbook"))}</h1><p class="wk-sub"><b>${A.year}</b> · ${esc(t("every game the five of us played"))} · ${esc(asOf)}</p></div>${almPick(A)}</header>
    <section class="alm-lead">
      <h2 class="wk-head">${esc(t("{g} games. {h} hours. {w} wins.", { g: n(sq.games), h: n(sq.hours), w: n(sq.wins) }))}</h2>
      <div class="wk-wl" aria-label="${esc(t("{w} wins, {l} losses", { w: sq.wins, l: sq.losses }))}"><i style="flex:${sq.wins}"></i><i style="flex:${sq.losses}"></i></div>
      ${almTiles([["Games", n(sq.games), esc(t("{n} with two or more of us", { n: n(sq.together) }))], ["Record", L(`<span class="w">${n(sq.wins)}</span>–<span class="l">${n(sq.losses)}</span>`), decided ? esc(t("{p} wins", { p: almPct(sq.wins / decided) })) : ""],
        ["Hours", n(sq.hours), esc(t("between us"))], ["Kills", k(sq.k), esc(t("{n} assists", { n: k(sq.a) }))], ["MVPs", n(sq.mvps), esc(t("end-of-game"))], ["Medals", n(sq.medals), esc(t("unlocked this year"))]])}
    </section>
    ${ybCase(A, P)}
    <section id="notes" class="yn-wrap" hidden></section>
    ${!sq.games ? `<div class="note" style="margin-top:22px">${esc(t("No games yet this year. The pages fill up by themselves once we play."))}</div>` : `<h2 class="wk-sec">${esc(t("The year, month by month"))}</h2>
    <section class="alm-card alm-chart">${almMonths(months, { stacked: true, P })}
      <div class="alm-legend">${P.map(p => `<span><i style="background:${esc(p.color)}"></i>${esc(p.name)}</span>`).join("")}${busiest?.total ? `<span class="alm-busy">${esc(t("Busiest: {m}, {n} games", { m: ALM_MON[busiest.m], n: busiest.total }))}</span>` : ""}</div></section>
    <h2 class="wk-sec">${esc(t("Five files"))}</h2>
    <div class="alm-files">${P.slice().sort((a, b) => b.games - a.games).map((p, i) => `<a class="alm-file" href="${ybHref(A, slug(p.name))}" style="--c:${esc(p.color)};--i:${i}">
      <span class="alm-bust">${img(thumb(p.photo, 360), p.name)}</span>
      <span class="alm-fname">${esc(p.name)}</span>
      <span class="alm-fline"><b>${n(p.games)}</b> ${esc(t("games"))} · <b>${n(Math.round(p.hours))}</b> h</span>
      <span class="alm-wrbar"><i style="width:${(p.wr * 100).toFixed(1)}%"></i></span><span class="alm-fline">${almPct(p.wr)} ${esc(t("wins"))} · ${p.mvps} MVP</span>
      ${p.heroes[0] ? `<span class="alm-fav">${img(thumb(p.heroes[0].card, 64, 64), p.heroes[0].hero)}<span>${esc(p.heroes[0].hero)} · ${p.heroes[0].games}</span></span>` : ""}
      <span class="alm-open">${esc(t("Open their year"))}</span></a>`).join("")}</div>
    ${A.awards.length ? `<h2 class="wk-sec">${esc(t("Superlatives"))}</h2><div class="wk-awards2 alm-awards">${A.awards.map(almAward).join("")}</div>` : ""}
    <h2 class="wk-sec">${esc(t("Together"))}</h2>${almTogether(A)}
    <h2 class="wk-sec">${esc(t("Pictures for Discord"))}</h2>
    <div class="dc-row wk-dc">${dcBtn("almanac", { year: A.year }, "Post the Yearbook to Discord")}</div>
    <div class="shots">${shot(`/?type=almanac_image&year=${A.year}`, t("The Fairfax Yearbook · {y}", { y: A.year }), `/?type=almanac_image&year=${A.year}`)}</div>`}
  </article>`;
  wireTips(); ybWire($(".ysh").parentElement, ybAgain); ybNotesInto($("#notes"), A, P); if (!soft && location.hash === "#notes") setTimeout(ybToNote, 60);
}
function almPlayer(A, p, d) {
  const mates = A.squad.pairs.filter(x => x.a === p.name || x.b === p.name).map(x => ({ name: x.a === p.name ? x.b : x.a, games: x.games, wr: x.wr })).sort((a, b) => b.games - a.games);
  const maxMate = Math.max(1, ...mates.map(m => m.games));
  const months = p.months.map(([g, w, h, sc = g]) => ({ total: g, wr: sc ? w / sc : 0, hours: h }));
  const maxClock = Math.max(1, ...p.clock), maxWeek = Math.max(1, ...p.week);
  const top3 = p.heroes.slice(0, 3), pool = p.heroes.slice(3);
  // the big number is what the card is about: the rating, the kills or the assists
  const gameCard = (g, label, kind, big) => g ? `<a class="alm-game ${kind}" href="${matchHref(g.id, p.name)}"><span class="alm-gart">${img(thumb(g.ns ? g.card || g.crit : g.won ? g.gloat : g.crit, 320), g.hero)}</span>
    <span class="alm-gtxt"><small>${esc(t(label))}</small><b>${big(g)}</b><span>${esc(g.hero)} · ${L(`${g.k}/${g.d}/${g.a}`)} · ${esc(resTxt(g))}${kind !== "best" && kind !== "worst" && g.rating != null ? ` · ${g.rating.toFixed(1)}%` : ""}</span><i>${esc(almDay(g.start))}</i></span></a>` : "";
  const rate = g => g.rating != null ? `${g.rating.toFixed(1)}%` : `${g.k}/${g.d}/${g.a}`;
  const ws = p.win_streak, ls = p.loss_streak, bd = p.busiest_day, bm = p.best_month;
  const headline = p.games ? t("{name} played {g} games, won {w} and spent {h} hours in the Cursed Apple.", { name: p.name, g: n(p.games), w: almPct(p.wr), h: n(Math.round(p.hours)) }) : t("No games yet this year.");
  view.innerHTML = `<article class="alm alm-p" style="--c:${esc(p.color)}">
    <header class="wk-mast alm-mast"><div><p class="wk-kicker">${esc(t("The Fairfax Yearbook · {y}", { y: A.year }))}</p><h1 class="wk-title">${esc(t("{name}'s {y}", { name: p.name, y: A.year }))}</h1><p class="wk-sub">${esc(headline)}</p></div>${almPick(A, p.name)}</header>
    <section class="alm-hero">
      <div class="alm-frame"><span class="alm-bust big">${img(thumb(p.photo, 520), p.name)}</span><span class="alm-plaque"><b>${esc(p.name)}</b><small>${esc(p.peak ? t("Season peak {r}", { r: p.peak }) : t("{n} heroes played", { n: p.heroes_played }))}</small></span></div>
      <div class="alm-herot">
        ${almTiles([["Games", n(p.games), esc(t("{h} hours", { h: n(Math.round(p.hours)) }))], ["Win rate", almPct(p.wr), L(`<span class="w">${p.wins}</span>–<span class="l">${p.losses}</span>`)], ["K / D / A", L(`${almK(p.k)}<span class="muted">/</span>${almK(p.d)}<span class="muted">/</span>${almK(p.a)}`), esc(t("KDA {x}", { x: p.kda.toFixed(2) })), "kda"],
          ["Avg rating", p.rating != null ? `${p.rating.toFixed(1)}%` : "—", ""], ["MVPs", n(p.mvps), esc(t("{n} key player", { n: p.keys }))], ["Medals", n(p.medals.length), esc(t("unlocked"))]])}
        <div class="alm-facts">
          ${ws.n ? `<div><small>${esc(t("Longest win streak"))}</small><b class="up">${ws.n}W</b><span>${esc(almDay(ws.from))} – ${esc(almDay(ws.to))}</span></div>` : ""}
          ${ls.n ? `<div><small>${esc(t("Longest losing streak"))}</small><b class="down">${ls.n}L</b><span>${esc(almDay(ls.from))} – ${esc(almDay(ls.to))}</span></div>` : ""}
          ${bd ? `<div><small>${esc(t("Busiest day"))}</small><b>${bd.games}</b><span>${esc(t("games on {d} ({w}–{l})", { d: almIsoDay(bd.day), w: bd.wins, l: bd.losses ?? bd.games - bd.wins }))}</span></div>` : ""}
          ${bm ? `<div><small>${esc(t("Best month"))}</small><b>${esc(ALM_MON[bm.m])}</b><span>${esc(t("{p} wins in {n} games", { p: almPct(bm.w / bm.g), n: bm.g }))}</span></div>` : ""}
          ${p.ranked.games ? `<div><small>${esc(t("Ranked"))}</small><b class="${p.ranked.points >= 0 ? "up" : "down"}">${L(`${p.ranked.points > 0 ? "+" : ""}${n(p.ranked.points)}`)}</b><span>${esc(t("points · {w}–{l} in ranked", { w: p.ranked.wins, l: p.ranked.losses ?? p.ranked.games - p.ranked.wins }))}</span></div>` : ""}
          ${p.brawls || p.customs ? `<div><small>${esc(t("Street Brawls"))}</small><b>${p.brawls}</b><span>${esc(t(p.customs ? "in the totals, like in game · {c} custom not counted" : "in the totals, like in game", { c: p.customs }))}</span></div>` : ""}
        </div>
      </div>
    </section>
    ${ybOnPage(p, A)}
    ${top3.length ? `<h2 class="wk-sec">${esc(t("Their heroes"))}</h2><div class="alm-podium">${top3.map((h, i) => `<div class="alm-hcard p${i + 1}"><span class="alm-hart">${img(thumb(h.gloat || h.card, 400), h.hero)}</span><span class="alm-hplace">${i + 1}</span>
      <span class="alm-htxt"><b>${esc(h.hero)}</b><span>${h.games} ${esc(t("games"))} · ${almPct(h.wr)} ${esc(t("wins"))}</span><span>${h.rating != null ? `${h.rating.toFixed(1)}% ${esc(t("avg rating"))} · ` : ""}${esc(t("KDA {x}", { x: h.kda.toFixed(2) }))}</span><span class="alm-wrbar"><i style="width:${(h.wr * 100).toFixed(1)}%"></i></span></span></div>`).join("")}</div>
      ${pool.length ? `<div class="alm-pool">${pool.map(h => `<span ${tip(`<b>${esc(h.hero)}</b> · ${h.games} ${esc(t("games"))} · ${almPct(h.wr)} ${esc(t("wins"))}`)}>${img(thumb(h.card, 96, 96), h.hero)}<em>${h.games}</em></span>`).join("")}${p.heroes_played > p.heroes.length ? `<span class="alm-more">+${p.heroes_played - p.heroes.length}</span>` : ""}</div>` : ""}` : ""}
    <h2 class="wk-sec">${esc(t("The year, month by month"))}</h2>
    <section class="alm-card alm-chart">${almMonths(months)}<div class="alm-legend"><span><i style="background:var(--win)"></i>${esc(t("winning month"))}</span><span><i style="background:var(--brass)"></i>${esc(t("about even"))}</span><span><i style="background:var(--loss)"></i>${esc(t("losing month"))}</span></div></section>
    <div class="alm-two">
      <section class="alm-card"><h3>${esc(t("When they play"))}</h3>
        <div class="alm-clock">${p.clock.map((c, h) => `<span class="${h === p.fav_hour ? "fav" : h < 5 ? "night" : ""}" ${tip(`<b>${esc(almHour(h))}</b> · ${c} ${esc(t("games"))}`)}><i style="height:${(100 * c / maxClock).toFixed(1)}%"></i></span>`).join("")}</div>
        <div class="alm-clockx">${[0, 6, 12, 18, 23].map(h => `<span>${esc(almHour(h))}</span>`).join("")}</div>
        <p class="alm-note">${p.fav_hour != null ? esc(t("Favourite hour: {h}.", { h: almHour(p.fav_hour) })) : ""} ${esc(t("{p} of games start after midnight.", { p: almPct(p.night) }))}</p>
        <div class="alm-week">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((dname, i) => `<span><i style="width:${(100 * p.week[i] / maxWeek).toFixed(1)}%"></i><b>${esc(t(dname))}</b><em>${p.week[i]}</em></span>`).join("")}</div></section>
      <section class="alm-card"><h3>${esc(t("Teammates"))}</h3><ul class="alm-duos">${mates.map(m => `<li><a href="/vs/${slug(p.name)}/${slug(m.name)}">${almFaces(m.name)}<span><b>${esc(m.name)}</b><span class="alm-sbar"><i style="width:${(100 * m.games / maxMate).toFixed(1)}%;background:${esc(ALM.color[m.name] || "var(--brass)")}"></i></span><small>${n(m.games)} ${esc(t("games together"))}</small></span><em class="${m.wr >= .5 ? "up" : "down"}">${m.games ? almPct(m.wr) : "—"}</em></a></li>`).join("")}</ul>
        ${p.best_mate ? `<p class="alm-note">${esc(t("Best teammate: {name}, {p} in {n} games.", { name: p.best_mate.name, p: almPct(p.best_mate.wr), n: p.best_mate.games }))}</p>` : ""}</section>
    </div>
    <h2 class="wk-sec">${esc(t("The games of the year"))}</h2>
    <div class="alm-games">${gameCard(p.best_game, "Best game", "best", rate)}${gameCard(p.most_kills, "Most kills", "kills", g => esc(t("{n} kills", { n: g.k })))}${gameCard(p.most_assists, "Most assists", "assists", g => esc(t("{n} assists", { n: g.a })))}${gameCard(p.worst_game, "The one we don't talk about", "worst", rate)}</div>
    ${p.medals.length ? `<h2 class="wk-sec">${esc(t("Medals unlocked this year"))}</h2><div class="alm-medals">${["legendary", "rare", "uncommon", "common"].map(tier => { const xs = p.medals.filter(m => m.tier === tier); return xs.length ? `<div class="alm-mrow" style="--tc:${TIER_COLOR[tier]}"><b>${esc(t(TIER_NAME[tier]))}</b><span>${xs.map(m => `<a href="/medals/${tier}" class="alm-medal">${esc(medalName(m.id, m.name))}</a>`).join("")}</span></div>` : ""; }).join("")}</div>` : ""}
    <h2 class="wk-sec">${esc(t("Pictures for Discord"))}</h2>
    <div class="dc-row wk-dc">${dcBtn("almanac", { player: p.name, year: A.year }, "Post {name}'s year".replace("{name}", p.name))}<a class="btn" href="/p/${slug(p.name)}">${esc(t("Open their file"))}</a></div>
    <div class="shots">${shot(`/?type=almanac_image&year=${A.year}&player=${encodeURIComponent(p.name)}`, t("{name}'s {y}", { name: p.name, y: A.year }), `/?type=almanac_image&year=${A.year}&player=${encodeURIComponent(p.name)}`)}</div>
  </article>`;
  wireTips();
}

// ---------- head to head: any two of the five, face to face ----------
// Built from both players' full match history (the same file the History tab uses), joined on match id.
// Same result in a shared game = same team; different results = they were on opposite sides.
const HXA = new WeakMap();   // the rows of a history that is still in memory are only unpacked once
// a history only changes when its player has played again, or when the last game's rating was still being worked out
const hxGood = name => (h, age) => { const last = player(name)?.last_game?.match_id, g = h.games || [], at = last ? g.findIndex(x => String(x[0]) === String(last)) : 0; return age < 6 * 36e5 && at >= 0 && (!g[at] || g[at][10] != null || g[at][9] === 3); };
const hxAll = async name => { const h = await api(`type=history_all&player=${encodeURIComponent(name)}`, 60000, hxGood(name)); if (!HXA.has(h)) HXA.set(h, h.games.map(hxRow)); return { ...h, rows: HXA.get(h) }; };
// head to head compares regular matchmade games: no Street Brawl, no custom lobbies; forgiven games are neither won nor lost
const vsReal = r => (r.mode === 0 || r.mode === 1) && !r.off;
function vsSummary(rows) {
  const g = rows.filter(vsReal), sc = g.filter(scored), w = sc.filter(r => r.won).length, rated = g.filter(r => r.rating != null), sum = key => g.reduce((s, r) => s + (r[key] || 0), 0);
  let run = 0, best = 0; [...sc].sort((a, b) => a.start - b.start).forEach(r => { run = r.won ? run + 1 : 0; best = Math.max(best, run); });
  const n0 = Math.max(1, g.length);
  return { games: g.length, wins: w, wr: sc.length ? w / sc.length : 0, rating: rated.length ? rated.reduce((s, r) => s + r.rating, 0) / rated.length : 0,
    best: rated.length ? Math.max(...rated.map(r => r.rating)) : 0, kda: (sum("k") + sum("a")) / Math.max(1, sum("d")), k: sum("k") / n0, d: sum("d") / n0, a: sum("a") / n0,
    souls: g.filter(r => r.souls != null).reduce((s, r) => s + r.souls, 0) / Math.max(1, g.filter(r => r.souls != null).length), hours: rows.filter(onRecord).reduce((s, r) => s + r.dur, 0) / 3600,
    mvp: g.filter(r => r.mvp === 1).length, streak: best, maxk: g.reduce((m, r) => Math.max(m, r.k), 0) };
}
function vsJoin(ha, hb) {
  const byId = new Map(hb.rows.filter(r => vsReal(r) && scored(r)).map(r => [r.id, r]));
  const pairs = ha.rows.filter(r => vsReal(r) && scored(r) && byId.has(r.id)).map(r => ({ a: r, b: byId.get(r.id) })).sort((x, y) => y.a.start - x.a.start);
  const same = pairs.filter(x => x.a.won === x.b.won), opp = pairs.filter(x => x.a.won !== x.b.won);
  const duel = same.filter(x => x.a.rating != null && x.b.rating != null);
  let streak = 0; for (const x of same) { if (x.a.won !== same[0].a.won) break; streak++; }
  const bestTog = same.filter(x => x.a.won && x.a.rating != null && x.b.rating != null).sort((x, y) => (y.a.rating + y.b.rating) - (x.a.rating + x.b.rating))[0] || null;
  const gap = dir => duel.slice().sort((x, y) => dir * ((y.a.rating - y.b.rating) - (x.a.rating - x.b.rating)))[0] || null;
  return { pairs, same, opp, wins: same.filter(x => x.a.won).length, carryA: gap(1), carryB: gap(-1), duelA: duel.filter(x => x.a.rating > x.b.rating).length, duelB: duel.filter(x => x.b.rating > x.a.rating).length, duelN: duel.length,
    streak, bestTog, oppA: opp.filter(x => x.a.won).length, killsTog: same.reduce((s, x) => s + x.a.k + x.b.k, 0) };
}
const vsFace = (p, side) => `<a class="vs-face s${side}" href="/p/${slug(p.name)}" style="--c:${VS_COLOR[side]}">
    <div class="frame"><div class="frame-in">${img(thumb(p.photo, 420, 560), p.name)}${rankBadge(p)}</div></div>
    <b class="vs-name">${esc(p.name)}</b><span class="vs-rank">${rankLine(p)}</span></a>`;
function vsTape(A, B, sa, sb) {
  const rows = [
    ["Rank points", A.rank?.points ?? 0, B.rank?.points ?? 0, v => n(Math.round(v))],
    ["Win rate", sa.wr, sb.wr, v => `${Math.round(v * 100)}%`],
    ["Avg rating", sa.rating, sb.rating, v => `${v.toFixed(1)}%`],
    ["KDA", sa.kda, sb.kda, v => v.toFixed(2)],
    ["Kills a game", sa.k, sb.k, v => v.toFixed(1)],
    ["Deaths a game", sa.d, sb.d, v => v.toFixed(1), true],
    ["Assists a game", sa.a, sb.a, v => v.toFixed(1)],
    ["Souls a game", sa.souls, sb.souls, v => k(v)],
    ["Best rating ever", sa.best, sb.best, v => `${v.toFixed(1)}%`],
    ["Most kills in a game", sa.maxk, sb.maxk, v => n(v)],
    ["Longest win streak", sa.streak, sb.streak, v => n(v)],
    ["MVPs", sa.mvp, sb.mvp, v => n(v)],
    ["Medals", A.medals?.count ?? 0, B.medals?.count ?? 0, v => n(v)],
    ["Hours played", sa.hours, sb.hours, v => n(Math.round(v))]
  ].filter(r => r[1] || r[2]);
  let wa = 0, wb = 0;
  const html = rows.map(([label, va, vb, fmt, low]) => {
    const tot = va + vb, share = tot ? (low ? vb : va) / tot : .5, win = fmt(va) === fmt(vb) ? -1 : (low ? va < vb : va > vb) ? 0 : 1;
    if (win === 0) wa++; else if (win === 1) wb++;
    return `<div class="vs-row ${win === 0 ? "wa" : win === 1 ? "wb" : "tie"}"><b class="va">${fmt(va)}</b><div class="vs-mid"><small>${esc(t(label))}</small><span class="vs-tug"><i style="width:${(share * 100).toFixed(1)}%"></i></span></div><b class="vb">${fmt(vb)}</b></div>`;
  }).join("");
  return { html, wa, wb };
}
async function viewVs(soft, a, b) {
  const d = await siteData();
  const meName = me();
  let A = player(a), B = player(b);
  if (!A || !B || A === B) {
    A = A || player(meName) || d.players[0];
    if (!B || B === A) {
      // the one they've played the most squad games with
      const together = {}; d.games.forEach(g => { if (g.rows.some(r => r.name === A.name)) g.rows.forEach(r => { if (r.name !== A.name) together[r.name] = (together[r.name] || 0) + 1; }); });
      B = player(Object.keys(together).sort((x, y) => together[y] - together[x])[0]) || d.players.find(p => p !== A);
    }
    return navigate(`/vs/${slug(A.name)}/${slug(B.name)}`, true);
  }
  const pickRow = (cur, other, side) => `<div class="vs-pick s${side}" role="group" aria-label="${esc(t(side ? "Right corner" : "Left corner"))}">${d.players.map(p => `<a href="/vs/${slug(side ? other.name : p.name)}/${slug(side ? p.name : other.name)}" class="${p === cur ? "on" : ""} ${p === other ? "off" : ""}" ${p === other ? 'aria-disabled="true" tabindex="-1"' : ""} title="${esc(p.name)}">${img(thumb(p.photo, 64, 64), p.name)}</a>`).join("")}</div>`;
  const top = `<div class="vs-stage" style="--ca:${VS_COLOR[0]};--cb:${VS_COLOR[1]}">${vsFace(A, 0)}<div class="vs-badge"><span class="vs-word">${esc(t("VS"))}</span><span class="vs-tape" id="vs-score"></span><a class="vs-swap" href="/vs/${slug(B.name)}/${slug(A.name)}" title="${esc(t("Swap corners"))}" aria-label="${esc(t("Swap corners"))}">⇄</a></div>${vsFace(B, 1)}</div>
    <div class="vs-picks">${pickRow(A, B, 0)}${pickRow(B, A, 1)}</div>
    <div class="dc-row vs-dc"><button class="btn" type="button" data-pic="/?type=vs_image&a=${slug(A.name)}&b=${slug(B.name)}" data-cap="${esc(t("{a} vs {b} for Discord", { a: A.name, b: B.name }))}">${esc(t("Discord picture"))}</button>${dcBtn("vs", { a: A.name, b: B.name })}</div>`;
  if (!soft || !$("#vs-body")) view.innerHTML = `<div class="head vs-head"><div><h1>${esc(t("Head to head"))}</h1><p class="lede">${esc(t("Pick any two of the five. Every game on record, side by side."))}</p></div></div>${top}<div id="vs-body">${skeleton(5, 64)}</div>`;
  else { const parts = top.split('<div class="vs-picks">'); $(".vs-stage").outerHTML = parts[0]; $(".vs-picks").outerHTML = '<div class="vs-picks">' + parts[1].split('<div class="dc-row vs-dc">')[0]; $(".vs-dc").outerHTML = '<div class="dc-row vs-dc">' + parts[1].split('<div class="dc-row vs-dc">')[1]; $("#vs-body").style.opacity = ".55"; }
  const [ha, hb] = await Promise.all([hxAll(A.name), hxAll(B.name)]);
  const body = $("#vs-body"); if (!body) return;
  const sa = vsSummary(ha.rows), sb = vsSummary(hb.rows), J = vsJoin(ha, hb), tape = vsTape(A, B, sa, sb);
  $("#vs-score").innerHTML = `<b style="color:${VS_COLOR[0]}">${tape.wa}</b><i>–</i><b style="color:${VS_COLOR[1]}">${tape.wb}</b><small>${esc(t("rounds"))}</small>`;
  const heroOf = (h, id) => h.heroes[id] || [];
  const tile = (h, r) => { const hero = heroOf(h, r.hero); return `<span class="vs-ht ${r.won ? "w" : "l"}">${img(thumb((r.won ? hero[2] : hero[3]) || hero[1], 120), hero[0] || "")}</span>`; };
  const n2 = J.same.length, wrTog = n2 ? J.wins / n2 : 0;
  const apart = (h, other) => { const ids = new Set(other.rows.map(r => r.id)); const g = h.rows.filter(r => vsReal(r) && scored(r) && !ids.has(r.id)); return g.length ? g.filter(r => r.won).length / g.length : 0; };
  const apA = apart(ha, hb), apB = apart(hb, ha);
  const lead = tape.wa === tape.wb ? t("Dead even on the tape") : t("{name} takes the tape", { name: (tape.wa > tape.wb ? A : B).name });
  const together = n2 ? `<section class="vs-card vs-tog">
      <h2>${esc(t("Together"))}</h2>
      <div class="vs-big"><b>${J.wins}<i>–</i>${n2 - J.wins}</b><span>${esc(t("{n} games on the same side", { n: n2 }))}</span></div>
      <div class="vs-wl"><i style="flex:${J.wins}"></i><i style="flex:${n2 - J.wins}"></i></div>
      <div class="vs-facts">
        <div><small>${esc(t("Win rate together"))}</small><b class="${wrTog >= Math.max(apA, apB) ? "up" : wrTog < Math.min(apA, apB) ? "down" : ""}">${Math.round(wrTog * 100)}%</b></div>
        <div><small>${esc(t("{name} without them", { name: A.name }))}</small><b>${Math.round(apA * 100)}%</b></div>
        <div><small>${esc(t("{name} without them", { name: B.name }))}</small><b>${Math.round(apB * 100)}%</b></div>
        <div><small>${esc(t("Current run together"))}</small><b class="${J.same[0]?.a.won ? "up" : "down"}">${J.streak} ${esc(t(J.same[0]?.a.won ? (J.streak === 1 ? "win" : "wins") : (J.streak === 1 ? "loss" : "losses")))}</b></div>
        <div><small>${esc(t("Kills between them"))}</small><b>${n(J.killsTog)}</b></div>
        <div><small>${esc(t("Last game together"))}</small><b>${esc(ago(J.same[0].a.start))}</b></div>
      </div>
      <h3>${esc(t("Last {n} together", { n: Math.min(12, n2) }))}</h3>
      <div class="vs-strip">${J.same.slice(0, 12).map(x => `<a href="${matchHref(x.a.id, A.name)}" class="${x.a.won ? "w" : "l"}" ${tip(`<b>${esc(t(x.a.won ? "Win" : "Loss"))}</b> · ${esc(ago(x.a.start))}<br>${esc(A.name)} ${x.a.k}/${x.a.d}/${x.a.a}${x.a.rating != null ? ` · ${x.a.rating.toFixed(1)}%` : ""}<br>${esc(B.name)} ${x.b.k}/${x.b.d}/${x.b.a}${x.b.rating != null ? ` · ${x.b.rating.toFixed(1)}%` : ""}`)}>${tile(ha, x.a)}${tile(hb, x.b)}<em>${esc(t(x.a.won ? "W" : "L"))}</em></a>`).join("")}</div>
    </section>` : `<section class="vs-card vs-tog"><h2>${esc(t("Together"))}</h2><div class="note">${esc(t("{a} and {b} have no games together on record yet.", { a: A.name, b: B.name }))}</div></section>`;
  const duel = J.duelN ? `<section class="vs-card vs-duel">
      <h2>${esc(t("Rating duel"))}</h2><p class="muted">${esc(t("Same team, same game: who had the higher rating"))}</p>
      <div class="vs-duel-score"><span style="--c:${VS_COLOR[0]}">${img(thumb(A.photo, 96, 96), A.name)}<b>${J.duelA}</b></span><i>${esc(t("of {n}", { n: J.duelN }))}</i><span style="--c:${VS_COLOR[1]}"><b>${J.duelB}</b>${img(thumb(B.photo, 96, 96), B.name)}</span></div>
      <div class="vs-tug big"><i style="width:${(100 * J.duelA / Math.max(1, J.duelA + J.duelB)).toFixed(1)}%"></i></div>
      ${J.bestTog ? (() => { const x = J.bestTog, ra = heroOf(ha, x.a.hero), rb = heroOf(hb, x.b.hero); return `<a class="vs-best" href="${matchHref(x.a.id, A.name)}">
        <span class="vs-best-art">${img(thumb(ra[2] || ra[1], 240), ra[0] || "")}${img(thumb(rb[2] || rb[1], 240), rb[0] || "")}</span>
        <span class="vs-best-txt"><small>${esc(t("Best game together"))}</small><b>${esc(ra[0] || "")} ${L(`${x.a.k}/${x.a.d}/${x.a.a}`)} · ${esc(rb[0] || "")} ${L(`${x.b.k}/${x.b.d}/${x.b.a}`)}</b><span>${esc(t("{a}% and {b}% · {when}", { a: x.a.rating.toFixed(1), b: x.b.rating.toFixed(1), when: ago(x.a.start) }))}</span></span></a>`; })() : ""}
      ${[[J.carryA, A, B, 0], [J.carryB, B, A, 1]].filter(([x]) => x && Math.abs(x.a.rating - x.b.rating) >= 5).map(([x, P, Q, side]) => { const mine = side ? x.b : x.a, theirs = side ? x.a : x.b, hero = heroOf(side ? hb : ha, mine.hero);
        return `<a class="vs-carry" href="${matchHref(x.a.id, P.name)}" style="--c:${VS_COLOR[side]}">${img(thumb(hero[1], 96, 96), hero[0] || "")}<span><small>${esc(t("{name}'s biggest carry", { name: P.name }))}</small><b>${esc(t("{a}% to {b}%", { a: mine.rating.toFixed(1), b: theirs.rating.toFixed(1) }))}</b><i>${esc(hero[0] || "")} ${L(`${mine.k}/${mine.d}/${mine.a}`)} · ${esc(t(mine.won ? "Win" : "Loss"))} · ${esc(ago(mine.start))}</i></span></a>`; }).join("")}
    </section>` : "";
  const opp = J.opp.length ? `<section class="vs-card vs-opp"><h2>${esc(t("On opposite sides"))}</h2>
      <div class="vs-duel-score"><span style="--c:${VS_COLOR[0]}">${img(thumb(A.photo, 96, 96), A.name)}<b>${J.oppA}</b></span><i>${esc(t("wins"))}</i><span style="--c:${VS_COLOR[1]}"><b>${J.opp.length - J.oppA}</b>${img(thumb(B.photo, 96, 96), B.name)}</span></div>
      <div class="vs-strip">${J.opp.slice(0, 12).map(x => `<a href="${matchHref(x.a.id, A.name)}" class="${x.a.won ? "w" : "l"}" ${tip(`<b>${esc((x.a.won ? A : B).name)} ${esc(t("won"))}</b> · ${esc(ago(x.a.start))}`)}>${tile(ha, x.a)}${tile(hb, x.b)}<em>${esc(x.a.won ? A.name : B.name)}</em></a>`).join("")}</div></section>` : "";
  // heroes: each one's five most played, and the heroes they both play with who's better on them
  const per = h => { const m = {}; h.rows.filter(r => vsReal(r) && scored(r)).forEach(r => { const e = m[r.hero] || (m[r.hero] = { id: r.hero, n: 0, w: 0 }); e.n++; e.w += r.won; }); return m; };
  const pa = per(ha), pb = per(hb);
  const topH = (h, pm, side) => Object.values(pm).sort((x, y) => y.n - x.n).slice(0, 5).map(e => { const hero = heroOf(h, e.id); return `<span class="vs-hh" style="--c:${VS_COLOR[side]}">${img(thumb(hero[1], 160), hero[0] || "")}<b>${e.n}</b><small>${Math.round(100 * e.w / e.n)}%</small></span>`; }).join("");
  const shared = Object.keys(pa).filter(id => pb[id] && pa[id].n >= 3 && pb[id].n >= 3).sort((x, y) => (pb[y].n + pa[y].n) - (pb[x].n + pa[x].n)).slice(0, 6);
  const heroes = `<section class="vs-card vs-heroes"><h2>${esc(t("Their heroes"))}</h2>
      <div class="vs-hrow"><div class="vs-hset s0">${topH(ha, pa, 0)}</div><div class="vs-hset s1">${topH(hb, pb, 1)}</div></div>
      ${shared.length ? `<h3>${esc(t("Heroes they both play"))}</h3><div class="vs-shared">${shared.map(id => { const hero = heroOf(ha, id), x = pa[id], y = pb[id], wx = x.w / x.n, wy = y.w / y.n;
        return `<div class="vs-sh"><b class="${wx > wy ? "lead" : ""}" style="--c:${VS_COLOR[0]}">${Math.round(wx * 100)}%<small>${x.n} ${esc(t("games"))}</small></b><span>${img(thumb(hero[1], 120), hero[0] || "")}<i>${esc(hero[0] || "")}</i></span><b class="${wy > wx ? "lead" : ""}" style="--c:${VS_COLOR[1]}">${Math.round(wy * 100)}%<small>${y.n} ${esc(t("games"))}</small></b></div>`; }).join("")}</div>` : ""}
    </section>`;
  body.style.opacity = "";
  body.innerHTML = `<section class="vs-card vs-tape-card" style="--ca:${VS_COLOR[0]};--cb:${VS_COLOR[1]}"><h2>${esc(t("Tale of the tape"))}</h2><p class="vs-lead">${esc(lead)}</p><div class="vs-rows">${tape.html}</div></section>
    <div class="vs-grid">${together}${duel}</div>${opp}${heroes}<section class="vs-card vs-matrix" id="vs-matrix"></section>`;
  wireTips();
  // every pair at once: the record on the same side, coloured by how often they win together
  const all = await Promise.all(d.players.map(p => p === A ? ha : p === B ? hb : hxAll(p.name).catch(() => null)));
  const mx = $("#vs-matrix"); if (!mx) return;
  const cell = (i, j) => { if (!all[i] || !all[j]) return `<td></td>`; const J2 = vsJoin(all[i], all[j]), nn = J2.same.length, wr = nn ? J2.wins / nn : 0, P = d.players[i], Q = d.players[j], cur = (P === A && Q === B) || (P === B && Q === A);
    return `<td><a href="/vs/${slug(P.name)}/${slug(Q.name)}" class="${cur ? "cur" : ""}" style="--wr:${nn ? Math.round(wr * 100) : 50}" ${tip(`<b>${esc(P.name)} & ${esc(Q.name)}</b><br>${esc(t("{w}–{l} together, {p}%", { w: J2.wins, l: nn - J2.wins, p: Math.round(wr * 100) }))}<br>${esc(t("Rating duel {a}–{b}", { a: J2.duelA, b: J2.duelB }))}`)}><b>${nn ? Math.round(wr * 100) + "%" : "—"}</b><small>${nn ? `${J2.wins}–${nn - J2.wins}` : ""}</small></a></td>`; };
  mx.innerHTML = `<h2>${esc(t("Every pair"))}</h2><p class="muted">${esc(t("Win rate when the two of them are on the same side. Pick a square to put them face to face."))}</p>
    <table class="vs-mx"><thead><tr><th></th>${d.players.map(p => `<th>${img(thumb(p.photo, 72, 72), p.name)}<span>${esc(p.name)}</span></th>`).join("")}</tr></thead>
    <tbody>${d.players.map((p, i) => `<tr><th>${img(thumb(p.photo, 72, 72), p.name)}<span>${esc(p.name)}</span></th>${d.players.map((q, j) => i === j ? `<td class="self"><span>${img(thumb(p.photo, 96, 96), p.name)}</span></td>` : cell(i, j)).join("")}</tr>`).join("")}</tbody></table>`;
  wireTips();
}
// Profile tab: this player against each of the other four
async function tabRivals(box, p) {
  const d = await siteData();
  const others = d.players.filter(x => x.id !== p.id);
  const [hp, ...ho] = await Promise.all([hxAll(p.name), ...others.map(x => hxAll(x.name).catch(() => null))]);
  const sp = vsSummary(hp.rows);
  box.innerHTML = `<div class="rv-grid">${others.map((o, i) => { if (!ho[i]) return ""; const J = vsJoin(hp, ho[i]), so = vsSummary(ho[i].rows), tape = vsTape(p, o, sp, so), n2 = J.same.length;
    return `<a class="rv" href="/vs/${slug(p.name)}/${slug(o.name)}" style="--ca:${VS_COLOR[0]};--cb:${VS_COLOR[1]}">
      <span class="rv-faces">${img(thumb(p.photo, 160, 160), p.name)}<i>${esc(t("VS"))}</i>${img(thumb(o.photo, 160, 160), o.name)}</span>
      <b class="rv-name">${esc(o.name)}</b>
      <span class="rv-tape ${tape.wa > tape.wb ? "up" : tape.wa < tape.wb ? "down" : ""}">${esc(t("Tape {a}–{b}", { a: tape.wa, b: tape.wb }))}</span>
      <span class="rv-stats"><span><small>${esc(t("Together"))}</small><b>${n2 ? L(`${J.wins}–${n2 - J.wins}`) : "—"}</b></span><span><small>${esc(t("Rating duel"))}</small><b>${J.duelN ? L(`${J.duelA}–${J.duelB}`) : "—"}</b></span><span><small>${esc(t("Opposite sides"))}</small><b>${J.opp.length ? L(`${J.oppA}–${J.opp.length - J.oppA}`) : "—"}</b></span></span>
    </a>`; }).join("")}</div>`;
}

let token = 0, lastSection = null;
const sectionOf = parts => { const top = parts[0] || ""; return top === "p" ? `p:${(parts[1] || "").toLowerCase()}` : top === "match" ? `match:${parts[1]}` : top === "yearbook" ? `yearbook:${parts.slice(1, 3).join("/").toLowerCase()}` : top === "site" ? "" : top; };
function navigate(href, replace, from) {
  try { history.replaceState({ ...(history.state || {}), y: scrollY }, ""); } catch (e) {}
  if (replace || FRAMED) history.replaceState({ y: 0 }, "", href); else history.pushState({ y: 0 }, "", href);
  if (sectionOf(location.pathname.split("/").filter(Boolean).map(decodeURIComponent)) === lastSection) return route();
  from === false ? route() : turnTo(() => route(), from);   // false: something of its own moves already
}
async function route(restoreY) {
  // the Almanac is the Yearbook now: old /almanac links land on the same page
  if (/^\/almanac(\/|$)/.test(location.pathname)) try { history.replaceState(history.state, "", location.pathname.replace(/^\/almanac/, "/yearbook") + location.search); } catch (e) {}
  if (/^\/(words|play\/words)(\/|$)/.test(location.pathname)) try { history.replaceState(history.state, "", location.pathname.startsWith("/play") ? "/edit" : location.pathname.replace(/^\/words/, "/codename")); } catch (e) {}   // Code Name used to be called Code Words
  if (/^\/items\/build\/?$/.test(location.pathname) && /[?&](b|add|h)=/.test(location.search)) try { history.replaceState(history.state, "", `/items/build/edit${location.search}`); } catch (e) {}   // links from the old builder
  const parts = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const top = parts[0] === "site" ? "" : (parts[0] || "");
  document.documentElement.dataset.at = AT = top || "home";       // what teacup changed on this page only goes by it
  const section = sectionOf(parts);
  const soft = section === lastSection;          // same page, different tab/filter: keep the scroll position
  lastSection = section;
  const tab = top === "match" ? "games" : ["p", "vs", "winter", "admin"].includes(top) ? "home" : ["wavelength", "imposter", "codename", "edit"].includes(top) ? "play" : top === "b" ? "items" : top || "home";
  document.querySelectorAll(".tabs a").forEach(a => { if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  const me = ++token;
  if (!soft) { sbSet(false); touched = false; clearTimeout(redrawT); }
  if (!soft && restoreY == null && me > 1) window.scrollTo({ top: 0 });
  if (!soft) { delete view.dataset.file; }
  view.classList.remove("news"); view.onclick = null; document.body.classList.remove("wide");
  if (!(["wavelength", "imposter", "codename"].includes(top) && parts[1]) && WV.ws) wvClose();
  try {
    // medal stamps show their item, so have the item list ready (but never wait long for it)
    if (["medals", "p", "match"].includes(top)) await Promise.race([itemLib().catch(() => {}), new Promise(r => setTimeout(r, 2500))]);
    const table = parts[1] && ["wavelength", "imposter", "codename"].includes(top) ? top : top === "play" && parts[1] === "whose" ? "whose" : "";
    if (SITE.games?.shut?.includes(table)) await authReady;
    if (table && isShut(table)) { wvClose(); view.innerHTML = shutNote(table); }
    else if (top === "p" && parts[1]) await viewPlayer(soft, parts[1], parts[2], parts[3]);
    else if (top === "games") await viewGames(soft);
    else if (top === "match" && parts[1]) await viewMatch(soft, parts[1], parts[2]);
    else if (top === "medals" && parts[1] === "edit") await viewMedalEdit();
    else if (top === "medals") await viewMedals(soft, parts[1]);
    else if (top === "weekly") await viewWeekly(soft, parts[1] === "current" ? "current" : "last");
    else if (top === "boards") await viewBoards(soft, parts[1]);
    else if (top === "vs") await viewVs(soft, parts[1], parts[2]);
    else if (top === "winter") await viewWinter();
    else if (top === "b" && parts[1]) await viewBuild(parts[1]);
    else if (top === "codename" && parts[1]) await viewCodeName(parts[1]);
    else if (top === "edit") await viewCards();
    else if (top === "yearbook") { const y = /^20\d\d$/.test(parts[1] || "") ? Number(parts[1]) : 0, x = parts[y ? 2 : 1]; await (x === "book" ? viewBook(y) : viewAlmanac(soft, x, y)); }
    else if (top === "memories") await viewMemories(soft, parts[1]);
    else if (top === "play" && parts[1] === "questions") await viewQuestions();
    else if (top === "play" && parts[1] === "whose") await viewWhose();
    else if (top === "play" || (["wavelength", "codename", "imposter"].includes(top) && !parts[1])) await viewPlay();
    else if (top === "wavelength") await viewWavelength(soft, parts[1]);
    else if (top === "imposter" && parts[1]) await viewImposter(parts[1]);
    else if (top === "items" && parts[1] === "build") await (parts[2] === "edit" ? viewBuilder() : viewBuilds());
    else if (top === "items" && parts[1] === "broker") await viewBroker();
    else if (top === "items" && parts[1] === "christmas") await viewItems(true);
    else if (top === "items") await viewItems();
    else if (top === "admin") await viewOffice(soft, parts[1]);
    else if (top === "test") await viewTest();
    else if (top && top !== "site") view.innerHTML = `<div class="head"><div><h1>${esc(t("Page not found"))}</h1><p class="lede">${esc(t("There's nothing at this address. It may be an old link."))}</p></div></div><div class="row"><a class="btn" href="/">${esc(t("Go to the squad"))}</a><a class="btn" href="/games">${esc(t("History"))}</a><a class="btn" href="/play">${esc(t("Party games"))}</a></div>`;
    else await viewHome(soft);
    if (!site) siteData().catch(() => {});   // the header's "newest squad game" and your name, on every page
    const titles = { admin: "The office", yearbook: "The Yearbook", vs: "Head to head", games: "History", medals: "Medals", weekly: "Weekly", boards: "Boards", match: "Scoreboard", memories: "Memories", wavelength: "Wavelength", imposter: "Imposter", codename: "Code Name", edit: "Code Name cards", winter: "Winter workshop", b: "Build", play: "Party games", test: "Test bench", items: "Items" };
    tabName(`${(top === "p" || top === "yearbook") && parts[1] ? parts.slice(1, top === "p" ? 2 : 3).reverse().join(" ") + " · " : ""}${top !== "p" && Object.hasOwn(titles, top) ? t(titles[top]) + " · " : ""}${t("Fairfax Squad Ledger")}`);
    if (restoreY != null && me === token) window.scrollTo({ top: restoreY });
  } catch (e) {
    if (me !== token) return;
    view.innerHTML = errorBox(e);
  }
}
// in-site links change the page without reloading
document.addEventListener("click", e => {
  const pic = e.target.closest("[data-pic]");
  if (pic) { e.preventDefault(); openPicture(pic.dataset.pic, pic.dataset.cap, pic.dataset.full); return; }
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest("a[href]");
  const row = !a && e.target.closest("tr[data-href]");
  const href = a ? a.getAttribute("href") : row ? row.dataset.href : null;
  if (!href || !href.startsWith("/") || href.startsWith("//") || href.startsWith("/?") || href.startsWith("/auth/") || (a && (a.target || a.hasAttribute("download")))) return;
  if (a && a.hasAttribute("disabled")) { e.preventDefault(); return; }
  e.preventDefault();
  if (href !== location.pathname + location.search) navigate(href, false, e.target);
});
view.addEventListener("click", e => { if (e.target.closest("[data-retry]")) { forget(); site = null; lastSection = null; route(); } });
view.addEventListener("keydown", e => {
  const tt = e.target.closest("[data-pic][tabindex]");
  if (tt && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openPicture(tt.dataset.pic, tt.dataset.cap, tt.dataset.full); }
});
window.addEventListener("popstate", e => { lastSection = null; route(e.state?.y ?? 0); });
document.addEventListener("click", e => { if (e.target.closest("#me-chip")) openAccount(); });
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
// old links like ...#/weekly still work
if (location.hash.startsWith("#/")) history.replaceState({ y: 0 }, "", location.hash.slice(1));
/*@MORE@*/
applyLang();
snowInit();
// ---------- teacup's words, over everything else that's written ----------
// t() already speaks in his words. What comes with the data (a hero, an award, an answer of the server) and any word he swapped everywhere
// is changed as it arrives on the page: in the writing, the grey words of a box, what shows when you point at something, what is read aloud.
//   SITE.texts  a whole line, or one part of a line that has " · " in it. {a} stands for whatever the site fills in there
//   SITE.names  a word or a name wherever it stands. Written small, it changes the one with a capital too
// What the five wrote themselves ([data-own]: notes, titles, builds) stays the way they wrote it.
const NOT_WORDS = "script,style,.office,.ed-pop,.ed-bar,[data-own]", SAID_IN = ["placeholder", "title", "aria-label", "alt"];
const RW = { on: false, lines: new Map(), holes: [], first: new Map(), done: new WeakMap(), eye: null }, A_WORD = /[\p{L}\p{N}]+/gu, LETTER = /[\p{L}\p{N}]/u, big = s => s.charAt(0).toUpperCase() + s.slice(1);
function wordsSet() {
  const X = Object.entries(SITE.texts || {}), N = Object.entries(SITE.names || {}), hole = /\{\w+\}/;
  RW.lines = new Map(X.filter(([a]) => !hole.test(a)));
  RW.holes = X.filter(([a]) => hole.test(a)).map(([a, b]) => { const ks = []; return [new RegExp("^" + a.split(/(\{\w+\})/).map(p => hole.test(p) ? (ks.push(p.slice(1, -1)), "(.+?)") : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("") + "$", "s"), b, ks]; });
  RW.first = new Map(); const add = (a, b) => { const w = a.match(A_WORD)?.[0].toLowerCase(); if (w) (RW.first.get(w) || RW.first.set(w, []).get(w)).push([a, b]); };
  for (const [a, b] of N) { add(a, b); if (/^\p{Ll}/u.test(a)) add(big(a), big(b)); }
  for (const [a, b] of N) { add(b, b); if (/^\p{Ll}/u.test(a)) add(big(b), big(b)); }     // what has been swapped already isn't swapped again
  for (const l of RW.first.values()) l.sort((p, q) => q[0].length - p[0].length); RW.on = X.length + N.length > 0;
}
function swapNames(s) {
  let out = "", last = 0, m; A_WORD.lastIndex = 0;
  while ((m = A_WORD.exec(s))) {
    const hit = RW.first.get(m[0].toLowerCase())?.find(([a]) => s.startsWith(a, m.index) && !LETTER.test(s[m.index + a.length] || "")); if (!hit) continue;
    out += s.slice(last, m.index) + hit[1]; last = A_WORD.lastIndex = m.index + hit[0].length;
  }
  return last ? out + s.slice(last) : s;
}
function say(s) {
  if (!RW.on || !s || !/\p{L}/u.test(s)) return s; const core = s.trim(), known = RW.lines.size || RW.holes.length;
  const one = x => { const hit = RW.lines.get(x); if (hit != null) return hit; for (const [re, to, ks] of RW.holes) { const m = re.exec(x); if (m) return to.replace(/\{(\w+)\}/g, (_, k0) => m[ks.indexOf(k0) + 1] ?? ""); } return null; };
  let out = known ? one(core) : null; if (out == null && known && core.includes(" · ")) { const P = core.split(" · "), Q = P.map(p => one(p.trim()) ?? p); if (Q.some((q, i) => q !== P[i])) out = Q.join(" · "); }
  if (out != null) s = s.replace(core, () => out); return RW.first.size ? swapNames(s) : s;
}
const tabName = s => { document.title = say(s); };
const sayText = x => { const p = x.parentElement; if (!p || p.tagName === "TEXTAREA" || RW.done.get(x)?.now === x.data || p.closest(NOT_WORDS)) return; const was = x.data, now = say(was); if (now !== was) { RW.done.set(x, { was, now }); x.data = now; } };
const sayAttr = el => { if (el.closest(NOT_WORDS)) return; for (const a of SAID_IN) { const v = el.getAttribute(a), D = RW.done.get(el) || {}; if (!v || D[a]?.now === v) continue; const now = say(v); if (now !== v) { RW.done.set(el, { ...D, [a]: { was: v, now } }); el.setAttribute(a, now); } } };
function swapIn(root) {
  if (RW.on) {
    if (root.nodeType === 3) return sayText(root); if (root.nodeType !== 1) return;
    for (let w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), x; (x = w.nextNode());) sayText(x);
    const Q = SAID_IN.map(a => `[${a}]`).join(","); if (root.matches(Q)) sayAttr(root); root.querySelectorAll(Q).forEach(sayAttr);
  }
  if (SITE.pics && root.querySelectorAll) for (const im of root.matches?.("img,image") ? [root] : root.querySelectorAll("img,image")) { if (im.closest(".office")) continue; const at = im.tagName === "IMG" ? "src" : "href", was = im.getAttribute(at), to = swapped(picName(was)); if (to && was !== to) { RW.done.set(im, { ...RW.done.get(im), [at]: { was, now: to } }); im.setAttribute(at, to); } }
}
const unsay = root => { for (let w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), x; (x = w.nextNode());) { const D = RW.done.get(x); if (!D) continue; RW.done.delete(x); if (x.nodeType === 3) { if (x.data === D.now) x.data = D.was; } else for (const a in D) if (x.getAttribute(a) === D[a].now) x.setAttribute(a, D[a].was); } };
// at the start, and again after something was changed in the office
function rewordOn() {
  RW.eye?.disconnect(); if (RW.any) unsay(document.body); wordsSet(); if (!RW.on && !SITE.pics) return; RW.any = true; swapIn(document.body); document.title = say(document.title);
  RW.eye ||= new MutationObserver(L => { for (const m of L) if (m.type === "childList") m.addedNodes.forEach(swapIn); else if (m.type === "characterData") sayText(m.target); else sayAttr(m.target); });
  RW.eye.observe(document.body, { childList: true, subtree: true, characterData: RW.on, ...(RW.on ? { attributes: true, attributeFilter: SAID_IN } : {}) });
}
rewordOn(); arrangeOn();
// a page shown inside the office listens to it: where to go, and what teacup is changing but hasn't saved yet
if (FRAMED) self.$frame = { rec: SITE.rec, done: RW.done, pic: picName, go: u => navigate(u, true, false), door: () => openDoor(), dress(S, css) {
  for (const k0 in SITE) if (k0 !== "rec") delete SITE[k0]; Object.assign(SITE, S); let el = $("#own-css"); if (!el) document.head.append(el = Object.assign(document.createElement("style"), { id: "own-css" })); el.textContent = css;
  inks(); applyLang(); rewordOn(); arrangeOn(); lastSection = null; return route(scrollY); } };
$("#notice button")?.addEventListener("click", e => { const x = e.target.closest("#notice"); document.cookie = `ffx_n=${x.dataset.id};path=/;max-age=31536000;samesite=lax`; x.classList.add("gone"); setTimeout(() => x.remove(), 320); });
if (sessionStorage.getItem("ffx-edit")) wordsOn();
// keep the status line honest while the page stays open
setInterval(() => { if (!document.hidden) grab("type=site_data").then(r => { if (r.changed) redraw(); }).catch(() => {}); }, 120000);
// the masthead goes on the screen first, then the page; what it will need is already on its way
siteData().catch(() => {});
if (document.hidden) route(); else requestAnimationFrame(() => setTimeout(route));
})();

// Pointer-follow for the game slips and board cards: sets --mx/--my (-1..1) on the card under the mouse.
// Mouse only, and nothing at all for people who ask for reduced motion.
(() => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let cur = null, raf = 0, ev = null;
  const clear = el => { if (el) { el.style.removeProperty("--mx"); el.style.removeProperty("--my"); } };
  document.addEventListener("pointermove", e => {
    if (e.pointerType !== "mouse") return;
    ev = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const el = ev.target.closest?.(".slip, .pcard, .medal.have, .rank-show.hi");
      if (el !== cur) { clear(cur); cur = el; }
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", (((ev.clientX - r.left) / r.width) * 2 - 1).toFixed(3));
      el.style.setProperty("--my", (((ev.clientY - r.top) / r.height) * 2 - 1).toFixed(3));
    });
  }, { passive: true });
  document.addEventListener("pointerleave", () => { clear(cur); cur = null; });
})();
