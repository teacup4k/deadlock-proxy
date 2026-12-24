// ============================================================
// Part of app.js (same scope), kept in its own file: ink, the front page, the record book, a match's story,
// a player's file, the gifts, the hats, the snowball rules, the clip viewer and the turning Yearbook.
// ============================================================

// ---- libraries, only on the pages that use them (self-hosted, see site/lib) ----
const LIBS = {};
const lib = (file, ready) => LIBS[file] ||= new Promise((ok, no) => { const s = document.createElement("script"); s.src = `/assets/${BUILD}/${file}`; s.onload = () => ok(ready()); s.onerror = () => { delete LIBS[file]; no(new Error(file)); }; document.head.append(s); });
const roughLib = () => lib("rough.js", () => window.rough);
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const SVGNS = "http://www.w3.org/2000/svg";
// hand-inked marks round or under something: <el data-ink="circle|under|box">. Without the library nothing is missing.
async function inkMarks(root = view) {
  const els = [...root.querySelectorAll("[data-ink]:not([data-inked])")]; if (!els.length) return;
  const R = await roughLib().catch(() => null); if (!R) return;
  for (const el of els) {
    if (!el.isConnected) continue;
    const w = el.offsetWidth, h = el.offsetHeight; if (!w || !h) continue;
    el.dataset.inked = "1";
    const pad = 16, svg = document.createElementNS(SVGNS, "svg"), rc = R.svg(svg), kind = el.dataset.ink, stroke = el.dataset.inkColor || "#A32A26";
    svg.setAttribute("class", "ink-mark"); svg.setAttribute("width", w + pad * 2); svg.setAttribute("height", h + pad * 2); svg.setAttribute("aria-hidden", "true");
    const o = { stroke, strokeWidth: 2.2, roughness: 1.5, bowing: 2, seed: 1 + (w * 7 + h) % 97 };
    if (kind === "circle") svg.append(rc.ellipse(w / 2 + pad, h / 2 + pad, w + 22, h + 12, { ...o, roughness: 1.9 }));
    else if (kind === "under") svg.append(rc.line(pad, h + pad + 1, w + pad, h + pad - 1, { ...o, strokeWidth: 2.6 }));
    else svg.append(rc.rectangle(pad - 5, pad - 4, w + 10, h + 8, o));
    el.append(svg);
  }
}
// numbers that count up once, when they come into view
const countIO = "IntersectionObserver" in window ? new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return; countIO.unobserve(e.target);
  const el = e.target, to = Number(el.dataset.count), t0 = performance.now(), D = 900;
  const step = now => { const f = Math.min(1, (now - t0) / D), v = Math.round(to * (1 - Math.pow(1 - f, 3))); el.textContent = n(v); if (f < 1 && el.isConnected) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}), { threshold: .4 }) : null;
const countUps = (root = view) => { if (countIO && !calm()) root.querySelectorAll("[data-count]:not([data-counted])").forEach(el => { el.dataset.counted = "1"; countIO.observe(el); }); };

