// ============================================================
// THE LEDGER'S ROWS: every squad game as one short row per player, kept so that a game can be taken off the books again
// ============================================================
// The medal index in KV only knows how it adds up: who has which medal, since which game and how often. When teacup takes a game out
// (the office's "off" list), that isn't enough: somebody has to know which game is the first with that medal now, and what the best is
// without it. So all the rows (labRowsForMatch in worker.js) are kept in an object of their own, one record per player:
// "rows:<account id>" = { match id: row }.
//
// It fills itself, and only ever reads KV: the batches of the last medal recount, then the week log for what came after, and what's still
// missing by its number from deadlock-api. "led:meta" = { run: the recount it was filled from, have: { account id: how many rows },
// tried: { match id: when it was asked for } }.
// The index stays as it is, with every game in it. What the site and the bot show is worked out from both, by withoutGames() below, so
// putting a game back needs nothing at all.
//
// H is what comes from worker.js: { ids, rowObject(row), earned(rowObject) -> medal ids, has(medal id, rowObject), metric(key, rowObject),
// add(index, id, match, rowObject), run(), batch(run, from), weekLog(), rated(), fetchRows(match ids) -> [[id, match, row]] }
const AGAIN = 6 * 3600e3, AT_ONCE = 60, BEST = 10;
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

export class Ledger {
  constructor(storage, H) { this.st = storage; this.H = H; this.ready = null; this.busy = null; this.did = ""; this.rows = {}; }
  async load() { this.ready ||= this.st.get("led:meta").then(m => { this.meta = { run: "", have: {}, tried: {}, ...m }; }); await this.ready; return this; }
  // somebody's rows are only unpacked when they're needed
  async of(id) { if (!this.rows[id]) { const v = await this.st.get(`rows:${id}`); this.rows[id] ||= typeof v === "string" ? JSON.parse(v) : {}; } return this.rows[id]; }
  // `games`: how many games of each player the index has counted, up to `cursor`. One filling at a time; nothing to do when it's complete
  async fill({ cursor = 0, games = {}, mark = 0 } = {}) {
    await this.load(); const key = `${mark}:${cursor}:${this.H.ids.map(id => num(games[id])).join()}`; if (key === this.did) return this.state(games);
    this.busy ||= this.work(cursor, games).finally(() => { this.busy = null; }); await this.busy;
    if (!this.short(games).length) this.did = key; return this.state(games);
  }
  short(games) { return this.H.ids.filter(id => num(this.meta.have[id]) < num(games[id])); }
  state(games) { return { have: { ...this.meta.have }, short: this.short(games) }; }
  async work(cursor, games) {
    const { ids } = this.H, M = this.meta, touched = new Set(), put = (id, mid, row) => { id = String(id); const R = this.rows[id]; if (!R || !Array.isArray(row) || R[mid]) return; R[mid] = row; touched.add(id); }, count = () => { for (const id of touched) if (this.rows[id]) M.have[id] = Object.keys(this.rows[id]).length; };
    // the last finished recount: every game there was, judged by today's rules. A newer one takes the place of what was kept from the one before
    const run = await this.H.run().catch(() => null);
    if (run && run !== M.run) {
      const all = []; let at = 0, whole = false;
      for (let i = 0; i < 400; i++) { const b = await this.H.batch(run, at).catch(() => null); if (!b) break; for (const x of b.rows) all.push(x); if (b.end) { whole = true; break; } if (!(num(b.next) > at)) break; at = num(b.next); }
      const old = {}; for (const id of ids) old[id] = await this.of(id);
      if (whole) { for (const id of ids) { this.rows[id] = {}; touched.add(id); } M.run = run; }
      for (const [id, mid, ...row] of all) put(id, num(mid), row);
      if (whole) { const end = all.reduce((a, x) => Math.max(a, num(x[1])), 0); for (const id of ids) for (const [mid, row] of Object.entries(old[id])) if (num(mid) > end) put(id, num(mid), row); }   // what came after the recount
      count();
    }
    let left = this.short(games); for (const id of left) await this.of(id);
    if (left.length) { const log = await this.H.weekLog().catch(() => null); for (const g of Object.values(log?.games || {})) for (const [id, row] of g.r || []) if (left.includes(String(id))) put(id, num(g.id), row); count(); left = this.short(games); }
    // whatever the index has and we don't: ask for those games by their number, newest first, a page at a time
    if (left.length) {
      const rated = await this.H.rated().catch(() => null), now = Date.now(), want = new Set();
      for (const id of left) for (const mid of Object.keys(rated?.m?.[id] || {})) if (!this.rows[id][mid] && (!cursor || num(mid) <= cursor) && !(now - (M.tried[mid] || 0) < AGAIN)) want.add(num(mid));
      const now1 = [...want].sort((a, b) => b - a).slice(0, AT_ONCE);
      if (now1.length) { const got = await this.H.fetchRows(now1).catch(() => null); if (got) { for (const [id, mid, row] of got) if (left.includes(String(id))) put(id, num(mid), row); for (const mid of now1) M.tried[mid] = now; M.tried = Object.fromEntries(Object.entries(M.tried).sort((a, b) => b[1] - a[1]).slice(0, 2000)); touched.add("meta"); count(); } }
    }
    if (touched.size) { const o = { "led:meta": M }; for (const id of touched) if (this.rows[id]) o[`rows:${id}`] = JSON.stringify(this.rows[id]); await this.st.put(o); }
  }
  // what's needed to do without some games: for everyone who played in them their rows there, and from all their other games whatever had come
  // from one of these. `want`: { account id: { firsts: medals, best: metrics, top: true } } (lostWith, below)
  async without({ off = [], cursor = 0, games = {}, mark = 0, want = {} }) {
    const s = await this.fill({ cursor, games, mark }), O = new Set(off.map(String)), players = {}, { H } = this;
    for (const id of H.ids) {
      if (!num(this.meta.have[id])) continue; const R = await this.of(id), mine = [], rest = [];
      for (const mid of Object.keys(R)) if (!cursor || num(mid) <= cursor) (O.has(mid) ? mine : rest).push(Number(mid)); if (!mine.length) continue; rest.sort((a, b) => a - b);
      const W = want[id] || {}, left = new Set(W.firsts || []), keys = W.best || [], firsts = {}, best = {}, rated = [];
      if (left.size || keys.length || W.top) for (const mid of rest) {
        const r = H.rowObject(R[mid]); for (const b of left) if (H.has(b, r)) { firsts[b] = [mid, 1, num(r.start)]; left.delete(b); }
        for (const k of keys) { const v = H.metric(k, r); if (v >= 0 && (!best[k] || v > best[k][0])) best[k] = [Math.round(v * 10) / 10, mid]; }
        if (W.top) rated.push([num(r.rating), mid, r]); else if (!left.size && !keys.length) break;
      }
      const rec = { firsts: {}, best: {}, stats: {} }; if (W.top) for (const [, mid, r] of rated.sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, BEST).sort((a, b) => a[1] - b[1])) H.add(rec, id, mid, r);
      players[id] = { x: mine.map(mid => [mid, R[mid], H.earned(H.rowObject(R[mid]))]), firsts, best, top: rec.top?.[id] || [], sure: !s.short.includes(id) };
    }
    return { players, sure: !s.short.length };
  }
}

