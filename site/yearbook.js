// ============================================================
// THE YEARBOOK: the shelf where a finished year stands, and the notes the five write in it before it is closed
// ============================================================
// Until the year is over the book is open: its pages fill up by themselves and each of us can write a note in it. At midnight on
// 31 December (our clock) it is closed and goes on the shelf. The server decides that (server/yearbook.mjs), not this page.
const YB = { notes: {}, unfold: false, draft: null };
const HAND = ["Fountain pen", "Quick", "Loops", "Marker", "Loud"], INK = ["Blue ink", "Black ink", "Red ink", "Green ink", "Violet ink"];
// on the test site the end of the year can be tried out before it's there
const ybTry = () => !!AUTH.test && sessionStorage.getItem("ffx-shut") === "1";
const ybShut = A => Date.now() / 1000 >= A.to || ybTry();
const ybLeft = A => { const s = A.to - Date.now() / 1000, d = Math.floor(s / 86400), h = Math.max(1, Math.floor(s / 3600)); return d >= 1 ? t(d === 1 ? "1 day" : "{n} days", { n: d }) : t(h === 1 ? "1 hour" : "{n} hours", { n: h }); };
// /yearbook is the shelf (or the open book of this year), /yearbook/2026 one year, /yearbook/2026/zes one of us in it, /yearbook/2026/book the book
const ybHref = (A, rest = "") => `/yearbook${ybShut(A) || YB.given ? `/${A.year}` : ""}${rest ? `/${rest}` : ""}`;
const ybNotes = async (y, fresh) => { if (!fresh && YB.notes[y]) return YB.notes[y]; try { const r = await fetch(`/yearnotes?year=${y}`, { cache: "no-store" }); if (r.ok) YB.notes[y] = await r.json(); } catch (e) {} return YB.notes[y] || { notes: {}, max: 320 }; };
const ybHandCls = x => `h${x?.hand || 0} i${x?.ink || 0}`;

// ---------- the shelf ----------
const YB_GLOBE = `<svg class="ysh-globe" viewBox="0 0 120 150" aria-hidden="true"><defs><radialGradient id="ygl" cx=".36" cy=".3" r=".8"><stop offset="0" stop-color="#F4FBFF" stop-opacity=".95"/><stop offset=".45" stop-color="#9CC7DE" stop-opacity=".55"/><stop offset="1" stop-color="#2D5871" stop-opacity=".85"/></radialGradient><linearGradient id="ygb" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7A5210"/><stop offset=".3" stop-color="#F3D68A"/><stop offset=".6" stop-color="#C6932F"/><stop offset="1" stop-color="#6A460C"/></linearGradient><clipPath id="ygc"><circle cx="60" cy="60" r="51"/></clipPath></defs>
  <circle cx="60" cy="60" r="54" fill="#1C3A4C"/><g clip-path="url(#ygc)"><path d="M0 84q30-14 60-6t62-4v50H0z" fill="#EAF4FA"/><path d="M60 26 44 52h8L38 72h15v12h14V72h15L68 52h8z" fill="#1F5B41"/><path d="M60 26l-7 12 5-2 3 3 3-4 4 3z" fill="#fff"/><path d="M84 60l-8 13h5l-6 9h18l-6-9h5z" fill="#2A7051"/><g fill="#fff"><circle cx="28" cy="36" r="2"/><circle cx="38" cy="58" r="1.600"/><circle cx="84" cy="34" r="2"/><circle cx="94" cy="52" r="1.500"/><circle cx="48" cy="20" r="1.500"/><circle cx="74" cy="18" r="1.800"/><circle cx="22" cy="62" r="1.400"/></g></g>
  <circle cx="60" cy="60" r="54" fill="url(#ygl)" opacity=".55"/><path d="M26 36q10-18 28-22" stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none" opacity=".8"/><path d="M22 108h76l9 22q2 12-9 12H22q-11 0-9-12z" fill="url(#ygb)"/><path d="M20 108h80" stroke="#FFE9A8" stroke-width="3"/></svg>`;