// ---- the five players' whole histories, once ----
const DAY0 = 8 * 3600;                                                   // a squad night runs from 8 am to 8 am, Riyadh time
const nightOf = s => Math.floor((s + 10800 - DAY0) / 86400);
const isGame = r => (r.mode === 0 || r.mode === 1) && !r.void;           // matchmade games: no Street Brawl, no custom lobbies
const heroOf = (h, id) => h.heroes[id] || [];
const artOf = (h, r) => { const x = heroOf(h, r.hero); return (r.ns ? x[1] : r.won ? x[2] : x[3]) || x[1]; };
async function squadRows() {
  const d = await siteData(), hs = await Promise.all(d.players.map(p => hxAll(p.name).catch(() => null)));
  return d.players.map((p, i) => hs[i] && ({ p, h: hs[i], rows: hs[i].rows.filter(onRecord).sort((a, b) => a.start - b.start) })).filter(Boolean);
}
const recOf = rows => { const sc = rows.filter(scored), w = sc.filter(r => r.won).length; return [w, sc.length - w]; };
const recTxt = ([w, l]) => L(`${w}–${l}`);
const kdaTxt = r => L(`${r.k}/${r.d}/${r.a}`);
const face = (nm, s = 72) => img(thumb(photoOf(nm), s, s), nm);
const and = a => a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`;
const NUMS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const word = v => NUMS[v] || String(v);
const dayFull = s => new Date(s * 1000).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

// ============================================================
// THE RECORD BOOK (/boards/book): every squad record, who holds it, and how close the others are
// ============================================================
const pc1 = v => `${v.toFixed(1)}%`;
const REC = [
  { key: "k", title: "Most kills", unit: "kills", f: r => r.k, near: (v, top) => (v / top - .7) / .3 },
  { key: "a", title: "Most assists", unit: "assists", f: r => r.a, near: (v, top) => (v / top - .7) / .3 },
  { key: "rating", title: "Best rating", f: r => r.rating, fmt: pc1, near: (v, top) => 1 - (top - v) / 12 },
  { key: "souls", title: "Most souls", unit: "souls", f: r => r.souls, fmt: v => n(v), near: (v, top) => (v / top - .75) / .25 },
  { key: "clean", title: "Most kills and assists without dying", short: "Best deathless game", unit: "kills + assists", f: r => r.d === 0 ? r.k + r.a : null, near: (v, top) => (v / top - .7) / .3 },
  { key: "run", title: "Longest winning run", unit: "wins in a row", run: true },
  { key: "night", title: "Most games in one night", unit: "games", night: true },
  { key: "long", title: "Longest game", f: r => r.dur, fmt: v => mmss(v) },
  { key: "quick", title: "Quickest win", f: r => r.won && !r.ns && r.rating != null && r.dur > 300 ? -r.dur : null, fmt: v => mmss(-v) },
  { key: "d", title: "Most deaths", unit: "deaths", f: r => r.d, shame: true },
  { key: "low", title: "Lowest rating", f: r => r.rating != null && r.dur >= 900 ? -r.rating : null, fmt: v => pc1(-v), shame: true },
  { key: "skid", title: "Longest losing run", unit: "losses in a row", run: false, shame: true }
];
const recFmt = (R, v) => R.fmt ? R.fmt(v) : n(v);
// one player's best at one record: { v, r (the game), at, from?, live? }. The first time counts.
function recBest(R, rows, from = 0) {
  const g = rows.filter(r => isGame(r) && r.start >= from);
  if (R.night) { const m = new Map(); for (const r of g) { const d = nightOf(r.start); m.set(d, [...(m.get(d) || []), r]); } let b = null; for (const a of m.values()) if (!b || a.length > b.length) b = a; return b ? { v: b.length, r: b[0], at: b[0].start, games: b } : null; }
  if ("run" in R) { let cur = [], best = []; const sc = g.filter(scored); for (const r of sc) { if (!!r.won === R.run) { cur.push(r); if (cur.length > best.length) best = cur.slice(); } else cur = []; } return best.length ? { v: best.length, r: best.at(-1), at: best.at(-1).start, from: best[0].start, live: best.at(-1) === sc.at(-1) } : null; }
  let b = null; for (const r of g) { const v = R.f(r); if (v != null && (!b || v > b.v)) b = { v, r, at: r.start }; } return b;
}
const recordBook = P => REC.map(R => ({ R, list: P.map(x => ({ ...recBest(R, x.rows), x })).filter(e => e.v != null).sort((a, b) => b.v - a.v || a.at - b.at) })).filter(e => e.list.length);
function recRuler(R, list) {
  const top = list[0].v, low = list.at(-1).v, span = Math.max(1e-9, top - low), at = v => 7 + 86 * (v - low) / span;
  // from the record down, each face at least one face's width to the left of the last; then back up if that ran off the end
  const xs = []; list.forEach((e, i) => xs.push(Math.min(span < 1e-6 ? 93 : at(e.v), i ? xs[i - 1] - 13 : 93)));
  for (let i = xs.length - 1, lo = 7; i >= 0; i--, lo += 13) xs[i] = Math.max(xs[i], lo);
  const marks = list.map((e, i) => { const x = xs[i]; return `<span class="rb-mark ${e.v === top ? "top" : ""}" style="left:${x.toFixed(1)}%">${face(e.x.p.name, 72)}<b>${L(esc(recFmt(R, e.v)))}</b></span>`; }).join("");
  return `<div class="rb-rule" role="img" aria-label="${esc(list.map(e => `${e.x.p.name} ${recFmt(R, e.v)}`).join(", "))}"><span class="rb-line"></span>${marks}</div>`;
}
async function viewRecordBook(box) {
  const P = await squadRows(); if (!box.isConnected) return;
  const book = recordBook(P), held = {}, now = Date.now() / 1000;
  book.filter(e => !e.R.shame).forEach(e => e.list.filter(x => x.v === e.list[0].v).forEach(x => held[x.x.p.name] = (held[x.x.p.name] || 0) + 1));
  const row = ({ R, list }) => {
    const e = list[0], tied = list.filter(x => x.v === e.v), r = e.r, h = e.x.h, fresh = now - e.at < 14 * 86400;
    const when = "run" in R ? `${almDay(e.from)} – ${almDay(e.at)}${e.live ? `, ${t("still going")}` : ""}` : day(e.at);
    return `<article class="rb-row ${R.shame ? "shame" : ""}">
      <a class="rb-art" href="${matchHref(r.id, e.x.p.name)}" aria-label="${esc(t("Open the game"))}">${img(thumb(R.shame && heroOf(h, r.hero)[3] || (R.shame ? heroOf(h, r.hero)[1] : heroOf(h, r.hero)[2]) || heroOf(h, r.hero)[1], 260), heroOf(h, r.hero)[0] || "")}${fresh ? `<i class="rb-new">${esc(t("New"))}</i>` : ""}</a>
      <div class="rb-main"><h3>${esc(t(R.title))}</h3>
        <p class="rb-num"><span data-ink="circle" ${R.shame ? "" : `data-ink-color="#A8791F"`}><b ${R.fmt ? "" : `data-count="${e.v}"`}>${L(esc(recFmt(R, e.v)))}</b></span>${R.unit ? `<small>${esc(t(R.unit))}</small>` : ""}</p>
        <p class="rb-who">${tied.map(x => `<a href="/p/${slug(x.x.p.name)}">${face(x.x.p.name, 56)}<b>${esc(x.x.p.name)}</b></a>`).join("")}<span>${R.night || "run" in R ? "" : `${esc(heroOf(h, r.hero)[0] || "")} · ${kdaTxt(r)} · `}${esc(when)}</span></p>
        ${tied.length > 1 ? `<p class="rb-tie">${esc(t("{a} got there first, on {d}.", { a: e.x.p.name, d: day(e.at) }))}</p>` : ""}</div>
      ${recRuler(R, list)}</article>`;
  };
  box.innerHTML = `<div class="rb-held">${P.slice().sort((a, b) => (held[b.p.name] || 0) - (held[a.p.name] || 0)).map(x => `<a href="/p/${slug(x.p.name)}">${face(x.p.name, 88)}<b>${held[x.p.name] || 0}</b><span>${esc(x.p.name)}</span></a>`).join("")}</div>
    <div class="rb-list">${book.filter(e => !e.R.shame).map(row).join("")}</div>
    <h2 class="rb-h">${esc(t("The other page"))}</h2><p class="lede" style="margin-bottom:16px">${esc(t("Records nobody wants back."))}</p>
    <div class="rb-list">${book.filter(e => e.R.shame).map(row).join("")}</div>
    <p class="muted" style="margin-top:18px">${esc(t("Every ranked and unranked game on record. Faces sit at each player's own best, the record holder furthest right. Lowest rating counts games of 15 minutes or more."))}</p>`;
  inkMarks(box); countUps(box);
}
// what's in danger: the last two weeks' best tries against each record, and runs still going
function recordChases(P) {
  const from = Date.now() / 1000 - 14 * 86400, out = [];
  for (const { R, list } of recordBook(P)) {
    const top = list[0]; if (R.shame) continue;
    if (top.at >= from) { out.push({ R, top, e: top, isNew: true, s: 1.1 + (top.at - from) / 1e8 }); continue; }
    if (R.key === "run") { for (const x of P) { const g = x.rows.filter(r => isGame(r) && scored(r)); let c = 0; for (let i = g.length - 1; i >= 0 && g[i].won; i--) c++; if (c >= 3) out.push({ R, top, e: { v: c, x, r: g.at(-1), at: g.at(-1).start }, live: true, s: c / top.v + .15 }); } continue; }
    if (!R.near) continue;
    const best = P.map(x => ({ ...recBest(R, x.rows, from), x })).filter(e => e.v != null).sort((a, b) => b.v - a.v || a.at - b.at)[0];
    if (best) out.push({ R, top, e: best, s: R.near(best.v, top.v) });
  }
  const seen = new Set(), who = {};
  return out.filter(c => c.s > .15).sort((a, b) => b.s - a.s).filter(c => !seen.has(c.R.key) && (who[c.e.x.p.name] || 0) < 2 && (seen.add(c.R.key), who[c.e.x.p.name] = (who[c.e.x.p.name] || 0) + 1, true)).slice(0, 3);
}
function chaseCard(c) {
  const { R, top, e } = c, nm = e.x.p.name, hold = top.x.p.name, h = e.x.h, left = R.fmt ? null : top.v - e.v;
  const big = c.isNew ? recFmt(R, e.v) : c.live ? t("{n} to go", { n: top.v - e.v + 1 }) : left === 0 || Math.abs(top.v - e.v) < .05 ? t("Matched") : R.key === "rating" ? t("{n} points off", { n: (top.v - e.v).toFixed(1) }) : t("{n} short", { n: n(left ?? top.v - e.v) });
  const line = c.isNew ? t("{name} set it on {d}.", { name: nm, d: almDay(e.at) }) : c.live ? t(nm === hold ? "{name} has won {n} in a row. The record is their own: {m}." : "{name} has won {n} in a row. The record is {m}, by {h}.", { name: nm, n: e.v, m: top.v, h: hold })
    : t(nm === hold ? (Math.abs(top.v - e.v) < .05 ? "{name} did it again on {d}." : "{name} reached {n} on {d}, chasing their own {m}.") : "{name} reached {n} on {d}. {h} holds it with {m}.", { name: nm, n: recFmt(R, e.v), d: almDay(e.at), h: hold, m: recFmt(R, top.v) });
  return `<a class="ch-card ${c.isNew ? "new" : ""}" href="${matchHref(e.r.id, nm)}"><span class="ch-art">${img(thumb(heroOf(h, e.r.hero)[2] || heroOf(h, e.r.hero)[1], 200), heroOf(h, e.r.hero)[0] || "")}</span>
    <span class="ch-txt"><small>${esc(t(R.short || R.title))}</small><b>${L(esc(big))}</b><i>${esc(line)}</i>
    <span class="ch-bar"><span style="width:${c.isNew ? 100 : Math.max(6, Math.min(100, 100 * (R.fmt && R.key !== "souls" ? 1 - (top.v - e.v) / 30 : e.v / top.v))).toFixed(0)}%"></span></span></span></a>`;
}

// ============================================================
// THE FRONT PAGE (home): the headline, last night game by game, who's hot and who's cold
// ============================================================
function heatOf(x) {
  const g = x.rows.filter(r => isGame(r) && scored(r)).slice(-10); if (g.length < 5) return null;
  let c = 0; for (let i = g.length - 1; i >= 0 && !!g[i].won === !!g.at(-1).won; i--) c++;
  const all = x.rows.filter(r => isGame(r) && scored(r)); if (c === 10) { c = 0; for (let i = all.length - 1; i >= 0 && !!all[i].won === !!all.at(-1).won; i--) c++; }
  const w = g.filter(r => r.won).length, up = !!g.at(-1).won;
  if (c >= 3) return { hot: up, txt: t(up ? "{n} wins in a row" : "{n} losses in a row", { n: c }), sm: `${up ? "W" : "L"}${c}` };
  if (w >= 7) return { hot: true, txt: t("Won {w} of the last 10", { w }), sm: `${w}/10` };
  if (w <= 3 && g.length === 10) return { hot: false, txt: t("Won {w} of the last 10", { w }), sm: `${w}/10` };
  return null;
}
const FROST = `<svg class="frost" viewBox="0 0 300 400" preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke="#fff" stroke-linecap="round">${(() => { const out = []; let s = 7; const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const fern = (x, y, a, len, d) => { const x2 = x + Math.cos(a) * len, y2 = y + Math.sin(a) * len; out.push(`<path d="M${x.toFixed(0)} ${y.toFixed(0)}L${x2.toFixed(0)} ${y2.toFixed(0)}" stroke-width="${(d * .7 + .4).toFixed(1)}" opacity="${(.35 + d * .16).toFixed(2)}"/>`); if (d <= 0) return; for (let i = 1; i <= 4; i++) { const f = i / 4.6; for (const q of [-1, 1]) fern(x + (x2 - x) * f, y + (y2 - y) * f, a + q * (.75 + R() * .25), len * (.44 - i * .055) * (.8 + R() * .4), d - 1); } };
  for (const [x, y, a] of [[0, 0, .75], [300, 0, 2.4], [0, 400, -.8], [300, 400, -2.35], [0, 210, .1], [300, 170, 3.1]]) for (const k of [-.42, .02, .45]) fern(x, y, a + k, 62 + R() * 58, 2); return out.join(""); })()}</g></svg>`;
function paintHeat(P) {
  for (const x of P) {
    const el = view.querySelector(`.op[data-who="${CSS.escape(x.p.name)}"] .frame-in`), q = heatOf(x); if (!el || el.querySelector(".heat")) continue;
    if (!q) continue;
    el.classList.add(q.hot ? "hot" : "cold");
    el.insertAdjacentHTML("beforeend", `${q.hot ? `<span class="embers" aria-hidden="true">${Array.from({ length: 9 }, (_, i) => `<i style="--x:${8 + (i * 37) % 86}%;--d:-${(i * .71) % 4}s;--t:${3 + (i % 4) * .6}s"></i>`).join("")}</span>` : FROST}<span class="heat ${q.hot ? "h" : "c"}"><span class="lg">${esc(q.txt)}</span><span class="sm">${esc(q.sm)}</span></span>`);
  }
}
// everything the last night gave us, as stories with a weight: the heaviest one is the headline
function nightNews(P, mc, mem) {
  const all = P.flatMap(x => x.rows.map(r => ({ ...r, x }))); if (!all.length) return null;
  const last = Math.max(...all.map(r => nightOf(r.start))), today = nightOf(Date.now() / 1000), from = (last * 86400) - 10800 + DAY0;
  // Street Brawl is played for laughs: mentioned, but not in the score (the same as in streaks and records)
  const played = all.filter(r => nightOf(r.start) === last), rows = played.some(isGame) ? played.filter(isGame) : played, brawls = rows === played ? 0 : new Set(played.filter(r => !isGame(r)).map(r => r.id)).size, so = last === today, by = new Map(); for (const r of rows) by.set(r.id, [...(by.get(r.id) || []), r]);
  const games = [...by.values()].sort((a, b) => a[0].start - b[0].start), one = games.map(a => a.find(r => !r.ns) || a[0]), split = a => new Set(a.filter(scored).map(r => !!r.won)).size > 1;
  const [w, l] = recOf(one.filter((r, i) => !split(games[i]))), S = [], T = (s, kind, head, sub, r, nm) => S.push({ s, kind, head, sub, r, nm });
  const label = last === today ? t("Today so far") : last === today - 1 ? t("Last night") : new Date((last * 86400 + 43200) * 1000).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  for (const { R, list } of recordBook(P)) { const e = list[0]; if (nightOf(e.at) !== last || e.at < from || (R.night && e.v < 8)) continue;
    const v = recFmt(R, e.v), nm = e.x.p.name; T(R.shame ? 72 : 120, "record", t(R.shame ? "{name} sets a record nobody wanted" : "{name} breaks a squad record", { name: nm }), `${t(R.title)}: ${v}${R.unit ? ` ${t(R.unit)}` : ""}${list[1] ? `. ${t("Next best is {n}, by {b}", { n: recFmt(R, list[1].v), b: list[1].x.p.name })}` : ""}.`, { ...e.r, x: e.x }, nm); }
  for (const x of P) {
    const g = x.rows.filter(r => isGame(r) && scored(r)), tail = g.at(-1); if (!tail || nightOf(tail.start) !== last) continue;
    let c = 0; for (let i = g.length - 1; i >= 0 && !!g[i].won === !!tail.won; i--) c++;
    const mine = rows.filter(r => r.x === x && isGame(r)), [a, b] = recOf(mine);
    if (tail.won && c >= 3) T(52 + c * 6, "run", t("{name} makes it {n} in a row", { name: x.p.name, n: word(c) }), t(b ? "{r} on the night, the last win as {h}." : "The last one as {h}.", { r: `${a}–${b}`, h: heroOf(x.h, tail.hero)[0] || "?" }), { ...tail, x }, x.p.name);
    if (!tail.won && c >= 3) T(44 + c * 5, "skid", t("{name} can't buy a win", { name: x.p.name }), t("{n} losses in a row, the latest as {h}.", { n: c, h: heroOf(x.h, tail.hero)[0] || "?" }), { ...tail, x }, x.p.name);
    if (a >= 4 && b === 0) T(80, "sweep", t(so ? "A perfect day so far for {name}" : "A perfect night for {name}", { name: x.p.name }), t("{n} games, {n} wins.", { n: a }), { ...mine.at(-1), x }, x.p.name);
  }
  const rated = rows.filter(r => isGame(r) && r.rating != null).sort((a, b) => b.rating - a.rating), hero = r => heroOf(r.x.h, r.hero)[0] || "?";
  if (rated.length) { const r = rated[0]; T(r.rating >= 85 ? 55 + (r.rating - 85) * 2.4 : 30, "best", r.rating >= 85 ? t("{name} takes the lobby apart as {h}", { name: r.x.p.name, h: hero(r) }) : t(so ? "{name} has the best game so far" : "{name} has the best game of the night", { name: r.x.p.name }), t("{k}, rated {p}{x}.", { k: `${r.k}/${r.d}/${r.a}`, p: pc1(r.rating), x: r.won ? "" : r.ns ? "" : t(", and still lost") }), r, r.x.p.name); }
  if (rated.length > 3) { const r = rated.at(-1); T(26 + Math.max(0, 25 - r.rating), "rough", t("{name} would like a word with {h}", { name: r.x.p.name, h: hero(r) }), t("{k}, rated {p}.", { k: `${r.k}/${r.d}/${r.a}`, p: pc1(r.rating) }), r, r.x.p.name); }
  if (w >= 3 && !l) T(78, "clean", t("A clean sheet: {n} games, {n} wins", { n: w }), t("Nobody lost anything all night."), { ...one.at(-1), x: rows.find(r => r.id === one.at(-1).id).x });
  if (l >= 3 && !w) T(70, "clean", t("A night to forget: {n} games, {n} losses", { n: l }), t("Tomorrow, then."), { ...one.at(-1), x: rows.find(r => r.id === one.at(-1).id).x });
  const five = games.find(a => a.length === 5); if (five) T(66, "five", t("All five of us in one lobby"), t(five[0].ns ? "The game wasn't scored." : split(five) ? "Some of us on the wrong side." : five[0].won ? "And we won it." : "It didn't help."), five[0]);
  const med = (mc?.badges || []).flatMap(b => Object.entries(b.players || {}).filter(([, v]) => v.first_time >= from).map(([nm, v]) => ({ b, nm, at: v.first_time }))).sort((a, b) => TIERS_BY(b.b.tier) - TIERS_BY(a.b.tier));
  if (med.length) { const e = med[0], rare = { legendary: 95, rare: 46, uncommon: 30, common: 22 }[e.b.tier] || 20; S.push({ s: rare, kind: "medal", head: t("{name} earns {m}", { name: e.nm, m: medalName(e.b.id, e.b.name) }), sub: med.length > 1 ? t("{t} medal, and {n} more handed out.", { t: t(TIER_NAME[e.b.tier] || e.b.tier), n: word(med.length - 1) }) : t("{t} medal: {how}.", { t: t(TIER_NAME[e.b.tier] || e.b.tier), how: medalHow(e.b.id, e.b.how) }), nm: e.nm, medal: e.b }); }
  const posts = (mem?.posts || []).filter(p => p.at >= from).sort((a, b) => b.at - a.at), cover = posts.find(p => p.kind !== "video" || (p.poster_size || 0) > 8000) || posts[0];
  if (cover) S.push({ s: 34, kind: "clip", head: cover.title || t("A new memory"), sub: posts.length > 1 ? t("New from {name}, with {n} more in Memories.", { name: cover.by || "?", n: word(posts.length - 1) }) : t("New in Memories, from {name}.", { name: cover.by || "?" }), clip: cover });
  if (games.length > 1) T(18, "count", t("{n} games on the books", { n: games.length }), t("{w} won, {l} lost.", { w, l }), rows.at(-1));
  S.sort((a, b) => b.s - a.s);
  // the briefs under the headline: no kind twice, nobody more than twice
  const used = {}, kinds = new Set(), pick = S.filter(e => { if (kinds.has(e.kind) || (e.nm && (used[e.nm] || 0) >= 2)) return false; kinds.add(e.kind); if (e.nm) used[e.nm] = (used[e.nm] || 0) + 1; return true; });
  return { label, games, split, w, l, lead: pick[0], briefs: pick.slice(1, 7), rows, brawls };
}
const FP = { head: "", sub: "" };   // the last headline, so a refresh in the background doesn't blank it
async function homeFront(d) {
  const [P, mc, mem] = await Promise.all([squadRows(), api("type=medal_case", 60000).catch(() => null), api("type=memories", 60000).catch(() => null), itemLib().catch(() => null)]);
  const box = $("#front"); if (!box?.isConnected || !P.length) return;
  paintHeat(P);
  const N = nightNews(P, mc, mem); if (!N) { box.remove(); return; }
  const H = $("#fp-head"), mine = N.rows.filter(r => r.x.p.name === me()), lead = N.lead;
  if (H) { H.textContent = `${lead.head}.`; H.classList.remove("wait"); FP.head = H.textContent; $("#fp-sub").textContent = FP.sub = `${lead.sub} ${t(N.label === t("Last night") ? "The squad went {r} last night." : N.label === t("Today so far") ? "The squad is {r} today." : "The squad went {r} on {d}.", { r: `${N.w}–${N.l}`, d: N.label })}`; }
  const pic = e => e.medal ? `<span class="fp-stamp">${medalArt(e.medal.tier, "have", "", e.medal.cat, e.medal.id)}</span>` : e.clip ? `<img class="ready clip" src="${esc(memCoverSrc(e.clip))}" alt="" loading="lazy">` : e.r ? img(thumb(artOf(e.r.x.h, e.r), 420), heroOf(e.r.x.h, e.r.hero)[0] || "") : "";
  const href = e => e.medal ? `/medals/${e.medal.tier}` : e.clip ? "/memories" : matchHref(e.r.id, e.r.x.p.name);
  const art = $("#fp-art"), go = $("#fp-go"); if (art) { art.innerHTML = pic(lead); art.href = go.href = href(lead); go.hidden = false; go.textContent = t(lead.medal ? "See the medal" : lead.clip ? "Watch it" : "Open the game"); }
  box.innerHTML = `<div class="fp-night"><h2>${esc(N.label)}</h2><p class="fp-score"><b class="w">${N.w}</b><i>–</i><b class="l">${N.l}</b></p>
      <ol class="fp-games">${N.games.map(a => { const r = a.slice().sort((x, y) => (y.rating ?? -1) - (x.rating ?? -1))[0], cls = N.split(a) ? "split" : resOf(a.find(scored) || a[0]);
        return `<li><a class="${cls}" href="${matchHref(r.id, r.x.p.name)}" ${tip(`<b>${esc(N.split(a) ? t("Squad against squad") : resTxt(a.find(scored) || a[0]))}</b> · ${esc(clockOf(r.start))}<br>${a.map(x => `${esc(x.x.p.name)}: ${esc(heroOf(x.x.h, x.hero)[0] || "?")} ${x.k}/${x.d}/${x.a}`).join("<br>")}`)} aria-label="${esc(`${N.split(a) ? t("Split") : resTxt(a[0])}, ${and(a.map(x => x.x.p.name))}`)}"><span class="fp-hero">${img(thumb(artOf(r.x.h, r), 110, 130), "")}</span><span class="fp-faces">${a.map(x => face(x.x.p.name, 40)).join("")}</span></a></li>`; }).join("")}</ol>
      ${N.brawls ? `<p class="fp-more">${esc(t(N.brawls === 1 ? "And a Street Brawl, which doesn't count towards the score." : "And {n} Street Brawls, which don't count towards the score.", { n: N.brawls }))}</p>` : ""}
      ${mine.length ? `<p class="fp-you">${face(me(), 56)}<span>${esc(t("You went"))} <b>${recTxt(recOf(mine))}</b>${(() => { const rp = mine.reduce((s, r) => s + (r.mode === 1 ? r.rp || 0 : 0), 0); return rp ? ` ${esc(t("and"))} <b class="${rp > 0 ? "up" : "down"}">${signed(rp)}</b> ${esc(t("rank points"))}` : ""; })()}</span></p>` : ""}</div>
    <div class="fp-briefs">${N.briefs.map(e => `<a class="fp-brief k-${e.kind}" href="${href(e)}"><span class="fp-pic">${pic(e)}</span><span class="fp-t"><b>${esc(e.head)}</b><i>${esc(e.sub)}</i></span></a>`).join("")}</div>`;
  wireTips(box);
  const ch = $("#chase"), cs = recordChases(P);
  if (ch) { if (cs.length) { ch.hidden = false; ch.innerHTML = `<div class="head" style="margin-bottom:14px"><div><h2 style="margin:0">${esc(t("Records to beat"))}</h2></div><a class="btn" href="/boards/book">${esc(t("Open the record book"))}</a></div><div class="ch-row">${cs.map(chaseCard).join("")}</div>`; } else ch.remove(); }
}
const clockOf = s => new Date(s * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

// ============================================================
// A MATCH'S STORY: headline, the soul lead in ink, and the moments that decided it
// ============================================================
function mxTale(m) {
  const W = m.winning_team, pts = m.soul_lead || [], T = m.secs || pts.at(-1)?.t || 1, sq = m.players.filter(p => p.squad); if (W == null || pts.length < 3) return null;
  const w = p => W === 0 ? p.lead : -p.lead, team = i => m.teams[i]?.name || "", sides = new Set(sq.map(p => p.team)), S = sides.size === 1 ? [...sides][0] : null, won = S === W;
  const beats = [], B = (at, kind, head, text, extra = {}) => beats.push({ t: at, kind, head, text, ...extra });
  const late = pts.filter(p => p.t >= 300), min = late.reduce((a, b) => w(b) < w(a) ? b : a, late[0] || pts[0]), max = late.reduce((a, b) => w(b) > w(a) ? b : a, late[0] || pts[0]);
  // first blood
  const kills = m.players.flatMap(p => (p.kills_at || []).map(([s, h]) => ({ p, s, v: m.players.find(q => q.hero_id === h && q.team !== p.team) }))).sort((a, b) => a.s - b.s), fb = kills[0];
  if (fb) B(fb.s, "blood", t("First blood"), t("{a} gets {b}.", { a: `${pname(fb.p)} (${fb.p.hero})`, b: fb.v ? (fb.v.squad ? `${fb.v.name} (${fb.v.hero})` : fb.v.hero) : "?" }), { p: fb.p });
  // lanes at ten minutes
  if (m.lanes?.length) { const c = [0, 0]; m.lanes.forEach(l => { if (!l.draw && l.team != null) c[l.team]++; }); const mine = sq.map(p => ({ p, l: m.lanes.find(l => l.lane === p.lane_name) })).filter(x => x.l && !x.l.draw), a = c[0] === c[1] ? null : c[0] > c[1] ? 0 : 1;
    const own = [...new Set(mine.map(x => x.l))].flatMap(l => [0, 1].map(tm => [l, tm, mine.filter(x => x.l === l && x.p.team === tm).map(x => x.p.name)])).filter(x => x[2].length).map(([l, tm, who]) => t(l.team === tm ? "{n} won {lane}" : "{n} lost {lane}", { n: and(who), lane: l.lane })), even = m.lanes.length - c[0] - c[1];
    if (T > 600) B(600, "lanes", t("Lanes at ten minutes"), `${a == null ? t(c[0] ? "Split {a}–{b}." : "All even.", { a: c[0], b: c[1] }) : t(c[1 - a] === 0 && !even ? "{team} took all {n}." : "{team} took {n} of {m}.", { team: team(a), n: word(c[a]), m: word(m.lanes.length) })}${own.length ? ` ${own.join(", ")}.` : ""}`); }
  // the turning point: the last time the winners were behind, or else their biggest leap
  let cross = -1; pts.forEach((p, i) => { if (w(p) <= 0) cross = i; });
  const boss = (a, b) => (m.events || []).find(e => e.team === W && e.t > a && e.from < b && e.kind === "midboss"), next = pts[cross + 1];
  let turn = null;
  if (cross >= 0 && next && pts[cross].t >= 540 && w(min) <= -1500) { turn = next; B(next.t, "turn", t("The turning point"), t("{team} had been {x} souls behind at {at}. Between {a} and {b} they take the lead{boss} and never give it back.", { team: team(W), x: k(-w(min)), at: mmss(min.t), a: mmss(pts[cross].t), b: mmss(next.t), boss: boss(pts[cross].t, next.t) ? t(", with the Mid-Boss,") : "" })); }
  else { let bi = 1; for (let i = 1; i < pts.length; i++) if (pts[i].t >= 540 && (pts[bi].t < 540 || w(pts[i]) - w(pts[i - 1]) > w(pts[bi]) - w(pts[bi - 1]))) bi = i; const a = pts[bi - 1], b = pts[bi], gain = w(b) - w(a); if (gain > 1500) { turn = b; B(b.t, "turn", t("The game breaks open"), t("{team} gains {x} souls on them between {a} and {b}{boss}.", { team: team(W), x: k(gain), a: mmss(a.t), b: mmss(b.t), boss: boss(a.t, b.t) ? t(", Mid-Boss included") : "" })); } }
  // the squad's best and worst minutes
  const burst = (list, win) => { let best = null; for (let i = 0; i < list.length; i++) { let j = i; while (j + 1 < list.length && list[j + 1][0] - list[i][0] <= win) j++; const c = j - i + 1, span = list[j][0] - list[i][0]; if (!best || c > best.c || (c === best.c && span < best.span)) best = { c, span, at: list[i][0], end: list[j][0], who: list.slice(i, j + 1).map(x => m.players.find(q => q.hero_id === x[1])?.hero || "?") }; } return best; };
  const hi = sq.map(p => ({ p, b: burst(p.kills_at || [], 25) })).filter(x => x.b?.c >= 2).sort((a, b) => b.b.c - a.b.c || a.b.span - b.b.span)[0];
  if (hi) B(hi.b.at, "best", t("{name}'s best moment", { name: hi.p.name }), t(hi.b.span ? "{n} kills in {s} seconds: {who}." : "{n} kills in the same second: {who}.", { n: word(hi.b.c).replace(/^./, c => c.toUpperCase()), s: hi.b.span, who: and(hi.b.who) }), { p: hi.p });
  const lo = sq.map(p => ({ p, b: burst(p.deaths_at || [], 240) })).filter(x => x.b?.c >= 3).sort((a, b) => b.b.c - a.b.c || a.b.span - b.b.span)[0], nem = sq.filter(p => p.nemesis?.count >= 4).sort((a, b) => b.nemesis.count - a.nemesis.count)[0];
  if (lo) B(lo.b.at, "worst", t("{name}'s worst stretch", { name: lo.p.name }), t("{n} deaths in {s}.", { n: word(lo.b.c).replace(/^./, c => c.toUpperCase()), s: mmss(lo.b.span) }) + (nem === lo.p ? ` ${t("{h} got them {n} times over the game.", { h: nem.nemesis.hero, n: nem.nemesis.count })}` : ""), { p: lo.p });
  const mvp = m.players.find(p => p.mvp), star = sq.filter(p => p.rating != null).sort((a, b) => b.rating - a.rating)[0];
  B(T, "end", t("It ends at {at}", { at: mmss(T) }), `${t("{team} wins, {a} kills to {b}.", { team: team(W), a: m.teams[W].kills, b: m.teams[1 - W].kills })}${mvp ? ` ${t("{name} is the MVP.", { name: mvp.squad ? mvp.name : `${mvp.hero} (${pname(mvp)})` })}` : ""}`, { p: mvp?.squad ? mvp : null });
  beats.sort((a, b) => a.t - b.t || (a.kind === "end") - (b.kind === "end"));
  const end = w(pts.at(-1)), behind = -w(min), ahead = w(max), close = late.every(p => Math.abs(p.lead) < 6000);
  const head = S == null ? t("The squad on both sides") : won ? (behind >= 4000 ? t("{x} souls down, and still won it", { x: k(behind) }) : close ? t("A coin flip to the last minute, and it landed right") : behind <= 500 && end > 20000 ? t("Never in doubt") : T >= 2700 ? t("{n} minutes, and worth every one", { n: Math.floor(T / 60) }) : end > 30000 ? t("Won by a mile") : t("A win, and a tidy one"))
    : behind >= 4000 ? t("{x} souls up, and it still slipped away", { x: k(behind) }) : close ? t("A coin flip to the last minute, and it landed wrong") : behind <= 500 && end > 20000 ? t("Never in it") : T >= 2700 ? t("{n} minutes for nothing", { n: Math.floor(T / 60) }) : t("One that got away");
  return { head, beats, turn, sub: star ? t("{team} beat {other} {a}–{b} in {d}. {name} led the squad with {kda} as {h}, rated {p}.", { team: team(W), other: team(1 - W), a: m.teams[W].kills, b: m.teams[1 - W].kills, d: m.duration, name: star.name, kda: `${star.k}/${star.d}/${star.a}`, h: star.hero, p: pc1(star.rating) }) : "" };
}
function mxTaleHtml(m) {
  const S = mxTale(m); if (!S) return `<h2 class="mx-h2">${esc(t("How the game went"))}</h2>${mxLead(m, [])}`;
  return `<section class="tale"><h2 class="tale-h">${esc(S.head)}</h2><p class="tale-sub">${esc(S.sub)}</p>${mxLead(m, S.beats, S.turn)}
    <ol class="tale-beats">${S.beats.map((b, i) => `<li class="b-${b.kind}"><span class="tb-n">${i + 1}</span>${b.p ? `<span class="tb-pic">${img(thumb(b.kind === "worst" ? (b.p.hero_crit || b.p.hero_image) : b.p.hero_image, 110, 130), b.p.hero || "")}</span>` : ""}<div><h3>${esc(b.head)}${b.kind === "end" ? "" : ` <small>${esc(mmss(b.t))}</small>`}</h3><p>${esc(b.text)}</p></div></li>`).join("")}</ol></section>`;
}
// the lead chart again, drawn by hand once the pen has loaded
async function inkLead(m, turn) {
  const box = $(".mx-chart"), svg = box?.querySelector("svg"), pts = m.soul_lead || []; if (!svg || pts.length < 3) return;
  const R = await roughLib().catch(() => null); if (!R || !box.isConnected) return;
  const draw = () => {
    const W = box.clientWidth, H = box.clientHeight; if (!W || !H) return;
    const T = m.secs || pts.at(-1).t, max = Math.max(2000, ...pts.map(p => Math.abs(p.lead))), mid = H / 2, x = s => s / T * W, y = v => mid - v / max * (mid - 14);
    // where the line crosses zero, so each side's shading stops exactly there
    const P = []; pts.forEach((p, i) => { const q = pts[i - 1]; if (q && q.lead * p.lead < 0) P.push({ t: q.t + (p.t - q.t) * Math.abs(q.lead) / (Math.abs(q.lead) + Math.abs(p.lead)), lead: 0 }); P.push(p); });
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.innerHTML = ""; const rc = R.svg(svg);
    for (const tm of [0, 1]) { let seg = []; const flush = () => { if (seg.length > 1) svg.append(rc.polygon([[x(seg[0].t), mid], ...seg.map(p => [x(p.t), y(p.lead)]), [x(seg.at(-1).t), mid]], { stroke: "none", fill: TEAM_COLOR[tm], fillStyle: "hachure", hachureAngle: tm ? 41 : -41, hachureGap: 7, fillWeight: 1.7, roughness: 1.3, seed: 5 + tm })); seg = []; };
      for (const p of P) { if (tm === 0 ? p.lead >= 0 : p.lead <= 0) seg.push(p); else flush(); } flush(); }
    svg.append(rc.line(0, mid, W, mid, { stroke: "#8D7B5D", strokeWidth: 1.2, roughness: .8, seed: 3 }));
    svg.append(rc.linearPath(pts.map(p => [x(p.t), y(p.lead)]), { stroke: "#1C140D", strokeWidth: 2.6, roughness: 1.1, bowing: .6, seed: 11 }));
    if (turn) svg.append(rc.ellipse(x(turn.t), y(turn.lead), 46, 40, { stroke: "#A32A26", strokeWidth: 2.4, roughness: 1.8, seed: 8 }));
  };
  draw(); let rt; new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => box.isConnected && draw(), 160); }).observe(box);
}

// ============================================================
// A PLAYER'S FILE (/p/<name>): signature hero, form, best game ever, and who they win and lose with
// ============================================================
async function tabFile(box, p) {
  const P = await squadRows(); if (!box.isConnected || box.dataset.tab !== "file") return;
  const X = P.find(x => x.p.id === p.id); if (!X) { box.innerHTML = `<div class="note">${esc(t("No games on record yet."))}</div>`; return; }
  const g = X.rows.filter(isGame), h = X.h, now = Date.now() / 1000; if (!g.length) { box.innerHTML = `<div class="note">${esc(t("No ranked or unranked games on record yet."))}</div>`; return; }
  // signature hero: most played over the last 90 days, or of all time when they've been away
  const recent = g.filter(r => r.start > now - 90 * 86400), pool = recent.length >= 10 ? recent : g, cnt = {}; for (const r of pool) (cnt[r.hero] ||= []).push(r);
  const sig = Object.entries(cnt).sort((a, b) => b[1].length - a[1].length)[0], sid = Number(sig[0]), sAll = g.filter(r => r.hero === sid), sr = recOf(sAll), sBest = sAll.filter(r => r.rating != null).sort((a, b) => b.rating - a.rating || a.start - b.start)[0], sh = heroOf(h, sid);
  // form: the last 30 rated games
  const rated = g.filter(r => r.rating != null), form = rated.slice(-30), prev = rated.slice(-60, -30), avg = a => a.reduce((s, r) => s + r.rating, 0) / Math.max(1, a.length), dlt = prev.length >= 15 ? avg(form) - avg(prev) : null, fr = recOf(form);
  const best = rated.slice().sort((a, b) => b.rating - a.rating || a.start - b.start)[0];
  // the other four: together (win rate) and side by side in the same game (whose rating was higher)
  const mates = P.filter(x => x !== X).map(x => { const m = new Map(x.rows.filter(isGame).map(r => [r.id, r])); let a = 0, b = 0, up = 0, dn = 0; for (const r of g) { const o = m.get(r.id); if (!o || !!o.won !== !!r.won) continue; if (scored(r)) r.won ? a++ : b++; if (r.rating != null && o.rating != null) r.rating > o.rating ? up++ : o.rating > r.rating ? dn++ : 0; } return { nm: x.p.name, a, b, up, dn, n: a + b, wr: (a + b) ? a / (a + b) : 0 }; }).filter(m => m.n >= 10);
  const by = mates.slice().sort((a, b) => b.wr - a.wr), luck = by[0], jinx = by.length > 1 ? by.at(-1) : null, rival = mates.filter(m => m.up + m.dn >= 15).sort((a, b) => Math.abs(a.up / (a.up + a.dn) - .5) - Math.abs(b.up / (b.up + b.dn) - .5))[0];
  const held = recordBook(P).filter(e => e.list.some(x => x.x === X && x.v === e.list[0].v));
  const fmtR = ([w, l]) => `${w}–${l}`;
  box.innerHTML = `<div class="df">
    <a class="df-sig" href="/p/${slug(p.name)}/heroes"><span class="df-art">${img(thumb(sh[2] || sh[1], 640), sh[0] || "")}</span><span class="df-sigt"><small>${esc(t(recent.length >= 10 ? "Signature hero, last 90 days" : "Signature hero"))}</small><b>${esc(sh[0] || "?")}</b>
      <span class="df-nums"><span><b data-count="${sAll.length}">${n(sAll.length)}</b>${esc(t("games"))}</span><span><b>${almPct(sr[0] / Math.max(1, sr[0] + sr[1]))}</b>${esc(t("won"))}</span>${sBest ? `<span><b>${pc1(sBest.rating)}</b>${esc(t("best"))}</span>` : ""}</span></span></a>
    <section class="df-card df-best"><h3>${esc(t("Best game ever"))}</h3>${best ? `<a href="${matchHref(best.id, p.name)}"><span class="df-bart">${img(thumb(artOf(h, best), 320), heroOf(h, best.hero)[0] || "")}</span><span class="df-bt"><b data-ink="circle" data-ink-color="#A8791F">${pc1(best.rating)}</b><span>${esc(heroOf(h, best.hero)[0] || "")} · ${kdaTxt(best)}</span><i>${esc(day(best.start))}${best.won ? "" : best.ns ? "" : ` · ${esc(t("and lost"))}`}</i></span></a>` : `<p class="muted">${esc(t("No rated games yet."))}</p>`}</section>
    <section class="df-card df-form"><div class="df-fh"><h3>${esc(t("Form"))}</h3><p>${form.length ? `${esc(t("Last {n}:", { n: form.length }))} <b>${fmtR(fr)}</b>, ${esc(t("rated"))} <b>${pc1(avg(form))}</b>${dlt == null || Math.abs(dlt) < .5 ? "" : ` <b class="${dlt > 0 ? "up" : "down"}">${dlt > 0 ? "▲" : "▼"} ${Math.abs(dlt).toFixed(1)}</b> ${esc(t("on the 30 before"))}`}` : ""}</p></div>${form.length > 4 ? formLine(form, h, p) : ""}</section>
    <section class="df-card df-mates"><h3>${esc(t("Company"))}</h3>${[luck && [t("Wins most with"), luck, `${almPct(luck.wr)}`, `${fmtR([luck.a, luck.b])} ${t("together")}`, "w"], jinx && jinx !== luck && [t("Wins least with"), jinx, `${almPct(jinx.wr)}`, `${fmtR([jinx.a, jinx.b])} ${t("together")}`, "l"], rival && [t("Closest rival"), rival, `${rival.up}–${rival.dn}`, t("on rating, same side, same game"), "r"]].filter(Boolean).map(([l, m, v, s2, c]) => `<a class="df-mate ${c}" href="/vs/${slug(p.name)}/${slug(m.nm)}">${face(m.nm, 88)}<span><small>${esc(l)}</small><b>${esc(m.nm)}</b></span><span class="df-mv"><b>${L(esc(v))}</b><small>${esc(s2)}</small></span></a>`).join("") || `<p class="muted">${esc(t("Not enough games together yet."))}</p>`}</section>
    <section class="df-card df-held"><h3>${esc(t(held.length ? "In the record book" : "Not in the record book yet"))}</h3>${held.length ? `<ul>${held.map(({ R, list }) => `<li class="${R.shame ? "shame" : ""}"><b>${L(esc(recFmt(R, list[0].v)))}</b><span>${esc(t(R.short || R.title))}</span></li>`).join("")}</ul>` : (() => { const c = recordBook(P).filter(e => !e.R.shame && e.R.near).map(e => ({ R: e.R, top: e.list[0], me: e.list.find(x => x.x === X) })).filter(e => e.me).sort((a, b) => b.R.near(b.me.v, b.top.v) - a.R.near(a.me.v, a.top.v))[0]; return c ? `<p>${esc(t("Closest: {t}. {v}, and the record is {r} by {h}.", { t: t(c.R.short || c.R.title).toLowerCase(), v: recFmt(c.R, c.me.v), r: recFmt(c.R, c.top.v), h: c.top.x.p.name }))}</p>` : ""; })()}<a class="df-more" href="/boards/book">${esc(t("Open the record book"))}</a></section>
  </div>
  <div class="head" style="margin:26px 0 12px"><h2 style="margin:0">${esc(t("Latest games"))}</h2><a class="btn" href="/p/${slug(p.name)}/history">${esc(t("All {n} games", { n: n(h.rows.length) }))}</a></div><div id="df-last">${skeleton(3, 90)}</div>`;
  inkMarks(box); countUps(box); inkForm(box, form); wireTips(box);
  const last = h.rows.slice().sort((a, b) => b.start - a.start).slice(0, 5);
  // builds load after the page is up, the same way the history tab does it
  const lb = $("#df-last"); if (lb) lb.innerHTML = hxCards(last, h, p);
  hxFillItems(lb, last, p);
}
function formLine(form, h, p) {
  const lo = Math.max(0, Math.min(...form.map(r => r.rating)) - 6), hi = Math.min(100, Math.max(...form.map(r => r.rating)) + 6), N = form.length, x = i => (i + .5) / N * 100, y = v => 100 - (v - lo) / (hi - lo) * 100, av = form.reduce((s, r) => s + r.rating, 0) / N;
  return `<div class="fl" data-lo="${lo}" data-hi="${hi}"><svg preserveAspectRatio="none" viewBox="0 0 100 100" aria-hidden="true"><path d="${form.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(2)} ${y(r.rating).toFixed(2)}`).join("")}" fill="none" stroke="var(--ink)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><span class="fl-avg" style="top:${y(av).toFixed(1)}%"></span>
    ${form.map((r, i) => `<a class="${resOf(r)}" style="left:${x(i).toFixed(2)}%;top:${y(r.rating).toFixed(2)}%" href="${matchHref(r.id, p.name)}" aria-label="${esc(`${heroOf(h, r.hero)[0]}, ${pc1(r.rating)}, ${resTxt(r)}`)}" ${tip(`<b>${esc(heroOf(h, r.hero)[0] || "?")}</b> · ${esc(resTxt(r))}<br>${r.k}/${r.d}/${r.a} · ${pc1(r.rating)}<br>${esc(day(r.start))}`, thumb(heroOf(h, r.hero)[1], 64, 64))}></a>`).join("")}</div>`;
}
async function inkForm(root, form) {
  const box = root.querySelector(".fl"), svg = box?.querySelector("svg"); if (!svg) return;
  const R = await roughLib().catch(() => null); if (!R) return;
  const lo = Number(box.dataset.lo), hi = Number(box.dataset.hi), draw = () => { const W = box.clientWidth, H = box.clientHeight, N = form.length; if (!W) return; svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.innerHTML = ""; const rc = R.svg(svg), P = form.map((r, i) => [(i + .5) / N * W, H - (r.rating - lo) / (hi - lo) * H]), top = P.reduce((a, b) => b[1] < a[1] ? b : a);
    svg.append(rc.polygon([[P[0][0], H], ...P, [P.at(-1)[0], H]], { stroke: "none", fill: "#B08A3E", fillStyle: "hachure", hachureAngle: -48, hachureGap: 8, fillWeight: 1, roughness: 1, seed: 4 }), rc.linearPath(P, { stroke: "#1C140D", strokeWidth: 2.2, roughness: .9, bowing: .5, seed: 9 }), rc.ellipse(top[0], top[1], 28, 26, { stroke: "#A8791F", strokeWidth: 2.2, roughness: 1.7, seed: 6 })); };
  draw(); let rt; new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => box.isConnected && draw(), 160); }).observe(box);
}

// ============================================================
// WINTER SETTINGS: hats by picture, when the gifts open. teacup edits them on /winter.
// ============================================================
const HAT_COLORS = [["#C9932B", "#FFF3D2"], ["#2B6FA8", "#E8F3FB"], ["#B0302F", "#FBEDEA"], ["#2F7A52", "#EAF6EE"], ["#7A4AA6", "#F3EAFB"], ["#1F8A8A", "#E3F5F4"], ["#31465A", "#F2F6F9"], ["#D9702E", "#FFF1E4"], ["#C2557F", "#FDEBF2"], ["#EDF2F6", "#B0302F"]];
let WSET = { hats: {}, gifts_open_at: 0, can_edit: false }; try { WSET.hats = JSON.parse(store.get("ffx-hats") || "{}"); } catch (e) {}
const winterReady = !WINTER ? Promise.resolve(WSET) : fetch("/winter/settings", { cache: "no-store" }).then(r => r.json()).then(j => { if (j?.hats) { const was = JSON.stringify(WSET.hats); WSET = j; const now = JSON.stringify(j.hats); store.set("ffx-hats", now === "{}" ? "" : now); if (was !== now) hatsRedraw(); } return WSET; }).catch(() => WSET);
const photoKey = url => { try { return decodeURIComponent(String(url || "").split("?")[0].split("/").pop()).replace(/\.\w+$/, "").replace(/[^\w&()' -]/g, "").slice(0, 60); } catch (e) { return ""; } };
function hatSpec(p) {
  const key = photoKey(p.photo), def = Object.keys(HAT_AT).find(x => x === key), a = def && HAT_AT[def], s = WSET.hats[key], own = Math.max(0, HAT_COLORS.findIndex(c => c[0] === (WCOLOR[p.name] || [])[0]));
  if (!a && !s) return { key, x: 50, y: 12, w: 60, r: 0, c: own, off: true, fresh: true };
  return { key, x: a?.[0] ?? 50, y: a?.[1] ?? 12, w: a?.[2] ?? 60, r: a?.[3] ?? 0, ...(s || {}), c: s?.c ?? own, off: !!s?.off };
}
const hatsRedraw = () => view.querySelectorAll(".roster .op[data-who]").forEach(el => { const p = player(el.dataset.who); el.querySelector(".hat")?.remove(); if (p) el.insertAdjacentHTML("afterbegin", hatFor(p)); });
function hatSvg(id, [c1, c2]) {
  const zig = y0 => `<path d="M6 ${y0}${Array.from({ length: 12 }, (_, i) => `l4.6 ${i % 2 ? 7 : -7}l4.6 ${i % 2 ? -7 : 7}`).join("")}" fill="none" stroke="${c2}" stroke-width="4" stroke-linejoin="round"/>`;
  return `<svg viewBox="0 0 120 96"><defs><clipPath id="${id}"><path d="M13 72C9 38 32 21 60 21s51 17 47 51z"/></clipPath><linearGradient id="${id}s" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity=".38"/><stop offset=".35" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-color="#000" stop-opacity=".34"/></linearGradient></defs>
    <g clip-path="url(#${id})"><path d="M0 0h120v96H0z" fill="${c1}"/><path d="${Array.from({ length: 15 }, (_, i) => `M${4 + i * 8} 16v60`).join("")}" stroke="#000" stroke-opacity=".13" stroke-width="2"/>${zig(48)}<path d="M0 0h120v96H0z" fill="url(#${id}s)"/></g>
    <g fill="${c2}"><circle cx="60" cy="15" r="11"/><circle cx="51" cy="12" r="6"/><circle cx="69" cy="12" r="6"/><circle cx="55" cy="21" r="6"/><circle cx="66" cy="21" r="6"/><circle cx="60" cy="6" r="6"/></g><path d="M52 20c5 5 13 5 17 0" stroke="#5F7F94" stroke-opacity=".45" stroke-width="2" fill="none"/>
    <rect x="6" y="64" width="108" height="25" rx="11" fill="${c2}"/><path d="${Array.from({ length: 13 }, (_, i) => `M${12 + i * 8} 67v19`).join("")}" stroke="#4F7087" stroke-opacity=".32" stroke-width="2.4" stroke-linecap="round"/><rect x="6" y="64" width="108" height="25" rx="11" fill="url(#${id}s)" opacity=".55"/></svg>`;
}
let hatN = 0;
const hatHtml = (s, extra = "") => s.off ? "" : `<span class="hat" aria-hidden="true" style="--hx:${s.x}%;--hy:${s.y}%;--hw:${s.w}%;--hr:${s.r}deg" ${extra}>${hatSvg(`hk${++hatN}`, HAT_COLORS[s.c] || HAT_COLORS[0])}</span>`;
function hatFor(p) { return WINTER ? hatHtml(hatSpec(p)) : ""; }
// ---- /winter: drag the hats about, move the gifts' opening time, let someone throw again ----
async function viewWinter() {
  view.innerHTML = `<div class="head"><div><h1>${esc(t("Winter workshop"))}</h1><p class="lede">${esc(t("Hats and gifts for the home page. What you save here is what everyone sees."))}</p></div></div>${skeleton(2, 220)}`;
  const [d] = await Promise.all([siteData(), winterReady, authReady]);
  if (!WSET.can_edit) { view.innerHTML = `<div class="head"><div><h1>${esc(t("Winter workshop"))}</h1></div></div><div class="note">${esc(t("Only teacup can move the hats."))} ${AUTH.user ? "" : `<a class="btn discord-btn" href="${esc(signInHref())}">${esc(t("Sign in with Discord"))}</a>`}</div>`; return; }
  const S = Object.fromEntries(d.players.map(p => [p.name, hatSpec(p)])), was = JSON.stringify(S); let cur = d.players.find(p => p.name === me())?.name || d.players[0].name, saved = was;
  const local = s => new Date(s * 1000 - new Date(s * 1000).getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const RANGES = [["x", "Left and right", -10, 110, "%"], ["y", "Up and down", -15, 80, "%"], ["w", "Size", 20, 130, "%"], ["r", "Tilt", -90, 90, "°"]];
  view.innerHTML = `<div class="head"><div><h1>${esc(t("Winter workshop"))}</h1><p class="lede">${esc(t("Drag the hat to move it, the corner to resize it, the handle on top to tilt it. What you save is what everyone sees."))}</p></div></div>
    ${WSET.demo ? `<div class="note">${esc(t("Test site: what you save here stays on the test site."))}</div>` : ""}
    <div class="hwk"><div class="hwk-stage"><div class="op hwk-op" id="hwk-op"></div></div>
      <div class="hwk-side"><div class="who-pick" role="group" aria-label="${esc(t("Whose hat"))}">${d.players.map(p => `<button type="button" data-hwho="${esc(p.name)}">${face(p.name, 56)}<span>${esc(p.name)}</span></button>`).join("")}</div>
        <div id="hwk-ctl">${RANGES.map(([key, l, a, b, u]) => `<label class="hwk-r"><span>${esc(t(l))}</span><input type="range" min="${a}" max="${b}" step=".5" data-hr="${key}"><output data-ho="${key}" data-u="${u}"></output></label>`).join("")}
        <div class="hwk-cols" role="group" aria-label="${esc(t("Colour"))}">${HAT_COLORS.map(([a, b], i) => `<button type="button" data-hc="${i}" style="--a:${a};--b:${b}" aria-label="${esc(t("Colour {n}", { n: i + 1 }))}"></button>`).join("")}</div></div>
        <div class="row"><button class="btn" type="button" id="hwk-off"></button><button class="btn" type="button" id="hwk-reset">${esc(t("Back to how it was"))}</button></div>
        <div class="row hwk-save"><button class="btn solid" type="button" id="hwk-save">${esc(t("Save the hats"))}</button><span class="mem-msg" id="hwk-msg" role="status"></span></div></div></div>
    <h2 class="hwk-h">${esc(t("On the home page"))}</h2><div class="roster hwk-prev" id="hwk-prev"></div>
    <div class="hwk-two"><section class="df-card"><h3>${esc(t("When the gifts open"))}</h3><p>${esc(t("Until then they rattle but stay shut, on the server too."))}</p>
        <div class="row"><input type="datetime-local" id="hwk-open" value="${local(WSET.gifts_open_at)}"><button class="btn solid" type="button" id="hwk-open-save">${esc(t("Set the time"))}</button></div><div class="row" style="margin-top:10px"><button class="btn" type="button" data-hopen="now">${esc(t("Open them now"))}</button><button class="btn" type="button" data-hopen="1798146000">${esc(t("25 December, midnight"))}</button><button class="btn" type="button" data-hopen="1798750800">${esc(t("New Year, midnight"))}</button></div><p class="mem-msg" id="hwk-omsg" role="status"></p></section>
      <section class="df-card"><h3>${esc(t("Snowballs"))}</h3><div id="hwk-bans"></div></section></div>`;
  const P = nm => d.players.find(p => p.name === nm), post = async body => { const r = await fetch("/winter/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); WSET = j; store.set("ffx-hats", JSON.stringify(j.hats)); return j; };
  const frame = p => `<div class="frame"><div class="frame-in">${img(thumb(p.photo, 480, 640), p.name)}</div></div>`;
  const place = () => { const s = S[cur], el = $("#hwk-op .hat"); if (el) for (const [k0, v] of [["--hx", `${s.x}%`], ["--hy", `${s.y}%`], ["--hw", `${s.w}%`], ["--hr", `${s.r}deg`]]) el.style.setProperty(k0, v);
    for (const [key] of RANGES) { const i = view.querySelector(`[data-hr="${key}"]`), o = view.querySelector(`[data-ho="${key}"]`); i.value = s[key]; i.disabled = s.off; o.textContent = `${Math.round(s[key])}${o.dataset.u}`; }
    const pv = view.querySelector(`#hwk-prev .op[data-pv="${CSS.escape(cur)}"]`); pv.querySelector(".hat")?.remove(); pv.insertAdjacentHTML("afterbegin", hatHtml(s));
    const dirty = JSON.stringify(S) !== saved; $("#hwk-save").disabled = !dirty; if (dirty) $("#hwk-msg").textContent = t("Not saved yet."); };
  const draw = () => { const p = P(cur), s = S[cur]; view.querySelectorAll("[data-hwho]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.hwho === cur))); view.querySelectorAll("[data-hc]").forEach(b => b.setAttribute("aria-pressed", String(Number(b.dataset.hc) === s.c)));
    $("#hwk-op").innerHTML = `${hatHtml(s, 'tabindex="0"').replace("</span>", `<i class="hwk-size" data-grip="size"></i><i class="hwk-turn" data-grip="turn"></i></span>`)}${frame(p)}`; $("#hwk-off").textContent = t(s.off ? "Put a hat on" : "Take the hat off"); $("#hwk-op .hat")?.removeAttribute("aria-hidden"); $("#hwk-op .hat")?.setAttribute("aria-label", t("{name}'s hat: arrow keys move it", { name: cur })); place(); };
  $("#hwk-prev").innerHTML = d.players.map(p => `<div class="op" data-pv="${esc(p.name)}">${hatHtml(S[p.name])}${frame(p)}<div class="plaque"><div class="op-name">${esc(p.name)}</div></div></div>`).join("");
  draw(); $("#hwk-msg").textContent = "";
  view.querySelector(".hwk-side").addEventListener("click", e => { const w = e.target.closest("[data-hwho]"); if (w) { cur = w.dataset.hwho; return draw(); } const c = e.target.closest("[data-hc]"); if (c) { S[cur].c = Number(c.dataset.hc); return draw(); } });
  view.querySelector(".hwk-side").addEventListener("input", e => { const key = e.target.dataset?.hr; if (key) { S[cur][key] = Number(e.target.value); place(); } });
  $("#hwk-off").addEventListener("click", () => { S[cur].off = !S[cur].off; draw(); });
  $("#hwk-reset").addEventListener("click", () => { S[cur] = JSON.parse(was)[cur]; draw(); });
  const op = $("#hwk-op"), cl = (v, a, b) => Math.round(Math.max(a, Math.min(b, v)) * 2) / 2;
  op.addEventListener("pointerdown", e => { const hat = e.target.closest(".hat"); if (!hat) return; e.preventDefault(); hat.focus({ preventScroll: true }); const R0 = op.getBoundingClientRect(), s = S[cur], g = e.target.dataset?.grip, x0 = e.clientX, y0 = e.clientY, o = { ...s }, cx = R0.left + R0.width * s.x / 100, cy = R0.top + R0.height * s.y / 100, d0 = Math.hypot(x0 - cx, y0 - cy), a0 = Math.atan2(y0 - cy, x0 - cx);
    op.setPointerCapture(e.pointerId); op.classList.add("drag");
    const move = ev => { if (g === "size") s.w = cl(o.w * Math.hypot(ev.clientX - cx, ev.clientY - cy) / Math.max(8, d0), 20, 130); else if (g === "turn") { let a = o.r + (Math.atan2(ev.clientY - cy, ev.clientX - cx) - a0) * 180 / Math.PI; a = ((a + 180) % 360 + 360) % 360 - 180; s.r = cl(a, -90, 90); } else { s.x = cl(o.x + 100 * (ev.clientX - x0) / R0.width, -10, 110); s.y = cl(o.y + 100 * (ev.clientY - y0) / R0.height, -15, 80); } place(); };
    const up = () => { op.removeEventListener("pointermove", move); op.classList.remove("drag"); }; op.addEventListener("pointermove", move); op.addEventListener("pointerup", up, { once: true }); op.addEventListener("pointercancel", up, { once: true }); });
  op.addEventListener("keydown", e => { const s = S[cur], q = e.shiftKey ? 3 : .5, mv = { ArrowLeft: ["x", -q], ArrowRight: ["x", q], ArrowUp: ["y", -q], ArrowDown: ["y", q], "+": ["w", 1], "=": ["w", 1], "-": ["w", -1] }[e.key]; if (!mv || !e.target.closest(".hat")) return; e.preventDefault(); s[mv[0]] += mv[1]; place(); });
  $("#hwk-save").addEventListener("click", async () => { const msg = $("#hwk-msg"); msg.textContent = t("Saving…"); try { const old = JSON.parse(saved), hats = {}; for (const [nm, s] of Object.entries(S)) if (JSON.stringify(s) !== JSON.stringify(old[nm])) hats[s.key] = { x: s.x, y: s.y, w: s.w, r: s.r, c: s.c, off: s.off }; await post({ hats }); saved = JSON.stringify(S); place(); msg.textContent = t("Saved. Everyone sees it now."); } catch (err) { msg.textContent = err.message; } });
  const setOpen = async ts => { const msg = $("#hwk-omsg"); try { await post({ gifts_open_at: ts }); memo.clear(); $("#hwk-open").value = local(WSET.gifts_open_at); msg.textContent = WSET.gifts_open_at * 1000 <= Date.now() ? t("They're open.") : t("They open {d}.", { d: new Date(WSET.gifts_open_at * 1000).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) }); } catch (err) { msg.textContent = err.message; } };
  $("#hwk-open-save").addEventListener("click", () => { const v = $("#hwk-open").value; if (v) setOpen(Math.floor(new Date(v).getTime() / 1000)); });
  view.querySelectorAll("[data-hopen]").forEach(b => b.addEventListener("click", () => setOpen(b.dataset.hopen === "now" ? Math.floor(Date.now() / 1000) - 5 : Number(b.dataset.hopen))));
  const bans = async () => { await sbLoad(); const el = $("#hwk-bans"); if (!el) return; el.innerHTML = `${SB.bans.length ? SB.bans.map(b => `<p class="hwk-ban">${face(b.name, 56)}<span><b>${esc(b.name)}</b> ${esc(t("is out until {d}. {why}", { d: banTime(b), why: banWhy(b, true) }))}</span><button class="btn" type="button" data-unban="${esc(b.name)}">${esc(t("Let them throw again"))}</button></p>`).join("") : `<p>${esc(t("Nobody is banned right now."))}</p>`}<button class="btn link" type="button" id="hwk-zero">${esc(t("Set every count back to zero"))}</button>`; };
  $("#hwk-bans").addEventListener("click", async e => { const u = e.target.closest("[data-unban]"), z = e.target.closest("#hwk-zero"); if (z && z.dataset.sure !== "1") { z.dataset.sure = "1"; z.textContent = t("Sure? Press again"); return; } if (!u && !z) return; try { await post(u ? { unban: u.dataset.unban } : { reset_hits: true }); await bans(); } catch (err) { toast(err.message); } });
  bans();
}

