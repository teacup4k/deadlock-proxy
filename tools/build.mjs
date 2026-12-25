// ============================================================
// Turns site/ into what browsers download. wrangler runs this before every deploy ("build" in wrangler.jsonc), so
// nothing here has to be run or committed by hand. To look at the result: node tools/build.mjs, then see dist/.
//
//   dist/public/a/   scripts, styles, typefaces, sounds: small, with a code in the name, kept by browsers for a year
//   dist/public/i/   the squad's hero pictures (the PNG files next to worker.js) as small webp files
//   dist/site.mjs    what worker.js needs to know: the page itself and the names of the files
//
// THE SCRIPT IS CUT INTO PARTS. Everything in site/*.js is written as one script. What the front page needs goes into
// app.js; what only one page needs goes into that page's own part, fetched the first time somebody opens it (PAGES below
// says which function opens which part). The styles follow: a rule for something only one part draws goes with that part.
// ============================================================
import fs from "node:fs"; import path from "node:path"; import { createHash } from "node:crypto";
import * as acorn from "acorn"; import { analyze } from "eslint-scope"; import * as esbuild from "esbuild"; import sharp from "sharp";
const ROOT = path.resolve(import.meta.dirname, ".."), SITE = `${ROOT}/site`, OUT = `${ROOT}/dist`, DEV = process.argv.includes("--dev");
const read = f => fs.readFileSync(`${SITE}/${f}`, "utf8"), code = b => createHash("sha256").update(b).digest("base64url").replace(/[-_]/g, "x").slice(0, 8);
const worker = fs.readFileSync(`${ROOT}/worker.js`, "utf8"), VERSION = `${/CACHE_VERSION: "([^"]+)"/.exec(worker)[1]}.${/const SITE_BUILD = "([^"]+)"/.exec(worker)[1]}`;

// a page's own part of the script: part -> the functions that open it
const PAGES = process.argv.includes("--whole") ? {} : {   // --whole: everything in one piece, to check that cutting it up changes nothing
 
  match: ["viewMatch"], player: ["viewPlayer"], boards: ["viewBoards", "viewRecordBook"], weekly: ["viewWeekly"], medals: ["viewMedals", "viewMedalEdit"], memories: ["viewMemories"],
  items: ["viewItems", "viewBroker", "openItem"], builds: ["viewBuilds", "viewBuild", "viewBuilder"], party: ["viewPlay", "viewWavelength", "viewImposter", "viewWhose", "viewQuestions"], codename: ["viewCodeName"], cards: ["viewCards"],
  book: ["viewAlmanac", "almPlayer", "viewBook"], vs: ["viewVs"], winter: ["viewWinter", "openHat"], admin: ["viewOffice", "wordsOn"], test: ["viewTest"], door: ["openDoor", "openAccount"], games: ["viewGames"]
};

