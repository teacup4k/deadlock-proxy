// ============================================================
// THE POST ROOM: puts a message into the squad's Discord channel, once
// ============================================================
// One address is all it takes: the webhook of a channel, pasted by teacup in the office (/admin/discord). It lives in the lobby object and
// never leaves the server again: the office only gets to see which channel it is and its last letters. (The test site doesn't keep it at all:
// there it stays in teacup's own browser, in a cookie the page can't read, and comes along with whatever he sends.)
//   "wire:hook"  { id, token, thread, name, guild, channel, at, dead: why Discord doesn't take it any more }
//   "wire:sent"  the last messages, newest first: { k: what it was about, kind, at, say: its title, ok, id: the message's own number, n: tries, no: why not }
//
// NOTHING IS SENT TWICE. Each piece of news has a key (game:<match>, ms:<who>:<what>:<number>...). The key is written down before the message
// goes out; only when Discord didn't take it for a reason that passes (it was busy, the line was down) is the key given back for the next try.
// NOTHING IS REFUSED. wire.mjs fills in and cuts to size; should Discord still say no, the message goes again with less in it: without the
// button, then without the picture, then as one plain line.
import { WIRE, wirePost, wireFit } from "./wire.mjs";
const HOOK = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api(?:\/v\d{1,2})?\/webhooks\/(\d{15,22})\/([\w-]{40,120})(?:\/(?:slack|github))?\/?(?:\?(\S*))?$/;
export function readHook(raw) {
  const m = HOOK.exec(String(raw || "").trim().replace(/^[<"'`]+|[>"'`]+$/g, "")); if (!m) return null;
  const thread = new URLSearchParams(m[3] || "").get("thread_id"); return { id: m[1], token: m[2], ...(/^\d{15,22}$/.test(thread || "") ? { thread } : {}) };
}
// how the test site's cookie holds it
export const packHook = h => [h.id, h.token, h.thread || "", h.guild || "", h.channel || "", encodeURIComponent(h.name || "")].join(".");
export const unpackHook = s => { const [id, token, thread, guild, channel, ...name] = String(s || "").split("."), h = token ? readHook(`https://discord.com/api/webhooks/${id}/${token}${thread ? `?thread_id=${thread}` : ""}`) : null, no = v => /^\d{15,22}$/.test(v || "") ? v : ""; if (!h) return null; try { h.name = decodeURIComponent(name.join(".")).slice(0, 80); } catch (e) {} return Object.assign(h, { guild: no(guild), channel: no(channel) }); };
const API = "https://discord.com/api/webhooks/", MOST = 250, TRIES = 4, nap = ms => new Promise(r => setTimeout(r, ms)), DAY = 86400e3;
const at = (h, q = {}) => `${API}${h.id}/${h.token}?${new URLSearchParams({ ...q, ...(h.thread ? { thread_id: h.thread } : {}) })}`;
const timed = (ms, go) => { const c = new AbortController(), t = setTimeout(() => c.abort(), ms); return go(c.signal).finally(() => clearTimeout(t)); };

export class Wire {
  // picture(address): the picture itself, { b: bytes, type }, or null
  constructor(storage, { picture, wait = nap } = {}) { this.st = storage; this.picture = picture || (async () => null); this.nap = wait; this.line = Promise.resolve(); this.ready = null; }
  async load() { this.ready ||= (async () => { const got = await this.st.get(["wire:hook", "wire:sent"]); this.hook = got.get("wire:hook") || null; this.sent = got.get("wire:sent") || []; })(); await this.ready; return this; }
  save() { this.sent.length = Math.min(this.sent.length, MOST); return this.st.put("wire:sent", this.sent); }
  // what the office may know about the webhook
  static show(h) { return h ? { name: h.name || "", end: h.token.slice(-4), at: h.at || 0, thread: !!h.thread, dead: h.dead || undefined, home: h.guild && h.channel ? `https://discord.com/channels/${h.guild}/${h.thread || h.channel}` : undefined } : null; }
  open() { return !!this.hook && !this.hook.dead; }
  async state(h = this.hook) { await this.load(); h ||= this.hook; return { hook: Wire.show(h), sent: this.sent.slice(0, 60).map(({ k, n, ...e }) => ({ ...e, key: k, link: e.id && !e.gone && h?.guild ? `https://discord.com/channels/${h.guild}/${h.thread || h.channel}/${e.id}` : undefined })) }; }
  // teacup pasted an address: Discord says whether there is such a webhook, and what it's called
  async connect(raw, { keep = true, now = Date.now() } = {}) {
    await this.load(); const h = typeof raw === "string" ? readHook(raw) : raw; if (!h) return { error: "That isn't a webhook address. It starts with https://discord.com/api/webhooks/", status: 400 };
    let r; try { r = await timed(12000, signal => fetch(`${API}${h.id}/${h.token}`, { signal })); } catch (e) { return { error: "Discord didn't answer. Try again in a minute.", status: 502 }; }
    if (r.status === 401 || r.status === 404) return { error: "Discord doesn't know that webhook. Copy it once more: the whole address, to the last letter.", status: 400 }; if (!r.ok) return { error: `Discord answered ${r.status}. Try again in a minute.`, status: 502 };
    const j = await r.json().catch(() => ({})); Object.assign(h, { name: String(j.name || "").slice(0, 80), guild: String(j.guild_id || ""), channel: String(j.channel_id || ""), at: Math.floor(now / 1000) }); delete h.dead;
    if (keep) { this.hook = h; await this.st.put("wire:hook", h); } return { ok: true, hook: h };
  }
  async forget() { await this.load(); this.hook = null; await this.st.delete("wire:hook"); return { ok: true }; }
  // which of these keys nobody has sent yet
  async fresh(keys, now = Date.now()) { await this.load(); return this.open() ? keys.filter(k => !this.taken(k, 0, now)) : []; }
  taken(k, again, now) { const e = this.sent.find(s => s.k === k); return !!e && !e.free && !(again && now - e.at * 1000 > again); }

  // one piece of news. `mine`: teacup's words for this kind. `again`: the key can be used once more after this many ms
  async send({ kind, key, x, mine, from, again = 0, test = false, hook = null, now = Date.now() }) {
    await this.load(); const h = hook || this.hook; if (!WIRE[kind] || !x) return { error: "There's nothing like that to send.", status: 400 };
    if (!h) return { error: "There's no webhook yet. Paste one in the office first.", status: 409 }; if (h.dead && !hook) return { error: h.dead, status: 409 };
    if (!test) { if (!mine?.on) return { skip: "off" }; if (this.taken(key, again, now)) return { skip: "sent" }; }
    const payload = wirePost(kind, mine, x, from), had = !test && this.sent.find(s => s.k === key && s.free), e = had || { k: test ? `test:${now.toString(36)}` : key, kind, n: 0 };
    if (test) payload.content = ["-# A test from the office.", payload.content].filter(Boolean).join("\n"), payload.allowed_mentions = { parse: [] };
    Object.assign(e, { at: Math.floor(now / 1000), say: payload.embeds?.[0]?.title || "", n: e.n + 1, ...(test ? { test: 1 } : {}) }); delete e.free; delete e.no; if (!had) this.sent.unshift(e); await this.save();            // the key is taken from here on
    return this.settle(e, await this.out(h, payload), h, hook);
  }
  // teacup's own words
  async say(payload, { hook = null, now = Date.now(), from } = {}) {
    await this.load(); const h = hook || this.hook; if (!h) return { error: "There's no webhook yet. Paste one first.", status: 409 }; const p = wireFit({ ...payload, username: from?.n, avatar_url: from?.pic }), e = { k: `own:${now.toString(36)}`, kind: "own", at: Math.floor(now / 1000), say: p.embeds?.[0]?.title || p.content || "", n: 1 }; this.sent.unshift(e); await this.save();
    return this.settle(e, await this.out(h, p), h, hook);
  }
  async settle(e, r, h, borrowed) {
    if (r.ok) { e.ok = 1; if (r.id) e.id = r.id; if (r.less) e.less = r.less; }
    else if (r.later && !e.test && e.kind !== "own" && e.n < TRIES) { e.free = 1; e.wait = r.why; } else { e.no = r.why; delete e.wait; }
    if (e.ok) delete e.wait; if (r.dead && !borrowed && this.hook) { this.hook.dead = r.why; await this.st.put("wire:hook", this.hook); } await this.save();
    return r.ok ? { ok: true, id: r.id, less: r.less, title: e.say } : { error: r.why, later: !!r.later, status: r.dead ? 409 : 502 };
  }
  // one message at a time, and never faster than Discord likes it (five in two seconds)
  out(h, payload) { const go = this.line.then(() => this.deliver(h, payload)).catch(err => ({ later: true, why: `It didn't get through: ${String(err?.message || err).slice(0, 120)}` })); this.line = go.then(() => this.nap(450)); return go; }
  async deliver(h, payload) {
    // the pictures travel along with the message, so they can't be missing when Discord comes to look for them, and stay in the channel for good
    const files = [], full = structuredClone(payload); for (const [i, e] of (full.embeds || []).entries()) { const u = e.image?.url; if (!u || !/^https?:/.test(u)) continue; const p = await this.picture(u).catch(() => null); if (!p?.b || !/^image\/(png|jpeg|webp|gif)$/.test(p.type) || p.b.byteLength > 8e6) continue; const name = `fairfax-${i + 1}.${p.type.slice(6).replace("jpeg", "jpg")}`; files.push({ name, ...p }); e.image.url = `attachment://${name}`; }
    const bare = p => { const { components, ...x } = p; return x; }, linked = bare(payload), dark = { ...linked, embeds: (linked.embeds || []).map(({ image, thumbnail, ...e }) => e).filter(e => e.title || e.description) }, first = payload.embeds?.[0] || {};
    const plain = wireFit({ username: payload.username, allowed_mentions: { parse: [] }, content: [payload.content, first.title && `**${first.title}**`, first.description, first.url].filter(Boolean).join("\n") });
    const ways = [[full, files, ""], ...(payload.components ? [[bare(full), files, "without the button"]] : []), ...(files.length || payload.embeds?.some(e => e.image || e.thumbnail) ? [[linked, [], "with the picture as a link"], [dark, [], "without the picture"]] : []), [plain, [], "as a plain line"]]; let why = "";
    for (const [p, F, less] of ways) {
      for (let go = 0; go < 3; go++) {
        let r; try { r = await timed(25000, signal => fetch(at(h, { wait: "true", ...(p.components ? { with_components: "true" } : {}) }), { method: "POST", signal, ...this.body(p, F) })); } catch (e) { return e?.name === "AbortError" ? { why: "Discord took too long to answer. It may have arrived all the same, so it isn't sent again." } : { later: true, why: "The line to Discord was down." }; }
        const j = await r.json().catch(() => null); if (r.ok) return { ok: true, id: j?.id ? String(j.id) : undefined, less };
        if (r.status === 429) { const s = Number(j?.retry_after ?? r.headers.get("Retry-After")) || 2; if (go < 2 && s <= 12) { await this.nap(s * 1000 + 250); continue; } return { later: true, why: "Discord asked us to slow down." }; }
        if (r.status >= 500) { if (go < 1) { await this.nap(1500); continue; } return { later: true, why: `Discord had trouble of its own (${r.status}).` }; }
        if ([401, 403, 404].includes(r.status)) return { dead: true, why: r.status === 404 && h.thread && j?.code === 10003 ? "Discord can't find that thread any more." : "Discord doesn't know this webhook any more. It was deleted, or changed. Paste a new one." };
        why = said(j) || `Discord said no (${r.status}).`; break;                                                                                            // something in it wasn't to its liking: again, with less
      }
    }
    return { why };
  }
  body(p, files) { if (!files.length) return { headers: { "Content-Type": "application/json" }, body: JSON.stringify(p) }; const f = new FormData(); f.append("payload_json", JSON.stringify({ ...p, attachments: files.map((x, i) => ({ id: i, filename: x.name })) })); files.forEach((x, i) => f.append(`files[${i}]`, new Blob([x.b], { type: x.type }), x.name)); return { body: f }; }
  // a message is taken back: Discord deletes it
  async drop(key, { hook = null } = {}) {
    await this.load(); const h = hook || this.hook, e = this.sent.find(s => s.k === key); if (!e?.id || e.gone) return { error: "That message isn't there any more.", status: 404 }; if (!h) return { error: "There's no webhook to take it down with.", status: 409 };
    const r = await timed(12000, signal => fetch(`${API}${h.id}/${h.token}/messages/${e.id}${h.thread ? `?thread_id=${h.thread}` : ""}`, { method: "DELETE", signal })).catch(() => null); if (!r) return { error: "Discord didn't answer. Try again.", status: 502 };
    if (!r.ok && r.status !== 404) return { error: `Discord didn't take it down (${r.status}).`, status: 502 }; e.gone = 1; await this.save(); return { ok: true };
  }
  handed(who, now = Date.now()) { return this.sent.filter(s => s.kind === "share" && !s.test && !s.no && now - s.at * 1000 < DAY).length; }              // how many were sent by hand today
}
// the reason in Discord's own words: { message, errors: { embeds: { 0: { title: { _errors: [{ message }] } } } } }
function said(j) { const out = []; (function walk(o, path) { if (!o || typeof o !== "object") return; if (Array.isArray(o._errors)) out.push(`${path.filter(p => !/^\d+$/.test(p)).join(" ")}: ${o._errors.map(e => e.message).join(" ")}`); for (const [k, v] of Object.entries(o)) if (k !== "_errors") walk(v, [...path, k]); })(j?.errors, []); return [j?.message, ...out].filter(Boolean).join(". ").slice(0, 240); }