// ============================================================
// SNOWBALLS: signed-in only; every click's moment goes to the server, which spots auto clickers
// ============================================================
const SB = { on: false, hits: {}, bans: [], pend: {}, times: [], timer: 0 };
const banOf = nm => SB.bans.find(b => b.name === nm && b.until > Date.now());
const banTime = b => new Date(b.until).toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" });
const banWhy = (b, third) => b.why === "fast" ? t("One click every {n} ms, which no finger can do.", { n: b.gap }) : t(third ? "Every click came {n} ms after the last." : "Your clicks came exactly {n} ms apart, over and over.", { n: n(b.gap) });
function splatPath() {
  const n0 = 13, pts = Array.from({ length: n0 }, (_, i) => { const a = (i + Math.random() * .5) / n0 * 6.283, r = i % 2 ? 24 + Math.random() * 6 : 34 + Math.random() * 13; return [50 + Math.cos(a) * r, 50 + Math.sin(a) * r]; });
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], f = v => v.map(x => x.toFixed(1)).join(" ");
  return `M${f(mid(pts[n0 - 1], pts[0]))}` + pts.map((p, i) => `Q${f(p)} ${f(mid(p, pts[(i + 1) % n0]))}`).join("") + "z";
}
const sbTake = j => { if (j?.hits) SB.hits = j.hits; if (j?.bans) SB.bans = j.bans; };
async function sbLoad() { if (!WINTER) return; try { sbTake(await (await fetch("/snowballs", { cache: "no-store" })).json()); } catch (e) {} sbTally(); sbButton(); }
function sbButton() { const b = $("#sb-go"), ban = banOf(me()); if (!b) return; b.classList.toggle("banned", !!ban); b.setAttribute("aria-pressed", String(SB.on)); b.textContent = ban ? t("Banned for {n} h", { n: Math.max(1, Math.ceil((ban.until - Date.now()) / 36e5)) }) : t(SB.on ? "Stop throwing" : "Throw snowballs"); }
function sbTally() {
  const el = $("#sb-tally"); if (!el || !site) return;
  const rows = site.players.map(p => { const by = Object.entries(SB.hits[p.name] || {}).sort((a, b) => b[1] - a[1]); return { p, n: by.reduce((a, x) => a + x[1], 0) }; }).filter(x => x.n).sort((a, b) => b.n - a.n), bans = SB.bans.filter(b => b.until > Date.now());
  el.hidden = !rows.length && !bans.length; if (el.hidden) return;
  const thrown = {}; for (const m of Object.values(SB.hits)) for (const [nm, c] of Object.entries(m)) thrown[nm] = (thrown[nm] || 0) + c;
  const arm = Object.entries(thrown).sort((a, b) => b[1] - a[1])[0];
  el.innerHTML = `${rows.length ? `<b>${esc(t("Snowballs taken"))}</b>${rows.map(({ p, n: c }) => `<span title="${esc(Object.entries(SB.hits[p.name]).sort((a, b) => b[1] - a[1]).map(([nm, x]) => `${nm} ${x}`).join(", "))}">${face(p.name, 56)}${esc(p.name)} <b>${n(c)}</b></span>`).join("")}` : ""}${arm ? `<em>${esc(t("{name} throws the most: {n}", { name: arm[0], n: n(arm[1]) }))}</em>` : ""}${bans.map(b => `<em class="sb-ban">${esc(t("{name} is banned until {d} for using an auto clicker", { name: b.name, d: banTime(b) }))}</em>`).join("")}`;
}
async function sbFlush() {
  const hits = SB.pend, times = SB.times; SB.pend = {}; SB.times = []; SB.timer = 0; if (!times.length) return;
  try {
    const r = await fetch("/snowballs", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: me(), hits, times }) }), j = await r.json();
    if (r.status === 401) { sbSet(false); return sbSignIn(); }
    if (!SB.times.length || (j.bans || []).some(b => b.name === me())) sbTake(j); else SB.bans = j.bans || SB.bans;
    const ban = banOf(me()); if (ban) { sbSet(false); sbBanned(ban); }
    sbTally(); sbButton();
  } catch (e) {}
}
function sbBanned(b) {
  document.querySelector("dialog.sb-dlg")?.remove(); const d = document.createElement("dialog"); d.className = "sb-dlg";
  d.innerHTML = `<h2>${esc(t("Caught cheating in a snowball fight"))}</h2><p>${esc(banWhy(b))} ${esc(t("That's a machine, so you're out for 24 hours, and what it threw doesn't count."))}</p><p><b>${esc(t("You can throw again {d}.", { d: banTime(b) }))}</b></p><button class="btn solid" type="button">${esc(t("Fair enough"))}</button>`;
  document.body.append(d); d.addEventListener("click", e => { if (e.target === d || e.target.closest("button")) d.close(); }); d.addEventListener("close", () => d.remove()); d.showModal();
}
function sbSignIn() { toast(t("Sign in with Discord to throw snowballs.")); setTimeout(() => { location.href = signInHref(); }, 1400); }
async function sbToggle() {
  if (SB.on) return sbSet(false);
  const go = $("#sb-go"); if (go) go.textContent = t("Packing snow…");
  await Promise.all([authReady, winterReady]); sbButton();
  if (!AUTH.user && !WSET.demo) return sbSignIn();
  if (!me()) { await askWho(); if (!me()) return; }
  const ban = banOf(me()); if (ban) return sbBanned(ban);
  sbSet(true);
}
function sbSet(on) {
  if (SB.on === on) return; SB.on = on; document.documentElement.classList.toggle("sb-on", on); $("#sb-bar")?.remove(); sbButton();
  if (on) { document.body.insertAdjacentHTML("beforeend", `<div class="sb-bar" id="sb-bar" role="status"><span>${esc(t("Click anything to throw. No auto clickers: that's a 24 hour ban."))}</span><button class="btn" type="button">${esc(t("Stop"))}</button></div>`); $("#sb-bar .btn").addEventListener("click", () => sbSet(false)); }
  else if (SB.timer) { clearTimeout(SB.timer); sbFlush(); }
}
function sbThrow(x, y, target) {
  const op = target?.closest?.(".op"), fly = calm() ? 0 : 430, nm = op?.dataset.who;
  if (nm) { SB.pend[nm] = (SB.pend[nm] || 0) + 1; }
  if (!SB.timer) SB.timer = setTimeout(sbFlush, 1100);
  const land = () => {
    if (SFX.on) noise(0, .16, { vol: .3, freq: 1100, to: 260, type: "lowpass", q: .6 });
    const size = 54 + Math.random() * 34, px = Math.min(document.documentElement.clientWidth - size * .75, Math.max(size * .75, x)) + scrollX, el = document.createElement("span");
    el.className = "sb-splat"; el.style.cssText = `left:${px}px;top:${y + scrollY}px;--s:${size.toFixed(0)}px;--r:${Math.floor(Math.random() * 360)}deg`;
    el.innerHTML = `<svg viewBox="0 0 100 100"><path d="${splatPath()}" fill="#fff"/><path d="M37 60c8 8 21 8 28-1-3 13-24 15-28 1z" fill="#BCD5E4"/><circle cx="43" cy="42" r="3" fill="#D9E8F1"/>${Array.from({ length: 5 }, (_, i) => { const a = i * 1.26 + Math.random(), d = 50 + Math.random() * 12; return `<circle cx="${(50 + Math.cos(a) * d).toFixed(0)}" cy="${(50 + Math.sin(a) * d).toFixed(0)}" r="${(2.5 + Math.random() * 3.5).toFixed(1)}" fill="#fff"/>`; }).join("")}</svg>`;
    document.body.append(el); setTimeout(() => el.remove(), 6600);
    const all = document.querySelectorAll(".sb-splat"); if (all.length > 40) all[0].remove();
    if (!op?.isConnected || !nm) return;
    op.classList.remove("hit"); void op.offsetWidth; op.classList.add("hit"); clearTimeout(op._hit); op._hit = setTimeout(() => op.classList.remove("hit"), 4700);
    const m = SB.hits[nm] ||= {}; m[me()] = (m[me()] || 0) + 1; sbTally();
  };
  if (!fly) return land();
  if (document.querySelectorAll(".sb-ball").length > 24) return land();
  const b = document.createElement("span"); b.className = "sb-ball"; document.body.append(b);
  const x0 = x + (Math.random() - .5) * 260, y0 = innerHeight + 40, mx = (x0 + x) / 2, my = Math.min(y - 70, (y0 + y) / 2 - 120);
  b.animate([{ transform: `translate(${x0}px,${y0}px) scale(2.3) rotate(0)` }, { transform: `translate(${mx}px,${my}px) scale(1.35) rotate(200deg)`, offset: .55, easing: "ease-in" }, { transform: `translate(${x}px,${y}px) scale(.7) rotate(420deg)` }], { duration: fly, easing: "ease-out" }).onfinish = () => { b.remove(); land(); };
}
document.addEventListener("click", e => {
  if (!SB.on || e.target.closest("#sb-bar,#sb-go,dialog")) return;
  e.preventDefault(); e.stopPropagation();
  if (!e.isTrusted) return;                                              // a script pressing for you
  SB.times.push(performance.timeOrigin + e.timeStamp); if (SFX.on) sfxCtx(); sbThrow(e.clientX, e.clientY, e.target);
}, true);
document.addEventListener("keydown", e => { if (e.key === "Escape" && SB.on) sbSet(false); });
addEventListener("pagehide", () => { if (SB.timer) sbFlush(); });

