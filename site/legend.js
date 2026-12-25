// ============================================================
// A NEW LEGENDARY: it takes the stage at the top of the home page for five days, or until somebody earns the next one
// ============================================================
const LEGEND_DAYS = 5;
const legendsNow = mc => (mc?.badges || []).filter(b => b.tier === "legendary").flatMap(b => Object.entries(b.players || {}).filter(([, v]) => v.first_time > Date.now() / 1000 - LEGEND_DAYS * 86400).map(([nm, v]) => ({ b, nm, at: v.first_time, match: v.first_match || null, key: `${b.id}:${nm}` }))).sort((a, b) => b.at - a.at);
// gold dust for as long as it can be seen
function goldDust(c) {
  if (!c || calm()) return; const g = c.getContext("2d"); let raf = 0, last = 0, W = 0, H = 0, P = [], seen = true;
  const size = () => { const r = c.getBoundingClientRect(), q = Math.min(1.5, devicePixelRatio || 1); W = r.width; H = r.height; c.width = W * q; c.height = H * q; g.setTransform(q, 0, 0, q, 0, 0); const n0 = Math.round(Math.min(70, 18 + W / 16)); P = Array.from({ length: n0 }, () => born(true)); };
  const born = any => ({ x: Math.random() * W, y: any ? Math.random() * H : H + 8, v: .25 + Math.random() * .85, r: .7 + Math.random() * 1.9, p: Math.random() * 6.28, star: Math.random() < .13 });
  const step = now => { raf = requestAnimationFrame(step); if (!c.isConnected) return stop(); if (now - last < 30) return; const f = Math.min(3, (now - last) / 16.7); last = now; g.clearRect(0, 0, W, H); g.globalCompositeOperation = "lighter";
    for (const o of P) { o.p += .035 * f; o.y -= o.v * f; o.x += Math.sin(o.p) * .4 * f; if (o.y < -8) Object.assign(o, born(false)); const a = Math.min(1, o.y / 60) * (.45 + .55 * Math.abs(Math.sin(o.p)));
      if (o.star) { const s = o.r * 5 * Math.abs(Math.sin(o.p)); g.globalAlpha = a; g.strokeStyle = "#FFF6D8"; g.lineWidth = 1.1; g.beginPath(); g.moveTo(o.x - s, o.y); g.lineTo(o.x + s, o.y); g.moveTo(o.x, o.y - s); g.lineTo(o.x, o.y + s); g.stroke(); }
      g.globalAlpha = a * .22; g.fillStyle = "#FFB93A"; g.beginPath(); g.arc(o.x, o.y, o.r * 3.4, 0, 6.283); g.fill(); g.globalAlpha = a; g.fillStyle = "#FFE7A6"; g.beginPath(); g.arc(o.x, o.y, o.r, 0, 6.283); g.fill(); } };
  const go = () => { cancelAnimationFrame(raf); if (seen && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(step); } }, stop = () => { cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); document.removeEventListener("visibilitychange", go); };
  const io = new IntersectionObserver(e => { seen = e[0].isIntersecting; go(); }), ro = new ResizeObserver(size); size(); io.observe(c); ro.observe(c); document.addEventListener("visibilitychange", go); go();
}
// room is kept for it while the page loads, when it was there last time
const legendWait = () => { const w = Number(store.get("ffx-legend-until")) || 0; return w > Date.now() / 1000 ? `<section class="lgs wait" id="legend" aria-hidden="true"></section>` : `<section class="lgs" id="legend" hidden></section>`; };
function legendStage(P, mc) {
  const el = $("#legend"), L0 = legendsNow(mc), e = L0[0]; if (!el) return null;
  if (!e) { store.set("ffx-legend-until", ""); el.remove(); return null; }
  const until = e.at + LEGEND_DAYS * 86400; store.set("ffx-legend-until", String(Math.round(until)));
  view.querySelectorAll(".roster .op").forEach(o => o.classList.toggle("lgd", o.dataset.who === e.nm));
  if (el.dataset.key === e.key) return e;   // already up: a refresh in the background doesn't restart it
  const x = P.find(q => q.p.name === e.nm), row = x && (x.rows.find(r => String(r.id) === String(e.match)) || x.rows.filter(r => r.start <= e.at + 5).sort((a, b) => b.start - a.start)[0]), hero = row && x.h.heroes[row.hero] || [];
  const holders = e.b.holders, seen = store.get("ffx-legend-seen") === e.key, art = hero[2] || hero[1] || photoOf(e.nm), when = nightOf(e.at) === nightOf(Date.now() / 1000) ? t("Today") : nightOf(e.at) === nightOf(Date.now() / 1000) - 1 ? t("Yesterday") : new Date(e.at * 1000).toLocaleDateString("en-GB", { weekday: "long" });
  el.dataset.key = e.key; el.hidden = false; el.className = `lgs ${seen ? "" : "veiled"}`; el.removeAttribute("aria-hidden"); el.setAttribute("aria-label", t("A new legendary medal"));
  el.innerHTML = `<span class="lgs-glow" aria-hidden="true"></span><div class="lgs-in"><span class="lgs-rays" aria-hidden="true"></span><span class="lgs-art" aria-hidden="true">${art ? img(thumb(art, 420), "") : ""}</span><canvas aria-hidden="true"></canvas>
      <a class="lgs-stamp" href="/medals/legendary" aria-label="${esc(t("See the medal"))}">${holo(medalArt("legendary", "have", "", e.b.cat, e.b.id))}</a>
      <div class="lgs-txt"><p class="lgs-rib"><span>${esc(t("New legendary medal"))}</span></p><h2><span>${esc(t("{name} earns", { name: e.nm }))}</span><b>${esc(medalName(e.b.id, e.b.name))}</b></h2>
        <p class="lgs-how">${esc(medalHow(e.b.id, e.b.how))}${row ? `. ${esc(when)}, ${esc(t("as {h}", { h: hero[0] || "?" }))}, <span class="nb">${row.k}/${row.d}/${row.a}</span>` : ""}</p>
        <p class="lgs-rare">${esc(holders === 1 ? t("The only one of us who has it.") : t("{n} of the five have it now.", { n: word(holders) }))}</p>
        <div class="row">${row ? `<a class="btn" href="${matchHref(row.id, e.nm)}">${esc(t("Open the game"))}</a>` : ""}<a class="btn ghost" href="/p/${slug(e.nm)}/album">${esc(t("{name}'s medals", { name: e.nm }))}</a>${dcBtn("medals", { player: e.nm }, "Post it")}</div></div>
      ${L0.length > 1 ? `<p class="lgs-more">${esc(t("Also this week:"))} ${L0.slice(1, 4).map(o => `<a href="/p/${slug(o.nm)}/album">${face(o.nm, 48)}<span>${esc(o.nm)}, ${esc(medalName(o.b.id, o.b.name))}</span></a>`).join("")}</p>` : ""}
      ${seen ? "" : `<button type="button" class="lgs-veil"><i class="vl"></i><i class="vr"></i><i class="vt"></i><span><b>${esc(t("Somebody earned a legendary medal"))}</b><em>${esc(t("Lift the curtain"))}</em></span></button>`}</div>`;
  goldDust(el.querySelector("canvas"));
  el.querySelector(".lgs-veil")?.addEventListener("click", ev => { const v = ev.currentTarget; v.disabled = true; store.set("ffx-legend-seen", e.key); play("legend", { late: 3 }); play("foil", { at: 1.1 }); el.classList.remove("veiled"); el.classList.add("lift"); if (!calm()) { const c = document.createElement("div"); c.className = "lgs-conf"; c.innerHTML = impConfetti(44); el.querySelector(".lgs-in").append(c); setTimeout(() => c.remove(), 5200); } setTimeout(() => { v.remove(); el.classList.remove("lift"); }, calm() ? 0 : 2400); });
  el.querySelector(".lgs-stamp").addEventListener("pointerenter", () => { if (SND.ctx?.state === "running") play("foil", { vol: .35 }); });
  return e;
}
