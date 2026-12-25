// ============================================================
// SECRET SANTA (kept in the lobby Durable Object)
// ============================================================
// The five make gifts for each other. A gift is never a thing you look at once: it changes something on the site
// for the person it's for (their hat, their frame, how their name is written, a pet on their picture...).
//   - everybody draws one name in secret, so nobody is left out; making more gifts for anyone is fine
//   - a gift can only be opened by the person whose name is on it, and not before opening time. Both are checked here
//   - until it's opened nobody but its maker can see what's inside, and the server doesn't even send it
//   - who made it stays secret until the receiver has guessed (one guess), then everyone knows
// Every gift is its own storage row, `gift:<id>`; the draw and the opening time are in `santa`.
export const SANTA_OPEN = Date.UTC(2026, 11, 31, 21) / 1000;   // midnight into Friday 1 January 2027, in Riyadh
export const SANTA_END = Date.UTC(2027, 1, 1, 21) / 1000;      // gifts stop working when the winter look goes (end of 1 February)
const MAX_PER_PAIR = 6, MAX_PER_MAKER = 24;

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2060-\u206F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const int = (v, a, z, d = a) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(a, Math.min(z, n)) : d; };
const pick = (v, list, d = list[0]) => list.includes(v) ? v : d;

// what each kind of gift is made of; anything else in the message is thrown away
export const GIFT_STYLES = {
  hat: ["beanie", "santa", "top", "bowler", "crown", "party", "chef", "witch", "halo", "antlers", "cone", "propeller", "duck", "pot"],
  frame: ["gold", "candy", "bulbs", "vines", "ice", "film", "neon", "wanted", "cards", "bones"],
  aura: ["gold", "spirit", "flame", "frost", "toxic", "shadow", "hearts", "storm"],
  name: ["neon", "foil", "candy", "ice", "fire", "rainbow", "ransom", "ghost", "chrome", "slime"],
  pet: ["cat", "blackcat", "dog", "poodle", "rat", "rabbit", "hedgehog", "otter", "monkey", "pig", "camel", "crow", "owl", "duck", "chick", "penguin", "frog", "turtle", "snail", "crab", "bat", "ghost", "trex", "dragon"],
  weather: ["souls", "hearts", "ducks", "bats", "leaves", "blizzard", "embers", "skulls", "notes", "rain"],
  entrance: ["curtain", "fanfare", "thunder", "carpet", "portal"],
  prank: ["bighead", "tiny", "clown", "moustache", "monocle", "googly", "shrug", "censored"]
};
export const GIFT_KINDS = ["doodle", "hat", "pet", "frame", "aura", "name", "title", "bubble", "weather", "stamp", "tune", "ad", "entrance", "prank"];
const PRANK_H = 24;   // a prank wears off by itself
const style = kind => d => ({ style: pick(d.style, GIFT_STYLES[kind]) });
const SHAPE = {
  hat: d => ({ style: pick(d.style, GIFT_STYLES.hat), a: int(d.a, 0, 15), b: int(d.b, 0, 15, 1), mark: clean(d.mark, 2) }),
  frame: style("frame"), aura: style("aura"), name: style("name"), weather: style("weather"), prank: style("prank"),
  pet: d => ({ style: pick(d.style, GIFT_STYLES.pet), a: int(d.a ?? 16, 0, 16), name: clean(d.name, 16) }),
  title: d => { const text = clean(d.text, 30); return text ? { text, metal: int(d.metal, 0, 4) } : null; },
  bubble: d => { const lines = (Array.isArray(d.lines) ? d.lines : []).map(x => clean(x, 70)).filter(Boolean).slice(0, 3); return lines.length ? { lines } : null; },
  ad: d => { const head = clean(d.head, 48), body = clean(d.body, 150); return head ? { head, body, foot: clean(d.foot, 40), look: int(d.look, 0, 4) } : null; },
  entrance: d => ({ style: pick(d.style, GIFT_STYLES.entrance), line: clean(d.line, 60) }),
  stamp: d => { const name = clean(d.name, 22); return name ? { name, why: clean(d.why, 60), tier: pick(d.tier, ["legendary", "rare", "uncommon", "common"]), item: clean(d.item, 60) } : null; },
  tune: d => { const n = (Array.isArray(d.n) ? d.n : []).slice(0, 32).map(v => int(v, 0, 1023, 0)); while (n.length < 16) n.push(0); return n.some(Boolean) ? { bpm: int(d.bpm, 60, 220, 120), inst: int(d.inst, 0, 7), n: n.length > 16 ? [...n, ...Array(32 - n.length).fill(0)] : n } : null; },
  // a drawing: each line is [colour, width, x, y, x, y, ...], 0-1000 across and down the picture
  doodle: d => { let left = 3600; const s = (Array.isArray(d.s) ? d.s : []).slice(0, 140).map(l => { if (!Array.isArray(l) || l.length < 4 || left <= 0) return null; const p = l.slice(2, 2 + Math.min(left, 900)).map(v => int(v, -60, 1060, 0)); if (p.length % 2) p.pop(); left -= p.length; return p.length >= 2 ? [int(l[0], 0, 15), int(l[1], 0, 4), ...p] : null; }).filter(Boolean); return s.length ? { s } : null; }
};
export const cleanGift = (kind, data) => SHAPE[kind] ? SHAPE[kind](data && typeof data === "object" ? data : {}) : null;