// ============================================================
// THE GIFTS (home): one each and one for the squad. Shut until opening time; then a stack of moments to turn over.
// ============================================================
const PZ_KEY = "ffx-gifts";
const PZ_WRAP = ["repeating-linear-gradient(45deg,rgba(255,255,255,.15) 0 7px,transparent 7px 18px)", "radial-gradient(circle at 50% 50%,rgba(255,255,255,.26) 0 2.5px,transparent 3px) 0 0/16px 16px", "repeating-linear-gradient(90deg,rgba(255,255,255,.15) 0 4px,transparent 4px 14px)", "repeating-linear-gradient(-45deg,rgba(255,255,255,.17) 0 3px,transparent 3px 11px)", "radial-gradient(circle at 50% 50%,transparent 0 4px,rgba(255,255,255,.22) 4.5px 6px,transparent 6.5px) 0 0/22px 22px"];
const bowSvg = r => `<svg viewBox="0 0 90 44"><g fill="${r}" stroke="#2B4657" stroke-opacity=".35" stroke-width="1.5"><path d="M44 38C28 44 4 38 6 20 8 4 34 12 45 34z"/><path d="M46 38c16 6 40 0 38-18C82 4 56 12 45 34z"/><path d="M40 28h10v13H40z"/></g><path d="M16 22c8 0 18 5 26 12M74 22c-8 0-18 5-26 12" stroke="#2B4657" stroke-opacity=".3" stroke-width="2" fill="none"/></svg>`;
const leftTxt = s => { s = Math.max(0, Math.floor(s)); const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? t("{d} d {h} h {m} min", { d, h, m }) : h ? t("{h} h {m} min {s} s", { h, m, s: s % 60 }) : t("{m} min {s} s", { m, s: s % 60 }); };
let pzTick = 0, pzPeek = false;
async function homePresents(el) {
  if (!WINTER || !el) return el?.remove();
  clearInterval(pzTick); await winterReady;
  if (!pzPeek) memo.delete("type=presents");
  const d = await api(`type=presents${pzPeek ? "&peek=1" : ""}`, pzPeek ? 0 : 60000); if (!el.isConnected) return;
  const rk = p => { const i = (site?.players || []).findIndex(x => x.name === p.name); return i < 0 ? 9 : i; }, skew = Date.now() / 1000;
  const ppl = d.people.filter(p => p.games != null).sort((a, b) => rk(a) - rk(b)); if (!ppl.length) return el.remove();
  const all = [...ppl, { name: "", squad: true, games: d.squad.games, count: d.squad.count, moments: d.squad.moments }], cnt = p => p.count ?? p.moments?.length ?? 0, shut = !!d.locked;
  let open = {}; try { open = JSON.parse(store.get(PZ_KEY) || "{}"); } catch (e) {}
  const who = p => p.squad ? t("The squad") : p.name;
  const box = (p, i) => { const [c, r] = p.squad ? ["#23434F", "#E9C46A"] : WCOLOR[p.name] || ["#B0302F", "#fff"], done = !shut && open[p.name || "*"];
    return `<div class="pz ${p.squad ? "big" : ""}" style="--c:${c};--rb:${r};--wrap:${PZ_WRAP[i % 5]}"><button class="pz-stage" type="button" data-pz="${esc(p.name)}" ${done ? "data-open data-still" : ""} aria-label="${esc(shut ? t("{name}'s gift, still shut", { name: who(p) }) : t("Open {name}'s gift", { name: who(p) }))}">
      <span class="pz-pop">${done ? (p.squad ? `<span class="pz-crew">${ppl.map(x => face(x.name, 96)).join("")}</span>` : p.moments[0] ? img(thumb(p.moments[0].won || p.moments[0].ns ? p.moments[0].gloat : p.moments[0].crit, 400, 400), "") : "") : ""}</span>
      <span class="pz-box"><span class="pz-tag">${esc(who(p))}</span></span><span class="pz-lid"><span class="pz-bow">${bowSvg(r)}</span></span>${shut ? `<span class="pz-seal" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M7 10V7.5a5 5 0 0 1 10 0V10h1.2v9.5H5.800V10zm2.200 0h5.600V7.500a2.800 2.800 0 0 0-5.600 0z"/></svg></span>` : ""}</button>
      <p class="pz-cap" data-cap>${esc(cnt(p) ? t(shut ? "{n} moments inside" : "{n} moments", { n: cnt(p) }) : t("Empty so far"))}</p></div>`; };
  el.classList.toggle("shut", shut);
  el.innerHTML = `<div class="pz-head"><div><h2>${esc(t(shut ? "Do not open yet" : "Under the tree"))}</h2><p>${esc(t(shut ? "One gift each and one for the squad, full of your moments from the winter event. No peeking." : "Your moments from the winter event. Open one and turn the cards over."))}</p></div>
      ${shut ? `<p class="pz-clock"><small>${esc(t("Opens in"))}</small><b data-left></b></p>` : Object.keys(open).length ? `<button class="linkish" type="button" id="pz-again">${esc(t("Wrap them again"))}</button>` : ""}</div>
    <div class="pz-row six">${all.map(box).join("")}</div>${shut && WSET.can_edit ? `<p class="pz-admin"><button class="linkish" type="button" id="pz-peek">${esc(t(WSET.demo ? "Peek inside (test site only)" : "Peek inside (only you can)"))}</button> <a class="linkish" href="/winter">${esc(t("Change the time"))}</a></p>` : d.peek ? `<p class="pz-admin">${esc(t("You're peeking. Everyone else still sees them shut."))} <button class="linkish" type="button" id="pz-unpeek">${esc(t("Shut them again"))}</button></p>` : ""}`;
  el.hidden = false;
  el.classList.toggle("all", !shut && all.every(p => open[p.name || "*"]));
  if (shut) { const tick = () => { const b = el.querySelector("[data-left]"), s = d.opens_at - Date.now() / 1000; if (!b?.isConnected) return clearInterval(pzTick); b.textContent = leftTxt(s); if (s <= 0) { clearInterval(pzTick); memo.delete("type=presents"); setTimeout(() => homePresents(el).catch(() => {}), 800); } }; tick(); pzTick = setInterval(tick, 1000); }
  const LINES = [t("Something in there is loud."), t("It's heavier than it looks."), t("Something rattled. Probably the deaths."), t("Smells like coal."), t("It says your name. It says a lot of things."), t("Put it back."), t("One of these is about last night."), t("That one hissed.")];
  el.onclick = e => {
    if (e.target.closest("#pz-again")) { store.set(PZ_KEY, ""); return homePresents(el); }
    if (e.target.closest("#pz-peek")) { pzPeek = true; return homePresents(el); }
    if (e.target.closest("#pz-unpeek")) { pzPeek = false; return homePresents(el); }
    const b = e.target.closest("[data-pz]"); if (!b) return;
    const p = all.find(x => (x.name || "") === b.dataset.pz);
    if (shut) { const cap = b.parentElement.querySelector("[data-cap]"); b.classList.remove("rattle"); void b.offsetWidth; b.classList.add("rattle"); cap.textContent = LINES[Math.floor(Math.random() * LINES.length)]; if (SFX.on) { sfxCtx(); [0, .07, .13, .22].forEach((x, i) => noise(x, .05, { vol: .1, freq: 1500 + i * 300, q: 4 })); } clearTimeout(b._cap); b._cap = setTimeout(() => cap.textContent = cnt(p) ? t("{n} moments inside", { n: cnt(p) }) : t("Empty so far"), 2600); return; }
    b.removeAttribute("data-still"); b.setAttribute("data-open", ""); if (SFX.on) { sfxCtx(); noise(0, .22, { vol: .12, freq: 2400, to: 5200, q: .7 }); [784, 988, 1319].forEach((f, i) => tone(f, .12 + i * .08, .4, { vol: .07, type: "sine" })); }
    setTimeout(() => giftOpen(p, ppl, () => { if (!d.peek) { open[p.name || "*"] = 1; store.set(PZ_KEY, JSON.stringify(open)); } homePresents(el).catch(() => {}); }), calm() ? 0 : 420);
  };
}
// what one moment says: small title, the number, and the line under it
function giftCard(m, p) {
  const kda = `${m.k}/${m.d}/${m.a}`, on = `${kda} · ${m.hero}`, rec = a => a ? `${a[0]}–${a[1]}` : "", dd = s => almDay(s), us = Array.isArray(m.who) ? and(m.who) : "", M = {
    best: ["Best game", pc1(m.rating || 0), on], kills: ["Most kills", m.k, `${on}${m.won ? "" : `, ${t("and lost")}`}`], assists: ["Santa's helper", t("{n} assists", { n: m.a }), on], coal: ["A lump of coal", pc1(m.rating || 0), `${on}. ${t("It happens.")}`],
    deaths: ["Fed the reindeer", t("{n} deaths", { n: m.d }), `${on}${m.won ? `, ${t("and still won")}` : ""}`], long: ["The longest night", mmss(m.dur), t(m.won ? "{h}, and it was worth it" : "{h}, for a loss", { h: m.hero })], quick: ["Express delivery", mmss(m.dur), t("Quickest win, as {h}", { h: m.hero })],
    run: ["On a roll", t("{n} wins in a row", { n: m.n }), `${dd(m.from)} – ${dd(m.start)}`], late: ["Up past bedtime", clockOf(m.start), t("Queued as {h} on {d}", { h: m.hero, d: dd(m.start) })], hero: ["Favourite toy", m.hero, t("{n} games, {r}", { n: m.n, r: rec(m.rec) })],
    day: ["Never left the chair", t("{n} games in a day", { n: m.n }), `${dd(m.start)}, ${rec(m.rec)}`], mate: ["Best company", m.who, t("{n} games together, {r}", { n: m.n, r: rec(m.rec) })],
    s_best: ["Our best night out", t("{p} between us", { p: pc1(m.rating || 0) }), us], s_kills: ["Most kills between us", m.k, us], s_long: ["Longest game together", mmss(m.dur || 0), `${us}. ${t(m.won ? "We won." : m.ns ? "Not scored." : "We lost.")}`],
    s_run: ["Nobody could stop us", t("{n} wins in a row", { n: m.n }), `${dd(m.from || m.start || 0)} – ${dd(m.start || 0)}`], s_day: ["The busiest night", t("{n} games", { n: m.n }), `${dd(m.start || 0)}, ${rec(m.rec)}`], s_all: ["Together this winter", t("{n} games", { n: m.n }), `${rec(m.rec)}, ${t("two or more of us on the same side")}`]
  }[m.key] || [m.key, "", ""];
  const art = m.key === "mate" ? face(m.who, 260) : us ? `<span class="gf-crew n${m.who.length}">${m.who.map(x => face(x, 150)).join("")}</span>` : img(thumb((m.key === "coal" || m.key === "deaths" ? m.crit : m.key === "hero" ? m.card : m.won || m.ns ? m.gloat : m.crit) || m.card, 420), m.hero || "");
  return { small: t(M[0]), big: String(M[1]), line: M[2], art, href: m.id && !["s_day", "s_all", "day", "hero", "mate"].includes(m.key) ? matchHref(m.id, p.squad ? m.who?.[0] : p.name) : "" };
}
function giftOpen(p, ppl, done) {
  document.querySelector("dialog.gf-dlg")?.remove();
  const [c, r] = p.squad ? ["#23434F", "#E9C46A"] : WCOLOR[p.name] || ["#B0302F", "#fff"], ms = p.moments, d = document.createElement("dialog"); d.className = "gf-dlg"; d.style.cssText = `--c:${c};--rb:${r}`;
  d.innerHTML = `<header class="gf-top">${p.squad ? "" : face(p.name, 88)}<div><h2>${esc(p.squad ? t("For all of us") : t("For {name}", { name: p.name }))}</h2><p>${esc(p.squad ? t("{n} games by the five of us since 10 December, {m} of them together.", { n: n(p.games), m: n(ms.find(x => x.key === "s_all")?.n || 0) }) : p.games ? t("{n} games, {w}–{l}, {h} hours, {k} kills and {d} deaths since 10 December.", { n: p.games, w: p.wins, l: p.losses, h: p.hours, k: n(p.k), d: n(p.d) }) : t("No games since 10 December. There's still time."))}</p></div>
      <span class="gf-btns">${ms.length ? `<button class="btn" type="button" data-all>${esc(t("Turn them all over"))}</button>` : ""}<button class="btn solid" type="button" data-close>${esc(t("Close"))}</button></span></header>
    <div class="gf-grid">${ms.map((m, i) => { const g = giftCard(m, p); return `<div class="gf-card" style="--i:${i};--tilt:${[-1.4, 1, -.6, 1.5, -1, .7][i % 6]}deg"><button class="gf-back" type="button" data-turn aria-label="${esc(t("Turn over card {n}", { n: i + 1 }))}"><span class="gf-bow">${bowSvg(r)}</span></button>
      <div class="gf-face" inert><span class="gf-art">${g.art}</span><small>${esc(g.small)}</small><b>${L(esc(g.big))}</b><i>${esc(g.line)}</i>${g.href ? `<a href="${g.href}">${esc(t("Open the game"))}</a>` : ""}</div></div>`; }).join("") || `<p class="gf-none">${esc(t("Only wrapping paper in here."))}</p>`}</div>`;
  document.body.append(d);
  const turn = x => { if (x.classList.contains("up")) return; x.classList.add("up"); x.querySelector(".gf-face").inert = false; x.querySelector(".gf-back").inert = true; if (SFX.on) { sfxCtx(); noise(0, .14, { vol: .13, freq: 900, to: 3600, q: .7 }); } if (!d.querySelector(".gf-card:not(.up)") && ms.length) d.classList.add("full"); };
  d.addEventListener("click", e => { if (e.target === d || e.target.closest("[data-close]")) return d.close(); const a = e.target.closest("a[href]"); if (a) { d.close(); return; } if (e.target.closest("[data-all]")) return [...d.querySelectorAll(".gf-card:not(.up)")].forEach((x, i) => setTimeout(() => turn(x), calm() ? 0 : i * 110)); const q = e.target.closest(".gf-card"); if (q) turn(q); });
  d.addEventListener("close", () => { d.remove(); done?.(); }); d.showModal();
}

// ============================================================
// THE CLIP VIEWER: play, then on to the next with the arrows, a swipe or the strip underneath
// ============================================================
function memOpen(p, after, posts = [p]) {
  if (!p) return;
  let i = Math.max(0, posts.findIndex(x => x.id === p.id)), dlg = $("#mem-lb");
  if (!dlg) { dlg = document.createElement("dialog"); dlg.id = "mem-lb"; dlg.className = "mem-lb"; document.body.appendChild(dlg); dlg.addEventListener("close", () => { dlg.innerHTML = ""; dlg.onkeydown = null; }); }
  const canPost = !!(store.get(MEM_KEY) || store.get(MEM_ADMIN) || AUTH.user), keys = { "X-Upload-Key": store.get(MEM_KEY) || "", "X-Admin-Key": store.get(MEM_ADMIN) || "" }, many = posts.length > 1;
  const arrow = (d, l) => `<button class="lb-nav ${d < 0 ? "prev" : "next"}" type="button" data-go="${d}" aria-label="${esc(t(l))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d < 0 ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"}"/></svg></button>`;
  const draw = () => {
    const q = posts[i], src = memSrc(q), wide = (q.with || []);
    dlg.innerHTML = `<div class="mem-stage">${q.kind === "video" ? `<video src="${esc(src)}" controls autoplay playsinline ${memCoverSrc(q) ? `poster="${esc(memCoverSrc(q))}"` : ""}></video>` : `<img src="${esc(src)}" alt="${esc(q.title || "")}">`}${many ? arrow(-1, "Previous") + arrow(1, "Next") : ""}</div>
      <div class="lb-bar"><span class="lb-what"><b>${esc(q.title || t("Untitled"))}</b><span class="lb-with">${wide.map(nm => face(nm, 48)).join("")}<span>${esc([wide.join(", "), day(q.when || q.at), q.by ? t("posted by {name}", { name: q.by }) : ""].filter(Boolean).join(" · "))}</span></span></span>
        <span class="row">${many ? `<span class="lb-n">${i + 1} / ${posts.length}</span>` : ""}<a href="${esc(src)}" download target="_blank" rel="noopener">${esc(t("Download"))}</a>${memState.admin ? `<button class="lb-close" type="button" data-lbdel>${esc(t("Delete"))}</button>` : ""}<button class="lb-close" type="button" data-lbclose>${esc(t("Close"))}</button></span></div>
      <div class="lb-extra">${q.match_id ? `<a class="lb-game" href="${matchHref(q.match_id)}">${esc(t("Open the game"))}</a>` : ""}
        ${canPost && site ? `<label class="lb-link"><span>${esc(t("From which game?"))}</span><select data-lblink>${memGameOptions(site, q.match_id || "")}</select></label>` : ""}
        ${canPost && !q.local && EVENT.to * 1000 > Date.now() && (q.when || q.at) >= EVENT.from ? `<label class="lb-ev"><input type="checkbox" data-lbev ${q.event ? "checked" : ""}> ${esc(t("Winter event memory"))}</label>` : ""}
        ${q.kind === "video" && !q.local && (memState.admin || (AUTH.user && AUTH.user.name === q.by)) ? `<button class="lb-close" type="button" data-lbcover>${esc(t("Use this frame as the cover"))}</button>` : ""}</div>
      ${many ? `<div class="lb-strip">${posts.map((x, j) => `<button type="button" data-at="${j}" ${j === i ? 'aria-current="true"' : ""} aria-label="${esc(x.title || t("Untitled"))}">${memCoverSrc(x) ? `<img src="${esc(memCoverSrc(x))}" alt="" loading="lazy">` : ""}</button>`).join("")}</div>` : ""}`;
    wire(q); const cur = dlg.querySelector(".lb-strip [aria-current]"), st = dlg.querySelector(".lb-strip"); if (cur && st) st.scrollLeft = cur.offsetLeft - st.clientWidth / 2 + cur.clientWidth / 2;
  };
  const go = d => { i = (i + d + posts.length) % posts.length; draw(); (dlg.querySelector(`[data-go="${d}"]`) || dlg).focus({ preventScroll: true }); };
  const wire = q => {
    dlg.querySelector("[data-lblink]")?.addEventListener("change", async e => { const sel = e.target; sel.disabled = true; try { const r = await memPost(`type=memory_link&id=${encodeURIComponent(q.id)}`, JSON.stringify({ match_id: sel.value }), { "Content-Type": "application/json", ...keys }); q.match_id = r.post?.match_id; memo.delete("type=memories"); after?.(); } catch (err) { toast(err.message); } sel.disabled = false; });
    dlg.querySelector("[data-lbev]")?.addEventListener("change", async e => { const b = e.target; b.disabled = true; try { const r = await memPost(`type=memory_link&id=${encodeURIComponent(q.id)}`, JSON.stringify({ event: b.checked }), { "Content-Type": "application/json", ...keys }); q.event = r.post?.event; memo.delete("type=memories"); after?.(); } catch (err) { b.checked = !b.checked; toast(err.message); } b.disabled = false; });
    dlg.querySelector("[data-lbcover]")?.addEventListener("click", async e => {
      const b = e.currentTarget, v = dlg.querySelector("video"); if (!v?.videoWidth) return; v.pause(); b.disabled = true;
      try { const k0 = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement("canvas"); c.width = Math.round(v.videoWidth * k0); c.height = Math.round(v.videoHeight * k0); c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        const blob = await new Promise(r => c.toBlob(r, "image/jpeg", .84)), r = await memPost(`type=memory_poster&replace=1&id=${encodeURIComponent(q.id)}`, blob, { "Content-Type": "image/jpeg", ...keys }); q.poster = true; q.cover_v = r.cover_v; memo.delete("type=memories"); after?.(); b.textContent = t("Cover saved"); }
      catch (err) { b.disabled = false; toast(err.message); }
    });
    dlg.querySelector("[data-lbdel]")?.addEventListener("click", async e => { const b = e.currentTarget; if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = t("Sure? Delete for good"); return; } b.disabled = true; try { await memPost(`type=memory_delete&id=${encodeURIComponent(q.id)}`, null, { "X-Admin-Key": store.get(MEM_ADMIN) }); dlg.close(); after?.(); } catch (err) { b.textContent = err.message; } });
  };
  dlg.onclick = e => { if (e.target === dlg || e.target.closest("[data-lbclose]") || e.target.closest(".lb-game")) return dlg.close(); const g = e.target.closest("[data-go]"); if (g) return go(Number(g.dataset.go)); const a = e.target.closest("[data-at]"); if (a) { i = Number(a.dataset.at); draw(); } };
  dlg.onkeydown = e => { if (!many || e.target.matches("select,input")) return; if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); go(e.key === "ArrowRight" ? 1 : -1); } };
  // a sideways swipe on the picture (not on the video's own controls)
  let sx = null; dlg.ontouchstart = e => { const s = e.target.closest(".mem-stage"); sx = s && e.touches.length === 1 && e.touches[0].clientY < s.getBoundingClientRect().bottom - 60 ? [e.touches[0].clientX, e.touches[0].clientY] : null; };
  dlg.ontouchend = e => { if (!sx || !many) return; const x = e.changedTouches[0].clientX - sx[0], y = e.changedTouches[0].clientY - sx[1]; if (Math.abs(x) > 60 && Math.abs(x) > 2 * Math.abs(y)) go(x < 0 ? 1 : -1); sx = null; };
  draw(); if (!dlg.open) dlg.showModal();
}