// what everybody's record would lose with these games: the medals they were the first with, and the bests that were theirs
export const lostWith = (raw, off) => Object.fromEntries(Object.keys(raw.stats || {}).map(id => { const gone = mid => off.has(String(mid)); return [id, { firsts: Object.keys(raw.firsts?.[id] || {}).filter(b => gone(raw.firsts[id][b][0])), best: Object.keys(raw.best?.[id] || {}).filter(k => gone(raw.best[id][k][1])), top: (raw.top?.[id] || []).some(g => gone(g.match_id)) }]; }));

// The index without the games teacup took off the books. Everything that only adds up is subtracted; the first game with a medal and the
// bests come from the other games. A new object: the one from KV must never be changed (it's what gets saved).
export function withoutGames(raw, L, off, H) {
  if (!raw?.firsts) return raw; const idx = { ...raw, firsts: { ...raw.firsts }, best: { ...raw.best }, stats: { ...raw.stats }, top: { ...raw.top }, without: true }, gone = mid => off.has(String(mid));
  for (const [id, P] of Object.entries(L?.players || {})) {
    const less = {}; for (const [, , ids] of P.x) for (const b of ids) less[b] = (less[b] || 0) + 1;
    const F = idx.firsts[id] = {}; for (const [b, e] of Object.entries(raw.firsts[id] || {})) { const n = num(e[1]) - (less[b] || 0); if (n <= 0) continue; F[b] = !gone(e[0]) ? [e[0], n, e[2]] : P.firsts[b] ? [P.firsts[b][0], n, P.firsts[b][2]] : [0, n, 0]; }
    const B = idx.best[id] = {}; for (const [k, v] of Object.entries(raw.best?.[id] || {})) { const w = gone(v[1]) ? P.best[k] : v; if (w) B[k] = w; }
    const S = { ...(raw.stats?.[id] || { games: 0, mvp: 0, key: 0 }) };
    for (const [, row] of P.x) { const r = H.rowObject(row); S.games--; if (r.mvp) S.mvp--; if (r.key) S.key--; if (S.rsum != null) S.rsum = Math.round((num(S.rsum) - num(r.rating)) * 10) / 10; }
    idx.stats[id] = S;
    const T = raw.top?.[id] || []; if (T.some(g => gone(g.match_id))) { const kept = T.filter(g => !gone(g.match_id)), have = new Set(kept.map(g => String(g.match_id))); idx.top[id] = [...kept, ...P.top.filter(g => !have.has(String(g.match_id)))].sort((a, b) => b.rating - a.rating).slice(0, BEST); }
  }
  // the newest games carry what was new in them: that may be another game's now
  idx.recent = (raw.recent || []).map(e => gone(e.match_id) ? { ...e, off: 1, rows: e.rows.map(r => ({ ...r, new: [] })) }
    : { ...e, rows: e.rows.map(r => L?.players?.[r.id] ? { ...r, new: H.order(Object.keys(idx.firsts[r.id] || {}).filter(b => String(idx.firsts[r.id][b][0]) === String(e.match_id))) } : r) });
  return idx;
}
