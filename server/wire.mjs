// ============================================================
// THE WIRE: what the site says in the squad's Discord channel, word for word
// ============================================================
// Used by the server (server/post.mjs sends it) and by the office (tools/build.mjs puts this file into the page's script), so what teacup reads
// in there is what arrives. Every message is written out here and is off until he switches it on. He can change all of it: what he leaves empty
// stays as it's written here, so a message always has everything Discord asks for.
//
// kind -> { n: its name, when: when it goes out, of: the group, t: title, d: text, f: small print, b: words on the button, c: colour ("" = the news
// decides: green for a win...), v: the words the site fills in, and what each of them stands for }
export const WIRE_GROUPS = [["game", "After a game", "A game gets one message: the first of these five that's switched on and fits."], ["news", "News from the five", ""], ["paper", "The papers", ""], ["hand", "Sent by hand", ""]];
const WIRE_GAME = { player: "who it's about", hero: "their hero", kda: "kills, deaths and assists", rating: "their rating", grade: "their grade", result: "win or loss", length: "how long it took", lines: "how each of us did", others: "how the rest of us did", players: "all of us in it", match: "the game's number" };
const WIRE_MEDALS = { ...WIRE_GAME, what: "“a legendary medal”, or how many", medal: "the medal's name", medals: "each medal, and what it's for" };
export const WIRE = {
  legendary: { n: "A legendary medal", when: "One of us earned one", of: "game", t: "Stop the presses: {player} earned {what}", d: "{medals}\n\n{lines}", f: "Legendary, match {match}", b: "Open the game", c: "#B8862B", v: WIRE_MEDALS },
  rare: { n: "A rare medal", when: "One of us earned one", of: "game", t: "{player} earned {what}: {medal}", d: "{medals}\n\n{lines}", f: "Rare, match {match}", b: "Open the game", c: "#A3262A", v: WIRE_MEDALS },
  great: { n: "A great game", when: "One of us rated {s_tier}% or more", of: "game", t: "{player} had a {rating}% game as {hero}", d: "{kda} in a {length} {result}. Somebody frame this one.\n\n{others}", f: "Grade {grade}, match {match}", b: "Open the game", c: "#C9A227", v: WIRE_GAME },
  low: { n: "A game to forget", when: "One of us rated {low_tier}% or less", of: "game", t: "{player} had one to forget", d: "{kda} as {hero} in a {length} {result}, {rating}%. The ledger forgets nothing.\n\n{others}", f: "Grade {grade}, match {match}", b: "Open the game", c: "#6B4E71", v: WIRE_GAME },
  game: { n: "Any other game", when: "Every game of ours that isn't one of the four above", of: "game", t: "{outcome}: {players}", d: "{lines}\n{medals}", f: "{length}, match {match}", b: "Open the game", c: "", v: { outcome: "Won, Lost, or us against us", ...WIRE_GAME, medals: "new medals, if there are any" } },
  rank: { n: "A new rank", when: "One of us went up or down", of: "news", t: "{player} {moved} {rank}", d: "It was {before} until now.", f: "Ranks", b: "Open the ranks", c: "", v: { player: "who", moved: "“climbed to” or “fell to”", rank: "the new rank", before: "the rank before", points: "their rank points" } },
  milestone: { n: "A milestone", when: "One of us reached a round number", of: "news", t: "{player} hit {number} {what}", d: "It happened as {hero}, {kda} in a {length} {result}.", f: "Milestones", b: "Open the game", c: "#D4A62A", v: { player: "who", number: "the number", what: "games, wins, kills, assists, hours, MVPs or souls", hero: "their hero", kda: "kills, deaths and assists", rating: "their rating", result: "win or loss", length: "how long it took" } },
  memory: { n: "A new memory", when: "One of us put up a clip or a picture", of: "news", t: "{player} put up {memory}", d: "{with}\n{day}\nIt's in the gallery.", f: "Memories", b: "Open it", c: "#2B6FA8", v: { player: "who put it up", memory: "its name", with: "who's in it", day: "when it was" } },
  table: { n: "A table is open", when: "One of us sat down at a party game. Once every two hours for each game", of: "news", t: "{player} opened a table: {game}", d: "{line}\nThe table is {table}. Pull up a chair.", f: "Party games", b: "Take a seat", c: "#3D8B4F", v: { player: "who sat down", game: "which game", line: "what it's about", table: "the table's code" } },
  weekly: { n: "The Fairfax Weekly", when: "Fridays at noon", of: "paper", t: "The Fairfax Weekly, {week}", d: "{games} games, {won} won and {lost} lost, {hours} hours of it.\n\n{best}\n{worst}\n\nThe rest is in the paper.", f: "Out every Friday", b: "Read the paper", c: "#D4A62A", v: { week: "from when to when", games: "games played", won: "games won", lost: "games lost", hours: "hours played", best: "the Player of the Week", worst: "the first line of the Hall of Fame and Shame", awards: "all the awards", shame: "all of the Hall of Fame and Shame", squad: "how each of us did" } },
  yearbook: { n: "The yearbook is closed", when: "New Year", of: "paper", t: "The book of {year} is closed", d: "{games} games, {won} won and {lost} lost, {hours} hours between us. It's on the shelf now, with a page for everybody.\n\n{awards}", f: "The Fairfax Yearbook", b: "Take it off the shelf", c: "#8A4FB5", v: { year: "the year", games: "games played", won: "games won", lost: "games lost", hours: "hours played", awards: "the first few superlatives" } },
  share: { n: "The “Post to Discord” buttons", when: "One of us presses one. While this is off, the buttons aren't on the site", of: "hand", t: "{title}", d: "{text}", f: "{player} sent this from fairfaxstats.com", b: "Open it on the site", c: "", v: { title: "what it is", text: "what the site says about it", player: "who sent it" } }
};
export const WIRE_FROM = "Fairfax";                                  // who the messages come from

