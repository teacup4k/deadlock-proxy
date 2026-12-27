// ============================================================
// THE OFFICE: what teacup changes on the site without touching the code (/admin)
// ============================================================
// Everything lives in the lobby object (never in KV): one record per part of the site ("site:words", "site:look"...), "site:log" with the
// last changes so any of them can be taken back, and "sitefile:<id>" for a picture or sound that was uploaded. The page gets the public
// half of it in its head (worker.js, siteBook), the bot and the server read the rest. An empty record means: as it was built.
// Who may write is decided in worker.js, from the cookie. What a change may contain is decided here.
import { TABS, PARTY, LOOKS, HIDE, VARS, FACES, PAGES, RULES, MAY, PAINT, partsOf, publicBook, ownCss, noticeOn } from "./house.mjs";
import { WIRE } from "./wire.mjs";
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B\u2028-\u202E\u2060-\u206F]/g, " ").slice(0, max);
const line = (v, max) => clean(v, max).replace(/\s+/g, " ").trim();
const num = (v, a, z, d) => { const n = Number(v); return v !== "" && v != null && Number.isFinite(n) ? Math.max(a, Math.min(z, n)) : d; };
const list = (v, ok, max = 40) => [...new Set((Array.isArray(v) ? v : []).filter(x => ok.includes(x)))].slice(0, max);
const own = v => /^own:[a-z0-9]{6,16}$/.test(v || "") ? v : null;
const tight = o => { for (const k in o) if (o[k] === undefined || o[k] === "" || o[k] === null || (typeof o[k] === "object" && !Array.isArray(o[k]) && !Object.keys(o[k]).length) || (Array.isArray(o[k]) && !o[k].length)) delete o[k]; return o; };

