// ============================================================
// THE YEARBOOK'S NOTES: each of the five writes one in it before the book is closed at the end of the year
// ============================================================
// The book of a year is closed when the year is over on the squad's clock (UTC+3). From then on it stands on the shelf: it can be
// opened and read, and nobody writes in it any more. One storage key per year ("yearnotes:2026"): { name: { text, hand, ink, at } }.
const TZ = 10800, KEY = y => `yearnotes:${y}`;
export const HANDS = 5, INKS = 5, NOTE_MAX = 320;
let moved = {}, most = NOTE_MAX;   // teacup can have a book closed at another time, and let the notes be longer or shorter (the office)
export const BOOK_CLOSES = { set: (v, max) => { moved = v || {}; most = max || NOTE_MAX; } };
export const closesAt = y => moved[y] || Date.UTC(y + 1, 0, 1) / 1000 - TZ;
// control characters and the ones that turn the reading direction around are taken out; at most eight lines
const tidy = v => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B\u2028-\u202E\u2060-\u206F]/g, " ").split("\n").map(l => l.replace(/ +/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim().split("\n").slice(0, 8).join("\n");
const pick = (v, n) => { const x = Math.floor(Number(v)); return x >= 0 && x < n ? x : 0; };
export async function notesOf(st, y, now = Date.now() / 1000) { return { year: y, closes_at: closesAt(y), closed: now >= closesAt(y), max: most, notes: (await st.get(KEY(y))) || {} }; }
export async function noteWrite(st, who, y, b, now = Date.now() / 1000) {
  const no = (error, status) => ({ error, status });
  if (!who) return no("Sign in with Discord first. Only the five of us can write in the yearbook.", 401);
  if (now >= closesAt(y)) return no("That book is closed. Nobody can write in it any more.", 409);
  const text = tidy(b.text); if ([...text].length > most) return no(`That's too long for the page: ${most} letters at most.`, 400);
  const all = (await st.get(KEY(y))) || {}; if (text) all[who] = { text, hand: pick(b.hand, HANDS), ink: pick(b.ink, INKS), at: Math.floor(now) }; else delete all[who];
  await st.put(KEY(y), all); return notesOf(st, y, now);
}
export async function noteDrop(st, y, name) { const all = (await st.get(KEY(y))) || {}; if (!all[name]) return { error: "There's no note of theirs.", status: 404 }; delete all[name]; await st.put(KEY(y), all); return { ok: true }; }
