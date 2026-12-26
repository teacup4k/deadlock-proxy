// ============================================================
// A NEW LEGENDARY: it takes the stage at the top of the home page for five days, or until somebody earns the next one. The others from
// the same days stand below it, each with their own medal, hero and game; a press puts one of them on the stage instead
// ============================================================
const LEGEND_DAYS = rule("legend_days", 5), LEGEND_MORE = rule("legend_more", 4);
const legendsNow = mc => (mc?.badges || []).filter(b => b.tier === "legendary").flatMap(b => Object.entries(b.players || {}).filter(([, v]) => v.first_time > Date.now() / 1000 - LEGEND_DAYS * 86400).map(([nm, v]) => ({ b, nm, at: v.first_time, match: v.first_match || null, key: `${b.id}:${nm}` }))).sort((a, b) => b.at - a.at);
// room is kept for it while the page loads, when it was there last time
const legendWait = () => { const w = Number(store.get("ffx-legend-until")) || 0; return w > Date.now() / 1000 ? `<section class="lgs wait" id="legend" aria-hidden="true" ${Number(store.get("ffx-legend-h")) ? `style="min-height:${Math.min(1700, Number(store.get("ffx-legend-h")))}px"` : ""}></section>` : `<section class="lgs" id="legend" hidden></section>`; };
// the game it was earned in, the hero (always gloating here, whoever won: this is a party) and when that was
function legendGame(P, e) {
  const x = P.find(q => q.p.name === e.nm), row = x && (x.rows.find(r => String(r.id) === String(e.match)) || x.rows.filter(r => r.start <= e.at + 5).sort((a, b) => b.start - a.start)[0]) || null, hero = row && x.h.heroes[row.hero] || [], now = nightOf(Date.now() / 1000), at = nightOf(e.at);
  return { row, hero: hero[0] || "", art: hero[2] || hero[1] || photoOf(e.nm), when: at === now ? t("Today") : at === now - 1 ? t("Yesterday") : new Date(e.at * 1000).toLocaleDateString("en-GB", { weekday: "long" }) };
}
let lgRing = null;   // the fanfare that is playing: the next one takes over, they never pile up
const LG_GOLD = [[0, "#C08A2A"], [.16, "#FFE59A"], [.27, "#FFFBE6"], [.4, "#E3B04A"], [.52, "#B8781F"], [.68, "#FFE9A8"], [.78, "#FFF8DC"], [1, "#C08A2A"]];
const legendLine = g => g.row ? `${esc(g.when)}, ${esc(t("as {h}", { h: g.hero || "?" }))}, <span class="nb">${g.row.k}/${g.row.d}/${g.row.a}</span>` : esc(g.when);
function legendCard(P, e, up) {   // `up`: who stands above this one already
  const g = legendGame(P, e), again = up.some(o => o.nm === e.nm), mate = up.find(o => o.match && String(o.match) === String(e.match));
  return `<div class="lgc-w" style="--i:${up.length - 1}"><canvas class="lgc-glow" aria-hidden="true"></canvas><button type="button" class="lgc" data-lgc="${esc(e.key)}" data-quiet aria-label="${esc(t("{n}, {m}: put it on the stage", { n: e.nm, m: medalName(e.b.id, e.b.name) }))}"><span class="lgc-art" aria-hidden="true">${g.art ? img(thumb(g.art, 420), "") : ""}</span><canvas class="lgc-gold" aria-hidden="true"></canvas><span class="lgc-st">${holo(medalArt("legendary", "have", "", e.b.cat, e.b.id))}</span>
    <span class="lgc-t"><span class="lgc-n">${face(e.nm, 64)}${esc(again ? t("{n} again", { n: e.nm }) : e.nm)}</span><b>${esc(medalName(e.b.id, e.b.name))}</b><span class="lgc-h">${esc(medalHow(e.b.id, e.b.how))}</span><span class="lgc-g">${legendLine(g)}${mate ? ` <i>${esc(mate.nm === e.nm ? t("in the same game") : t("in the same game as {n}", { n: mate.nm }))}</i>` : ""}</span></span></button></div>`;
}
function legendStage(P, mc, want = "") {
  const el = $("#legend"), L0 = legendsNow(mc), top = L0[0]; if (!el) return null;
  if (!top) { store.set("ffx-legend-until", ""); el.remove(); return null; }
  const until = top.at + LEGEND_DAYS * 86400; store.set("ffx-legend-until", String(Math.round(until)));
  view.querySelectorAll(".roster .op").forEach(o => o.classList.toggle("lgd", L0.some(x => x.nm === o.dataset.who)));
  const all = L0.map(x => x.key).join(); if (!want && el.dataset.all === all) return top;   // already up: a refresh in the background doesn't restart it
  const e = L0.find(x => x.key === want) || top, others = L0.filter(x => x !== e), rest = others.slice(0, LEGEND_MORE), g = legendGame(P, e), row = g.row, holders = e.b.holders, seen = !!want || FRAMED || !rule("curtain", 1) || store.get("ffx-legend-seen") === top.key;
  const names = [...new Set(rest.map(x => x.nm === e.nm ? t("{n} again", { n: x.nm }) : x.nm))].join(", ").replace(/, ([^,]*)$/, ` ${t("and")} $1`);
  el.dataset.all = all; el.hidden = false; el.style.minHeight = ""; el.className = `lgs ${want ? "swap" : seen ? "" : "veiled"}`; el.removeAttribute("aria-hidden"); el.setAttribute("aria-label", t("A new legendary medal"));
  el.innerHTML = `<canvas class="lgs-glow" aria-hidden="true"></canvas><div class="lgs-in"><div class="lgs-top"><span class="lgs-art" aria-hidden="true">${g.art ? img(thumb(g.art, 420), "") : ""}</span><canvas class="lgs-gold" aria-hidden="true"></canvas>
      <a class="lgs-stamp" href="/medals/legendary" aria-label="${esc(t("See the medal"))}">${holo(medalArt("legendary", "have", "", e.b.cat, e.b.id))}</a>
      <div class="lgs-txt"><p class="lgs-rib"><span>${esc(t("New legendary medal"))}</span></p><h2 tabindex="-1"><span>${esc(t("{name} earns", { name: e.nm }))}</span><b>${esc(medalName(e.b.id, e.b.name))}</b></h2>
        <p class="lgs-how">${esc(medalHow(e.b.id, e.b.how))}. ${legendLine(g)}</p>
        <p class="lgs-rare">${esc(holders === 1 ? t("The only one of us who has it.") : t("{n} of the five have it now.", { n: word(holders).replace(/^./, c => c.toUpperCase()) }))}</p>
        <div class="row">${row ? `<a class="btn" href="${matchHref(row.id, e.nm)}">${esc(t("Open the game"))}</a>` : ""}<a class="btn ghost" href="/p/${slug(e.nm)}/album">${esc(t("{name}'s medals", { name: e.nm }))}</a>${dcBtn("medals", { player: e.nm }, "Post it")}</div></div></div>
      ${rest.length ? `<div class="lgs-more"><h3>${esc(t("{who} got a legendary too", { who: names }))}</h3><div class="lgs-cards">${rest.map((o, i) => legendCard(P, o, [e, ...rest.slice(0, i)])).join("")}</div>${others.length > rest.length ? `<a class="lgs-all" href="/medals/legendary">${esc(t("And {n} more: see every legendary", { n: word(others.length - rest.length) }))}</a>` : ""}</div>` : ""}
      ${seen ? "" : `<button type="button" class="lgs-veil"><i class="vl"></i><i class="vr"></i><i class="vt"></i><span><b>${esc(t("Somebody earned a legendary medal"))}</b><em>${esc(t("Lift the curtain"))}</em></span></button>`}</div>`;
  document.fonts?.ready.then(() => el.isConnected && store.set("ffx-legend-h", String(el.offsetHeight)));
  el.querySelectorAll("[data-lgc]").forEach(b => b.addEventListener("click", () => { lgRing?.stop?.(); lgRing = play("legend", { late: 1, vol: .7 }); play("foil", { at: .35, late: 1, vol: .6 }); legendStage(P, mc, b.dataset.lgc); el.querySelector("h2").focus({ preventScroll: true }); const y = el.getBoundingClientRect().top; if (y < 0 || y > innerHeight * .5) scrollBy({ top: y - 16, behavior: calm() ? "auto" : "smooth" }); }));
  // nobody sees what is behind the curtain: it waits there, and starts to move when the curtain lifts
  const wait = [], hold = async h => { h = await h; if (!h || !el.classList.contains("veiled")) return; h.run(false); wait.push(h); };
  // the gold (draw.js): rays and dust on the stage, and the light that runs round its frame
  const small = () => innerWidth <= 820, reach = () => { const x = Math.max(0, Math.min(small() ? 43 : 68, Math.floor((document.documentElement.clientWidth - el.offsetWidth) / 2))); el.style.setProperty("--gx", `${x}px`); return x; }; reach();
  hold(stage(el.querySelector(".lgs-gold"), "gold", () => { const s = el.querySelector(".lgs-stamp"); return { at: [s.offsetLeft + s.offsetWidth / 2, s.offsetTop + s.offsetHeight / 2] }; }));
  stage(el.querySelector(".lgs-glow"), "glow", () => { const x = reach(), up = small() ? 43 : 68, out = small() ? 9 : 16; return { in: [x - out, up - out, x - out, up - out], round: small() ? 26 : 34, blur: small() ? 13 : 20, hide: out + 6 }; });
  hold(runColours(el.querySelector("h2 b"), { turn: 100, wide: 2.4, speed: .44, stops: LG_GOLD }));
  // and the same on every card under it: rays and dust, the light round the frame, the running gold in the name
  el.querySelectorAll(".lgc-w").forEach((c, i) => {
    hold(stage(c.querySelector(".lgc-gold"), "gold", () => { const s = c.querySelector(".lgc-st"); return { card: true, at: [s.offsetLeft + s.offsetWidth / 2, s.offsetTop + s.offsetHeight / 2] }; }));
    hold(stage(c.querySelector(".lgc-glow"), "glow", () => ({ in: [12, 12, 12, 12], round: 15, blur: 4.6, hide: 8, fine: 3 })));
    hold(runColours(c.querySelector(".lgc-t>b"), { turn: 100, wide: 2.4, speed: .38 + i % 3 * .07, stops: LG_GOLD }));
  });
  const rain = n => { if (calm()) return; const c = document.createElement("div"); c.className = "lgs-conf"; c.innerHTML = impConfetti(n); el.querySelector(".lgs-in").append(c); setTimeout(() => c.remove(), 5200); };
  el.querySelector(".lgs-veil")?.addEventListener("click", ev => { const v = ev.currentTarget; v.disabled = true; store.set("ffx-legend-seen", top.key); play("legend", { late: 3, vol: .85 }); play("foil", { at: 1.1, vol: .85 }); rest.forEach((o, i) => play("foil", { at: 1.6 + i * .22, late: 1, vol: .45 })); el.classList.remove("veiled"); el.classList.add("lift"); wait.splice(0).forEach(h => h.run(true)); rain(44); setTimeout(() => { v.remove(); el.classList.remove("lift"); }, calm() ? 0 : 2400); });
  if (want) { rain(30); setTimeout(() => el.classList.remove("swap"), 900); }
  return top;
}