const whole = c => { let d = 0; for (const x of c) { if (x === "{") d++; if (x === "}" && --d < 0) return ""; } return d ? "" : c; };   // his own CSS: every bracket closed, or it would spill over the rest
const hex = v => /^#[0-9a-f]{6}$/i.test(v || "") ? v.toUpperCase() : "", place = v => /^(https:\/\/|\/)[^\s"'<>]{0,300}$/.test(v || "") ? v : "", person = v => /^[A-Za-z]\w{1,19}$/.test(v || "");
// one thing on a page, by a selector: "@memories .mem-go .btn" only on that page, without the @ on all of them
const MARK = /^(@[a-z]{1,12} )?[\w\s.#>:()\-[\]="~+*]{1,320}$/;

// ---- the parts that are long lists of small changes: key -> how one of them is kept (null = leave it out) ----
const noTags = (v, key) => key.includes("<") ? v : v.replace(/[<>]/g, "");
const ENTRY = {
  words: (v, key) => typeof v === "string" && key.length <= 900 ? noTags(clean(v, 1600), key) : null,          // the site's own words, by what they were
  texts: (v, key) => typeof v === "string" && key.length <= 400 ? noTags(clean(v, 800), key) : null,            // anything else that's written on a page, by what it says
  names: (v, key) => typeof v === "string" && key.length <= 80 && /[\p{L}\p{N}]/u.test(key) ? noTags(line(v, 120), key) : null,        // a word or a name, wherever it stands
  marks: (v, key) => { if (!MARK.test(key)) return null; const o = tight({ c: hex(v?.c), b: hex(v?.b), z: num(v?.z, .5, 3, undefined), f: FACES.includes(v?.f) ? v.f : "", h: v?.h === true || undefined, n: line(v?.n, 80) }); if (o.z === 1) delete o.z; return Object.keys(o).some(k => k !== "n") ? o : null; },   // how one thing looks, or that it's gone
  pics: v => own(v),                                                                                            // a picture, by its name
  medals: v => { const o = tight({ n: line(v?.n, 60), d: line(v?.d, 160) }); return Object.keys(o).length ? o : null; },
  sounds: v => { const s = v?.s === "off" ? "off" : own(v?.s) || (/^[a-z]+\/[a-z-]+$/.test(v?.s || "") ? v.s : ""), o = tight({ s, v: v?.v == null || Number(v.v) === 1 ? undefined : num(v.v, 0, 2, 1), g: s && s !== "off" ? num(v?.g, .05, 12, 1) : undefined }); return Object.keys(o).length ? o : null; },
  meta: v => { const o = tight({ t: line(v?.t, 120), d: line(v?.d, 300) }); return Object.keys(o).length ? o : null; },
  off: (v, key) => /^\d{6,12}$/.test(key) && v && typeof v === "object" ? tight({ r: line(v.r, 80), at: Math.round(num(v.at, 1.7e9, 4e9, Date.now() / 1000)) }) : null      // a game that doesn't count, and why
};
const MOST = { words: 3000, texts: 1500, names: 800, marks: 300, pics: 300, medals: 200, sounds: 300, meta: 60, off: 400 };
// ---- the parts that are saved whole ----
const WHOLE = {
  tabs: v => tight({ order: list(v?.order, TABS), off: list(v?.off, TABS), extra: (Array.isArray(v?.extra) ? v.extra : []).map(x => ({ n: line(x?.n, 24), u: /^(https:\/\/|\/)[^\s"'<>]{1,300}$/.test(x?.u || "") ? x.u : "" })).filter(x => x.n && x.u).slice(0, 8) }),
  pages: v => { const o = {}; for (const k in PAGES) { const all = Object.keys(partsOf(k)), x = tight({ order: list(v?.[k]?.order, all), off: list(v?.[k]?.off, all) }); if (x.order?.join() === all.join()) delete x.order; if (Object.keys(x).length) o[k] = x; } return o; },
  head: v => { const o = tight({ h: line(v?.h, 160), p: line(v?.p, 320), link: place(v?.link), until: num(v?.until, 1.7e9, 4e9, undefined), off: v?.off === true || undefined }); return o.h ? o : {}; },
  blocks: v => { const L = (Array.isArray(v?.list) ? v.list : []).slice(0, 12).map(x => tight({ id: /^[a-z0-9]{4,12}$/.test(x?.id || "") ? x.id : Math.random().toString(36).slice(2, 8), at: PAGES[x?.at] ? x.at : "home", end: x?.end === true || undefined, look: LOOKS.includes(x?.look) ? x.look : "telegram", h: line(x?.h, 90), p: clean(x?.p, 1500).trim(), pic: own(x?.pic), link: place(x?.link), label: line(x?.label, 40), off: x?.off === true || undefined })).filter(x => x.h || x.p || x.pic); return L.length ? { list: L } : {}; },
  nums: v => { const o = {}; for (const [k, [was, a, z]] of Object.entries(RULES)) { const n = num(v?.[k], a, z, was); if (Math.round(n) !== was) o[k] = Math.round(n); } return o; },
  may: v => { const o = {}; for (const [k, [, was]] of Object.entries(MAY)) if (Array.isArray(v?.[k])) { const L = [...new Set(v[k].filter(person))].slice(0, 5).sort(); if (was === 1 || L.join() !== [...was].sort().join()) o[k] = L; } return o; },
  paint: v => { const o = {}; for (const [k, [, was]] of Object.entries(PAINT)) { const c = hex(v?.[k]); if (c && c !== was) o[k] = c; } return o; },
  squad: v => tight({ c: tight(Object.fromEntries(Object.entries(v?.c || {}).filter(([k, x]) => person(k) && hex(x)).slice(0, 5).map(([k, x]) => [k, hex(x)]))) }),
  notice: v => { const o = tight({ text: line(v?.text, 280), link: /^(https:\/\/|\/)[^\s"'<>]{0,300}$/.test(v?.link || "") ? v.link : "", label: line(v?.label, 40), look: LOOKS.includes(v?.look) ? v.look : "telegram", all: v?.all === true || undefined, from: num(v?.from, 1.7e9, 4e9, undefined), until: num(v?.until, 1.7e9, 4e9, undefined), off: v?.off === true || undefined }); return o.text ? { ...o, id: line(v?.id, 12) || Math.random().toString(36).slice(2, 8) } : {}; },
  look: v => { const vars = {}; for (const k of VARS) if (/^#[0-9a-f]{6}$/i.test(v?.vars?.[k] || "")) vars[k] = v.vars[k].toUpperCase(); return tight({ vars, theme: /^[a-z]{3,12}$/.test(v?.theme || "") ? v.theme : "", hide: list(v?.hide, HIDE), flakes: num(v?.flakes, 0, 3, undefined), face: FACES.includes(v?.face) && v.face !== "Limelight" ? v.face : "", body: FACES.includes(v?.body) && v.body !== "Barlow" ? v.body : "", small: FACES.includes(v?.small) && v.small !== "Barlow Condensed" ? v.small : "", logo: own(v?.logo), title: Array.isArray(v?.title) && v.title.some(x => line(x, 60)) ? v.title.slice(0, 3).map(x => line(x, 60)) : [], icon: own(v?.icon), back: own(v?.back), backs: v?.backs === "tile" ? "tile" : "", css: whole(String(v?.css ?? "")).replace(/<|@import|javascript:|expression\(/gi, "").slice(0, 12000).trim() }); },
  volume: v => ({ v: num(v?.v, 0, 1.5, 1) }),
  games: v => { const art = {}, rules = {}; for (const g of PARTY) { if (/^[A-Z][\w-]{1,50}$/.test(v?.art?.[g] || "")) art[g] = v.art[g]; const r = v?.rules?.[g]; if (r) { const o = g === "imposter" ? tight({ min: num(r.min, 3, 10, undefined), rounds: num(r.rounds, 1, 3, undefined) }) : g === "codename" ? tight({ easy: num(r.easy, 0, 600, undefined), hard: num(r.hard, 0, 600, undefined) }) : {}; if (Object.keys(o).length) rules[g] = o; } } return tight({ order: list(v?.order, PARTY), off: list(v?.off, PARTY), only: list(v?.only, PARTY), open: list(v?.open, PARTY), art, rules }); },
  snow: v => tight({ off: v?.off === true || undefined, free: v?.free === true || undefined }),
  // Discord's messages (wire.mjs): a kind is off until it has `on`, the moment it was switched on. The rest is what teacup changed about it, {words} and all
  posts: v => cleanPosts(v),
  book: v => { const closes = {}; for (const [y, ts] of Object.entries(v?.closes || {})) if (/^20\d\d$/.test(y) && num(ts, 1.7e9, 4e9, 0)) closes[y] = Math.round(Number(ts)); return tight({ closes }); }
};
export function cleanPosts(v) {
  const now = Math.floor(Date.now() / 1000), since = on => on === true ? now : typeof on === "number" && on > 1.7e9 ? Math.min(now, Math.round(on)) : undefined;      // anything else means off
  const o = {}; for (const k of Object.keys(WIRE)) { const p = v?.[k]; if (!p || typeof p !== "object") continue; const x = tight({ on: since(p.on), a: line(p.a, 300), t: line(p.t, 240), d: clean(p.d, 1500).trim(), f: line(p.f, 240), b: line(p.b, 60), c: hex(p.c), p: ["them", "all"].includes(p.p) ? p.p : "", i: p.i === "off" ? "off" : "", nb: p.nb === true || undefined }); if (Object.keys(x).length) o[k] = x; }
  const from = tight({ n: line(v?.from?.n, 60), pic: own(v?.from?.pic) }); if (Object.keys(from).length) o.from = from; return o;
}
export const PARTS = [...Object.keys(ENTRY), ...Object.keys(WHOLE)], EMPTY = Object.freeze(Object.fromEntries([["rev", 0], ...PARTS.map(p => [p, {}])]));
const LOG_MOST = 120, FILE_MAX = 1.8e6, FILES_MAX = 60e6, HOLD = 120000;   // one record holds this much of a "before"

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
    if (a.a === "save") {                         // everything that was changed in one go: one line in the log, one way back
      const before = { sets: {}, puts: {} }, put = {}; let did = 0, full = false;
      for (const [p, S] of Object.entries(a.sets || {})) if (ENTRY[p] && S && typeof S === "object") {
        const T = this.b[p], was = {}; for (const [k0, v] of Object.entries(S).slice(0, MOST[p])) { const key = String(k0); if (!key || key === "__proto__") continue; const x = v === null ? null : ENTRY[p](v, key), had = T[key] ?? null; if (JSON.stringify(x) === JSON.stringify(had)) continue; was[key] = had; if (x === null) delete T[key]; else T[key] = x; did++; }
        if (Object.keys(was).length) { before.sets[p] = was; put[`site:${p}`] = T; } if (Object.keys(T).length > MOST[p] || JSON.stringify(T).length > 1.5e6) full = true; }
      for (const [p, v] of Object.entries(a.puts || {})) if (WHOLE[p]) { const x = WHOLE[p](v || {}), was = this.b[p]; if (JSON.stringify(x) === JSON.stringify(was)) continue; before.puts[p] = was; this.b[p] = x; put[`site:${p}`] = x; did++; }
      if (full) { for (const [p, was] of Object.entries(before.sets)) for (const [k, v] of Object.entries(was)) if (v === null) delete this.b[p][k]; else this.b[p][k] = v; for (const [p, was] of Object.entries(before.puts)) this.b[p] = was; return bad("That's more changes than there is room for."); }
      if (did) await this.keep(who, "save", a.label || "Several things", before, put); return { ok: true, did };
    }
    if (a.a === "put" && WHOLE[part]) {          // a part as a whole
      const v = WHOLE[part](a.v || {}), was = this.b[part]; if (JSON.stringify(v) === JSON.stringify(was)) return { ok: true, did: 0 };
      this.b[part] = v; await this.keep(who, part, a.label || part, was, { [`site:${part}`]: v }); return { ok: true, did: 1 };
    }
    if (a.a === "undo") {
      const L = await this.log(), e = L.find(x => x.id === a.id); if (!e) return bad("That change isn't on the list any more.", 404); if (!("before" in e)) return bad("That change was too big to take back.", 409);
      const label = `Took back: ${e.label}`;
      if (e.part === "all") return this.act(who, { a: "import", v: e.before, label }); if (e.part === "save") return this.act(who, { a: "save", ...e.before, label });
      return ENTRY[e.part] ? this.act(who, { a: "set", part: e.part, put: e.before, label }) : this.act(who, { a: "put", part: e.part, v: e.before, label });
    }
    if (a.a === "import" || a.a === "clear") {   // everything at once: a saved copy, or how the site was built
      const src = a.a === "clear" ? (part && part !== "all" ? { ...this.b, [part]: {} } : {}) : a.v; if (!src || typeof src !== "object") return bad("There's nothing in that file.");
      const before = Object.fromEntries(PARTS.map(p => [p, this.b[p]])), put = {}, next = {};
      for (const p of PARTS) { const v = src[p]; next[p] = !v || typeof v !== "object" ? {} : WHOLE[p] ? (Object.keys(v).length ? WHOLE[p](v) : {}) : Object.fromEntries(Object.entries(v).slice(0, MOST[p]).map(([k, x]) => [k, ENTRY[p](x, k)]).filter(([k, x]) => x !== null && k !== "__proto__")); put[`site:${p}`] = next[p]; }
      for (const [k, p] of Object.entries(next.posts)) if (p.on) p.on = before.posts?.[k]?.on || Math.floor(Date.now() / 1000);   // a message that comes on with a copy tells what happens from now on
      Object.assign(this.b, next); await this.keep(who, "all", a.label || (a.a === "clear" ? "Everything back to how it was built" : "Settings from a file"), before, put); return { ok: true, did: 1 };
    }
    if (a.a === "dropfile") {
      const i = this.files.findIndex(f => f.id === a.id); if (i < 0) return bad("That file isn't here.", 404); const [f] = this.files.splice(i, 1), ref = `own:${f.id}`;
      for (const [k, v] of Object.entries(this.b.pics)) if (v === ref) delete this.b.pics[k]; for (const [k, v] of Object.entries(this.b.sounds)) if (v.s === ref) delete this.b.sounds[k]; for (const k of ["logo", "icon", "back"]) if (this.b.look[k] === ref) delete this.b.look[k]; if (this.b.blocks.list) this.b.blocks = { list: this.b.blocks.list.map(x => x.pic === ref ? (({ pic, ...y }) => y)(x) : x) };
      await this.st.delete(`sitefile:${f.id}`); await this.keep(who, "files", `Threw away ${f.name}`, {}, { "site:files": this.files, "site:pics": this.b.pics, "site:sounds": this.b.sounds, "site:look": this.b.look, "site:blocks": this.b.blocks }); return { ok: true };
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
  const mine = ownCss(b); if (mine) html = html.replace("</head>", () => `<style id="own-css">${mine}</style></head>`);
  html = html.replace(/<title>([^<]*)<\/title>/, (_, s) => `<title>${s.split(" · ").map(x => { const y = x.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"'), z = w(y); return z === y ? x : esc(z); }).join(" · ")}</title>`);
  if (L.icon) html = html.replace(/<link rel="(icon|apple-touch-icon)"[^>]*>/g, (_, k) => `<link rel="${k}" href="/site/file/${L.icon.slice(4)}">`);
  if (cls.length) html = html.replace(/<html lang="en" class="([^"]*)"/, (_, c) => `<html lang="en" class="${`${c} ${cls.join(" ")}`.trim()}"`);
  if (L.logo) html = html.replace(/<img class="wordmark"[^>]*>/, () => `<img class="wordmark own" src="/site/file/${L.logo.slice(4)}" alt="${esc(w("Fairfax"))}" data-tl="Fairfax" fetchpriority="high">`);
  const N = b.notice; if (noticeOn(N) && seen !== N.id && (N.all || path === "/")) html = html.replace('<main class="sheet"', () => `<aside class="notice n-${N.look}" id="notice" data-id="${esc(N.id)}"><p>${esc(N.text)}${N.link ? ` <a href="${esc(N.link)}"${N.link.startsWith("/") ? "" : ` target="_blank" rel="noopener"`}>${esc(N.label || N.link.replace(/^https:\/\//, ""))}</a>` : ""}</p><button type="button" aria-label="Close">×</button></aside><main class="sheet"`);
  return tellPage(html, b, css);
}
// the name and the picture of the site when somebody puts it on their phone's home screen
export const dressManifest = (m, b) => { const w = s => b.words?.[s] || s, pic = b.look?.icon; return { ...m, name: w(m.name), short_name: w(m.short_name), ...(pic ? { icons: [{ src: `/site/file/${pic.slice(4)}`, sizes: "any", purpose: "any" }] } : {}) }; };
