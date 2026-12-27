// ============================================================
// THE GUEST BOOK: who made a guest pass, and who played what with whom (the office's log)
// ============================================================
// Only teacup reads it (/admin/visitors, checked in worker.js). Kept in the lobby object, never in KV:
//   "vis:g:<guest id>"  a pass: { id, n: name, h: hero, a: which picture, at: made, seen: last here, was: [{ n: an earlier name, at }] }
//   "vis:t:<key>"       one evening at a table (or one go at "Whose game?"): { k, g: game, c: table, a: from, z: until, on: who is there right
//                       now, who: [{ id, n, g: 1 for a guest, h, a, f: from, t: until, n1: how many they played }], did: [what was played, newest last], n: how many }
// Times are in seconds. The key starts with the time, so the newest are found from the end.
//
// The rooms tell the lobby who sits there each time something changes (WaveRoom.report); a game or a round that ended comes along with that,
// with a key of its own, so nothing is written down twice. People who come back to the same table within a quarter of an hour go on with the
// same line. No addresses, no devices, nothing a person didn't pick themselves.
export const GAMES = ["codename", "imposter", "wavelength", "whose"];
const AWAY = 15 * 60, KEEP = 180 * 86400, MOST = 1500, DID = 60, GUESTS = 1500, LONELY = 40;   // LONELY: how many quizzes a day by people without a pass are written down
const cut = (v, n) => String(v ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, n), num = v => Number.isFinite(Number(v)) ? Number(v) : 0;
const isId = v => typeof v === "string" && /^(g:[0-9a-f]{8,20}|squad:\w{1,20}|nobody)$/.test(v), ids = v => (Array.isArray(v) ? v : []).filter(isId).slice(0, 24);
const art = v => ["card", "gloat", "critical"].includes(v) ? v : "card";
// what a finished game is written down as
const DONE = {
  codename: d => ({ m: d.m === "hard" ? "hard" : "easy", w: d.w === 1 ? 1 : 0, y: d.y === "assassin" ? "assassin" : "words", t: [ids(d.t?.[0]), ids(d.t?.[1])], p: [0, 1].map(i => isId(d.p?.[i]) ? d.p[i] : ""), l: [num(d.l?.[0]), num(d.l?.[1])], ...(d.solo ? { solo: 1 } : {}) }),   // t: who sat on which side, p: the two spymasters, w: who won, l: cards left
  imposter: d => ({ s: cut(d.s, 40), i: isId(d.i) ? d.i : "", r: d.r === "squad" ? "squad" : "imposter", y: cut(d.y, 10), o: ids(d.o) }),
  wavelength: d => ({ l: cut(d.l, 60), r: cut(d.r, 60), c: cut(d.c, 80), p: isId(d.p) ? d.p : "", v: Object.fromEntries(Object.entries(d.v || {}).filter(([k]) => isId(k)).slice(0, 24).map(([k, v]) => [k, num(v)])) }),
  whose: d => ({ q: Math.max(0, Math.min(10, num(d.q))), ok: Math.max(0, Math.min(10, num(d.ok))), pts: Math.max(0, Math.min(100000, Math.round(num(d.pts)))), of: 10 })
};

// who took part in it: somebody who only watched didn't play
const PLAYED = { codename: d => d.t.flat(), imposter: d => d.o, wavelength: d => [d.p, ...Object.keys(d.v)], whose: () => [] };

