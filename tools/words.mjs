// ============================================================
// EVERY PIECE OF WRITING ON THE SITE, for the office's search
// ============================================================
// tools/build.mjs calls this while it cuts the script into parts. It reads the script the way a browser would and writes down each text
// that's shown: what it says, what it is (a button, the grey words in a box, a heading...) and where it stands. The office (site/office.js)
// searches that list, so a text can be found by typing what it says. Three kinds of source:
//   1. what t("...") is given: changed through SITE.words;
//   2. strings in lists that read like text and reach t() later: the same, and by what the page says (SITE.texts), to be sure;
//   3. what the server writes itself (the Weekly's awards, the lines under the boards, "Sign in with Discord first."): SITE.texts. Where
//      it fills something in, the line has a hole: "best this week: {hero} {k}/{d}/{a}".
import fs from "node:fs"; import * as acorn from "acorn";

// what a text is: one letter each, named for people in the office
//   p grey words in a box   b button   h heading   l name of a field   o choice in a list   c head of a column   k link
//   i shows when you point at it   s read aloud, not shown   m message   d describes a picture   v name of the browser's tab   n menu   t text
const nameOf = f => f?.type === "Identifier" ? f.name : f?.type === "MemberExpression" && !f.computed ? f.property.name : "";
const VOID = new Set("area br col embed hr img input link meta source track wbr path circle rect line ellipse polygon polyline use stop image".split(" "));
const ATTR = { placeholder: "p", "aria-label": "s", title: "i", "data-tip": "i", alt: "d", value: "b", label: "o" };
function kindIn(before) {
  const lt = before.lastIndexOf("<"), gt = before.lastIndexOf(">");
  if (lt > gt && /^<[a-z/]/i.test(before.slice(lt))) return ATTR[/([\w-]+)\s*=\s*"[^"]*$/.exec(before.slice(lt))?.[1]] || null;
  const open = [];
  for (const m of before.matchAll(/<(\/?)([a-z][\w-]*)((?:"[^"]*"|[^">])*)>/gi)) { const tag = m[2].toLowerCase(); if (VOID.has(tag) || m[3].endsWith("/")) continue; if (!m[1]) open.push([tag, m[3]]); else { const i = open.map(x => x[0]).lastIndexOf(tag); if (i >= 0) open.length = i; } }
  for (const [tag, at] of open.reverse()) {
    if (tag === "button" || tag === "summary" || (tag === "a" && /class="[^"]*\bbtn\b/.test(at))) return "b";
    if (/^h[1-6]$/.test(tag)) return "h"; if (tag === "option") return "o"; if (tag === "th" || tag === "dt") return "c"; if (tag === "label" || tag === "legend") return "l"; if (tag === "a") return "k"; }
  return open.length || /<\/?[a-z]/i.test(before) ? "t" : null;
}
// what stands in front of a call, through all the templates it's nested in, and what is done with it
function kindOf(line) {
  let before = ""; const call = line.at(-1);
  for (let i = line.length - 2; i >= 0; i--) {
    const p = line[i], c = line[i + 1];
    if (p.type === "TemplateLiteral") { const at = p.expressions.indexOf(c); if (at >= 0) before = p.quasis.slice(0, at + 1).map(q => q.value.cooked).join("\u0001") + before; }
    else if (p.type === "CallExpression" && p.callee !== c) {
      const f = nameOf(p.callee); if (/^(toast|say|confirm)$/.test(f)) return "m"; if (f === "tip") return "i"; if (f === "dcBtn" || f === "ofBtn") return "b";
      if (f === "setAttribute" && p.arguments[1] === c) return ATTR[p.arguments[0].value] || "t"; if (f === "img" && p.arguments[1] === c) return "d"; }
    else if (p.type === "NewExpression" && nameOf(p.callee) === "Error") return "m";
    else if (p.type === "AssignmentExpression" && p.right === c && !before) { const to = nameOf(p.left); if (to === "placeholder") return "p"; if (to === "title") return nameOf(p.left.object) === "document" ? "v" : "i"; if (to === "ariaLabel") return "s"; }
    const k = before && kindIn(before); if (k && k !== "t") return k;
    if (/Function/.test(p.type) && before && k) return k;
  }
  return (before && kindIn(before)) || (call && "t");
}

