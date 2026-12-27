// ============================================================
// THE OFFICE'S SEARCH: type anything that stands on the site, and change it where it's found
// ============================================================
// What it looks through:
//   the list tools/words.mjs makes of every text in the script and on the server: what each one is (a button, the grey words in a box...)
//   and where it stands. A text with something filled in is found by the whole sentence too ("Newest squad game 2 h ago");
//   names (heroes, items, ranks, the five...), medals, pictures and sounds;
//   every setting in the drawers: they're drawn once out of sight and looked through like a page, so what comes up is the real switch;
//   what people wrote: memories, notes, builds, the cards of Code Name and Wavelength;
//   the pages themselves. When you start to search, each one is opened out of sight and read, so a line that only the ledger's numbers make
//   is found as well, and every text knows a page where it can be seen.
// Beside the results stands a window with the page in it (ofWindow). It shows where the text is, and what it will look like.

// what a text is
const OF_KD = { p: "Grey words in a box", b: "Button", h: "Heading", l: "Name of a field", o: "Choice in a list", c: "Top of a column", k: "Link", i: "Shows when you point at it", s: "Read aloud, not shown", m: "Message", d: "Says what a picture is", v: "Browser's tab", n: "Menu", t: "Text", five: "One of the five", hero: "Hero", item: "Item", rank: "Rank", team: "Team or lane", souls: "Where souls come from", date: "Date", swap: "Anywhere" };
const OF_GROUPS = [["", "Everything"], ["word", "Texts and names"], ["set", "Settings"], ["pic", "Pictures"], ["snd", "Sounds"], ["own", "Written by us"]];
const ofPlain = s => String(s).toLowerCase().normalize("NFKC").replace(/[’‘`´]/g, "'").replace(/[“”„]/g, '"').replace(/…/g, "...").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
const HOLE = /\{\w+\}/g, ofHoles = s => [...new Set(String(s).match(HOLE) || [])], ofSafe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ofLine = s => new RegExp(`^${ofPlain(s).split(HOLE).map(ofSafe).join("(.+?)")}$`, "s");                          // a text with holes as a pattern for the finished line
const ofWide = () => matchMedia("(min-width:1240px)").matches, ofNap = ms => new Promise(r => setTimeout(r, ms));
const ofPageUrl = k0 => { const P = site?.players || [], g = site?.games?.[0]?.match_id; return k0 === "p" || k0 === "@p" ? `/p/${slug(P[0]?.name || "")}` : k0 === "match" || k0 === "@match" ? (g ? `/match/${g}` : "/games") : k0 === "vs" || k0 === "@vs" ? `/vs/${slug(P[0]?.name || "")}/${slug(P[1]?.name || "")}` : PAGES[k0]?.[1] || k0; };

// ---------- everything there is to find ----------
// names, and what they're called when nobody changed them
function ofNames() {
  const lib = Object.values(ITEM_BY_ID || {}), pic = u => thumb(u, 96, 96), M = { long: [], short: [] }; for (let i = 0; i < 12; i++) for (const k0 of ["long", "short"]) M[k0].push(new Date(Date.UTC(2026, i, 15)).toLocaleDateString("en-GB", { month: k0 }));
  const days = [4, 5, 6, 7, 8, 9, 10].flatMap(d => ["long", "short"].map(k0 => new Date(Date.UTC(2026, 0, d + 1)).toLocaleDateString("en-GB", { weekday: k0 }))), kinds = { rank: "rank", team: "team", lane: "team", souls: "souls" };
  const L = [...(site?.players || []).map(p => ({ k: p.name, kd: "five", pic: pic(p.photo), u: `/p/${slug(p.name)}` })), ...(OF.ref?.heroes || []).map(h => ({ k: h.name, kd: "hero", pic: pic(h.card || h.image) })), ...(lib.length ? lib : OF.ref?.items || []).map(x => ({ k: x.name, kd: "item", pic: x.image, u: "/items" })), ...OF.lib.game.map(([k0, kd]) => ({ k: k0, kd: kinds[kd] })), ...[...M.long, ...M.short, ...days].map(k0 => ({ k: k0, kd: "date" }))];
  const had = new Set(); return L.filter(x => x.k && !had.has(x.k) && had.add(x.k));
}
function ofAll() {
  if (OF.all) return OF.all; const had = new Set(), out = [], names = new Set(ofNames().map(x => x.k)), add = x => { if (had.has(x.k)) return; had.add(x.k); const seen = OF.seen?.get(x.k); if (seen) { x.u = seen.u; x.say = seen.say; x.kd = seen.kd && (x.kd === "t" || (x.kd === "s" && seen.kd !== "d")) ? seen.kd : x.kd; } out.push(x); };
  for (const [k0, on, sure, kd] of OF.lib.words) add({ t: "word", p: "words", k: k0, on, kd: kd[0] || "t", kds: kd, sure: sure || !names.has(k0), two: !sure });
  for (const [k0, on, kd] of OF.lib.server) add({ t: "word", p: "texts", k: k0, on, kd: kd === "w" ? "t" : kd, sure: 1 });
  for (const p of ["words", "texts"]) for (const k0 of Object.keys({ ...OF.d.book[p], ...OF.sets[p] })) add({ t: "word", p, k: k0, on: ["page"], kd: "t", sure: 1 });
  for (const [k0, x] of OF.lines || []) add({ t: "word", p: "texts", k: k0, on: ["page"], kd: x.kd, u: x.u, sure: 1 });
  for (const x of ofNames()) out.push({ t: "word", p: "names", k: x.k, on: [], kd: x.kd, pic: x.pic, u: x.u || OF.seen?.get(`\u0001${x.k}`)?.u, sure: 1 });
  OF.nameWords = null; for (const x of out) { x.q = ofPlain(x.k); x.bare = x.q.replace(HOLE, " ").replace(/\s+/g, " ").trim(); } return OF.all = out;
}
const ofNow = x => ofGet(x.p, x.k) ?? (x.two ? ofGet("texts", x.k) : null);
// every switch, field and list in the drawers, as they stand now
const OF_UNIT = ".of-ord>li,[data-find],.of-inks label,.of-rule,.of-may tbody tr,.of-dyes,.of-faces,[data-meta],.of-f,.of-sw,.of-snow";
// what people call things that go by another name in here: for a whole drawer, and word for word
const OF_ALSO = { words: "text texts sentence wording placeholder label", names: "rename nickname hero item", pictures: "image images photo photos icon icons art upload file", pages: "section sections order move hide show menu tab tabs layout", notice: "announcement banner news message", look: "color colors theme font fonts typeface background wallpaper logo css style favicon", medals: "badge badges achievement achievements", off: "throw thrown threw throwing game games match matches disable exclude ignore remove unfair fair count leaderboard leaderboards medal afk leave left", sounds: "sound volume loud mute audio music", games: "imposter time rounds poster", cards: "codename", questions: "wavelength cards", memories: "clip clips video videos photo photos", snow: "snowball throw reset ban", hats: "santa hat", yearbook: "note book close", players: "squad members friends", rules: "permission permissions rights allowed limit limits guests", discord: "announce channel ping message messages webhook hook embed post posts bot botghost telegram", visitors: "log logs guest guests visitor visitors account accounts who played play with table tables party", health: "status storage space quota limit", changes: "backup restore export import history log reset original copy" };
const OF_SAME = [["volume", "loud"], ["font", "fonts", "typeface", "letters"], ["background", "wallpaper", "behind the page"], ["logo", "masthead", "title at the top"], ["favicon", "tab icon", "browser's tab"], ["color", "colour"], ["colors", "colours"], ["image", "photo", "picture"], ["permission", "permissions", "rights", "who may do"], ["limit", "limits", "in a day"], ["hide", "shown"], ["show", "shown"], ["trees", "mountains", "forest"], ["rename", "called"], ["announcement", "banner", "note above"]];
const ofOther = q => OF_SAME.flatMap(g => g.filter(w => ` ${q} `.includes(` ${w} `)).flatMap(w => g.filter(v => v !== w).map(v => ` ${q} `.replace(` ${w} `, ` ${v} `).trim())));
function ofSettings() {
  if (OF.units) return OF.units; const out = [], keep = [OF.at, OF.f, OF.pick]; OF.f = ""; OF.pick = "";
  for (const R of OF_ROOMS) for (const at of R[0] === "pages" ? Object.keys(PAGES) : [""]) {
    if (!OF_ROOM[R[0]] || ["words", "names", "pictures", "medals", "off", "visitors", "memories", "health", "changes"].includes(R[0])) continue; if (at) OF.at = at; const box = document.createElement("template"); box.innerHTML = OF_ROOM[R[0]]();
    const heads = [...box.content.querySelectorAll("h2,h3")]; let n = -1; for (const el of box.content.querySelectorAll(OF_UNIT)) { n++;
      if (el.parentElement?.closest(OF_UNIT) || (R[0] === "sounds" && !el.closest(".of-card"))) continue; const ord = el.closest("[data-ord]"), part = ord?.dataset.ord || ""; if (at && at !== "home" && !part.startsWith("pages:")) continue;       // the menu and the links are the same on every page of that drawer
      const over = heads.filter(h => h.compareDocumentPosition(el) & 4), under = over.at(-1)?.textContent || "", top = over.filter(h => h.tagName === "H2").at(-1)?.textContent || "", say = el.tagName === "TR" ? el.querySelector("th").textContent : [el.dataset.find, el.textContent, ...[...el.querySelectorAll("input,textarea")].flatMap(i => [i.getAttribute("aria-label"), i.type === "text" || i.tagName === "TEXTAREA" ? i.getAttribute("value") || i.textContent : ""])].filter(Boolean).join(" ");
      out.push({ t: "set", room: R, at, n, on: part.startsWith("pages:") ? PAGES[at][0] : under, q: ofPlain(`${part.startsWith("pages:") ? PAGES[at][0] : `${top} ${under}`} ${say}`), first: ofPlain(el.dataset.find || el.querySelector("b,.of-l,span")?.textContent || el.textContent), html: ord ? `<ol class="of-ord" data-ord="${part}">${el.outerHTML}</ol>` : el.tagName === "TR" ? `<div class="of-may"><table>${box.content.querySelector(".of-may thead")?.outerHTML || ""}<tbody>${el.outerHTML}</tbody></table></div>` : el.outerHTML }); } }
  for (const R of OF_ROOMS) out.push({ t: "set", room: R, on: "", q: ofPlain(`${R[1]} ${R[2]} ${OF_ALSO[R[0]] || ""}`), door: ofPlain(`${R[1]} ${R[2]} ${OF_ALSO[R[0]] || ""}`).split(/[^\p{L}\p{N}']+/u), first: ofPlain(R[1]), html: `<p class="of-p">${esc(R[2])}.</p>` }); [OF.at, OF.f, OF.pick] = keep; return OF.units = out;
}
// "Open the drawer" on something that was found: the drawer opens on that very thing
function ofLand() { const x = OF.land; OF.land = null; const el = x?.n != null && $("#of-main")?.querySelectorAll(OF_UNIT)[x.n]; if (!el) return false; const r = el.getBoundingClientRect(); scrollTo({ top: Math.max($(".office").getBoundingClientRect().top + scrollY - 4, r.top + scrollY - innerHeight * .4), behavior: "instant" }); el.classList.add("of-land"); setTimeout(() => el.classList.remove("of-land"), 2600); return true; }
// what people wrote. It's fetched when you start to search
const ofTheirs = () => OF.own ||= (async () => {
  const get = u => fetch(u, { cache: "no-store" }).then(r => r.json()).catch(() => ({})), [cards, asks, builds] = await Promise.all([get("/play/cards"), get("/wavelength/cards"), get("/?type=builds&game=0"), ofMems(), itemLib().catch(() => 0), ofRef()]);
  OF.cards = { easy: cards.easy || [], hard: cards.hard || [] }; OF.asks = asks.cards || []; OF.builds = builds.builds || []; OF.all = null;
})();
const ofOwnList = () => [...(OF.mem || []).map(p => ({ t: "own", q: ofPlain(`${ofMemNow(p).title} ${(p.with || []).join(" ")}`), first: ofPlain(ofMemNow(p).title), say: "Memory", html: () => ofMemRow(p) })),
  ...["easy", "hard"].flatMap(m => (OF.cards?.[m] || []).map(c => ({ t: "own", q: ofPlain(c.w), first: ofPlain(c.w), say: `Code Name card, ${m}`, href: "/edit", html: () => `<input data-in="card:${m}:${esc(c.id)}" value="${esc(OF.sets.card?.[`${m}:${c.id}`] ?? c.w)}" maxlength="24" aria-label="The word on the card">` }))),
  ...(OF.asks || []).map(c => { const o = OF.sets.ask?.[c.id] || c; return { t: "own", q: ofPlain(`${c.l} ${c.r}`), first: ofPlain(c.l), say: "Wavelength question", href: "/play/questions", html: () => `<div class="of-duo even"><input data-in="ask:${esc(c.id)}:l" value="${esc(o.l)}" maxlength="60" aria-label="Left side"><input data-in="ask:${esc(c.id)}:r" value="${esc(o.r)}" maxlength="60" aria-label="Right side"></div>` }; }),
  ...Object.entries(OF.d.state?.notes || {}).flatMap(([y, b]) => Object.entries(b.notes).map(([nm, x]) => ({ t: "own", q: ofPlain(`${nm} ${x.text}`), first: ofPlain(x.text), say: `Note in the book of ${y}`, href: `/yearbook/${y}`, html: () => `<p class="of-note1"><b>${esc(nm)}</b> ${esc(x.text)}</p>${ofBtn(`do:note-drop:${nm}:${y}`, "Take it out", "warn", 'data-sure="Sure?"')}` }))),
  ...(OF.builds || []).map(b => ({ t: "own", q: ofPlain(`${b.name} ${b.by} ${b.hero_name}`), first: ofPlain(b.name), say: "Build", href: `/b/${b.id}`, html: () => `<p class="of-note1"><b>${esc(b.name)}</b> ${esc(b.hero_name || "")}, by ${esc(b.by)}. Only ${esc(b.by)} can rename it.</p>` }))];

// ---------- how well something fits what was typed (0: not at all) ----------
const ofNear = (a, b) => { if (Math.abs(a.length - b.length) > 1) return false; let i = 0, j = 0, miss = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++miss > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else if (a[i] === b[j + 1] && a[i + 1] === b[j]) { i += 2; j += 2; } else { i++; j++; } } return miss + (a.length - i) + (b.length - j) <= 1; };   // one letter off, or two swapped
function ofFit(q, s, first = s) {
  if (!q || !s) return 0; if (first === q || s === q) return 1000; if (first.startsWith(q)) return 820 - Math.min(200, first.length - q.length); const i = s.indexOf(q), edge = i >= 0 && !/[\p{L}\p{N}]/u.test(s[i - 1] || " "); if (i >= 0) return (edge ? 620 : q.length > 2 ? 430 : 0) - Math.min(200, (s.length - q.length) / 2);
  const W = s.split(/[^\p{L}\p{N}']+/u), T = q.split(/[^\p{L}\p{N}']+/u).filter(Boolean); if (!T.length) return 0; let off = 0, at = -1, order = true; for (const t0 of T) { const j = W.findIndex(w => w.startsWith(t0)); if (j >= 0) { if (j <= at || j > at + 3 && at >= 0) order = false; at = j; continue; } if (t0.length > 2 && W.some(w => ofNear(t0, w) || (w.length > t0.length && ofNear(t0, w.slice(0, t0.length))))) { off++; continue; } return 0; }
  return (off ? 210 - off * 40 : order ? 340 : 235) - Math.min(120, s.length / 4);
}
const ofEnds = s => s.replace(/^[\s·•|,:;.\-]+|[\s·•|,:;\-]+$/g, "");                                                       // dots and dashes that only stand between things
function ofLooked(q0) {
  const whole = ofPlain(q0), q = ofEnds(whole), raw = ofEnds(q0.trim()), out = [], words = q.split(/[^\p{L}\p{N}']+/u).filter(w => w.length > 2), all = ` ${q.replace(/[^\p{L}\p{N}']+/gu, " ")} `; if (!q) return out;
  const known = OF.nameWords ||= new Set(ofAll().filter(x => x.p === "names").flatMap(x => x.q.split(/[^\p{L}\p{N}']+/u))), justNames = words.length > 0 && words.every(w => known.has(w));
  for (const x of ofAll()) {
    const now = ofNow(x), hole = x.k.includes("{") && x.bare.length > 1; let s = Math.max(ofFit(q, x.bare, x.bare), now != null ? ofFit(q, ofPlain(now)) : 0); if (s >= 1000 && !hole) s += x.k === raw ? 34 : 14;                         // the very same, capitals and all, before one that only sounds the same
    if (x.say && x.say !== x.k && words.some(w => x.bare.includes(w))) s = Math.max(s, ofFit(q, x.sq ||= ofPlain(x.say)) - 15);                              // as it was last seen on a page (and not only what the site filled in)
    if (hole && s < 900 && q.length > 3 && (x.bare.length > 7 || /\d/.test(q) || words.some(w => known.has(w))) && ((x.re ||= ofLine(x.k)).test(q) || x.re.test(whole))) s = Math.max(s, 640 + Math.min(300, 330 * x.bare.length / q.length) + ((x.rc ||= new RegExp(`^${x.k.split(HOLE).map(ofSafe).join("(.+?)")}$`, "s")).test(q0.trim()) ? 24 : 0));      // the finished sentence was typed
    if (s < 600 && q.length > 7) { const y = x.only ??= x.bare.replace(/[^\p{L}\p{N}']+/gu, " ").trim(); if (y.length > (x.p === "names" ? 2 : 3) && all.includes(` ${y} `)) s = Math.max(s, 250 + Math.min(180, y.length * 7) + (raw.includes(x.k) ? 9 : 0) + (x.p === "names" && justNames ? 140 : 0)); }        // it's a part of what was typed
    if (!s) continue; s += (x.sure ? 30 : 0) + ("pbhl".includes(x.kd) ? 14 : x.kd === "s" ? -40 : 0) + (now != null ? 25 : 0) + (x.u ? 10 : 0) + (x.p === "names" && s >= 1000 ? 60 : 0); out.push([s, x]); }
  for (const x of OF.d.medals) { const o = ofGet("medals", x.id) || {}, s = Math.max(ofFit(q, ofPlain(o.n || x.name)), ofFit(q, ofPlain(o.d || x.how)) * .95, ofFit(q, ofPlain(x.was)) * .8, q.length > 8 && q.includes(ofPlain(o.d || x.how)) ? 400 : 0); if (s > 0) out.push([s + 5, { t: "word", medal: x }]); }
  const same = ofOther(q); for (const x of ofSettings()) { const s = Math.max(ofFit(q, x.q, x.first), ...same.map(y => ofFit(y, x.q, x.first) * .9), x.door && words.length && words.every(w => x.door.some(d => d.startsWith(w) || (w.length > 4 && ofNear(w, d)))) ? 600 : 0); if (s > 0) out.push([s * .92, x]); }     // every word typed is what a drawer is about: it's among the first
  for (const p of OF.lib.pics) { const s = ofFit(q, ofPlain(ofPicName(p))); if (s > 0) out.push([s * .86, { t: "pic", pic: p }]); }
  for (const [h, L] of OF_SOUNDS) for (const [k0, l] of Object.entries(L)) { const s = ofFit(q, ofPlain(`${l} ${h} sound`), ofPlain(l)); if (s > 0) out.push([s * .84, { t: "snd", k: k0, l }]); }
  for (const x of ofOwnList()) { const s = ofFit(q, x.q, x.first); if (s > 0) out.push([s * .96, x]); }
  out.sort((a, b) => b[0] - a[0]); const best = out[0]?.[0] || 0; if (best >= 800) return out.filter(e => e[0] >= 250);                                          // it's right there: nothing that only sounds like it
  if (best < 300) for (const x of ofAll()) if (x.bare.length > 2 && ` ${q} `.includes(` ${x.bare} `)) out.push([200 + x.bare.length * 3 + (x.sure ? 5 : 0), x]);              // "Emissary 1": at least the part of it that is a text
  return out.sort((a, b) => b[0] - a[0]);
}

// ---------- what a text looks like where it stands ----------
const ofMock = (kd, s) => { const v = esc(s).replace(/\{(\w+)\}/g, "<i>$1</i>"); return kd === "b" ? `<span class="btn">${v}</span>` : kd === "m" ? `<span class="mk-m">${v}</span>` : `<span class="mk-${["p", "h", "l", "o", "c", "k", "i", "s", "d", "v", "n"].includes(kd) ? kd : "t"}">${kd === "s" ? ofI("volume-2") : kd === "d" ? ofI("image") : ""}${v}</span>`; };
// the sentence as it was last seen on a page, with teacup's words in it
const ofFilled = (x, v) => { if (!x.say || !x.k.includes("{")) return v; const m = new RegExp(`^${x.k.split(HOLE).map(ofSafe).join("(.+?)")}$`, "s").exec(x.say), ks = x.k.match(HOLE); return m ? v.replace(HOLE, h => { const i = ks.indexOf(h); return i < 0 ? h : m[i + 1]; }) : v; };
function ofCard(x) {
  const now = ofNow(x), v = now ?? x.k, hole = ofHoles(x.k), on = [...new Set(x.on.map(o => OF_PLACES[o]?.[0] || o))].slice(0, 3), nm = x.p === "names", can = !["trouble", "picture"].includes(x.on[0]) || x.u;
  return `<article class="of-r ${now != null ? "mine" : ""}" data-part="${x.p}" data-k="${esc(x.k)}" data-kd="${x.kd}" ${x.two ? 'data-two="1"' : ""}><header>${nm && x.pic ? `<img src="${esc(x.pic)}" alt="" loading="lazy">` : ""}<b>${esc(OF_KD[x.kd] || "Text")}</b><span>${esc(nm ? "wherever it stands" : on.join(", "))}</span>${can ? ofBtn("see", "See it on the page", "link") : ""}</header>${nm ? "" : `<div class="of-mock" aria-hidden="true">${ofMock(x.kd, ofFilled(x, v))}</div>`}<textarea rows="1" maxlength="${nm ? 120 : 1600}" aria-label="${esc(`What to say instead of: ${x.k}`)}">${esc(v)}</textarea><div class="of-ft">${ofFoot(x.k, now, hole)}</div></article>`;
}
const ofFoot = (k0, now, hole) => `${now != null ? `<span class="of-was">Was: ${esc(k0)}</span>${ofBtn("back", "Back to the original", "link")}` : ""}${hole.length ? `<em>Keep ${esc(hole.join(" "))}: the site fills it in</em>` : ""}`;
const ofEntry = c => ofAll().find(x => x.p === c.dataset.part && x.k === c.dataset.k) || { p: c.dataset.part, k: c.dataset.k, kd: c.dataset.kd || "t", on: ["page"], two: !!c.dataset.two };
// something was typed in one of the results
function ofTyped(c, v) {
  const x = ofEntry(c), to = v === x.k ? null : v; ofSet(x.p, x.k, to); if (x.two) ofSet("texts", x.k, to); const now = ofNow(x); c.classList.toggle("mine", now != null);
  const m = c.querySelector(".of-mock"), f = c.querySelector(".of-ft"); if (m) m.innerHTML = ofMock(x.kd, ofFilled(x, v)); if (f) f.innerHTML = ofFoot(x.k, now, ofHoles(x.k)); const lost = ofHoles(x.k).filter(h => !v.includes(h)); f?.classList.toggle("lost", now != null && lost.length > 0);
}
const ofRedo = c => { const x = ofEntry(c); if (c.classList.contains("k-new") || c.classList.contains("k-swap")) return ofFoundDraw(); c.outerHTML = ofCard(x); };

// ---------- the results ----------
const ofFound = () => `<div class="of-found" id="of-found">${ofFoundIn()}</div>`;
function ofFoundDraw() { const el = $("#of-found"); if (el) el.innerHTML = ofFoundIn(); else ofBody(); if ($("#of-found")?.querySelector("[data-look]")) owLoad(); ofFirst(); }
// the best one is shown on its page without being asked
function ofFirst() { clearTimeout(OF.st); OF.st = setTimeout(() => { const c = $("#of-found")?.querySelector(".of-r[data-part]:not(.k-new):not(.k-swap)"); if (c && OF.q.trim() && OF.cur !== c && !document.activeElement?.closest(".of-r")) ofSee(c, true); }, 700); }
function ofFoundIn() {
  const q = OF.q.trim(), A = ofLooked(q), by = {}; for (const e of A) (by[e[1].t] ||= []).push(e); const only = by[OF.only] ? OF.only : "", order = OF_GROUPS.slice(1).map(g => g[0]).filter(g => by[g] && (!only || only === g)).sort((a, b) => by[b][0][0] - by[a][0][0]), good = by.word?.[0]?.[0] || 0;
  const chips = `<div class="of-chips of-only" role="group" aria-label="What to show">${!A.length ? "" : OF_GROUPS.filter(([g]) => !g || by[g]).map(([g, l]) => `<button type="button" data-act="kind" data-v="${g}" aria-pressed="${only === g}">${l}<small>${g ? by[g].length : A.length}</small></button>`).join("")}<span class="of-reading" id="of-reading">${ofReading()}</span></div>`;
  OF.lands = []; const block = { word: L => L.map(([, x]) => x.medal ? `<article class="of-r"><header><b>Medal</b><span>${esc(TIER_NAME[x.medal.tier])}</span></header>${ofMedal(x.medal)}</article>` : ofCard(x)).join(""), set: L => L.map(([, x]) => `<article class="of-r k-set"><header>${ofI(x.room[3])}<b>${esc(x.room[1])}</b><span>${esc(x.on)}</span><a class="btn link" href="${ofHref(x.room)}" data-act="land:${OF.lands.push(x) - 1}">Open the drawer</a></header>${x.html}</article>`).join(""),
    pic: L => `<article class="of-r"><header>${ofI("image")}<b>Pictures</b></header><div class="of-pics">${L.map(([, x]) => ofPicBtn(x.pic)).join("")}</div></article>`, snd: L => `<article class="of-r"><header>${ofI("volume-2")}<b>Sounds</b></header>${L.map(([, x]) => ofSndRow(x.k, x.l)).join("")}</article>`, own: L => L.map(([, x]) => `<article class="of-r"><header><b>${esc(x.say)}</b>${x.href ? `<a class="btn link" href="${esc(x.href)}">Open it</a>` : ""}</header>${x.html()}</article>`).join("") };
  const most = { word: only || order.length < 2 ? OF.n : Math.min(OF.n, 24), set: only ? 200 : 6, pic: only ? 200 : 12, snd: only ? 60 : 6, own: only ? OF.n : 8 }, swap = ofSwapCard(q);
  const swapAt = good >= 1000 && order[0] === "word" ? 1 : 0; return `${chips}${A.length ? "" : `<p class="of-none">Nothing on the site says that${OF.readDone ? "" : " that I know of yet"}.</p>`}${swapAt ? "" : swap}${order.map((g, i) => { const L = by[g], cut = L.slice(0, most[g]), first = swapAt && !i ? L.filter(e => e[0] >= 1000).length : 0; return `<section aria-label="${esc(OF_GROUPS.find(x => x[0] === g)[1])}">${first ? block[g](cut.slice(0, first)) + swap + block[g](cut.slice(first)) : block[g](cut)}${L.length > cut.length ? `<p class="of-act">${only === g ? ofBtn("more", `Show ${Math.min(60, L.length - cut.length)} more`) : ofBtn("kind", `All ${L.length}: ${OF_GROUPS.find(x => x[0] === g)[1].toLowerCase()}`, "", `data-v="${g}"`)}</p>` : ""}</section>`; }).join("")}${only && only !== "word" ? "" : ofNewCard(q, good)}`;
}
// one word, swapped everywhere it stands
function ofSwapCard(q) {
  if (!/^[\p{L}\p{N}][\p{L}\p{N}'’ -]{1,30}$/u.test(q) || q.split(" ").length > 3 || (OF.only && OF.only !== "word")) return ""; const low = ofPlain(q), L = ofAll().filter(x => x.p !== "names" && new RegExp(`(^|[^\\p{L}\\p{N}])${ofSafe(low)}($|[^\\p{L}\\p{N}])`, "u").test(x.bare)); if (L.length < 2 || ofAll().some(x => x.p === "names" && x.kd !== "swap" && x.q === low)) return "";
  const small = L.some(x => x.k.includes(low)), k0 = small ? low : q, now = ofGet("names", k0); return `<article class="of-r k-swap ${now != null ? "mine" : ""}" data-part="names" data-k="${esc(k0)}" data-kd="swap"><header><b>The word “${esc(k0)}”</b><span>everywhere, in ${L.length} texts</span></header><textarea rows="1" maxlength="120" aria-label="${esc(`What to say instead of ${k0}, everywhere`)}">${esc(now ?? k0)}</textarea><div class="of-ft">${ofFoot(k0, now, [])}</div></article>`;
}
// it isn't on any list: change it by what it says
const ofNewCard = (q, good) => q.length < 3 || good >= 1000 ? "" : !/\p{L}{2}/u.test(q.replace(/\b(am|pm|k|min|h)\b/gi, "")) ? `<p class="of-p">A number the ledger counts can't be written over. How it looks can be changed: <button type="button" class="btn link" data-act="edit">click it on the page</button>.</p>` : `<article class="of-r k-new" data-part="texts" data-k="${esc(q)}" data-kd="t"><header><b>${good > 500 ? "Not the one?" : "Change it all the same"}</b><span>If the site says exactly “${esc(q)}”, it will say this instead</span></header><textarea rows="1" aria-label="${esc(`What to say instead of: ${q}`)}">${esc(ofGet("texts", q) ?? q)}</textarea><div class="of-ft">${ofFoot(q, ofGet("texts", q), ofHoles(q))}</div></article>`;
// the search was changed
// a new search brings the bar to the top, so the results and the window fit under it
const ofTop = () => { const y = $(".office").getBoundingClientRect().top + scrollY - 4; if (Math.abs(scrollY - y) > 6) scrollTo({ top: y, behavior: calm() || Math.abs(scrollY - y) > 700 ? "instant" : "smooth" }); };
function ofAsked() { const q = OF.q.trim(); OF.n = 60; OF.only = ""; try { history.replaceState(history.state, "", `${location.pathname}${q ? `?q=${encodeURIComponent(q)}` : ""}`); } catch (e) {} const was = $(".office")?.dataset.in; q && was === "find" ? ofFoundDraw() : ofBody(); if (q && was !== "find") ofTop(); if (q) ofFirst(); if (q) { ofRead(); ofTheirs().then(() => OF.q.trim() === q && !document.activeElement?.closest(".of-r") && ofFoundDraw()); } }

// ---------- reading the pages, out of sight ----------
const ofReading = () => OF.read && !OF.readDone ? `Reading the pages, so nothing is missed: ${OF.read[0]} of ${OF.read[1]}` : "";
const ofPagesToRead = () => { const p = slug(site?.players?.[0]?.name || ""), g = site?.games?.[0]?.match_id; return ["/", "/games", g ? `/match/${g}` : "", ...PTABS.map(([k0]) => `/p/${p}/${k0}`), "/medals", "/weekly", "/weekly/current", ...["", "/book", "/rank", "/stats", "/weekly_moments", "/lineup"].map(k0 => `/boards${k0}`), "/items", "/items/build", "/items/broker", "/items/christmas", "/memories", "/play", "/play/whose", "/yearbook", `/yearbook/${p}`, ofPageUrl("vs"), "/winter"].filter(Boolean); };
const OF_OPEN = { memories: ["#mem-add"], home: ["#me-chip", "dialog[open] [data-hero]", "door"], items: ["[data-item]"], medals: [".ticket button", ".ticket"], b: ["[data-info]"] };          // what has to be pressed before some texts show; never a table of the party games, friends may be sitting there
async function ofFrame(cls, w0, h0) { const f = document.createElement("iframe"); f.className = cls; f.title = "A page of the site"; f.src = "/games"; if (w0) { f.tabIndex = -1; f.setAttribute("aria-hidden", "true"); f.style.cssText = `position:fixed;left:-3000px;top:0;width:${w0}px;height:${h0}px;border:0;visibility:hidden`; document.body.append(f); } return f; }
const ofUp1 = async f => { for (let i = 0; i < 80 && !f.contentWindow?.$frame; i++) await ofNap(120); return f.contentWindow?.$frame ? f.contentWindow : null; };
// a page is ready when nothing is still being waited for and its writing has stopped growing
async function ofStill(w, most = 7000) { let last = "", same = 0; for (const t0 = performance.now(); performance.now() - t0 < most;) { await ofNap(140); const v = w.document?.querySelector("#view"), now = v && !v.querySelector(".skel,.skeleton,#fp-head.wait") && v.textContent.length ? `${w.location.pathname} ${v.textContent.length}` : ""; same = now && now === last ? same + 1 : 0; last = now; if (same > 1) return true; } return false; }
const OF_KDS = { placeholder: "p", title: "i", "aria-label": "s", alt: "d", "data-tip": "i" };
const ofKindOf = el => el.closest("button,.btn,summary") ? "b" : el.closest("h1,h2,h3,h4") ? "h" : el.closest("option,select") ? "o" : el.closest("th,dt") ? "c" : el.closest("label") ? "l" : el.closest(".tabs") ? "n" : el.closest("a") ? "k" : "t";
// all the writing on a page that's open in a frame: f(text, what it is, where)
function ofLines(w, f) {
  const d = w.document, shown = el => el && el.getClientRects().length > 0; for (let T = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT), x; (x = T.nextNode());) { const s = x.data.trim(), p = x.parentElement; if (s.length > 1 && /\p{L}{2}/u.test(s) && !p.closest("script,style,[data-own],.testbit") && !(p.closest(".nmx") && !p.closest("a")) && shown(p)) f(w.$frame.done.get(x)?.was?.trim() || s, ofKindOf(p), x, s); }
  for (const [a, kd] of Object.entries(OF_KDS)) for (const el of d.querySelectorAll(`[${a}]`)) { let s = el.getAttribute(a).trim(); if (a === "data-tip") { const b = d.createElement("p"); b.innerHTML = s.replace(/<br\s*\/?>/g, "\n"); for (const y of b.textContent.split("\n")) if (/\p{L}{2}/u.test(y)) f(y.trim(), kd, el, y.trim()); continue; } if (/\p{L}{2}/u.test(s) && !el.closest("[data-own]") && shown(el)) f(w.$frame.done.get(el)?.[a]?.was || s, kd, el, s); }
}
async function ofRead(again) {
  if (OF.read && !again) return; const U = ofPagesToRead(), kept = `${OF.d.build} ${OF.d.test ? "test" : ""}`; OF.read = [0, U.length]; OF.readDone = false; OF.seen ||= new Map(); OF.lines ||= new Map(); await ofTheirs();
  // what was read last time is good for half a day: it's there at once, and read again when it's older
  if (!again) try { const K = JSON.parse(localStorage.getItem("ffx-office-read") || "null"); if (K?.b === kept && Date.now() - K.at < 432e5) { OF.seen = new Map(K.seen); OF.lines = new Map(K.lines); OF.all = null; OF.readDone = true; const r = $("#of-reading"); if (r) r.textContent = ""; return OF.q.trim() && !document.activeElement?.closest(".of-r") ? ofFoundDraw() : 0; } } catch (e) {}
  await ofNap(900);
  const f = await ofFrame("of-peek", 1280, 900), w = await ofUp1(f), known = new Map(), names = new Set(ofNames().map(x => x.k.toLowerCase())), T = OF.lib.server.filter(x => x[0].includes("{")).map(x => [new RegExp(`^${x[0].split(HOLE).map(ofSafe).join("(.+?)")}$`, "s"), x[0]]); for (const [k0] of [...OF.lib.words, ...OF.lib.server]) known.set(k0, 1);
  // nothing but names, numbers and texts that are on the list already
  const aName = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...names].sort((a, b) => b.length - a.length).map(ofSafe).join("|")})(?![\\p{L}\\p{N}])`, "giu"), only = s => { const r = ` ${s} `.replace(aName, " "); return r.replace(/\b(am|pm|st|nd|rd|th|k|min|h)\b/gi, " ").split(/[^\p{L}\p{N}' -]+|\s\d[\d.,:–-]*\s?/u).every(y => !/\p{L}{2}/u.test(y) || known.has(y.trim())); };
  // a line put together from several texts ("The Archmother wins. zes is the MVP.") is found by each of them
  const tall = ofNames().map(x => x.k).filter(k0 => k0.length > 2); let long = []; const joined = y => { let r = y; for (const k0 of long) if (k0.length <= r.length && r.includes(k0)) { r = r.replace(k0, " "); if (!/\p{L}{2}/u.test(r)) return true; } return only(r); };
  for (const u of U) {
    while (Date.now() - (OF.typed || 0) < 700) await ofNap(200); if (!w || !$(".office")) break; try { await w.$frame.go(u); await ofStill(w); const at = u.split("/")[1] || "home";
      const take = () => { long = [...w.$frame.rec.keys()].filter(k0 => k0.length > 2).sort((a, b) => b.length - a.length); ofLines(w, (s, kd) => { const key = w.$frame.rec.get(s), k0 = typeof key === "string" ? key : known.has(s) ? s : T.find(([re]) => re.test(s))?.[1]; if (k0) { const h = OF.seen.get(k0); if (!h || ("sd".includes(h.kd || "t") && !"sd".includes(kd))) OF.seen.set(k0, { u, say: s, kd }); return; } for (const b of s.includes(" · ") ? s.split(" · ") : [s]) { const y = b.trim(); if (y.length < 2 || y.length > 300 || known.has(y) || (kd === "s" && /\d/.test(y)) || T.some(([re]) => re.test(y)) || w.$frame.rec.has(y) || only(y) || joined(y)) continue; if (!OF.lines.has(y)) OF.lines.set(y, { u, kd }); } }); };
      take(); ofLines(w, (s, kd, x) => { if (x.nodeType === 3) for (const nm of tall) if (s.includes(nm) && !OF.seen.has(`\u0001${nm}`)) OF.seen.set(`\u0001${nm}`, { u }); });      // where each name can be seen
      if (at === "memories") { w.document.querySelector("#mem-add")?.click(); await ofNap(250); take(); }
    } catch (e) {} OF.read[0]++; OF.all = null; const r = $("#of-reading"); if (r) r.textContent = ofReading();
  }
  f.remove(); OF.readDone = true; if (w && OF.read[0] === U.length) try { localStorage.setItem("ffx-office-read", JSON.stringify({ b: kept, at: Date.now(), seen: [...OF.seen], lines: [...OF.lines] })); } catch (e) {} const r = $("#of-reading"); if (r) r.textContent = ""; if (OF.q.trim() && !document.activeElement?.closest(".of-r")) ofFoundDraw();
}

// ---------- the window beside the results: a page of the site, with what you're changing in it ----------
const ofWinRooms = { pages: () => ofPageUrl(PAGES[OF.at] ? OF.at : "home"), notice: () => "/", look: () => "/", games: () => "/play", names: () => OF.win?.u || "/", words: () => OF.win?.u || "/" };
function ofWindow() {
  const el = $("#of-view"); if (!el) return; const on = ofWide() && (OF.q.trim() || ofWinRooms[OF.room]); el.hidden = !on; $(".office").classList.toggle("two", !!on); if (!on) return;
  if (!OF.win?.f?.isConnected) { el.innerHTML = ofGlass(); OF.win = { u: "", f: null }; ofFrame("of-pane").then(async f => { f.src = OF.q.trim() ? "/" : ofWinRooms[OF.room]?.() || "/"; el.querySelector(".of-glass").append(f); OF.win.f = f; f.addEventListener("load", () => ofWired(f)); const w = await ofUp1(f); if (!w) return; OF.win.w = w; OF.win.u = f.contentWindow.location.pathname; OF.win.ready = true; if (ofOpen().length) ofDress(); if (OF.win.want) { const x = OF.win.want; OF.win.want = null; ofSee(x, true); } }); return; }
  if (!OF.q.trim()) ofGo(ofWinRooms[OF.room]());
}
const ofGlass = () => `<div class="of-win"><div class="of-wbar"><select id="of-wat" aria-label="The page in the window">${Object.entries(PAGES).map(([k0, p]) => `<option value="${k0}">${esc(p[0])}</option>`).join("")}</select><span class="seg" role="group" aria-label="How wide"><button type="button" data-wide="" aria-pressed="true" aria-label="As on a phone">${ofI("smartphone")}</button><button type="button" data-wide="1" aria-pressed="false" aria-label="As on a computer">${ofI("monitor")}</button></span><a class="btn" id="of-wgo" href="/" target="_blank" rel="noopener">Open it</a></div><div class="of-glass"></div><p class="of-wsay" id="of-wsay" role="status">Click anything in here to change it.</p></div>`;
const ofSays = s => { const el = $("#of-wsay") || document.querySelector(".of-pop #of-wsay"); if (el) el.textContent = s; };
async function ofGo(u) { const W = OF.win; if (!W?.ready || !u) return W?.w; const at = u.split("/")[1] || "home", sel = $("#of-wat"), go = $("#of-wgo"); if (sel && PAGES[at]) sel.value = at; if (go) go.href = u; if (W.w.location.pathname !== u) { W.u = u; await W.w.$frame.go(u); await ofStill(W.w, 6000); } return W.w; }
// what isn't saved yet, on the page in the window
async function ofDress() { const W = OF.win; if (!W?.ready) return; const b = ofBook(); try { ofPaint(b.look, [W.w.document]); await W.w.$frame.dress({ ...publicBook(b), css: OF.lib.themes[b.look.theme] }, ownCss(b)); if (W.last) { const x = W.last; await ofStill(W.w, 3000); await ofRing(x, () => OF.win?.last === x); } } catch (e) {} }
function ofShow() { OF.units = null; clearTimeout(OF.wt); OF.wt = setTimeout(ofDress, 420); }
// where something stands on the page in the frame: a piece of writing, or whatever carries it
function ofSpot(w, x) {
  const now = ofGet(x.p, x.k), ks = [x.k, now].filter(Boolean), res = ks.filter(k0 => k0.includes("{")).map(k0 => new RegExp(`^${k0.split(HOLE).map(ofSafe).join("(.+?)")}$`, "s")), nm = x.p === "names" && new RegExp(`(^|[^\\p{L}\\p{N}])(${ks.map(ofSafe).join("|")})($|[^\\p{L}\\p{N}])`, x.k === x.k.toLowerCase() ? "iu" : "u"); let best = null;
  ofLines(w, (s, kd, at, say) => { if (best && best[1] < 1) return; const hit = nm ? nm.test(s) || nm.test(say) : w.$frame.rec.get(s) === x.k || w.$frame.rec.get(say) === x.k || ks.includes(s) || ks.includes(say) || res.some(re => re.test(s) || re.test(say)); const part = !nm && !hit && ks.some(k0 => k0.length > 3 && (s.includes(k0) || say.includes(k0))); if (hit || part) { const el = at.nodeType === 3 ? at.parentElement : at, score = (hit ? 0 : 2) + (el.closest("#view,dialog") ? 0 : .5) + (kd === "s" || kd === "d" ? 1.5 : 0); if (!best || score < best[1]) best = [at, score]; } });
  return best?.[0] || null;
}
function ofPoint(x) {
  const w = OF.win?.w, d = w?.document; if (!d) return false; d.querySelectorAll(".of-hl").forEach(e => e.remove()); const at = ofSpot(w, x); if (!at) return false; const el = at.nodeType === 3 ? at.parentElement : at, box = el.closest("dialog") || d.body, G = d.createRange(), z = OF.win.f.closest(".far") ? (OF.win.near ? 1.4 : 3) : 1; ofShut(d, el); let r; if (at.nodeType === 3) { G.selectNodeContents(at); r = G.getBoundingClientRect(); } if (!r?.width) r = el.getBoundingClientRect();
  if (box === d.body) w.scrollTo({ top: Math.max(0, r.top + w.scrollY - w.innerHeight * .42), behavior: "instant" }); else box.scrollTop += r.top - w.innerHeight * .42; r = at.nodeType === 3 ? (G.selectNodeContents(at), G.getBoundingClientRect()) : el.getBoundingClientRect(); const o = box === d.body ? { x: w.scrollX, y: w.scrollY } : { x: box.scrollLeft - box.getBoundingClientRect().left, y: box.scrollTop - box.getBoundingClientRect().top }, hl = d.createElement("i"); hl.className = "of-hl";
  const [px, py] = at.nodeType === 3 ? [6, 5] : [1, 1];                            // a box of its own gets the ring close around it, off its label
  hl.style.cssText = `position:absolute;z-index:99999;pointer-events:none;left:${r.left + o.x - px}px;top:${r.top + o.y - py}px;width:${r.width + 2 * px}px;height:${r.height + 2 * py}px;border-radius:7px;box-shadow:0 0 0 ${3 * z}px #F2CF7A,0 0 0 ${(at.nodeType === 3 ? 6 : 5) * z}px rgba(16,29,40,.75),0 0 ${22 * z}px ${8 * z}px rgba(242,207,122,.55)`; box.append(hl); OF.win.ringed = () => at.isConnected && (at.nodeType === 3 && (G.selectNodeContents(at), G.getBoundingClientRect().width) ? G : el).getBoundingClientRect(); if (OF.win.near) { const g = OF.win.f.parentElement, W0 = g.clientWidth / .72; g.style.setProperty("--x", Math.round(Math.max(0, Math.min(1280 - W0, r.left + r.width / 2 - W0 / 2)) * .72)); } return true;
}
const ofShut = (d, keep) => d.querySelectorAll("dialog[open]").forEach(q => { if (!keep || !q.contains(keep)) q.close(); });
// as wide as on a computer. near: closer up, for what only a wide page has
function ofFar(on, near = false) { const g = OF.win?.f?.closest(".of-win"); if (!g) return; OF.win.near = near; g.classList.toggle("far", on); g.classList.toggle("near", near); g.querySelectorAll("[data-wide]").forEach(x => x.setAttribute("aria-pressed", String(!!x.dataset.wide === on))); }
// parts of a page only get their real height once they come into view, so what was pointed at may move for a moment: the ring goes with it,
// until teacup scrolls in there himself
function ofRing(x, live = () => true) {
  const W = OF.win; if (!ofPoint(x)) return false; W.hand = false;
  (async () => { for (let i = 0; i < 16; i++) { await ofNap(i < 4 ? 80 : 220); if (OF.win !== W || W.last !== x || W.hand || !live()) return; const r = W.ringed?.(), h = W.w.document.querySelector(".of-hl")?.getBoundingClientRect(); if (!r || !h || Math.abs(r.top - h.top - (h.height - r.height) / 2) > 3 || Math.abs(r.left - h.left - (h.width - r.width) / 2) > 3 || h.top < 0 || h.bottom > W.w.innerHeight) ofPoint(x); } })();
  return true;
}
// finds it in the window: on the page as it stands, behind whatever opens something, and last on a wide page
async function ofLook(x, at, n0) {
  const W = OF.win, d = W.w.document, live = () => n0 === OF.seeing && OF.win === W; if (W.near) { ofFar(false); await ofNap(120); } if (ofPoint(x)) return ofRing(x, live);
  for (const s of OF_OPEN[at] || []) {
    if (!s.startsWith("dialog")) ofShut(d); if (s === "door") W.w.$frame.door(); else { const b = d.querySelector(s); if (!b) continue; b.click(); }
    for (let i = 0; i < 12; i++) { await ofNap(120); if (!live()) return null; if (ofPoint(x)) return ofRing(x, live); if (i > 2 && d.querySelector("dialog[open]")) break; }
  }
  ofShut(d); if (W.f.closest(".far")) return false; ofFar(true, true); await ofNap(260); if (!live()) return null; if (ofPoint(x)) return ofRing(x, live); ofFar(false); return false;
}
const ofWhere = (x, ok, at) => ok ? `Here it is: ${PAGES[at]?.[0] || OF_PLACES[x.on?.[0]]?.[0] || "the page"}${OF.win.near ? ", on a wide screen" : ""}.` : x.kd === "m" ? "A message: it only shows for a moment, when it's needed." : x.kd === "s" ? "This one is only read aloud." : ["imposter", "wavelength", "codename"].includes(x.on?.[0]) ? `This one is at the ${OF_PLACES[x.on[0]][0]} table. You see it once you sit down there.` : "It isn't on the page right now. It shows up when there's a reason to.";
const ofPageOf = x => (OF.here?.k === x.k && OF.here.u) || x.u || ofPageUrl(OF_PLACES[x.on?.find(o => OF_PLACES[o]?.[1])]?.[1] || "/");
async function ofSee(c, quiet) {
  const x = c.dataset ? ofEntry(c) : c; if (c.dataset) OF.cur = c; if (!ofWide()) return quiet ? 0 : ofPeep(x); if (!OF.win?.ready) { if (OF.win) OF.win.want = x; return; }
  const n0 = OF.seeing = (OF.seeing || 0) + 1, u = ofPageOf(x), at = u.split("/")[1] || "home"; OF.win.last = x; ofSays("Looking for it…"); await ofGo(u); if (n0 !== OF.seeing) return;
  const ok = await ofLook(x, at, n0); if (ok !== null) ofSays(ofWhere(x, ok, at));
}
// on a small screen the window opens over the office
async function ofPeep(x) {
  document.querySelector(".of-pop")?.remove(); const dlg = document.createElement("dialog"); dlg.className = "of-pop office"; dlg.innerHTML = `<div class="of-win"><div class="of-wbar"><b id="of-wn">${esc(x.k)}</b><button type="button" class="btn" data-shut>Close</button></div><div class="of-glass"></div><p class="of-wsay" id="of-wsay" role="status">Opening the page…</p></div>`; document.body.append(dlg); dlg.showModal(); const keep = OF.win, f = await ofFrame("of-pane"); f.src = ofPageOf(x); dlg.querySelector(".of-glass").append(f);
  dlg.addEventListener("click", e => { if (e.target === dlg || e.target.closest("[data-shut]")) dlg.close(); }); dlg.addEventListener("close", () => { dlg.remove(); OF.win = keep; });
  const w = await ofUp1(f); if (!w || !dlg.open) return; OF.win = { f, w, u: w.location.pathname, ready: true, last: x }; const b = ofBook(); if (ofOpen().length) { ofPaint(b.look, [w.document]); await w.$frame.dress({ ...publicBook(b), css: OF.lib.themes[b.look.theme] }, ownCss(b)); } await ofStill(w); const at = w.location.pathname.split("/")[1] || "home", ok = await ofLook(x, at, OF.seeing); if (ok !== null) ofSays(ofWhere(x, ok, at));
}
// the page in the window opens things of its own; the typing stays where it was
let ofHad = null, ofTab = 0;
// @part admin
document.addEventListener("focusin", e => { if (e.target.closest?.(".office") && e.target.matches("input,textarea,select,button")) ofHad = e.target; });
// @part admin
document.addEventListener("keydown", e => { if (e.key === "Tab") ofTab = performance.now(); }, true);
// a click in the window brings up what was clicked on
function ofWired(f) {
  const d = f.contentDocument, w = f.contentWindow; if (!d || d.$of) return; d.$of = 1; d.documentElement.classList.add("of-in"); const st = d.createElement("style"); st.textContent = "html.of-in,html.of-in *{cursor:pointer!important}html.of-in{scrollbar-width:thin}"; d.head.append(st);
  d.addEventListener("click", e => { if (!e.isTrusted) return; e.preventDefault(); e.stopImmediatePropagation(); const h = ofUnder(d, e.clientX, e.clientY); if (!h) return; if (h.im) { const nm = w.$frame.pic(h.im.getAttribute("src") || h.im.getAttribute("href")); if (OF.lib.pics.includes(nm)) { OF.q = ofPicName(nm); } else return ofPicture(nm, h.im.src, async v => { ofSet("pics", nm, v); ofAgain(); }); } else { const own = h.el?.closest?.("[data-own]"), s = (h.node ? w.$frame.done.get(h.node)?.was || h.node.data : h.say).trim(), key = w.$frame.rec.get(s); OF.q = s; OF.here = { k: typeof key === "string" ? key : s, u: w.location.pathname }; if (own) OF.here = null; } const box = $("#of-q"); box.value = OF.q; play("tap"); ofAsked(); scrollTo({ top: Math.min(scrollY, $(".of-desk").getBoundingClientRect().bottom + scrollY - 40) }); }, true);
  w.addEventListener("focus", () => setTimeout(() => { if (performance.now() - ofTab > 400 && ofHad?.isConnected && document.activeElement === f) ofHad.focus({ preventScroll: true }); }));
  for (const ev of ["wheel", "touchmove"]) d.addEventListener(ev, () => { if (OF.win) OF.win.hand = true; }, { passive: true });
  for (const ev of ["pointerdown", "mousedown", "submit"]) d.addEventListener(ev, e => { if (e.isTrusted) { e.stopImmediatePropagation(); if (ev !== "pointerdown") e.preventDefault(); } }, true);
}
// @part admin
document.addEventListener("change", e => { if (e.target.id === "of-wat") ofGo(ofPageUrl(e.target.value)); });
// @part admin
document.addEventListener("click", e => { const b = e.target.closest("[data-wide]"); if (!b) return; ofFar(!!b.dataset.wide); setTimeout(() => OF.win?.last && ofRing(OF.win.last), 200); });