export class Visitors {
  constructor(storage) { this.st = storage; this.ready = null; }
  async load() {
    this.ready ||= (async () => {
      const [t, g] = [await this.st.list({ prefix: "vis:t:", reverse: true, limit: MOST + 500 }), await this.st.list({ prefix: "vis:g:", limit: GUESTS + 200 })];
      this.T = [...t.values()].reverse(); this.G = new Map([...g.values()].map(x => [x.id, x]));   // oldest first
    })();
    await this.ready; return this;
  }
  // the next line's key: the second it starts in, and which one of that second it is. Always after the one before it
  key(now) { const last = this.T.at(-1)?.k || "", s = now.toString(36).padStart(8, "0"), was = last.slice(0, 8); return s > was ? `${s}000` : `${was}${(parseInt(last.slice(8), 36) + 1).toString(36).padStart(3, "0")}`; }
  // once a day: what's older than half a year goes, and guests nobody has seen since then
  async sweep(now) {
    const day = Math.floor(now / 86400); if (this.day === day) return; this.day = day;
    const old = this.T.filter((x, i) => x.z < now - KEEP || i < this.T.length - MOST), gone = [...this.G.values()].sort((a, b) => b.seen - a.seen).filter((g, i) => g.seen < now - KEEP || i >= GUESTS), keys = [...old.map(x => `vis:t:${x.k}`), ...gone.map(g => `vis:g:${g.id}`)];
    this.T = this.T.filter(x => !old.includes(x)); for (const g of gone) this.G.delete(g.id); for (let i = 0; i < keys.length; i += 100) await this.st.delete(keys.slice(i, i + 100));
  }
  // a guest: just made (or changed) their pass, or came back with one that was made before there was a book
  async guest(w, { made = false, now = Math.floor(Date.now() / 1000) } = {}) {
    if (!isId(w?.id) || !w.id.startsWith("g:")) return null; await this.load(); let g = this.G.get(w.id); const n = cut(w.name, 24), h = num(w.hero), a = art(w.art);
    if (!g) { await this.sweep(now); this.G.set(w.id, g = { id: w.id, n, h, a, at: now, seen: now, ...(made ? {} : { old: 1 }) }); }   // old: the pass is older than this line
    else { const same = g.n === n && g.h === h && g.a === a; if (same && now - g.seen < 600) return g; if (g.n !== n) g.was = [...(g.was || []), { n: g.n, at: now }].slice(-8); Object.assign(g, { n, h, a, seen: now }); }
    await this.st.put(`vis:g:${g.id}`, g); return g;
  }
  // a table says who is there, and what was finished. Tells whether this is the start of something: { fresh, who }
  async report(r, now = Math.floor(Date.now() / 1000)) {
    const g = GAMES.includes(r?.game) ? r.game : null, c = cut(r?.code, 12), who = (Array.isArray(r?.who) ? r.who : []).filter(w => isId(w?.id) && cut(w.name, 24)).slice(0, 24), did = Array.isArray(r?.did) ? r.did : []; if (!g || !c) return { fresh: false };
    await this.load(); let x = null; for (let i = this.T.length - 1; i >= 0 && i > this.T.length - 60 && !x; i--) { const y = this.T[i]; if (y.g === g && y.c === c && g !== "whose" && now - y.z < (y.on?.length ? 6 * 3600 : AWAY)) x = y; }
    if (!x && !who.length) return { fresh: false };
    const fresh = !x; if (!x) { await this.sweep(now); x = { k: this.key(now), g, c, a: now, z: now, on: [], who: [], did: [], n: 0 }; this.T.push(x); }
    let news = fresh; const here = who.map(w => w.id);
    for (const w of who) {
      let p = x.who.find(q => q.id === w.id); const look = { n: cut(w.name, 24), ...(w.id.startsWith("g:") ? { g: 1, h: num(w.hero), a: art(w.art) } : {}) };
      if (!p) { x.who.push(p = { id: w.id, ...look, f: now, t: now }); news = true; if (look.g) await this.guest(w, { now }); } else if (Object.keys(look).some(k => p[k] !== look[k])) { Object.assign(p, look); news = true; }
      p.t = now;
    }
    for (const id of x.on || []) if (!here.includes(id)) { const p = x.who.find(q => q.id === id); if (p) p.t = now; news = true; }
    if (here.length !== (x.on || []).length) news = true; x.on = here; x.z = now;
    for (const d of did) { const k = cut(d?.k, 24); if (!k || x.did.some(y => y.k === k)) continue; const e = { k, at: now, ...DONE[g](d) }; x.did.push(e); x.n++; news = true; for (const id of new Set(PLAYED[g](e))) { const p = x.who.find(q => q.id === id); if (p) p.n1 = (p.n1 || 0) + 1; } } if (x.did.length > DID) x.did = x.did.slice(-DID);
    if (news || now - (x.w || 0) > 300) { x.w = now; await this.st.put(`vis:t:${x.k}`, x); }
    return { fresh, who: fresh ? x.who[0] : null };
  }
  // "Whose game?" is played on the page alone: it says how it's going, under a key of its own for each go
  async quiz(w, run, d, now = Math.floor(Date.now() / 1000)) {
    await this.load(); const c = /^[a-z0-9]{6,16}$/.test(run || "") ? run : null, me = isId(w?.id) ? w : { id: "nobody", name: "Somebody without a pass" }; if (!c) return false;
    let x = null; for (let i = this.T.length - 1; i >= 0 && i > this.T.length - 200 && !x; i--) if (this.T[i].g === "whose" && this.T[i].c === c) x = this.T[i]; if (x && (x.who[0].id !== me.id || now - x.a > 6 * 3600)) return false;
    const today = y => y.g === "whose" && y.who[0].id === me.id && now - y.a < 86400; if (!x && this.T.filter(today).length >= (me.id === "nobody" ? LONELY : 60)) return false;
    const q = DONE.whose(d); if (!q.q || (x && q.q < x.did[0].q)) return false;
    if (!x) { await this.sweep(now); x = { k: this.key(now), g: "whose", c, a: now, z: now, on: [], who: [{ id: me.id, n: cut(me.name, 24), ...(me.id.startsWith("g:") ? { g: 1, h: num(me.hero), a: art(me.art) } : {}), f: now, t: now }], did: [], n: 0 }; this.T.push(x); if (me.id.startsWith("g:")) await this.guest(me, { now }); }
    x.z = x.who[0].t = now; x.did = [{ k: c, at: now, ...q }]; x.n = q.q >= q.of ? 1 : 0; await this.st.put(`vis:t:${x.k}`, x); return true;
  }
  // everything the office shows: the passes with what their people played and with whom, and the newest lines. `before`: older ones than this
  async read({ before = "", most = 120 } = {}) {
    await this.load(); const G = {}, tables = {}; let first = Infinity;
    for (const x of this.T) {
      first = Math.min(first, x.a); const played = x.g === "whose" ? 1 : x.n;
      for (const p of x.who) if (p.g) { const s = G[p.id] ||= { games: {}, times: 0, with: {} }; s.times++; s.games[x.g] = (s.games[x.g] || 0) + (x.g === "whose" ? 1 : p.n1 || 0); for (const o of x.who) if (o.id !== p.id && o.f <= p.t && p.f <= o.t) s.with[o.id] = (s.with[o.id] || 0) + 1; }
      tables[x.g] = (tables[x.g] || 0) + played;
    }
    for (const g of this.G.values()) first = Math.min(first, g.at);
    const L = this.T.filter(x => !before || x.k < before), out = L.slice(-most).reverse();
    return { since: Number.isFinite(first) ? first : null, guests: [...this.G.values()].map(g => ({ ...g, ...(G[g.id] || { games: {}, times: 0, with: {} }) })).sort((a, b) => b.at - a.at), games: tables, tables: out.map(({ w, ...x }) => x), total: this.T.length, more: L.length > out.length };
  }
  // one line, one guest, or the whole book
  async drop({ k = "", id = "", all = false } = {}) {
    await this.load(); const gone = [];
    if (all) { this.T = []; this.G.clear(); for (let L; (L = [...(await this.st.list({ prefix: "vis:", limit: 100 })).keys()]).length;) { await this.st.delete(L); gone.push(L.length); } return gone.length > 0; }
    else if (k) { const i = this.T.findIndex(x => x.k === k); if (i < 0) return false; this.T.splice(i, 1); gone.push(`vis:t:${k}`); }
    else if (id) { if (!this.G.delete(id)) return false; gone.push(`vis:g:${id}`); }
    for (let i = 0; i < gone.length; i += 100) await this.st.delete(gone.slice(i, i + 100)); return gone.length > 0;
  }
}
