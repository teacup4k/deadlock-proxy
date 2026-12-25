// ============================================================
// PETS: animals cut out of an old newspaper (tools/pets/make.py prints them from Microsoft's free ones)
// ============================================================
// Every animal is a strip of twelve moments, looking right, feet on the bottom edge; PET_SIZE says how big one moment is. The strip is
// pushed along behind a window the size of one, in twelve steps, so nothing is drawn again while a pet moves. pet-all has everybody once, small.
const PET_KINDS = Object.keys(PET_SIZE), PET_W = 38;                        // the cat's width in hundredths of the card
const petHtml = g => { const s = PET_SIZE[g.data.style] ? g.data.style : "cat"; return `<span class="gx-pet p-${s}" data-pet="${s}" data-petname="${esc(g.data.name || "")}" role="img" aria-label="${esc(g.data.name || t(G_STYLE.pet[s]))}" style="--pw:${(PET_SIZE[s][0] / 157 * PET_W).toFixed(1)};--ph:${PET_SIZE[s].join("/")}"><span class="gx-petin" data-petart="${s}:${Number(g.data.a ?? 16)}"></span></span>`; };
// in another colour: the same print on coloured paper. The dark lines stay dark, pale colours make it paler, dark ones darker
const PET_COATS = new Map();
function petCoat(file, a) {
  const u = FILES[file], c = GCOL[a], key = `${file}:${a}`; if (!c) return Promise.resolve(u);
  if (!PET_COATS.has(key)) PET_COATS.set(key, (async () => {
    const b = await createImageBitmap(await (await fetch(u)).blob()), k = document.createElement("canvas"), x = k.getContext("2d"); k.width = b.width; k.height = b.height; x.drawImage(b, 0, 0);
    for (const [how, much] of [["color", 1], ["hard-light", .3]]) { x.globalCompositeOperation = how; x.globalAlpha = much; x.fillStyle = c; x.fillRect(0, 0, k.width, k.height); }
    x.globalAlpha = 1; x.globalCompositeOperation = "destination-in"; x.drawImage(b, 0, 0); return URL.createObjectURL(await new Promise(ok => k.toBlob(ok, "image/webp", .85)));
  })().catch(() => u));
  return PET_COATS.get(key);
}
async function petFill(root) { for (const x of root.querySelectorAll("[data-petart]")) { const [s, a] = x.dataset.petart.split(":"); x.removeAttribute("data-petart"); const u = await petCoat(`pet-${s}`, Number(a)); if (x.isConnected || root.isConnected) x.innerHTML = `<img src="${u}" alt="" draggable="false" decoding="async" style="--late:-${(Math.random() * 1.8).toFixed(2)}s">`; } }
// for the page where a pet is picked: the small sheet, and the moving one for the pet that is picked or pointed at
const petStill = (s, sheet) => { const i = PET_KINDS.indexOf(s); return `<span class="pet-st" style="--i:${i % 6};--j:${Math.floor(i / 6)}${sheet ? `;--sheet:url('${sheet}')` : ""}"></span>`; };
async function petRow(root, a) {
  const row = root.querySelector(".pets"); if (!row) return; const u = await petCoat("pet-all", a); row.style.setProperty("--sheet", `url("${u}")`);
  const live = async b => { const z = b?.querySelector(".pet-st"); if (!z || z.firstElementChild) return; const s = b.dataset.style, [w, h] = PET_SIZE[s], k = Math.min(1, 170 / w, 154 / h), im = new Image(); z.insertAdjacentHTML("beforeend", `<span class="pet-mv" style="width:${(w * k / 1.76).toFixed(2)}%;aspect-ratio:${w}/${h}" hidden></span>`); const m = z.firstElementChild; im.alt = ""; im.src = await petCoat(`pet-${s}`, a); try { await im.decode(); } catch (e) { return m.remove(); } m.append(im); m.hidden = false; z.classList.add("pet-on"); };
  live(row.querySelector('[aria-pressed="true"]')); row.addEventListener("pointerover", e => live(e.target.closest("[data-style]"))); row.addEventListener("click", e => live(e.target.closest("[data-style]")));
}
const PET_VOICE = { ghost: ["boo"], blackcat: ["cat", .84], poodle: ["dog", 1.32] }, petSays = s => { const [n0, rate = 1] = PET_VOICE[s] || [s]; play(n0, { late: 2, rate }); };
// ---- how they live: a few steps along the nameplate, a look around, a few steps back ----
const PET_PACE = { snail: 3, turtle: 4, ghost: 9, bat: 20, rat: 20, rabbit: 18, dog: 17, crab: 16, camel: 9, trex: 15 };   // hundredths of the plate a second
const PET_SAYS = { cat: ["Mrrp.", "Feed me first.", "No."], blackcat: ["Bad luck? For them.", "Mrrp.", "You didn't see me."], dog: ["Woof.", "I smell a Haze.", "Case closed."], poodle: ["Do not touch the hair.", "Woof, darling."], rat: ["Squeak.", "Got cheese?", "I live here now."], rabbit: ["Late again.", "Hop.", "Any carrots?"], hedgehog: ["Mind the coat.", "Snf snf."], otter: ["My stone.", "Float first, fight later."], monkey: ["Ooh ooh.", "Who gave you the urn?", "I pressed all the buttons."], pig: ["Oink.", "More souls. For me."], camel: ["I'm not in a hurry.", "Pffft.", "I've walked further."], crow: ["Caw.", "Shiny?", "I saw that death."], owl: ["Hoo?", "Read the patch notes.", "I told you so."], duck: ["Quack.", "Quack!", "…quack?"], chick: ["Peep.", "Peep peep.", "I'm the carry."], penguin: ["Noot.", "Too warm in here."], frog: ["Ribbit.", "It is Wednesday."], turtle: ["Almost there.", "Slow is smooth."], snail: ["…", "On my way.", "Be there tomorrow."], crab: ["Snip.", "Sideways is faster."], bat: ["Eek.", "One more game?", "I only play at night."], ghost: ["Boo.", "I'm the last game.", "Whoooo."], trex: ["Rawr.", "Can't reach the parry.", "Big feet, small hands."], dragon: ["I guard the souls.", "Hot in here?", "Bow."] };
// @part pets
document.addEventListener("click", e => {
  const p = e.target.closest?.("[data-pet]"); if (!p || SB.on) return; e.preventDefault(); e.stopPropagation(); const k = p.dataset.pet; petSays(k); p.classList.remove("pat"); void p.offsetWidth; p.classList.add("pat"); p.querySelector(".gx-say")?.remove();
  const L0 = PET_SAYS[k] || ["…"], n0 = p.dataset.petname; p.insertAdjacentHTML("beforeend", `<span class="gx-say">${esc(t(n0 && Math.random() < .4 ? n0 : L0[Math.floor(Math.random() * L0.length)]))}</span>`); clearTimeout(p._s); p._s = setTimeout(() => p.querySelector(".gx-say")?.remove(), 1900);
}, true);
function petStroll(p, now) {
  if (p._t > now || p.closest(".still,.gd-op")) return; if (!p._t) { p._t = now + 600 + Math.random() * 3500; return; }
  const free = 100 - (parseFloat(p.style.getPropertyValue("--pw")) || PET_W) - 2, second = p.previousElementSibling?.classList.contains("gx-pet"), [lo, hi] = second ? [-free / 2, 0] : p.nextElementSibling?.classList.contains("gx-pet") ? [0, free / 2] : [0, free], x0 = p._x || 0;
  let x = lo + Math.random() * (hi - lo); if (Math.abs(x - x0) < 12) x = x0 - lo > (hi - lo) / 2 ? lo : hi;
  const sec = Math.abs(x - x0) / (PET_PACE[p.dataset.pet] || 13); p._x = x; p.style.setProperty("--f", x > x0 ? 1 : -1); p.style.setProperty("--go", `${sec.toFixed(2)}s`); p.style.setProperty("--x", x.toFixed(1)); p.classList.add("go");
  clearTimeout(p._g); p._g = setTimeout(() => p.classList.remove("go"), sec * 1000); p._t = now + sec * 1000 + 2500 + Math.random() * 8000;
}
// @part pets
setInterval(() => { if (document.hidden || calm()) return; const now = performance.now(); document.querySelectorAll(".plaque .gx-pet").forEach(p => petStroll(p, now)); }, 900);