const rnd = n => { const lim = Math.floor(4294967296 / n) * n, a = new Uint32Array(1); do crypto.getRandomValues(a); while (a[0] >= lim); return a[0] % n; };
// everyone gets one name, nobody gets their own
export function drawNames(names) {
  for (;;) { const b = names.slice(); for (let i = b.length - 1; i > 0; i--) { const j = rnd(i + 1); [b[i], b[j]] = [b[j], b[i]]; } if (names.every((n, i) => n !== b[i])) return Object.fromEntries(names.map((n, i) => [n, b[i]])); }
}

export class Santa {
  constructor(storage, names) { this.st = storage; this.names = names; this.ready = null; }
  async load() {
    this.ready ||= (async () => { this.s = (await this.st.get("santa")) || {}; this.g = new Map([...(await this.st.list({ prefix: "gift:" }))].map(([, v]) => [v.id, v])); })();
    await this.ready;
    if (!this.s.draw || this.names.some(n => !this.names.includes(this.s.draw[n]))) { this.s.draw = drawNames(this.names); await this.st.put("santa", this.s); }
    return this;
  }
  get openAt() { return this.s.open_at || SANTA_OPEN; }
  until(g) { return g.kind === "prank" ? g.opened_at + PRANK_H * 3600 : SANTA_END; }
  // what everyone may see of an opened gift; the maker's name only once the receiver has had their guess
  pub(g, now) { return { id: g.id, to: g.to, kind: g.kind, data: g.data, note: g.note, tag: g.tag, wrap: g.wrap, opened_at: g.opened_at, on: g.on !== false && now < this.until(g), until: this.until(g), from: g.guess ? g.from : null, guess: g.guess || null, right: g.guess ? g.guess === g.from : null, thanks: g.thanks || "" }; }
  view(who, now = Date.now() / 1000) {
    const all = [...this.g.values()].sort((a, b) => a.at - b.at), open = now >= this.openAt;
    return { opens_at: this.openAt, ends_at: SANTA_END, open, now, you: who || null, drew: who ? this.s.draw[who] : null,
      drew_done: who ? all.some(g => g.from === who && g.to === this.s.draw[who]) : null,
      people: this.names.map(name => { const m = all.filter(g => g.to === name); return { name, count: m.length, opened: m.filter(g => g.opened_at).length, boxes: m.filter(g => !g.opened_at).map(g => ({ id: g.id, wrap: g.wrap, tag: g.tag, mine: g.from === who || undefined })) }; }),
      gifts: all.filter(g => g.opened_at).map(g => ({ ...this.pub(g, now), mine: g.from === who || undefined })),
      made: who ? all.filter(g => g.from === who).map(({ from, ...g }) => g) : [] };
  }
  async act(who, admin, b, now = Date.now() / 1000) {
    const bad = (error, status = 400) => ({ error, status }), g = b.id && this.g.get(String(b.id)), save = async x => { this.g.set(x.id, x); await this.st.put(`gift:${x.id}`, x); };
    if (!this.names.includes(who)) return bad("Sign in with Discord first. The gifts are for the squad.", 401);
    if (b.action === "make") {
      const to = this.names.find(n => n === b.to), kind = pick(b.kind, GIFT_KINDS, null), data = kind && cleanGift(kind, b.data);
      if (!to) return bad("Who is it for?");
      if (to === who) return bad("Nice try. Gifts are for somebody else.");
      if (!kind || !data) return bad(kind === "doodle" ? "Draw something first." : kind === "tune" ? "Put at least one note in the tune." : "The gift is still empty.");
      if (now > SANTA_END) return bad("The gifts are over for this winter.", 409);
      if (g) { if (g.from !== who) return bad("That gift isn't yours to change.", 403); if (g.opened_at) return bad("Too late: it's already been opened.", 409); }
      else {
        const mine = [...this.g.values()].filter(x => x.from === who && !x.opened_at);
        if (mine.filter(x => x.to === to).length >= MAX_PER_PAIR) return bad(`That's ${MAX_PER_PAIR} gifts for ${to} already. Leave some for the others.`, 409);
        if (mine.length >= MAX_PER_MAKER) return bad("You've filled the sleigh. Take one back first.", 409);
      }
      const w = b.wrap || {}, x = { ...(g || { id: crypto.randomUUID().slice(0, 8), from: who, at: now }), to, kind, data, note: clean(b.note, 280), tag: clean(b.tag, 40), wrap: { c: int(w.c, 0, 15), r: int(w.r, 0, 15, 1), p: int(w.p, 0, 7), s: int(w.s, 0, 3) }, edited: g ? now : undefined };
      await save(x); return { ok: true, id: x.id };
    }
    if (!g) return bad("That gift isn't here any more.", 404);
    if (b.action === "drop") { if (g.from !== who) return bad("That gift isn't yours.", 403); if (g.opened_at) return bad("Too late: it's already been opened.", 409); this.g.delete(g.id); await this.st.delete(`gift:${g.id}`); return { ok: true }; }
    if (g.to !== who) return bad(`Only ${g.to} can do that. It has their name on it.`, 403);
    if (b.action === "open") { if (now < this.openAt) return bad("Not yet. No peeking.", 409); if (!g.opened_at) await save({ ...g, opened_at: now, on: true }); return { ok: true }; }
    if (!g.opened_at) return bad("Open it first.", 409);
    if (b.action === "guess") { if (g.guess) return bad("You've had your guess.", 409); const nm = this.names.find(n => n === b.name && n !== who); if (!nm) return bad("Pick one of the others."); await save({ ...g, guess: nm }); return { ok: true, right: nm === g.from, from: g.from }; }
    if (b.action === "switch") { await save({ ...g, on: b.on === true }); return { ok: true }; }
    if (b.action === "thanks") { await save({ ...g, thanks: clean(b.text, 120) }); return { ok: true }; }
    return bad("Unknown request.");
  }
  // for the office: what's inside and who made it stays a secret there too, until it's been opened (and guessed)
  forOffice(now = Date.now() / 1000) { return { opens_at: this.openAt, first: SANTA_OPEN, moved: !!this.s.open_at, list: [...this.g.values()].sort((a, b) => b.at - a.at).map(g => g.opened_at ? { ...this.pub(g, now), at: g.at } : { id: g.id, to: g.to, tag: g.tag, wrap: g.wrap, at: g.at }) }; }
  async sweep(id) { const ids = id ? [id] : [...this.g.keys()]; if (id && !this.g.has(id)) return { error: "That gift isn't here any more.", status: 404 }; for (const k of ids) this.g.delete(k); for (let i = 0; i < ids.length; i += 100) await this.st.delete(ids.slice(i, i + 100).map(k => `gift:${k}`)); return { ok: true, did: ids.length }; }
  async redraw() { this.s.draw = drawNames(this.names); await this.st.put("santa", this.s); return { ok: true }; }
  async setOpen(ts) { this.s.open_at = ts === null ? null : int(ts, 1.79e9, 1.82e9, SANTA_OPEN); await this.st.put("santa", this.s); }
}
