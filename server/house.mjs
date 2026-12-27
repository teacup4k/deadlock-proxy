// ============================================================
// THE HOUSE: what can be changed about it, and what a change does to the page. Used by the server (server/admin.mjs) and by the office
// itself (tools/build.mjs puts this file into the page's script), so both always agree
// ============================================================
export const TABS = ["home", "games", "medals", "weekly", "boards", "items", "memories", "play", "yearbook"];
export const PARTY = ["codename", "imposter", "wavelength", "whose"];
// a game teacup is still working on: gray on the wall for everybody else, and only he gets in, until he opens it in the office
const UNFINISHED = ["codename"];
export const shutGames = G => PARTY.filter(k => (G?.only?.includes(k) || UNFINISHED.includes(k)) && !G?.open?.includes(k));
export const LOOKS = ["telegram", "ribbon", "stamp", "note"]; export const HIDE = ["snow", "lights", "pines", "caps", "hats", "corners", "grain"];
export const VARS = ["--paper", "--paper-hi", "--paper-lo", "--ink", "--ink-2", "--ink-3", "--gold", "--gold-dk", "--brass", "--brass-lt", "--win", "--loss", "--leather", "--leather-2", "--leather-3", "--sky-1", "--sky-2", "--sky-3"];
export const FACES = ["Limelight", "Playfair Display SC", "Old Standard TT", "UnifrakturMaguntia", "Josefin Sans", "Barlow", "Barlow Condensed", "Rock Salt", "Caveat"];