// ---- filling in ----
const WIRE_HOLE = /\{(\w+)\}/g, wireBlank = s => !String(s ?? "").replace(/[\s\u200B-\u200D\u2060\uFEFF\u00AD\u3164]/g, "");
// {words} are filled in line by line. A line that only had words with nothing behind them goes, so nothing is left hanging; a word nobody knows goes too
export function wireFill(s, v = {}) {
  const out = []; for (const line of String(s ?? "").split("\n")) { const H = [...line.matchAll(WIRE_HOLE)].map(m => m[1]), some = H.some(k => !wireBlank(v[k])); if (H.length && !some) continue; out.push(line.replace(WIRE_HOLE, (_, k) => v[k] ?? "").replace(/[ \t]+$/, "")); }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
export const wireLost = (kind, s) => [...new Set([...String(s ?? "").matchAll(WIRE_HOLE)].map(m => m[1]))].filter(k => !(k in WIRE[kind].v));   // words in his text the site can't fill in
// text somebody typed (a memory's name, a clue): shown as it is, never as formatting
export const wirePlain = s => String(s ?? "").replace(/([\\*_~`|>#[\]])/g, "\\$1");

// x is the news itself, made by the server: { v: what the words stand for, url, pic: [pictures], thumb, c: its colour, at: when (seconds), who: [Discord ids] }
// mine is what teacup changed about this kind of message: { a: a line above it, t, d, f, b, c, p: "them" or "all" to ping, i: "off" = no picture, nb: no button }
export function wirePost(kind, mine, x, from = {}) {
  const W = WIRE[kind], m = mine || {}, v = x.v || {}, say = k => { const s = wireBlank(m[k]) ? "" : wireFill(m[k], v); return wireBlank(s) ? wireFill(W[k], v) : s; };   // what he wrote, or what's written here when that comes out empty
  const colour = parseInt(String(m.c || x.c || W.c || "#D4A62A").slice(1), 16), ping = m.p === "all" ? "@everyone" : m.p === "them" ? (x.who || []).map(id => `<@${id}>`).join(" ") : "", above = wireBlank(m.a) ? "" : wireFill(m.a, v), pics = m.i === "off" ? [] : (x.pic || []).slice(0, 4);
  const main = { title: say("t"), url: x.url, description: say("d"), color: colour, footer: { text: say("f") }, ...(x.at ? { timestamp: new Date(x.at * 1000).toISOString() } : {}), ...(x.thumb && m.i !== "off" ? { thumbnail: { url: x.thumb } } : {}), ...(pics[0] ? { image: { url: pics[0] } } : {}) };
  return wireFit({ username: from.n, avatar_url: from.pic, content: [ping, above].filter(Boolean).join(" "), allowed_mentions: m.p === "all" ? { parse: ["everyone"] } : { parse: [], ...(m.p === "them" && x.who?.length ? { users: x.who } : {}) }, embeds: [main, ...pics.slice(1).map(u => ({ color: colour, image: { url: u } }))],
    components: m.nb || !x.url ? [] : [{ type: 1, components: [{ type: 2, style: 5, label: say("b"), url: x.url }] }] });
}

// ---- what Discord takes ----
// Everything it asks for is filled in, nothing is empty, too long or a broken address: one of those and it refuses the whole message
const wireCut = (s, n) => { s = String(s ?? "").trim(); if (n < 1) return ""; if (s.length <= n) return s; let t = s.slice(0, n - 1); if (/[\uD800-\uDBFF]$/.test(t)) t = t.slice(0, -1); return `${t.trimEnd()}…`; };
const wireLink = u => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) && x.hostname.includes(".") && String(u).length <= 2000 ? x.href : ""; } catch (e) { return ""; } }, wirePic = u => /^attachment:\/\/[\w.-]+$/.test(u || "") ? u : wireLink(u);
const WIRE_NO = /discord|clyde/i;                                     // Discord doesn't let a webhook call itself that
export function wireFit(p) {
  const o = {}, name = wireCut(String(p.username ?? "").replace(/[@#:`]/g, "").replace(/\s+/g, " "), 80); o.username = wireBlank(name) || WIRE_NO.test(name) || /^(everyone|here)$/i.test(name) ? WIRE_FROM : name; if (wireLink(p.avatar_url)) o.avatar_url = wireLink(p.avatar_url);
  if (!wireBlank(p.content)) o.content = wireCut(p.content, 2000);
  o.allowed_mentions = { parse: (p.allowed_mentions?.parse || []).filter(x => ["everyone", "users", "roles"].includes(x)), ...(p.allowed_mentions?.users?.length ? { users: [...new Set(p.allowed_mentions.users.map(String).filter(x => /^\d{15,22}$/.test(x)))].slice(0, 100) } : {}) };
  let left = 6000; const E = (p.embeds || []).slice(0, 10).map((e, i) => i ? e : { ...e, title: wireBlank(e.title) ? "Fairfax" : e.title, description: wireBlank(e.description) ? "fairfaxstats.com" : e.description }).map(e => {      // the first one always has a title and a text
    const x = {}, take = (s, n) => { const t = wireCut(s, Math.max(0, Math.min(n, left))); left -= t.length; return t; }, foot = wireBlank(e.footer?.text) ? "" : take(e.footer.text, 2048);
    const said = (k, s, n) => { const t = wireBlank(s) ? "" : take(s, n); if (t) x[k] = t; };
    said("title", e.title, 256); said("description", e.description, 4096); if (wireLink(e.url)) x.url = wireLink(e.url); const by = wireBlank(e.author?.name) ? "" : take(e.author.name, 256);
    if (by) x.author = { name: by, ...(wireLink(e.author.url) ? { url: wireLink(e.author.url) } : {}), ...(wireLink(e.author.icon_url) ? { icon_url: wireLink(e.author.icon_url) } : {}) };
    const F = (e.fields || []).filter(f => !wireBlank(f?.name) && !wireBlank(f?.value)).slice(0, 25).map(f => ({ name: take(f.name, 256), value: take(f.value, 1024), ...(f.inline ? { inline: true } : {}) })).filter(f => f.name && f.value); if (F.length) x.fields = F;
    if (foot) x.footer = { text: foot, ...(wireLink(e.footer.icon_url) ? { icon_url: wireLink(e.footer.icon_url) } : {}) };
    if (Number.isFinite(e.color)) x.color = Math.max(0, Math.min(0xFFFFFF, Math.round(e.color))); if (e.timestamp && !Number.isNaN(Date.parse(e.timestamp))) x.timestamp = new Date(e.timestamp).toISOString();
    for (const k of ["image", "thumbnail"]) if (wirePic(e[k]?.url)) x[k] = { url: wirePic(e[k].url) };
    return x;
  }).filter(e => e.title || e.description || e.author || e.fields || e.image || e.thumbnail); if (E.length) o.embeds = E;
  const R = (p.components || []).slice(0, 5).map(r => ({ type: 1, components: (r.components || []).filter(b => b.style === 5 && !wireBlank(b.label) && wireLink(b.url) && wireLink(b.url).length <= 512).slice(0, 5).map(b => ({ type: 2, style: 5, label: wireCut(b.label, 80), url: wireLink(b.url) })) })).filter(r => r.components.length); if (R.length) o.components = R;
  if (!o.content && !o.embeds) o.content = "fairfaxstats.com"; return o;
}
// what Discord would still refuse (nothing, after wireFit). The tests look with this, and the office
export function wireWrong(p) {
  const bad = [], len = (s, a, z, what) => { if (s !== undefined && (wireBlank(s) || s.length < a || s.length > z)) bad.push(what); }; let all = 0; const add = s => { all += (s || "").length; };
  if (!p.content && !p.embeds?.length) bad.push("nothing in it"); len(p.content, 1, 2000, "the line above"); len(p.username, 1, 80, "the name"); if (WIRE_NO.test(p.username || "")) bad.push("the name"); if (p.avatar_url !== undefined && !wireLink(p.avatar_url)) bad.push("the sender's picture"); if ((p.embeds || []).length > 10) bad.push("more than ten boxes");
  (p.embeds || []).forEach((e, i) => { if (!i) for (const [k, l] of [["title", "the title"], ["description", "the text"]]) if (wireBlank(e[k])) bad.push(l); len(e.title, 1, 256, "the title"); len(e.description, 1, 4096, "the text"); if (e.footer) len(e.footer.text ?? "", 1, 2048, "the small print"); if (e.author) len(e.author.name ?? "", 1, 256, "the author"); if ((e.fields || []).length > 25) bad.push("the fields");
    for (const f of e.fields || []) { len(f.name ?? "", 1, 256, "a field's name"); len(f.value ?? "", 1, 1024, "a field's text"); add(f.name); add(f.value); } if (e.url !== undefined && !wireLink(e.url)) bad.push("the link"); for (const k of ["image", "thumbnail"]) if (e[k] && !wirePic(e[k].url)) bad.push("the picture"); if (e.color !== undefined && !(Number.isInteger(e.color) && e.color >= 0 && e.color <= 0xFFFFFF)) bad.push("the colour"); if (e.timestamp !== undefined && Number.isNaN(Date.parse(e.timestamp))) bad.push("the time");
    add(e.title); add(e.description); add(e.footer?.text); add(e.author?.name); if (!e.title && !e.description && !e.author && !e.fields && !e.image && !e.thumbnail) bad.push("an empty box"); }); if (all > 6000) bad.push("too long");
  for (const r of p.components || []) { if (!r.components?.length || r.components.length > 5) bad.push("the buttons"); for (const b of r.components || []) { len(b.label ?? "", 1, 80, "the button"); if (!wireLink(b.url)) bad.push("the button's link"); } } return [...new Set(bad)];
}
