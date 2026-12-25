// ============================================================
// CODE WORDS: two teams, 25 words on the table, and only the two spymasters know whose is whose
// ============================================================
// The classic rules: the team that starts has 9 words, the other 8, seven belong to nobody and one is the assassin.
// A spymaster says ONE word and a number. Their team points at words, one at a time: a right one and they may go on
// (up to the number plus one), a wrong one ends the turn, the assassin ends the game. First team to have all its
// words found wins, whoever found them. With nobody on the other side, the house plays it: it covers one of its own
// words every turn, so two or three people can play too.
// Easy: words everybody knows, with a picture on the heroes and items, and no clock.
// Hard: words that mean two things, no pictures, and 90 seconds a turn. The clock can be changed in both.
const W = s => s.split("|").map(x => x.trim()).filter(Boolean);
export const CW_EASY = W(`Snow|Lantern|Pizza|Camel|Coffee|Rocket|Pirate|Castle|Banana|Piano|Bridge|Dragon|Umbrella|Moon|Robot|Crown|Sword|Mirror|Train|Whale|Candle|Desert|Clock|Ghost|Phone|Garden|Shark|King|Doctor|Fire|Bottle|Taxi|Cat|Bomb|Police|School|Island|Money|Ninja|Dance|Football|Beach|Egg|Wolf|Tiger|Ticket|Elevator|Hospital|Movie|Radio|Chocolate|Burger|Balloon|Wizard|Knight|Thunder|Volcano|Treasure|Vampire|Zombie|Tea|Falcon|Tent|Oven|Shower|Microphone|Camera|Headphones|Keyboard|Battery|Wifi|Password|Lag|Controller|Meme|Boss|Lane|Urn|Shop|Souls|Parry|Zipline|Patron|Walker|Guardian|Jungle|Headshot|Heal|Shield|Stun|Ammo|Melee|Trooper|Rope|Subway|Rooftop|Cigar|Fedora|Newspaper|Detective|Saxophone|Jazz|Basement|Pillow|Alarm|Kebab|Popcorn|Perfume|Passport|Airport|Motorcycle|Chess|Magnet|Ladder|Honey|Onion|Skeleton|Museum|Statue|Broken Glass|Afk|Carry|Support|Lobby|Queue|Comeback|Surrender|Penta|Mid-Boss|Shrine|Rejuvenator|Sinner's Sacrifice|Curiosity Shop`);
export const CW_HARD = W(`Alibi|Echo|Gravity|Bargain|Omen|Cipher|Static|Vacuum|Mercy|Tempo|Leverage|Orbit|Friction|Reflex|Twilight|Momentum|Ledger|Contraband|Prohibition|Ransom|Debt|Blackmail|Understudy|Encore|Siren|Current|Spring|Match|Bark|Pitch|Draft|Racket|Seal|Crane|Bolt|Scale|Press|Charm|Cast|Spell|Note|Jam|Stock|Trunk|Watch|File|Club|Mole|Deck|Suit|Board|Bank|Check|Bar|Band|Cell|Chest|Court|Date|Fan|Fall|Ground|Hood|Iron|Joint|Kick|Leaf|Line|Mark|Mine|Nail|Novel|Organ|Park|Pass|Plot|Point|Pound|Pupil|Root|Round|Ruler|Screen|Shed|Sink|Sole|Stage|Steer|Story|Strike|Tank|Tie|Tip|Toast|Track|Trip|Volume|Wave|Well|Yard|Slip|Break|Change|Charge|Cover|Drill|Engine|Fence|Grave|Hook|Interest|Lead|Mass|Notch|Order|Patch|Plate|Pool|Port|Record|Rose|Saw|Shot|Sound|Spare|Spike|Staff|Star|Stick|Switch|Tap|Temple|Trace|Vault|Vein|Ward|Whip|Paradox|Refresher|Inhibitor|Echo Shard|Veil Walker|Phantom Strike|Warp Stone|Cold Front|Knockdown|Silence Wave|Curse|Decay|Spellbreaker|Counterspell|Lucky Shot`);
export const CW_MODES = { easy: { timer: 0 }, hard: { timer: 90 } };
const TIMERS = [0, 60, 90, 120, 180];
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202E\u2060-\u206F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
export const cwNorm = v => String(v || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const shuffle = a => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

// ---- the two word lists (in the lobby object): the built-in ones, some maybe taken out, plus our own ----
export async function cwLists(storage) { const c = (await storage.get("cwords")) || {}; for (const m of ["easy", "hard"]) { c[m] ||= {}; c[m].own ||= []; c[m].out ||= []; } return c; }
export const cwPublic = c => Object.fromEntries(["easy", "hard"].map(m => { const base = m === "easy" ? CW_EASY : CW_HARD, out = new Set(c[m].out); return [m, { own: c[m].own, base: base.filter(w => !out.has(w)), out: base.filter(w => out.has(w)) }]; }));
export async function cwEdit(storage, who, b) {
  const c = await cwLists(storage), m = b.mode === "hard" ? "hard" : "easy", L = c[m], base = m === "easy" ? CW_EASY : CW_HARD;
  if (b.action === "add") {
    const have = new Set([...L.own.map(x => x.w), ...base].map(cwNorm)), fresh = [];
    for (const raw of String(b.words || "").split(/[\n,;|]+/)) { const w = clean(raw, 22), k = cwNorm(w); if (w.length < 2 || !k || have.has(k)) continue; have.add(k); fresh.push(w); if (L.own.length + fresh.length >= 400) break; }
    if (!fresh.length) return { error: "Those are already in, or there was nothing to add.", status: 400 };
    for (const w of fresh) L.own.push({ w, by: who, at: Date.now() });
    await storage.put("cwords", c); return { ok: true, added: fresh.length, lists: cwPublic(c) };
  }
  if (b.action === "remove") { const n0 = L.own.length; L.own = L.own.filter(x => x.w !== b.word); if (L.own.length === n0 && base.includes(b.word) && !L.out.includes(b.word)) L.out.push(b.word); await storage.put("cwords", c); return { ok: true, lists: cwPublic(c) }; }
  if (b.action === "restore") { L.out = L.out.filter(w => w !== b.word); await storage.put("cwords", c); return { ok: true, lists: cwPublic(c) }; }
  return { error: "Unknown request.", status: 400 };
}

// ---- one table ----
// team 0 is the Hidden King (amber), team 1 the Archmother (sapphire); key: 0, 1, "n" (nobody), "x" (assassin)
export const cwInit = s => { s.cw ||= { mode: "easy", timer: 0, ours: false, seats: {}, board: [], phase: "lobby" }; return s.cw; };
const seatOf = (s, id) => s.cw.seats[id] || null;
const onTeam = (s, on, t, role) => s.players.filter(p => on.has(p.id) && seatOf(s, p.id)?.t === t && (!role || seatOf(s, p.id).r === role));
export const cwLeft = (cw, t) => cw.board.filter(c => c.k === t && !c.open).length;
export function cwView(s, on, forId, now = Date.now()) {
  const cw = cwInit(s), seat = seatOf(s, forId), all = cw.phase === "over" || (seat?.r === "spy" && cw.phase === "play");
  return { t: "state", game: "words", code: s.code, phase: cw.phase === "play" ? "play" : cw.phase === "over" ? "over" : "lobby", round: s.round || 0, you: forId, now,
    mode: cw.mode, timer: cw.timer, ours: !!cw.ours, first: cw.first, turn: cw.turn, step: cw.step, clue: cw.clue || null, picks: cw.picks || 0, ends: cw.ends || 0, house: cw.house ?? null, winner: cw.winner ?? null, why: cw.why || null,
    left: cw.board.length ? [cwLeft(cw, 0), cwLeft(cw, 1)] : [9, 8], wins: cw.wins || [0, 0],
    board: cw.board.map(c => ({ w: c.w, open: !!c.open, by: c.by ?? null, k: c.open || all ? c.k : null, at: c.marks || [] })), log: (cw.log || []).slice(-40),
    players: s.players.map(p => ({ id: p.id, name: p.name, pic: p.pic, guest: p.guest || undefined, on: on.has(p.id), pts: p.pts || 0, team: seatOf(s, p.id)?.t ?? null, role: seatOf(s, p.id)?.r || null })) };
}
const setClock = (cw, now) => { cw.ends = cw.timer ? now + cw.timer * 1000 : 0; };
const wipe = cw => { for (const c of cw.board) if (c.marks?.length) c.marks = []; };
function finish(s, winner, why) {
  const cw = s.cw; cw.phase = "over"; cw.winner = winner; cw.why = why; cw.ends = 0; wipe(cw); cw.wins ||= [0, 0]; cw.wins[winner]++;
  for (const p of s.players) if (seatOf(s, p.id)?.t === winner) p.pts = (p.pts || 0) + 1;
}
// the other side's turn; the house covers one of its own words and passes straight back
function nextTurn(s, now) {
  const cw = s.cw; wipe(cw); cw.turn = 1 - cw.turn; cw.step = "clue"; cw.clue = null; cw.picks = 0; setClock(cw, now);
  if (cw.house === cw.turn) {
    const mine = cw.board.filter(c => c.k === cw.house && !c.open), c = mine[Math.floor(Math.random() * mine.length)];
    if (c) { c.open = true; c.by = "house"; cw.log.push({ t: cw.house, house: true, w: c.w }); if (!cwLeft(cw, cw.house)) return finish(s, cw.house, "words"); }
    cw.turn = 1 - cw.turn;
  }
}
export function cwDeal(s, lists, extra = {}, now = Date.now()) {
  const cw = s.cw, L = lists[cw.mode], own = L.own.map(x => x.w), used = new Set(cw.used || []), seen = new Set(), deck = [];
  const add = (words, max) => { let n = 0; for (const w of shuffle(words)) { const k = cwNorm(w); if (deck.length >= 25 || n >= max) break; if (seen.has(k)) continue; seen.add(k); deck.push(w); n++; } };
  const fresh = a => a.filter(w => !used.has(w)), base = cw.mode === "easy" ? [...L.base, ...(extra.heroes || []), ...(extra.items || [])] : L.base;
  // our own words first (at least half the table when there are enough of them), then the rest, and only then repeats
  add(fresh(own), cw.ours && own.length >= 25 ? 25 : 13); if (cw.ours && own.length >= 25) add(own, 25);
  add(fresh(base), 25); add([...own, ...base], 25);
  cw.used = [...(cw.used || []), ...deck].slice(-Math.min(200, Math.max(25, own.length + base.length - 50)));
  cw.first = Math.random() < .5 ? 0 : 1; if (cw.house != null) cw.first = 1 - cw.house;
  const keys = shuffle([...Array(9).fill(cw.first), ...Array(8).fill(1 - cw.first), ...Array(7).fill("n"), "x"]);
  cw.board = shuffle(deck).map((w, i) => ({ w, k: keys[i], open: false, marks: [] }));
  Object.assign(cw, { phase: "play", turn: cw.first, step: "clue", clue: null, picks: 0, log: [], winner: null, why: null }); s.round = (s.round || 0) + 1; setClock(cw, now);
}
// is this a fair clue? One word, and not one that's on the table (or part of one)
export function clueProblem(cw, word) {
  const c = cwNorm(word); if (!c) return "Say one word.";
  if (/\s/.test(word.trim())) return "One word only.";
  for (const x of cw.board) if (!x.open) for (const part of [x.w, ...x.w.split(/[^\p{L}\p{N}']+/u)]) { const w = cwNorm(part); if (w.length < 3) { if (w === c) return `“${x.w}” is on the table.`; continue; } if (w === c || (c.length >= 3 && w.includes(c) && c.length >= w.length - 3) || (c.includes(w) && w.length >= 4)) return `Too close to “${x.w}”, which is on the table.`; }
  return null;
}
// a message from one player. Returns true when something changed, or { err }
export function cwMessage(s, on, me, m, now = Date.now()) {
  const cw = cwInit(s), seat = seatOf(s, me), idle = cw.phase !== "play", err = text => ({ err: text });
  if (m.t === "seat") {   // take a chair (or stand up)
    if (cw.phase === "play" && seat) return err("You can't change sides in the middle of a game.");
    if (m.team == null) { delete cw.seats[me]; return true; }
    const t = m.team === 1 ? 1 : 0, r = m.role === "spy" && idle ? "spy" : "op";
    if (r === "spy") { const cur = s.players.find(p => p.id !== me && seatOf(s, p.id)?.t === t && seatOf(s, p.id).r === "spy"); if (cur && on.has(cur.id)) return err(`${cur.name} is already that side's spymaster.`); if (cur) delete cw.seats[cur.id]; }
    if (cw.house === t && !idle) return err("The house is playing that side.");
    cw.seats[me] = { t, r }; return true;
  }
  if (m.t === "settings" && idle) {
    if (m.mode === "easy" || m.mode === "hard") { cw.mode = m.mode; cw.timer = CW_MODES[m.mode].timer; }
    if (TIMERS.includes(Number(m.timer))) cw.timer = Number(m.timer);
    if (typeof m.ours === "boolean") cw.ours = m.ours;
    return true;
  }
  if (m.t === "shuffle" && idle) {
    const ids = shuffle(s.players.filter(p => on.has(p.id)).map(p => p.id)); cw.seats = {};
    if (ids.length < 4) ids.forEach((id, i) => { cw.seats[id] = { t: 0, r: i ? "op" : "spy" }; });
    else ids.forEach((id, i) => { cw.seats[id] = { t: i % 2, r: i < 2 ? "spy" : "op" }; });
    return true;
  }
  if (m.t === "start" && idle) {
    const T = [0, 1].map(t => ({ spy: onTeam(s, on, t, "spy").length, op: onTeam(s, on, t, "op").length }));
    const ok = t => T[t].spy && T[t].op, none = t => !T[t].spy && !T[t].op, nm = ["Hidden King", "Archmother"];
    if (none(0) && none(1)) return err("Pick your seats first.");
    for (const t of [0, 1]) if (!ok(t) && !none(t)) return err(T[t].spy ? `The ${nm[t]} needs somebody to guess.` : `The ${nm[t]} needs a spymaster.`);
    cw.house = none(0) ? 0 : none(1) ? 1 : null;
    return { deal: true };
  }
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
  if (m.t === "pass") { if (!cw.picks) return err("Guess at least one word first."); nextTurn(s, now); return true; }
  if (m.t === "pick" && c && !c.open) {
    c.open = true; c.by = cw.turn; c.marks = []; cw.picks++;
    cw.log.at(-1)?.picks?.push({ w: c.w, k: c.k, by: s.players.find(p => p.id === me)?.name || "?" });
    if (c.k === "x") { finish(s, 1 - cw.turn, "assassin"); return true; }
    for (const t of [cw.turn, 1 - cw.turn]) if (!cwLeft(cw, t)) { finish(s, t, "words"); return true; }
    const max = cw.clue.n === "∞" || cw.clue.n === 0 ? 25 : cw.clue.n + 1;
    if (c.k !== cw.turn || cw.picks >= max) nextTurn(s, now); else setClock(cw, now);
    return true;
  }
  return false;
}
// the clock ran out
export function cwTimeUp(s, now = Date.now()) { const cw = s.cw; if (cw?.phase !== "play" || !cw.ends || now < cw.ends - 250) return false; cw.log.push({ t: cw.turn, late: true }); nextTurn(s, now); return true; }
