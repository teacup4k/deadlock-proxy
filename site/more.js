// ============================================================
// Part of app.js (same scope), kept in its own file: ink, the front page, the record book, a match's story,
// a player's file, the hats, the snowball rules, the clip viewer and the turning Yearbook.
// ============================================================

// ---- libraries, only on the pages that use them (self-hosted, see site/lib) ----
const LIBS = {};
const lib = (file, ready) => LIBS[file] ||= new Promise((ok, no) => { const s = document.createElement("script"); s.src = FILES[file]; s.onload = () => ok(ready()); s.onerror = () => { delete LIBS[file]; lostFile().catch(no); }; document.head.append(s); });
const roughLib = () => lib("rough.js", () => window.rough);
const calm = () => FRAMED || matchMedia("(prefers-reduced-motion: reduce)").matches;   // a page shown inside the office stands still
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
const countUps = (root = view) => { if (countIO && !calm()) root.querySelectorAll("[data-count]:not([data-counted])").forEach(el => { el.dataset.counted = "1"; if (el.offsetWidth) { el.style.display = "inline-block"; el.style.minWidth = `${el.offsetWidth}px`; } countIO.observe(el); }); };

// ---- the five players' whole histories, once ----
const DAY0 = 8 * 3600;                                                   // a squad night runs from 8 am to 8 am, Riyadh time
const nightOf = s => Math.floor((s + 10800 - DAY0) / 86400);
const isMatch = r => (r.mode === 0 || r.mode === 1) && !r.void;          // matchmade games: no Street Brawl, no custom lobbies
const isGame = r => isMatch(r) && !r.off;                                // …and nothing teacup took off the books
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
const and = a => a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} ${t("and")} ${a.at(-1)}`;
const NUMS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const word = v => NUMS[v] ? t(NUMS[v]) : String(v);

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
let FROST = "";
function frost() {
  if (FROST) return FROST; const d = ["", "", ""]; let s = 7; const R = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const fern = (x, y, a, len, k) => { const x2 = x + Math.cos(a) * len, y2 = y + Math.sin(a) * len; d[k] += `M${x.toFixed(0)} ${y.toFixed(0)}L${x2.toFixed(0)} ${y2.toFixed(0)}`; if (k <= 0) return; for (let i = 1; i <= 4; i++) { const f = i / 4.6; for (const q of [-1, 1]) fern(x + (x2 - x) * f, y + (y2 - y) * f, a + q * (.75 + R() * .25), len * (.44 - i * .055) * (.8 + R() * .4), k - 1); } };
  for (const [x, y, a] of [[0, 0, .75], [300, 0, 2.4], [0, 400, -.8], [300, 400, -2.35], [0, 210, .1], [300, 170, 3.1]]) for (const k of [-.42, .02, .45]) fern(x, y, a + k, 62 + R() * 58, 2);
  return FROST = `<svg class="frost" viewBox="0 0 300 400" preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke="#fff" stroke-linecap="round">${d.map((p, k) => `<path d="${p}" stroke-width="${(k * .7 + .4).toFixed(1)}" opacity="${(.35 + k * .16).toFixed(2)}"/>`).join("")}</g></svg>`;
}
function paintHeat(P) {
  for (const x of P) {
    const el = view.querySelector(`.op[data-who="${CSS.escape(x.p.name)}"] .frame-in`), q = heatOf(x); if (!el || el.querySelector(".heat")) continue;
    if (!q) continue;
    el.classList.add(q.hot ? "hot" : "cold");
    el.insertAdjacentHTML("beforeend", `${q.hot ? `<span class="embers" aria-hidden="true">${Array.from({ length: 9 }, (_, i) => `<i style="--x:${8 + (i * 37) % 86}%;--d:-${(i * .71) % 4}s;--t:${3 + (i % 4) * .6}s"></i>`).join("")}</span>` : frost()}<span class="heat ${q.hot ? "h" : "c"}"><span class="lg">${esc(q.txt)}</span><span class="sm">${esc(q.sm)}</span></span>`);
  }
}
// everything the last night gave us, as stories with a weight: the heaviest one is the headline
function nightNews(P, mc, mem, onStage) {   // `onStage`: the legendaries that stand above the headline already
  const whole = P.flatMap(x => x.rows.map(r => ({ ...r, x }))), all = whole.filter(r => !r.off); if (!all.length) return null;
  const last = Math.max(...all.map(r => nightOf(r.start))), today = nightOf(Date.now() / 1000), from = (last * 86400) - 10800 + DAY0;
  // Street Brawl is played for laughs: mentioned, but not in the score (the same as in streaks and records)
  const played = all.filter(r => nightOf(r.start) === last), rows = played.some(isGame) ? played.filter(isGame) : played, brawls = rows === played ? 0 : new Set(played.filter(r => !isMatch(r)).map(r => r.id)).size, out = whole.filter(r => r.off && nightOf(r.start) === last), so = last === today, by = new Map(); for (const r of rows) by.set(r.id, [...(by.get(r.id) || []), r]);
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
  const med = (mc?.badges || []).flatMap(b => Object.entries(b.players || {}).filter(([nm, v]) => v.first_time >= from && !onStage?.has(`${b.id}:${nm}`)).map(([nm, v]) => ({ b, nm, at: v.first_time }))).sort((a, b) => TIERS_BY(b.b.tier) - TIERS_BY(a.b.tier));
  if (med.length) { const e = med[0], rare = { legendary: 95, rare: 46, uncommon: 30, common: 22 }[e.b.tier] || 20; S.push({ s: rare, kind: "medal", head: t("{name} earns {m}", { name: e.nm, m: medalName(e.b.id, e.b.name) }), sub: med.length > 1 ? t("{t} medal, and {n} more handed out.", { t: t(TIER_NAME[e.b.tier] || e.b.tier), n: word(med.length - 1) }) : t("{t} medal: {how}.", { t: t(TIER_NAME[e.b.tier] || e.b.tier), how: medalHow(e.b.id, e.b.how) }), nm: e.nm, medal: e.b }); }
  const posts = (mem?.posts || []).filter(p => p.at >= from).sort((a, b) => b.at - a.at), cover = posts.find(p => p.kind !== "video" || (p.poster_size || 0) > 8000) || posts[0];
  if (cover) S.push({ s: 34, kind: "clip", head: cover.title || t("A new memory"), sub: posts.length > 1 ? t("New from {name}, with {n} more in Memories.", { name: cover.by || "?", n: word(posts.length - 1) }) : t("New in Memories, from {name}.", { name: cover.by || "?" }), clip: cover });
  if (games.length > 1) T(18, "count", t("{n} games on the books", { n: games.length }), t("{w} won, {l} lost.", { w, l }), rows.at(-1));
  S.sort((a, b) => b.s - a.s);
  // the briefs under the headline: no kind twice, nobody more than twice
  const used = {}, kinds = new Set(), pick = S.filter(e => { if (kinds.has(e.kind) || (e.nm && (used[e.nm] || 0) >= 2)) return false; kinds.add(e.kind); if (e.nm) used[e.nm] = (used[e.nm] || 0) + 1; return true; });
  return { label, games, split, w, l, lead: pick[0], briefs: pick.slice(1, 7), rows, brawls, out };
}
const FP = { head: "", sub: "" };   // the last headline, so a refresh in the background doesn't blank it
async function homeFront(d) {
  const [P, mc, mem] = await Promise.all([squadRows(), api("type=medal_case").catch(() => null), api("type=memories").catch(() => null), itemLib().catch(() => null)]);
  const box = $("#front"); if (!box?.isConnected || !P.length) return;
  paintHeat(P);
  const N = nightNews(P, mc, mem, legendStage(P, mc) && new Set(legendsNow(mc).slice(0, LEGEND_MORE + 1).map(e => e.key))); if (!N) { box.remove(); return; }
  const H = $("#fp-head"), mine = N.rows.filter(r => r.x.p.name === me()), lead = N.lead;
  if (H && SITE.head) { H.textContent = SITE.head.h; H.classList.remove("wait"); FP.head = SITE.head.h; $("#fp-sub").textContent = FP.sub = SITE.head.p || ""; }
  else if (H) { H.textContent = `${lead.head}.`; H.classList.remove("wait"); FP.head = H.textContent; $("#fp-sub").textContent = FP.sub = `${lead.sub} ${t(N.label === t("Last night") ? "The squad went {r} last night." : N.label === t("Today so far") ? "The squad is {r} today." : "The squad went {r} on {d}.", { r: `${N.w}–${N.l}`, d: N.label })}`; }
  const pic = e => e.medal ? `<span class="fp-stamp">${medalArt(e.medal.tier, "have", "", e.medal.cat, e.medal.id)}</span>` : e.clip ? memPic(e.clip).replace(/^<(\w+)/, '<$1 class="ready clip"') : e.r ? img(thumb(artOf(e.r.x.h, e.r), 420), heroOf(e.r.x.h, e.r.hero)[0] || "") : "";
  const href = e => e.medal ? `/medals/${e.medal.tier}` : e.clip ? "/memories" : matchHref(e.r.id, e.r.x.p.name);
  const art = $("#fp-art"), go = $("#fp-go"); if (art) { art.innerHTML = pic(lead); art.href = go.href = href(lead); go.hidden = false; go.textContent = t(lead.medal ? "See the medal" : lead.clip ? "Watch it" : "Open the game"); if (SITE.head) { go.hidden = !SITE.head.link; if (SITE.head.link) { art.href = go.href = SITE.head.link; go.textContent = t("Open"); } } }
  box.innerHTML = `<div class="fp-night"><h2>${esc(N.label)}</h2><p class="fp-score"><b class="w">${N.w}</b><i>–</i><b class="l">${N.l}</b></p>
      <ol class="fp-games">${N.games.map(a => { const r = a.slice().sort((x, y) => (y.rating ?? -1) - (x.rating ?? -1))[0], cls = N.split(a) ? "split" : resOf(a.find(scored) || a[0]);
        return `<li><a class="${cls}" href="${matchHref(r.id, r.x.p.name)}" ${tip(`<b>${esc(N.split(a) ? t("Squad against squad") : resTxt(a.find(scored) || a[0]))}</b> · ${esc(clockOf(r.start))}<br>${a.map(x => `${esc(x.x.p.name)}: ${esc(heroOf(x.x.h, x.hero)[0] || "?")} ${x.k}/${x.d}/${x.a}`).join("<br>")}`)} aria-label="${esc(`${N.split(a) ? t("Split") : resTxt(a[0])}, ${and(a.map(x => x.x.p.name))}`)}"><span class="fp-hero">${img(thumb(artOf(r.x.h, r), 110, 130), "")}</span><span class="fp-faces">${a.map(x => face(x.x.p.name, 40)).join("")}</span></a></li>`; }).join("")}</ol>
      ${N.brawls ? `<p class="fp-more">${esc(t(N.brawls === 1 ? "And a Street Brawl, which doesn't count towards the score." : "And {n} Street Brawls, which don't count towards the score.", { n: N.brawls }))}</p>` : ""}
      ${(ids => ids.length ? `<p class="fp-more">${esc(t(ids.length === 1 ? "And a game that doesn't count" : "And {n} games that don't count", { n: ids.length }))}${ids.length === 1 && offWhy(ids[0]) ? `: ${esc(offWhy(ids[0]))}` : ""}. ${ids.map((id, i) => `<a href="${matchHref(id)}">${esc(t(ids.length === 1 ? "Open it" : "Open {n}", { n: i + 1 }))}</a>`).join(" ")}</p>` : "")([...new Set(N.out.map(r => r.id))])}
      ${mine.length ? `<p class="fp-you">${face(me(), 56)}<span>${esc(t("You went"))} <b>${recTxt(recOf(mine))}</b>${(() => { const rp = [...mine, ...N.out.filter(r => r.x.p.name === me())].reduce((s, r) => s + (r.mode === 1 ? r.rp || 0 : 0), 0); return rp ? ` ${esc(t("and"))} <b class="${rp > 0 ? "up" : "down"}">${signed(rp)}</b> ${esc(t("rank points"))}` : ""; })()}</span></p>` : ""}</div>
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
// HATS: where each one sits, by picture. Everyone moves their own from their page (openHat), teacup all five on /winter
// ============================================================
const HAT_COLORS = [["#C9932B", "#FFF3D2"], ["#2B6FA8", "#E8F3FB"], ["#B0302F", "#FBEDEA"], ["#2F7A52", "#EAF6EE"], ["#7A4AA6", "#F3EAFB"], ["#1F8A8A", "#E3F5F4"], ["#31465A", "#F2F6F9"], ["#D9702E", "#FFF1E4"], ["#C2557F", "#FDEBF2"], ["#EDF2F6", "#B0302F"]];
let WSET = { hats: {}, can_edit: false }; try { WSET.hats = JSON.parse(store.get("ffx-hats") || "{}"); } catch (e) {}
const hatsTake = j => { const was = JSON.stringify(WSET.hats); WSET = j; const now = JSON.stringify(j.hats); store.set("ffx-hats", now === "{}" ? "" : now); if (was !== now) hatsRedraw(); return WSET; };
const winterReady = !WINTER ? Promise.resolve(WSET) : fetch("/winter/settings", { cache: "no-store" }).then(r => r.json()).then(j => j?.hats ? hatsTake(j) : WSET).catch(() => WSET);
const photoKey = url => { try { return decodeURIComponent(String(url || "").split("?")[0].split("/").pop()).replace(/\.\w+$/, "").replace(/[^\w&()' -]/g, "").slice(0, 60); } catch (e) { return ""; } };
// what somebody set for themselves ("zes/Haze_card") goes before what's set for the picture ("Haze_card"), and that before where its head is
function hatSpec(p, start = false) {
  const key = photoKey(p.photo) || "picture", has = k => !start && Object.hasOwn(WSET.hats, k) && WSET.hats[k], a = Object.hasOwn(HAT_AT, key) && HAT_AT[key], s = has(`${p.name}/${key}`) || has(key), own = Math.max(0, HAT_COLORS.findIndex(c => c[0] === (WCOLOR[p.name] || [])[0]));
  if (!a && !s) return { key, x: 50, y: 12, w: 60, r: 0, c: own, off: true };
  return { key, x: a?.[0] ?? 50, y: a?.[1] ?? 12, w: a?.[2] ?? 60, r: a?.[3] ?? 0, ...(s || {}), c: s?.c ?? own, off: !!s?.off };
}
const hatsRedraw = () => { view.querySelectorAll(".roster .op[data-who]").forEach(el => { const p = player(el.dataset.who); el.querySelector(".hatbox")?.remove(); if (p) el.insertAdjacentHTML("afterbegin", hatFor(p)); });
  const el = $(".pf-pic"), p = el && site?.players.find(x => x.id === view.dataset.file); if (p) { el.querySelector(".hatbox")?.remove(); el.insertAdjacentHTML("afterbegin", hatFor(p)); } };
function hatSvg(id, [c1, c2]) {
  const zig = y0 => `<path d="M6 ${y0}${Array.from({ length: 12 }, (_, i) => `l4.6 ${i % 2 ? 7 : -7}l4.6 ${i % 2 ? -7 : 7}`).join("")}" fill="none" stroke="${c2}" stroke-width="4" stroke-linejoin="round"/>`;
  return `<svg viewBox="0 0 120 96"><defs><clipPath id="${id}"><path d="M13 72C9 38 32 21 60 21s51 17 47 51z"/></clipPath><linearGradient id="${id}s" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity=".38"/><stop offset=".35" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-color="#000" stop-opacity=".34"/></linearGradient></defs>
    <g clip-path="url(#${id})"><path d="M0 0h120v96H0z" fill="${c1}"/><path d="${Array.from({ length: 15 }, (_, i) => `M${4 + i * 8} 16v60`).join("")}" stroke="#000" stroke-opacity=".13" stroke-width="2"/>${zig(48)}<path d="M0 0h120v96H0z" fill="url(#${id}s)"/></g>
    <g fill="${c2}"><circle cx="60" cy="15" r="11"/><circle cx="51" cy="12" r="6"/><circle cx="69" cy="12" r="6"/><circle cx="55" cy="21" r="6"/><circle cx="66" cy="21" r="6"/><circle cx="60" cy="6" r="6"/></g><path d="M52 20c5 5 13 5 17 0" stroke="#5F7F94" stroke-opacity=".45" stroke-width="2" fill="none"/>
    <rect x="6" y="64" width="108" height="25" rx="11" fill="${c2}"/><path d="${Array.from({ length: 13 }, (_, i) => `M${12 + i * 8} 67v19`).join("")}" stroke="#4F7087" stroke-opacity=".32" stroke-width="2.4" stroke-linecap="round"/><rect x="6" y="64" width="108" height="25" rx="11" fill="url(#${id}s)" opacity=".55"/></svg>`;
}
let hatN = 0;
// the hatbox lies exactly over the picture, so a hat sits on the same spot of it at every size
const hatHtml = (s, extra = "") => s.off ? "" : `<span class="hatbox"><span class="hat" aria-hidden="true" style="--hx:${s.x}%;--hy:${s.y}%;--hw:${s.w}%;--hr:${s.r}deg" ${extra}>${hatSvg(`hk${++hatN}`, HAT_COLORS[s.c] || HAT_COLORS[0])}</span></span>`;
const hatFor = p => WINTER ? hatHtml(hatSpec(p)) : "";
// ---- moving one ----
const HAT_R = { x: ["Left and right", -10, 110, "%"], y: ["Up and down", -15, 80, "%"], w: ["Size", 20, 130, "%"], r: ["Tilt", -90, 90, "°"] };
const hatKeep = s => ({ x: s.x, y: s.y, w: s.w, r: s.r, c: s.c, off: s.off });
const hatFrame = p => `<div class="frame"><div class="frame-in">${img(thumb(p.photo, 480, 640), p.name)}</div></div>`;
const hatGrip = (s, name) => hatHtml(s, `tabindex="0" role="group" aria-label="${esc(t("{name}'s hat: arrow keys move it", { name }))}"`).replace('aria-hidden="true" ', "").replace("</span></span>", `<i class="hwk-size" data-grip="size"></i><i class="hwk-turn" data-grip="turn"></i></span></span>`);
const hatRange = key => { const [l, a, b, u] = HAT_R[key]; return `<label class="hwk-r"><span>${esc(t(l))}</span><input type="range" min="${a}" max="${b}" step=".5" data-hr="${key}"><output data-ho="${key}" data-u="${u}"></output></label>`; };
const hatCols = () => `<div class="hwk-cols" role="group" aria-label="${esc(t("Colour"))}">${HAT_COLORS.map(([a, b], i) => `<button type="button" data-hc="${i}" style="--a:${a};--b:${b}" aria-label="${esc(t("Colour {n}", { n: i + 1 }))}"></button>`).join("")}</div>`;
// another hat (or none) on the picture that's already there
const hatSwap = (op, s, name) => { op.querySelector(".hatbox")?.remove(); op.insertAdjacentHTML("afterbegin", hatGrip(s, name)); };
async function hatPost(body) { const r = await fetch("/winter/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || noAnswer(r)); return hatsTake(j); }
// a hat under somebody's finger: press anywhere on the picture and drag. The corner makes it bigger, the handle on top tilts it, two
// fingers do both at once. `box` holds the picture and the controls, spec() is the hat being moved, moved() is told when it changed
function hatPad(box, op, spec, moved) {
  const P = new Map(), cl = (key, v) => Math.round(Math.max(HAT_R[key][1], Math.min(HAT_R[key][2], v)) * 2) / 2, turn = a => ((a + 180) % 360 + 360) % 360 - 180; let from = null;
  const place = () => { const s = spec(), el = op.querySelector(".hat"); if (el) for (const [k0, v] of [["--hx", `${s.x}%`], ["--hy", `${s.y}%`], ["--hw", `${s.w}%`], ["--hr", `${s.r}deg`]]) el.style.setProperty(k0, v);
    box.querySelectorAll("[data-hr]").forEach(i => { i.value = s[i.dataset.hr]; i.disabled = s.off; }); box.querySelectorAll("[data-ho]").forEach(o => { o.textContent = `${Math.round(s[o.dataset.ho])}${o.dataset.u}`; }); box.querySelectorAll("[data-hc]").forEach(b => { b.setAttribute("aria-pressed", String(Number(b.dataset.hc) === s.c)); b.disabled = s.off; }); moved(); };
  const begin = g => { const R = op.querySelector(".hatbox")?.getBoundingClientRect(); from = R && P.size ? { g, R, o: { ...spec() }, q: [...P.values()] } : null; };
  op.addEventListener("pointerdown", e => { if (e.button || spec().off) return; e.preventDefault(); op.querySelector(".hat").focus({ preventScroll: true }); op.setPointerCapture(e.pointerId); P.set(e.pointerId, [e.clientX, e.clientY]); if (P.size === 1) play("lift", { vol: .7 }); op.classList.add("drag"); begin(e.target.dataset?.grip); });
  op.addEventListener("pointermove", e => { if (!from || !P.has(e.pointerId)) return; P.set(e.pointerId, [e.clientX, e.clientY]);
    const s = spec(), { R, o, g, q } = from, [a, b] = [...P.values()], cx = R.left + R.width * o.x / 100, cy = R.top + R.height * o.y / 100, by = (x, y) => { s.x = cl("x", o.x + 100 * x / R.width); s.y = cl("y", o.y + 100 * y / R.height); };
    if (b) { const d = ([p, r]) => [Math.hypot(r[0] - p[0], r[1] - p[1]), Math.atan2(r[1] - p[1], r[0] - p[0])], [d0, a0] = d(q), [d1, a1] = d([a, b]); s.w = cl("w", o.w * d1 / Math.max(20, d0)); s.r = cl("r", turn(o.r + (a1 - a0) * 180 / Math.PI)); by((a[0] + b[0] - q[0][0] - q[1][0]) / 2, (a[1] + b[1] - q[0][1] - q[1][1]) / 2); }
    else if (g === "size") s.w = cl("w", o.w * Math.hypot(a[0] - cx, a[1] - cy) / Math.max(8, Math.hypot(q[0][0] - cx, q[0][1] - cy)));
    else if (g === "turn") s.r = cl("r", turn(o.r + (Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(q[0][1] - cy, q[0][0] - cx)) * 180 / Math.PI));
    else by(a[0] - q[0][0], a[1] - q[0][1]);
    place(); });
  const up = e => { if (!P.delete(e.pointerId)) return; begin(); if (!P.size) { op.classList.remove("drag"); play("place", { vol: .6 }); } }; op.addEventListener("pointerup", up); op.addEventListener("pointercancel", up);
  op.addEventListener("keydown", e => { const s = spec(), q = e.shiftKey ? 3 : .5, mv = { ArrowLeft: ["x", -q], ArrowRight: ["x", q], ArrowUp: ["y", -q], ArrowDown: ["y", q], "+": ["w", 1], "=": ["w", 1], "-": ["w", -1], "[": ["r", -2], "]": ["r", 2] }[e.key]; if (!mv || s.off || !e.target.closest(".hat")) return; e.preventDefault(); s[mv[0]] = cl(mv[0], s[mv[0]] + mv[1]); place(); });
  box.addEventListener("input", e => { const key = e.target.dataset?.hr; if (key) { spec()[key] = Number(e.target.value); place(); } });
  return place;
}
// ---- your own hat, in a window over your page ----
async function openHat(name) {
  await Promise.all([siteData(), winterReady, authReady]); const p = player(name), mine = me() === name; if (!p || !(mine && mayI("hats") || AUTH.user?.admin)) return;
  document.querySelector("dialog.hat-dlg")?.remove(); let S = { ...hatSpec(p) }; const was = JSON.stringify(hatKeep(S)); if (S.off) S.off = false;
  const dlg = document.createElement("dialog"); dlg.className = "hat-dlg"; dlg.setAttribute("aria-labelledby", "hat-h");
  dlg.innerHTML = `<button class="hat-x" type="button" data-shut aria-label="${esc(t("Close"))}">×</button><h2 id="hat-h">${esc(t(mine ? "Your hat" : "{n}'s hat", { n: name }))}</h2><p class="hat-p">${esc(t(matchMedia("(pointer:coarse)").matches ? "Drag it to where it belongs. Two fingers make it bigger and tilt it." : "Drag it to where it belongs. The red dot makes it bigger, the blue one tilts it."))}</p>
    <div class="hat-two"><div class="hat-stage"><div class="op hwk-op"></div></div>
      <div class="hat-side">${hatRange("w")}${hatRange("r")}${hatCols()}<div class="row"><button class="btn" type="button" data-off></button><button class="btn" type="button" data-start>${esc(t("Start over"))}</button></div></div></div>
    <div class="row hat-save"><button class="btn solid" type="button" data-save>${esc(t("Save"))}</button><button class="btn" type="button" data-shut>${esc(t("Leave it as it was"))}</button><span class="mem-msg" role="status"></span></div>`;
  document.body.append(dlg); const op = dlg.querySelector(".hwk-op"), save = dlg.querySelector("[data-save]"), msg = dlg.querySelector(".mem-msg"), dirty = () => JSON.stringify(hatKeep(S)) !== was;
  const place = hatPad(dlg, op, () => S, () => { save.disabled = !dirty(); });
  op.innerHTML = hatFrame(p); const draw = () => { hatSwap(op, S, name); dlg.querySelector("[data-off]").textContent = t(S.off ? "Put a hat on" : "Take it off"); place(); };
  dlg.addEventListener("click", async e => {
    if (e.target.closest("[data-shut]") || (e.target === dlg && !dirty())) return dlg.close();
    const c = e.target.closest("[data-hc]"); if (c) { S.c = Number(c.dataset.hc); return draw(); }
    if (e.target.closest("[data-off]")) { S.off = !S.off; return draw(); }
    if (e.target.closest("[data-start]")) { S = { ...hatSpec(p, true), c: S.c, off: false }; return draw(); }
    if (!e.target.closest("[data-save]")) return;
    save.disabled = true; msg.textContent = t("Saving…");
    try { await hatPost({ hats: { [`${name}/${S.key}`]: hatKeep(S) } }); play("save"); toast(t("Saved. Everyone sees it now.")); dlg.close(); pfHat(p); } catch (err) { msg.textContent = err.message; save.disabled = false; play("error"); }
  });
  dlg.addEventListener("close", () => dlg.remove()); draw(); dlg.showModal();
}
// ---- /winter: everybody's hat, and the snowball bench ----
async function viewWinter() {
  const head = lede => `<div class="head"><div><h1>${esc(t("Hats and snowballs"))}</h1><p class="lede">${esc(t(lede))}</p></div></div>`;
  view.innerHTML = head("Everybody's hat in one place. What you save here is what everyone sees.") + skeleton(2, 220);
  const [d] = await Promise.all([siteData(), winterReady, authReady]);
  if (!WSET.can_edit) { view.innerHTML = head("Everyone moves their own hat, from their own page.") + `<div class="row">${AUTH.user ? `<a class="btn solid" href="/p/${slug(me())}">${esc(t("Open my profile"))}</a>` : memberBtn()}</div>`; return; }
  const S = Object.fromEntries(d.players.map(p => [p.name, hatSpec(p)])), was = JSON.stringify(S); let cur = d.players.find(p => p.name === me())?.name || d.players[0].name, saved = was;
  view.innerHTML = head("Drag the hat to move it, the corner to resize it, the handle on top to tilt it. What you save is what everyone sees.") + `
    ${WSET.demo ? `<div class="note">${esc(t("Test site: what you save here stays on the test site."))}</div>` : ""}
    <div class="hwk"><div class="hwk-stage"><div class="op hwk-op" id="hwk-op"></div></div>
      <div class="hwk-side"><div class="who-pick" role="group" aria-label="${esc(t("Whose hat"))}">${d.players.map(p => `<button type="button" data-hwho="${esc(p.name)}">${face(p.name, 56)}<span>${esc(p.name)}</span></button>`).join("")}</div>
        <div id="hwk-ctl">${Object.keys(HAT_R).map(hatRange).join("")}${hatCols()}</div>
        <div class="row"><button class="btn" type="button" id="hwk-off"></button><button class="btn" type="button" id="hwk-reset">${esc(t("Back to how it was"))}</button></div>
        <div class="row hwk-save"><button class="btn solid" type="button" id="hwk-save">${esc(t("Save the hats"))}</button><span class="mem-msg" id="hwk-msg" role="status"></span></div></div></div>
    <h2 class="hwk-h">${esc(t("On the home page"))}</h2><div class="roster hwk-prev" id="hwk-prev"></div>
    <section class="df-card hwk-snow"><h3>${esc(t("Snowballs"))}</h3><div id="hwk-bans"></div></section>`;
  const P = nm => d.players.find(p => p.name === nm), op = $("#hwk-op");
  const place = hatPad(view.querySelector(".hwk"), op, () => S[cur], () => {
    const pv = view.querySelector(`#hwk-prev .op[data-pv="${CSS.escape(cur)}"]`); pv.querySelector(".hatbox")?.remove(); pv.insertAdjacentHTML("afterbegin", hatHtml(S[cur]));
    const dirty = JSON.stringify(S) !== saved; $("#hwk-save").disabled = !dirty; if (dirty) $("#hwk-msg").textContent = t("Not saved yet."); });
  const draw = () => { view.querySelectorAll("[data-hwho]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.hwho === cur))); if (op.dataset.of !== cur) { op.dataset.of = cur; op.innerHTML = hatFrame(P(cur)); } hatSwap(op, S[cur], cur); $("#hwk-off").textContent = t(S[cur].off ? "Put a hat on" : "Take the hat off"); place(); };
  $("#hwk-prev").innerHTML = d.players.map(p => `<div class="op" data-pv="${esc(p.name)}">${hatHtml(S[p.name])}${hatFrame(p)}<div class="plaque"><div class="op-name">${esc(p.name)}</div></div></div>`).join("");
  draw(); $("#hwk-msg").textContent = "";
  view.querySelector(".hwk-side").addEventListener("click", e => { const w = e.target.closest("[data-hwho]"); if (w) { cur = w.dataset.hwho; return draw(); } const c = e.target.closest("[data-hc]"); if (c) { S[cur].c = Number(c.dataset.hc); return draw(); } });
  $("#hwk-off").addEventListener("click", () => { S[cur].off = !S[cur].off; draw(); });
  $("#hwk-reset").addEventListener("click", () => { S[cur] = JSON.parse(was)[cur]; draw(); });
  $("#hwk-save").addEventListener("click", async () => { const msg = $("#hwk-msg"); msg.textContent = t("Saving…"); try { const old = JSON.parse(saved), hats = {}; for (const [nm, s] of Object.entries(S)) if (JSON.stringify(s) !== JSON.stringify(old[nm])) hats[`${nm}/${s.key}`] = hatKeep(s); await hatPost({ hats }); saved = JSON.stringify(S); place(); msg.textContent = t("Saved. Everyone sees it now."); play("save"); } catch (err) { msg.textContent = err.message; play("error"); } });
  const bans = async () => { await sbLoad(); const el = $("#hwk-bans"); if (!el) return; el.innerHTML = `${SB.bans.length ? SB.bans.map(b => `<p class="hwk-ban">${face(b.name, 56)}<span><b>${esc(b.name)}</b> ${esc(t("is out until {d}. {why}", { d: banTime(b), why: banWhy(b, true) }))}</span><button class="btn" type="button" data-unban="${esc(b.name)}">${esc(t("Let them throw again"))}</button></p>`).join("") : `<p>${esc(t("Nobody is banned right now."))}</p>`}<button class="btn link" type="button" id="hwk-zero">${esc(t("Set every count back to zero"))}</button>`; };
  $("#hwk-bans").addEventListener("click", async e => { const u = e.target.closest("[data-unban]"), z = e.target.closest("#hwk-zero"); if (z && z.dataset.sure !== "1") { z.dataset.sure = "1"; z.textContent = t("Sure? Press again"); return; } if (!u && !z) return; try { await hatPost(u ? { unban: u.dataset.unban } : { reset_hits: true }); await bans(); } catch (err) { toast(err.message); } });
  bans();
}

// ============================================================
// SNOWBALLS: signed-in only; every click's moment goes to the server, which spots auto clickers
// ============================================================
const SB = { on: false, hits: {}, bans: [], pend: {}, times: [], timer: 0 };
const banOf = nm => SB.bans.find(b => b.name === nm && b.until > Date.now());
const banTime = b => new Date(b.until).toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" });
const banWhy = (b, third) => b.why === "office" ? t("teacup said so.") : b.why === "fast" ? t("One click every {n} ms, which no finger can do.", { n: b.gap }) : t(third ? "Every click came {n} ms after the last." : "Your clicks came exactly {n} ms apart, over and over.", { n: n(b.gap) });
function splatPath() {
  const n0 = 13, pts = Array.from({ length: n0 }, (_, i) => { const a = (i + Math.random() * .5) / n0 * 6.283, r = i % 2 ? 24 + Math.random() * 6 : 34 + Math.random() * 13; return [50 + Math.cos(a) * r, 50 + Math.sin(a) * r]; });
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], f = v => v.map(x => x.toFixed(1)).join(" ");
  return `M${f(mid(pts[n0 - 1], pts[0]))}` + pts.map((p, i) => `Q${f(p)} ${f(mid(p, pts[(i + 1) % n0]))}`).join("") + "z";
}
const sbTake = j => { if (j?.hits) { SB.hits = j.hits; store.set("ffx-snow-hits", JSON.stringify(j.hits)); } if (j?.bans) SB.bans = j.bans; };
try { SB.hits = JSON.parse(store.get("ffx-snow-hits") || "{}"); } catch (e) {}   // last visit's count, until the server answers
async function sbLoad() { if (!WINTER) return; try { sbTake(await (await fetch("/snowballs", { cache: "no-store" })).json()); } catch (e) {} sbTally(); sbButton(); }
function sbButton() { const b = $("#sb-go"), ban = banOf(me()); if (!b) return; b.classList.toggle("banned", !!ban); b.setAttribute("aria-pressed", String(SB.on)); b.textContent = ban ? t("Banned for {n} h", { n: Math.max(1, Math.ceil((ban.until - Date.now()) / 36e5)) }) : t(SB.on ? "Stop throwing" : "Throw snowballs"); }
function sbTally() {
  const el = $("#sb-tally"); if (!el || !site) return;
  const count = nm => Object.values(SB.hits[nm] || {}).reduce((a, x) => a + x, 0), bans = SB.bans.filter(b => b.until > Date.now()), thrown = {};
  for (const m of Object.values(SB.hits)) for (const [nm, c] of Object.entries(m)) thrown[nm] = (thrown[nm] || 0) + c;
  const most = Math.max(0, ...Object.values(thrown)), arms = Object.keys(thrown).filter(nm => thrown[nm] === most).sort();   // equal means equal: all of them
  el.innerHTML = `<b>${esc(t("Snowballs taken"))}</b>${site.players.map(p => { const by = Object.entries(SB.hits[p.name] || {}).sort((a, b) => b[1] - a[1]); return `<span ${by.length ? tip(by.map(([nm, x]) => `${esc(nm)} <b>${n(x)}</b>`).join("<br>")) : ""}>${face(p.name, 56)}<i>${esc(p.name)}</i><b>${n(count(p.name))}</b></span>`; }).join("")}${most ? `<em>${esc(arms.length > 1 ? t("{names} throw the most: {n} each", { names: and(arms), n: n(most) }) : t("{name} throws the most: {n}", { name: arms[0], n: n(most) }))}</em>` : ""}${bans.map(b => `<em class="sb-ban">${esc(t(b.why === "office" ? "{name} sits out until {d}, by order of the office" : "{name} is banned until {d} for using an auto clicker", { name: b.name, d: banTime(b) }))}</em>`).join("")}`;
}
async function sbFlush() {
  const hits = SB.pend, times = SB.times; SB.pend = {}; SB.times = []; SB.timer = 0; if (!times.length) return;
  try {
    const r = await fetch("/snowballs", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hits, times }) }), j = await r.json();
    if (r.status === 401) { sbSet(false); AUTH.user = null; meChip(); return needSquad(t("Only the five of us can throw snowballs.")); }
    if (!SB.times.length || (j.bans || []).some(b => b.name === me())) sbTake(j); else SB.bans = j.bans || SB.bans;
    const ban = banOf(me()); if (ban) { sbSet(false); sbBanned(ban); }
    sbTally(); sbButton();
  } catch (e) {}
}
function sbBanned(b) {
  document.querySelector("dialog.sb-dlg")?.remove(); const d = document.createElement("dialog"); d.className = "sb-dlg";
  d.innerHTML = `<h2>${esc(t(b.why === "office" ? "You're on the bench" : "Caught cheating in a snowball fight"))}</h2><p>${esc(b.why === "office" ? t("teacup has you sitting this one out.") : `${banWhy(b)} ${t("That's a machine, so you're out for 24 hours, and what it threw doesn't count.")}`)}</p><p><b>${esc(t("You can throw again {d}.", { d: banTime(b) }))}</b></p><button class="btn solid" type="button">${esc(t("Fair enough"))}</button>`;
  document.body.append(d); d.addEventListener("click", e => { if (e.target === d || e.target.closest("button")) d.close(); }); d.addEventListener("close", () => d.remove()); d.showModal();
}
async function sbToggle() {
  if (SB.on) return sbSet(false);
  const go = $("#sb-go"); if (go) go.textContent = t("Packing snow…");
  await Promise.all([authReady, winterReady]); sbButton();
  if (!await needSquad(t("Only the five of us can throw snowballs."))) return; if (!mayI("snow")) { sbButton(); return toast(notYours()); }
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
    play("snow", { rate: .94 + Math.random() * .12 });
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
  SB.times.push(performance.timeOrigin + e.timeStamp); play("throw", { rate: .92 + Math.random() * .16 }); sbThrow(e.clientX, e.clientY, e.target);
}, true);
document.addEventListener("keydown", e => { if (e.key === "Escape" && SB.on) sbSet(false); });
addEventListener("pagehide", () => { if (SB.timer) sbFlush(); });

// ============================================================
// THE CLIP VIEWER: play, then on to the next with the arrows, a swipe or the strip underneath
// ============================================================
function memOpen(p, after, posts = [p]) {
  if (!p) return;
  let i = Math.max(0, posts.findIndex(x => x.id === p.id)), dlg = $("#mem-lb");
  if (!dlg) { dlg = document.createElement("dialog"); dlg.id = "mem-lb"; dlg.className = "mem-lb"; document.body.appendChild(dlg); dlg.addEventListener("close", () => { dlg.innerHTML = ""; dlg.onkeydown = null; hush(false); }); }
  const canPost = mayI("mem_post"), keys = {}, many = posts.length > 1;
  const arrow = (d, l) => `<button class="lb-nav ${d < 0 ? "prev" : "next"}" type="button" data-go="${d}" aria-label="${esc(t(l))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d < 0 ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"}"/></svg></button>`;
  const draw = () => {
    const q = posts[i], src = memSrc(q), wide = (q.with || []);
    dlg.innerHTML = `<div class="mem-stage">${q.kind === "video" ? `<video src="${esc(src)}" controls autoplay playsinline ${memCoverSrc(q) ? `poster="${esc(memCoverSrc(q))}"` : ""}></video>` : `<img src="${esc(src)}" alt="${esc(q.title || "")}">`}${many ? arrow(-1, "Previous") + arrow(1, "Next") : ""}</div>
      <div class="lb-bar"><span class="lb-what"><b ${q.title ? `data-own="mem:${esc(q.id)}"` : ""}>${esc(q.title || t("Untitled"))}</b><span class="lb-with">${wide.map(nm => face(nm, 48)).join("")}<span>${esc([wide.join(", "), day(q.when || q.at), q.by ? t("posted by {name}", { name: q.by }) : ""].filter(Boolean).join(" · "))}</span></span></span>
        <span class="row">${many ? `<span class="lb-n">${i + 1} / ${posts.length}</span>` : ""}<a href="${esc(src)}" download target="_blank" rel="noopener">${esc(t("Download"))}</a>${memState.admin ? `<button class="lb-close" type="button" data-lbdel>${esc(t("Delete"))}</button>` : ""}<button class="lb-close" type="button" data-lbclose>${esc(t("Close"))}</button></span></div>
      <div class="lb-extra">${q.match_id ? `<a class="lb-game" href="${matchHref(q.match_id)}">${esc(t("Open the game"))}</a>` : ""}
        ${canPost && site ? `<label class="lb-link"><span>${esc(t("From which game?"))}</span><select data-lblink>${memGameOptions(site, q.match_id || "")}</select></label>` : ""}
        ${canPost && !q.local && EVENT.to * 1000 > Date.now() && (q.when || q.at) >= EVENT.from ? `<label class="lb-ev"><input type="checkbox" data-lbev ${q.event ? "checked" : ""}> ${esc(t("Winter event memory"))}</label>` : ""}
        ${q.kind === "video" && !q.local && (memState.admin || (AUTH.user && AUTH.user.name === q.by)) ? `<button class="lb-close" type="button" data-lbcover>${esc(t("Use this frame as the cover"))}</button>` : ""}</div>
      ${many ? `<div class="lb-strip">${posts.map((x, j) => `<button type="button" data-at="${j}" ${j === i ? 'aria-current="true"' : ""} aria-label="${esc(x.title || t("Untitled"))}">${memCoverSrc(x) ? memPic(x) : ""}</button>`).join("")}</div>` : ""}`;
    wire(q); const cur = dlg.querySelector(".lb-strip [aria-current]"), st = dlg.querySelector(".lb-strip"); if (cur && st) st.scrollLeft = cur.offsetLeft - st.clientWidth / 2 + cur.clientWidth / 2;
  };
  const go = d => { i = (i + d + posts.length) % posts.length; draw(); (dlg.querySelector(`[data-go="${d}"]`) || dlg).focus({ preventScroll: true }); };
  const wire = q => {
    dlg.querySelector("[data-lblink]")?.addEventListener("change", async e => { const sel = e.target; sel.disabled = true; try { const r = await memPost(`type=memory_link&id=${encodeURIComponent(q.id)}`, JSON.stringify({ match_id: sel.value }), { "Content-Type": "application/json", ...keys }); q.match_id = r.post?.match_id; forget("type=memories"); after?.(); } catch (err) { toast(err.message); } sel.disabled = false; });
    dlg.querySelector("[data-lbev]")?.addEventListener("change", async e => { const b = e.target; b.disabled = true; try { const r = await memPost(`type=memory_link&id=${encodeURIComponent(q.id)}`, JSON.stringify({ event: b.checked }), { "Content-Type": "application/json", ...keys }); q.event = r.post?.event; forget("type=memories"); after?.(); } catch (err) { b.checked = !b.checked; toast(err.message); } b.disabled = false; });
    dlg.querySelector("[data-lbcover]")?.addEventListener("click", async e => {
      const b = e.currentTarget, v = dlg.querySelector("video"); if (!v?.videoWidth) return; v.pause(); b.disabled = true;
      try { const k0 = Math.min(1, 960 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement("canvas"); c.width = Math.round(v.videoWidth * k0); c.height = Math.round(v.videoHeight * k0); c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        const blob = await new Promise(r => c.toBlob(r, "image/jpeg", .84)), r = await memPost(`type=memory_poster&replace=1&id=${encodeURIComponent(q.id)}`, blob, { "Content-Type": "image/jpeg", ...keys }); q.poster = true; q.cover_v = r.cover_v; forget("type=memories"); after?.(); b.textContent = t("Cover saved"); }
      catch (err) { b.disabled = false; toast(err.message); }
    });
    dlg.querySelector("[data-lbdel]")?.addEventListener("click", async e => { const b = e.currentTarget; if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = t("Sure? Delete for good"); return; } b.disabled = true; try { await memPost(`type=memory_delete&id=${encodeURIComponent(q.id)}`, null, {}); dlg.close(); after?.(); } catch (err) { b.textContent = err.message; } });
  };
  dlg.onclick = e => { if (e.target === dlg || e.target.closest("[data-lbclose]") || e.target.closest(".lb-game")) return dlg.close(); const g = e.target.closest("[data-go]"); if (g) return go(Number(g.dataset.go)); const a = e.target.closest("[data-at]"); if (a) { i = Number(a.dataset.at); draw(); } };
  dlg.onkeydown = e => { if (!many || e.target.matches("select,input")) return; if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); go(e.key === "ArrowRight" ? 1 : -1); } };
  // a sideways swipe on the picture (not on the video's own controls)
  let sx = null; dlg.ontouchstart = e => { const s = e.target.closest(".mem-stage"); sx = s && e.touches.length === 1 && e.touches[0].clientY < s.getBoundingClientRect().bottom - 60 ? [e.touches[0].clientX, e.touches[0].clientY] : null; };
  dlg.ontouchend = e => { if (!sx || !many) return; const x = e.changedTouches[0].clientX - sx[0], y = e.changedTouches[0].clientY - sx[1]; if (Math.abs(x) > 60 && Math.abs(x) > 2 * Math.abs(y)) go(x < 0 ? 1 : -1); sx = null; };
  draw(); if (!dlg.open) dlg.showModal(); hush(true);
}

// ============================================================
// THE YEARBOOK AS A BOOK (/yearbook/book, /yearbook/2026/book): real pages that turn (page-flip)
// ============================================================
async function viewBook(year = 0) {
  const me = token; YB.given = year; const back = (href, txt) => `<div class="head bk0"><a class="back" href="${href}">${esc(t(txt))}</a></div>`;
  view.innerHTML = `${back("/yearbook", "Back to the Yearbook")}<div class="book-wrap">${YB.air ? "" : skeleton(1, 460)}</div>`;
  const [d, A, St] = await Promise.all([siteData(), api(`type=almanac${year ? `&year=${year}` : ""}`, 300000), lib("page-flip.js", () => window.St), authReady]).catch(e => { ybDrop(); throw e; }), S = (almInks(A), A.squad), { notes: N } = await ybSoon(A.year, 1500); if (Object.keys(N).length) await ybFonts(N);
  const wrap = $(".book-wrap"); if (!wrap || me !== token) return ybDrop(); if (ybShut(A)) view.querySelector(".bk0").outerHTML = back("/yearbook", "Put it back on the shelf");
  const P = d.players.map(p => A.players.find(x => x.name === p.name)).filter(Boolean), Y = A.year, mon = Math.max(...S.months.map(m => m.total), 1), aw = A.awards || [], mine = nm => aw.find(a => !a.shame && a.who.includes(nm)) || aw.find(a => a.who.includes(nm));
  const phone = wrap.clientWidth < 640, W = Math.round(Math.min(520, phone ? wrap.clientWidth - 8 : (wrap.clientWidth - 30) / 2)), H = Math.round(W * 1.36), per = phone ? 5 : 7;
  let no = 0; const page = (cls, html) => `<div class="bp ${cls}" ${/p-cover/.test(cls) ? 'data-density="hard"' : ""}><div class="bp-in">${html}${/p-cover|p-blank|p-ends/.test(cls) ? "" : `<span class="bp-no">${++no}</span>`}</div></div>`;
  const ln = (l, v) => `<li><span>${esc(l)}</span><b>${L(esc(v))}</b></li>`, game = (g, l) => g ? `<a class="bp-game" href="${matchHref(g.id)}" data-out><span>${img(thumb(g.won ? g.gloat : g.crit, 200), g.hero)}</span><i>${esc(l)}</i><b>${g.rating != null ? pc1(g.rating) : "—"}</b><small>${esc(g.hero)} ${g.k}/${g.d}/${g.a}, ${esc(almDay(g.start))}</small></a>` : "";
  const pages = [
    page("p-cover p-front", `<span class="cv-rule"></span><h1>${esc(t("The Fairfax Yearbook"))}</h1><b class="cv-year">${Y}</b><span class="cv-crew">${P.map(p => img(thumb(p.photo, 200, 240), p.name)).join("")}</span><small>${esc(t("Property of teacup, elyas, SamaBv, zes and ali"))}</small>`),
    phone ? "" : page("p-ends", ""),
    page("p-title", `<h2>${esc(t("What we did in {y}", { y: Y }))}</h2><p class="bp-huge">${n(S.games)}</p><p class="bp-cap">${esc(t("games between the five of us"))}</p><ul class="bp-lines">${ln(t("Hours"), n(S.hours))}${ln(t("Won and lost"), `${n(S.wins)}–${n(S.losses)}`)}${ln(t("Kills"), n(S.k))}${ln(t("Assists"), n(S.a))}${ln(t("MVPs"), n(S.mvps))}${ln(t("Medals"), n(S.medals))}</ul>${phone ? "" : `<figure class="bp-class"><div>${P.map(p => img(thumb(p.photo, 260, 320), p.name)).join("")}</div><figcaption>${esc(t("The class of {y}", { y: Y }))}</figcaption></figure>`}`),
    page("p-months", `<h2>${esc(t("Month by month"))}</h2><div class="bp-bars">${S.months.map(m => `<span><i style="height:${(100 * m.total / mon).toFixed(1)}%"></i><b>${m.total || ""}</b><small>${ALM_MON[m.m]}</small></span>`).join("")}</div><p class="bp-note">${esc(t("Busiest: {m}, with {n} games.", { m: ALM_MON[S.months.reduce((a, b) => b.total > a.total ? b : a).m], n: mon }))}</p>`),
    page("p-duos", `<h2>${esc(t("Who ran with whom"))}</h2><ul class="bp-aw">${S.pairs.slice().sort((a, b) => b.games - a.games).slice(0, phone ? 6 : 8).map(x => `<li><span class="bp-2">${face(x.a, 64)}${face(x.b, 64)}</span><span><b>${esc(`${x.a} & ${x.b}`)}</b><small>${esc(t("{n} games, {w} won", { n: x.games, w: almPct(x.wr) }))}</small></span></li>`).join("")}</ul>`),
    ...P.flatMap(p => { const a = mine(p.name), top = p.heroes.slice(0, 3), x = N[p.name], fit = x && ybFit(x, W * .82, H * (phone ? .66 : .3)), note = x ? `<p class="yn-tx ${ybCls(x)}" dir="auto" data-own="note:${esc(p.name)}" style="--ts:${fit.s}px">${esc(x.text)}</p>` : "", pw = x ? Math.max(38, Math.min(70, 80 * (H - W * .19 - (a ? 138 : 110) * W / 520 - fit.h) / (W * .82))) : 0; return [
      page(`p-photo ${x && !phone ? "noted" : ""}`, `<span class="bp-photo" style="--pc:${esc(p.color)};--pw:${pw.toFixed(1)}%">${img(thumb(p.photo, 520, 640), p.name)}</span><h2>${esc(p.name)}</h2>${a ? `<p class="bp-quote">${esc(t("Voted {x}", { x: a.title }))}</p>` : ""}<p class="bp-cap">${esc(p.peak ? t("Best rank: {r}", { r: p.peak }) : "")}</p>${phone ? "" : note}`),
      ...(x && phone ? [page("p-hand", `${note}<span class="bp-by yn-tx ${ybCls(x)}">${esc(p.name)}</span>`)] : []),
      page("p-stats", `<ul class="bp-lines">${ln(t("Games"), n(p.games))}${ln(t("Won"), almPct(p.wr))}${ln(t("Hours"), n(Math.round(p.hours)))}${ln(t("Kills, deaths, assists"), `${almK(p.k)} / ${almK(p.d)} / ${almK(p.a)}`)}${ln(t("Longest winning run"), n(p.win_streak?.n || 0))}${p.best_mate ? ln(t("Best with"), `${p.best_mate.name}, ${almPct(p.best_mate.wr)}`) : ""}${p.fav_hour != null ? ln(t("Usually on at"), almHour(p.fav_hour)) : ""}</ul>
        <div class="bp-heroes">${top.map(h => `<span>${img(thumb(h.card, 150, 180), h.hero)}<b>${esc(h.hero)}</b><small>${esc(t("{n} games", { n: h.games }))}</small></span>`).join("")}</div><div class="bp-games">${game(p.best_game, t("Best"))}${game(p.worst_game, t("Worst"))}</div>`)]; }),
    ...Array.from({ length: Math.max(1, Math.ceil(aw.length / per)) }, (_, k0) => page("p-awards", `<h2>${esc(t(k0 ? "And the rest" : "Superlatives"))}</h2><ul class="bp-aw">${aw.slice(k0 * per, k0 * per + per).map(a => `<li>${a.who[0] ? face(a.who[0], 64) : ""}<span><b>${esc(a.title)}</b><small>${esc(`${and(a.who)}, ${a.big}`)}</small></span></li>`).join("")}</ul>`)),
    page("p-sign", `<h2>${esc(t("Same time next year"))}</h2><div class="bp-sign">${P.map((p, i) => `<span class="yn-tx ${ybCls(N[p.name])}" style="--i:${i}">${esc(p.name)}</span>`).join("")}</div><p class="bp-note">${esc(t("{n} games together, {w} of them won.", { n: n(S.together), w: n(S.together_wins) }))}</p>`),
    phone ? "" : page("p-ends", ""),
    page("p-cover p-back", `<span class="cv-rule"></span><b class="cv-year">${Y}</b>`)
  ].filter(Boolean);
  if (!phone && pages.length % 2) pages.splice(-2, 0, page("p-blank", ""));
  wrap.innerHTML = `<div class="book-mid" style="width:${phone ? W : 2 * W}px"><div class="book" id="book">${pages.join("")}</div></div><div class="book-nav"><button class="btn" type="button" data-pg="-1">${esc(t("Turn back"))}</button><span id="book-at" role="status"></span><button class="btn solid" type="button" data-pg="1">${esc(t("Turn the page"))}</button></div>`;
  const flip = new St.PageFlip($("#book"), { width: W, height: H, size: "fixed", showCover: true, usePortrait: true, maxShadowOpacity: .45, flippingTime: calm() ? 1 : 850, useMouseEvents: false, showPageCorners: !calm() });
  flip.loadFromHTML(wrap.querySelectorAll(".bp"));
  // a closed book lies in the middle; the halves move apart as it's opened
  const mid = wrap.querySelector(".book-mid"), last = flip.getPageCount() - 1, sit = i => { if (!phone) mid.style.transform = i <= 0 ? "translateX(-25%)" : i >= last ? "translateX(25%)" : ""; }, turn = d => { const i = flip.getCurrentPageIndex(); sit(d > 0 ? (i === 0 ? 1 : i + 2) : i <= 2 ? 0 : i - 2); d > 0 ? flip.flipNext() : flip.flipPrev(); };
  mid.style.transition = "none"; sit(0); mid.offsetWidth; mid.style.transition = "";
  const at = () => { sit(flip.getCurrentPageIndex()); $("#book-at").textContent = t("Page {a} of {b}", { a: flip.getCurrentPageIndex() + 1, b: flip.getPageCount() }); wrap.querySelector('[data-pg="-1"]').disabled = flip.getCurrentPageIndex() === 0; wrap.querySelector('[data-pg="1"]').disabled = flip.getCurrentPageIndex() >= flip.getPageCount() - 1; };
  at(); flip.on("flip", at); flip.on("changeState", e => { if (e.data === "flipping") play("page"); });
  // A click on the right page turns on, one on the left page turns back; the buttons and arrow keys do too. Pulling at a page does nothing
  const book = $("#book"); let down = null;
  wrap.addEventListener("pointerdown", e => { down = [e.clientX, e.clientY]; }); wrap.addEventListener("dragstart", e => e.preventDefault());
  wrap.addEventListener("click", e => {
    const b = e.target.closest("[data-pg]"); if (b) { sfxCtx(); return turn(Number(b.dataset.pg)); }
    if (!e.target.closest(".bp") || e.target.closest("a,button") || (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 8) || flip.getState() === "flipping") return;
    const r = book.getBoundingClientRect(), i = flip.getCurrentPageIndex(), d = i === 0 ? 1 : i >= last ? -1 : e.clientX < r.left + r.width / 2 ? -1 : 1; sfxCtx(); turn(d);
  });
  // under the mouse a corner still lifts a little
  if (!phone) book.addEventListener("pointermove", e => { if (e.pointerType === "mouse" && !e.buttons) { const r = book.getBoundingClientRect(); flip.userMove({ x: e.clientX - r.left, y: e.clientY - r.top }, false); } });
  const key = e => { if (!wrap.isConnected) return document.removeEventListener("keydown", key); if (document.querySelector("dialog[open]")) return; if (e.key === "ArrowRight") turn(1); if (e.key === "ArrowLeft") turn(-1); }; document.addEventListener("keydown", key);
  // the whole book and its buttons in sight, as far as the screen allows
  { const a = wrap.getBoundingClientRect(), off = Math.min(a.bottom + 14 - innerHeight, a.top - 10); if (off > 0) scrollBy({ top: off, behavior: "instant" }); }
  // straight from the shelf: it's laid down here and opens
  if (YB.air) await ybLand(phone ? mid : { getBoundingClientRect: () => { const r = mid.getBoundingClientRect(); return { left: r.left + r.width / 2, top: r.top, width: r.width / 2, height: r.height }; } });
  if (YB.unfold) { YB.unfold = false; setTimeout(() => { if (wrap.isConnected && flip.getCurrentPageIndex() === 0) turn(1); }, calm() ? 0 : 380); }
}

// ============================================================
// MOVING BETWEEN PAGES: the new sheet slides in over the one that lay there, and the picture you clicked flies to its place on it
// ============================================================
// Only the sheet and that one picture move. Nothing is photographed first (that's what made the browser's own page turns
// stop for a moment), so it starts as soon as the new page is there.
function turnTo(draw, from) {
  if (calm() || document.hidden || !view.animate) return draw();
  const under = document.createElement("div"); under.className = "sheet under"; under.setAttribute("aria-hidden", "true");
  Object.assign(under.style, { left: `${view.offsetLeft}px`, top: `${view.offsetTop}px`, width: `${view.offsetWidth}px`, height: `${Math.min(view.offsetHeight, innerHeight + 300)}px` });
  // the picture under the finger: the biggest one in what was clicked
  const card = from?.closest?.(".slip,.op,.gc,.fp-brief,.ch-card,.fp-games a,.lgs-in"), spot = card?.querySelector(".frame,.fan,.gc-art,.fp-pic,.ch-art,.fp-hero,.lgs-art"), pic = spot && [...spot.querySelectorAll("img")].filter(x => x.naturalWidth && x.clientWidth > 30).sort((x, y) => y.clientWidth - x.clientWidth)[0];
  const a = pic?.getBoundingClientRect(); let fly = null, moved = false;
  if (a && a.bottom > 0 && a.top < innerHeight) {
    const c = getComputedStyle(pic); fly = document.createElement("img"); fly.src = pic.currentSrc || pic.src; fly.alt = ""; fly.className = "flying"; Object.assign(fly.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px`, objectFit: c.objectFit, objectPosition: c.objectPosition }); document.body.append(fly);
  }
  const land = () => {
    const box = view.querySelector(".mx-banner,.file .frame"); if (!box) return;
    // the same hero on the new page (it may be another picture of them, or a small one); if they aren't there, off to the middle
    const who = u => decodeURIComponent(u || "").split("/").pop().replace(/_*(card|gloat|critical).*$|[-.].*$/i, "").toLowerCase(), all = [...box.querySelectorAll("img")], to = all.find(x => x.src === fly.src) || all.find(x => who(x.src) === who(fly.src)) || box, b = to.getBoundingClientRect(), slid = new DOMMatrixReadOnly(getComputedStyle(view).transform).m41, f = fly; fly = null; if (!b.width) return f.remove();
    const x = b.left - slid + b.width / 2 - a.left - a.width / 2, y = b.top + b.height / 2 - a.top - a.height / 2, k = to === box ? 1 : b.height / a.height, how = { duration: 380, easing: "cubic-bezier(.3,.9,.3,1)" };
    f.animate([{ transform: "none" }, { transform: `translate(${x}px,${y}px) scale(${k})` }], { ...how, fill: "forwards" }).finished.catch(() => {}).finally(() => f.remove());
    if (to === box) f.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: "forwards" }); else to.animate([{ opacity: 0 }, { opacity: 0, offset: .7 }, { opacity: 1, offset: .9 }, { opacity: 1 }], how.duration);
  };
  const look = () => {
    if (fly) land();
    if (!moved) { moved = true; view.before(under); view.getAnimations().forEach(x => x.id === "turn" && x.cancel()); view.animate([{ opacity: 0, transform: "translateX(34px)" }, { opacity: 1, transform: "none" }], { id: "turn", duration: 360, easing: "cubic-bezier(.2,.8,.2,1)" }).finished.catch(() => {}).finally(() => under.remove()); }
    if (!fly) mo.disconnect();
  };
  const mo = new MutationObserver(look); mo.observe(view, { childList: true });
  setTimeout(() => { mo.disconnect(); if (fly) { const f = fly; fly = null; f.animate([{ opacity: 1 }, { opacity: 0 }], 200).finished.catch(() => {}).finally(() => f.remove()); } }, 1200);
  draw();
}