// where a text stands: by the function that writes it, else by the part of the script it's in
const PLACE = [[/^(viewHome|homeFront|homePulse|homeOrder|nightNews|chase|legend|heatOf|liveCard|startLive|sizeWord|rankLine|frontHead)/, "home"], [/^(sb|ban)[A-Z]/, "snowballs"], [/^(gameSlip|resWord|resTxt)/, "slips"], [/^(snowInit|sfxPaint|meChip|setStatus|applyLang)$/, "frame"], [/^(route|errorBox|lostFile|grab|shutNote|noSeat)$/, "trouble"],
  [/^(dc[A-Z]|shot)/, "discord"], [/^(alm|yb)/, "book"], [/^openPicture/, "picture"], [/^imp[A-Z]/, "imposter"], [/^wv[A-Z]/, "wavelength"], [/^(cw|cn)[A-Z]/, "codename"], [/^mem[A-Z]/, "memories"], [/^(itemTip|itemCard|itemsTabs|bdItem|openItem)/, "items"], [/^(pfHat|hat|openHat)/, "winter"], [/^(hx|gc)[A-Z]/, "player"], [/^(GAMES|PG_|pg[A-Z])/, "party"], [/^(NUMS|and$|ago$|day$|word$)/, "all"]];
const placeOf = (fn, part) => PLACE.find(([re]) => re.test(fn || ""))?.[1] || null;

