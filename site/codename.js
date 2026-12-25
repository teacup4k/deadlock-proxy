// ============================================================
// CODE NAME: the table at /codename/<ROOM>. The cards themselves are changed on /edit (cards.js)
// ============================================================
// The rules, the key and who may do what live in server/codename.mjs. This page draws what the server sends (somebody
// who guesses never even receives whose word is whose) and only redraws the parts that changed.
const CW = { hold: 0, off: 0, iv: 0, tick: -1, mine: -1, n: 1, word: "", at: 0, lists: null, agents: null, agKey: "", title: "" };
const CW_NAME = ["Hidden King", "Archmother"];
const CW_ICO = {
  0: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.600 7.200l5 4.300L12 3.800l4.400 7.700 5-4.300L19.400 17H4.600zM4.800 18.600h14.400v2.200H4.800z"/></svg>`,
  1: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.800 2.700a9.600 9.600 0 1 0 5.600 13.600A8 8 0 0 1 15.800 2.700zM19 4.200l.900 2.300 2.300.900-2.300.900L19 10.600l-.900-2.300-2.300-.900 2.300-.900z"/></svg>`,
  n: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 13.300C6 8.500 8.300 5.400 12 5.400s6 3.100 6 7.900c-3.300 1-8.700 1-12 0zM1.800 14.200c4.500 2.400 15.900 2.400 20.400 0-.200 3-4.800 4.700-10.200 4.700S2 17.200 1.800 14.200z"/></svg>`,
  x: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 1.500h2v5.300h4.600v2.300h-3V17L12 22.500 9.400 17V9.100h-3V6.800H11z"/></svg>`
};
// the seven who have nothing to do with it: a bowler hat, a cloche and a flat cap
const CW_NOBODY = [
  `<path d="M12 100C13 74 30 66 50 66s37 8 38 34z" fill="#5A5140"/><path d="M41 62h18v14l-9 9-9-9z" fill="#A99A7C"/><path d="M50 84l-9-10-6 26h30l-6-26z" fill="#443C2E"/><ellipse cx="50" cy="48" rx="14.500" ry="17.500" fill="#B9AA8B"/><path d="M33 38c0-15 7-23 17-23s17 8 17 23z" fill="#3B3426"/><path d="M25 39c9-4 41-4 50 0-7 5-43 5-50 0z" fill="#2E281C"/><path d="M42 57c3-3 6-2 8 0 2-2 5-3 8 0-3 3-6 2-8 1-2 1-5 2-8-1z" fill="#3B3426"/>`,
  `<path d="M16 100c1-22 14-30 34-30s33 8 34 30z" fill="#6B5F49"/><path d="M27 78c6-9 40-9 46 0 3 8-6 12-23 12s-26-4-23-12z" fill="#8F8166"/><path d="M43 60h14v14H43z" fill="#A99A7C"/><ellipse cx="50" cy="48" rx="13.500" ry="17" fill="#BFB092"/><path d="M31 53c-1-24 7-36 19-36s20 12 19 36c-3-9-8-13-19-13s-16 4-19 13z" fill="#4A4231"/><path d="M32 41c10-6 26-6 36 0l.500 5c-10-6-27-6-37 0z" fill="#8C6B4A"/>`,
  `<path d="M14 100c1-23 15-32 36-32s35 9 36 32z" fill="#4F473A"/><path d="M34 74c8-6 24-6 32 0l-3 12c-8 4-18 4-26 0z" fill="#7F6F53"/><ellipse cx="50" cy="50" rx="14.500" ry="17" fill="#B4A586"/><path d="M31 41c2-14 13-19 24-17 10 1 15 8 14 17-12-5-26-5-38 0z" fill="#5F5440"/><path d="M29 41c7-5 21-6 30-3-9 0-21 2-28 7z" fill="#3D3627"/>`
];
const cwMe = st => st.players.find(p => p.id === st.you) || {};
const cwMove = st => { const m = cwMe(st); return st.phase === "play" && m.team === st.turn && (st.step === "clue" ? m.role === "spy" : m.role === "op"); };   // is it up to me?
// how wide the longest piece of a word is, in average letters (an m is worth three i's): that decides how big it's written
const cwWide = x => [...x].reduce((a, c) => a + (/[mw]/.test(c) ? 1.450 : /[MW]/.test(c) ? 1.550 : /[iljI']/.test(c) ? .520 : /[tfr]/.test(c) ? .700 : /[A-Z]/.test(c) ? 1.080 : 1), 0);
const cwLong = w => Math.max(3.600, ...String(w).split(/[\s-]+/).map(cwWide)).toFixed(2);
const cwK = k => k == null ? "" : `k${k}`;
const cwSide = k => t("the {n}", { n: CW_NAME[k] });
const cwFace = p => `<span class="cw-f1 ${p.on ? "" : "off"}">${wvAv(p.name)}<b>${esc(p.name)}</b></span>`;

// whose picture is on which cover: the same for everybody (worked out from the table and the round), and nobody who is on the table as a word
function cwAgents(st) {
  const key = `${st.code}:${st.round}`, hs = (IMP.ref?.heroes || []).filter(h => h.gloat || h.card); if (!hs.length) return null;
  if (CW.agKey === key && CW.agents) return CW.agents;
  let seed = 7; for (const c of key) seed = (seed * 33 + c.charCodeAt(0)) >>> 0;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296, on = new Set(st.board.map(c => c.w)), pool = hs.filter(h => !on.has(h.name));
  const killer = ["Haze", "Wraith", "Vyper", "Calico"].map(n => pool.find(h => h.name === n)).find(Boolean) || pool[0], rest = pool.filter(h => h !== killer).map(h => [rnd(), h]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  CW.agKey = key; return CW.agents = { killer, at: i => rest[i % rest.length] };
}
const cwArt = (h, w = 220) => thumb(h.gloat || h.card, w);
// a card's own picture: one that was added on /edit, or one of ours
const cardPic = c => { const m = /^(own|art):(.+)$/.exec(c.pic || ""); return !m ? "" : m[1] === "own" ? `/play/cards/pic/${c.id}.${m[2]}` : `__ART__${m[2]}.webp`; };
function cwCover(st, c, i) {
  const A = cwAgents(st), h = c.k === "x" ? A?.killer : A?.at(i);
  return `${c.k === "n" ? `<svg class="cw-nob" viewBox="0 0 100 100" aria-hidden="true">${CW_NOBODY[i % 3]}</svg>` : h ? `<img src="${esc(cwArt(h))}" alt="">` : ""}<i class="cw-em">${CW_ICO[c.k]}</i><b class="cw-w">${esc(c.w)}</b>`;
}

async function viewCodeName(room) {
  room = String(room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  document.body.classList.add("wide");
  if (WV.room === room && WV.game === "codename" && $("#cw-board")) { cwDraw(); return; }
  wvClose(); WV.game = "codename"; IMP.queue = []; Object.assign(CW, { mine: -1, n: 1, word: "", agents: null, agKey: "", tick: -1 });
  view.innerHTML = `<div id="wv-room" class="cw"><div class="cw-top"><h1>${esc(t("Code Name"))}</h1></div><div class="note">${esc(t("Joining {r}…", { r: room }))}</div></div>`;
  api("type=wave_ref", 3600000).then(r => { IMP.ref = r; if (WV.st?.game === "codename") { const b = $("#cw-board"); if (b) b._k = null; cwDraw(); } }).catch(() => {});
  cwCards().then(() => { if (WV.st?.phase === "lobby") cwDraw(); });
  const who = await wvWho();
  if (!who) { view.innerHTML = noSeat("codename", room); return; }
  WV.who = who; await siteData().catch(() => {}); wvConnect(room);
  const box = $("#wv-room"); if (!box) return;
  clearInterval(CW.iv); CW.iv = setInterval(cwClock, 200);
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-cw]"); if (!b || b.disabled) return;
    const k = b.dataset.cw, v = b.dataset.v, st = WV.st;
    if (k === "copy") { navigator.clipboard?.writeText(`${location.origin}/codename/${WV.room}`).then(() => { play("ok"); b.textContent = t("Link copied"); setTimeout(() => b.textContent = t("Copy the link"), 1500); }); return; }
    if (k === "seat") { play("cn_sit"); return wvSend({ t: "seat", team: v === "" ? null : Number(v), role: b.dataset.role }); }
    if (k === "mode") { play("cn_point"); return wvSend({ t: "settings", mode: v }); }
    if (k === "timer") { play("cn_point"); return wvSend({ t: "settings", timer: Number(v) }); }
    if (k === "n") { CW.n = v === "∞" ? "∞" : Number(v); play("cn_point"); box.querySelectorAll(".cw-key").forEach(x => x.setAttribute("aria-pressed", String(x === b))); return; }
    if (k === "point") return cwPoint(Number(b.dataset.i));
    // one card at a time: a double click must not turn over the next one you were pointing at
    if (k === "pick") { const i = b.dataset.i != null ? Number(b.dataset.i) : CW.mine; if (i >= 0 && performance.now() > CW.hold) { CW.hold = performance.now() + 900; b.disabled = true; wvSend({ t: "pick", i }); setTimeout(() => { b.disabled = false; cwDraw(); }, 920); } return; }
    if (k === "stop" && b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = t("End it for everybody?"); setTimeout(() => { if (b.isConnected) { b.dataset.sure = ""; b.textContent = t("End this game"); } }, 3000); return; }
    if (k === "pass" || k === "shuffle") play(k === "pass" ? "cn_point" : "cn_sit");
    wvSend({ t: k });
  });
  box.addEventListener("submit", async e => {
    e.preventDefault();
    if (e.target.matches("[data-cw-clue]")) { const w = CW.word.trim(); if (w) wvSend({ t: "clue", word: w, n: CW.n }); return; }
  });
  box.addEventListener("input", e => { if (e.target.id === "cw-word") { CW.word = e.target.value; const f = e.target.closest("form"), l = f.querySelector("label"); if (l._t) { l.textContent = l._t; f.classList.remove("bad"); } } });
  // the arrows walk over the table, so nobody has to Tab through 25 cards
  box.addEventListener("keydown", e => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -5, ArrowDown: 5 }[e.key], hit = e.target.closest(".cw-hit"); if (!d || !hit) return;
    const i = Number(hit.dataset.i), j = i + d; e.preventDefault(); if (j < 0 || j > 24 || (Math.abs(d) === 1 && Math.floor(i / 5) !== Math.floor(j / 5))) return;
    CW.at = j; box.querySelectorAll(".cw-hit").forEach((x, n) => { x.tabIndex = n === j ? 0 : -1; if (n === j) x.focus(); });
  });
}
// the server said no. About a clue: say it right above the field, where the eyes are
function cwErr(text) {
  const f = $(".cw-tell"); if (!f) return false;
  const l = f.querySelector("label"); l._t ||= l.textContent; l.textContent = t(text); f.classList.remove("bad"); void f.offsetWidth; f.classList.add("bad"); $("#cw-word")?.focus({ preventScroll: true }); play("error"); return true;
}
function cwPoint(i) {
  const st = WV.st, c = st?.board[i]; if (!c || c.open || !cwMove(st) || st.step !== "guess") return;
  const had = c.at.includes(st.you); CW.mine = had ? (CW.mine === i ? -1 : CW.mine) : i; play("cn_point", { rate: had ? .84 : 1 }); wvSend({ t: "mark", i });
}
// how many cards there are, and whether you may change them
const cwCards = () => fetch("/play/cards", { cache: "no-store" }).then(r => r.json()).then(j => { if (j.easy) CW.lists = j; return j; }).catch(() => null);