// ---- the sections of every page: what the office calls them, and where they are on the page (a selector) ----
// page -> [its name, its address, [[a group, { key: [name, selector] }]...]]. Sections of one group stand side by side, so they can change places.
export const PAGES = {
  home: ["Front page", "/", [["From top to bottom", { date: ["Date and Head to head", ".fp-date"], legend: ["Stage for a new legendary", "#legend,#lg-here"], head: ["The headline", ".fp-top"], live: ["Playing right now", "#live"], roster: ["The five of us", ".roster"], snow: ["Snowballs", ".sb-row"], front: ["The latest night", "#front"], chase: ["Records to beat", "#chase"], pulse: ["Squad pulse", "#pulse"], book: ["Yearbook ribbon", "#alm-ribbon"], latest: ["Latest squad games", ".orn,.home-latest"] }]]],
  games: ["History", "/games", [["The page", { tools: ["Who and what to show", ".games-tools"] }]]],
  match: ["Scoreboard", "/games", [["From top to bottom", { top: ["Buttons at the top", ".mx-topbar"], banner: ["Who won", ".mx-banner"], tale: ["How the game went", ".tale"], mem: ["Its memories", "#mx-mem"], board: ["Scoreboard", ".mx-h2:has(+#mx-board),#mx-board"], squad: ["The squad in this game", ".mx-h2:has(+.mx-note),.mx-note,.sq-cards"], carried: ["Who carried", ".mx-h2:has(+.sh-teams),.sh-teams"], deaths: ["Every squad kill and death", ".mx-h2:has(+.mx-only-tracks),.mx-only-tracks"], compare: ["The lobby side by side", ".mx-h2:has(+#mx-compare),#mx-compare"], lanes: ["Lanes at ten minutes", ".mx-h2:has(+.mx-lanes),.mx-lanes"] }]]],
  p: ["Player pages", "/p/", [["The page", { pick: ["The five at the top", "#view>.pick"], file: ["Picture and name", "#view>.file"], tabs: ["The tabs", ".ptabs"] }], ["The file", { sig: ["Signature hero", ".df-sig"], best: ["Best game ever", ".df-best"], form: ["Form", ".df-form"], mates: ["Company", ".df-mates"], held: ["In the record book", ".df-held"] }], ["Under it", { last: ["Latest games", "#ptab>.head:has(+#df-last),#df-last"] }]]],
  medals: ["Medals", "/medals", [["From top to bottom", { cabinet: ["Everyone's shelf", ".cabinet"], tiers: ["Legendary to common", "#view>.tiers"], tools: ["What to show", "#view>.toolbar"], tickets: ["The medals", ".tickets"] }]]],
  weekly: ["Weekly", "/weekly", [["From top to bottom", { top: ["Player of the week", ".wk-top"], awards: ["Awards", ".wk-sec:has(+.wk-awards2),.wk-awards2"], fame: ["Hall of Fame and Shame", ".wk-sec:has(+.wk-fs),.wk-fs"], box: ["Box score", ".wk-sec:has(+.scroll-x),.wk>.scroll-x"], pics: ["Pictures for Discord", ".wk-sec:has(+.wk-dc),.wk-dc,.wk>.shots"] }]]],
  boards: ["Boards", "/boards", [["The page", { menu: ["The list of boards", ".bmenu"], panel: ["The board", "#board-panel"] }]]],
  items: ["Items", "/items", [["The page", { tabs: ["The tabs", ".it-tabs"], body: ["What's under them", "#it-body"] }]]],
  memories: ["Memories", "/memories", [["From top to bottom", { list: ["The clips and pictures", "#mem-list"], foot: ["How full it is", ".mem-foot"] }], ["Above the clips", { bar: ["What to show, and in which order", ".mem-bar2"] }]]],
  play: ["Party games", "/play", [["From top to bottom", { wall: ["The posters", ".pg-wall"], now: ["At the tables", ".pg-now"], more: ["The line at the end", ".pg-more"] }]]],
  yearbook: ["Yearbook", "/yearbook", [["From top to bottom", { lead: ["The year in one line", ".alm-lead"], shelf: ["The books on the shelf", ".ysh"], notes: ["Notes of the five", "#notes"], months: ["Month by month", ".wk-sec:has(+.alm-chart),.alm-chart"], files: ["Five files", ".wk-sec:has(+.alm-files),.alm-files"], awards: ["Superlatives", ".wk-sec:has(+.alm-awards),.alm-awards"], together: ["Together", ".wk-sec:has(+.alm-two),.alm-two"], pics: ["Pictures for Discord", ".wk-sec:has(+.wk-dc),.wk-dc,.alm>.shots"] }]]],
  vs: ["Head to head", "/vs", [["From top to bottom", { stage: ["The two of them", ".vs-stage"], picks: ["Pick two others", ".vs-picks"], dc: ["Post to Discord", ".vs-dc"], body: ["The numbers", "#vs-body"] }], ["The numbers", { tape: ["Tale of the tape", ".vs-tape-card"], grid: ["Together, and the rating duel", ".vs-grid"], heroes: ["Their heroes", ".vs-heroes"], pairs: ["Every pair", "#vs-matrix"] }]]]
};
export const partsOf = k => Object.assign({}, ...PAGES[k][2].map(g => g[1]));
// ---- the house rules: [as the site was built, least, most, what it's called, what it counts, one more line] ----
export const RULES = {
  front_games: [8, 2, 25, "Latest squad games on the front page", "games"],
  legend_days: [5, 1, 30, "A new legendary medal stays on the stage", "days"],
  legend_more: [4, 0, 4, "Others from the same days beside it", "people"],
  event_to: [Date.UTC(2027, 0, 12, 22) / 1000, 1.76e9, 2e9, "The winter event ends", "date", "After this nobody can add a winter event memory."],
  mem_day: [40, 1, 200, "Memories the squad can post in a day", "posts"],
  note_max: [320, 40, 600, "Longest note in the yearbook", "letters"],
  builds_max: [80, 5, 200, "Builds one of us can keep", "builds"],
  ban_hours: [24, 1, 168, "An auto clicker sits out", "hours"],
  s_tier: [90, 60, 100, "Discord hears of a great game from this rating", "%"],
  low_tier: [20, 0, 50, "Discord hears of a game to forget up to this rating", "%"],
  share_wait: [15, 5, 600, "Wait between two posts from the site to Discord", "seconds"],
  share_day: [60, 1, 200, "Posts from the site to Discord in a day", "posts"],
  imposter_secs: [45, 15, 180, "Imposter: time to give a clue", "seconds"],
  guests: [1, 0, 1, "Guests can join the party games", "switch", "Without it only the five of us get in."],
  curtain: [1, 0, 1, "The red curtain in front of a new legendary", "switch", "Everybody sees it once for each new medal."]
};
export const ruleOf = (b, k) => b?.nums?.[k] ?? RULES[k][0];
// ---- who of the five may do what: [what it's called, who could when the site was built (1: all five, or these)]. teacup always may ----
export const MAY = {
  mem_post: ["Post memories", 1], mem_del: ["Delete anyone's memory", []], discord: ["Post to Discord from the site", 1], notes: ["Write in the yearbook", 1], builds: ["Save builds", 1],
  snow: ["Throw snowballs", 1], hats: ["Move their own hat", 1], icon: ["Change their own picture", 1], cards: ["Change the Code Name cards", ["zes"]], wave: ["Change the Wavelength questions", 1]
};
export const mayDo = (b, what, u) => { if (!u) return false; if (u.admin) return true; const L = b?.may?.[what] || MAY[what][1]; return L === 1 || L.includes(u.name); };
// ---- colours that stand for something: they're in the script, not in the styles ----
export const PAINT = { legendary: ["Legendary", "#B8862B"], rare: ["Rare", "#A3262A"], uncommon: ["Uncommon", "#2C4F8F"], common: ["Common", "#2F6B4A"], team0: ["The Hidden King", "#C9A227"], team1: ["The Archmother", "#2B6FA8"], yellow: ["Yellow lane", "#C9A227"], blue: ["Blue lane", "#2B6FA8"], green: ["Green lane", "#3D8B4F"], weapon: ["Weapon items", "#DE8A1F"], vitality: ["Vitality items", "#4F9F3C"], spirit: ["Spirit items", "#8F55D8"], vs0: ["Head to head, left", "#C9A227"], vs1: ["Head to head, right", "#2B6FA8"] };

