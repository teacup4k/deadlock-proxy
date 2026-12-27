// ============================================================
// CODE NAME: two teams, 25 cards on the table, and only the two spymasters know whose is whose
// ============================================================
// The classic rules: the team that starts has 9 cards, the other 8, seven belong to nobody and one is the assassin.
// A spymaster says ONE word and a number. Their team points at cards, one at a time: a right one and they may go on
// (up to the number plus one), a wrong one ends the turn, the assassin ends the game. First team to have all its
// cards found wins, whoever found them. It takes four: a spymaster and a guesser on each side.
// The cards come in two lists, Easy and Hard. teacup, and whoever he lets (zes), change them on /edit (words, pictures, all of it); a list
// has to have 25 before it can be played. Easy has no clock, Hard has 90 seconds a turn; the clock can be changed.
const W = s => s.split("|").map(x => x.trim()).filter(Boolean);
export const NEED = 25, MOST = 200, LISTS = ["easy", "hard"];
// the lists as they were first written down (25 December 2026). They count until the first change on /edit
const FIRST = {
  easy: W(`Arch Mother|Hidden King|Patron|Ritual|New York|Spirit|Weapon|Vitality|Souls|Blue Lane|Green Lane|Yellow Lane|Mid Boss|Urn|Walker|Guardian|Base|Shrine|Zipline|Bridge Buff|Sinner's Sacrifice|Rejuvenator|Parry|Stamina|The Baroness|Book|Suitcase|Vampire|Ghost|Detective|Door|Sniper|Shotgun`),
  hard: W(`Maelstrom|The Cursed Apple|Magic|Curse|Entity|Teleporter|York|Broadway|Greenwich|Jungle|Bullet|Spirit Power|Weapon Damage|Headshot|Light Melee|Heavy Melee|Smoked Vent|Veil|Tunnels|Hat|Trap|Cards|Hunter|Gambling|Debt|Portal|Dream|Nightmare|Priest`)
};
const FIRST_PIC = { "Mid Boss": "Mid_Boss", "Urn": "Soul_Urn", "Rejuvenator": "Rejuvenator" };   // three we have a picture of already
export const CN_MODES = { easy: { timer: 0 }, hard: { timer: 90 } };
const TIMERS = [0, 60, 90, 120, 180];
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2060-\u206F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
export const cnNorm = v => String(v || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const shuffle = a => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const newId = () => { const c = "abcdefghjkmnpqrstuvwxyz23456789"; return Array.from(crypto.getRandomValues(new Uint8Array(8)), x => c[x % c.length]).join(""); };

// ---------- the cards (kept in the lobby object: "codename-cards" is the lists, "cardpic:<id>" one picture; "cards" there is the Wavelength deck) ----------
const KEY = "codename-cards";
// a card: { id, w: the word, by, at, pic: "own:<n>" for a picture somebody added (n goes up with every new one) or "art:<name>", cut: 1 when it's cut out }
export const cardsFirst = () => Object.fromEntries(LISTS.map(m => [m, FIRST[m].map((w, i) => ({ id: `${m[0]}${i + 1}`, w, ...(FIRST_PIC[w] ? { pic: `art:${FIRST_PIC[w]}`, cut: 1 } : {}) }))]));
const load = async st => { const c = (await st.get(KEY)) || cardsFirst(); c.bin ||= []; return c; };
export const cardsPublic = c => ({ ...Object.fromEntries(LISTS.map(m => [m, c[m].map(x => ({ id: x.id, w: x.w, pic: x.pic || null, cut: x.cut || undefined, by: x.by }))])), need: NEED, most: MOST });
export const cardsOf = async st => cardsPublic(await load(st));
const PIC = id => `cardpic:${id}`;
export async function cardsEdit(st, who, b, may) {   // may: worked out by whoever calls (who of the five can change the cards is set in the office)
  const no = (error, status = 400) => ({ error, status });
  if (!who) return no("Sign in with Discord first.", 401); if (!may) return no("teacup keeps that one for some of us. Ask him.", 403);
  const c = await load(st), m = LISTS.includes(b.mode) ? b.mode : "easy", L = c[m], at = L.findIndex(x => x.id === b.id), done = async more => { await st.put(KEY, c); return { ok: true, ...more, cards: cardsPublic(c) }; };
  // what's thrown away stays in the bin for a while, picture and all, so it can be taken back
  const bin = async card => { c.bin.unshift(card); for (const x of c.bin.splice(24)) if (!LISTS.some(k => c[k].some(y => y.id === x.card.id))) await st.delete(PIC(x.card.id)); };
  if (b.action === "add") {
    const have = new Set(L.map(x => cnNorm(x.w))), fresh = [];
    for (const raw of String(b.words || "").split(/[\n,;|•*]+/)) { const w = clean(raw, 24), k = cnNorm(w); if (!k || have.has(k)) continue; if (L.length + fresh.length >= MOST) break; have.add(k); fresh.push({ id: newId(), w, by: who, at: Date.now() }); }
    if (!fresh.length) return no(L.length >= MOST ? `That list is full: ${MOST} cards.` : "Already in this list, or there was nothing to add.");
    L.push(...fresh); return done({ added: fresh.map(x => x.id) });
  }
  if (b.action === "replace") {   // a saved copy is put back: everything goes, the pictures follow one by one
    const next = {}; for (const k of LISTS) { const seen = new Set(); next[k] = []; for (const raw of Array.isArray(b[k]) ? b[k].slice(0, MOST) : []) { const w = clean(raw?.w ?? raw, 24), n = cnNorm(w); if (!n || seen.has(n)) continue; seen.add(n); const art = /^art:[\w-]{1,40}$/.test(raw?.pic || "") ? raw.pic : null; next[k].push({ id: newId(), w, by: who, at: Date.now(), ...(art ? { pic: art, cut: 1 } : {}) }); } }
    if (!next.easy.length && !next.hard.length) return no("There are no cards in that file.");
    for (const k of LISTS) { for (const x of c[k]) if (/^own:/.test(x.pic || "")) await st.delete(PIC(x.id)); c[k] = next[k]; } c.bin = []; return done();
  }
  if (b.action === "undo") {
    const i = c.bin.findIndex(x => x.card.id === b.id); if (i < 0) return no("That one is gone for good.", 404); const [x] = c.bin.splice(i, 1), T = c[x.m];
    if (T.some(y => cnNorm(y.w) === cnNorm(x.card.w))) return no("There's already a card with that word."); T.splice(Math.min(x.i, T.length), 0, x.card); return done();
  }
  if (at < 0) return no("That card isn't there any more.", 404);
  const card = L[at];
  if (b.action === "remove") { L.splice(at, 1); await bin({ m, i: at, card }); return done(); }
  if (b.action === "rename") {
    const w = clean(b.word, 24), k = cnNorm(w); if (!k) return no("A card needs a word."); if (L.some(x => x !== card && cnNorm(x.w) === k)) return no("There's already a card with that word.");
    card.w = w; return done();
  }
  if (b.action === "move") { const to = m === "easy" ? "hard" : "easy"; if (c[to].some(x => cnNorm(x.w) === cnNorm(card.w))) return no(`${to === "easy" ? "Easy" : "Hard"} already has that word.`); if (c[to].length >= MOST) return no(`That list is full: ${MOST} cards.`); L.splice(at, 1); c[to].push(card); return done(); }
  if (b.action === "nopic") { if (/^own:/.test(card.pic || "")) await st.delete(PIC(card.id)); delete card.pic; delete card.cut; return done(); }
  return no("Unknown request.");
}
// a picture for a card: already made small by the page; looked at here all the same
const kindOf = b => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF ? "image/jpeg" : b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 ? "image/png" : b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 ? "image/webp" : null;
export async function cardPicPut(st, who, { mode, id, cut }, buf, may) {
  const no = (error, status = 400) => ({ error, status });
  if (!who) return no("Sign in with Discord first.", 401); if (!may) return no("teacup keeps that one for some of us. Ask him.", 403);
  const b = new Uint8Array(buf), type = kindOf(b); if (!type) return no("That isn't a picture this page can use (JPEG, PNG or WebP)."); if (b.length > 300000) return no("That picture is too heavy.", 413);
  const c = await load(st), card = (c[mode] || []).find(x => x.id === id); if (!card) return no("That card isn't there any more.", 404);
  await st.put(PIC(id), { type, b }); card.pic = `own:${(Number(/^own:(\d+)/.exec(card.pic || "")?.[1]) || Math.floor(Date.now() / 1000) % 1e6) + 1}`; if (cut) card.cut = 1; else delete card.cut;
  await st.put(KEY, c); return { ok: true, cards: cardsPublic(c) };
}
export const cardPicGet = async (st, id) => /^[a-z0-9]{1,16}$/.test(id) ? (await st.get(PIC(id))) || null : null;

// ---------- one table ----------
// team 0 is the Hidden King (amber), team 1 the Archmother (sapphire); key: 0, 1, "n" (nobody), "x" (assassin)
export const cnInit = s => { s.cw ||= { mode: "easy", timer: s.rules?.easy ?? 0, seats: {}, board: [], phase: "lobby" }; return s.cw; };
const NAMES = ["Hidden King", "Archmother"];
const seatOf = (s, id) => s.cw.seats[id] || null;
const onTeam = (s, on, t, role) => s.players.filter(p => on.has(p.id) && seatOf(s, p.id)?.t === t && (!role || seatOf(s, p.id).r === role));
export const cnLeft = (cw, t) => cw.board.filter(c => c.k === t && !c.open).length;
// The game isn't open yet (rules.solo) and teacup is at the table by himself: he does everything, so one person can play it through.
// He sits wherever something has to happen: the spymaster of the side whose turn it is, then the one who guesses.
const alone = (s, on) => !!s.rules?.solo && on.size === 1;
export function cnSeat(s, on) { const cw = s.cw; if (cw?.phase === "play" && alone(s, on)) cw.seats[[...on][0]] = { t: cw.turn, r: cw.step === "clue" ? "spy" : "op" }; }
export function cnView(s, on, forId, now = Date.now()) {
  const cw = cnInit(s), seat = seatOf(s, forId), all = cw.phase === "over" || (seat?.r === "spy" && cw.phase === "play");
  return { t: "state", game: "codename", code: s.code, phase: cw.phase === "play" ? "play" : cw.phase === "over" ? "over" : "lobby", round: s.round || 0, you: forId, now, solo: alone(s, on) || undefined,
    mode: cw.mode, timer: cw.timer, first: cw.first, turn: cw.turn, step: cw.step, clue: cw.clue || null, picks: cw.picks || 0, ends: cw.ends || 0, winner: cw.winner ?? null, why: cw.why || null,
    left: cw.board.length ? [cnLeft(cw, 0), cnLeft(cw, 1)] : [9, 8], wins: cw.wins || [0, 0],
    board: cw.board.map(c => ({ w: c.w, id: c.id, pic: c.pic || undefined, cut: c.cut || undefined, open: !!c.open, by: c.by ?? null, k: c.open || all ? c.k : null, at: c.marks || [] })), log: (cw.log || []).slice(-40),
    players: s.players.map(p => ({ id: p.id, name: p.name, pic: p.pic, guest: p.guest || undefined, on: on.has(p.id), pts: p.pts || 0, team: seatOf(s, p.id)?.t ?? null, role: seatOf(s, p.id)?.r || null })) };
}
const setClock = (cw, now) => { cw.ends = cw.timer ? now + cw.timer * 1000 : 0; };
const wipe = cw => { for (const c of cw.board) if (c.marks?.length) c.marks = []; };
function finish(s, winner, why) {
  const cw = s.cw; cw.phase = "over"; cw.winner = winner; cw.why = why; cw.ends = 0; wipe(cw); cw.wins ||= [0, 0]; cw.wins[winner]++;
  for (const p of s.players) if (seatOf(s, p.id)?.t === winner) p.pts = (p.pts || 0) + 1;
}
// how a finished game is written down in the guest book: who sat on which side (p: the two spymasters), who won, and how many cards were left
export function cnResult(s) {
  const cw = s.cw, side = t => s.players.filter(p => cw.seats[p.id]?.t === t).map(p => p.id), spy = t => s.players.find(p => cw.seats[p.id]?.t === t && cw.seats[p.id].r === "spy")?.id || "";
  return { m: cw.mode, w: cw.winner, y: cw.why, t: [side(0), side(1)], p: [spy(0), spy(1)], l: [cnLeft(cw, 0), cnLeft(cw, 1)], ...(s.rules?.solo ? { solo: 1 } : {}) };
}
function nextTurn(s, now) { const cw = s.cw; wipe(cw); cw.turn = 1 - cw.turn; cw.step = "clue"; cw.clue = null; cw.picks = 0; setClock(cw, now); }
// why this table can't start yet, or null
export function cnMissing(s, on, lists) {
  const T = [0, 1].map(t => ({ spy: onTeam(s, on, t, "spy").length, op: onTeam(s, on, t, "op").length })), n = lists?.[s.cw.mode]?.length;
  const one = alone(s, on); if (!one && T[0].spy + T[0].op + T[1].spy + T[1].op < 4) return "It takes four: a spymaster and a guesser on each side.";
  if (!one) for (const t of [0, 1]) if (!T[t].spy) return `The ${NAMES[t]} needs a spymaster.`; else if (!T[t].op) return `The ${NAMES[t]} needs somebody to guess.`;
  if (n != null && n < NEED) return `${s.cw.mode === "hard" ? "Hard" : "Easy"} has ${n} cards, and it takes ${NEED} to deal a table.`;
  return null;
}
export function cnDeal(s, lists, now = Date.now()) {
  const cw = s.cw, all = lists[cw.mode], was = new Set(cw.used || []);
  if (s.rules?.solo) cw.tried = 1; else if (cw.tried) { delete cw.tried; cw.wins = [0, 0]; for (const p of s.players) p.pts = 0; }   // what was won while trying it out doesn't count
  // cards that weren't on the table last time come first
  const deck = [...shuffle(all.filter(c => !was.has(c.id))), ...shuffle(all.filter(c => was.has(c.id)))].slice(0, NEED);
  cw.used = [...(cw.used || []).filter(id => !deck.some(c => c.id === id)), ...deck.map(c => c.id)].slice(-Math.max(NEED, all.length - NEED));
  cw.first = Math.random() < .5 ? 0 : 1; const keys = shuffle([...Array(9).fill(cw.first), ...Array(8).fill(1 - cw.first), ...Array(7).fill("n"), "x"]);
  cw.board = shuffle(deck).map((c, i) => ({ w: c.w, id: c.id, ...(c.pic ? { pic: c.pic } : {}), ...(c.cut ? { cut: 1 } : {}), k: keys[i], open: false, marks: [] }));
  Object.assign(cw, { phase: "play", turn: cw.first, step: "clue", clue: null, picks: 0, log: [], winner: null, why: null }); s.round = (s.round || 0) + 1; setClock(cw, now);
}
// Is this a fair clue? One word, and not one that's on the table, nor a form of it (Walker: Walk, Walkers) or something it's
// the beginning or end of (Book: Bookshelf, Notebook). That "planet" has a "lane" in the middle is nobody's fault.
export function clueProblem(cw, word) {
  const c = cnNorm(word); if (!c) return "Say one word.";
  if (/\s/.test(word.trim())) return "One word only.";
  const stem = w => { let i = 0; while (i < c.length && c[i] === w[i]) i++; return i; };   // Rejuvenate, Rejuvenator
  const near = w => w === c || (w.length >= 4 && (c.startsWith(w) || c.endsWith(w))) || (w.length >= 6 && c.includes(w)) || (c.length >= 3 && c.length >= w.length - 3 && w.startsWith(c)) || (c.length >= 4 && c.length >= w.length - 3 && w.endsWith(c)) || (stem(w) >= 6 && stem(w) >= Math.max(c.length, w.length) - 3);
  for (const x of cw.board) if (!x.open) for (const part of [x.w, ...x.w.split(/[^\p{L}\p{N}']+/u)]) {
    const w = cnNorm(part); if (w === c) return `“${x.w}” is on the table.`; if (w.length >= 3 && w !== "the" && near(w)) return `Too close to “${x.w}”, which is on the table.`;
  }
  return null;
}
// a message from one player. Returns true when something changed, or { err }
export function cnMessage(s, on, me, m, now = Date.now()) {
  const cw = cnInit(s), seat = seatOf(s, me), idle = cw.phase !== "play", err = text => ({ err: text });
  if (m.t === "seat") {   // take a chair (or stand up)
    if (cw.phase === "play" && seat) return err("You can't change sides in the middle of a game.");
    if (m.team == null) { delete cw.seats[me]; return true; }
    const t = m.team === 1 ? 1 : 0, r = m.role === "spy" && idle ? "spy" : "op";
    if (r === "spy") { const cur = s.players.find(p => p.id !== me && seatOf(s, p.id)?.t === t && seatOf(s, p.id).r === "spy"); if (cur && on.has(cur.id)) return err(`${cur.name} is already that side's spymaster.`); if (cur) delete cw.seats[cur.id]; }
    cw.seats[me] = { t, r }; return true;
  }
  if (m.t === "settings" && idle) {
    if (LISTS.includes(m.mode)) { cw.mode = m.mode; cw.timer = s.rules?.[m.mode] ?? CN_MODES[m.mode].timer; }
    if (TIMERS.includes(Number(m.timer)) || s.rules && [s.rules.easy, s.rules.hard].includes(Number(m.timer))) cw.timer = Number(m.timer);
    return true;
  }
  if (m.t === "shuffle" && idle) { const ids = shuffle(s.players.filter(p => on.has(p.id)).map(p => p.id)); cw.seats = {}; ids.forEach((id, i) => { cw.seats[id] = { t: i % 2, r: i < 2 ? "spy" : "op" }; }); return true; }
  if (m.t === "start" && idle) { const why = cnMissing(s, on); return why ? err(why) : { deal: true }; }
  if (m.t === "again" && cw.phase === "over") {   // back to the seats; the next one in each team gets to be spymaster
    for (const t of [0, 1]) { const team = s.players.filter(p => seatOf(s, p.id)?.t === t && on.has(p.id)); const i = team.findIndex(p => seatOf(s, p.id).r === "spy"); if (team.length > 1 && i >= 0) { cw.seats[team[i].id].r = "op"; cw.seats[team[(i + 1) % team.length].id].r = "spy"; } }
    cw.phase = "lobby"; cw.board = []; cw.log = []; cw.clue = null; cw.winner = null; return true;
  }
  if (m.t === "stop" && cw.phase === "play" && seat) { cw.phase = "lobby"; cw.board = []; cw.log = []; cw.clue = null; cw.ends = 0; return true; }
  if (m.t === "zero" && idle) { cw.wins = [0, 0]; for (const p of s.players) p.pts = 0; return true; }
  if (cw.phase !== "play") return false;
  const mine = seat && seat.t === cw.turn;
  if (m.t === "clue") {
    if (!mine || seat.r !== "spy" || cw.step !== "clue") return false;
    const word = clean(m.word, 24), bad = clueProblem(cw, word); if (bad) return err(bad);
    const n = m.n === "∞" ? "∞" : Math.max(0, Math.min(9, Math.round(Number(m.n)) || 0));
    cw.clue = { w: word, n, t: cw.turn, by: s.players.find(p => p.id === me)?.name || "?" }; cw.step = "guess"; cw.picks = 0; cw.log.push({ ...cw.clue, picks: [] }); setClock(cw, now); return true;
  }
  // anybody may move the game on when the side whose turn it is has walked out
  if (m.t === "skip" && !onTeam(s, on, cw.turn, cw.step === "clue" ? "spy" : "op").length) { nextTurn(s, now); return true; }
  if (!mine || seat.r !== "op" || cw.step !== "guess") return false;
  const c = cw.board[Number(m.i)];
  if (m.t === "mark" && c && !c.open) { c.marks ||= []; c.marks = c.marks.includes(me) ? c.marks.filter(x => x !== me) : [...c.marks, me]; return true; }
  if (m.t === "pass") { if (!cw.picks) return err("Guess at least one card first."); nextTurn(s, now); return true; }
  if (m.t === "pick" && c && !c.open) {
    c.open = true; c.by = cw.turn; c.marks = []; cw.picks++;
    cw.log.at(-1)?.picks?.push({ w: c.w, k: c.k, by: s.players.find(p => p.id === me)?.name || "?" });
    if (c.k === "x") { finish(s, 1 - cw.turn, "assassin"); return true; }
    for (const t of [cw.turn, 1 - cw.turn]) if (!cnLeft(cw, t)) { finish(s, t, "words"); return true; }
    const max = cw.clue.n === "∞" || cw.clue.n === 0 ? 25 : cw.clue.n + 1;
    if (c.k !== cw.turn || cw.picks >= max) nextTurn(s, now); else setClock(cw, now);
    return true;
  }
  return false;
}
// the clock ran out
export function cnTimeUp(s, now = Date.now()) { const cw = s.cw; if (cw?.phase !== "play" || !cw.ends || now < cw.ends - 250) return false; cw.log.push({ t: cw.turn, late: true }); nextTurn(s, now); return true; }
