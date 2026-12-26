// ============================================================
// THE YEARBOOK: the shelf where a finished year stands, and the notes the five write in it before it is closed
// ============================================================
// Until the year is over the book lies open on the shelf: its pages fill up by themselves and each of us can write a note in it.
// At midnight on 31 December (our clock) it is closed and stands there as a book you can take down and read.
// The server decides when that is (server/yearbook.mjs), not this page.
const YB = { notes: {}, given: 0, draft: null, air: null, unfold: false };
const HAND = [["Fountain pen", "La Belle Aurore"], ["Quick", "Caveat"], ["Loops", "Homemade Apple"], ["Marker", "Covered By Your Grace"], ["Loud", "Rock Salt"]], INK = ["Blue ink", "Black ink", "Red ink", "Green ink", "Violet ink"];
// on the test site the end of the year can be tried out before it's there
const ybTry = () => { try { return !!AUTH.test && sessionStorage.getItem("ffx-shut") === "1"; } catch (e) { return false; } };
const ybShut = A => Date.now() / 1000 >= A.to || ybTry();
// /yearbook is this year's book, or the shelf once it's over; /yearbook/2026 one year, /yearbook/2026/zes one of us in it, /yearbook/2026/book the book
const ybHref = (A, rest = "") => `/yearbook${ybShut(A) || YB.given ? `/${A.year}` : ""}${rest ? `/${rest}` : ""}`;
async function ybNotes(y, fresh) {
  if (!fresh && YB.notes[y]) return YB.notes[y];
  try { const r = await fetch(`/yearnotes?year=${y}`, { cache: "no-store" }); if (r.ok) YB.notes[y] = await r.json(); } catch (e) {}
  return YB.notes[y] || { notes: {}, max: 320 };
}
const ybSoon = (y, ms = 700) => Promise.race([ybNotes(y), new Promise(r => setTimeout(r, ms, { notes: {}, max: 320 }))]);
const ybCls = x => `yh${x?.hand || 0} yk${x?.ink || 0}`;

// ---------- the shelf ----------
const YB_LAMP = `<svg class="ysh-lamp" viewBox="0 0 260 44" aria-hidden="true"><defs><linearGradient id="yla" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6E4A12"/><stop offset=".25" stop-color="#F6DC93"/><stop offset=".6" stop-color="#B98428"/><stop offset="1" stop-color="#5C3C0C"/></linearGradient></defs><path d="M126 0h8v18h-8z" fill="url(#yla)"/><circle cx="130" cy="4" r="8" fill="url(#yla)"/><rect x="26" y="15" width="208" height="17" rx="8.500" fill="url(#yla)"/><rect x="40" y="29" width="180" height="5" rx="2.500" fill="#FFF3C9"/><circle cx="26" cy="23.500" r="6.500" fill="#E8C872"/><circle cx="234" cy="23.500" r="6.500" fill="#E8C872"/></svg>`;
// three plain ledgers, the ink and a feather
const YB_DESK = `<svg class="ysh-desk" viewBox="0 0 210 230" aria-hidden="true"><defs><linearGradient id="yda" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".3" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".42"/></linearGradient><linearGradient id="ydf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#B9C6D4"/></linearGradient><linearGradient id="ydg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#9FC3D8" stop-opacity=".95"/><stop offset=".3" stop-color="#E9F6FC"/><stop offset=".55" stop-color="#6F9DB6"/><stop offset="1" stop-color="#35586C"/></linearGradient></defs>
  <path d="M10 196q-6 17 0 34h188q6-17 0-34z" fill="#1F4A35"/><path d="M10 196q-6 17 0 34h188q6-17 0-34z" fill="url(#yda)"/><g fill="#D9B45E"><path d="M34 196h4v34h-4zM42 196h2v34h-2zM170 196h4v34h-4zM164 196h2v34h-2z"/><path d="M98 213l6-8 6 8-6 8z"/></g>
  <path d="M24 165q-6 16 0 31h166q6-15 0-31z" fill="#1E3357"/><path d="M24 165q-6 16 0 31h166q6-15 0-31z" fill="url(#yda)"/><g fill="#D9B45E"><path d="M48 165h4v31h-4zM162 165h4v31h-4z"/><path d="M76 179h62v3H76z"/></g>
  <path d="M20 138q-5 14 0 27h152q6-13 0-27z" fill="#8A5A2B"/><path d="M20 138q-5 14 0 27h152q6-13 0-27z" fill="url(#yda)"/><g fill="#3B2210"><path d="M70 143h52v17H70z"/></g><g fill="#E7C678"><path d="M36 138h3v27h-3zM152 138h3v27h-3zM75 150h42v2H75z"/></g>
  <path d="M106 104q-4 2-4 8v18q0 8 8 8h36q8 0 8-8v-18q0-6-4-8z" fill="url(#ydg)"/><path d="M106 116h44v13q0 5-5 5h-34q-5 0-5-5z" fill="#14264E"/><path d="M111 119v12" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".5"/><path d="M112 94h32v10h-32z" fill="#C6932F"/><path d="M112 94h32v3h-32z" fill="#F7E2A0"/>
  <path d="M129 100C122 70 96 34 58 10 44 2 30 0 22 4c4 8 8 11 14 14-4 0-7 0-9 2 5 7 12 11 19 13-3 1-6 2-7 4 7 6 15 9 23 10-2 2-4 3-5 6 8 5 17 7 26 7-2 2-3 4-3 7 9 5 19 6 28 5 7 8 13 18 17 29z" fill="url(#ydf)"/><path d="M129 101C118 66 86 32 32 8" fill="none" stroke="#8794A3" stroke-width="2.200" stroke-linecap="round"/></svg>`;