// a string in a list that reads like text, and not like a class, a selector, a file or a bit of drawing
const JUNK = /[<>=;\\"]|^[\s#./@([_-]|https?:|^\W*$|url\(|\brgba?\(|^[a-z][\w-]*$|^[a-z]+[A-Z]\w*$|^[\w-]+:[\w-]|^M[\d. -]|\{(?!\w+\})|[\w)]\{|^[\d.%px ]+$|--|^[A-Z][a-z]+[A-Z]\w+$|^[A-Za-z][\d.-]+[A-Za-z ]|^X-|^v\d|\w\([^ ]*\)$|^[^\s]*[/,][^\s]*$|\.\w{2,4}$|_\w+$|^\d-digit$|^[A-Z][a-z]+-[A-Z][a-z]+$|^\w+\.\w+ \w+$/;
const CAPS = new Set(["DMG", "OBJ", "HEAL", "K / D / A"]);   // heads of columns, written in capitals only
const sayable = v => typeof v === "string" && (CAPS.has(v) || v.length > 1 && v.length < 600 && /[a-z]/.test(v) && (!JUNK.test(v) || /^[A-Z][^<>=;\\"{}]*[a-z] [^<>=;\\"{}]*[.!?…]$/.test(v)));
const DATES = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/, NOT = new Set(["Worker", "Mg", "Content-Type"]);
// calls whose strings are never shown
const MUTE = new Set("$ querySelector querySelectorAll closest matches addEventListener removeEventListener getAttribute setAttribute removeAttribute hasAttribute createElement createElementNS play api fetch part lib get set add remove toggle contains getPropertyValue setProperty startsWith endsWith split join medalArt thumb stage getContext toBlob addFile pgHero pgStar log warn observe toLocaleDateString toLocaleTimeString toLocaleString matchMedia".split(" "));
const LISTS_ONLY = /^(MEDAL_ITEM|FACES|OF_|YB_FACES|HATS?_|RANK_TIERS|RANK_REPO)/;     // names that come with the game (they are found as names), and typefaces

export function collect({ body, home, names, html, classes, faces, root }) {
  const W = new Map(), put = (v, on, sure, kind) => { if (!v || !/[A-Za-z]/.test(v)) return; const w = W.get(v) || W.set(v, { on: new Set(), sure: 0, kinds: new Set() }).get(v); for (const p of [].concat(on)) w.on.add(p); if (sure) w.sure = 1; if (kind) w.kinds.add(kind); };
  const drawn = v => !/[A-Z.!?,’']/.test(v) && v.split(" ").every(x => classes.has(x)) && v.split(" ").length > 1;
  const said = (n, on, kind) => { if (!n) return;
    if (n.type === "Literal") typeof n.value === "string" && put(n.value, on, 1, kind); else if (n.type === "TemplateLiteral" && !n.expressions.length) put(n.quasis[0].value.cooked, on, 1, kind);
    else if (n.type === "ConditionalExpression") { said(n.consequent, on, kind); said(n.alternate, on, kind); } else if (n.type === "LogicalExpression") { said(n.left, on, kind); said(n.right, on, kind); }
    else if (n.type === "MemberExpression") { const o = n.object; if (o.type === "ObjectExpression") o.properties.forEach(q => said(q.value, on, kind)); if (o.type === "ArrayExpression") o.elements.forEach(q => said(q, on, kind)); } };
  body.forEach((top, i) => {
    if (!home[i] || home[i] === "admin") return; const fn = names[i][0] || "", on = placeOf(fn, home[i]) || home[i].split("-"), quiet = LISTS_ONLY.test(fn);
    (function walk(n, line) {
      if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(x => walk(x, line));
      const here = [...line, n];
      if (n.type === "CallExpression") { const f = nameOf(n.callee); if (f === "t") said(n.arguments[0], on, kindOf(here)); if (MUTE.has(f)) { walk(n.callee, here); n.arguments.forEach(a => a.type !== "Literal" && walk(a, here)); return; } }
      if (n.type === "BinaryExpression" && /^[!=]==?$/.test(n.operator)) { for (const x of [n.left, n.right]) if (x.type !== "Literal") walk(x, here); return; }
      if (n.type === "SwitchCase") return walk(n.consequent, here);
      if (n.type === "Literal" && !quiet && sayable(n.value) && !DATES.test(n.value) && !NOT.has(n.value) && !faces.has(n.value) && !drawn(n.value)) put(n.value, on, 0, null);
      for (const k in n) if (k !== "loc" && k !== "range" && !(k === "key" && n.type === "Property" && !n.computed)) walk(n[k], here);
    })(top, []);
  });
  for (const m of html.matchAll(/data-t="([^"]+)"/g)) put(m[1], "menu", 1, "n");
  for (const m of html.matchAll(/data-tl="([^"]+)"/g)) put(m[1], "frame", 1, "s");
  for (const x of W.values()) if (!x.kinds.size) x.kinds.add("t");
  // ---- what the server writes ----
  const NOBODY = /^(Unknown|Invalid|Missing|Endpoint|Worker Exception|Use POST|Not found|Match \{|A test was|No recent squad games to test|Expected)/;   // only the bot or a wrong address ever hears these
  const S = new Map(), read = f => acorn.parse(fs.readFileSync(`${root}/${f}`, "utf8"), { ecmaVersion: "latest", sourceType: "module", ranges: true });
  const keep = (v, on, kind) => { v = v.trim(); if (!/[A-Za-z]{2}/.test(v.replace(/\{\w+\}/g, "")) || NOBODY.test(v)) return; if (W.has(v)) { W.get(v).sure = 0; return; } const s = S.get(v) || S.set(v, { on: new Set(), kind }).get(v); s.on.add(on); };
  // a template with something filled in becomes a line with holes, each named after what goes in it
  const holes = n => { const had = {}; return n.quasis.map((q, i) => { const e = n.expressions[i]; if (!e) return q.value.cooked; const deep = x => x?.type === "MemberExpression" ? (x.computed ? deep(x.object) : x.property.name) : x?.type === "Identifier" ? x.name : x?.type === "CallExpression" ? (/heroName/.test(nameOf(x.callee)) ? "hero" : /^wkName|nick/.test(nameOf(x.callee)) ? "name" : /toFixed|toLocaleString/.test(nameOf(x.callee)) ? deep(x.callee.object) : x.arguments[0] ? deep(x.arguments[0]) : nameOf(x.callee)) : x?.type === "LogicalExpression" || x?.type === "BinaryExpression" ? deep(x.left) : x?.type === "ConditionalExpression" ? deep(x.test) : "n"; let h = String(deep(e) || "n"); h = /hero/i.test(h) ? "hero" : /name|nick|^by$|^who$/i.test(h) ? "name" : /^[kda]$/.test(h) ? h : "n"; had[h] = (had[h] || 0) + 1; return q.value.cooked + `{${had[h] > 1 ? h + had[h] : h}}`; }).join(""); };
  const strings = (n, f) => { (function walk(x) { if (!x || typeof x !== "object") return; if (Array.isArray(x)) return x.forEach(walk); if (x.type === "ConditionalExpression") { walk(x.consequent); walk(x.alternate); return; } if (x.type === "Literal" && typeof x.value === "string") return f(x.value); if (x.type === "TemplateLiteral") return f(holes(x)); if (x.type === "MemberExpression" || x.type === "Identifier") return; if (x.type === "CallExpression") return x.arguments.forEach(walk); for (const k in x) if (k !== "range" && k !== "test" && !(k === "key" && !x.computed)) walk(x[k]); })(n); };
  const bits = (v, on, kind) => { for (const b of v.split(" · ")) if (!/^\{\w+\}([–/ ]\{\w+\})*$/.test(b.trim())) keep(b, on, kind); };       // the pages show a line's parts one by one
  const AWARDS = { computeWeeklyReport: ["A", [2, 5], "weekly"], buildAlmanac: ["add", [1, 4], "book"] };
  const W0 = read("worker.js");
  (function walk(n, fn) {
    if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(x => walk(x, fn));
    if (n.type === "FunctionDeclaration") fn = n.id.name; else if (n.type === "VariableDeclarator" && !fn && /Function/.test(n.init?.type || "")) fn = n.id.name; else if (n.type === "MethodDefinition") fn = nameOf(n.key) || fn;
    const A = AWARDS[fn]; if (A && n.type === "CallExpression" && nameOf(n.callee) === A[0]) for (const i of A[1]) strings(n.arguments[i], v => bits(v, A[2], "w"));
    if (/^(buildSiteBoard|recordTieNote|rankChips|buildTogetherData)$/.test(fn || "") && n.type === "ArrayExpression" || (/^(buildSiteBoard|recordTieNote|rankChips|buildTogetherData)$/.test(fn || "") && n.type === "Property" && /^(label|foot|note|detail|title|value)$/.test(nameOf(n.key)))) strings(n.type === "Property" ? n.value : n, v => sayable(v.replace(/\{\w+\}/g, "9")) && bits(v, "boards", "w"));
    if (n.type === "CallExpression" && fn === "buildSiteBoard" && nameOf(n.callee) === "c") for (const i of [0, 3]) strings(n.arguments[i], v => bits(v, "boards", "w"));
    if (fn === "recordTieNote" && n.type === "TemplateLiteral") bits(holes(n), "boards", "w");
    if (n.type === "Property" && nameOf(n.key) === "error" && !/^(handleOffice)$/.test(fn || "")) strings(n.value, v => /[a-z] /.test(v) && !/type=|\?|KV|env\.|cursor|JSON|binding|webhook|account_id|player=|Pass /i.test(v) && /^[A-Z“]/.test(v) && keep(v, "trouble", "m"));
    if (n.type === "CallExpression" && /^(no|bad|j401)$/.test(nameOf(n.callee))) for (const a of n.arguments) if (a.type === "Literal" || a.type === "TemplateLiteral" || a.type === "ConditionalExpression") strings(a, v => /^[A-Z].*[a-z] /.test(v) && !/type=|webhook/i.test(v) && keep(v, "trouble", "m"));
    for (const k in n) if (k !== "range") walk(n[k], fn);
  })(W0.body, null);
  for (const f of ["builds", "codename", "yearbook"]) (function walk(n) { if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(walk); if (n.type === "CallExpression" && /^(no|bad|err)$/.test(nameOf(n.callee)) || (n.type === "Property" && nameOf(n.key) === "error")) strings(n.type === "Property" ? n.value : n.arguments[0], v => /[a-z] /.test(v) && keep(v, f === "yearbook" ? "book" : f, "m")); for (const k in n) if (k !== "range") walk(n[k]); })(read(`server/${f}.mjs`).body);
  // names that come with the game: found and changed as words, wherever they stand ("Phantom" in "Phantom 3")
  const GAME = { RANK_NAMES: "rank", GOLD_SOURCE_NAMES: "souls", TEAM_NAMES: "team", SITE_LANES: "lane" }, game = [];
  (function walk(n) { if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(walk); if (n.type === "VariableDeclarator" && GAME[n.id?.name] && n.init?.type === "ObjectExpression") for (const q of n.init.properties) game.push([q.value.value, GAME[n.id.name]]); for (const k in n) if (k !== "range") walk(n[k]); })(W0.body);
  return { words: [...W].map(([w, x]) => [w, [...x.on], x.sure, [...x.kinds].join("")]), server: [...S].map(([w, x]) => [w, [...x.on], x.kind]), game };
}
