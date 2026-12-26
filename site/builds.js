// ============================================================
// BUILDS, laid out like the game's own: a shop that's a catalogue with price tags, named categories of item cards,
// notes, imbues, what to sell first, and the order the ability points go in
// ============================================================
// /items/build          the squad's builds: the ones saved here and the ones the five published in the game
// /items/build/edit     the builder (?id= one of yours, ?copy= anybody's or g<number> from the game, ?add= one item, ?b= an unsaved one)
// /b/<id>               one build, to look at and to share
// A build: { id, by, hero, name, desc, cats: [{ n, d, o, i: [[itemId, note, imbue 0-3 or -1, sell first 0/1]] }], ab: [0,1,2,...] }
const BD_SLOTS = [["weapon", "Weapon"], ["vitality", "Vitality"], ["spirit", "Spirit"]], BD_COST = { 1: 800, 2: 1600, 3: 3200, 4: 6400 };
const bdImbues = x => /\bimbue/i.test(x?.desc || "");
const bdItem = id => ITEM_BY_ID[String(id)];
const KITS = {}, kitOf = hero => !hero ? Promise.resolve(null) : KITS[hero] ||= api(`type=hero_kit&hero=${hero}`, 21600000).catch(() => { delete KITS[hero]; return null; });
const bdHero = id => ITEM_LIB?.heroes.find(h => h.id === Number(id));
let BD_ART = {};   // hero id -> gloat art, for the big pictures
const bdArt = async () => { if (!Object.keys(BD_ART).length) BD_ART = Object.fromEntries(((await api("type=wave_ref", 21600000).catch(() => null))?.heroes || []).map(h => [h.id, h])); return BD_ART; };
async function bdPost(body) { const r = await fetch("/?type=builds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || noAnswer(r)); return j; }
const itemTip = (x, more = "") => tip(`<b>${esc(x.name)}</b> · ${esc(x.cost > 9000 ? t("Street Brawl only") : t("{c} souls", { c: costTxt(x.cost) }))}${x.active ? ` · ${esc(t("Active"))}` : ""}${more}${x.desc ? `<br>${esc(x.desc.slice(0, 220))}` : ""}${x.stats?.length ? `<br><i>${x.stats.slice(0, 5).map(([l, v]) => `${esc(v)} ${esc(l)}`).join(" · ")}</i>` : ""}`);
// one item as the shop shows it: the picture, what it does on top of it, the name on the card
function itemCard(x, { note = "", imb = -1, sell = 0, kit = null, attrs = "", tag = "span", cls = "", from = false, tipMore = "" } = {}) {
  const ab = imb >= 0 && kit?.abilities?.[imb], comp = from ? (x.from || []).map(bdItem).filter(Boolean) : [];
  return `<${tag} class="bc s-${x.slot} t${x.tier} ${cls}" ${attrs} ${itemTip(x, `${comp.length ? `<br>${esc(t("Upgrades from {c}", { c: comp.map(c => c.name).join(", ") }))}` : ""}${ab ? `<br>${esc(t("Imbue {a}", { a: ab.name }))}` : ""}${note ? `<br>“${esc(note)}”` : ""}${tipMore}`)}>
    <span class="bc-pic">${x.image ? `<img src="${esc(x.image)}" alt="" loading="lazy" draggable="false">` : ""}${x.active ? `<em>${esc(t("Active"))}</em>` : bdImbues(x) ? `<em class="im">${esc(t("Imbue"))}</em>` : ""}${comp.length ? `<span class="bc-from">${comp.map(c => `<img src="${esc(c.image)}" alt="" loading="lazy" draggable="false">`).join("")}</span>` : ""}${ab?.image ? `<span class="bc-imb"><img src="${esc(ab.image)}" alt="${esc(ab.name)}" draggable="false"></span>` : ""}${sell ? `<span class="bc-sell" title="${esc(t("Sell this one first"))}">${esc(t("Sell"))}</span>` : ""}</span>
    <b>${esc(x.name)}</b>${note ? `<i class="bc-note" aria-label="${esc(t("Has a note"))}"></i>` : ""}</${tag}>`;
}
// Walk the build in buying order. Buying an item whose component you hold takes the component's price off and uses it up,
// like in the shop. Optional categories aren't counted, and an item that's in two categories is bought once.
function bdWalk(cats) {
  const owned = [], used = new Set(), done = new Set(), steps = {}, per = { weapon: 0, vitality: 0, spirit: 0 }; let paid = 0, peak = 0, side = 0;
  cats.forEach((c, ci) => { let sub = 0; c.i.forEach(([id0], ii) => { const id = String(id0), x = bdItem(id); if (!x) return; const st = steps[`${ci}.${ii}`] = { x, full: x.cost || 0, cost: x.cost || 0, from: null, total: null };
    if (x.cost > 9000) { st.full = st.cost = 0; return; } if (c.o) { side += st.cost; sub += st.cost; return; } if (done.has(id)) { st.again = true; st.cost = 0; return; } done.add(id);
    const comp = (x.from || []).map(String).find(k0 => owned.includes(k0) && !used.has(k0)); if (comp) { const cx = bdItem(comp); st.from = cx; st.cost = Math.max(0, st.full - (cx?.cost || 0)); used.add(comp); owned.splice(owned.indexOf(comp), 1); }
    owned.push(id); paid += st.cost; sub += st.cost; per[x.slot] = (per[x.slot] || 0) + st.cost; peak = Math.max(peak, owned.length); st.total = paid; }); steps[ci] = { sub, end: c.o ? null : paid }; });
  return { steps, paid, per, peak, held: owned.length, side };
}
function bdTotals(b) {
  const w = bdWalk(b.cats), hero = bdHero(b.hero);
  return `<div class="bd-tot"><div class="bd-sum"><small>${esc(t("Core build"))}</small><b>${n(w.paid)}</b><span>${esc(t("souls, {h} items at the end", { h: w.held }))}${w.side ? `. ${esc(t("{n} more in the optional ones", { n: n(w.side) }))}` : ""}</span>${w.held > 12 ? `<em>${esc(t("You only have 12 slots, so {n} have to be sold.", { n: w.held - 12 }))}</em>` : ""}</div>
    ${BD_SLOTS.map(([k0, l]) => { const steps = (hero?.spikes?.[k0] || []).slice().sort((a, c) => a[0] - c[0]), have = w.per[k0] || 0, max = Math.max(steps.at(-1)?.[0] || 1, have, 1), got = steps.filter(s => have >= s[0]).at(-1), next = steps.find(s => have < s[0]);
      return `<div class="bd-sp s-${k0}"><p><b>${esc(t(l))}</b><span>${n(have)}</span><em>${got ? `+${got[1]}${esc(t(SPIKE_WORD[k0]))}` : esc(t("no bonus yet"))}</em></p><div class="bd-spb"><i style="width:${Math.min(100, 100 * have / max).toFixed(1)}%"></i>${steps.map(s => `<s class="${have >= s[0] ? "on" : ""}" style="left:${(100 * s[0] / max).toFixed(2)}%"></s>`).join("")}</div><small>${next ? esc(t("+{b} at {g} souls, {m} to go", { b: next[1], g: n(next[0]), m: n(next[0] - have) })) : steps.length ? esc(t("Every bonus reached")) : ""}</small></div>`; }).join("")}</div>`;
}
// ---- the ability points: 4 rows, one column per step. The first point in a row unlocks it, then 1, 2 and 5 points ----
const AB_PTS = [0, 1, 2, 5];
function abWhen(ab, kit) {   // how many souls you have when each step can be done
  const L0 = kit?.levels || [], seen = [0, 0, 0, 0]; let u = 0, p = 0; return ab.map(k0 => { if (seen[k0]++) p += AB_PTS[seen[k0] - 1]; else u++; let gu = 0, gp = 0; for (const [s, g] of L0) { gu += (g.match(/u/g) || []).length; gp += (g.match(/p/g) || []).length; if (gu >= u && gp >= p) return s; } return null; });
}
function abGrid(b, kit, edit) {
  if (!kit) return `<p class="muted">${esc(t(b.hero ? "This hero's abilities couldn't be loaded." : "Pick a hero to plan the ability points."))}</p>`;
  const when = abWhen(b.ab, kit), seen = [0, 0, 0, 0], cell = b.ab.map(k0 => ({ k0, lv: seen[k0]++ })), tag = edit ? "button" : "span", cols = Array.from({ length: 16 }, (_, i) => i);
  return `<div class="apg ${edit ? "edit" : ""}">${[0, 8].map(from => `<div class="ab-half">${kit.abilities.map((a, r) => `<div class="ab-row"><span class="ab-ic ${a.ult ? "ult" : ""}" ${tip(`<b>${esc(a.name)}</b>${a.ult ? ` · ${esc(t("Ultimate"))}` : ""}${a.cd ? ` · ${esc(t("{n} s cooldown", { n: a.cd }))}` : ""}<br>${esc(a.desc.slice(0, 260))}${a.up.some(Boolean) ? `<br>${a.up.map((u, i) => u ? `<i>${[1, 2, 5][i]}: ${esc(u)}</i>` : "").filter(Boolean).join("<br>")}` : ""}`)}><img src="${esc(a.image || "")}" alt="${esc(a.name)}" loading="lazy"></span>${cols.slice(from, from + 8).map(c => { const m = cell[c], on = m?.k0 === r; return `<${tag} ${edit ? `type="button" data-ab="${c}.${r}" aria-label="${esc(t("{a}, step {n}", { a: a.name, n: c + 1 }))}" aria-pressed="${on}"` : ""} class="ab-c ${on ? (m.lv ? `on p${AB_PTS[m.lv]}` : "on un") : ""}" ${on ? tip(`<b>${esc(t("Step {n}", { n: c + 1 }))}</b> · ${esc(m.lv ? t(AB_PTS[m.lv] === 1 ? "{a}, 1 point" : "{a}, {p} points", { a: a.name, p: AB_PTS[m.lv] }) : t("unlock {a}", { a: a.name }))}${when[c] != null ? `<br>${esc(when[c] ? t("From {n} souls", { n: n(when[c]) }) : t("From the start"))}` : ""}${m.lv && a.up[m.lv - 1] ? `<br>${esc(a.up[m.lv - 1])}` : ""}`) : ""}>${on ? (m.lv ? `<b>${AB_PTS[m.lv]}</b>` : "<i></i>") : ""}</${tag}>`; }).join("")}</div>`).join("")}<div class="ab-row ab-n"><span></span>${cols.slice(from, from + 8).map(c => `<span>${c + 1}</span>`).join("")}</div></div>`).join("")}</div>`;
}

// ============================================================
// THE SQUAD'S BUILDS (/items/build)
// ============================================================
const BL = { who: "", hero: 0, q: "" };
const bdCard = b => { const h = bdHero(b.hero); return `<a class="bl" href="/b/${esc(b.id)}"><span class="bl-art">${h ? img(thumb(BD_ART[h.id]?.gloat || h.card, 260, 300), h.name) : ""}</span><span class="bl-t"><b data-own="build:${esc(b.id)}">${esc(b.name || t("Untitled"))}</b><span class="bl-by">${b.by ? face(b.by, 48) : ""}<span>${esc(b.by || t("somebody"))}, ${esc(b.hero_name || h?.name || "")}</span></span>
    <span class="bl-top">${(b.top || []).slice(0, 8).map(bdItem).filter(Boolean).map(x => `<i class="s-${x.slot}"><img src="${esc(x.image)}" alt="" loading="lazy"></i>`).join("")}</span><small>${esc([t(b.items === 1 ? "1 item" : "{n} items", { n: b.items }), b.notes ? t(b.notes === 1 ? "1 note" : "{n} notes", { n: b.notes }) : "", b.game ? t("from the game, {t}", { t: ago(b.upd) }) : ago(b.upd)].filter(Boolean).join(", "))}</small></span>${b.likes?.length ? `<span class="bl-like">${HEART}${b.likes.length}</span>` : ""}</a>`; };
const HEART = `<svg class="ht" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.500C3 13.500 3.500 6 8 5c2 0 3.200 1.200 4 3 .800-1.800 2-3 4-3 4.500 1 5 8.500-4 15.500z"/></svg>`;
async function viewBuilds() {
  view.innerHTML = itemsTabs("build") + skeleton(5, 120);
  const [, r] = await Promise.all([itemLib(), api("type=builds", 0), siteData(), authReady, bdArt()]); if (!/^\/items\/build\/?$/.test(location.pathname)) return;
  let draft = null; try { draft = bdDraft(); } catch (e) {} const has = draft && draft.cats.some(c => c.i.length), all = [...r.builds, ...r.game];
  view.innerHTML = itemsTabs("build") + `<div class="bl-start"><div><h2>${esc(t("Make a build"))}</h2><p>${esc(t("Build your Build so your Build can be Build with the Build Builder by Fairfax Build Builder"))}</p><div class="row"><a class="btn solid" href="/items/build/edit?new=1">${esc(t("Start a new one"))}</a>${has ? `<a class="btn" href="/items/build/edit">${esc(t("Carry on with “{n}”", { n: draft.name || bdHero(draft.hero)?.name || t("your draft") }))}</a>` : ""}</div></div>
      <form class="bl-game" id="bl-game"><label for="bl-id">${esc(t("Or open one from the game"))}</label><div class="row"><input id="bl-id" inputmode="numeric" placeholder="${esc(t("Build ID, like 607348"))}" autocomplete="off"><button class="btn" type="submit">${esc(t("Open"))}</button></div><small>${esc(t("The number is on every build in the game's build list."))}</small></form></div>
    <div class="bl-bar"><div class="who-pick" role="group" aria-label="${esc(t("Whose builds"))}"><button type="button" class="all" data-blw="" aria-pressed="true">${esc(t("Everyone"))}</button>${site.players.map(p => `<button type="button" data-blw="${esc(p.name)}" aria-pressed="false">${face(p.name, 72)}<span>${esc(p.name)}</span></button>`).join("")}</div>
      <input class="tg-q" type="search" id="bl-q" placeholder="${esc(t("Hero or build name"))}" aria-label="${esc(t("Hero or build name"))}" value="${esc(BL.q)}"></div><div id="bl-list"></div>`;
  const draw = () => { const q = BL.q.trim().toLowerCase(), ok = b => (!BL.who || b.by === BL.who) && (!q || `${b.name} ${b.hero_name}`.toLowerCase().includes(q)), mine = r.builds.filter(ok), game = r.game.filter(ok);
    view.querySelectorAll("[data-blw]").forEach(x => x.setAttribute("aria-pressed", String(x.dataset.blw === BL.who)));
    $("#bl-list").innerHTML = `${mine.length ? `<h2 class="bl-h">${esc(t("Saved here"))}</h2><div class="bl-grid">${mine.map(bdCard).join("")}</div>` : r.builds.length || q || BL.who ? "" : `<p class="muted bl-none">${esc(t("Nobody has saved one here yet. The ones below come from the game."))}</p>`}${game.length ? `<h2 class="bl-h">${esc(t("Published in the game"))}</h2><div class="bl-grid">${game.map(bdCard).join("")}</div>` : ""}${mine.length || game.length ? "" : `<div class="note">${esc(t(all.length ? "No build matches that." : "No builds yet."))}</div>`}`; };
  if (!site.players.some(p => p.name === BL.who)) BL.who = ""; draw();
  view.querySelector(".bl-bar").addEventListener("click", e => { const b = e.target.closest("[data-blw]"); if (b) { BL.who = b.dataset.blw; play("tap"); draw(); } });
  $("#bl-q").addEventListener("input", e => { BL.q = e.target.value; draw(); });
  $("#bl-game").addEventListener("submit", e => { e.preventDefault(); const v = $("#bl-id").value.replace(/\D/g, ""); if (v) navigate(`/b/g${v}`); });
}

// ============================================================
// ONE BUILD (/b/<id>)
// ============================================================
async function viewBuild(id) {
  id = String(id).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 14); if (/^\d+$/.test(id)) id = `g${id}`;
  view.innerHTML = skeleton(4, 160); const [, r] = await Promise.all([itemLib(), fetch(`/?type=build&id=${id}`, { cache: "no-store" }).then(async x => ({ ok: x.ok, ...(await x.json()) })), authReady, siteData().catch(() => {}), bdArt()]);
  if (!r.ok) { view.innerHTML = `<div class="head"><div><h1>${esc(t("Build"))}</h1></div></div><div class="note">${esc(r.error || t("No such build."))} <a class="btn" href="/items/build">${esc(t("All builds"))}</a></div>`; return; }
  const b = r.build, kit = await kitOf(b.hero), h = bdHero(b.hero), w = bdWalk(b.cats), mine = b.by === me() && !b.game, likes = () => (b.likes || []), url = `${location.origin}/b/${b.id}`; tabName(`${b.name} · ${h?.name || ""} · ${t("Fairfax")}`);
  const draw = () => { view.innerHTML = `<a class="back" href="/items/build">${esc(t("All builds"))}</a>
    <div class="bv"><header class="bv-top"><span class="bv-art">${h ? img(thumb(BD_ART[h.id]?.gloat || h.card, 420), h.name) : ""}</span><div class="bv-t"><h1 data-own="build:${esc(b.id)}">${esc(b.name)}</h1><p class="bv-by">${b.by ? face(b.by, 64) : ""}<span>${esc(h?.name || t("Unknown hero"))}${b.by ? `, ${esc(t("by {n}", { n: b.by }))}` : ""}<small>${esc([b.game ? t("From the game, build {n}", { n: b.game }) : t("Saved here"), t("updated {t}", { t: ago(b.upd) }), b.copies ? t(b.copies === 1 ? "copied once" : "copied {n} times", { n: b.copies }) : ""].filter(Boolean).join(", "))}</small></span></p>${b.desc ? `<p class="bv-desc" data-own="build:${esc(b.id)}">${esc(b.desc)}</p>` : ""}
      <div class="row bv-act"><button class="btn solid" type="button" data-bv="copy">${esc(t("Copy link"))}</button><a class="btn" href="/items/build/edit?copy=${esc(b.id)}">${esc(t("Make my own copy"))}</a>${mine ? `<a class="btn" href="/items/build/edit?id=${esc(b.id)}">${esc(t("Edit"))}</a>` : ""}${b.game ? "" : `<button class="btn bv-like ${likes().includes(me()) ? "on" : ""}" type="button" data-bv="like" aria-pressed="${likes().includes(me())}" ${likes().length ? tip(esc(likes().join(", "))) : ""}>${HEART}<span>${likes().length || ""}</span></button>`}${dcBtn("build", { id: b.id })}<button class="btn" type="button" data-pic="/?type=build_image&id=${esc(b.id)}" data-cap="${esc(b.name)}">${esc(t("Picture"))}</button>${mine || (AUTH.user?.admin && !b.game) ? `<button class="btn link" type="button" data-bv="drop">${esc(t("Delete"))}</button>` : ""}</div></div></header>
      ${bdTotals(b)}
      <div class="bd-cats">${b.cats.map((c, ci) => { const it = c.i.map(([id0, note, imb, sell], ii) => ({ x: bdItem(id0), note, imb, sell, ii })).filter(y => y.x); if (!it.length && !c.d) return ""; const notes = it.filter(y => y.note);
        return `<section class="bd-cat ${c.o ? "opt" : ""}"><header><h3 ${c.n ? `data-own="build:${esc(b.id)}"` : ""}>${esc(c.n || t("Items"))}</h3>${c.o ? `<em>${esc(t("Optional"))}</em>` : ""}<span>${esc(t("{n} souls", { n: n(w.steps[ci]?.sub || 0) }))}</span></header>${c.d ? `<p class="bd-d" data-own="build:${esc(b.id)}">${esc(c.d)}</p>` : ""}<div class="bd-its">${it.map(y => itemCard(y.x, { ...y, kit, tag: "button", attrs: `type="button" data-info="${y.x.id}"` })).join("")}</div>${notes.length ? `<ul class="bv-notes">${notes.map(y => `<li><b>${esc(y.x.name)}</b> <span data-own="build:${esc(b.id)}">${esc(y.note)}</span></li>`).join("")}</ul>` : ""}</section>`; }).join("")}</div>
      ${b.ab.length ? `<section class="bd-ab"><h2>${esc(t("Ability points"))}</h2>${abGrid(b, kit)}</section>` : ""}</div>`; wireTips(); };
  draw();
  view.onclick = async e => { const i = e.target.closest("[data-info]"); if (i) return openItem(i.dataset.info); const a = e.target.closest("[data-bv]"); if (!a) return;
    if (a.dataset.bv === "copy") { navigator.clipboard?.writeText(url).then(() => { play("ok"); toast(t("Link copied.")); }); return; }
    if (a.dataset.bv === "like") { if (!await needSquad(t("Hearts are for the five of us."))) return; try { const on = !likes().includes(me()), j = await bdPost({ action: "like", id: b.id, on }); b.likes = j.likes; play(on ? "ok" : "tap"); draw(); } catch (err) { toast(err.message); } return; }
    if (a.dataset.bv === "drop") { if (a.dataset.sure !== "1") { a.dataset.sure = "1"; a.textContent = t("Sure? Delete it for good"); return; } try { await bdPost({ action: "drop", id: b.id }); play("remove"); toast(t("Deleted.")); navigate("/items/build", true); } catch (err) { toast(err.message); } } };
}

// ============================================================
// THE BUILDER (/items/build/edit)
// ============================================================
const BD_KEY = "ffx-build3", bdFresh = () => ({ id: null, from: null, hero: 0, name: "", desc: "", cats: [["Early game"], ["Mid game"], ["Late game"], ["Situational", 1]].map(([x, o]) => ({ n: t(x), d: "", o: o || 0, i: [] })), ab: [] });
const bdTidy = b => ({ id: b.id || null, from: b.from || null, hero: Number(b.hero) || 0, name: String(b.name || "").slice(0, 60), desc: String(b.desc || "").slice(0, 900), ab: (b.ab || []).filter(v => v >= 0 && v < 4).slice(0, 16),
  cats: (b.cats || []).slice(0, 24).map(c => ({ n: String(c.n || "").slice(0, 60), d: String(c.d || "").slice(0, 700), o: c.o ? 1 : 0, i: (c.i || []).filter(y => bdItem(y[0])).map(y => [Number(y[0]), String(y[1] || "").slice(0, 400), y[2] >= 0 ? y[2] : -1, y[3] ? 1 : 0]) })) });
function bdDraft() {
  let s = null; try { s = JSON.parse(store.get(BD_KEY) || "null"); } catch (e) {} if (s?.cats?.length) return bdTidy(s);
  try { const o = JSON.parse(store.get("ffx-build2") || "null"); if (o?.sections?.some(x => x.items?.length)) return bdTidy({ hero: o.hero, cats: o.sections.map(x => ({ n: x.name, d: x.note, o: x.side, i: x.items.map(id => [id]) })) }); } catch (e) {}   // a build from the old builder
  return bdFresh();
}
const bdPack = b => btoa(unescape(encodeURIComponent(JSON.stringify([b.hero, b.name, b.desc, b.cats.map(c => [c.n, c.d, c.o, c.i.map(y => y[1] || y[2] >= 0 || y[3] ? y : y[0])]), b.ab])))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function bdUnpack(s) { const d = JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/"))))); return Array.isArray(d) ? { hero: d[0], name: d[1], desc: d[2], cats: d[3].map(c => ({ n: c[0], d: c[1], o: c[2], i: c[3].map(y => Array.isArray(y) ? y : [y]) })), ab: d[4] } : { hero: d.h, cats: d.s.map(([nm, d0, items, o]) => ({ n: nm, d: d0, o, i: items.map(id => [id]) })) }; }
let BE = null;
async function viewBuilder() {
  view.innerHTML = `<a class="back" href="/items/build">${esc(t("All builds"))}</a>${skeleton(4, 160)}`; document.body.classList.add("wide"); const lib = await itemLib(); await Promise.all([siteData().catch(() => {}), authReady, medalsById()]);
  const q = new URLSearchParams(location.search), get = async id => { const r = await fetch(`/?type=build&id=${encodeURIComponent(id)}`, { cache: "no-store" }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j.build; };
  let b = bdDraft();
  try {
    if (q.get("new")) b = bdFresh();
    else if (q.get("b")) b = bdTidy(bdUnpack(q.get("b")));
    else if (q.get("id")) { const x = await get(q.get("id")); b = bdTidy(x); if (x.by !== me() || x.game) { b.id = null; b.from = x.id; } }
    else if (q.get("copy")) { const x = await get(q.get("copy")); b = { ...bdTidy(x), id: null, from: x.id, name: x.name }; bdPost({ action: "copied", id: x.id }).catch(() => {}); }
  } catch (e) { toast(e.message || t("That build couldn't be read.")); }
  if (q.get("h")) b.hero = Number(q.get("h")); if (!b.hero || !bdHero(b.hero)) { const mine = site?.players?.find(x => x.name === me()); b.hero = q.get("new") || !b.cats.some(c => c.i.length) ? lib.heroes.find(h => h.name === mine?.identity_hero)?.id || 0 : 0; }
  if (!b.cats.length) b.cats = bdFresh().cats; const add = q.get("add"); if (add && bdItem(add) && !b.cats.some(c => c.i.some(y => String(y[0]) === add))) (b.cats.find(c => !c.o) || b.cats[0]).i.push([Number(add), "", -1, 0]);
  if ([...q.keys()].length) history.replaceState(history.state, "", "/items/build/edit"); if (location.pathname !== "/items/build/edit") return;
  BE = { b, act: Math.max(0, b.cats.findIndex(c => !c.o && !c.i.length)), sel: null, slot: BE?.slot || "weapon", q: "", saved: b.id ? JSON.stringify(b) : "" };
  view.innerHTML = `<a class="back" href="/items/build">${esc(t("All builds"))}</a><div class="be"><div class="be-main"><div id="be-head"></div><div id="be-tot"></div><div class="bd-cats" id="be-cats"></div><button class="btn be-addcat" type="button" data-be="addcat">${esc(t("Add a category"))}</button><section class="bd-ab"><div class="be-abh"><h2>${esc(t("Ability points"))}</h2><button class="btn link" type="button" data-be="abundo">${esc(t("Undo"))}</button><button class="btn link" type="button" data-be="abclear">${esc(t("Clear"))}</button></div><p class="muted">${esc(t("Click a square to put that step's point there. The first one in a row unlocks the ability."))}</p><div id="be-ab"></div></section></div>
    <aside class="be-side"><div id="be-ins"></div><div class="shop" id="be-shop"></div></aside></div>`;
  beWire($(".be")); beHead(); beAll(); beShop();
}
const beKeep = () => { store.set(BD_KEY, JSON.stringify(BE.b)); const s = $("#be-state"); if (s) s.textContent = BE.b.id ? (JSON.stringify(BE.b) === BE.saved ? t("Saved") : t("Changes not saved yet")) : t("Not saved yet, only on this device"); };
function beHead() {
  const b = BE.b, h = bdHero(b.hero);
  $("#be-head").innerHTML = `<div class="be-head"><button type="button" class="be-hero" data-be="hero">${h ? img(thumb(h.card || h.image, 220, 270), h.name) : ""}<span>${esc(h ? h.name : t("Pick a hero"))}</span></button><div class="be-hf"><input class="be-name" data-bf="name" maxlength="60" value="${esc(b.name)}" placeholder="${esc(t("Name your build"))}" aria-label="${esc(t("Build name"))}"><textarea data-bf="desc" maxlength="900" rows="2" placeholder="${esc(t("What is it for? How do you play it?"))}" aria-label="${esc(t("Description"))}">${esc(b.desc)}</textarea>
    <div class="row"><button class="btn solid" type="button" data-be="save">${esc(t(b.id ? "Save" : "Save it to the squad's builds"))}</button><button class="btn" type="button" data-be="share">${esc(t("Copy link"))}</button>${b.id ? `<a class="btn" href="/b/${esc(b.id)}">${esc(t("See it"))}</a><button class="btn" type="button" data-be="dup">${esc(t("Save as a new one"))}</button>` : ""}<button class="btn link" type="button" data-be="fresh">${esc(t("Start over"))}</button><span class="mem-msg" id="be-state" role="status"></span></div></div></div>`; beKeep();
}
function beCats() {
  const b = BE.b, w = bdWalk(b.cats), kit = BE.kit;
  $("#be-cats").innerHTML = b.cats.map((c, ci) => `<section class="bd-cat edit ${c.o ? "opt" : ""} ${ci === BE.act ? "act" : ""}" data-cat="${ci}"><header><input data-cf="${ci}.n" maxlength="60" value="${esc(c.n)}" placeholder="${esc(t("Category name"))}" aria-label="${esc(t("Category name"))}"><span>${esc(t("{n} souls", { n: n(w.steps[ci]?.sub || 0) }))}</span>
      <span class="be-ct"><button type="button" data-ca="${ci}.opt" aria-pressed="${!!c.o}" title="${esc(t("Optional items aren't counted in the total"))}">${esc(t("Optional"))}</button><button type="button" data-ca="${ci}.up" ${ci ? "" : "disabled"} aria-label="${esc(t("Move up"))}">▲</button><button type="button" data-ca="${ci}.down" ${ci < b.cats.length - 1 ? "" : "disabled"} aria-label="${esc(t("Move down"))}">▼</button><button type="button" data-ca="${ci}.del" aria-label="${esc(t("Delete this category"))}">×</button></span></header>
      <textarea class="bd-d" data-cf="${ci}.d" rows="1" maxlength="700" placeholder="${esc(t("A note about this category"))}" aria-label="${esc(t("A note about this category"))}">${esc(c.d)}</textarea>
      <div class="bd-its" data-its="${ci}">${c.i.map(([id, note, imb, sell], ii) => { const x = bdItem(id), st = w.steps[`${ci}.${ii}`]; return itemCard(x, { note, imb, sell, kit, tag: "button", cls: `${BE.sel === `${ci}.${ii}` ? "sel" : ""} ${bdImbues(x) && imb < 0 ? "need" : ""}`, attrs: `type="button" data-at="${ci}.${ii}"`, tipMore: st?.from ? `<br>${esc(t("Costs {n} after the {c}", { n: n(st.cost), c: st.from.name }))}` : "" }); }).join("")}<button type="button" class="be-plus" data-plus="${ci}" aria-label="${esc(t("Add items to {c}", { c: c.n || t("this category") }))}"><i>+</i><span>${esc(t(c.i.length ? "Add" : "Add items"))}</span></button></div></section>`).join("");
  $("#be-cats").querySelectorAll("textarea").forEach(beGrow); wireTips();
}
const beGrow = el => { el.style.height = "auto"; el.style.height = `${Math.max(34, el.scrollHeight + 2)}px`; };
const beAb = () => { const el = $("#be-ab"); if (el) { el.innerHTML = abGrid(BE.b, BE.kit, true); wireTips(); } };
function beAll() { const hero = BE.b.hero; if (BE.kitFor !== hero) { BE.kit = null; BE.kitFor = hero; kitOf(hero).then(k0 => { if (BE.kitFor === hero && $("#be-ab")) { BE.kit = k0; beCats(); beAb(); beIns(); } }); } $("#be-tot").innerHTML = bdTotals(BE.b); beCats(); beAb(); beIns(); beKeep(); beMarks(); }
// ---- the shop: a page per type, a box per price ----
const shopItems = () => ITEM_LIB.items.filter(x => !isGift(x) && x.slot);
function shopHtml() {
  const q = BE.q.trim().toLowerCase(), all = shopItems(), card = x => itemCard(x, { tag: "button", from: true, attrs: `type="button" data-shop="${x.id}"` });
  const tabs = `<div class="sh-tabs" role="tablist" aria-label="${esc(t("Shop"))}">${BD_SLOTS.map(([k0, l]) => `<button type="button" role="tab" class="s-${k0}" data-slot="${k0}" aria-selected="${!q && BE.slot === k0}">${SHOP_ICON[k0]}<span>${esc(t(l))}</span></button>`).join("")}</div>`;
  const page = q ? (() => { const l = all.filter(x => x.name.toLowerCase().includes(q) || (x.desc || "").toLowerCase().includes(q)).sort((a, c) => (c.name.toLowerCase().includes(q) - a.name.toLowerCase().includes(q)) || a.tier - c.tier); return `<div class="sh-page s-find"><div class="sh-box all"><h4>${esc(t(l.length === 1 ? "1 item" : "{n} items", { n: l.length }))}</h4><div class="sh-its">${l.slice(0, 60).map(card).join("") || `<p>${esc(t("Nothing by that name."))}</p>`}</div></div></div>`; })()
    : `<div class="sh-page s-${BE.slot}">${[[1, 3], [2, 4]].map(col => `<div class="sh-col">${col.map(tr => `<div class="sh-box b${tr}"><span class="sh-price">${n(BD_COST[tr])}</span>${tr === 4 ? `<h4>${esc(t("Experts only"))}</h4>` : ""}<div class="sh-its">${all.filter(x => x.slot === BE.slot && x.tier === tr).sort((a, c) => a.name.localeCompare(c.name)).map(card).join("")}</div></div>`).join("")}</div>`).join("")}<details class="sh-box b5" ${BE.brawl ? "open" : ""}><summary>${esc(t("Street Brawl only"))}</summary><div class="sh-its">${all.filter(x => x.slot === BE.slot && x.tier === 5).map(card).join("")}</div></details></div>`;
  return `<div class="sh-top">${tabs}<input class="tg-q" type="search" data-shopq placeholder="${esc(t("Search the shop"))}" aria-label="${esc(t("Search the shop"))}" value="${esc(BE.q)}"></div><p class="sh-to"></p>${page}`;
}
const SHOP_ICON = { weapon: `<svg viewBox="0 0 24 24"><path d="M3 8h13l5 2v3h-9l-1 3H8l1-3H3z"/></svg>`, vitality: `<svg viewBox="0 0 24 24"><path d="M12 21C3 14 3.500 6 8 5c2 0 3.200 1.200 4 3 .800-1.800 2-3 4-3 4.500 1 5 9-4 16z"/></svg>`, spirit: `<svg viewBox="0 0 24 24"><path d="M12 2c1.500 5 6 6 6 12a6 6 0 0 1-12 0c0-3 1.500-4.500 2.500-6 .500 1.500 1 2 1.800 2.500C10 8 10.500 5 12 2z"/></svg>` };
function beShop() { const el = document.querySelector("dialog.shop-dlg .shop") || $("#be-shop"); if (!el) return; const y = el.querySelector(".sh-page")?.scrollTop || 0; el.innerHTML = shopHtml(); if (y) el.querySelector(".sh-page").scrollTop = y; beMarks(); wireTips(); }
function beMarks() { const have = new Set(BE.b.cats.flatMap(c => c.i.map(y => String(y[0])))), here = new Set((BE.b.cats[BE.act]?.i || []).map(y => String(y[0]))); document.querySelectorAll("[data-shop]").forEach(x => { x.classList.toggle("in", have.has(x.dataset.shop)); x.classList.toggle("here", here.has(x.dataset.shop)); x.setAttribute("aria-pressed", String(here.has(x.dataset.shop))); }); document.querySelectorAll(".sh-to").forEach(x => { x.innerHTML = `${esc(t("Adding to"))} <b>${esc(BE.b.cats[BE.act]?.n || t("the category"))}</b>`; }); }
const beSmall = () => innerWidth < 1100;
function beShopDlg() {   // on a phone the shop comes up over the build
  const d = document.createElement("dialog"); d.className = "shop-dlg"; d.innerHTML = `<div class="shop"></div><div class="sh-done"><p class="sh-last" role="status">${esc(t("Tap an item to put it in. Tap it again to take it out."))}</p><button class="btn solid" type="button">${esc(t("Done"))}</button></div>`; document.body.append(d); beWire(d); d.showModal(); beShop(); play("open");
  d.addEventListener("click", e => { if (e.target === d || e.target.closest(".sh-done .btn")) d.close(); }); d.addEventListener("close", () => { d.remove(); beMarks(); });
}
// ---- the item you clicked: what it does, a note, which ability it goes on ----
function beIns() {
  const el = $("#be-ins"); if (!el) return; const [ci, ii] = (BE.sel || "").split(".").map(Number), y = BE.b.cats[ci]?.i[ii], x = y && bdItem(y[0]); if (!x) { BE.sel = null; el.innerHTML = ""; return; }
  const keep = document.activeElement?.dataset?.nt != null ? document.activeElement.selectionStart : null;
  el.innerHTML = `<div class="ins s-${x.slot}"><button type="button" class="ins-x" data-ins="shut" aria-label="${esc(t("Close"))}">×</button><div class="ins-top">${itemCard(x)}<div><h3>${esc(x.name)}</h3><p>${esc(x.cost > 9000 ? t("Street Brawl only") : t("{c} souls", { c: costTxt(x.cost) }))}${x.active ? `, ${esc(t("active"))}` : ""}</p>${x.desc ? `<p class="ins-d">${esc(x.desc)}</p>` : ""}${x.stats?.length ? `<p class="ins-s">${x.stats.slice(0, 6).map(([l, v]) => `<span><b>${esc(v)}</b> ${esc(l)}</span>`).join("")}</p>` : ""}</div></div>
    <label class="ins-n"><span>${esc(t("Your note on it"))}</span><textarea data-nt maxlength="400" rows="2" placeholder="${esc(t("When to buy it, what to sell, who it's for"))}">${esc(y[1])}</textarea></label>
    ${bdImbues(x) ? `<div class="ins-i"><span>${esc(t("Imbue"))}</span>${BE.kit ? BE.kit.abilities.map((a, k0) => `<button type="button" data-imb="${k0}" aria-pressed="${y[2] === k0}" title="${esc(a.name)}"><img src="${esc(a.image || "")}" alt="${esc(a.name)}"></button>`).join("") : `<em>${esc(t("Pick a hero first."))}</em>`}</div>` : ""}
    <div class="row ins-b"><button type="button" class="btn" data-ins="sell" aria-pressed="${!!y[3]}">${esc(t(y[3] ? "Sold first" : "Sell this first"))}</button><button type="button" class="btn" data-ins="left" ${ii || ci ? "" : "disabled"} aria-label="${esc(t("Buy it earlier"))}">◀</button><button type="button" class="btn" data-ins="right" ${ii < BE.b.cats[ci].i.length - 1 || ci < BE.b.cats.length - 1 ? "" : "disabled"} aria-label="${esc(t("Buy it later"))}">▶</button><button type="button" class="btn" data-ins="drop">${esc(t("Take it out"))}</button></div></div>`;
  if (keep != null) { const a = el.querySelector("[data-nt]"); a.focus(); a.setSelectionRange(keep, keep); }
}
const bePut = (ci, id, at = -1, y = null) => { const l = BE.b.cats[ci].i, v = y || [Number(id), "", -1, 0]; at < 0 || at > l.length ? l.push(v) : l.splice(at, 0, v); };
function beToggle(id) { const l = BE.b.cats[BE.act].i, i = l.findIndex(y => String(y[0]) === String(id)); if (i >= 0) { l.splice(i, 1); play("remove"); } else { bePut(BE.act, id); play("place"); } BE.sel = null; beAll();
  const x = bdItem(id), el = $(".sh-last"); if (el && x) el.innerHTML = `<b>${esc(t(i >= 0 ? "{n} is out" : "{n} is in", { n: x.name }))}</b> ${esc((x.desc || x.stats.map(([l0, v]) => `${v} ${l0}`).join(", ")).slice(0, 130))}`; }
async function beSave(asNew) {
  const b = BE.b, st = $("#be-state"); if (!await needSquad(t("Saved builds have your name on them, so sign in first. Your draft stays on this device."))) return;
  if (!b.hero) { st.textContent = t("Pick a hero first."); return play("error"); } if (!b.name.trim()) { st.textContent = t("Give it a name first."); $(".be-name")?.focus(); return play("error"); }
  st.textContent = t("Saving…"); try { const j = await bdPost({ action: "save", id: asNew ? undefined : b.id || undefined, from: b.from || undefined, build: b }); b.id = j.id; b.from = null; BE.saved = JSON.stringify(b); play("save"); beHead(); toast(t("Saved. Its link is {u}", { u: `${location.host}/b/${j.id}` })); } catch (e) { st.textContent = e.message; play("error"); }
}
function beWire(root) {
  const b = () => BE.b;
  root.addEventListener("click", async e => {
    if (BE.dragged) { BE.dragged = false; e.preventDefault(); return; }
    const q = s => e.target.closest(s); let x;
    if (x = q("[data-shop]")) return beToggle(x.dataset.shop);
    if (x = q("[data-slot]")) { BE.slot = x.dataset.slot; BE.q = ""; play("tap"); beShop(); document.querySelector("dialog.shop-dlg .sh-page")?.scrollTo(0, 0); return; }
    if (q("details.b5 summary")) { BE.brawl = !BE.brawl; return; }
    if (x = q("[data-plus]")) { BE.act = Number(x.dataset.plus); beCats(); beMarks(); if (beSmall()) beShopDlg(); else { const s = $("#be-shop"); s.classList.remove("ping"); void s.offsetWidth; s.classList.add("ping"); } return; }
    if (x = q("[data-at]")) { BE.sel = BE.sel === x.dataset.at ? null : x.dataset.at; BE.act = Number(x.dataset.at.split(".")[0]); play("tap"); beCats(); beIns(); beMarks(); return; }
    if (x = q("[data-ca]")) { const [i, a] = x.dataset.ca.split("."), ci = Number(i), l = b().cats; BE.sel = null;
      if (a === "opt") l[ci].o = l[ci].o ? 0 : 1; else if (a === "up") { [l[ci - 1], l[ci]] = [l[ci], l[ci - 1]]; BE.act = ci - 1; } else if (a === "down") { [l[ci + 1], l[ci]] = [l[ci], l[ci + 1]]; BE.act = ci + 1; }
      else { if (l[ci].i.length && x.dataset.sure !== "1") { x.dataset.sure = "1"; x.textContent = t("Sure?"); return; } l.splice(ci, 1); if (!l.length) l.push({ n: t("Items"), d: "", o: 0, i: [] }); BE.act = Math.min(BE.act, l.length - 1); play("remove"); return beAll(); } play("tap"); return beAll(); }
    if (x = q("[data-ab]")) { const [c, r] = x.dataset.ab.split(".").map(Number), l = b().ab; if (c < l.length) { if (l[c] === r) l.splice(c, 1); else if (l.filter(v => v === r).length < 4) l[c] = r; else return play("error"); } else if (l.filter(v => v === r).length < 4) l.push(r); else return play("error"); play(`step${Math.min(7, l.length % 8)}`); beAb(); return beKeep(); }
    if (x = q("[data-ins]")) { const [ci, ii] = BE.sel.split(".").map(Number), l = b().cats, a = x.dataset.ins;
      if (a === "shut") BE.sel = null; else if (a === "sell") l[ci].i[ii][3] ^= 1; else if (a === "drop") { l[ci].i.splice(ii, 1); BE.sel = null; play("remove"); } else { const d = a === "left" ? -1 : 1, [y] = l[ci].i.splice(ii, 1); let c2 = ci, i2 = ii + d; if (i2 < 0) { c2 = ci - 1; i2 = l[c2].i.length; } else if (i2 > l[ci].i.length) { c2 = ci + 1; i2 = 0; } l[c2].i.splice(i2, 0, y); BE.sel = `${c2}.${i2}`; play("place"); } return beAll(); }
    if (x = q("[data-imb]")) { const [ci, ii] = BE.sel.split(".").map(Number), y = b().cats[ci].i[ii], v = Number(x.dataset.imb); y[2] = y[2] === v ? -1 : v; play("tap"); return beAll(); }
    if (x = q("[data-be]")) { const a = x.dataset.be;
      if (a === "hero") return openHeroPick(ITEM_LIB, id => { b().hero = id; b().ab = []; play("place"); beHead(); beAll(); }); if (a === "save") return beSave(); if (a === "dup") return beSave(true);
      if (a === "share") { const clean = b().id && JSON.stringify(b()) === BE.saved, url = clean ? `${location.origin}/b/${b().id}` : `${location.origin}/items/build/edit?b=${bdPack(b())}`; navigator.clipboard?.writeText(url).then(() => { play("ok"); toast(t(clean ? "Link copied." : "Link copied, with the build inside it. Save it for a short link.")); }); return; }
      if (a === "addcat") { b().cats.push({ n: "", d: "", o: 0, i: [] }); BE.act = b().cats.length - 1; play("open"); beAll(); return $("#be-cats").lastElementChild.querySelector("input").focus(); }
      if (a === "abundo") { b().ab.pop(); play("remove"); beAb(); return beKeep(); } if (a === "abclear") { b().ab = []; play("remove"); beAb(); return beKeep(); }
      if (a === "fresh") { if (x.dataset.sure !== "1") { x.dataset.sure = "1"; x.textContent = t("Sure? Start over"); return; } const h = b().hero; BE.b = { ...bdFresh(), hero: h }; BE.sel = null; BE.act = 0; BE.saved = ""; play("open"); beHead(); return beAll(); } }
    if ((x = q("[data-cat]")) && !q("input,textarea,button")) { BE.act = Number(x.dataset.cat); beCats(); beMarks(); }
  });
  root.addEventListener("focusin", e => { const x = e.target.closest("[data-cat]"); if (x && Number(x.dataset.cat) !== BE.act) { BE.act = Number(x.dataset.cat); root.querySelectorAll("[data-cat]").forEach(c => c.classList.toggle("act", c === x)); beMarks(); } });
  let qt; root.addEventListener("input", e => { const el = e.target, f = el.dataset;
    if (f.bf) { b()[f.bf] = el.value; if (el.tagName === "TEXTAREA") beGrow(el); return beKeep(); }
    if (f.cf) { const [ci, k0] = f.cf.split("."); b().cats[ci][k0] = el.value; if (el.tagName === "TEXTAREA") beGrow(el); if (Number(ci) === BE.act) beMarks(); return beKeep(); }
    if (f.nt != null) { const [ci, ii] = BE.sel.split(".").map(Number); b().cats[ci].i[ii][1] = el.value; beKeep(); clearTimeout(qt); qt = setTimeout(beCats, 500); return; }
    if (f.shopq != null) { BE.q = el.value; clearTimeout(qt); qt = setTimeout(() => { const p = el.selectionStart; beShop(); const i = document.querySelector("dialog.shop-dlg [data-shopq]") || $("#be-shop [data-shopq]"); i?.focus(); i?.setSelectionRange(p, p); }, 140); } });
  beDrag();
}
// ---- dragging: from the shop into a category, between categories, or out of the build to take it out ----
let BD_DRAG = false;
function beDrag() {
  if (BD_DRAG) return; BD_DRAG = true; let d = null; const stop = () => { if (!d) return; clearTimeout(d.hold); d.ghost?.remove(); d.caret?.remove(); document.querySelectorAll(".bd-cat.over").forEach(c => c.classList.remove("over")); d.el.classList.remove("lifted"); document.documentElement.classList.remove("dragging"); d = null; };
  const start = () => { if (!d || d.on) return; d.on = true; const r = d.el.getBoundingClientRect(); d.dx = d.x - r.left; d.dy = d.y - r.top; const g = d.ghost = d.el.cloneNode(true); g.removeAttribute("data-tip"); g.className += " ghost"; g.style.cssText = `width:${r.width}px;height:${r.height}px`; document.body.append(g); d.el.classList.add("lifted"); d.caret = document.createElement("i"); d.caret.className = "bd-caret"; document.documentElement.classList.add("dragging"); play("lift"); navigator.vibrate?.(10); move(d.x, d.y); };
  const move = (x, y) => { d.ghost.style.transform = `translate(${x - d.dx}px,${y - d.dy}px)`; const el = document.elementFromPoint(x, y), cat = el?.closest(".bd-cat.edit"); document.querySelectorAll(".bd-cat.over").forEach(c => c !== cat && c.classList.remove("over")); d.cat = null; if (!cat) { d.caret.remove(); return; } cat.classList.add("over"); d.cat = Number(cat.dataset.cat);
    const box = cat.querySelector(".bd-its"), cards = [...box.querySelectorAll(".bc")]; let at = cards.length; for (let i = 0; i < cards.length; i++) { const r = cards[i].getBoundingClientRect(); if (y < r.bottom && (y < r.top || x < r.left + r.width / 2)) { at = i; break; } } d.at = at; box.insertBefore(d.caret, cards[at] || box.querySelector(".be-plus")); };
  document.addEventListener("pointerdown", e => { const el = e.target.closest(".be [data-shop],.be [data-at],.shop-dlg [data-shop]"); if (!el || e.button || d) return; d = { el, x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType !== "mouse", from: el.dataset.at || null, item: el.dataset.shop || null }; if (d.touch && !el.dataset.shop) d.hold = setTimeout(start, 280); else if (d.touch) d = null; });
  addEventListener("pointermove", e => { if (!d || e.pointerId !== d.id) return; if (!d.on) { const far = Math.hypot(e.clientX - d.x, e.clientY - d.y); if (d.touch) { if (far > 9) stop(); return; } if (far < 6) return; start(); } d.x = e.clientX; d.y = e.clientY; move(e.clientX, e.clientY); const m = 70; if (e.clientY < m) scrollBy(0, -12); else if (e.clientY > innerHeight - m) scrollBy(0, 12); });
  addEventListener("pointerup", e => { if (!d || e.pointerId !== d.id) return; if (!d.on) return stop(); const { cat, at, from, item } = d, l = BE.b.cats; BE.dragged = true; setTimeout(() => { if (BE) BE.dragged = false; }, 60); stop();
    if (cat == null) { if (from) { const [ci, ii] = from.split(".").map(Number); l[ci].i.splice(ii, 1); play("remove"); } BE.sel = null; return beAll(); }
    if (item) bePut(cat, item, at); else { const [ci, ii] = from.split(".").map(Number), [y] = l[ci].i.splice(ii, 1); bePut(cat, y[0], ci === cat && at > ii ? at - 1 : at, y); } BE.act = cat; BE.sel = null; play("place"); beAll(); });
  addEventListener("pointercancel", () => d && stop()); addEventListener("touchmove", e => { if (d?.on) e.preventDefault(); }, { passive: false }); addEventListener("keydown", e => { if (e.key === "Escape" && d?.on) { stop(); } });
}
