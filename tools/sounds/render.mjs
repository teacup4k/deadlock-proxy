// plays notes on the soundfont and writes each phrase as raw 32-bit stereo: node render.mjs phrases.json
// phrase: { name, sec, notes: [[at, program, key, velocity, hold, {bank, bend:[[t, semis]...], pan, drum}]] }
import * as fs from "node:fs"; import { SoundBankLoader, SpessaSynthProcessor } from "spessasynth_core";
const SR = 48000, buf = fs.readFileSync("npm/sf3/MuseScore_General_Lite.sf3.wasm"), bank = SoundBankLoader.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
if (process.argv[2] === "list") { for (const p of bank.presets) console.log(p.bankMSB ?? p.bank, p.program, p.name ?? p.presetName); process.exit(); }
const list = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
for (const ph of list) {
  const s = new SpessaSynthProcessor(SR, { eventsEnabled: false }); s.soundBankManager.addSoundBank(bank, "main"); await s.ready;
  try { s.setMasterParameter?.("reverbGain", 0); s.setMasterParameter?.("chorusGain", 0); } catch (e) {} try { s.setSystemParameter?.("reverbGain", 0); s.setSystemParameter?.("chorusGain", 0); } catch (e) {}
  const N = Math.ceil(ph.sec * SR), L = new Float32Array(N), R = new Float32Array(N), ev = [], chans = {}; let next = 0;
  for (const [at, prog, key, vel, hold, o = {}] of ph.notes) {
    const id = `${prog}/${o.bank || 0}/${o.ch || 0}/${o.drum ? 1 : 0}`; let c = chans[id]; if (c == null) { c = o.drum ? 9 : next++; if (!o.drum && c === 9) c = next++; chans[id] = c; ev.push([0, () => { if (!o.drum) { s.controllerChange(c, 0, o.bank || 0); } s.programChange(c, prog); s.controllerChange(c, 91, 0); s.controllerChange(c, 93, 0); s.controllerChange(c, 10, o.pan ?? 64); if (o.bend) { s.controllerChange(c, 101, 0); s.controllerChange(c, 100, 0); s.controllerChange(c, 6, 12); } }]); }
    ev.push([at, () => s.noteOn(c, key, vel)]); ev.push([at + hold, () => s.noteOff(c, key)]);
    for (const [t, semi] of o.bend || []) ev.push([at + t, () => s.pitchWheel(c, Math.max(0, Math.min(16383, Math.round(8192 + semi / 12 * 8191))))]);
    for (const [t, v] of o.vol || []) ev.push([at + t, () => s.controllerChange(c, 11, v)]);
  }
  ev.sort((a, b) => a[0] - b[0]); let i = 0, pos = 0;
  while (pos < N) { while (i < ev.length && ev[i][0] * SR <= pos) ev[i++][1](); const n = Math.min(64, N - pos); s.process(L, R, pos, n); pos += n; }
  const out = Buffer.alloc(N * 8); for (let k = 0; k < N; k++) { out.writeFloatLE(L[k], k * 8); out.writeFloatLE(R[k], k * 8 + 4); } fs.writeFileSync(`raw/${ph.name}.f32`, out);
}