const YB_GLOBE = `<svg class="ysh-globe" viewBox="0 0 120 150" aria-hidden="true"><defs><radialGradient id="ygl" cx=".36" cy=".3" r=".8"><stop offset="0" stop-color="#F4FBFF" stop-opacity=".95"/><stop offset=".45" stop-color="#9CC7DE" stop-opacity=".55"/><stop offset="1" stop-color="#2D5871" stop-opacity=".85"/></radialGradient><linearGradient id="ygb" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7A5210"/><stop offset=".3" stop-color="#F3D68A"/><stop offset=".6" stop-color="#C6932F"/><stop offset="1" stop-color="#6A460C"/></linearGradient><clipPath id="ygc"><circle cx="60" cy="60" r="51"/></clipPath></defs>
  <circle cx="60" cy="60" r="54" fill="#1C3A4C"/><g clip-path="url(#ygc)"><path d="M0 84q30-14 60-6t62-4v50H0z" fill="#EAF4FA"/><path d="M60 26 44 52h8L38 72h15v12h14V72h15L68 52h8z" fill="#1F5B41"/><path d="M60 26l-7 12 5-2 3 3 3-4 4 3z" fill="#fff"/><path d="M84 60l-8 13h5l-6 9h18l-6-9h5z" fill="#2A7051"/><g fill="#fff"><circle cx="28" cy="36" r="2"/><circle cx="38" cy="58" r="1.600"/><circle cx="84" cy="34" r="2"/><circle cx="94" cy="52" r="1.500"/><circle cx="48" cy="20" r="1.500"/><circle cx="74" cy="18" r="1.800"/><circle cx="22" cy="62" r="1.400"/></g></g>
  <circle cx="60" cy="60" r="54" fill="url(#ygl)" opacity=".55"/><path d="M26 36q10-18 28-22" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none" opacity=".8"/><path d="M22 108h76l9 22q2 12-9 12H22q-11 0-9-12z" fill="url(#ygb)"/><path d="M20 108h80" stroke="#FFE9A8" stroke-width="3"/></svg>`;