// ---------- the season's colours ----------
// "winter" = snow, night-blue desk and frosted paper; "" = the usual brown leather and paper. style.css stays as it is: its warm
// browns and creams are turned into cool blues and whites here, golds, reds and greens are left alone, and winter.css adds the
// snow, the lights and the caps on top.
const SEASON = "winter";
function winterColor(r, g, b) {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, c = max - min, l = (max + min) / 2;
  if (c < .012 || c > .245) return null;                       // plain grey, or a real colour (gold, red, green...)
  let h = max === r / 255 ? ((g - b) / 255 / c) % 6 : max === g / 255 ? (b - r) / 255 / c + 2 : (r - g) / 255 / c + 4;
  h = (h * 60 + 360) % 360;
  if (h < 16 || h > 62) return null;                           // only the warm browns and creams
  const L = l < .6 ? l * .96 + .04 : l + (1 - l) * .42, C = l < .35 ? c * 1.15 + .025 : l < .7 ? c * .8 : c * .42, H = 206;
  const x = C * (1 - Math.abs((H / 60) % 2 - 1)), m = L - C / 2;   // sector 3: green to blue
  return [0, x, C].map(v => Math.max(0, Math.min(255, Math.round((v + m) * 255))));
}
const KEEP = new Set(["5A3420", "FFF6D2", "7A746C", "A39684", "FFF3D2"]);   // colours in app.js that mean something (grades, ranks, gold stamps)
const winterize = (s, keep = null) => s
  .replace(/(#|%23)([0-9A-Fa-f]{6})\b/g, (all, p, x) => { if (keep?.has(x.toUpperCase())) return all; const v = winterColor(parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4), 16)); return v ? p + v.map(n => n.toString(16).padStart(2, "0")).join("") : all; })
  .replace(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g, (all, r, g, b) => { const v = winterColor(+r, +g, +b); return v ? `${all.startsWith("rgba") ? "rgba" : "rgb"}(${v.join(",")}` : all; });
const wz = SEASON === "winter" ? s => winterize(s, KEEP) : s => s;

// ---------- files with a code in their name ----------
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(`${OUT}/public/a`, { recursive: true });
const put = (name, body) => { const e = path.extname(name), u = `/a/${path.basename(name, e)}.${code(body)}${e}`; fs.writeFileSync(`${OUT}/public${u}`, body); return u; };
// The book: its two shadows are flat, so they needn't be pictures of their own (as such each one is cut out with a mask, again and
// again while a page turns: half the time it takes to draw it on a computer without graphics acceleration)
const bookLib = () => { let t = read("lib/page-flip-2.0.7.js"); for (const m of ["${n.x-i}px, ${n.y-100}px", "${e.x-s}px, ${e.y-100}px"]) { const was = `translate3d(${m}, 0)`; if (t.split(was).length !== 2) throw new Error("page-flip.js has changed: look at bookLib in tools/build.mjs"); t = t.replace(was, () => `translate(${m})`); } return t; };
const FILES = { "draw.js": put("draw.js", DEV ? read("draw.js") : (await esbuild.transform(read("draw.js"), { minify: true, target: "es2022", legalComments: "none", charset: "utf8" })).code), "rough.js": put("rough.js", read("lib/rough-4.6.6.js")), "page-flip.js": put("page-flip.js", bookLib()), ...Object.fromEntries(fs.readdirSync(`${SITE}/snd`).filter(f => f.endsWith(".mp3")).map(f => [`snd-${f.slice(0, -4)}`, put(`snd-${f}`, fs.readFileSync(`${SITE}/snd/${f}`))])) };

// ---------- the squad's hero pictures: whole, and two squares from the top for the icons ----------
const PNG = fs.readdirSync(ROOT).filter(f => f.endsWith(".png")).sort(), artCode = createHash("sha256"); for (const f of PNG) artCode.update(f).update(fs.readFileSync(`${ROOT}/${f}`));
const ART = `/i/${artCode.update("2").digest("base64url").replace(/[-_]/g, "x").slice(0, 8)}/`, KEPT = `${ROOT}/node_modules/.cache/fairfax${ART}`;   // made once, kept until a picture changes
if (!fs.existsSync(`${KEPT}/done`)) {
  fs.mkdirSync(KEPT, { recursive: true });
  await Promise.all(PNG.map(async f => {
    const nm = `${KEPT}/${f.slice(0, -4).replace(/[^\w-]+/g, "_")}`, im = () => sharp(`${ROOT}/${f}`), { width: w, height: h } = await im().metadata(), q = { quality: 88, alphaQuality: 92, effort: 5 }, s = Math.min(w, h);
    if (/^(icon|apple)/.test(f)) return fs.copyFileSync(`${ROOT}/${f}`, `${nm}.png`);
    await im().webp(q).toFile(`${nm}.webp`);
    await im().extract({ left: Math.floor((w - s) / 2), top: 0, width: s, height: s }).webp(q).toFile(`${nm}-q.webp`);
    await im().extract({ left: Math.floor((w - s) / 2), top: 0, width: s, height: s }).resize(Math.min(s, 144)).webp(q).toFile(`${nm}-s.webp`);
  }));
  fs.writeFileSync(`${KEPT}/done`, "");
}
fs.mkdirSync(`${OUT}/public${ART}`, { recursive: true }); for (const f of fs.readdirSync(KEPT)) if (f !== "done") fs.copyFileSync(`${KEPT}/${f}`, `${OUT}/public${ART}${f}`);
// The game's own files are the same pictures under other names (synth_card.png is Pocket_card.png), and that's what a picked
// player picture or a new hero links to. Six of ours are a different drawing (compared one by one, December 2026).
const OTHER = new Set(["bull_card_critical", "punkgoat_card_gloat", "sumo_card", "sumo_card_gloat", "doorman_card_critical", "synth_card_critical"]), SAME = [];
// the game's name for a hero : ours
const GAME_NAMES = "bull:Abrams fencer:Apollo bebop:Bebop punkgoat:Billy nano:Calico unicorn:Celeste deadpack:Danny drifter:Drifter sumo:Dynamo necro:Graves archer:Grey_Talon haze:Haze astro:Holliday inferno:Infernus tengu:Ivy kelvin:Kelvin spectre:Lady_Geist lash:Lash engineer:McGinnis vampirebat:Mina mirage:Mirage digger:Mo_&_Krill nurse:Harrow bookworm:Paige chrono:Paradox synth:Pocket ratking:Rat_King familiar:Rem gigawatt:Seven shiv:Shiv werewolf:Silver magician:Sinclair chessmaster:Solomon doorman:Doorman priest:Venator frank:Victor hornet:Vindicta viscous:Viscous kali:Vyper warden:Warden wraith:Wraith yamato:Yamato";
for (const [c, h] of GAME_NAMES.split(" ").map(x => x.split(":"))) for (const [k, g] of [["card", "card"], ["Gloat", "card_gloat"], ["Critical", "card_critical"]]) {
  const mine = [h, h === "Billy" ? "Bily" : h].flatMap(n => [`${n}_${k}`, `${n}_${k}_`]).find(n => PNG.includes(`${n}.png`)), to = `${c}_${g}`; if (!mine || OTHER.has(to)) continue;
  SAME.push(to); for (const cut of ["", "-s", "-q"]) fs.copyFileSync(`${KEPT}/${mine.replace(/[^\w-]+/g, "_")}${cut}.webp`, `${OUT}/public${ART}${to}${cut}.webp`);
}

// ---------- the script ----------
const src = wz(read("app.js")).replace("/*@MORE@*/", () => [wz(read("more.js")), `const SND_MAP = ${read("snd/sounds.js").trim()};`, ...["sound", "door", "legend", "builds", "party", "codename", "cards", "yearbook", "office"].map(f => read(`${f}.js`))].join("\n"))
  .replaceAll("__VERSION__", VERSION).replaceAll("__ART__", ART).replace("__SAME_ART__", SAME.join(" ")).replace('"__FILES__"', JSON.stringify(FILES));
const ast = acorn.parse(src, { ecmaVersion: "latest", ranges: true, locations: true });
const outer = ast.body[0].expression?.callee, after = src.slice(ast.body[0].range[1]);          // (() => { everything })();  and the pointer-follow after it
const top = analyze(ast, { ecmaVersion: 2022, sourceType: "script" }).acquire(outer), body = outer.body.body.filter(n => !n.directive);
const at = p => { let lo = 0, hi = body.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (p < body[m].range[0]) hi = m - 1; else if (p >= body[m].range[1]) lo = m + 1; else return m; } return -1; };
// a name nobody defined (a function that was renamed or thrown out) stops the build, instead of a button in somebody's hand
const BROWSER = new Set("CSS DOMMatrixReadOnly FileReader HTMLCanvasElement HTMLDialogElement Image IntersectionObserver MutationObserver NodeFilter OfflineAudioContext ResizeObserver Worker XMLHttpRequest addEventListener removeEventListener caches createImageBitmap devicePixelRatio document getComputedStyle history innerHeight innerWidth localStorage location matchMedia requestAnimationFrame scrollBy scrollTo scrollX scrollY self sessionStorage window navigator".split(" "));
const lost = [...new Set(top.through.map(r => r.identifier.name))].filter(n => !BROWSER.has(n) && !(n in globalThis)); if (lost.length) throw new Error(`tools/build.mjs: used on the page but defined nowhere: ${lost.join(", ")} (if the browser has it, add it to BROWSER)`);
const V = {}; for (const v of top.variables) if (v.defs.length) V[v.name] = { st: at(v.defs[0].name.range[0]), refs: v.references, moves: v.references.some(r => r.isWrite() && !r.init) };
const names = body.map(() => []), uses = body.map(() => new Set()); for (const [n, v] of Object.entries(V)) { names[v.st].push(n); for (const r of v.refs) { const s = at(r.identifier.range[0]); if (s >= 0 && s !== v.st) uses[s].add(n); } }
const DOOR = {}; for (const [p, l] of Object.entries(PAGES)) for (const n of l) { if (!V[n]) throw new Error(`tools/build.mjs: there is no function ${n}`); DOOR[n] = p; }
// a line like  document.addEventListener(...)  runs at the start; with the comment  // @part party  above it, it runs when that part is opened
const lineAbove = i => src.slice(i ? body[i - 1].range[1] : 0, body[i].range[0]), partOf = i => /\/\/ @part (\w+)[^\n]*\n\s*$/.exec(lineAbove(i))?.[1];
const reach = start => { const seen = new Set(start), q = [...start]; while (q.length) for (const n of uses[q.pop()]) { const t = V[n].st; if (!DOOR[n] && !seen.has(t)) { seen.add(t); q.push(t); } } return seen; };
const boot = body.map((_, i) => i).filter(i => !names[i].length), main = reach([...boot.filter(i => !partOf(i)), V.$go.st]), needs = {};
for (const [p, l] of Object.entries(PAGES)) needs[p] = reach([...l.map(n => V[n].st), ...boot.filter(i => partOf(i) === p)]);
// what two or more pages share, and the front page doesn't need: a part of its own when it's big, else it goes in "common";
// the test bench simply leans on the player page
const LEANS = { test: "player" }, home = body.map((_, i) => { if (main.has(i)) return "app"; let w = Object.keys(needs).filter(p => needs[p].has(i)); w = w.filter(p => !w.includes(LEANS[p])); return w.join("-") || null; });
const sizes = {}; body.forEach((n, i) => { if (home[i]?.includes("-")) sizes[home[i]] = (sizes[home[i]] || 0) + n.range[1] - n.range[0]; });
home.forEach((h, i) => { if (h?.includes("-") && (sizes[h] < 12000 || h.split("-").length > 3)) home[i] = "common"; });
const unused = body.map((_, i) => i).filter(i => !home[i]).flatMap(i => names[i]); if (unused.length) console.log(`never used: ${unused.join(", ")}`);
const PART_NAMES = ["common", ...new Set(home.filter(h => h?.includes("-"))), ...Object.keys(PAGES)], textOf = {};
const wanted = new Set();                                                  // names that some other part asks for
const out = {}; const leansOn = {};
for (const p of PART_NAMES) {
  const mine = body.map((_, i) => i).filter(i => home[i] === p); let text = "", from = new Set(); leansOn[p] = new Set();
  for (const i of mine) {
    const [a, b] = body[i].range, cuts = [];
    for (const n of uses[i]) { const h = DOOR[n] && home[V[n].st] !== p ? "app" : home[V[n].st]; if (h === p) continue; if (h !== "app") leansOn[p].add(h); wanted.add(n);
      if (V[n].moves) for (const r of V[n].refs) { const [x, y] = r.identifier.range; if (x >= a && y <= b) cuts.push([x, y, n]); } else from.add(n); }
    let s = src.slice(a, b); for (const [x, y, n] of cuts.sort((q, r) => r[0] - q[0])) { const short = /[{,]\s*$/.test(src.slice(a, x)) && /^\s*[,}]/.test(src.slice(y, b)) && isShorthand(x); s = s.slice(0, x - a) + (short ? `${n}: ` : "") + `$x.${n}` + s.slice(y - a); }
    text += s + "\n";
  }
  textOf[p] = { text, from: [...from], mine };
}
function isShorthand(pos) { let hit = false; (function walk(n) { if (!n || typeof n !== "object" || hit) return; if (Array.isArray(n)) return n.forEach(walk); if (n.range && (pos < n.range[0] || pos >= n.range[1])) return; if (n.type === "Property" && n.shorthand && n.range[0] === pos) { hit = true; return; } for (const k in n) if (k !== "range" && k !== "loc") walk(n[k]); })(body[at(pos)]); return hit; }
const give = list => `{${list.map(n => V[n].moves ? `get ${n}(){return ${n}},set ${n}(v){${n}=v}` : n).join(",")}}`;   // things that change are looked up every time
const small = async (js, name) => DEV ? js : (await esbuild.transform(js, { minify: true, target: "es2022", legalComments: "none", charset: "utf8", sourcefile: name })).code;
const PARTS = {};
for (const p of PART_NAMES) {
  const { text, from, mine } = textOf[p], doors = mine.flatMap(i => names[i]).filter(n => DOOR[n]), shared = mine.flatMap(i => names[i]).filter(n => wanted.has(n) && !DOOR[n]);
  if (!mine.length) continue;
  out[p] = `(self.$parts||={})["${p}"]=$x=>{"use strict";const{${from.join(",")}}=$x;\n${text}return[${give(doors)},${give(shared)}]};`;
}

// ---------- the styles ----------
// a rule goes with the only part that draws one of its classes; everything else, and anything that can't be told, stays in the main file
const words = Object.create(null), starts = Object.create(null); const note = (p, s) => { for (const m of s.matchAll(/[\w-]+/g)) { const [set, k] = s.startsWith("${", m.index + m[0].length) ? [starts, m[0]] : [words, m[0]]; (set[k] ||= new Set()).add(p); } };
const html = read("index.html"); note("app", html); note("app", after); body.forEach((n, i) => { if (home[i]) note(home[i], src.slice(...n.range)); });
const ownerOfClass = c => {                                                // whoever writes the word, or could: `p${i}` makes p1, p2..., `s-${slot}` makes s-spirit
  const who = new Set(words[c] || []); for (let i = c.length - 1; i > 0; i--) if (/[-_]$/.test(c.slice(0, i)) || /^\d+$/.test(c.slice(i)) || !words[c]) for (const p of starts[c.slice(0, i)] || []) who.add(p);
  return who.size === 1 ? [...who][0] : "app"; };
const plain = s => { let o = "", d = 0; for (let i = 0; i < s.length; i++) { const m = /^:(not|is|where|has)\(/.exec(s.slice(i, i + 8)); if (m && !d) { d = 1; i += m[0].length - 1; continue; } if (d) { if (s[i] === "(") d++; if (s[i] === ")") d--; continue; } o += s[i]; } return o.replace(/\[[^\]]*\]/g, ""); };
const ownerOfSel = s => { for (const m of plain(s).matchAll(/[.#]([A-Za-z_][\w-]*)/g)) { const o = ownerOfClass(m[1]); if (o !== "app") return o; } return "app"; };
function blocks(css) { const r = []; let i = 0, a = 0; const skip = q => { for (i++; i < css.length && css[i] !== q; i++) if (css[i] === "\\") i++; }; const over = () => { if (css[i] === '"' || css[i] === "'") skip(css[i]); else if (css.startsWith("url(", i) && !/["']/.test(css[i + 4])) i = css.indexOf(")", i); };
  while (i < css.length) { if (css[i] === ";") { const t = css.slice(a, i + 1).trim(); if (t.length > 1) r.push({ head: t }); a = ++i; continue; } if (css[i] === "{") { const head = css.slice(a, i).trim(), b = i + 1; let d = 1; for (i++; d; i++) { over(); if (css[i] === "{") d++; else if (css[i] === "}") d--; } r.push({ head, in: css.slice(b, i - 1) }); a = i; continue; } over(); i++; } return r; }
const commas = s => { const o = []; let d = 0, a = 0; for (let i = 0; i < s.length; i++) { if ("([".includes(s[i])) d++; else if (")]".includes(s[i])) d--; else if (s[i] === "," && !d) { o.push(s.slice(a, i)); a = i + 1; } } o.push(s.slice(a)); return o.map(x => x.trim()); };
const css = Object.create(null), add = (p, s) => { css[p] = (css[p] || "") + s + "\n"; }, frames = [];
function sort(text, wrap = null) { for (const b of blocks(text)) {
  if (b.in == null) { add("app", b.head); continue; }
  if (/^@(-webkit-)?keyframes/.test(b.head)) { frames.push([b.head.split(/\s+/)[1], `${b.head}{${b.in}}`]); if (wrap) throw new Error(`keyframes inside ${wrap}`); continue; }
  if (/^@(media|supports)/.test(b.head)) { const keep = { ...css }; for (const k in css) css[k] = ""; sort(b.in, b.head); const got = { ...css }; for (const k in css) delete css[k]; Object.assign(css, keep); for (const [p, s] of Object.entries(got)) if (s.trim()) add(p, `${b.head}{${s}}`); continue; }
  if (b.head.startsWith("@")) { add("app", `${b.head}{${b.in}}`); continue; }
  const by = {}; for (const s of commas(b.head)) (by[ownerOfSel(s)] ||= []).push(s);
  for (const [p, l] of Object.entries(by)) add(p, `${l.join(",")}{${b.in}}`); } }
const styles = (SEASON === "winter" ? winterize(read("style.css") + read("ink.css")) + read("winter.css") : read("style.css") + read("ink.css")) + read("book.css") + read("club.css") + read("party.css") + read("shop.css") + read("office.css");
// our own copies of the typefaces, each fetched only when a page uses it
const FACE = [["Limelight", 400, "limelight"], ["Barlow", 400, "barlow-400"], ["Barlow", 500, "barlow-500"], ["Barlow", 600, "barlow-600"], ["Barlow Condensed", 500, "barlow-condensed-500"], ["Barlow Condensed", 600, "barlow-condensed-600"], ["Barlow Condensed", 700, "barlow-condensed-700"],
  ["UnifrakturMaguntia", 400, "unifrakturmaguntia"], ["Old Standard TT", 400, "old-standard-tt-400"], ["Old Standard TT", 700, "old-standard-tt-700"], ["Old Standard TT", "400 italic", "old-standard-tt-400-italic"], ["La Belle Aurore", 400, "la-belle-aurore"], ["Caveat", 400, "caveat"], ["Homemade Apple", 400, "homemade-apple"], ["Covered By Your Grace", 400, "covered-by-your-grace"], ["Rock Salt", 400, "rock-salt"], ["Playfair Display SC", 900, "playfair-display-sc-900"], ["Josefin Sans", 600, "josefin-sans-600"], ["Playpen Sans Arabic", 400, "playpen-sans-arabic", "U+0600-06FF,U+0750-077F,U+08A0-08FF,U+FB50-FDFF,U+FE70-FEFF"]];
const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD", EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0370-0377,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";
const FONT = {}; let faces = ""; for (const [fam, w, file, range] of FACE) for (const ext of ["", "-ext"]) { const f = `${SITE}/fonts/${file}${ext}.woff2`; if (!fs.existsSync(f)) continue; const u = put(`${file}${ext}.woff2`, fs.readFileSync(f)), [wt, it] = String(w).split(" "); if (!ext) FONT[file] = u; faces += `@font-face{font-family:"${fam}";font-weight:${wt};font-style:${it || "normal"};font-display:swap;src:url(${u}) format("woff2");unicode-range:${range || (ext ? EXT : LATIN)}}\n`; }
sort(faces + styles.replace(/\/\*[\s\S]*?\*\//g, ""));
for (const [n, t] of frames) { const re = new RegExp(`(^|[^\\w-])${n}(?![\\w-])`), who = Object.keys(css).filter(p => re.test(css[p])); for (const p of who.includes("app") || !who.length ? ["app"] : who) css[p] = t + "\n" + css[p]; }
// The snow caps, the lights, the pines, the paper's grain...: written as drawings (SVG) in the styles, but a drawing is a small
// document the browser has to build and draw while the page is waiting. So each becomes a picture, small ones inside the styles:
// one dot for dot for ordinary screens and one for sharp ones, without any loss, so they look exactly like the drawing.
const pics = new Map(), PICS = `${ROOT}/node_modules/.cache/fairfax/pics`; fs.mkdirSync(PICS, { recursive: true });
async function picture(uri) {
  const svg = decodeURIComponent(uri.slice(uri.indexOf(",") + 1)), w = +(/^<svg[^>]* width='([\d.]+)'/.exec(svg)?.[1] || 0), h = +(/^<svg[^>]* height='([\d.]+)'/.exec(svg)?.[1] || 0); if (!w || !h) return null;
  const grain = svg.includes("feTurbulence"), at = async k => {
    const f = `${PICS}/${code(svg + k + "7")}.webp`;
    if (!fs.existsSync(f)) await sharp(Buffer.from(svg), { density: 72 * k }).resize(Math.round(w * k), Math.round(h * k), { fit: "fill" }).webp(grain ? { quality: 40, alphaQuality: 25, effort: 6 } : { lossless: true, effort: 6 }).toFile(f);
    const b = fs.readFileSync(f); return `url(${b.length < 1800 ? `data:image/webp;base64,${b.toString("base64")}` : put("pic.webp", b)})`; };
  return grain ? at(1) : `image-set(${await at(1)} 1x,${await at(w * h < 6000 ? 3 : 2)} ${w * h < 6000 ? 3 : 2}x)`;
}
async function drawn(s) {
  const re = /url\("(data:image\/svg\+xml,[^"]*)"\)/g; for (const m of s.matchAll(re)) if (!pics.has(m[1])) pics.set(m[1], await picture(m[1]));
  return s.replace(re, (all, u, i) => pics.get(u) && !/cursor:\s*$/.test(s.slice(i - 12, i)) ? pics.get(u) : all);
}
const tidy = async s => DEV ? s : (await esbuild.transform(s, { loader: "css", minify: true, legalComments: "none", charset: "utf8" })).code;

// ---------- the house in other colours ----------
// Everything winter made blue (paper, ink, leather, sky, the drawings) can stand in another colour: teacup picks one in the office. A real
// colour (gold, a win, a loss, a rank) stays what it is. Each colour has its own copy of the styles, and only the one in use is fetched.
const THEMES = SEASON !== "winter" ? {} : { brown: { h: 30, c: 1.18 }, green: { h: 158, c: 1.06 }, plum: { h: 288, c: 1.04 }, rose: { h: 346, c: 1.08 }, teal: { h: 180, c: 1.12 }, grey: { h: 0, c: 0 } };
const inHue = (r, g, b, { h, c: k }) => {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, c = max - min, l = (max + min) / 2; if (c < .008 || c > .3) return null;
  let q = max === r / 255 ? ((g - b) / 255 / c) % 6 : max === g / 255 ? (b - r) / 255 / c + 2 : (r - g) / 255 / c + 4; q = (q * 60 + 360) % 360; if (q < 190 || q > 220) return null;
  const C = Math.min(c * k, 2 * Math.min(l, 1 - l)), a = h / 60, x = C * (1 - Math.abs(a % 2 - 1)), m = l - C / 2, [R, G, B] = a < 1 ? [C, x, 0] : a < 2 ? [x, C, 0] : a < 3 ? [0, C, x] : a < 4 ? [0, x, C] : a < 5 ? [x, 0, C] : [C, 0, x];
  return [R, G, B].map(v => Math.max(0, Math.min(255, Math.round((v + m) * 255)))); };
const repaint = (s, T) => s.replace(/(#|%23)([0-9A-Fa-f]{6})\b/g, (all, p, x) => { const v = inHue(parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4), 16), T); return v ? p + v.map(n => n.toString(16).padStart(2, "0")).join("") : all; })
  .replace(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g, (all, r, g, b) => { const v = inHue(+r, +g, +b, T); return v ? `${all.startsWith("rgba") ? "rgba" : "rgb"}(${v.join(",")}` : all; });
const DYED = Object.fromEntries(Object.keys(THEMES).map(k => [k, {}]));    // theme -> { the usual file: the one in its colour }
async function dress(p, text) { const u = put(`${p}.css`, await tidy(await drawn(text))); for (const [k, T] of Object.entries(THEMES)) { const x = repaint(text, T); if (x !== text) DYED[k][u] = put(`${p}-${k}.css`, await tidy(await drawn(x))); } return u; }

// ---------- what the office has to know ----------
// Every text of the site and the pages it's on, found by reading the script: what t("...") is given, and strings that read like text and are
// handed to t() from a list. Not the office's own.
const WORDS = new Map(), sayable = v => typeof v === "string" && v.length > 1 && v.length < 600 && /[a-z]/.test(v) && !/[<>=;\\]|^[\s#./@]|https?:|^\W*$|url\(|\brgba?\(|^[a-z][\w-]*$|^[a-z]+[A-Z]\w*$|^[\w-]+:[\w-]|^M[\d. -]|\{(?!\w+\})|[\w)]\{|^[\d.%px ]+$|--|^[A-Z][a-z]+[A-Z]\w+$|^[A-Za-z][\d.-]+[A-Za-z ]|^X-|^v\d|\w\([^ ]*\)$/.test(v);
const word = (v, i, sure) => { if (!home[i] || home[i] === "admin" || !v || !/[A-Za-z]/.test(v)) return; const w = WORDS.get(v) || WORDS.set(v, { on: new Set(), sure: 0 }).get(v); w.on.add(home[i]); if (sure) w.sure = 1; };
const MUTE = new Set(["$", "querySelector", "querySelectorAll", "closest", "matches", "addEventListener", "removeEventListener", "getAttribute", "setAttribute", "removeAttribute", "hasAttribute", "createElement", "createElementNS", "play", "api", "fetch", "part", "lib", "get", "set", "add", "remove", "toggle", "contains", "getPropertyValue", "setProperty", "startsWith", "endsWith", "split", "join", "medalArt", "thumb", "stage", "getContext", "toBlob", "addFile", "pgHero", "pgStar", "log", "warn", "observe"]);
const nameOf = f => f?.type === "Identifier" ? f.name : f?.type === "MemberExpression" && !f.computed ? f.property.name : "";
const said = (n, i) => { if (!n) return; if (n.type === "Literal") word(n.value, i, true); else if (n.type === "TemplateLiteral" && !n.expressions.length) word(n.quasis[0].value.cooked, i, true); else if (n.type === "ConditionalExpression") { said(n.consequent, i); said(n.alternate, i); } else if (n.type === "LogicalExpression") { said(n.left, i); said(n.right, i); } else if (n.type === "MemberExpression") { const o = n.object; if (o.type === "ObjectExpression") o.properties.forEach(q => said(q.value, i)); if (o.type === "ArrayExpression") o.elements.forEach(q => said(q, i)); } };
body.forEach((top, i) => (function walk(n, up) {
  if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(x => walk(x, up));
  if (n.type === "CallExpression") { const f = nameOf(n.callee); if (f === "t") { said(n.arguments[0], i); } if (MUTE.has(f)) { walk(n.callee, n); n.arguments.forEach(a => a.type !== "Literal" && walk(a, n)); return; } }
  if (n.type === "BinaryExpression" && /^[!=]==?$/.test(n.operator)) { for (const x of [n.left, n.right]) if (x.type !== "Literal") walk(x, n); return; }
  if (n.type === "SwitchCase") { walk(n.consequent, n); return; }
  if (n.type === "Literal" && typeof n.value === "string" && sayable(n.value)) word(n.value, i, false);
  for (const k in n) if (k !== "loc" && k !== "range" && !(k === "key" && n.type === "Property" && !n.computed)) walk(n[k], n);
})(top, null));
for (const m of html.matchAll(/data-t="([^"]+)"/g)) { const w = WORDS.get(m[1]) || WORDS.set(m[1], { on: new Set(), sure: 1 }).get(m[1]); w.on.add("menu"); w.sure = 1; }
// the sounds to choose from (uisfx, public domain): twelve styles of the same cues
const LIBRARY = `${ROOT}/node_modules/uisfx`, CUES = JSON.parse(fs.readFileSync(`${LIBRARY}/manifest.json`, "utf8"));
for (const st of fs.readdirSync(`${LIBRARY}/sounds`)) { fs.mkdirSync(`${OUT}/public/a/lib/${st}`, { recursive: true }); for (const f of fs.readdirSync(`${LIBRARY}/sounds/${st}`)) if (f.endsWith(".mp3")) fs.copyFileSync(`${LIBRARY}/sounds/${st}/${f}`, `${OUT}/public/a/lib/${st}/${f}`); }

// ---------- write it all down ----------
for (const p of PART_NAMES) { if (!out[p]) continue; const c = css[p]?.trim() ? await dress(p, css[p]) : null; PARTS[p] = { js: put(`${p}.js`, await small(out[p], p)), ...(c ? { css: c } : {}), ...(leansOn[p].size ? { on: [...leansOn[p]] } : {}) }; }
const doors = Object.entries(DOOR).map(([n, p]) => `function ${n}(...a){return $go("${p}","${n}",a)}`).join("");
const appText = `(()=>{"use strict";\n${doors}\n${body.map((n, i) => home[i] === "app" ? src.slice(...n.range) + "\n" : "").join("").replace('"__PARTS__"', JSON.stringify(PARTS))}Object.defineProperties($x,Object.getOwnPropertyDescriptors(${give([...wanted].filter(n => home[V[n].st] === "app" || DOOR[n]))}));})();${after}`;
const APP = { js: put("app.js", await small(appText, "app")), css: await dress("app", css.app) };
const OFFICE = put("office.json", JSON.stringify({ words: [...WORDS].map(([w, x]) => [w, [...x.on], x.sure]), styles: CUES.packs.map(x => [x.name, x.label, x.description]), cues: CUES.cues.map(c => [c.name, c.label, c.category]), pics: PNG.map(f => f.slice(0, -4).replace(/[^\w-]+/g, "_")).filter(f => !/^(icon|apple)/.test(f)), themes: DYED }));
const MASTS = fs.readdirSync(`${SITE}/masthead`).map(f => /^masthead(?:-(\w+?))?-(\d+)\.webp$/.exec(f)).filter(m => m && (m[1] || "") === SEASON).sort((a, b) => a[2] - b[2]).map(m => [put("masthead.webp", fs.readFileSync(`${SITE}/masthead/${m[0]}`)), m[2]]);   // drawn once by tools/masthead.mjs, one for every sharpness
const page = html.replace("__MASTHEAD__", MASTS[0][0]).replace("__MASTHEADS__", MASTS.map(([u, w]) => `${u} ${w}w`).join(", ")).replace('<html lang="en"', () => `<html lang="en" class="${SEASON}"`).replace('content="#1A110B"', () => SEASON === "winter" ? 'content="#0E1B26"' : 'content="#1A110B"').replaceAll("__VERSION__", VERSION).replaceAll("__ART__", ART)
  .replace("__APP_CSS__", APP.css).replaceAll("__APP_JS__", APP.js).replace(/__FONT_([\w-]+)__/g, (_, f) => FONT[f] || (() => { throw new Error(`no typeface ${f}`); })()).replace(/\n\s+/g, "\n");
fs.writeFileSync(`${OUT}/public/_headers`, `/a/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Content-Type-Options: nosniff\n/i/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Content-Type-Options: nosniff\n`);
fs.writeFileSync(`${OUT}/site.mjs`, `// made by tools/build.mjs\nexport const PAGE = ${JSON.stringify(page)};\nexport const FILES = ${JSON.stringify(FILES)};\nexport const APP = ${JSON.stringify(APP)};\nexport const PARTS = ${JSON.stringify(PARTS)};\nexport const ART = ${JSON.stringify(ART)};\nexport const FONT = ${JSON.stringify(FONT)};\nexport const VERSION = ${JSON.stringify(VERSION)};\nexport const DYED = ${JSON.stringify(DYED)};\nexport const OFFICE = ${JSON.stringify(OFFICE)};\n`);
const kb = u => (fs.statSync(`${OUT}/public${u}`).size / 1024).toFixed(1).padStart(6); console.log(`site ${VERSION}: app${kb(APP.js)} KB script,${kb(APP.css)} KB styles · ` + Object.entries(PARTS).map(([p, f]) => `${p}${kb(f.js)}${f.css ? ` +${kb(f.css).trim()}` : ""}`).join(" · "));
