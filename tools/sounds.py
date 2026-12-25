#!/usr/bin/env python3
"""Builds site/snd/sounds.mp3 (every sound of the site in one file) and sounds.js (where each one starts and ends).

The recordings come from two CC0 collections on npm, mixed, trimmed and levelled here:
  game-sound-effects@0.2.5 (Kenney, OpenGameArt and Freesound authors)   sfx-brain-kit@1.0.1 (SFX Kit by Wyzowl)
Unpack both next to each other (npm pack <name>, tar xzf), then:  python3 tools/sounds.py <that folder>
Needs numpy and ffmpeg. A sound is a list of layers: (clip, start s, gain dB, speed, from s, to s)."""
import json, os, subprocess, sys
import numpy as np
SR = 44100
SRC = sys.argv[1] if len(sys.argv) > 1 else "/home/claude/snd/npm"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site", "snd")
idx = {}
for r in ("game-sound-effects/package/public/sounds", "sfx-brain-kit/package/audio"):
    for d, _, fs in os.walk(os.path.join(SRC, r)):
        for f in fs:
            if f.endswith((".mp3", ".wav")): idx.setdefault(f.rsplit(".", 1)[0], os.path.join(d, f))
cache = {}
def load(n):
    if n not in cache:
        p = subprocess.run(["ffmpeg", "-v", "error", "-i", idx[n], "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True).stdout
        y = np.frombuffer(p, dtype=np.float32).astype(np.float64); a = np.abs(y); on = np.where(a > a.max() * .02)[0]
        y = y[max(0, on[0] - 60):on[-1] + 2400].copy(); m = min(len(y) // 3, 2000); y[-m:] *= np.cos(np.linspace(0, np.pi / 2, m)) ** 2; y[:44] *= np.linspace(0, 1, 44); cache[n] = y / (np.abs(y).max() + 1e-9)   # no clicks where it was cut
    return cache[n]
def speed(y, k): n = int(len(y) / k); return np.interp(np.arange(n) * k, np.arange(len(y)), y)
def filt(y, lo=None, hi=None):                      # gentle FFT band limits
    f = np.fft.rfftfreq(len(y), 1 / SR); Y = np.fft.rfft(y)
    if lo: Y *= 1 / np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** 6)
    if hi: Y *= 1 / np.sqrt(1 + (f / hi) ** 6)
    return np.fft.irfft(Y, len(y))
rng = np.random.default_rng(7)
def room(sec, dark):                                # a made-up room: a few early echoes, then a soft tail
    n = int(SR * sec * 1.25); t = np.arange(n) / SR; ir = rng.standard_normal(n) * np.exp(-6.9 * t / sec); ir = filt(ir, 160, dark); ir[:int(.012 * SR)] = 0
    for ms, g in ((13, .5), (21, .36), (34, .3), (47, .2)): ir[int(ms * SR / 1000)] += g * 6
    return ir / np.sqrt(np.sum(ir ** 2))
ROOM = {"wood": room(.32, 5200), "hall": room(1.5, 4200), "big": room(2.4, 3200)}
def wet(y, kind, amt):
    ir = ROOM[kind]; n = len(y) + len(ir); L = 1 << int(np.ceil(np.log2(n))); w = np.fft.irfft(np.fft.rfft(y, L) * np.fft.rfft(ir, L), L)[:n]
    out = np.zeros(n); out[:len(y)] += y; out += w * amt; return out
def tail(y, sec): n = min(len(y), int(sec * SR)); y[-n:] *= np.cos(np.linspace(0, np.pi / 2, n)) ** 2; return y
def loud(y, db):                                    # level by the loudest 80 ms, and keep the peak under -1 dB
    w = int(.08 * SR); p = np.convolve(y ** 2, np.ones(w) / w, "same") if len(y) > w else np.array([np.mean(y ** 2)]); y = y * 10 ** (db / 20) / (np.sqrt(p.max()) + 1e-9)
    pk = np.abs(y).max(); return np.tanh(y * 1.0) if pk > .89 else y
def mix(layers, db=-17, verb=None, amt=.2, cut=None, end=.04, lo=None, hi=None):
    parts = []
    for l in layers:
        n, at, g, k, a, b = (list(l) + [0, 0, 1, None, None][len(l) - 1:])[:6]
        y = load(n); y = y[int((a or 0) * SR):int(b * SR) if b else None].copy()
        if a: y[:200] *= np.linspace(0, 1, 200)
        if b: y = tail(y, min(.12, len(y) / SR / 3))
        parts.append((int(at * SR), (speed(y, k) if k != 1 else y) * 10 ** (g / 20)))
    n = max(a + len(y) for a, y in parts); o = np.zeros(n)
    for a, y in parts: o[a:a + len(y)] += y
    if lo or hi: o = filt(o, lo, hi)
    if verb: o = wet(o, verb, amt)
    if cut: o = o[:int(cut * SR)]
    a = np.abs(o); last = np.where(a > a.max() * .004)[0][-1]; o = o[:last + 1]
    return loud(tail(o, min(end, len(o) / SR / 2)), db)

S = {}
def add(name, *a, **k): S[name] = mix(*a, **k)
# paper, cards, ink
for i, n in enumerate(("page_turn-1", "page_turn-2", "page_turn-4")): add(f"page{i}", [(n,)], db=-20)
for i, n in enumerate(("card-slide-1", "card-slide-3", "card-slide-5", "card-slide-7")): add(f"card{i}", [(n, 0, 0, 1, 0, .34)], db=-19, verb="wood", amt=.12)
for i, n in enumerate(("card-place-1", "card-place-2", "card-place-3")): add(f"place{i}", [(n, 0, 0, 1, 0, .3), ("impactWood_light_00%d" % i, 0, -13)], db=-18, verb="wood", amt=.14)
add("shuffle", [("card-shuffle", 0, 0, 1.25)], db=-20, cut=1.7, end=.2)
add("fan", [("card-fan-1",)], db=-19)
for i, n in enumerate(("paper-2", "paper-4", "paper-5")): add(f"paper{i}", [(n,)], db=-21)
add("stamp0", [("impactPlank_medium_000", 0, 0, .8), ("impactSoft_heavy_001", 0, -1, .8), ("foley-paper-touch", .01, -6)], db=-14, verb="wood", amt=.2)
add("stamp1", [("impactPlank_medium_003", 0, 0, .86), ("impactSoft_heavy_003", 0, -1, .86), ("foley-paper-touch", .01, -6)], db=-14, verb="wood", amt=.2)
for i, n in enumerate(("typewriter-1", "typewriter-3", "typewriter-4", "typewriter-5")): add(f"type{i}", [(n,)], db=-19, verb="wood", amt=.1)
add("pencil", [("writing-pencil-tick",)], db=-26); add("rub", [("writing-eraser",)], db=-25)
# buttons and things put down
add("tap", [("click-latch-soft",), ("click-tap-medium", .004, -5)], db=-24, verb="wood", amt=.1)
add("drop", [("mechanical-latch-light",), ("impactWood_light_002", 0, -6)], db=-20, verb="wood", amt=.16)
add("lift", [("foley-card-slide",)], db=-24); add("coin0", [("money-coin-drop",)], db=-21); add("coin1", [("handleCoins2",)], db=-22)
add("till", [("money-register",)], db=-18, verb="wood", amt=.14)
add("error", [("impactWood_medium_002", 0, 0, .8), ("impactWood_medium_002", .11, -2, .72)], db=-20, verb="wood", amt=.2)
add("door", [("doorOpen_1", 0, -2), ("props-shop-bell", .28, -5)], db=-18, verb="wood", amt=.2, cut=1.9, end=.4)
add("bell", [("props-shop-bell",)], db=-19, verb="wood", amt=.2, end=.3)
# snow
for i in range(4): add(f"snow{i}", [(f"footstep_snow_00{i}", 0, 0, .92 + .05 * i), (f"impactSoft_medium_00{i}", 0, -5, .9)], db=-16)
for i, n in enumerate(("swish-soft", "swipe-fast-soft")): add(f"throw{i}", [(n,)], db=-25)
# the games
add("turn", [("tone-ding-mid", 0, 0, 1), ("tone-ding-high", .13, 1, 1)], db=-19, verb="hall", amt=.22, cut=1.6, end=.5)
add("tick0", [("clock_tick-3", 0, 0, 1)], db=-22); add("tick1", [("clock_tick-3", 0, 0, .82)], db=-22)
add("vote", [("impactWood_heavy_000", 0, 0, 1.1)], db=-17, verb="wood", amt=.22)
add("drum", [("drumroll-1", 0, 0, 1.12)], db=-17, verb="wood", amt=.15, end=.12)
add("caught", [("impact-deep-hard",), ("impactMetal_heavy_001", .02, -7, .7), ("doorClose_1", 0, -5, .8)], db=-12, verb="hall", amt=.3, cut=2.2, end=.8)
add("innocent", [("jingles_PIZZI07",)], db=-17, verb="wood", amt=.25)
add("win", [("jingles_SAX10", 0, 0), ("jingles_PIZZI10", 0, -5), ("shimmer-short-bright", .42, -9), ("celebration-applause-small", .35, -9)], db=-15, verb="hall", amt=.16, cut=3.2, end=1.1)
add("lose", [("jingles_SAX07",)], db=-16, verb="hall", amt=.2, end=.3)
add("right", [("jingles_PIZZI08", 0, 0, 1.12), ("tone-ding-high", .14, -8)], db=-17, verb="wood", amt=.25, end=.3)
add("wrong", [("jingles_PIZZI09", 0, 0, .84), ("impactWood_medium_001", 0, -8, .7)], db=-18, verb="wood", amt=.2, cut=.8)
add("doom", [("cinematic-thunder-big", .25, -1), ("impact-deep-hard", 0, 0), ("gunshot-3", 0, -5, .85, 0, .5)], db=-12, verb="big", amt=.18, cut=3.6, end=1.4)
add("deal", [("card-slide-5", 0, 0, 1, 0, .3), ("card-slide-1", .09, -2, 1, 0, .3), ("card-slide-3", .18, -3, 1, 0, .3), ("card-slide-7", .27, -2, 1, 0, .3), ("card-slide-5", .36, -3, 1, 0, .3), ("card-place-1", .46, -1, 1, 0, .3)], db=-17, verb="wood", amt=.14)
add("hurry", [("heartbeat-1",)], db=-16)
# gifts
for i, n in enumerate(("dice-shake-1", "dice-shake-2")): add(f"rattle{i}", [(n, 0, 0, .8), ("foley-paper-touch", .05, -8)], db=-20, hi=3200, cut=.95, end=.2)
add("unwrap", [("cards-pack-open-1", 0, 0), ("paper-5", .12, -2, .9), ("paper-2", .36, -3, .85), ("foley-paper-slide", .55, -4)], db=-17, verb="wood", amt=.1)
add("ribbon", [("foley-fabric-slide", 0, 0, 1.2), ("swish-soft", .1, -7)], db=-21)
add("wax", [("twig_snap-1",), ("foley-paper-touch", .1, -7)], db=-17, verb="wood", amt=.14)
add("gift", [("appear-poof", 0, -5), ("jingles_STEEL10", .1, 0), ("shimmer-medium-sparkle", .18, -4)], db=-16, verb="hall", amt=.22, cut=2.2, end=.9)
add("sparkle", [("shimmer-short-soft",)], db=-22)
# the legendary medal: a blow, then light
add("legend", [("riser-1s-soft", 0, -9), ("impact-deep-hard", 1.12, 1), ("impactMetal_heavy_000", 1.13, -11, .62), ("shimmer-long-bright", 1.2, -4), ("sting-bright-long", 1.2, -2)], db=-13, verb="big", amt=.2, cut=5.0, end=1.8)
add("foil", [("shimmer-short-sparkle",), ("impactBell_heavy_002", 0, -15, 1.5)], db=-20, verb="hall", amt=.25, cut=1.3, end=.5)
# pets
add("cat0", [("cat-1",)], db=-18, verb="wood", amt=.1); add("cat1", [("cat-2",)], db=-18, verb="wood", amt=.1)
add("crow", [("crow-1",)], db=-18, verb="wood", amt=.14); add("frog", [("frog-3",)], db=-18, verb="wood", amt=.1)
add("duck", [("bicycle_horn-1", 0, 0, 1.55, 0, .3), ("bicycle_horn-1", .24, -1, 1.4, 0, .3)], db=-19, hi=5200)
add("rat", [("bird-4", 0, 0, 1.25, 0, .3), ("bird-4", .2, -2, 1.4, .1, .4)], db=-22)
add("penguin", [("seagull-2", 0, 0, .8, 0, .75)], db=-19, verb="wood", amt=.12)
add("boo", [("wind-2", 0, 0, 1.7, .3, 3.2), ("magic-1", .1, -13, .5)], db=-19, verb="big", amt=.4, cut=2.0, end=.8)
add("snail", [("squish-2", 0, 0, .8)], db=-20)
# grand entrances
add("curtain", [("creak2", 0, -9, .8), ("whoosh-slow-soft", .1, -3, .8), ("drumroll-1", .1, -4), ("impact-deep-soft", 1.95, -2), ("celebration-applause-big", 1.95, 0)], db=-15, verb="hall", amt=.14, cut=5.4, end=1.8)
add("fanfare", [("jingles_SAX02", 0, -1), ("jingles_SAX10", .86, 0), ("jingles_STEEL10", .86, -6), ("drum-3", 0, -5), ("drum-3", .86, -3), ("celebration-applause-small", 1.35, -6)], db=-14, verb="hall", amt=.2, cut=4.2, end=1.4)
add("thunder", [("cinematic-thunder-massive", 0, 0)], db=-13, cut=4.6, end=1.6)
add("carpet", [("celebration-applause-big", 0, 0), ("camera-2", .2, -2), ("camera-3", .52, -1), ("camera-2", .7, -4, 1.1), ("camera-3", 1.05, -2, .9), ("camera-2", 1.4, -3), ("camera-3", 1.62, -1, 1.1), ("camera-2", 2.1, -4)], db=-16, cut=4.2, end=1.4)
add("portal", [("reverse-whoosh-medium-strong", 0, -3), ("portal-1", .8, -2, .6), ("magic-3", .82, -4, .8), ("impact-deep-soft", .8, 0)], db=-14, verb="big", amt=.3, cut=3.6, end=1.2)
add("cheer", [("celebration-applause-big",)], db=-17, cut=3.4, end=1.2); add("popper", [("celebration-popper",), ("celebration-confetti", .05, -5)], db=-16, cut=1.8, end=.5)
# one long note of each instrument for the music boxes (all E4 = 329.6 Hz, played faster or slower)
def note(clip, a, sec, db): y = load(clip)[int(a * SR):int((a + sec) * SR)].copy(); y[:90] *= np.linspace(0, 1, 90); return loud(tail(y, sec * .45), db)
S["n_pizz"] = note("jingles_PIZZI08", .185, .37, -17); S["n_sax"] = note("jingles_SAX08", .185, .2, -18); S["n_steel"] = note("jingles_STEEL08", .185, .58, -17)

# the long ones live in their own file, only fetched by a page that may need them
GRAND = ("legend", "curtain", "fanfare", "thunder", "carpet", "portal", "cheer", "popper", "doom", "boo")
if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True); gap = int(.06 * SR); clips = {}
    for f, keys in (("sounds", [k for k in S if k not in GRAND]), ("grand", GRAND)):
        pos = gap; parts = [np.zeros(gap)]
        for k in keys:
            y = S[k]; clips[k] = [1 if f == "grand" else 0, round(pos / SR, 4), round(len(y) / SR, 4)]; parts += [y, np.zeros(gap)]; pos += len(y) + gap
        pcm = np.concatenate(parts); raw = (np.clip(pcm, -1, 1) * 32767).astype("<i2").tobytes(); mp3 = os.path.join(OUT, f + ".mp3")
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-", "-c:a", "libmp3lame", "-b:a", "80k", "-ar", str(SR), "-map_metadata", "-1", mp3], input=raw, check=True)
        print(f, len(keys), "sounds,", round(pos / SR, 1), "s,", os.path.getsize(mp3) // 1024, "KB; loudest", round(float(np.abs(pcm).max()), 2))
    json.dump(clips, open(os.path.join(OUT, "sounds.js"), "w"), separators=(",", ":"))
