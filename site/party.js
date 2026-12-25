// ============================================================
// PARTY GAMES (/play): four posters on the wall, and the tables people are sitting at right now
// ============================================================
const GAMES = {
  codename: { name: "Code Name", line: "One word from your spymaster. Find your cards and stay off the assassin.", blurb: "Two sides, 25 cards on the table. Your spymaster says one word and a number, you find the cards it's for, and nobody touches the assassin.", min: 4 },
  imposter: { name: "Imposter", line: "Everybody knows the secret hero but one. Find the one who's faking it.", blurb: "Everyone gets the same secret hero except one. Give one-word clues, then vote out who's faking it.", min: 3 },
  wavelength: { name: "Wavelength", line: "One of you knows the spot. Turn your needle to where you think they mean.", blurb: "One of you sees where the target sits between two ideas and gives a hint. Everyone turns their own needle to match.", min: 2 },
  whose: { name: "Whose game?", line: "A real game of ours, clue by clue. Which of the five played it?", blurb: "A real game from the ledger, one clue at a time. Guess which of the five played it.", min: 1 }
};
const PG_CARD = { a: `<path d="M2.600 7.200l5 4.300L12 3.800l4.400 7.700 5-4.300L19.400 17H4.600zM4.800 18.600h14.400v2.200H4.800z"/>`, b: `<path d="M15.800 2.700a9.600 9.600 0 1 0 5.600 13.600A8 8 0 0 1 15.800 2.700zM19 4.200l.900 2.300 2.300.900-2.300.900L19 10.600l-.900-2.300-2.300-.900 2.300-.900z"/>`, x: `<path d="M11 1.500h2v5.300h4.600v2.300h-3V17L12 22.500 9.400 17V9.100h-3V6.800H11z"/>`, n: `<path d="M6 13.300C6 8.500 8.300 5.400 12 5.400s6 3.100 6 7.900c-3.300 1-8.700 1-12 0zM1.800 14.200c4.500 2.400 15.900 2.400 20.400 0-.200 3-4.800 4.700-10.200 4.700S2 17.200 1.800 14.200z"/>` };
const pgHero = (f, cls = "") => `<img class="pg-h ${cls}" src="${swapped(f) || `__ART__${f}.webp`}" alt="" decoding="async">`, pgStar = (k, f) => pgHero(SITE.games?.art?.[k] || f);
const partyGames = () => { const G = SITE.games || {}, o = [...(G.order || []), ...Object.keys(GAMES)].filter((k, i, l) => l.indexOf(k) === i && !G.off?.includes(k)); return o.map(k => [k, { ...GAMES[k], ...(G.rules?.[k]?.min ? { min: G.rules[k].min } : {}) }]); };
const PG_ART = {
  codename: () => `${pgStar("codename", "Wraith_Gloat")}<span class="pg-fan">${["a", "b", "x", "a", "b"].map((k, i) => `<i class="${k}" style="--i:${i - 2}"><svg viewBox="0 0 24 24">${PG_CARD[k]}</svg></i>`).join("")}</span>`,
  wavelength: () => `${pgStar("wavelength", "Sinclair_Gloat")}<svg class="pg-dial" viewBox="0 0 240 124"><path d="M8 120a112 112 0 0 1 224 0z" fill="#F6EBD2" stroke="#C99B3A" stroke-width="5"/>
      <g transform="rotate(22 120 120)"><path d="M120 120 78.200 23.500a105 105 0 0 1 24-7.200z" fill="#EDB24B"/><path d="M120 120 102.200 16.300a105 105 0 0 1 35.600 0z" fill="#C93A33"/><path d="M120 120 137.800 16.300a105 105 0 0 1 24 7.200z" fill="#EDB24B"/></g>
      ${Array.from({ length: 11 }, (_, i) => `<path d="M120 22v${i % 5 ? 7 : 13}" transform="rotate(${-75 + i * 15} 120 120)" stroke="#3B2C17" stroke-width="2.500"/>`).join("")}<g class="pg-needle"><path d="M116.500 120 120 26l3.500 94z" fill="#17120B"/></g><circle cx="120" cy="120" r="15" fill="#17120B"/><circle cx="120" cy="120" r="6" fill="#C99B3A"/></svg>`,
  imposter: () => `<span class="pg-row">${["Warden_card", "Holliday_card", "Venator_card", "Paige_card"].map(f => pgHero(f, "dark")).join("")}</span>${pgStar("imposter", "Mina_Gloat")}<b class="pg-q" aria-hidden="true">?</b>`,
  whose: () => `${SITE.games?.art?.whose ? pgHero(SITE.games.art.whose) : ""}<span class="pg-pile">${(site?.players || []).map((p, i) => `<i style="--i:${i - 2}">${img(thumb(p.photo, 144, 144), "")}</i>`).join("")}</span><b class="pg-q" aria-hidden="true">?</b>`
};
const PG_WHO = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.500 11a3.700 3.700 0 1 0 0-7.400 3.700 3.700 0 0 0 0 7.400zM1.500 20c0-4.200 2.700-7 7-7s7 2.800 7 7zM16.300 11.200a3.200 3.200 0 1 0-1.900-5.800 5.400 5.400 0 0 1 0 5.200c.600.400 1.200.600 1.900.600zM16.200 13.100c1.300 1.500 2 3.500 2 6.900h4.300c0-4-2-7-6.300-6.900z"/></svg>`;
const pgPlayers = g => g.min === 1 ? t("On your own") : t("{n} or more", { n: word(g.min).replace(/^./, c => c.toUpperCase()) });
async function viewPlay() {
  const mine = token; wvClose(); await Promise.all([siteData().catch(() => {}), SITE.games?.shut ? authReady : 0]); if (mine !== token) return;
  // a game that isn't open yet hangs there in gray; teacup has it in colour, with a note that he's the only one
  const gray = (k, g) => `<article class="pg ${k} shut"><span class="pg-art" aria-hidden="true">${PG_ART[k]()}</span><div class="pg-t"><h2>${esc(t(g.name))}</h2><p>${esc(t("teacup is still working on this one."))}</p><span class="pg-n">${PG_WHO}${esc(pgPlayers(g))}</span>
        <button class="btn pg-go" type="button" disabled>${esc(t("Not open yet"))}</button>${k === "codename" && AUTH.user?.name === "zes" ? `<a class="pg-own" href="/edit">${esc(t("Change the cards"))}</a>` : `<span class="pg-best"></span>`}</div></article>`;
  view.innerHTML = `<div class="head"><div><h1>${esc(t("Party games"))}</h1><p class="lede">${esc(t("For a night on Discord. Everybody opens the same table, and guests are welcome."))}</p></div></div>
    <div class="pg-wall">${partyGames().map(([k, g]) => { if (isShut(k)) return gray(k, g); const solo = k === "whose", href = solo ? "/play/whose" : `/${k}/SQUAD`; return `<article class="pg ${k}"><a class="pg-art" href="${href}" tabindex="-1" aria-hidden="true">${PG_ART[k]()}</a>${SITE.games?.shut?.includes(k) ? `<a class="pg-only" href="/admin/games">${esc(t("Only you can open this"))}</a>` : ""}
      <div class="pg-t"><h2>${esc(t(g.name))}</h2><p>${esc(t(g.line))}</p><span class="pg-n">${PG_WHO}${esc(pgPlayers(g))}</span>
        <a class="btn pg-go" href="${href}" data-pgo="${k}">${esc(t(solo ? "Play" : "Sit down"))}</a>${solo ? `<span class="pg-best">${(() => { const b = Number(store.get(wgBestKey())) || 0; return b ? esc(t("Your best: {n} points", { n: b })) : ""; })()}</span>` : `<button class="pg-own" type="button" data-newtable="${k}">${esc(t("Open another table"))}</button>`}</div></article>`; }).join("")}</div>
    <section class="pg-now" aria-label="${esc(t("Open tables"))}"><h2>${esc(t("At the tables"))}</h2><div id="wv-rooms"></div></section>
    <p class="pg-more">${["teacup", "zes"].includes(AUTH.user?.name) ? `<a class="btn" href="/edit">${esc(t("Change the Code Name cards"))}</a>` : ""}<a class="btn" href="/play/questions">${esc(t("Wavelength questions"))}</a></p>`;
  view.querySelectorAll("[data-newtable]").forEach(b => b.addEventListener("click", () => navigate(`/${b.dataset.newtable}/${wvCode()}`)));
  let was = "";
  const load = async () => {
    const el = $("#wv-rooms"); if (!el) return;
    let rooms = []; try { rooms = ((await (await fetch("/wavelength/rooms", { cache: "no-store" })).json()).rooms || []).map(x => ({ ...x, game: x.game === "words" ? "codename" : x.game || "wavelength" })).filter(x => GAMES[x.game] && !isShut(x.game) && x.players.length); } catch (e) {}
    const now = JSON.stringify(rooms); if (now === was || !el.isConnected) return; was = now;
    el.innerHTML = rooms.length ? `<div class="pg-rooms">${rooms.map(x => `<a class="pg-room ${x.game}" href="/${x.game}/${esc(x.code)}"><span class="pg-felt" style="--n:${Math.max(3, Math.min(8, x.players.length))}" aria-hidden="true">${x.players.slice(0, 8).map((p, i) => `<span style="--i:${i}">${wvAv(p)}</span>`).join("")}</span>
        <span class="pg-rt"><b>${esc(t(GAMES[x.game].name))}</b><span>${esc(and(x.players))}</span><small>${esc([x.code === "SQUAD" ? t("squad table") : t("table {c}", { c: x.code }), x.phase === "lobby" ? t("about to start") : t("round {n}", { n: x.round })].join(", "))}</small></span><em>${esc(t("Join"))}</em></a>`).join("")}</div>`
      : `<p class="pg-none">${esc(t("Nobody is at a table right now. Sit down at one and send the squad the link."))}</p>`;
    // somebody is already there: the poster says so
    for (const k of ["codename", "wavelength", "imposter"]) { const b = view.querySelector(`[data-pgo="${k}"]`), r = rooms.find(x => x.game === k && x.code === "SQUAD"); if (b) { b.textContent = r ? t("Join {n}", { n: r.players.length > 2 ? t("the {n}", { n: word(r.players.length) }) : and(r.players) }) : t("Sit down"); b.closest(".pg").classList.toggle("on", !!r); } }
  };
  load(); const iv = setInterval(() => { if (!$("#wv-rooms")) clearInterval(iv); else if (!document.hidden) load(); }, 8000);
}