const ybBook = (A, year, P) => `<span class="vol-box"><span class="vol-back"></span><span class="vol-leaf"></span><span class="vol-spine"><i></i><b>${year}</b><i></i></span><span class="vol-cover"><i class="vol-rule"></i><em>${esc(t("The Fairfax Yearbook"))}</em><b>${year}</b><span class="vol-crew">${P.map(p => img(thumb(p.photo, 120, 150), "")).join("")}</span><span class="vol-clasp"></span></span></span>`;
function ybCase(A, P) {
  const shut = ybShut(A), done = (A.years || []).filter(y => y.year < A.year || (y.year === A.year && shut)).map(y => y.year); if (shut && !done.includes(A.year)) done.push(A.year);
  const last = Math.max(A.year, ...done), room = Array.from({ length: 3 }, (_, i) => last + 1 + i);
  return `<div class="ysh ${shut ? "shut" : "open"}"><div class="ysh-in">
    ${done.map(y => `<span class="ysh-slot"><a class="vol" href="/yearbook/${y}/book" data-vol="${y}" aria-label="${esc(t("Take the yearbook of {y} off the shelf and open it", { y }))}">${ybBook(A, y, P)}</a><span class="ysh-tag">${y}</span></span>`).join("")}
    ${shut ? "" : `<span class="ysh-slot"><span class="vol ghost" aria-hidden="true"><i></i></span><span class="ysh-tag">${A.year}</span></span><div class="ysh-say"><b>${esc(t("{n} until it's closed", { n: ybLeft(A) }))}</b><p>${esc(t("On 31 December at midnight the book of {y} is closed and goes up here. Until then its pages fill up, and each of us can write in it.", { y: A.year }))}</p>${AUTH.user && !YB.notes[A.year]?.notes?.[AUTH.user.name] ? `<a class="btn ysh-go" href="#notes" data-tonote>${esc(t("Write your note"))}</a>` : ""}</div>`}
    ${shut ? room.map(y => `<span class="ysh-slot free"><span class="ysh-tag">${y}</span></span>`).join("") : ""}${YB_GLOBE}</div></div>
    ${AUTH.test && Date.now() / 1000 < A.to ? `<p class="ysh-try"><button class="btn" type="button" data-shut>${esc(ybTry() ? "Test site: back to today" : "Test site: see it after 31 December")}</button></p>` : ""}`;
}
// a book is taken down, turns its cover to you and opens; then the real one lies there
function ybTake(a) {
  const v = a.dataset.vol, go = () => { YB.unfold = true; navigate(`/yearbook/${v}/book`); }; if (calm() || !a.animate) return go();
  play("book", { late: 1 }); const r = a.getBoundingClientRect(), dx = innerWidth / 2 - r.left - r.width / 2, dy = innerHeight * .46 - r.top - r.height / 2; a.classList.add("go"); a.style.setProperty("--dx", `${dx.toFixed(0)}px`); a.style.setProperty("--dy", `${dy.toFixed(0)}px`); setTimeout(() => play("page"), 520); setTimeout(go, 1050);
}
function ybWire(box, again) {
  box.addEventListener("click", e => {
    const v = e.target.closest("[data-vol]"); if (v && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); return ybTake(v); }
    if (e.target.closest("[data-openbook]")) { e.preventDefault(); e.stopPropagation(); const b = box.querySelector("[data-vol]:last-of-type"), all = box.querySelectorAll("[data-vol]"); return ybTake(all[all.length - 1] || b); }
    if (e.target.closest("[data-shut]")) { const on = !ybTry(); on ? sessionStorage.setItem("ffx-shut", "1") : sessionStorage.removeItem("ffx-shut"); play("card"); return again(); }
    if (e.target.closest("[data-tonote]")) { e.preventDefault(); e.stopPropagation(); $("#notes")?.scrollIntoView({ behavior: calm() ? "auto" : "smooth", block: "center" }); setTimeout(() => $("#yn-text")?.focus({ preventScroll: true }), 500); }
  });
}
// the shelf on its own: what /yearbook shows once the year is over
function viewShelf(A, d) {
  const P = d.players, now = new Date(Date.now() + 10800000).getUTCFullYear(), next = now > A.year ? now : 0;
  view.innerHTML = `<article class="alm"><header class="wk-mast alm-mast"><div><p class="wk-kicker">${esc(t("The Fairfax Yearbook"))}</p><h1 class="wk-title">${esc(t("{y} is on the shelf", { y: A.year }))}</h1><p class="wk-sub">${esc(t("Closed on 31 December {y}. Take it down and read it.", { y: A.year }))}</p></div></header>
    ${ybCase(A, P)}
    <div class="row ysh-acts"><a class="btn solid" href="/yearbook/${A.year}/book" data-openbook>${esc(t("Open the book"))}</a><a class="btn" href="/yearbook/${A.year}">${esc(t("All the numbers of {y}", { y: A.year }))}</a>${next ? `<a class="btn" href="/yearbook/${next}">${esc(t("{y} so far", { y: next }))}</a>` : ""}</div></article>`;
  ybWire(view.firstElementChild, () => { lastSection = null; route(); });
}