// ---------- drawing ----------
function cwOnState(m) {
  const prev = WV.st; WV.st = m; CW.off = (m.now || Date.now()) - Date.now();
  if (!(m.board[CW.mine] && !m.board[CW.mine].open && m.board[CW.mine].at.includes(m.you))) CW.mine = m.board.findIndex(c => !c.open && c.at.includes(m.you));
  cwDraw(prev); try { cwEvents(prev, m); } catch (e) { console.error(e); }
}
function cwDraw(prev) {
  const box = $("#wv-room"), st = WV.st; if (!box || !st || st.game !== "codename") return;
  if (!$("#cw-board")) box.innerHTML = `<div class="cw-top"><h1>${esc(t("Code Name"))}</h1><span class="cw-code">${esc(t("Table"))} <b>${esc(WV.room)}</b></span><span class="cw-tools"><button class="btn" data-cw="copy" type="button">${esc(t("Copy the link"))}</button><button class="btn" data-cw="stop" id="cw-stop" type="button" hidden>${esc(t("End this game"))}</button><a class="btn link" href="/play">${esc(t("All games"))}</a></span></div>
    <p id="wv-status" class="wv-status" hidden></p>
    <div class="cw-table" id="cw-table"><section class="cw-team k0" id="cw-t0" aria-label="${esc(CW_NAME[0])}"></section><section class="cw-team k1" id="cw-t1" aria-label="${esc(CW_NAME[1])}"></section>
      <div class="cw-mid"><div id="cw-turn" aria-live="polite"></div><div class="cw-board" id="cw-board" role="group" aria-label="${esc(t("The cards"))}"></div><div class="cw-bar" id="cw-bar"></div></div></div>
    <section class="cw-log" id="cw-log" hidden></section>`;
  const tb = $("#cw-table"), mine = cwMe(st), move = cwMove(st);
  tb.dataset.phase = st.phase; tb.dataset.turn = st.phase === "play" ? st.turn : st.phase === "over" ? st.winner : ""; tb.dataset.mode = st.mode; tb.classList.toggle("spy", mine.role === "spy"); tb.classList.toggle("move", move); tb.dataset.me = mine.team ?? "";
  $("#cw-stop").hidden = !(st.phase === "play" && mine.team != null);
  for (const k of [0, 1]) impSet(`#cw-t${k}`, cwTeam(st, k));
  impSet("#cw-turn", st.phase === "lobby" ? cwLobby(st) : cwBanner(st));
  cwBoard(st, prev); impSet("#cw-bar", cwBar(st)); cwClock();
  const log = $("#cw-log"); log.hidden = !st.log.length; impSet("#cw-log", cwLogHtml(st));
}
// one side of the table: how many cards are left, who sees the key, who guesses
function cwTeam(st, k) {
  const mine = cwMe(st), lobby = st.phase === "lobby", solo = st.solo && !lobby, ps = st.players.filter(p => p.team === k), spy = solo ? mine : ps.find(p => p.role === "spy"), ops = solo ? [mine] : ps.filter(p => p.role === "op"), left = st.left[k];   // on your own you sit in every chair
  const take = (role, label) => `<button class="cw-seat" type="button" data-cw="seat" data-v="${k}" data-role="${role}">${esc(t(label))}</button>`, up = `<button class="cw-seat stand" type="button" data-cw="seat" data-v="">${esc(t("Stand up"))}</button>`;
  const head = `<header><i class="cw-ico">${CW_ICO[k]}</i><h2>${esc(t(CW_NAME[k]))}</h2>${st.wins[k] ? `<span class="cw-won">${esc(t(st.wins[k] === 1 ? "1 win" : "{n} wins", { n: st.wins[k] }))}</span>` : ""}</header>`;
  if (lobby) return `${head}
    <div class="cw-chair"><h3>${esc(t("Spymaster"))}</h3>${spy ? cwFace(spy) : `<p>${esc(t("Sees whose card is whose and gives the clues."))}</p>`}${spy?.id === mine.id ? up : !spy || !spy.on ? take("spy", "Give the clues") : ""}</div>
    <div class="cw-chair"><h3>${esc(t("Guessers"))}</h3>${ops.length ? `<div class="cw-ops">${ops.map(cwFace).join("")}</div>` : `<p>${esc(t("One or more who find the cards."))}</p>`}${ops.some(p => p.id === mine.id) ? up : take("op", "Guess for this side")}</div>`;
  return `${head}<div class="cw-left" aria-label="${esc(t(left === 1 ? "1 card left" : "{n} cards left", { n: left }))}"><b>${left}</b><span>${esc(t(left === 1 ? "card left" : "cards left"))}</span></div>
    <div class="cw-chair"><h3>${esc(t("Spymaster"))}</h3>${spy ? cwFace(spy) : `<p>${esc(t("Gone"))}</p>`}</div><div class="cw-chair"><h3>${esc(t(ops.length === 1 ? "Guesser" : "Guessers"))}</h3><div class="cw-ops">${ops.map(cwFace).join("") || `<p>${esc(t("Nobody"))}</p>`}</div></div>
    ${st.log.some(x => x.t === k) ? `<div class="cw-said"><h3>${esc(t("Clues so far"))}</h3><ol>${st.log.filter(x => x.t === k).reverse().map(cwSaid).join("")}</ol></div>` : ""}`;
}
// one line of the record: a clue and what it turned over
const cwSaid = x => `<li>${x.late ? `<span>${esc(t("Ran out of time."))}</span>`
  : `<span><b>${esc(x.w)}</b> <em>${esc(x.n)}</em></span>${x.picks?.length ? `<span class="cw-picks">${x.picks.map(p => `<i class="k${p.k}" title="${esc(p.by)}">${esc(p.w)}</i>`).join("")}</span>` : ""}`}</li>`;
