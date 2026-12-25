// Where the face is in every hero's picture, so a round or square picture always shows the whole face and never a
// slice of hair. Set by hand for each hero: [middle across, middle down, half the head's width] in % of the picture,
// for the normal, the gloat and the critical art. A hero that isn't listed is cut from the top, as before.
const FACES = {
  Abrams: [[57, 42, 42], [50, 39, 44], [57, 42, 42]],
  Apollo: [[62, 41, 38], [57, 40, 42], [58, 46, 40]],
  Bebop: [[49, 37, 40], [53, 40, 42], [60, 37, 40]],
  Billy: [[54, 50, 46], [54, 43, 46], [54, 50, 46]],
  Calico: [[36, 50, 36], [46, 44, 38], [36, 50, 36]],
  Celeste: [[58, 52, 42], [58, 52, 42], [56, 50, 44]],
  Danny: [[52, 39, 40], [55, 35, 40], [53, 50, 44]],
  Doorman: [[43, 38, 40], [53, 36, 40], [41, 42, 40]],
  Drifter: [[48, 40, 42], [47, 40, 44], [48, 40, 42]],
  Dynamo: [[46, 33, 42], [50, 36, 42], [48, 34, 42]],
  Graves: [[47, 46, 44], [56, 44, 44], [47, 44, 44]],
  Grey_Talon: [[57, 37, 38], [58, 35, 40], [56, 38, 38]],
  Harrow: [[60, 40, 42], [49, 42, 42], [51, 48, 44]],
  Haze: [[56, 42, 42], [52, 36, 42], [58, 46, 42]],
  Holliday: [[47, 40, 44], [50, 38, 46], [47, 40, 44]],
  Infernus: [[57, 37, 42], [46, 38, 42], [55, 38, 42]],
  Ivy: [[50, 44, 42], [46, 46, 44], [52, 46, 42]],
  Kelvin: [[50, 43, 44], [50, 42, 44], [52, 46, 42]],
  Lady_Geist: [[53, 38, 42], [53, 44, 44], [58, 40, 42]],
  Lash: [[47, 34, 40], [46, 34, 40], [47, 40, 38]],
  McGinnis: [[48, 42, 42], [44, 42, 42], [50, 42, 42]],
  Mina: [[54, 38, 42], [48, 42, 44], [54, 42, 42]],
  Mirage: [[44, 44, 42], [48, 42, 42], [44, 44, 42]],
  "Mo_&_Krill": [[48, 48, 48], [46, 42, 46], [48, 48, 48]],
  Paige: [[47, 42, 44], [52, 47, 46], [50, 42, 46]],
  Paradox: [[51, 36, 38], [58, 34, 40], [46, 42, 38]],
  Pocket: [[57, 46, 42], [50, 36, 42], [57, 48, 42]],
  Rat_King: [[52, 50, 48], [54, 50, 46], [52, 50, 48]],
  Rem: [[54, 48, 46], [52, 46, 46], [56, 50, 44]],
  Seven: [[54, 44, 46], [52, 42, 48], [54, 44, 46]],
  Shiv: [[46, 36, 44], [48, 38, 44], [46, 38, 44]],
  Silver: [[52, 42, 44], [52, 37, 44], [50, 42, 46]],
  Sinclair: [[54, 40, 46], [50, 40, 46], [54, 42, 46]],
  Solomon: [[48, 46, 44], [51, 46, 46], [47, 46, 46]],
  Venator: [[50, 39, 42], [56, 39, 42], [50, 42, 42]],
  Victor: [[60, 37, 40], [60, 32, 40], [58, 40, 40]],
  Vindicta: [[42, 36, 42], [48, 38, 42], [42, 36, 42]],
  Viscous: [[52, 37, 46], [50, 36, 46], [54, 50, 44]],
  Vyper: [[46, 42, 46], [46, 34, 46], [46, 36, 46]],
  Warden: [[52, 36, 42], [50, 38, 42], [53, 37, 42]],
  Wraith: [[52, 40, 44], [47, 39, 46], [48, 44, 42]],
  Yamato: [[54, 42, 44], [58, 35, 42], [54, 42, 46]],
};
// the game's own file names for its heroes
const HERO_FILE = Object.fromEntries("bull:Abrams fencer:Apollo bebop:Bebop punkgoat:Billy nano:Calico unicorn:Celeste deadpack:Danny drifter:Drifter sumo:Dynamo necro:Graves archer:Grey_Talon haze:Haze astro:Holliday inferno:Infernus tengu:Ivy kelvin:Kelvin spectre:Lady_Geist lash:Lash engineer:McGinnis vampirebat:Mina mirage:Mirage digger:Mo_&_Krill nurse:Harrow bookworm:Paige chrono:Paradox synth:Pocket ratking:Rat_King familiar:Rem gigawatt:Seven shiv:Shiv werewolf:Silver magician:Sinclair chessmaster:Solomon doorman:Doorman priest:Venator frank:Victor hornet:Vindicta viscous:Viscous kali:Vyper warden:Warden wraith:Wraith yamato:Yamato".split(" ").map(x => x.split(":")));
const FACE_SMALL = new Set(["Graves", "Silver", "Venator"]);   // their pictures are 240 x 320, the rest 280 x 380
function faceOf(url) {
  let f = ""; try { f = decodeURIComponent(String(url).split("?")[0].split("/").pop()); } catch (e) { return null; }
  const m = /^(.+?)_(card_gloat|card_critical|card|Gloat|Critical)/i.exec(f); if (!m) return null;
  const h = HERO_FILE[m[1]] || (m[1] === "Bily" ? "Billy" : m[1]), F = FACES[h], k = /gloat/i.test(m[2]) ? 1 : /critical/i.test(m[2]) ? 2 : 0;
  return F && { at: F[k], W: FACE_SMALL.has(h) ? 240 : 280, H: FACE_SMALL.has(h) ? 320 : 380 };
}
// the part of the picture to cut out for a frame that is `ratio` times as wide as it's high (1 = square)
function faceCut(url, ratio) {
  const f = faceOf(url); if (!f) return "";
  const [cx, cy, r] = f.at; let s = 2 * r / 100 * f.W, w = ratio >= 1 ? s * ratio : s, h = w / ratio;
  if (w > f.W) { w = f.W; h = w / ratio; } if (h > f.H) { h = f.H; w = h * ratio; }
  const x = Math.max(0, Math.min(f.W - w, cx / 100 * f.W - w / 2)), y = Math.max(0, Math.min(f.H - h, cy / 100 * f.H - h / 2));
  return `&cx=${Math.round(x)}&cy=${Math.round(y)}&cw=${Math.floor(w)}&ch=${Math.floor(h)}&precrop`;
}