const YB_PEN = `<svg class="yob-pen" viewBox="0 0 190 22" aria-hidden="true"><defs><linearGradient id="ypa" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5B6673"/><stop offset=".35" stop-color="#1B222B"/><stop offset="1" stop-color="#05080C"/></linearGradient><linearGradient id="ypb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF0B8"/><stop offset=".5" stop-color="#D2A03A"/><stop offset="1" stop-color="#7A5210"/></linearGradient></defs><path d="M0 11l30-6v12z" fill="url(#ypb)"/><path d="M4 11h20" stroke="#5C3C0C" stroke-width="1"/><path d="M30 4l22-2v18l-22-2z" fill="url(#ypa)"/><path d="M52 1h7v20h-7z" fill="url(#ypb)"/><path d="M59 1h112q15 2 15 10t-15 10H59z" fill="url(#ypa)"/><path d="M112 1h5v20h-5z" fill="url(#ypb)"/><path d="M118 3h46q4 0 4 2.500T164 8h-46z" fill="url(#ypb)"/></svg>`;
// the newest closed one shows its cover, the older ones their backs, like on any shelf
const ybVol = (y, P, back) => `<a class="vol ${back ? "vol-old" : ""}" href="/yearbook/${y}/book" data-vol="${y}" aria-label="${esc(t("Take the yearbook of {y} off the shelf and open it", { y }))}"><span class="vol-box"><span class="vol-back"></span><span class="vol-top"></span><span class="vol-spine"><i></i><b>${y}</b><i></i><i></i></span><span class="vol-cover"><i class="vol-rule"></i><em>${esc(t("The Fairfax Yearbook"))}</em><b>${y}</b><span class="vol-crew">${P.map(p => img(thumb(p.photo, 200, 240), "")).join("")}</span></span><span class="vol-clasp"></span></span></a>`;
const ybOpen = (A, P) => { const N = YB.notes[A.year]?.notes || {}; return `<a class="yob" href="${ybHref(A, "book")}" aria-label="${esc(t("Open the book of {y}", { y: A.year }))}"><span class="yob-in"><span class="yob-p l"><b>${A.year}</b><span class="yob-ph">${P.map(p => `<i style="--c:${esc(p.color)}">${img(thumb(p.photo, 160, 190), "")}</i>`).join("")}</span></span>
  <span class="yob-p r">${P.map(p => { const x = N[p.name]; return `<span class="yob-sig ${x ? ybCls(x) : ""}"><em>${x ? esc(p.name) : ""}</em><small>${esc(p.name)}</small></span>`; }).join("")}</span></span>${YB_PEN}</a>`; };
