// ============================================================
// THE DOOR: the five come in with Discord, everybody else as a guest with a name and a hero's face
// ============================================================
// Looking around is free. Changing anything (pictures, memories, hats, builds, words, snowballs) needs one of the five,
// signed in with Discord; the server checks it every time. A guest can sit down at the party games and nothing else.
// AUTH: { configured, user: {name, admin} | null, guest: {id, name, hero, art, pic} | null, test: [names] on the test site }
const ME_KEY = "ffx-me";
let AUTH = { configured: false, user: null, guest: null, test: null, ready: false };
const authTake = a => { AUTH = { ...AUTH, ...a, ready: true }; store.set(ME_KEY, AUTH.user?.name || ""); store.set("ffx-knows", "1"); meChip(); return AUTH; };
const authReady = fetch("/auth/me", { cache: "no-store" }).then(r => r.json()).then(authTake).catch(() => { AUTH.ready = true; meChip(); return AUTH; });
// your name on the site, if you're one of the five. Before the server has answered: whoever was signed in last time here
const me = () => AUTH.ready ? AUTH.user?.name || "" : store.get(ME_KEY);
// who of the five may do what, as teacup set it in the office. This only decides what the page offers; the server checks it again
const MAY0 = { cards: ["zes"], mem_del: [] };
const mayI = k0 => !!AUTH.user && (AUTH.user.admin || (SITE.may?.[k0] || MAY0[k0] || [AUTH.user.name]).includes(AUTH.user.name));
const notYours = () => t("teacup keeps that one for some of us. Ask him.");
const signInHref = () => `/auth/discord?return=${encodeURIComponent(location.pathname + location.search.replace(/[?&]signin=\w+/, ""))}`;
const memberBtn = (label = "Sign in with Discord") => AUTH.test ? `<button type="button" class="btn discord-btn" data-door="squad">${DC_ICON}<span>${esc(t(label))}</span></button>` : `<a class="btn discord-btn" href="${esc(signInHref())}">${DC_ICON}<span>${esc(t(label))}</span></a>`;
async function signOut() { try { await fetch("/auth/logout", { method: "POST" }); } catch (e) {} authTake({ user: null, guest: null }); SB.on && sbSet(false); wvClose(); lastSection = null; route(); }
// one of the five, or stop here: shows the door with the reason. Returns the name, or "" when they didn't come in
async function needSquad(why) { await authReady; if (AUTH.user) return AUTH.user.name; await openDoor({ only: "squad", why }); return AUTH.user?.name || ""; }
// anybody who may play: one of the five or a guest
async function needPlayer(why) { await authReady; if (AUTH.user) return { name: AUTH.user.name }; if (AUTH.guest) return AUTH.guest; await openDoor({ why }); return AUTH.user ? { name: AUTH.user.name } : AUTH.guest; }

function meChip() {
  const el = $("#me-chip"); if (!el) return;
  const nm = me(), g = !nm && AUTH.guest, ph = nm ? photoOf(nm) : g?.pic;
  if (!AUTH.ready && !nm) { el.hidden = true; return; }
  el.innerHTML = nm || g ? `${ph ? `<img src="${esc(thumb(ph, 56, 56))}" alt="">` : ""}<span>${esc(nm || g.name)}</span><small>${esc(t(nm ? "account" : "guest"))}</small>` : `<svg class="me-key" viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="12" r="4.200"/><path d="M12.200 12H21M17.500 12v3.500M20 12v2.500"/></svg><span>${esc(t("Come in"))}</span>`;
  el.classList.toggle("out", !nm && !g); el.setAttribute("aria-label", nm ? t("Your account, {n}", { n: nm }) : g ? t("Your guest pass, {n}", { n: g.name }) : t("Sign in or join as a guest")); el.hidden = false;
}
const ARTS = [["card", "Normal"], ["gloat", "Gloat"], ["critical", "Critical"]];
const passNo = id => { let h = 7; for (const c of String(id || "guest")) h = (h * 31 + c.charCodeAt(0)) % 9973; return String(h).padStart(4, "0"); };
const passCard = (g, hero) => `<div class="pass"><span class="pass-pic">${g.pic ? `<img src="${esc(thumb(g.pic, 300, 400))}" alt="${esc(hero || "")}">` : ""}</span><span class="pass-txt"><small>${esc(t("Guest pass"))}</small><b>${esc(g.name || t("Your name"))}</b><i>${esc(hero ? t("in the likeness of {h}", { h: hero }) : t("pick a face"))}</i></span><span class="pass-no" aria-hidden="true">${esc(t("No. {n}", { n: passNo(g.id) }))}</span></div>`;