const cwSecs = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
function cwLobby(st) {
  const L = CW.lists, need = L?.need || 25, on = st.players.filter(p => p.on), loose = on.filter(p => p.team == null), count = v => L?.[v]?.length ?? null;
  const side = k => { const ps = on.filter(p => p.team === k); return { spy: ps.some(p => p.role === "spy"), op: ps.some(p => p.role === "op") }; }, S = [side(0), side(1)], up = k => cwSide(k).replace(/^t/, "T");
  const have = count(st.mode), short = have != null && have < need, more = st.solo ? 0 : Math.max(0, 4 - on.length);
  const why = short ? t("{m} has {n} cards. It takes {k} to deal a table.", { m: t(st.mode === "hard" ? "Hard" : "Easy"), n: have, k: need }) : more ? t(more === 1 ? "It takes four. One more to go." : "It takes four. {n} more to go.", { n: word(more) })
    : st.solo ? "" : S.map((s, k) => s.spy && s.op ? "" : t(!s.spy ? "{s} still needs a spymaster." : "{s} still needs somebody to guess.", { s: up(k) })).filter(Boolean)[0] || "";
  const mode = (v, name, txt) => { const n = count(v); return `<button type="button" role="radio" class="cw-mode ${v}" data-cw="mode" data-v="${v}" aria-checked="${st.mode === v}"><b>${esc(t(name))}</b><span>${esc(t(txt))}</span>${n != null ? `<small class="${n < need ? "short" : ""}">${esc(n < need ? t("{n} cards, needs {k}", { n, k: need }) : t("{n} cards", { n }))}</small>` : ""}</button>`; };
  return `<div class="cw-lobby"><h2>${esc(t("Take your seats"))}</h2><p>${esc(t("Two sides, 25 cards. The spymasters see whose card is whose and say one word and a number; everybody else finds the cards. Turn over the assassin and it's over."))}</p>
    <div class="cw-four" role="img" aria-label="${esc(t("{n} of 4 at the table", { n: Math.min(4, on.length) }))}">${Array.from({ length: Math.max(4, on.length) }, (_, i) => on[i] ? `<span>${wvAv(on[i].name)}</span>` : `<i></i>`).join("")}<b>${esc(on.length < 4 ? t("{n} of 4 here", { n: on.length }) : t("{n} at the table", { n: on.length }))}</b></div>
    ${loose.length ? `<p class="cw-loose"><span>${esc(t("Still standing:"))}</span> ${loose.map(cwFace).join("")}</p>` : ""}
    <div class="cw-modes" role="radiogroup" aria-label="${esc(t("How hard"))}">${mode("easy", "Easy", "The map, the bosses and things everybody knows. No clock.")}${mode("hard", "Hard", "Easy to mix up, and 90 seconds a turn.")}</div>
    <div class="cw-opts"><div class="cw-opt"><span id="cw-clk">${esc(t("Time for a turn"))}</span><div class="seg" role="group" aria-labelledby="cw-clk">${[0, 60, 90, 120, 180].map(s => `<button type="button" data-cw="timer" data-v="${s}" aria-pressed="${st.timer === s}">${esc(s ? cwSecs(s) : t("No clock"))}</button>`).join("")}</div></div>${L?.can ? `<a class="btn" href="/edit">${esc(t("Change the cards"))}</a>` : ""}</div>
    <div class="cw-start"><button class="btn cw-go" type="button" data-cw="start" ${why ? "disabled" : ""}>${esc(t("Deal the cards"))}</button><button class="btn" type="button" data-cw="shuffle" ${on.length < 2 ? "disabled" : ""}>${esc(t("Seat everybody at random"))}</button>${st.wins[0] + st.wins[1] ? `<button class="btn link" type="button" data-cw="zero">${esc(t("Start the score again"))}</button>` : ""}<p role="status">${esc(why || (st.solo ? t("Nobody else can come in yet, so you can play it on your own: you give the clues and find the cards, for both sides.") : ""))}</p></div></div>`;
}
// whose turn it is, the clue on its slip, and how many guesses are left
function cwBanner(st) {
  const k = st.phase === "over" ? st.winner : st.turn, spy = st.players.find(p => p.team === k && p.role === "spy"), ops = st.players.filter(p => p.team === k && p.role === "op" && p.on), clue = st.clue;
  if (st.phase === "over") { const last = [...st.log].reverse().find(x => x.picks)?.picks?.at(-1);
    return `<div class="cw-ban k${k} over"><i class="cw-ico">${CW_ICO[k]}</i><div class="cw-say"><b>${esc(t("The {n} wins", { n: CW_NAME[k] }))}</b><span>${esc(st.why === "assassin" ? t("{w} was the assassin.", { w: last?.w || "?" }) : t("Every one of their cards has been found."))}</span></div></div>`; }
  const max = clue && clue.n !== "∞" && clue.n !== 0 ? clue.n + 1 : 0, names = ops.map(p => p.name).join(", ");
  return `<div class="cw-ban k${k}"><i class="cw-ico">${CW_ICO[k]}</i><div class="cw-say"><b>${esc(t("{n}'s turn", { n: CW_NAME[k] }))}</b><span>${esc(st.step === "clue" ? (spy?.on ? t("{p} is thinking of a clue", { p: spy.name }) : t("their spymaster is away")) : t("{p} guessing", { p: `${names || t("nobody")} ${ops.length > 1 ? t("are") : t("is")}` }))}</span></div>
    ${clue ? `<div class="cw-clue"><span class="cw-slip"><b>${esc(clue.w)}</b><i>${esc(clue.n)}</i></span>${max ? `<span class="cw-pips" role="img" aria-label="${esc(t("{a} of {b} guesses used", { a: st.picks, b: max }))}">${Array.from({ length: max }, (_, i) => `<i class="${i < st.picks ? "gone1" : ""} ${i === max - 1 ? "plus1" : ""}"></i>`).join("")}</span>` : `<span class="cw-any">${esc(t("as many guesses as they like"))}</span>`}</div>` : ""}
    ${st.ends ? `<div class="cw-clock" id="cw-clock"><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19"/><circle class="run" cx="22" cy="22" r="19" pathLength="100"/></svg><b></b></div>` : ""}</div>`;
}
function cwClock() {
  const el = $("#cw-clock"), st = WV.st; if (!$("#wv-room.cw")) { clearInterval(CW.iv); return; } if (!el || !st?.ends) return;
  const left = Math.max(0, st.ends - (Date.now() + CW.off)), s = Math.ceil(left / 1000), mine = cwMe(st).team === st.turn;
  const b = el.querySelector("b"), txt = cwSecs(s); if (b.textContent !== txt) b.textContent = txt;
  el.querySelector(".run").style.strokeDashoffset = 100 - 100 * left / (st.timer * 1000 || 1); el.classList.toggle("hurry", s <= 10);
  if (s <= 10 && s > 0 && s !== CW.tick && mine) { CW.tick = s; if (s === 10 || s <= 5) play(s === 10 ? "cn_hurry" : "cn_tick", { vol: 1.7 }); } else if (s > 10) CW.tick = -1;   // louder than the rest: it has to be heard over people talking
}
// the 25 cards stay in the page for the whole round, so they can be turned over where they lie
function cwBoard(st, prev) {
  const el = $("#cw-board"), key = `${st.round}|${st.board.map(c => c.w).join("|")}`; el.hidden = !st.board.length;
  if (!st.board.length) { el._k = null; el.innerHTML = ""; return; }
  const fresh = el._k !== key, dealt = fresh && prev && prev.phase !== "play" && st.phase === "play";
  if (fresh) {
    el._k = key; CW.at = Math.min(24, CW.at);
    el.innerHTML = st.board.map((c, i) => { const src = cardPic(c), pic = src ? `<img class="cw-pic ${c.cut ? "cut" : ""}" src="${esc(src)}" alt="" draggable="false" onerror="this.parentNode.classList.remove('pic');this.remove()">` : "";
      return `<div class="cw-c" style="--n:${cwLong(c.w)};--i:${i}"><button class="cw-hit" type="button" data-cw="point" data-i="${i}" tabindex="${i === CW.at ? 0 : -1}"><span class="cw-in"><span class="cw-f ${pic ? "pic" : ""}">${pic}<b class="cw-w">${esc(c.w)}</b><i class="cw-em"></i></span><span class="cw-b"></span></span><span class="cw-at"></span></button><button class="cw-turnit" type="button" data-cw="pick" data-i="${i}" aria-label="${esc(t("Turn over {w}", { w: c.w }))}" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.500-5.800M20.500 3v4.500H16"/></svg></button></div>`; }).join("");
    el.classList.toggle("deal", !!dealt); if (dealt) setTimeout(() => el.classList.remove("deal"), 1500);
  }
  const canPoint = cwMove(st) && st.step === "guess";
  st.board.forEach((c, i) => {
    const d = el.children[i], hit = d.firstElementChild, at = d.querySelector(".cw-at"), marks = c.at.map(id => st.players.find(p => p.id === id)).filter(Boolean), mh = marks.map(p => wvAv(p.name)).join("");
    if (c.k != null && !c.open) { d.classList.add("known", cwK(c.k)); d.querySelector(".cw-em").innerHTML = CW_ICO[c.k]; }
    else if (c.k == null && d.classList.contains("known")) { d.classList.remove("known", "k0", "k1", "kn", "kx"); d.querySelector(".cw-em").innerHTML = ""; }   // from giving the clue to guessing (playing alone)
    if (c.open && !d.classList.contains("open") && !d._fl) { d.querySelector(".cw-b").innerHTML = cwCover(st, c, i); if (fresh) d.classList.add("open", cwK(c.k)); else cwFlip(d, c, st); }
    if (at._h !== mh) { at._h = mh; at.innerHTML = mh; }
    d.classList.toggle("mine", c.at.includes(st.you) && !c.open); d.classList.toggle("ready", canPoint && !c.open); d.classList.toggle("picked", CW.mine === i && canPoint);
    d.querySelector(".cw-turnit").hidden = !(canPoint && c.at.includes(st.you) && !c.open);
    hit.setAttribute("aria-pressed", String(c.at.includes(st.you))); hit.setAttribute("aria-disabled", String(!canPoint || c.open));
    hit.setAttribute("aria-label", `${c.w}${c.k != null ? `, ${c.k === "n" ? t("nobody's") : c.k === "x" ? t("the assassin") : t(CW_NAME[c.k])}` : ""}${c.open ? `, ${t("turned over")}` : ""}${marks.length ? `, ${t("pointed at by {n}", { n: marks.map(p => p.name).join(", ") })}` : ""}`);
  });
}
const cwStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
async function cwFlip(d, c, st) {
  d._fl = true; const inn = d.querySelector(".cw-in"), show = () => { d.classList.remove("known", "k0", "k1", "kn", "kx"); d.classList.add("open", cwK(c.k)); };
  if (cwStill() || !inn.animate) { show(); d._fl = false; return; }
  d.style.zIndex = 5;
  try {
    await inn.animate([{ transform: "perspective(900px) rotateY(0) scale(1)" }, { transform: "perspective(900px) rotateY(0) scale(1.08)", offset: .45 }, { transform: "perspective(900px) rotateY(90deg) scale(1.1)" }], { duration: 420, easing: "ease-in" }).finished;
    show(); d.classList.add("hit");
    await inn.animate([{ transform: "perspective(900px) rotateY(-90deg) scale(1.1)" }, { transform: "perspective(900px) rotateY(12deg) scale(1.03)", offset: .7 }, { transform: "perspective(900px) rotateY(0) scale(1)" }], { duration: 380, easing: "ease-out" }).finished;
  } catch (e) { show(); }
  d.style.zIndex = ""; d._fl = false; setTimeout(() => d.classList.remove("hit"), 900);
}
// under the cards: what you can do right now
function cwBar(st) {
  const m = cwMe(st), mv = cwMove(st), other = m.team != null && m.team !== st.turn;
  if (st.phase === "lobby") return "";
  if (st.phase === "over") return m.team == null && !st.players.some(p => p.team != null && p.on) ? "" : `<button class="btn cw-go" type="button" data-cw="start">${esc(t("Deal again"))}</button><button class="btn" type="button" data-cw="again">${esc(t("Swap the spymasters"))}</button>`;
  const role = st.step === "clue" ? "spy" : "op", gone = !st.players.some(p => p.team === st.turn && p.role === role && p.on), skip = gone ? `<button class="btn" type="button" data-cw="skip">${esc(t("Skip their turn"))}</button>` : "";
  if (mv && st.step === "clue") return `<form class="cw-tell" data-cw-clue><label for="cw-word" role="status">${esc(t("Your clue: one word, and how many cards it's for"))}</label>
      <div class="cw-type"><input id="cw-word" maxlength="24" autocomplete="off" autocapitalize="words" spellcheck="false" placeholder="${esc(t("One word"))}" value="${esc(CW.word)}" required><button class="btn cw-go" type="submit">${esc(t("Send it"))}</button></div>
      <div class="cw-keys" role="group" aria-label="${esc(t("How many cards"))}">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0, "∞"].map(n => `<button type="button" class="cw-key" data-cw="n" data-v="${n}" aria-pressed="${CW.n === n}" aria-label="${esc(n === "∞" ? t("as many as they like") : String(n))}">${n}</button>`).join("")}</div></form>`;
  if (mv) { const c = st.board[CW.mine], on = c && !c.open && c.at.includes(st.you);
    return `${on ? `<button class="btn cw-go" type="button" data-cw="pick" ${performance.now() < CW.hold ? "disabled" : ""}>${esc(t("Turn over {w}", { w: c.w }))}</button>` : `<p>${esc(t("Tap a card to point at it. Tap it again to let go."))}</p>`}<button class="btn" type="button" data-cw="pass" ${st.picks ? "" : "disabled"}>${esc(t("Stop here"))}</button>`; }
  if (m.team == null) return `<p>${esc(t("You're watching."))}</p>${[0, 1].map(k => `<button class="btn" type="button" data-cw="seat" data-v="${k}" data-role="op">${esc(t("Guess for {s}", { s: cwSide(k) }))}</button>`).join("")}${skip}`;
  return `<p>${esc(gone ? t(role === "spy" ? "{s} has no spymaster at the table right now." : "Nobody is here to guess for {s}.", { s: role === "spy" ? cwSide(st.turn).replace(/^t/, "T") : cwSide(st.turn) }) : other ? t(m.role === "spy" ? "The other side is up. Think of your next clue." : "The other side is up. Talk it over quietly.") : t(m.role === "spy" ? "They're guessing. Keep a straight face." : "Your spymaster is thinking."))}</p>${skip}`;
}
function cwLogHtml(st) {
  return st.log.length ? `<h2>${esc(t("Clues so far"))}</h2><ol>${[...st.log].reverse().map(x => cwSaid(x).replace("<li>", `<li class="k${x.t}"><i class="cw-ico">${CW_ICO[x.t]}</i>`)).join("")}</ol>` : "";
}
// ---------- what just happened: sounds, the clue being typed, the end ----------
function cwEvents(prev, st) {
  if (!prev || prev.game !== "codename") return;
  const mine = cwMe(st), still = cwStill();
  if (st.phase === "play" && (prev.phase !== "play" || prev.round !== st.round)) {
    CW.word = ""; CW.n = 1; play("cn_deal"); CW.run = 0; if (st.phase === "play") { setTimeout(() => { const A = cwAgents(st); if (A) st.board.forEach((_, i) => { new Image().src = cwArt(A.at(i)); }); if (A) new Image().src = cwArt(A.killer); }, 2500); }
    const tb = $("#cw-table"), r = tb?.getBoundingClientRect(); if (r && (r.top < 0 || r.top > 160)) scrollTo({ top: scrollY + r.top - 12, behavior: still ? "auto" : "smooth" });
    play(cwMove(st) ? "cn_go" : "cn_wait", { at: 1.9 }); return;
  }
  const opened = st.board.filter((c, i) => c.open && prev.board[i]?.w === c.w && !prev.board[i].open);
  for (const c of opened) {
    // a run of right cards climbs the scale, whoever's side finds them: you hear how well it's going. The other side's colour falls
    const at = still ? 0 : .3, good = c.k === prev.turn; if (c.k === "x") { CW.run = 0; continue; }
    play(good ? `cn_yes${Math.min(8, CW.run || 0)}` : c.k === "n" ? "cn_no" : "cn_theirs", { at, vol: good && mine.team != null && mine.team !== prev.turn ? .6 : 1 }); CW.run = good ? (CW.run || 0) + 1 : 0;
  }
  const said = st.log.length > prev.log.length ? st.log.slice(prev.log.length) : [];
  if (said.some(x => x.late)) { toast(t("Time's up.")); play("cn_time"); }
  if (st.clue && said.some(x => x.w)) { cwTypeOut($(".cw-slip b"), st.clue.w); if (st.clue.by === mine.name) { CW.word = ""; CW.n = 1; } }
  const marks = s => s.board.reduce((a, c) => a + c.at.filter(id => id !== st.you).length, 0); if (!opened.length && marks(st) > marks(prev)) play("cn_point", { vol: .6, rate: 1.12 });
  if (st.turn !== prev.turn) CW.run = 0;
  if (st.phase === "play" && st.turn !== prev.turn && !cwMove(st) && !said.some(x => x.late)) play("cn_pass", { at: opened.length ? 1 : .1 });
  if (cwMove(st) && !cwMove(prev)) { play("cn_go", { at: opened.length || said.some(x => x.late) ? 1.1 : st.clue && said.some(x => x.w) ? .25 + .075 * [...st.clue.w].length + .9 : .25 }); wvTitle(true); if (st.step === "clue") setTimeout(() => { if (matchMedia("(hover:hover)").matches) $("#cw-word")?.focus({ preventScroll: true }); }, 150); }
  if (st.phase === "over" && prev.phase === "play") {
    const k = st.winner, won = mine.team == null || mine.team === k, team = st.players.filter(p => p.team === k), A = cwAgents(st), last = [...st.log].reverse().find(x => x.picks)?.picks?.at(-1);
    const faces = team.length ? `<div class="cw-crew">${team.map(p => `<span>${impBigAv(p.name)}<b>${esc(p.name)}</b></span>`).join("")}</div>` : `<div class="cw-crew"><span class="cw-ico">${CW_ICO[k]}</span></div>`;
    setTimeout(() => {
      if (WV.st !== st && WV.st?.phase !== "over") return;
      if (st.why === "assassin") impMoment(`<div class="cw-kill">${A?.killer ? `<img src="${esc(cwArt(A.killer, 420))}" alt="">` : ""}</div><h2 class="imp-m-big">${esc(t("The assassin"))}</h2><p class="imp-m-sub">${esc(t("{p} turned over {w}.", { p: last?.by || "?", w: last?.w || "?" }))}</p>`, "cw doom", 3600, () => play("cn_doom"));
      impMoment(`${won ? impConfetti(46) : ""}${faces}<h2 class="imp-m-big">${esc(t("The {n} wins", { n: CW_NAME[k] }))}</h2><p class="imp-m-sub">${esc(t(st.wins[k] === 1 ? "{a} game to {b}" : "{a} games to {b}", { a: st.wins[k], b: st.wins[1 - k] }))}</p>`, `cw end k${k}`, 3600, () => play(won ? "cn_win" : "cn_lose"));
    }, still ? 200 : 1150);
  }
}
// the clue comes in over the wire, letter by letter
function cwTypeOut(el, w) {
  if (!el || cwStill() || document.hidden) { play("cn_clue"); return; }   // a tab in the background would type one letter a second
  const cs = [...w]; el.textContent = ""; el.classList.add("typing"); el.setAttribute("aria-label", w);
  cs.forEach((c, i) => setTimeout(() => { if (!el.isConnected) return; el.textContent += c; play("cn_key"); if (i === cs.length - 1) { el.classList.remove("typing"); play("cn_clue", { at: .1 }); } }, 90 + i * 75));
}