function ybCase(A, P) {
  const shut = ybShut(A), done = (A.years || []).filter(y => y.year < A.year).map(y => y.year).concat(shut ? A.year : []), me1 = AUTH.user?.name, wrote = me1 && YB.notes[A.year]?.notes?.[me1], units = done.length ? 1 + (done.length - 1) * .3 : 0, vols = done.map((y, i) => i < done.length - 1 ? `<span class="ysh-slot done">${ybVol(y, P, true)}</span>` : `<span class="ysh-slot done ysh-new">${ybVol(y, P)}<span class="ysh-tag">${y}</span></span>`).join(""), y1 = new Date(Date.now() + 108e5).getUTCFullYear();
  return `<section class="ysh ${shut ? "shut" : ""}" aria-label="${esc(t("The shelf"))}">
    <div class="ysh-wall ${done.length && !shut ? "two" : ""}">${YB_LAMP}${YB_DESK}<div class="ysh-row" style="--n:${units + (shut ? 0 : 2.2)};--g:${done.length - (shut ? 1 : 0)}">${vols}${shut ? "" : `<span class="ysh-slot">${ybOpen(A, P)}<span class="ysh-tag">${A.year}</span></span>`}</div>${YB_GLOBE}</div>
    <div class="ysh-board"></div>${done.length && !shut ? `<div class="ysh-wall low"><div class="ysh-row" style="--n:${units};--g:${done.length - 1}">${vols}</div></div><div class="ysh-board low"></div>` : ""}
    <div class="ysh-drawer"><div class="ysh-card"><b>${esc(shut ? t("Closed on 31 December {y}", { y: A.year }) : t("{n} until it's closed", { n: almLeft(A.to) }))}</b><p>${esc(t(shut ? "The book is finished and nobody can write in it any more. Take it off the shelf and read it." : "At midnight on 31 December the book of {y} is closed and stands up here. Until then its pages fill up by themselves, and each of us can write in it.", { y: A.year }))}</p></div>
      <div class="ysh-acts"><a class="btn solid" href="${ybHref(A, "book")}" ${shut ? "data-take" : ""}>${esc(t("Open the book"))}</a>${shut ? `<a class="btn" href="/yearbook/${A.year}">${esc(t("All the numbers of {y}", { y: A.year }))}</a>${y1 > A.year ? `<a class="btn" href="/yearbook/${y1}">${esc(t("{y} so far", { y: y1 }))}</a>` : ""}` : me1 ? (wrote ? "" : `<a class="btn ysh-go" href="#notes" data-tonote>${esc(t("Write your note"))}</a>`) : ""}</div></div>
  </section>${AUTH.test && Date.now() / 1000 < A.to ? `<p class="ysh-try"><button class="btn" type="button" data-shut>${esc(t(ybTry() ? "Test site: back to today" : "Test site: show it after 31 December"))}</button></p>` : ""}`;
}
// Taken off the shelf: the book turns its cover to you and grows, the shelf goes dark behind it. Then the real one lies there, and opens
async function ybTake(a) {
  const y = a.dataset.vol, to = `/yearbook/${y}/book`, box = a.querySelector(".vol-box"); if (YB.air) return;
  YB.unfold = true; if (calm() || !a.animate) return navigate(to);
  play("lift"); const r = a.getBoundingClientRect(), f = a.cloneNode(true), dim = document.createElement("div"), k = Math.min(innerHeight * .7, 640, innerWidth * .8 / r.width * r.height) / r.height, x = innerWidth / 2 - r.left - r.width / 2, z = innerHeight / 2 - r.top - r.height / 2, turned = getComputedStyle(box).transform;
  f.removeAttribute("href"); f.removeAttribute("data-vol"); f.setAttribute("aria-hidden", "true"); f.classList.add("air"); f.style.setProperty("--w", `${box.offsetWidth}px`); Object.assign(f.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }); dim.className = "vol-dim"; document.body.append(dim, f); a.style.visibility = "hidden";
  const how = { duration: 820, easing: "cubic-bezier(.45,.05,.2,1)", fill: "forwards" };
  dim.animate([{ opacity: 0 }, { opacity: 1 }], { ...how, duration: 500 }); f.querySelector(".vol-box").animate([{ transform: turned === "none" ? "rotateY(34deg)" : turned }, { transform: "rotateY(0deg)" }], how);
  YB.air = { f, dim, r }; const gone = setTimeout(ybDrop, 6000); YB.air.gone = gone;
  api(`type=almanac&year=${y}`, 300000).catch(() => {}); lib("page-flip.js", () => window.St).catch(() => {});
  await f.animate([{ transform: "none" }, { transform: `translate(${(x * .12).toFixed(1)}px,${(z * .1 - 34).toFixed(1)}px) scale(${(1 + (k - 1) * .12).toFixed(3)})`, offset: .28 }, { transform: `translate(${x.toFixed(1)}px,${z.toFixed(1)}px) scale(${k.toFixed(3)})` }], how).finished.catch(() => {});
  f.classList.add("free"); play("ok"); navigate(to, false, false);
}
function ybDrop() { const F = YB.air; YB.air = null; if (!F) return; clearTimeout(F.gone); F.f.remove(); F.dim.remove(); }
// ...and the book in the air is laid exactly on the real one
async function ybLand(cover) {
  const F = YB.air; if (!F) return; const r = cover.getBoundingClientRect(), k = r.height / F.r.height; if (!r.height) return ybDrop();
  const to = `translate(${(r.left + r.width / 2 - F.r.left - F.r.width / 2).toFixed(1)}px,${(r.top + r.height / 2 - F.r.top - F.r.height / 2).toFixed(1)}px) scale(${k.toFixed(4)})`;
  F.dim.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, fill: "forwards" }); await F.f.animate([{ transform: getComputedStyle(F.f).transform }, { transform: to }], { duration: 300, easing: "ease-in-out", fill: "forwards" }).finished.catch(() => {});
  play("place"); await F.f.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" }).finished.catch(() => {}); ybDrop();
}
function ybWire(box, again) {
  box.addEventListener("click", e => {
    const plain = !e.metaKey && !e.ctrlKey && !e.shiftKey, v = e.target.closest("[data-vol]") || (e.target.closest("[data-take]") && [...box.querySelectorAll("[data-vol]")].at(-1));
    if (v && plain) { e.preventDefault(); e.stopPropagation(); return ybTake(v); }
    if (e.target.closest("[data-shut]")) { try { ybTry() ? sessionStorage.removeItem("ffx-shut") : sessionStorage.setItem("ffx-shut", "1"); } catch (err) {} play("place"); return again(); }
    if (e.target.closest("[data-tonote]")) { e.preventDefault(); e.stopPropagation(); ybToNote(); }
  });
}
function ybToNote() { const form = $("#notes form"), el = form || $("#notes"); if (!el) return; el.scrollIntoView({ behavior: calm() ? "auto" : "smooth", block: form ? "center" : "start" }); setTimeout(() => $("#yn-text")?.focus({ preventScroll: true }), calm() ? 0 : 450); }
const ybAgain = () => { lastSection = null; route(scrollY); };
// what /yearbook shows once the year is over: the shelf
function viewShelf(A, P) {
  view.innerHTML = `<article class="alm"><header class="wk-mast alm-mast"><div><p class="wk-kicker">${esc(t("The Fairfax Yearbook"))}</p><h1 class="wk-title">${esc(t("{y} is on the shelf", { y: A.year }))}</h1><p class="wk-sub">${esc(t("{g} games, {h} hours and {w} wins between two covers.", { g: n(A.squad.games), h: n(A.squad.hours), w: n(A.squad.wins) }))}</p></div></header>${ybCase(A, P)}</article>`;
  ybWire(view.firstElementChild, ybAgain);
}

