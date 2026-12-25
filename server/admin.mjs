// ============================================================
// THE OFFICE: what teacup changes on the site without touching the code (/admin)
// ============================================================
// Everything lives in the lobby object (never in KV): one record per part of the site ("site:words", "site:look"...), "site:log" with the
// last changes so any of them can be taken back, and "sitefile:<id>" for a picture or sound that was uploaded. The page gets the public
// half of it in its head (worker.js, siteBook), the bot and the server read the rest. An empty record means: as it was built.
// Who may write is decided in worker.js, from the cookie. What a change may contain is decided here.
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B\u2028-\u202E\u2060-\u206F]/g, " ").slice(0, max);
const line = (v, max) => clean(v, max).replace(/\s+/g, " ").trim();
const num = (v, a, z, d) => { const n = Number(v); return v !== "" && v != null && Number.isFinite(n) ? Math.max(a, Math.min(z, n)) : d; };
const list = (v, ok, max = 40) => [...new Set((Array.isArray(v) ? v : []).filter(x => ok.includes(x)))].slice(0, max);
const own = v => /^own:[a-z0-9]{6,16}$/.test(v || "") ? v : null;
const tight = o => { for (const k in o) if (o[k] === undefined || o[k] === "" || o[k] === null || (typeof o[k] === "object" && !Array.isArray(o[k]) && !Object.keys(o[k]).length) || (Array.isArray(o[k]) && !o[k].length)) delete o[k]; return o; };

export const TABS = ["home", "games", "medals", "weekly", "boards", "items", "memories", "play", "yearbook"];
export const HOME = ["date", "legend", "head", "roster", "snow", "front", "chase", "pulse", "book", "latest"];
export const PARTY = ["codename", "imposter", "wavelength", "whose"];
// a game teacup is still working on: gray on the wall for everybody else, and only he gets in, until he opens it in the office
const UNFINISHED = ["codename"];
export const shutGames = G => PARTY.filter(k => (G?.only?.includes(k) || UNFINISHED.includes(k)) && !G?.open?.includes(k));
export const POSTS = ["new_game", "special", "weekly", "milestone", "almanac", "share"];
const LOOKS = ["telegram", "ribbon", "stamp", "note"], HIDE = ["snow", "lights", "pines", "caps", "hats", "corners", "grain"];
const VARS = ["--paper", "--paper-hi", "--paper-lo", "--ink", "--ink-2", "--ink-3", "--gold", "--gold-dk", "--brass", "--brass-lt", "--win", "--loss", "--leather", "--leather-2", "--leather-3", "--sky-1", "--sky-2", "--sky-3"];
const FACES = ["Limelight", "Playfair Display SC", "Old Standard TT", "UnifrakturMaguntia", "Josefin Sans", "Barlow Condensed", "Rock Salt", "Caveat"];