// ---------- the notes ----------
function ybNote(p, x, mine) {
  return `<article class="yn ${ybHandCls(x)} ${x ? "" : "none"}"><header>${face(p.name, 80)}<b>${esc(p.name)}</b>${mine && x ? `<button class="yn-ed" type="button" data-yn="edit">${esc(t("Change it"))}</button>` : ""}</header>${x ? `<p class="yn-tx" dir="auto">${esc(x.text)}</p>` : `<p class="yn-no">${esc(t("Nothing from {n} yet.", { n: p.name }))}</p>`}</article>`;
}
function ybWrite(p, x, max) {
  const D = YB.draft ||= { text: x?.text || "", hand: x?.hand || 0, ink: x?.ink || 0 };
  return `<form class="yn me ${ybHandCls(D)}"><header>${face(p.name, 80)}<label for="yn-text">${esc(t("Your note, {n}", { n: p.name }))}</label><span class="yn-count" aria-live="off">${max - [...D.text].length}</span></header>
    <textarea id="yn-text" class="yn-tx" dir="auto" rows="5" maxlength="${max}" placeholder="${esc(t("Something to read again in ten years"))}">${esc(D.text)}</textarea>
    <div class="yn-tools"><div class="yn-hands" role="radiogroup" aria-label="${esc(t("Handwriting"))}">${HAND.map((h, i) => `<button type="button" role="radio" class="h${i}" data-yn="hand" data-v="${i}" aria-checked="${D.hand === i}" aria-label="${esc(t(h))}" title="${esc(t(h))}">Abc</button>`).join("")}</div>
      <div class="yn-inks" role="radiogroup" aria-label="${esc(t("Ink"))}">${INK.map((h, i) => `<button type="button" role="radio" class="i${i}" data-yn="ink" data-v="${i}" aria-checked="${D.ink === i}" aria-label="${esc(t(h))}" title="${esc(t(h))}"></button>`).join("")}</div>
      <button class="btn solid yn-go" type="submit">${esc(t("Write it in"))}</button>${x ? `<button class="btn" type="button" data-yn="cancel">${esc(t("Leave it as it was"))}</button>` : ""}</div></form>`;
}
// box: where they go; A: the year. The editor is there for one of the five, until the book is closed
function ybNotesInto(box, A, P) {
  const shut = () => ybShut(A) || YB.notes[A.year]?.closed, draw = () => {
    const N = YB.notes[A.year] || { notes: {}, max: 320 }, me1 = !shut() && AUTH.user?.name, mine = me1 && N.notes[me1], writing = me1 && (!mine || YB.draft), order = P.slice().sort((a, b) => (b.name === me1) - (a.name === me1) || !!N.notes[b.name] - !!N.notes[a.name]), any = P.some(p => N.notes[p.name]);
    if (shut() && !any) { box.innerHTML = ""; box.hidden = true; return; } box.hidden = false;
    box.innerHTML = `<h2 class="wk-sec">${esc(t(shut() ? "What we wrote in it" : "Write something in it"))}</h2>${shut() ? "" : `<p class="yn-lede">${esc(t(me1 ? "Your note goes into the book in your own handwriting, next to your picture. You can change it until the book is closed." : "Each of the five writes a note in the book before it is closed."))} ${me1 ? "" : memberBtn()}</p>`}
      <div class="yn-grid">${order.filter(p => !shut() || N.notes[p.name]).map(p => p.name === me1 && writing ? ybWrite(p, mine, N.max || 320) : ybNote(p, N.notes[p.name], p.name === me1)).join("")}</div>`;
  };
  draw(); ybNotes(A.year, true).then(() => { if (box.isConnected && document.activeElement?.id !== "yn-text") draw(); });
  box.addEventListener("input", e => { if (e.target.id !== "yn-text") return; YB.draft.text = e.target.value; const m = YB.notes[A.year]?.max || 320; box.querySelector(".yn-count").textContent = m - [...e.target.value].length; });
  box.addEventListener("click", e => { const b = e.target.closest("[data-yn]"); if (!b) return; const k = b.dataset.yn;
    if (k === "edit") { YB.draft = null; const x = YB.notes[A.year].notes[AUTH.user.name]; YB.draft = { ...x }; draw(); $("#yn-text")?.focus(); return play("pencil"); }
    if (k === "cancel") { YB.draft = null; return draw(); }
    if (k === "hand" || k === "ink") { YB.draft[k] = Number(b.dataset.v); const f = b.closest("form"); f.className = `yn me ${ybHandCls(YB.draft)}`; b.parentElement.querySelectorAll("button").forEach(x => x.setAttribute("aria-checked", String(x === b))); play(k === "hand" ? "pencil" : "tap", { vol: .7 }); } });
  box.addEventListener("submit", async e => { e.preventDefault(); const go = box.querySelector(".yn-go"); go.disabled = true;
    try { const r = await fetch("/yearnotes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year: A.year, ...YB.draft }) }), j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
      YB.notes[A.year] = j; const gone = !YB.draft.text.trim(); YB.draft = null; draw(); play(gone ? "rub" : "stamp"); toast(t(gone ? "Your page is empty again." : "It's in the book.")); document.querySelector(".ysh-go")?.remove(); }
    catch (err) { toast(t(err.message)); play("error"); go.disabled = false; } });
}