// ============================================================
// THE YEARBOOK AS A BOOK (/yearbook/book): real pages that turn (page-flip)
// ============================================================
async function viewBook() {
  view.innerHTML = `<div class="head bk0"><a class="back" href="/yearbook">${esc(t("Back to the Yearbook"))}</a></div><div class="book-wrap">${skeleton(1, 460)}</div>`;
  const [d, A, St] = await Promise.all([siteData(), api("type=almanac", 300000), lib("page-flip.js", () => window.St)]), S = A.squad, wrap = $(".book-wrap"); if (!wrap) return;
  const P = d.players.map(p => A.players.find(x => x.name === p.name)).filter(Boolean), Y = A.year, mon = Math.max(...S.months.map(m => m.total), 1), aw = A.awards || [], mine = nm => aw.find(a => !a.shame && a.who.includes(nm)) || aw.find(a => a.who.includes(nm));
  let no = 0; const page = (cls, html) => `<div class="pg ${cls}" ${/p-cover/.test(cls) ? 'data-density="hard"' : ""}><div class="pg-in">${html}${/p-cover|p-blank|p-ends/.test(cls) ? "" : `<span class="pg-no">${++no}</span>`}</div></div>`;
  const ln = (l, v) => `<li><span>${esc(l)}</span><b>${L(esc(v))}</b></li>`, game = (g, l) => g ? `<a class="pg-game" href="${matchHref(g.id)}" data-out><span>${img(thumb(g.won ? g.gloat : g.crit, 200), g.hero)}</span><i>${esc(l)}</i><b>${g.rating != null ? pc1(g.rating) : "—"}</b><small>${esc(g.hero)} ${g.k}/${g.d}/${g.a}, ${esc(almDay(g.start))}</small></a>` : "";
  const pages = [
    page("p-cover p-front", `<span class="cv-rule"></span><h1>${esc(t("The Fairfax Yearbook"))}</h1><b class="cv-year">${Y}</b><span class="cv-crew">${P.map(p => img(thumb(p.photo, 200, 240), p.name)).join("")}</span><small>${esc(t("Property of teacup, elyas, SamaBv, zes and ali"))}</small>`),
    page("p-ends", ""),
    page("p-title", `<h2>${esc(t("What we did in {y}", { y: Y }))}</h2><p class="pg-huge">${n(S.games)}</p><p class="pg-cap">${esc(t("games between the five of us"))}</p><ul class="pg-lines">${ln(t("Hours"), n(S.hours))}${ln(t("Won and lost"), `${n(S.wins)}–${n(S.losses)}`)}${ln(t("Kills"), n(S.k))}${ln(t("Assists"), n(S.a))}${ln(t("MVPs"), n(S.mvps))}${ln(t("Medals"), n(S.medals))}</ul>`),
    page("p-months", `<h2>${esc(t("Month by month"))}</h2><div class="pg-bars">${S.months.map(m => `<span><i style="height:${(100 * m.total / mon).toFixed(1)}%"></i><b>${m.total || ""}</b><small>${ALM_MON[m.m]}</small></span>`).join("")}</div><p class="pg-note">${esc(t("Busiest: {m}, with {n} games.", { m: ALM_MON[S.months.reduce((a, b) => b.total > a.total ? b : a).m], n: mon }))}</p>`),
    ...P.flatMap(p => { const a = mine(p.name), top = p.heroes.slice(0, 3); return [
      page("p-photo", `<span class="pg-photo" style="--pc:${esc(p.color)}">${img(thumb(p.photo, 520, 640), p.name)}</span><h2>${esc(p.name)}</h2>${a ? `<p class="pg-quote">${esc(t("Voted {x}", { x: a.title }))}</p>` : ""}<p class="pg-cap">${esc(p.peak ? t("Best rank: {r}", { r: p.peak }) : "")}</p>`),
      page("p-stats", `<ul class="pg-lines">${ln(t("Games"), n(p.games))}${ln(t("Won"), almPct(p.wr))}${ln(t("Hours"), n(Math.round(p.hours)))}${ln(t("Kills, deaths, assists"), `${almK(p.k)} / ${almK(p.d)} / ${almK(p.a)}`)}${ln(t("Longest winning run"), n(p.win_streak?.n || 0))}${p.best_mate ? ln(t("Best with"), `${p.best_mate.name}, ${almPct(p.best_mate.wr)}`) : ""}${p.fav_hour != null ? ln(t("Usually on at"), almHour(p.fav_hour)) : ""}</ul>
        <div class="pg-heroes">${top.map(h => `<span>${img(thumb(h.card, 150, 180), h.hero)}<b>${esc(h.hero)}</b><small>${esc(t("{n} games", { n: h.games }))}</small></span>`).join("")}</div><div class="pg-games">${game(p.best_game, t("Best"))}${game(p.worst_game, t("Worst"))}</div>`)]; }),
    ...[0, 1].map(k0 => page("p-awards", `<h2>${esc(t(k0 ? "And the rest" : "Most likely to"))}</h2><ul class="pg-aw">${aw.slice(k0 * 7, k0 * 7 + 7).map(a => `<li>${a.who[0] ? face(a.who[0], 64) : ""}<span><b>${esc(a.title)}</b><small>${esc(`${and(a.who)}, ${a.big}`)}</small></span></li>`).join("")}</ul>`)),
    page("p-duos", `<h2>${esc(t("Who ran with whom"))}</h2><ul class="pg-aw">${S.pairs.slice().sort((a, b) => b.games - a.games).slice(0, 8).map(x => `<li><span class="pg-2">${face(x.a, 64)}${face(x.b, 64)}</span><span><b>${esc(`${x.a} & ${x.b}`)}</b><small>${esc(t("{n} games, {w} won", { n: x.games, w: almPct(x.wr) }))}</small></span></li>`).join("")}</ul>`),
    page("p-sign", `<h2>${esc(t("Same time next year"))}</h2><div class="pg-sign">${P.map((p, i) => `<span style="--i:${i}">${esc(p.name)}</span>`).join("")}</div><p class="pg-note">${esc(t("{n} games together, {w} of them won.", { n: n(S.together), w: n(S.together_wins) }))}</p>`),
    page("p-ends", ""),
    page("p-cover p-back", `<span class="cv-rule"></span><b class="cv-year">${Y}</b>`)
  ];
  if (pages.length % 2) pages.splice(-2, 0, page("p-blank", ""));
  wrap.innerHTML = `<div class="book" id="book">${pages.join("")}</div><div class="book-nav"><button class="btn" type="button" data-pg="-1">${esc(t("Turn back"))}</button><span id="book-at" role="status"></span><button class="btn solid" type="button" data-pg="1">${esc(t("Turn the page"))}</button></div>`;
  const phone = () => wrap.clientWidth < 640, W = Math.min(520, phone() ? wrap.clientWidth - 8 : (wrap.clientWidth - 30) / 2), H = Math.round(W * 1.36);
  const flip = new St.PageFlip($("#book"), { width: Math.round(W), height: H, size: "fixed", showCover: true, usePortrait: true, maxShadowOpacity: .45, flippingTime: calm() ? 1 : 850, mobileScrollSupport: true, useMouseEvents: true, clickEventForward: true, showPageCorners: !calm() });
  flip.loadFromHTML(wrap.querySelectorAll(".pg"));
  const at = () => { $("#book-at").textContent = t("Page {a} of {b}", { a: flip.getCurrentPageIndex() + 1, b: flip.getPageCount() }); wrap.querySelector('[data-pg="-1"]').disabled = flip.getCurrentPageIndex() === 0; wrap.querySelector('[data-pg="1"]').disabled = flip.getCurrentPageIndex() >= flip.getPageCount() - 1; };
  at(); flip.on("flip", at); flip.on("changeState", e => { if (e.data === "flipping" && SFX.on && SFX.ctx) noise(0, .3, { vol: .1, freq: 700, to: 3000, q: .6 }); });
  wrap.addEventListener("click", e => { const b = e.target.closest("[data-pg]"); if (b) { sfxCtx(); Number(b.dataset.pg) > 0 ? flip.flipNext() : flip.flipPrev(); } });
  const key = e => { if (!wrap.isConnected) return document.removeEventListener("keydown", key); if (document.querySelector("dialog[open]")) return; if (e.key === "ArrowRight") flip.flipNext(); if (e.key === "ArrowLeft") flip.flipPrev(); }; document.addEventListener("keydown", key);
}

// ============================================================
// MOVING BETWEEN PAGES: the sheet slides, and the thing you clicked becomes the page you open
// ============================================================
function turnTo(draw, from) {
  if (!document.startViewTransition || calm() || document.hidden) return draw();
  const src = from?.closest?.(".slip,.op,.gc,.fp-brief,.ch-card,.fp-games a"), pic = src?.querySelector(".frame,.fan,.gc-art,.fp-pic,.ch-art,.fp-hero") || null;
  if (pic) pic.style.viewTransitionName = "opened";
  const vt = document.startViewTransition(async () => {
    if (pic) pic.style.viewTransitionName = "";
    await Promise.race([Promise.resolve(draw()).catch(() => {}), new Promise(r => setTimeout(r, 260))]);
    const to = pic && (view.querySelector(".mx-banner") || view.querySelector(".file .frame")); if (to) { to.style.viewTransitionName = "opened"; setTimeout(() => to.style.viewTransitionName = "", 900); }
  });
  vt.finished.catch(() => {}); vt.ready.catch(() => {});
}
