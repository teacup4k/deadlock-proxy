// ============================================================
// THE DRAWING HAND: the falling snow and the moving gold of the legendary stage
// ============================================================
// It works in a thread of its own, so a busy page never makes the snow stutter and the snow never makes a page stutter. The page
// (stage() in app.js) hands a canvas over and says when its size changes, when nobody can see it, and when the mouse stirs the air.
// A browser that can't hand canvases over loads this same file into the page, and it paints from there: the look is the same.
(() => {
  const TAU = Math.PI * 2, R = Math.random, HANDS = new Map();
  let raf = 0, last = 0, late = 0, looked = 0, pace = 13.5, gap = pace;   // about 60 pictures a second; 30 on a phone, or where 60 is too much to ask

  // one round flake or grain is painted once per size and then only stamped: far cheaper than drawing 200 circles
  const dot = (r, q, paint) => { const s = Math.ceil(r * 2 * q) + 4, c = new OffscreenCanvasOr(s, s), g = c.getContext("2d"); g.translate(s / 2, s / 2); g.scale(q, q); paint(g); return { pic: c.transferToImageBitmap ? c.transferToImageBitmap() : c, half: s / 2 / q, wide: s / q }; };
  function OffscreenCanvasOr(w, h) { if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h); const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
  const disc = (g, r) => { g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); };

  const KIND = {
    // ---------- snow: every flake sways on its own, near ones fall faster, and a quick mouse blows them aside ----------
    snow({ flakes = 1 } = {}) {
      let F = [], N = [], W = 0, H = 0, wind = 0, S = [];
      const near = i => ({ x: ((i * 37 + 9) % 100) / 100 * W, y: R() * H, p: R() * TAU, r: (3 + i % 3) / 2, s: 1.06 * H / ((13 + (i * 5) % 11) * 60) });
      return {
        size(w, h, q) {
          const first = !W; W = w; H = h; const want = Math.round(Math.min(150, Math.max(34, w * h / 11500)) * flakes);
          if (first || Math.abs(want - F.length) > 3) F = Array.from({ length: want }, () => { const z = .35 + R() * .65; return { x: R() * W, y: R() * H, z, k: Math.round((z - .35) / .65 * 11), s: .35 + z * .95, p: R() * TAU }; });
          else for (const o of F) { o.x = Math.min(o.x, W); o.y = Math.min(o.y, H); }
          N = Array.from({ length: Math.round((w < 700 ? 6 : 12) * Math.min(1.5, flakes)) }, (_, i) => near(i));
          S = Array.from({ length: 12 }, (_, k) => { const z = .35 + k / 11 * .65; return dot(.8 + z * 2.1, q, g => { g.fillStyle = `rgba(255,255,255,${.28 + z * .6})`; disc(g, .8 + z * 2.1); }); });
          S.near = [1.5, 2, 2.5].map(r => dot(r + 5, q, g => { g.shadowColor = "rgba(120,160,190,.55)"; g.shadowBlur = 3 * q; g.fillStyle = "rgba(255,255,255,.85)"; disc(g, r); }));
        },
        say(m) { if (m.wind) wind = Math.max(-2.2, Math.min(2.2, wind + m.wind)); },
        step(g, f) {
          wind *= Math.pow(.985, f / 2);
          for (const o of F) {
            o.p += .012 * f; o.y += o.s * f; o.x += (Math.sin(o.p) * .35 + wind * o.z) * f;
            if (o.y > H + 4) { o.y = -4; o.x = R() * W; } if (o.x > W + 4) o.x = -4; else if (o.x < -4) o.x = W + 4;
            const c = S[o.k]; g.drawImage(c.pic, o.x - c.half, o.y - c.half, c.wide, c.wide);
          }
          for (const o of N) {
            o.p += .008 * f; o.y += o.s * f; o.x += (Math.cos(o.p) * .16 + wind * 1.15) * f; if (o.y > H + 12) { o.y = -12; o.x = R() * W; } if (o.x > W + 9) o.x = -9; else if (o.x < -9) o.x = W + 9;
            const c = S.near[(o.r - 1.5) * 2]; g.drawImage(c.pic, o.x - c.half, o.y - c.half, c.wide, c.wide);
          }
        }
      };
    },

    // ---------- the legendary stage: rays that turn behind the stamp, and gold dust that rises ----------
    gold(o) {
      const Z = o.card ? .72 : 1; let P = [], W = 0, H = 0, turn = R() * TAU, ray = null, spot = o.at || [159, 170], S = [];
      const born = any => ({ x: R() * W, y: any ? R() * H : H + 8, v: .25 + R() * .85, k: Math.floor(R() * 8), p: R() * TAU, star: R() < .13 }), rad = k => (.7 + k / 7 * 1.9) * Z;
      return {
        size(w, h, q, m) {
          const first = !W; W = w; H = h; if (m?.at) spot = m.at; const n = Math.round(o.card ? Math.min(34, 10 + W / 26) : Math.min(70, 18 + W / 16)); if (first || P.length !== n) P = Array.from({ length: n }, () => born(true));
          S = Array.from({ length: 8 }, (_, k) => dot(rad(k) * 3.4, q, g => { g.globalAlpha = .22; g.fillStyle = "#FFB93A"; disc(g, rad(k) * 3.4); g.globalAlpha = 1; g.fillStyle = "#FFE7A6"; disc(g, rad(k)); })); ray = null;
        },
        step(g, f) {
          // 24 rays, five degrees wide, one turn a minute; strong by the stamp and gone at arm's length
          const L = o.card ? Math.min(400, W * .8) : (W < 640 ? 760 : 1100) / 2 * .92; if (!ray) { ray = g.createRadialGradient(0, 0, 0, 0, 0, L); for (const [a, v] of [[0, .34], [.087, .34], [.435, .17], [1, 0]]) ray.addColorStop(a, `rgba(255,220,130,${v})`); }
          turn = (turn + f / 3600 * TAU) % TAU; g.save(); g.translate(spot[0], spot[1]); g.rotate(turn); g.fillStyle = ray; g.beginPath();
          for (let i = 0; i < 24; i++) { const a = i * TAU / 24; g.moveTo(0, 0); g.arc(0, 0, L, a, a + TAU / 72); } g.fill(); g.restore();
          g.globalCompositeOperation = "lighter"; g.strokeStyle = "#FFF6D8"; g.lineWidth = 1.1;
          for (const p of P) {
            p.p += .035 * f; p.y -= p.v * f; p.x += Math.sin(p.p) * .4 * f; if (p.y < -8) Object.assign(p, born(false));
            const b = Math.abs(Math.sin(p.p)), c = S[p.k]; g.globalAlpha = Math.max(0, Math.min(1, p.y / (o.card ? 34 : 60))) * (.45 + .55 * b);
            if (p.star) { const s = rad(p.k) * 5 * b; g.beginPath(); g.moveTo(p.x - s, p.y); g.lineTo(p.x + s, p.y); g.moveTo(p.x, p.y - s); g.lineTo(p.x, p.y + s); g.stroke(); }
            g.drawImage(c.pic, p.x - c.half, p.y - c.half, c.wide, c.wide);
          }
          g.globalAlpha = 1; g.globalCompositeOperation = "source-over";
        }
      };
    },

    // ---------- a name in running colours: a wide band slides behind letters the page has cut out for us ----------
    run(o) {
      let W = 0, H = 0, x = 0, cut = null, band = null, S = o; const w = () => W * S.wide;
      return {
        size(a, b, q, m) {
          if (m) S = m; W = a; H = b; cut = m?.cut || cut; const bw = Math.ceil(w() * q), t = (S.turn - 90) / 180 * Math.PI, L = Math.abs(w() * Math.cos(t)) + Math.abs(H * Math.sin(t)); band = OffscreenCanvasOr(bw, Math.ceil(H * q)); const g = band.getContext("2d"); g.scale(bw / w(), q);
          const G = g.createLinearGradient(w() / 2 - Math.cos(t) * L / 2, H / 2 - Math.sin(t) * L / 2, w() / 2 + Math.cos(t) * L / 2, H / 2 + Math.sin(t) * L / 2); for (const [p, v] of S.stops) G.addColorStop(p, v); g.fillStyle = G; g.fillRect(0, 0, w(), H);
        },
        step(g, f) { if (!cut) return; x = (x + f / 60 * W * S.speed) % w(); g.drawImage(band, x, 0, w(), H); g.drawImage(band, x - w() + .5, 0, w(), H); g.globalCompositeOperation = "destination-in"; g.drawImage(cut, 0, 0, W, H); g.globalCompositeOperation = "source-over"; }
      };
    },

    // ---------- the light that runs round its frame: painted small, then laid big and soft around the edge ----------
    glow(o) {
      const K = o.fine || 7, STOPS = [[0, "#FFE59A"], [.14, "#C9862B"], [.28, "#FFF3C4"], [.45, "#B8781F"], [.6, "#FFE08A"], [.76, "#A0651A"], [1, "#FFE59A"]];
      let W = 0, H = 0, lo = null, soft = null, a = 0, E = [0, 0, 0, 0], box = o;
      return {
        slow: 2,
        size(w, h, q, m) {
          W = w; H = h; if (m) box = m; const bw = Math.max(8, Math.round(w / K)), bh = Math.max(8, Math.round(h / K)); lo = OffscreenCanvasOr(bw, bh); soft = OffscreenCanvasOr(bw, bh);
          // the shape of the light: the frame, a little bigger, blurred. A shadow does that in every browser
          const s = soft.getContext("2d"), [l, t, r, b] = box.in, y = 4000; s.shadowColor = "#000"; s.shadowBlur = box.blur * 2 / K; s.shadowOffsetY = y; s.translate(0, -y); s.scale(bw / w, bh / h);
          s.beginPath(); s.roundRect ? s.roundRect(l, t, w - l - r, h - t - b, box.round) : s.rect(l, t, w - l - r, h - t - b); s.fill();
          E = [l + box.hide, t + box.hide, r + box.hide, b + box.hide];
        },
        step(g, f) {
          a = (a + f / 540 * TAU) % TAU; const c = lo.getContext("2d"), bw = lo.width, bh = lo.height, G = c.createConicGradient ? c.createConicGradient(a - TAU / 4, bw / 2, bh / 2) : null;
          if (G) for (const [p, v] of STOPS) G.addColorStop(p, v); c.globalCompositeOperation = "copy"; c.fillStyle = G || "#E3B04A"; c.fillRect(0, 0, bw, bh); c.globalCompositeOperation = "destination-in"; c.drawImage(soft, 0, 0);
          g.globalAlpha = .75; g.imageSmoothingQuality = "medium";
          // only the rim: the middle is behind the stage
          const [l, t, r, b] = E, kx = bw / W, ky = bh / H, lay = (x, y, w, h) => w > 0 && h > 0 && g.drawImage(lo, x * kx, y * ky, w * kx, h * ky, x, y, w, h);
          lay(0, 0, W, t); lay(0, H - b, W, b); lay(0, t, l, H - t - b); lay(W - r, t, r, H - t - b); g.globalAlpha = 1;
        }
      };
    }
  };

  function tick(now) {
    raf = 0; const all = [...HANDS.values()].filter(h => h.run && h.w); if (!all.length) { last = 0; return; }
    raf = requestAnimationFrame(tick); const dt = last ? now - last : 16.7; if (last && dt < gap) return;
    // too much for this machine right now? Then half as often for a while; everything still moves just as fast
    if (last && gap < 28) { late += dt > 27 ? 1 : 0; if (++looked === 90) { if (late > 40) gap = 28; late = looked = 0; } } else if (gap > pace && ++looked > 1200) { gap = pace; looked = 0; }
    last = now; const f = Math.min(4, dt / 16.667);
    for (const h of all) {
      h.owed += f; if (++h.n % (h.k.slow || 1)) continue; if (h.once) h.run = false; const g = h.g; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, h.c.width, h.c.height); g.setTransform(h.q, 0, 0, h.q, 0, 0); h.k.step(g, h.owed); h.owed = 0;
    }
  }
  const go = () => { if (!raf) raf = requestAnimationFrame(tick); };
  const hand = m => {
    if (m.pace) { pace = gap = m.pace; return; }
    let h = HANDS.get(m.id);
    if (m.canvas) { h = { c: m.canvas, g: m.canvas.getContext("2d"), k: KIND[m.kind](m.o || {}), run: true, once: m.once, n: 0, owed: 1, w: 0 }; HANDS.set(m.id, h); }
    if (!h) return;
    if (m.size) { const [w, ht, q] = m.size; h.w = w; h.q = q; h.c.width = Math.max(1, Math.round(w * q)); h.c.height = Math.max(1, Math.round(ht * q)); h.k.size(w, ht, q, m.o); h.n = -1; h.owed ||= 1; if (h.once) h.run = true; }
    if (m.say) h.k.say?.(m.say);
    if (m.run != null) h.run = m.run;
    if (m.end) HANDS.delete(m.id); else if (h.run) go();
  };
  if (typeof document === "undefined") self.onmessage = e => hand(e.data); else self.$draw = hand;
})();
