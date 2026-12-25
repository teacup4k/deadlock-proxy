// ============================================================
// SOUND: vibraphone, harp, celesta and soft wood, all in the key of C, made by tools/sounds
// ============================================================
// SND_MAP: name -> [file, start, length, loose]. Names that end in a number are takes of one sound: they take turns. "loose" sounds
// (taps, paper, snow) come out a touch higher or lower every time; the ones with notes in them always stay in tune.
// teacup can put another sound, or silence, behind any of them in the admin panel (SITE.sounds, by the name without its number).
const SND = { t: -1e4, ctx: null, bus: null, buf: {}, load: {}, late: {}, last: {}, takes: {}, own: {} }, SND_MARK = .02;
for (const k of Object.keys(SND_MAP)) { const m = /^(.+?)(\d)$/.exec(k); if (m) (SND.takes[m[1]] ||= []).push(k); }
function sfxCtx() {
  if (!SFX.on) return null;
  try {
    if (!SND.ctx) {
      const c = SND.ctx = new (window.AudioContext || window.webkitAudioContext)(), g = c.createGain(), k = c.createDynamicsCompressor();
      g.gain.value = SITE.volume ?? 1; k.threshold.value = -7; k.knee.value = 5; k.ratio.value = 10; k.attack.value = .002; k.release.value = .14; g.connect(k).connect(c.destination); SND.bus = g;
    }
    if (SND.ctx.state === "suspended") SND.ctx.resume();
    return SND.ctx;
  } catch (e) { return null; }
}
const sndDecode = u => fetch(u).then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))).then(b => new Promise((ok, no) => SND.ctx.decodeAudioData(b, ok, no)));
// every file starts with one short click that is never played: where it lands says how this browser cut the beginning
const sndFile = f => SND.load[f] ||= sndDecode(FILES[`snd-${f}`]).then(b => { const d = b.getChannelData(0), n = Math.min(d.length, Math.round(b.sampleRate * .12)); let at = 0, top = 0; for (let i = 0; i < n; i++) { const v = Math.abs(d[i]); if (v > top) { top = v; at = i; } } SND.late[f] = top > .2 ? at / b.sampleRate - SND_MARK : 0; return SND.buf[f] = b; }).catch(() => { SND.load[f] = null; return null; });
// have a family of sounds ready before it's needed; browsers only allow sound after a click, so this waits for one
const sndReady = (...fs) => { if (SFX.on && sfxCtx()) fs.forEach(sndFile); };
document.addEventListener("pointerdown", () => { if (SFX.on && !SND.load.ui) sndReady("ui"); }, { passive: true, capture: true });
// how many half tones the sounds that climb are above their first one, for when a single clip stands in for all of them
const SND_UP = { step: [0, 2, 4, 7, 9, 12, 14, 16], cn_yes: [0, 3, 5, 7, 10, 12, 15, 17, 19] };
const sndSwap = name => { const m = /^(step|cn_yes|cn_key)(\d)$/.exec(name), base = m ? m[1] : name; return [SITE.sounds?.[base], SND_UP[base]?.[Number(m?.[2])] || 0]; };
// play("card"), play("win", {vol: .8}), play("drum", {dur: .7}) fades out after .7 s
function play(name, { vol = 1, rate = 1, at = 0, late = .5, dur = 0 } = {}) {
  const c = sfxCtx(), [set, up] = sndSwap(name); if (!c || set?.s === "off") return null;
  if (set?.v != null) vol *= set.v; SND.t = performance.now();
  // browsers keep the sound shut until the first click. What happens before that must not pile up and burst out all at once
  if (c.state !== "running") { const t0 = performance.now(); c.resume().then(() => { if (c.state === "running" && performance.now() - t0 < 350) play(name, { vol, rate, at, late, dur }); }).catch(() => {}); return null; }
  const asked = c.currentTime, go = (buf, from, len, k = 1) => {
    if (!buf) return; const wait = c.currentTime - asked; if (wait > Math.max(late, len > 1.5 ? 2.5 : 0) + at) return;   // too late to make sense
    const s = c.createBufferSource(), g = c.createGain(); s.buffer = buf; s.playbackRate.value = rate * k; g.gain.value = vol;
    const t0 = Math.max(c.currentTime, asked + at); if (dur) { g.gain.setValueAtTime(vol, t0 + dur); g.gain.linearRampToValueAtTime(0, t0 + dur + .06); }
    s.connect(g).connect(SND.bus); s.start(t0, Math.max(0, from), dur ? dur * rate + .1 : len + .03); return s;
  };
  if (set?.s) { vol *= set.g ?? 1; const u = sndUrl(set.s), b = SND.own[u]; if (b?.getChannelData) return go(b, 0, b.duration, 2 ** (up / 12)); (b || (SND.own[u] = sndDecode(u).then(x => SND.own[u] = x).catch(() => { delete SND.own[u]; }))).then(x => go(x, 0, x?.duration, 2 ** (up / 12))); return null; }
  const t = SND.takes[name]; let key = name;
  if (t && !SND_MAP[name]) { const o = t.filter(k => k !== SND.last[name]); key = o[Math.floor(Math.random() * o.length)] || t[0]; SND.last[name] = key; }
  const m = SND_MAP[key]; if (!m) return null; const k = m[3] ? 1 + (Math.random() - .5) * .07 : 1, run = b => go(b, m[1] + (SND.late[m[0]] || 0), m[2], k);
  return SND.buf[m[0]] ? run(SND.buf[m[0]]) : (sndFile(m[0]).then(run), null);
}
// a clip from the library ("zen/drop") or one of teacup's own ("own:abc")
const sndUrl = s => s.startsWith("own:") ? `/site/file/${s.slice(4)}` : `/a/lib/${s}.mp3`;
const sfx = Object.fromEntries(["turn", "clue", "vote", "tick", "caught", "innocent", "win", "lose", "error"].map(k => [k, () => play(k)]).concat([["flip", () => play("card")], ["call", () => play("bell")], ["drum", () => play("drum", { dur: .72, rate: 1.7 })]]));
function sfxToggle() { SFX.on = !SFX.on; store.set("ffx-sound", SFX.on ? "" : "off"); if (SFX.on) play("bell", { late: 3 }); else if (SND.ctx) SND.ctx.suspend?.(); document.querySelectorAll("[data-snd]").forEach(sfxPaint); }
function sfxPaint(b) { const l = t(SFX.on ? "Sound on" : "Sound off"); b.setAttribute("aria-pressed", String(SFX.on)); b.setAttribute("aria-label", l); b.title = l; const s = b.querySelector("span"); if (s) s.textContent = l; }
const SPEAKER = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.500v5h3.500l4.500 3.800V5.700L7.500 9.500z" fill="currentColor" stroke="none"/><path class="w" d="M15.200 9.200a4 4 0 0 1 0 5.600M17.800 6.800a7.500 7.500 0 0 1 0 10.400"/><path class="x" d="M15.500 9.500l5 5M20.500 9.500l-5 5"/></svg>`;
document.addEventListener("click", e => { if (e.target.closest("[data-snd]")) sfxToggle(); });
document.addEventListener("change", e => { if (e.target.type === "checkbox" && !e.target.closest("[data-quiet],.gd-on")) play(e.target.checked ? "on" : "off", { late: 1 }); });