let doorOpen = null;
// only: "squad" hides the guests' half. why: one line on what brought them here
function openDoor({ only = "", why = "" } = {}) {
  return doorOpen ||= new Promise(async resolve => {
    await authReady; if (AUTH.guests === false) only = "squad";   // teacup closed the party games for guests (the office)
    const [d, ref] = await Promise.all([siteData().catch(() => ({ players: [] })), only ? null : api("type=wave_ref", 3600000).catch(() => ({ heroes: [] }))]);
    document.querySelector("dialog.door-dlg")?.remove();
    const dlg = document.createElement("dialog"); dlg.className = `door-dlg ${only ? "one" : ""}`;
    const heroes = ref?.heroes || [], g0 = AUTH.guest, S = { name: g0?.name || "", hero: heroes.find(h => h.id === g0?.hero) || heroes[Math.floor(Math.random() * heroes.length)] || null, art: g0?.art || "gloat", q: "" };
    if (S.hero && !S.hero[S.art]) S.art = "card";
    const pic = () => S.hero?.[S.art] || S.hero?.card || null;
    dlg.innerHTML = `<button class="door-x" type="button" data-shut aria-label="${esc(t("Close"))}">×</button>
      <header><h2 tabindex="-1" autofocus>${esc(t(only ? "Squad only" : "Who goes there?"))}</h2>${why ? `<p>${esc(why)}</p>` : ""}</header>
      <div class="door-two">
        <section class="door-m"><h3>${esc(t("The five"))}</h3><p>${esc(t("Discord tells us it's really you. We only see your Discord name, never your password."))}</p>
          ${AUTH.test ? `<p class="door-test"><b>${esc(t("Test site"))}</b> ${esc(t("Discord can't sign anyone in here, so stand in for one of us. The real site only has the Discord button."))}</p><div class="door-faces">${d.players.map(p => `<button type="button" data-as="${esc(p.name)}">${img(thumb(p.photo, 144, 144), "")}<span>${esc(p.name)}</span></button>`).join("")}</div>`
            : AUTH.configured ? `<a class="btn discord-btn" href="${esc(signInHref())}">${DC_ICON}<span>${esc(t("Sign in with Discord"))}</span></a>` : `<p class="note">${esc(t("Discord sign-in isn't set up yet."))}</p>`}</section>
        ${only ? "" : `<section class="door-g"><h3>${esc(t("Guests"))}</h3><p>${esc(t("Pick a name and a face and play the party games with us."))}</p>
          <div id="door-pass"></div>
          <p class="door-note">${esc(t("Your name, your face and the games you play go in teacup's guest book."))}</p>
          <form id="door-form"><label class="door-name"><span>${esc(t("Name"))}</span><input name="n" maxlength="16" autocomplete="nickname" value="${esc(S.name)}" placeholder="${esc(t("2 to 16 letters"))}" required></label>
            <div class="door-arts" role="group" aria-label="${esc(t("Which picture"))}"></div>
            <input class="tg-q door-q" type="search" placeholder="${esc(t("Search heroes"))}" aria-label="${esc(t("Search heroes"))}"><div class="door-heroes"></div>
            <div class="row door-go"><button class="btn solid" type="submit">${esc(t(g0 ? "Save my pass" : "Come in as a guest"))}</button><span class="mem-msg" role="status"></span></div></form></section>`}
      </div>
      <p class="door-foot">${g0 && !only ? `<button class="linkish" type="button" data-out>${esc(t("Hand the pass back"))}</button> ` : ""}<button class="linkish" type="button" data-shut>${esc(t(only ? "Not now" : "Just looking around"))}</button></p>`;
    document.body.append(dlg);
    const pass = () => { const el = dlg.querySelector("#door-pass"); if (!el) return; el.innerHTML = passCard({ id: g0?.id, name: S.name, pic: pic() }, S.hero?.name);
      dlg.querySelector(".door-arts").innerHTML = ARTS.map(([a, l]) => `<button type="button" data-art="${a}" aria-pressed="${S.art === a}" ${S.hero?.[a] ? "" : "disabled"}>${S.hero?.[a] ? `<img src="${esc(thumb(S.hero[a], 96, 96))}" alt="">` : ""}<span>${esc(t(l))}</span></button>`).join(""); };
    const wall = () => { const el = dlg.querySelector(".door-heroes"); if (!el) return; const q = S.q.trim().toLowerCase(); el.innerHTML = heroes.filter(h => !q || h.name.toLowerCase().includes(q)).map(h => `<button type="button" data-hero="${h.id}" aria-pressed="${S.hero?.id === h.id}">${img(thumb(h.card, 112, 112), "")}<span>${esc(h.name)}</span></button>`).join("") || `<p class="muted all">${esc(t("No hero by that name."))}</p>`; };
    pass(); wall();
    dlg.addEventListener("click", async e => {
      if (e.target === dlg || e.target.closest("[data-shut]")) return dlg.close();
      if (e.target.closest("[data-out]")) { dlg.close(); return signOut(); }
      const as = e.target.closest("[data-as]"); if (as) { as.disabled = true; await fetch("/auth/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ as: as.dataset.as }) }); authTake(await (await fetch("/auth/me", { cache: "no-store" })).json()); play("door"); dlg.close("in"); return; }
      const h = e.target.closest("[data-hero]"); if (h) { S.hero = heroes.find(x => x.id === Number(h.dataset.hero)); if (!S.hero[S.art]) S.art = "card"; dlg.querySelectorAll("[data-hero]").forEach(b => b.setAttribute("aria-pressed", String(b === h))); play("tap"); return pass(); }
      const a = e.target.closest("[data-art]"); if (a) { S.art = a.dataset.art; play("tap"); return pass(); }
    });
    dlg.querySelector("[name=n]")?.addEventListener("input", e => { S.name = e.target.value; const b = dlg.querySelector(".pass-txt b"); if (b) b.textContent = S.name || t("Your name"); dlg.querySelector(".door-go .mem-msg").textContent = ""; });
    dlg.querySelector(".door-q")?.addEventListener("input", e => { S.q = e.target.value; wall(); });
    dlg.querySelector("#door-form")?.addEventListener("submit", async e => {
      e.preventDefault(); const msg = dlg.querySelector(".door-go .mem-msg"), btn = dlg.querySelector(".door-go .btn"); btn.disabled = true; msg.textContent = "";
      try { const r = await fetch("/auth/guest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: S.name, hero: S.hero?.id, art: S.art }) }), j = await r.json(); if (!r.ok) throw new Error(j.error || noAnswer(r)); authTake({ guest: { ...j.guest, pic: j.guest.pic || pic() } }); play("door"); toast(t("Welcome, {n}. The party games are open.", { n: j.guest.name })); dlg.close("in"); }
      catch (err) { msg.textContent = err.message; btn.disabled = false; play("error"); }
    });
    dlg.addEventListener("close", () => { const came = dlg.returnValue === "in"; dlg.remove(); doorOpen = null; if (came) doorAfter(); resolve(came); });
    dlg.showModal(); play("open");
  });
}
// what's on the page may look different to the person who just came in
function doorAfter() {
  // at a table (or turned away from one a moment ago): sit down again as who you are now
  if (WV.room || (/^\/(codename|wavelength|imposter)\/./.test(location.pathname) && view.querySelector("[data-door]"))) { wvClose(); lastSection = null; return void route(); }
  if (["", "p", "memories", "winter", "medals"].includes(location.pathname.split("/")[1] || "") || /^\/(edit|play|b\/|items\/build|yearbook)/.test(location.pathname)) { forget(); const y = scrollY; lastSection = null; route(y); } }
document.addEventListener("click", e => { const b = e.target.closest("[data-door]"); if (b) { e.preventDefault(); openDoor({ only: b.dataset.door === "squad" ? "squad" : "" }); } });

// ---------- your account (top right): your picture, your page, sign out. Guests get their pass instead ----------
const ACCT = { hero: null, art: "card", q: "" };
async function openAccount() {
  await authReady;
  if (!AUTH.user) return openDoor();
  const [d, ref] = await Promise.all([siteData(), api("type=wave_ref", 3600000).catch(() => ({ heroes: [] })), winterReady]);
  const p = d.players.find(x => x.name === me()); if (!p) return;
  document.querySelector("dialog.acct-dlg")?.remove();
  const dlg = document.createElement("dialog"); dlg.className = "acct-dlg"; document.body.appendChild(dlg);
  const draw = () => {
    const q = ACCT.q.trim().toLowerCase(), list = ref.heroes.filter(h => !q || h.name.toLowerCase().includes(q)), hero = ref.heroes.find(h => h.id === ACCT.hero);
    dlg.innerHTML = `<div class="acct">
      <header class="acct-top">${img(thumb(p.photo, 200, 260), p.name, "acct-me")}<div><small>${esc(t(AUTH.test ? "Test site: standing in for" : "Signed in with Discord as"))}</small><h2>${esc(p.name)}</h2>
        <div class="row"><a class="btn wv-go" href="/p/${slug(p.name)}" data-close>${esc(t("Open my profile"))}</a>${AUTH.user.admin ? `<a class="btn" href="/admin" data-close>${esc(t("The office"))}</a>` : ""}${!AUTH.user.admin && mayI("cards") ? `<a class="btn" href="/edit" data-close>${esc(t("Code Name cards"))}</a>` : ""}${WSET.can_edit ? `<a class="btn" href="/winter" data-close>${esc(t("Everyone's hats"))}</a>` : ""}${AUTH.test ? `<button class="btn" type="button" data-switch>${esc(t("Stand in for someone else"))}</button>` : ""}<button class="btn" type="button" data-signout>${esc(t("Sign out"))}</button></div></div>
        <button class="acct-x" type="button" data-close aria-label="${esc(t("Close"))}">×</button></header>
      ${!mayI("icon") ? "" : `<h3>${esc(t("Change your picture"))}</h3>
      <p class="muted">${esc(t("Pick a hero, then its normal, gloat or critical art. Everyone sees it: on the site and in the bot's pictures."))}</p>
      ${hero ? `<div class="acct-arts">${ARTS.map(([a, l]) => `<button type="button" data-art="${a}" aria-pressed="${ACCT.art === a}" ${hero[a] ? "" : "disabled"}>${hero[a] ? `<img src="${esc(thumb(hero[a], 240, 320))}" alt="">` : `<span class="na">${esc(t("not available"))}</span>`}<b>${esc(t(l))}</b></button>`).join("")}</div>
        <div class="row acct-save"><button class="btn wv-go" type="button" data-save ${hero[ACCT.art] ? "" : "disabled"}>${esc(t("Use {hero} as my picture", { hero: hero.name }))}</button><button class="btn link" type="button" data-unpick>${esc(t("Pick another hero"))}</button><span class="acct-msg" role="status"></span></div>`
      : `<input class="tg-q acct-q" type="search" placeholder="${esc(t("Search heroes"))}" value="${esc(ACCT.q)}">
        <div class="acct-heroes">${list.map(h => `<button type="button" data-hero="${h.id}">${img(thumb(h.card || h.image, 120, 120), h.name)}<span>${esc(h.name)}</span></button>`).join("")}</div>
        <div class="row acct-save"><button class="btn link" type="button" data-reset>${esc(t("Go back to my original picture"))}</button><span class="acct-msg" role="status"></span></div>`}`}
    </div>`;
  };
  const save = async body => {
    const msg = dlg.querySelector(".acct-msg"); if (msg) msg.textContent = t("Saving…");
    try {
      const r = await fetch("/?type=set_icon", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || "failed");
      forget(); site = null; await siteData(true); meChip(); play("save"); dlg.close(); lastSection = null; route();
    } catch (e) { if (msg) msg.textContent = e.message; }
  };
  dlg.addEventListener("click", e => {
    if (e.target === dlg || e.target.closest("[data-close]")) return dlg.close();
    if (e.target.closest("[data-switch]")) { dlg.close(); return openDoor({ only: "squad" }); }
    if (e.target.closest("[data-signout]")) { dlg.close(); return signOut(); }
    const h = e.target.closest("[data-hero]"); if (h) { ACCT.hero = Number(h.dataset.hero); const hh = ref.heroes.find(x => x.id === ACCT.hero); ACCT.art = hh?.gloat ? "gloat" : "card"; play("tap"); return draw(); }
    const a = e.target.closest("[data-art]"); if (a) { ACCT.art = a.dataset.art; play("tap"); return draw(); }
    if (e.target.closest("[data-unpick]")) { ACCT.hero = null; return draw(); }
    if (e.target.closest("[data-save]")) return save({ hero_id: ACCT.hero, art: ACCT.art });
    if (e.target.closest("[data-reset]")) return save({ art: "reset" });
  });
  let qt; dlg.addEventListener("input", e => { if (!e.target.matches(".acct-q")) return; clearTimeout(qt); qt = setTimeout(() => { ACCT.q = e.target.value; draw(); const q = dlg.querySelector(".acct-q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 150); });
  dlg.addEventListener("close", () => dlg.remove());
  ACCT.hero = null; ACCT.q = ""; draw(); dlg.showModal();
}
