// ============================================================
// SQUAD BUILDS (kept in the lobby Durable Object, one storage row per build: `build:<id>`)
// ============================================================
// Anyone can read and share a build; only a signed-in squad member can save one, and only its owner can change it.
// A build looks like the game's own: named categories (some optional) with items, a note on any of them, which
// ability an item imbues, and the order the ability points go in.
//   cats: [{ n: name, d: note, o: 1 if optional, i: [[itemId, note, ability 0-3 or -1, sell first 0/1]] }]
//   ab:   [0,1,2,3,0,...] one entry per step: the first time an ability appears it's unlocked, then its 3 upgrades
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2060-\u206F]/g, " ").replace(/ +/g, " ").trim().slice(0, max);
const MAX_PER_PLAYER = 80;
const uid = () => { const A = "abcdefghjkmnpqrstuvwxyz23456789", a = crypto.getRandomValues(new Uint8Array(6)); return [...a].map(x => A[x % A.length]).join(""); };

export function cleanAb(list) {
  const n = [0, 0, 0, 0], out = [];
  for (const v of (Array.isArray(list) ? list : []).slice(0, 40)) { const k = Number(v); if (![0, 1, 2, 3].includes(k) || n[k] >= 4) continue; n[k]++; out.push(k); if (out.length === 16) break; }
  return out;
}
export function cleanBuild(b) {
  let left = 180;
  const cats = (Array.isArray(b?.cats) ? b.cats : []).slice(0, 24).map(c => ({ n: clean(c?.n, 60), d: clean(c?.d, 700), o: c?.o ? 1 : 0,
    i: (Array.isArray(c?.i) ? c.i : []).slice(0, 40).map(v => { const x = Array.isArray(v) ? v : [v], id = String(x[0]); if (!/^\d{1,12}$/.test(id) || left-- <= 0) return null; const im = Number(x[2]); return [Number(id), clean(x[1], 400), [0, 1, 2, 3].includes(im) ? im : -1, x[3] ? 1 : 0]; }).filter(Boolean) }));
  return { hero: Math.max(0, Math.min(9999, Math.round(Number(b?.hero) || 0))), name: clean(b?.name, 60), desc: clean(b?.desc, 900), cats, ab: cleanAb(b?.ab) };
}
export const countItems = b => b.cats.reduce((a, c) => a + c.i.length, 0);

export class Builds {
  constructor(storage, names) { this.st = storage; this.names = names; this.ready = null; }
  async load() { this.ready ||= (async () => { this.b = new Map([...(await this.st.list({ prefix: "build:" }))].map(([, v]) => [v.id, v])); })(); await this.ready; return this; }
  pub(b) { return { ...b, likes: Object.keys(b.likes || {}) }; }
  list({ by, hero } = {}) { return [...this.b.values()].filter(b => (!by || b.by === by) && (!hero || b.hero === hero)).sort((a, c) => c.upd - a.upd).map(b => this.pub(b)); }
  one(id) { const b = this.b.get(String(id || "")); return b ? this.pub(b) : null; }
  async act(who, admin, m, now = Math.floor(Date.now() / 1000)) {
    const bad = (error, status = 400) => ({ error, status }), put = async b => { this.b.set(b.id, b); await this.st.put(`build:${b.id}`, b); }, old = m.id ? this.b.get(String(m.id)) : null;
    if (m.action === "copied") { if (old) await put({ ...old, copies: (old.copies || 0) + 1 }); return { ok: true }; }   // anybody can copy a build
    if (!this.names.includes(who)) return bad("Sign in with Discord to save builds.", 401);
    if (m.action === "save") {
      const x = cleanBuild(m.build); if (!x.hero) return bad("Pick a hero first."); if (!x.name) return bad("Give the build a name."); if (!countItems(x)) return bad("Add at least one item.");
      if (old && old.by !== who) return bad(`That one is ${old.by}'s. Save it as your own copy.`, 403);
      const max = Number(m.max) || MAX_PER_PLAYER; if (!old && this.list({ by: who }).length >= max) return bad(`That's ${max} builds. Delete an old one first.`, 409);
      let id = old?.id; if (!id) do id = uid(); while (this.b.has(id));
      const b = { ...(old || { id, by: who, at: now, likes: {}, copies: 0, from: /^[a-z0-9]{3,12}$/.test(m.from || "") ? m.from : undefined }), ...x, upd: now, v: (old?.v || 0) + 1 };
      await put(b); return { ok: true, id: b.id, build: this.pub(b) };
    }
    if (!old) return bad("That build isn't here any more.", 404);
    if (m.action === "drop") { if (old.by !== who && !admin) return bad(`Only ${old.by} can delete it.`, 403); this.b.delete(old.id); await this.st.delete(`build:${old.id}`); return { ok: true }; }
    if (m.action === "like") { const likes = { ...(old.likes || {}) }; if (m.on) likes[who] = 1; else delete likes[who]; await put({ ...old, likes }); return { ok: true, likes: Object.keys(likes) }; }
    return bad("Unknown request.");
  }
}

// ---- builds made in the game itself, as deadlock-api gives them ----
const GAME_CAT = { EarlyGame: "Early game", MidGame: "Mid game", LateGame: "Late game", Situational: "Situational", Core: "Core items", CoreItems: "Core items" };
export const gameCatName = s => { const m = /^#?Citadel_HeroBuilds?_(\w+)$/i.exec(String(s || "")); return m ? GAME_CAT[m[1]] || m[1].replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ") : clean(s, 60); };
// kit = the hero's four ability ids in key order, so points and imbues become 0-3
export function fromGame(row, kit = [], byName = "") {
  const h = row?.hero_build; if (!h) return null;
  const at = id => kit.indexOf(Number(id)), cats = (h.details?.mod_categories || []).map(c => ({ n: gameCatName(c.name), d: clean(c.description, 700), o: c.optional ? 1 : 0, i: (c.mods || []).map(m => [Number(m.ability_id), clean(m.annotation, 400), m.imbue_target_ability_id ? at(m.imbue_target_ability_id) : -1, m.sell_priority ? 1 : 0]) }));
  // abilities the kit doesn't know (a hero that was reworked) are left out of the point order
  const ab = kit.length ? cleanAb((h.details?.ability_order?.currency_changes || []).map(c => at(c.ability_id)).filter(x => x >= 0)) : [];
  return { id: `g${h.hero_build_id}`, game: h.hero_build_id, by: byName, author: h.author_account_id, hero: h.hero_id, name: clean(h.name, 60), desc: clean(h.description, 900), cats, ab, at: h.publish_timestamp || h.last_updated_timestamp || 0, upd: h.last_updated_timestamp || h.publish_timestamp || 0, v: h.version || 1, fav: row.num_favorites || 0 };
}