// A press without a sound of its own gets the quiet knock, and windows are heard opening and closing. Never on top of another
// sound, and not at the game tables, where every move has one already.
const sndFree = (since = performance.now() - 200) => SFX.on && SND.t < since;
addEventListener("click", e => { const b = e.isTrusted && e.target.closest?.('button,[role="tab"],[role="radio"],summary'), at = performance.now(); if (b && !b.disabled && !b.closest("[data-snd],[data-quiet],#wv-room,.imp-moment")) setTimeout(() => sndFree(at) && play("tap", { late: .3 }), 35); }, true);
{ const D = HTMLDialogElement.prototype, show = D.showModal; D.showModal = function () { const at = performance.now() - 90; show.call(this); setTimeout(() => sndFree(at) && play("open", { late: .3 })); };
  document.addEventListener("close", e => { if (e.target.tagName === "DIALOG" && sndFree()) play("close", { late: .3 }); }, true); }

// ---- the music boxes people make as gifts: ten notes of a scale that can't go wrong, 16 or 32 steps ----
const TUNE_NOTES = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81], TUNE_NAMES = ["C", "D", "E", "G", "A", "C", "D", "E", "G", "A"];
const TUNE_INST = [["Music box", "box"], ["Plucked strings", "pizz"], ["Saxophone", "sax"], ["Steel drum", "steel"], ["Vibraphone", "vib"], ["Harp", "harp"], ["Piano", "piano"], ["Kalimba", "kalimba"]];
// each instrument was recorded at two heights; the nearer one is played a little faster or slower
function tuneNote(inst, row, when, vol = .9) {
  const c = sfxCtx(), b = SND.buf.notes; if (!c) return; if (!b) return void sndFile("notes");
  const midi = TUNE_NOTES[row], hi = midi > 69, m = SND_MAP[`n_${(TUNE_INST[inst] || TUNE_INST[0])[1]}${hi ? 1 : 0}`], s = c.createBufferSource(), g = c.createGain();
  s.buffer = b; s.playbackRate.value = 2 ** ((midi - (hi ? 76 : 64)) / 12); g.gain.value = vol; s.connect(g).connect(SND.bus); s.start(Math.max(when, c.currentTime), Math.max(0, m[1] + (SND.late.notes || 0)), m[2]);
}
let tuneStop = null;
// plays a tune once through; onStep(i) follows along, onEnd() when it's over. Returns a function that stops it
function playTune(tune, onStep, onEnd) {
  tuneStop?.(); if (!sfxCtx()) { toast(t("The sound is off. Turn it on at the top of the page.")); onEnd?.(); return () => {}; }
  let on = true, timer = 0, i = 0, last = tune.n.length; while (last > 1 && !tune.n[last - 1]) last--;
  const step = 30 / tune.bpm, stop = () => { if (!on) return; on = false; clearTimeout(timer); if (tuneStop === stop) tuneStop = null; onEnd?.(); };
  tuneStop = stop;
  sndFile("notes").then(() => {
    const c = SND.ctx, t0 = c.currentTime + .08;
    const tick = () => { if (!on) return; while (i < last && t0 + i * step < c.currentTime + .15) { for (let r = 0; r < 10; r++) if (tune.n[i] >> r & 1) tuneNote(tune.inst, r, t0 + i * step); const at = i; setTimeout(() => on && onStep?.(at), Math.max(0, (t0 + i * step - c.currentTime) * 1000)); i++; } if (i >= last && c.currentTime > t0 + last * step + .3) return stop(); timer = setTimeout(tick, 40); }; tick();
  });
  return stop;
}
