// ============================================================
// SOUND: real recordings (cards, paper, snow, a typewriter, a sax), mixed into two small files by tools/sounds.py
// ============================================================
// SND_MAP: name -> [file 0 or 1, start, length]. Names that end in a number are takes of one sound: they take turns.
const SND = { ctx: null, bus: null, buf: [null, null], load: [null, null], last: {}, takes: {} };
for (const k of Object.keys(SND_MAP)) { const m = /^(.+?)(\d)$/.exec(k); if (m) (SND.takes[m[1]] ||= []).push(k); }
function sfxCtx() {
  if (!SFX.on) return null;
  try {
    if (!SND.ctx) {
      const c = SND.ctx = new (window.AudioContext || window.webkitAudioContext)(), g = c.createGain(), k = c.createDynamicsCompressor();
      g.gain.value = .85; k.threshold.value = -9; k.knee.value = 6; k.ratio.value = 8; k.attack.value = .002; k.release.value = .12; g.connect(k).connect(c.destination); SND.bus = g;
    }
    if (SND.ctx.state === "suspended") SND.ctx.resume();
    return SND.ctx;
  } catch (e) { return null; }
}
const sndFile = f => SND.load[f] ||= fetch(`/assets/${BUILD}/${["sounds", "grand"][f]}.mp3`).then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))).then(b => new Promise((ok, no) => SND.ctx.decodeAudioData(b, ok, no))).then(b => SND.buf[f] = b).catch(() => { SND.load[f] = null; return null; });
// have a file ready before it's needed; browsers only allow sound after a click, so this waits for one
const sndReady = (f = 0) => { if (SFX.on && sfxCtx()) sndFile(f); };
document.addEventListener("pointerdown", () => { if (SFX.on && !SND.load[0]) sndReady(0); }, { passive: true, capture: true });
// play("card"), play("win", {vol: .8}), play("drum", {dur: .7}) fades out after .7 s. Every take is a touch higher or lower, so nothing sounds like a machine.
function play(name, { vol = 1, rate = 1, at = 0, vary = .035, late = .5, dur = 0 } = {}) {
  const c = sfxCtx(); if (!c) return null;
  const t = SND.takes[name]; let key = name;
  if (t) { const o = t.filter(k => k !== SND.last[name]); key = o[Math.floor(Math.random() * o.length)] || t[0]; SND.last[name] = key; }
  const m = SND_MAP[key]; if (!m) return null;
  const asked = c.currentTime, go = buf => {
    if (!buf) return; const wait = c.currentTime - asked; if (wait > (m[0] ? 2.5 : late) + at) return;   // too late to make sense
    const s = c.createBufferSource(), g = c.createGain(); s.buffer = buf; s.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * vary); g.gain.value = vol;
    const t0 = Math.max(c.currentTime, asked + at); if (dur) { g.gain.setValueAtTime(vol, t0 + dur); g.gain.linearRampToValueAtTime(0, t0 + dur + .06); }
    s.connect(g).connect(SND.bus); s.start(t0, Math.max(0, m[1] - .004), dur ? dur * rate + .1 : m[2] + .03); return s;
  };
  return SND.buf[m[0]] ? go(SND.buf[m[0]]) : (sndFile(m[0]).then(go), null);
}
const sfx = {
  turn: () => play("turn"), clue: () => play("type"), vote: () => play("vote"), flip: () => play("card"), tick: () => play("tick"), call: () => play("bell"),
  caught: () => play("caught"), innocent: () => play("innocent"), win: () => play("win"), lose: () => play("lose"), drum: () => play("drum", { rate: 1.35, dur: .7 }), error: () => play("error")
};
function sfxToggle() { SFX.on = !SFX.on; store.set("ffx-sound", SFX.on ? "" : "off"); if (SFX.on) play("bell", { late: 3 }); else if (SND.ctx) SND.ctx.suspend?.(); document.querySelectorAll("[data-snd]").forEach(sfxPaint); }
function sfxPaint(b) { const l = t(SFX.on ? "Sound on" : "Sound off"); b.setAttribute("aria-pressed", String(SFX.on)); b.setAttribute("aria-label", l); b.title = l; const s = b.querySelector("span"); if (s) s.textContent = l; }
const SPEAKER = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.500v5h3.500l4.500 3.800V5.700L7.500 9.500z" fill="currentColor" stroke="none"/><path class="w" d="M15.200 9.200a4 4 0 0 1 0 5.600M17.800 6.800a7.500 7.500 0 0 1 0 10.400"/><path class="x" d="M15.500 9.500l5 5M20.500 9.500l-5 5"/></svg>`;
document.addEventListener("click", e => { if (e.target.closest("[data-snd]")) sfxToggle(); });

// ---- the music boxes people make as gifts: ten notes of a scale that can't go wrong, 16 or 32 steps ----
const TUNE_NOTES = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81], TUNE_NAMES = ["C", "D", "E", "G", "A", "C", "D", "E", "G", "A"];
const TUNE_INST = [["Music box", null], ["Plucked strings", "n_pizz"], ["Saxophone", "n_sax"], ["Steel drum", "n_steel"]];
function tuneNote(inst, row, when, vol = .8) {
  const c = sfxCtx(); if (!c) return; const midi = TUNE_NOTES[row], clip = TUNE_INST[inst]?.[1];
  if (clip) { const m = SND_MAP[clip], b = SND.buf[0]; if (!b) return; const s = c.createBufferSource(), g = c.createGain(); s.buffer = b; s.playbackRate.value = 2 ** ((midi - 64) / 12); g.gain.value = vol; s.connect(g).connect(SND.bus); s.start(when, m[1], m[2]); return; }
  // the comb of a music box: a few partials that die at different speeds
  const f = 440 * 2 ** ((midi + 12 - 69) / 12);
  for (const [k, a, d] of [[1, .34, 1.3], [2.01, .07, .7], [3.93, .10, .34], [6.27, .035, .16], [9.8, .02, .06]]) { if (f * k > 15000) continue; const o = c.createOscillator(), g = c.createGain(); o.frequency.value = f * k; g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(a * vol, when + .002); g.gain.exponentialRampToValueAtTime(.0004, when + d); o.connect(g).connect(SND.bus); o.start(when); o.stop(when + d + .02); }
}
let tuneStop = null;
// plays a tune once through; onStep(i) follows along, onEnd() when it's over. Returns a function that stops it
function playTune(tune, onStep, onEnd) {
  tuneStop?.(); if (!sfxCtx()) { toast(t("The sound is off. Turn it on at the top of the page.")); onEnd?.(); return () => {}; }
  let on = true, timer = 0, i = 0, last = tune.n.length; while (last > 1 && !tune.n[last - 1]) last--;
  const step = 30 / tune.bpm, stop = () => { if (!on) return; on = false; clearTimeout(timer); if (tuneStop === stop) tuneStop = null; onEnd?.(); };
  tuneStop = stop;
  (TUNE_INST[tune.inst]?.[1] ? sndFile(0) : Promise.resolve()).then(() => {
    const c = SND.ctx, t0 = c.currentTime + .08;
    const tick = () => { if (!on) return; while (i < last && t0 + i * step < c.currentTime + .15) { for (let r = 0; r < 10; r++) if (tune.n[i] >> r & 1) tuneNote(tune.inst, r, t0 + i * step); const at = i; setTimeout(() => on && onStep?.(at), Math.max(0, (t0 + i * step - c.currentTime) * 1000)); i++; } if (i >= last && c.currentTime > t0 + last * step + .3) return stop(); timer = setTimeout(tick, 40); }; tick();
  });
  return stop;
}
