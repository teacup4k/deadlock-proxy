// ============================================================
// THE CARDS OF CODE NAME (/edit): teacup and zes add, change and throw away the cards, words and pictures
// ============================================================
// Who may do what is checked on the server (server/codename.mjs); this page only asks. Pictures are made small here first.
const CE = { j: null, mode: "easy", busy: false, fresh: new Set(), undo: 0 };
const ceName = m => t(m === "hard" ? "Hard" : "Easy");
async function cePost(b, quiet) {
  try { const r = await fetch("/play/cards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: CE.mode, ...b }) }), j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || noAnswer(r)); Object.assign(CE.j, j.cards); return j; }
  catch (e) { if (!quiet) { toast(t(e.message)); play("error"); } return null; }
}
// a picture straight from a phone or a wiki: turned small, its empty border cut off when it's a cut-out
async function ceShrink(file) {
  const bad = () => new Error(t("That file couldn't be opened as a picture."));
  if (!file || !/^image\//.test(file.type || "")) throw bad();
  const im = await createImageBitmap(file).catch(() => new Promise((ok, no) => { const i = new Image(), u = URL.createObjectURL(file); i.onload = () => { URL.revokeObjectURL(u); ok(i); }; i.onerror = () => no(bad()); i.src = u; }));
  const w0 = im.width || 400, h0 = im.height || 300, draw = (sx, sy, sw, sh, max) => { const k = Math.min(1, max / Math.max(sw, sh)), c = document.createElement("canvas"); c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k)); const g = c.getContext("2d", { willReadFrequently: true }); g.imageSmoothingQuality = "high"; g.drawImage(im, sx, sy, sw, sh, 0, 0, c.width, c.height); return c; };
  let c = draw(0, 0, w0, h0, 420), g = c.getContext("2d"), px = g.getImageData(0, 0, c.width, c.height).data, clear = 0, x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { if (px[(y * c.width + x) * 4 + 3] < 24) clear++; else { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  const cut = clear > c.width * c.height * .04; if (cut && x1 <= x0) throw new Error(t("That picture is empty."));
  if (cut) { const k = w0 / c.width; c = draw(x0 * k, y0 * k, (x1 - x0 + 1) * k, (y1 - y0 + 1) * k, 420); }
  const blob = (type, q) => new Promise(ok => c.toBlob(ok, type, q));
  let out = await blob("image/webp", .86); if (out?.type !== "image/webp") out = cut ? out : await blob("image/jpeg", .86);
  if (out.size > 240000) { const s = c; c = document.createElement("canvas"); c.width = s.width >> 1; c.height = s.height >> 1; c.getContext("2d").drawImage(s, 0, 0, c.width, c.height); out = await blob(cut ? out.type : "image/jpeg", .82); }
  return { blob: out, cut };
}
async function ceSend(mode, id, { blob, cut }) {
  const r = await fetch(`/play/cards/pic?${new URLSearchParams({ mode, id, cut: cut ? "1" : "" })}`, { method: "POST", headers: { "Content-Type": blob.type }, body: blob }), j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(t(j.error || noAnswer(r))); Object.assign(CE.j, j.cards); return j;
}
const ceFace = c => { const src = cardPic(c); return `<span class="cw-f ${src ? "pic" : ""}">${src ? `<img class="cw-pic ${c.cut ? "cut" : ""}" src="${esc(src)}" alt="" loading="lazy" draggable="false">` : ""}<b class="cw-w">${esc(c.w)}</b></span>`; };

async function viewCards() {
  const mine = token; wvClose(); if (location.pathname !== "/edit") history.replaceState(history.state, "", "/edit");
  document.body.classList.add("wide");
  await authReady; const [j] = await Promise.all([cwCards(), siteData().catch(() => {})]); if (mine !== token) return;
  const head = `<div class="head"><div><h1>${esc(t("Code Name cards"))}</h1><p class="lede">${esc(t("What gets dealt in Code Name. Only {n} can change these.", { n: and(["you", ...["teacup", ...(SITE.may?.cards || MAY0.cards)].filter(x => x !== me())]) }))}</p></div><div class="row"><a class="btn" href="/codename/SQUAD">${esc(t("Go to the table"))}</a></div></div>`;
  if (!j) { view.innerHTML = head + `<div class="note">${esc(t("Couldn't load the cards. Refresh the page to try again."))}</div>`; return; }
  if (!j.can) { view.innerHTML = `<div class="head"><div><h1>${esc(t("Code Name cards"))}</h1></div></div><div class="note">${AUTH.user ? esc(notYours()) : esc(t("Sign in with Discord to change the cards."))} ${AUTH.user ? "" : memberBtn()} <a class="btn" href="/play">${esc(t("Party games"))}</a></div>`; return; }
  CE.j = j; CE.fresh.clear(); if (store.get("ffx-cards") === "hard") CE.mode = "hard";
  view.innerHTML = `<div class="ce cw">${head}<div class="ce-tabs" role="tablist" aria-label="${esc(t("Which list"))}"></div>
    <form class="ce-add"><label for="ce-new">${esc(t("Add a card"))}</label><div><input id="ce-new" maxlength="3000" autocomplete="off" enterkeyhint="done" placeholder="${esc(t("Zipline"))}"><button class="btn cw-go" type="submit">${esc(t("Add"))}</button></div><small>${esc(t("Several at once? Put a comma between them. Click a card to change it, or drop a picture on it."))}</small></form>
    <div class="ce-grid" id="ce-grid"></div>
    <div class="ce-foot"><p>${esc(t("Keep a copy of both lists, pictures and all. The test site and the real one have their own cards, so this is also how you move them over."))}</p><div class="row"><button class="btn" type="button" data-ce="save">${esc(t("Save a copy"))}</button><label class="btn">${esc(t("Load a copy"))}<input type="file" accept="application/json,.json" id="ce-load" hidden></label></div><p id="ce-loading" role="status"></p></div></div>`;
  ceDraw(); ceWire(view.firstElementChild);
}
function ceDraw() {
  const J = CE.j, need = J.need;
  $(".ce-tabs").innerHTML = ["easy", "hard"].map(m => { const n = J[m].length, ok = n >= need; return `<button type="button" role="tab" class="cw-mode ${m}" data-ce="tab" data-v="${m}" aria-selected="${CE.mode === m}" aria-checked="${CE.mode === m}"><b>${ceName(m)}</b><span>${esc(t(n === 1 ? "1 card" : "{n} cards", { n }))}</span><i class="ce-meter ${ok ? "ok" : ""}" aria-hidden="true"><u style="width:${Math.min(100, n / need * 100)}%"></u></i><small>${esc(ok ? t("Ready to play") : t(need - n === 1 ? "1 more and it can be played" : "{n} more and it can be played", { n: need - n }))}</small></button>`; }).join("");
  const L = J[CE.mode];
  $("#ce-grid").innerHTML = L.length ? L.map(c => `<button type="button" class="ce-card cw-c ${CE.fresh.has(c.id) ? "fresh" : ""}" style="--n:${cwLong(c.w)}" data-ce="open" data-id="${esc(c.id)}" aria-label="${esc(t("Change {w}", { w: c.w }))}"><span class="cw-in">${ceFace(c)}</span>${c.pic ? "" : `<span class="ce-nopic" aria-hidden="true">${CE_CAM}</span>`}</button>`).join("") : `<div class="note">${esc(t("No cards yet. Type the first one up there."))}</div>`;
}
const CE_CAM = `<svg viewBox="0 0 24 24"><path d="M4 7h3.500L9 4.500h6L16.500 7H20v12H4zM12 9.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z"/></svg>`;
async function cePic(id, file, mode = CE.mode) {
  const el = view.querySelector(`.ce-card[data-id="${id}"]`); el?.classList.add("busy");
  try { await ceSend(mode, id, await ceShrink(file)); play("place"); ceDraw(); return true; } catch (e) { toast(e.message); play("error"); return false; } finally { el?.classList.remove("busy"); }
}
function ceUndo(card) {
  document.querySelector(".ce-undo")?.remove(); clearTimeout(CE.undo); const mode = CE.mode, el = document.createElement("div"); el.className = "ce-undo"; el.setAttribute("role", "status");
  el.innerHTML = `<span>${esc(t("{w} is gone.", { w: card.w }))}</span><button type="button" class="btn">${esc(t("Take it back"))}</button>`; document.body.append(el);
  el.querySelector("button").addEventListener("click", async () => { el.remove(); if (await cePost({ action: "undo", id: card.id })) { CE.mode = mode; CE.fresh = new Set([card.id]); play("place"); if ($("#ce-grid")) ceDraw(); } });
  CE.undo = setTimeout(() => el.remove(), 9000);
}
function ceWire(box) {
  box.addEventListener("click", async e => {
    const b = e.target.closest("[data-ce]"); if (!b) return; const k = b.dataset.ce;
    if (k === "tab") { CE.mode = b.dataset.v; store.set("ffx-cards", CE.mode === "hard" ? "hard" : ""); CE.fresh.clear(); play("tap"); return ceDraw(); }
    if (k === "open") return ceCard(b.dataset.id);
    if (k === "save") return ceSave(b);
  });
  box.querySelector(".ce-add").addEventListener("submit", async e => {
    e.preventDefault(); const inp = $("#ce-new"), words = inp.value; if (!words.trim() || CE.busy) return; CE.busy = true;
    const r = await cePost({ action: "add", words }); CE.busy = false; if (!r) return;
    inp.value = ""; CE.fresh = new Set(r.added); play("place"); ceDraw(); inp.focus(); view.querySelector(".ce-card.fresh")?.scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" });
  });
  // a picture dropped on a card
  const over = e => e.target.closest?.(".ce-card");
  box.addEventListener("dragover", e => { if (![...e.dataTransfer.types].includes("Files")) return; e.preventDefault(); const c = over(e); box.querySelectorAll(".ce-card.drop").forEach(x => x !== c && x.classList.remove("drop")); c?.classList.add("drop"); });
  box.addEventListener("dragleave", e => { if (!box.contains(e.relatedTarget)) box.querySelectorAll(".drop").forEach(x => x.classList.remove("drop")); });
  box.addEventListener("drop", e => { if (![...e.dataTransfer.types].includes("Files")) return; e.preventDefault(); const c = over(e); box.querySelectorAll(".drop").forEach(x => x.classList.remove("drop")); if (c && e.dataTransfer.files[0]) cePic(c.dataset.id, e.dataTransfer.files[0]); });
  $("#ce-load").addEventListener("change", e => { const f = e.target.files[0]; e.target.value = ""; if (f) ceLoad(f); });
}
// ---------- one card ----------
function ceCard(id) {
  const mode = CE.mode, find = () => CE.j[mode].find(x => x.id === id), other = mode === "easy" ? "hard" : "easy"; if (!find()) return;
  document.querySelector("dialog.ce-dlg")?.remove(); const d = document.createElement("dialog"); d.className = "ce-dlg cw"; d.setAttribute("aria-label", t("One card"));
  const draw = () => { const c = find(); d.innerHTML = `<button class="door-x" type="button" data-d="close" aria-label="${esc(t("Close"))}">×</button>
    <div class="ce-big cw-c" style="--n:${cwLong(c.w)}"><span class="cw-in">${ceFace(c)}</span></div>
    <form><label for="ce-word">${esc(t("The word on it"))}</label><div class="ce-line"><input id="ce-word" value="${esc(c.w)}" maxlength="24" autocomplete="off" required><button class="btn solid" type="submit">${esc(t("Save"))}</button></div></form>
    <div class="ce-pics"><label class="btn solid">${esc(t(c.pic ? "Change the picture" : "Add a picture"))}<input type="file" accept="image/*" hidden></label>${c.pic ? `<button class="btn" type="button" data-d="nopic">${esc(t("Take it off"))}</button>` : ""}<small>${esc(t("Or paste one, or drop it here."))}</small></div>
    <div class="ce-more"><button class="btn" type="button" data-d="move">${esc(t("Move to {m}", { m: ceName(other) }))}</button><button class="btn danger" type="button" data-d="remove">${esc(t("Delete the card"))}</button></div>`;
    d.querySelector("input[type=file]").addEventListener("change", e => take(e.target.files[0])); };
  const take = async f => { if (!f) return; d.classList.add("busy"); await cePic(id, f, mode); d.classList.remove("busy"); if (d.isConnected && find()) draw(); };
  draw(); document.body.append(d);
  d.addEventListener("submit", async e => { e.preventDefault(); const w = d.querySelector("#ce-word").value; if (w === find().w) return d.close(); if (await cePost({ action: "rename", mode, id, word: w })) { play("pencil"); ceDraw(); d.close(); } });
  d.addEventListener("click", async e => {
    if (e.target === d || e.target.closest('[data-d="close"]')) return d.close(); const b = e.target.closest("[data-d]"); if (!b || b.disabled) return; const k = b.dataset.d, c = find(); b.disabled = true;
    if (k === "nopic" && await cePost({ action: "nopic", mode, id })) { play("remove"); ceDraw(); return draw(); }
    if (k === "move" && await cePost({ action: "move", mode, id })) { play("place"); ceDraw(); d.close(); return toast(t("{w} is in {m} now.", { w: c.w, m: ceName(other) })); }
    if (k === "remove" && await cePost({ action: "remove", mode, id })) { play("remove"); ceDraw(); d.close(); return ceUndo(c); }
    b.disabled = false;
  });
  d.addEventListener("dragover", e => e.preventDefault()); d.addEventListener("drop", e => { e.preventDefault(); take(e.dataTransfer.files[0]); });
  const paste = e => { const f = [...(e.clipboardData?.files || [])].find(x => /^image\//.test(x.type)); if (f) { e.preventDefault(); take(f); } }; document.addEventListener("paste", paste);
  d.addEventListener("close", () => { document.removeEventListener("paste", paste); d.remove(); view.querySelector(`.ce-card[data-id="${id}"]`)?.focus({ preventScroll: true }); });
  d.showModal();
}
// ---------- a copy to keep ----------
const ceB64 = blob => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
async function ceSave(b) {
  b.disabled = true; const out = { what: "fairfax code name cards", saved: new Date().toISOString() };
  try { for (const m of ["easy", "hard"]) out[m] = await Promise.all(CE.j[m].map(async c => ({ w: c.w, ...(/^own:/.test(c.pic || "") ? { pic: await ceB64(await (await fetch(cardPic(c))).blob()), ...(c.cut ? { cut: 1 } : {}) } : c.pic ? { pic: c.pic } : {}) })));
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: "application/json" })); a.download = `code-name-cards-${new Date().toISOString().slice(0, 10)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); play("ok"); }
  catch (e) { toast(t("Couldn't save a copy. Try again.")); }
  b.disabled = false;
}
async function ceLoad(file) {
  let f = null; try { f = JSON.parse(await file.text()); } catch (e) {} const E = Array.isArray(f?.easy) ? f.easy : [], H = Array.isArray(f?.hard) ? f.hard : [], msg = $("#ce-loading");
  if (!E.length && !H.length) { toast(t("That isn't a copy of the cards.")); return; }
  msg.innerHTML = `${esc(t("This puts {a} easy and {b} hard cards on the table and throws away the ones here now.", { a: E.length, b: H.length }))} <button class="btn solid" type="button">${esc(t("Do it"))}</button> <button class="btn" type="button">${esc(t("Leave it"))}</button>`;
  const [yes, no] = msg.querySelectorAll("button"); no.onclick = () => { msg.textContent = ""; };
  yes.onclick = async () => {
    yes.disabled = no.disabled = true; const slim = L => L.map(c => ({ w: c?.w ?? c, pic: /^art:/.test(c?.pic || "") ? c.pic : null })); if (!await cePost({ action: "replace", easy: slim(E), hard: slim(H) })) { msg.textContent = ""; return; }
    const jobs = [["easy", E], ["hard", H]].flatMap(([m, L]) => L.filter(c => /^data:image\//.test(c?.pic || "")).map(c => [m, CE.j[m].find(x => x.w === String(c.w).trim()), c])).filter(x => x[1]); let done = 0; ceDraw();
    for (const [m, card, c] of jobs) { msg.textContent = t("Pictures: {a} of {b}", { a: ++done, b: jobs.length }); try { const raw = atob(c.pic.split(",")[1]), u8 = Uint8Array.from(raw, x => x.charCodeAt(0)); await ceSend(m, card.id, { blob: new Blob([u8], { type: /^data:([\w/]+)/.exec(c.pic)[1] }), cut: c.cut }); } catch (e) { toast(e.message); } }
    msg.textContent = t("Done. The cards are in."); ceDraw(); play("save");
  };
}