// ---- the parts that are long lists of small changes: key -> how one of them is kept (null = leave it out) ----
const noTags = (v, key) => key.includes("<") ? v : v.replace(/[<>]/g, "");
const ENTRY = {
  words: (v, key) => typeof v === "string" && key.length <= 900 ? noTags(clean(v, 1600), key) : null,          // the site's own words, by what they were
  texts: (v, key) => typeof v === "string" && key.length <= 400 ? noTags(clean(v, 800), key) : null,            // anything else that's written on a page, by what it says
  pics: v => own(v),                                                                                            // a picture, by its name
  medals: v => { const o = tight({ n: line(v?.n, 60), d: line(v?.d, 160) }); return Object.keys(o).length ? o : null; },
  sounds: v => { const s = v?.s === "off" ? "off" : own(v?.s) || (/^[a-z]+\/[a-z-]+$/.test(v?.s || "") ? v.s : ""), o = tight({ s, v: v?.v == null || Number(v.v) === 1 ? undefined : num(v.v, 0, 2, 1), g: s && s !== "off" ? num(v?.g, .05, 12, 1) : undefined }); return Object.keys(o).length ? o : null; },
  meta: v => { const o = tight({ t: line(v?.t, 120), d: line(v?.d, 300) }); return Object.keys(o).length ? o : null; }
};
const MOST = { words: 3000, texts: 600, pics: 300, medals: 200, sounds: 300, meta: 60 };
// ---- the parts that are saved whole ----
const WHOLE = {
  tabs: v => tight({ order: list(v?.order, TABS), off: list(v?.off, TABS), extra: (Array.isArray(v?.extra) ? v.extra : []).map(x => ({ n: line(x?.n, 24), u: /^(https:\/\/|\/)[^\s"'<>]{1,300}$/.test(x?.u || "") ? x.u : "" })).filter(x => x.n && x.u).slice(0, 4) }),
  home: v => tight({ order: list(v?.order, HOME), off: list(v?.off, HOME) }),
  notice: v => { const o = tight({ text: line(v?.text, 280), link: /^(https:\/\/|\/)[^\s"'<>]{0,300}$/.test(v?.link || "") ? v.link : "", label: line(v?.label, 40), look: LOOKS.includes(v?.look) ? v.look : "telegram", all: v?.all === true || undefined, from: num(v?.from, 1.7e9, 4e9, undefined), until: num(v?.until, 1.7e9, 4e9, undefined), off: v?.off === true || undefined }); return o.text ? { ...o, id: line(v?.id, 12) || Math.random().toString(36).slice(2, 8) } : {}; },
  look: v => { const vars = {}; for (const k of VARS) if (/^#[0-9a-f]{6}$/i.test(v?.vars?.[k] || "")) vars[k] = v.vars[k].toUpperCase(); return tight({ vars, theme: /^[a-z]{3,12}$/.test(v?.theme || "") ? v.theme : "", hide: list(v?.hide, HIDE), flakes: num(v?.flakes, 0, 3, undefined), face: FACES.includes(v?.face) && v.face !== "Limelight" ? v.face : "", logo: own(v?.logo) }); },
  volume: v => ({ v: num(v?.v, 0, 1.5, 1) }),
  games: v => { const art = {}, rules = {}; for (const g of PARTY) { if (/^[A-Z][\w-]{1,50}$/.test(v?.art?.[g] || "")) art[g] = v.art[g]; const r = v?.rules?.[g]; if (r) { const o = g === "imposter" ? tight({ min: num(r.min, 3, 10, undefined), rounds: num(r.rounds, 1, 3, undefined) }) : g === "codename" ? tight({ easy: num(r.easy, 0, 600, undefined), hard: num(r.hard, 0, 600, undefined) }) : {}; if (Object.keys(o).length) rules[g] = o; } } return tight({ order: list(v?.order, PARTY), off: list(v?.off, PARTY), only: list(v?.only, PARTY), open: list(v?.open, PARTY), art, rules }); },
  snow: v => tight({ off: v?.off === true || undefined, free: v?.free === true || undefined }),
  posts: v => { const o = {}; for (const k of POSTS) { const p = v?.[k]; if (p) { const x = tight({ off: p.off === true || undefined, t: line(p.t, 200), d: clean(p.d, 1200).trim(), f: line(p.f, 120), c: /^#[0-9a-f]{6}$/i.test(p.c || "") ? p.c : "" }); if (Object.keys(x).length) o[k] = x; } } return o; },
  book: v => { const closes = {}; for (const [y, ts] of Object.entries(v?.closes || {})) if (/^20\d\d$/.test(y) && num(ts, 1.7e9, 4e9, 0)) closes[y] = Math.round(Number(ts)); return tight({ closes }); }
};
export const PARTS = [...Object.keys(ENTRY), ...Object.keys(WHOLE)], EMPTY = Object.freeze(Object.fromEntries([["rev", 0], ...PARTS.map(p => [p, {}])]));
const LOG_MOST = 120, FILE_MAX = 1.8e6, FILES_MAX = 60e6, HOLD = 120000;   // one record holds this much of a "before"

// what the page itself needs; the rest stays on the server
export function publicBook(b) {
  const now = Date.now() / 1000, o = { rev: b.rev || 0 }; for (const k of ["words", "texts", "pics", "medals", "sounds", "home", "games", "snow", "book"]) if (b[k] && Object.keys(b[k]).length) o[k] = b[k];
  const shut = shutGames(b.games); if (shut.length) o.games = { ...o.games, shut };
  if (b.volume?.v != null && b.volume.v !== 1) o.volume = b.volume.v; if (b.look?.flakes != null) o.flakes = b.look.flakes;
  if (b.notice?.text && !b.notice.all && noticeOn(b.notice, now)) o.notice = 1; return o;
}
export const noticeOn = (n, now = Date.now() / 1000) => !!n?.text && !n.off && (!n.from || now >= n.from) && (!n.until || now < n.until);

export class Office {
  constructor(storage) { this.st = storage; this.ready = null; }
  async load() {
    this.ready ||= (async () => {
      const got = await this.st.get([...PARTS.map(p => `site:${p}`), "site:rev", "site:files"]); this.b = { rev: got.get("site:rev") || 0 }; for (const p of PARTS) this.b[p] = got.get(`site:${p}`) || {}; this.files = got.get("site:files") || [];
    })();
    await this.ready; return this;
  }
  async log() { return (await this.st.get("site:log")) || []; }
  async keep(who, part, label, before, put) {
    const L = await this.log(), e = { id: Math.random().toString(36).slice(2, 10), at: Math.floor(Date.now() / 1000), by: who, part, label: line(label, 140) };
    if (JSON.stringify(before).length < HOLD) e.before = before;
    this.b.rev = Math.max(this.b.rev + 1, Math.floor(Date.now() / 1000)); L.unshift(e); let size = 0; const kept = L.slice(0, LOG_MOST).filter(x => (size += JSON.stringify(x).length) < 1.4e6);
    await this.st.put({ ...put, "site:rev": this.b.rev, "site:log": kept });
  }
  async act(who, a) {
    const bad = (error, status = 400) => ({ error, status }), part = String(a.part || "");
    if (a.a === "set" && ENTRY[part]) {          // some of a list: { key: new value, or null to go back to how it was }
      const T = this.b[part], before = {}, n = Object.entries(a.put || {}).slice(0, MOST[part]); let did = 0;
      for (const [k0, v] of n) { const key = String(k0); if (!key || key === "__proto__") continue; const x = v === null ? null : ENTRY[part](v, key), had = T[key] ?? null; if (JSON.stringify(x) === JSON.stringify(had)) continue; before[key] = had; if (x === null) delete T[key]; else T[key] = x; did++; }
      if (Object.keys(T).length > MOST[part] || JSON.stringify(T).length > 1.5e6) { for (const [k, v] of Object.entries(before)) if (v === null) delete T[k]; else T[k] = v; return bad("That's more changes than there is room for."); }
      if (did) await this.keep(who, part, a.label || Object.keys(before)[0], before, { [`site:${part}`]: T });
      return { ok: true, did };
    }
    if (a.a === "put" && WHOLE[part]) {          // a part as a whole
      const v = WHOLE[part](a.v || {}), was = this.b[part]; if (JSON.stringify(v) === JSON.stringify(was)) return { ok: true, did: 0 };
      this.b[part] = v; await this.keep(who, part, a.label || part, was, { [`site:${part}`]: v }); return { ok: true, did: 1 };
    }
    if (a.a === "undo") {
      const L = await this.log(), e = L.find(x => x.id === a.id); if (!e) return bad("That change isn't on the list any more.", 404); if (!("before" in e)) return bad("That change was too big to take back.", 409);
      const label = `Took back: ${e.label}`;
      if (e.part === "all") return this.act(who, { a: "import", v: e.before, label });
      return ENTRY[e.part] ? this.act(who, { a: "set", part: e.part, put: e.before, label }) : this.act(who, { a: "put", part: e.part, v: e.before, label });
    }
    if (a.a === "import" || a.a === "clear") {   // everything at once: a saved copy, or how the site was built
      const src = a.a === "clear" ? (part && part !== "all" ? { ...this.b, [part]: {} } : {}) : a.v; if (!src || typeof src !== "object") return bad("There's nothing in that file.");
      const before = Object.fromEntries(PARTS.map(p => [p, this.b[p]])), put = {}, next = {};
      for (const p of PARTS) { const v = src[p]; next[p] = !v || typeof v !== "object" ? {} : WHOLE[p] ? (Object.keys(v).length ? WHOLE[p](v) : {}) : Object.fromEntries(Object.entries(v).slice(0, MOST[p]).map(([k, x]) => [k, ENTRY[p](x, k)]).filter(([k, x]) => x !== null && k !== "__proto__")); put[`site:${p}`] = next[p]; }
      Object.assign(this.b, next); await this.keep(who, "all", a.label || (a.a === "clear" ? "Everything back to how it was built" : "Settings from a file"), before, put); return { ok: true, did: 1 };
    }
    if (a.a === "dropfile") {
      const i = this.files.findIndex(f => f.id === a.id); if (i < 0) return bad("That file isn't here.", 404); const [f] = this.files.splice(i, 1), ref = `own:${f.id}`;
      for (const [k, v] of Object.entries(this.b.pics)) if (v === ref) delete this.b.pics[k]; for (const [k, v] of Object.entries(this.b.sounds)) if (v.s === ref) delete this.b.sounds[k]; if (this.b.look.logo === ref) delete this.b.look.logo;
      await this.st.delete(`sitefile:${f.id}`); await this.keep(who, "files", `Threw away ${f.name}`, {}, { "site:files": this.files, "site:pics": this.b.pics, "site:sounds": this.b.sounds, "site:look": this.b.look }); return { ok: true };
    }
    return bad("Unknown request.");
  }
  // what a file is, is read from its first bytes, never from its name
  async addFile(name, buf) {
    const bad = (error, status = 400) => ({ error, status }), u = new Uint8Array(buf), s = String.fromCharCode(...u.slice(0, 16)); if (!u.length) return bad("That file is empty."); if (u.length > FILE_MAX) return bad("That file is too heavy: 1.8 MB at most.", 413);
    const type = s.startsWith("\x89PNG") ? "image/png" : s.startsWith("\xFF\xD8\xFF") ? "image/jpeg" : s.startsWith("GIF8") ? "image/gif" : s.startsWith("RIFF") && s.slice(8, 12) === "WEBP" ? "image/webp" : s.slice(4, 12) === "ftypavif" ? "image/avif"
      : s.startsWith("ID3") || (u[0] === 0xFF && (u[1] & 0xE0) === 0xE0) ? "audio/mpeg" : s.startsWith("OggS") ? "audio/ogg" : s.startsWith("RIFF") && s.slice(8, 12) === "WAVE" ? "audio/wav" : s.slice(4, 8) === "ftyp" ? "audio/mp4" : s.startsWith("fLaC") ? "audio/flac" : null;
    if (!type) return bad("Only pictures (PNG, JPG, WebP, GIF, AVIF) and sounds (MP3, OGG, WAV, M4A).", 415);
    if (this.files.reduce((a, f) => a + f.size, 0) + u.length > FILES_MAX) return bad("The cupboard is full. Throw some files away first.", 413);
    const f = { id: Array.from(crypto.getRandomValues(new Uint8Array(10)), x => "abcdefghjkmnpqrstuvwxyz23456789"[x % 31]).join(""), name: line(name, 80) || "file", type, size: u.length, at: Math.floor(Date.now() / 1000) };
    this.files.unshift(f); await this.st.put({ [`sitefile:${f.id}`]: { type, b: buf }, "site:files": this.files }); return { ok: true, file: f };
  }
  async file(id) { return /^[a-z0-9]{6,16}$/.test(id) ? this.st.get(`sitefile:${id}`) : null; }
}

// ---- the page as teacup has set it up ----
const esc = v => String(v ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const tellPage = (html, b, css) => html.replace(/<script src="\/a\/app\./, x => `<script>self.$site=${JSON.stringify({ ...publicBook(b), ...(css ? { css } : {}) }).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, " ")}</script>${x}`);
export function dressPage(html, b, { path = "/", seen = "", dyed = {} } = {}) {
  if (!b?.rev) return tellPage(html, EMPTY);   // nothing was changed in the office yet
  const w = s => b.words[s] ?? s, L = b.look || {}, cls = (L.hide || []).map(x => `no-${x}`), css = dyed[L.theme];
  if (css) for (const [was, now] of Object.entries(css)) html = html.replaceAll(was, now);      // the styles in another colour
  // the menu: names, order, what's left out, and links of teacup's own
  if (Object.keys(b.tabs).length || Object.keys(b.words).length) html = html.replace(/(<nav class="tabs"[^>]*>)([\s\S]*?)(<\/nav>)/, (_, a, m, z) => {
    const T = Object.fromEntries([...m.matchAll(/<a [^>]*data-tab="(\w+)"[^>]*>[^<]*<\/a>/g)].map(x => [x[1], x[0].replace(/data-t="([^"]*)">[^<]*</, (_, s) => `data-t="${s}">${esc(w(s))}<`)])), order = [...(b.tabs.order || []), ...TABS].filter((x, i, l) => l.indexOf(x) === i && T[x] && !(b.tabs.off || []).includes(x));
    return `${a}${order.map(x => T[x]).join("")}${(b.tabs.extra || []).map(x => `<a href="${esc(x.u)}"${x.u.startsWith("/") ? "" : ` target="_blank" rel="noopener"`} data-tab="own">${esc(x.n)}</a>`).join("")}${z}`; });
  const vars = Object.entries(L.vars || {}).map(([k, v]) => `${k}:${v}`); if (L.face) vars.push(`--display:"${L.face}",Georgia,serif`);
  if (vars.length) html = html.replace("</head>", () => `<style>:root{${vars.join(";")}}</style></head>`);
  if (cls.length) html = html.replace(/<html lang="en" class="([^"]*)"/, (_, c) => `<html lang="en" class="${`${c} ${cls.join(" ")}`.trim()}"`);
  if (L.logo) html = html.replace(/<img class="wordmark"[^>]*>/, () => `<img class="wordmark own" src="/site/file/${L.logo.slice(4)}" alt="${esc(w("Fairfax"))}" fetchpriority="high">`);
  const N = b.notice; if (noticeOn(N) && seen !== N.id && (N.all || path === "/")) html = html.replace('<main class="sheet"', () => `<aside class="notice n-${N.look}" id="notice" data-id="${esc(N.id)}"><p>${esc(N.text)}${N.link ? ` <a href="${esc(N.link)}"${N.link.startsWith("/") ? "" : ` target="_blank" rel="noopener"`}>${esc(N.label || N.link.replace(/^https:\/\//, ""))}</a>` : ""}</p><button type="button" aria-label="Close">×</button></aside><main class="sheet"`);
  return tellPage(html, b, css);
}
// a post for Discord in teacup's words: {title}, {text} and {footer} stand for what the site would have written
export function dressPost(p, payload) {
  const e = payload.embeds?.[0]; if (!p || !e) return payload; const f = (s, was) => s ? s.replace(/\{title\}/g, was.title || "").replace(/\{text\}/g, was.description || "").replace(/\{footer\}/g, was.footer?.text || "") : undefined;
  const o = { ...e }; if (p.t) o.title = f(p.t, e).slice(0, 250); if (p.d) o.description = f(p.d, e).slice(0, 3900); if (p.f) o.footer = { ...e.footer, text: f(p.f, e).slice(0, 2000) }; if (p.c) o.color = parseInt(p.c.slice(1), 16);
  return { ...payload, embeds: [o, ...payload.embeds.slice(1)] };
}