// ---- games teacup took off the books: { match id: { r: why, at: when } }. They stay in everybody's history and totals, but give no medals and count on no
// board, in no record, award or yearbook. The key says which ones they are: what was worked out for other games than these is worked out again
export const offKey = off => { const L = Object.keys(off || {}).sort().join(); if (!L) return ""; let h = 5381; for (let i = 0; i < L.length; i++) h = ((h * 33) ^ L.charCodeAt(i)) >>> 0; return h.toString(36); };

// what the page itself needs; the rest stays on the server
export function publicBook(b) {
  const now = Date.now() / 1000, o = { rev: b.rev || 0 }; for (const k of ["words", "texts", "names", "pics", "medals", "sounds", "games", "snow", "book", "nums", "may", "paint", "squad", "off"]) if (b[k] && Object.keys(b[k]).length) o[k] = b[k];
  const P = pageOrder(b.pages); if (Object.keys(P).length) o.pages = P;
  if (b.head?.h && !b.head.off && (!b.head.until || now < b.head.until)) o.head = { h: b.head.h, p: b.head.p, link: b.head.link };
  const B = (b.blocks?.list || []).filter(x => !x.off); if (B.length) o.blocks = B;
  const shut = shutGames(b.games); if (shut.length) o.games = { ...o.games, shut };
  if (b.volume?.v != null && b.volume.v !== 1) o.volume = b.volume.v; if (b.look?.flakes != null) o.flakes = b.look.flakes;
  if (b.hooked && b.posts?.share?.on) o.dc = 1; if (b.notice?.text && !b.notice.all && noticeOn(b.notice, now)) o.notice = 1; return o;
}
// a page's sections in teacup's order: for each group a list of selectors. Only what was moved
export const pageOrder = P => { const o = {}; for (const [k, v] of Object.entries(P || {})) { if (!PAGES[k] || !v.order) continue; const G = PAGES[k][2].map(([, all]) => { const ks = Object.keys(all), mine = v.order.filter(x => all[x]), L = [...mine, ...ks.filter(x => !mine.includes(x))]; return L.join() === ks.join() ? null : L.map(x => all[x][1]); }).filter(Boolean); if (G.length) o[k] = G; } return o; };
// the styles teacup made in the office: colours, typefaces, single things on a page, sections he took out, his own lines. In the office itself
// nothing is hidden or painted over, so there's always a way back
export function ownCss(b) {
  const L = b.look || {}, out = [], v = Object.entries(L.vars || {}).map(([k, c]) => `${k}:${c}`), here = (sel, at) => `html${at ? `[data-at="${at}"]` : ':not([data-at="admin"])'} ${sel}`;
  if (L.face) v.push(`--display:"${L.face}",Georgia,serif`); if (L.body) v.push(`--body:"${L.body}",system-ui,sans-serif`); if (L.small) v.push(`--cond:"${L.small}","Arial Narrow",sans-serif`); if (v.length) out.push(`:root{${v.join(";")}}`);
  if (L.back) out.push(`body::before{content:"";position:fixed;inset:0;z-index:-1;background:url(/site/file/${L.back.slice(4)}) ${L.backs === "tile" ? "50% 0/auto repeat" : "50% 50%/cover no-repeat"}!important}`);
  for (const [k, m] of Object.entries(b.marks || {})) { const at = /^@([a-z]+) /.exec(k), sel = at ? k.slice(at[0].length) : k, css = [m.h && "display:none!important", m.c && `color:${m.c}!important`, m.b && `background:${m.b}!important`, m.f && `font-family:"${m.f}",serif!important`, m.z && `zoom:${m.z}`].filter(Boolean).join(";"); if (css) out.push(`${here(sel, at?.[1])}{${css}}`); }
  for (const [k, x] of Object.entries(b.pages || {})) if (x.off?.length && PAGES[k]) { const all = partsOf(k), S = x.off.filter(q => all[q]).map(q => all[q][1]); if (S.length) out.push(`${here(`:is(${S.join(",")})`, k)}{display:none!important}`); }
  if (L.css) out.push(`html:not([data-at="admin"]){${L.css}}`); return out.join("\n");
}
export const noticeOn = (n, now = Date.now() / 1000) => !!n?.text && !n.off && (!n.from || now >= n.from) && (!n.until || now < n.until);