// ---------- the notes ----------
const ybNote = (p, x, mine) => `<article class="yn ${ybCls(x)} ${x ? "" : "none"}"><header>${face(p.name, 96)}<b>${esc(p.name)}</b>${mine && x ? `<button class="btn yn-ed" type="button" data-yn="edit">${esc(t("Change it"))}</button>` : ""}</header>${x ? `<p class="yn-tx" dir="auto" data-own="note:${esc(p.name)}">${esc(x.text)}</p>` : `<p class="yn-no">${esc(t("Nothing written yet."))}</p>`}</article>`;
function ybWrite(p, x, max) {
  const D = YB.draft ||= { text: x?.text || "", hand: x?.hand || 0, ink: x?.ink || 0 };
  return `<form class="yn me ${ybCls(D)}"><header>${face(p.name, 96)}<label for="yn-text">${esc(t("Your note, {n}", { n: p.name }))}</label><span class="yn-count">${max - [...D.text].length}</span></header>
    <textarea id="yn-text" class="yn-tx" dir="auto" rows="5" maxlength="${max}" placeholder="${esc(t("Something to read again in ten years"))}">${esc(D.text)}</textarea>
    <div class="yn-tools"><div class="yn-hands" role="group" aria-label="${esc(t("Handwriting"))}">${HAND.map(([h], i) => `<button type="button" class="yh${i}" data-yn="hand" data-v="${i}" aria-pressed="${D.hand === i}" aria-label="${esc(t(h))}" title="${esc(t(h))}">${esc(t("Abc"))}</button>`).join("")}</div>
      <div class="yn-inks" role="group" aria-label="${esc(t("Ink"))}">${INK.map((h, i) => `<button type="button" class="yk${i}" data-yn="ink" data-v="${i}" aria-pressed="${D.ink === i}" aria-label="${esc(t(h))}" title="${esc(t(h))}"></button>`).join("")}</div>
      <span class="yn-end">${x ? `<button class="btn" type="button" data-yn="cancel">${esc(t("Leave it as it was"))}</button>` : ""}<button class="btn solid yn-go" type="submit">${esc(t("Write it in"))}</button></span></div></form>`;
}
// on a player's own page of the year: what they wrote, or the way to write it
const ybOnPage = (p, A) => { const x = YB.notes[A.year]?.notes?.[p.name], own = AUTH.user?.name === p.name && !ybShut(A); return x ? `<div class="yn-solo">${ybNote(p, x)}</div>` : own ? `<p class="yn-solo"><a class="btn solid" href="${ybHref(A)}#notes">${esc(t("Write your note for the book"))}</a></p>` : ""; };
// box: where they go. The editor is there for one of the five until the book is closed
function ybNotesInto(box, A, P) {
  const shut = () => ybShut(A) || YB.notes[A.year]?.closed;
  const draw = () => {
    const N = YB.notes[A.year] || { notes: {}, max: 320 }, me1 = shut() || !mayI("notes") ? "" : AUTH.user?.name, mine = me1 && N.notes[me1], writing = me1 && (!mine || YB.draft);
    const order = P.filter(p => !shut() || N.notes[p.name]).sort((a, b) => (b.name === me1) - (a.name === me1) || !!N.notes[b.name] - !!N.notes[a.name]); box.hidden = !order.length; if (!order.length) return void (box.innerHTML = "");
    box.innerHTML = `<h2 class="wk-sec">${esc(t(shut() ? "What we wrote in it" : "Write in it before it's closed"))}</h2>${shut() ? "" : `<div class="yn-lede"><p>${esc(t(me1 ? "Your note goes on your page in the book, in the handwriting you pick. You can change it until the book is closed." : "Each of the five writes a note on their own page before the book is closed."))}</p>${me1 ? "" : memberBtn("Sign in to write yours")}</div>`}
      <div class="yn-grid ${writing ? "w" : ""} n${order.length}">${order.map(p => p.name === me1 && writing ? ybWrite(p, mine, N.max || 320) : ybNote(p, N.notes[p.name], p.name === me1)).join("")}</div>`;
  };
  draw(); ybNotes(A.year, true).then(() => { if (box.isConnected && document.activeElement?.id !== "yn-text") draw(); });
  box.addEventListener("input", e => { if (e.target.id !== "yn-text") return; touched = true; YB.draft.text = e.target.value; box.querySelector(".yn-count").textContent = (YB.notes[A.year]?.max || 320) - [...e.target.value].length; });
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-yn]"), k = b?.dataset.yn; if (!b) return;
    if (k === "edit") { YB.draft = { ...YB.notes[A.year].notes[AUTH.user.name] }; draw(); $("#yn-text")?.focus(); return void play("pencil"); }
    if (k === "cancel") { YB.draft = null; return draw(); }
    YB.draft[k] = Number(b.dataset.v); b.closest("form").className = `yn me ${ybCls(YB.draft)}`; b.parentElement.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); play(k === "hand" ? "pencil" : "tap");
  });
  box.addEventListener("submit", async e => {
    e.preventDefault(); const go = box.querySelector(".yn-go"); go.disabled = true;
    try {
      const r = await fetch("/yearnotes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year: A.year, ...YB.draft }) }), j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || noAnswer(r));
      const gone = !YB.draft.text.trim(); YB.notes[A.year] = j; YB.draft = null; store.set(`ffx-note-${A.year}`, gone ? "" : "1"); draw(); play(gone ? "remove" : "save"); toast(t(gone ? "Your page is empty again." : "It's in the book."));
      const o = document.querySelector(".yob"); if (o) o.outerHTML = ybOpen(A, P); const w = document.querySelector(".ysh-go"); if (w) w.hidden = !gone;
    } catch (err) { toast(t(err.message)); play("error"); go.disabled = false; }
  });
}
// the biggest size at which a note still fits its place in the book, and how tall it is then
function ybFit(x, w, h, most = 26, least = 12) {
  const el = document.createElement("p"); el.className = `yn-tx yn-fit ${ybCls(x)}`; el.style.width = `${w}px`; el.textContent = x.text; el.dir = "auto"; el.dataset.own = "note"; document.body.append(el);
  let s = most; do el.style.setProperty("--ts", `${s}px`); while (el.offsetHeight > h && (s -= .5) > least); const tall = el.offsetHeight; el.remove(); return { s, h: tall };
}
const ybFonts = N => Promise.race([Promise.all([...new Set(Object.values(N).map(x => x.hand || 0))].map(h => document.fonts.load(`20px "${HAND[h][1]}"`, "Abc 123").catch(() => {}))), new Promise(r => setTimeout(r, 1500))]);
