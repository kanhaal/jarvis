// JARVIS look for the sidekick: no face and no body, the way the films show Stark's AI. A globe of LED points
// with a lit heart (the Wave Sphere study), rippled by the voice. The cursor form is a HUD reticle, and the
// moments the goo blob acts out (heart, bolt, alarm, anger, flame) become HUD read-outs here.
// Everything else (following, bubbles, tools, sizes) is the same sidekick; 10-dither.js calls into this when
// the look is 'jarvis'. Pure drawing: it only writes LED cells through the kit it's given.
(() => {
  const R = window.Jarvis;
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

  // Points spread evenly over a sphere (golden spiral). Enough to read as a globe at the default size.
  const sphere = (n) => Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * 2.39996;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    return [x, y, z, Math.atan2(z, x) * 5];
  });
  const DOTS = { default: sphere(360), small: sphere(200) };

  // HUD glyphs for the blob's moments, drawn as read-outs beside the globe: heart, bolt, alarm, anger, flame.
  const GLYPH = {
    heart: ['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'],
    bolt: ['...##', '..##.', '.##..', '#####', '..##.', '.##..', '##...'],
    excl: ['##', '##', '##', '##', '..', '##'],
    clock: ['..###..', '.#...#.', '#..#..#', '#..##.#', '#.....#', '.#...#.', '..###..'],
    anger: ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'],
    flame: ['..#...', '..##..', '.###.#', '.#####', '######', '##.###', '#...##', '.####.'],
  };

  R.jarvis = {
    // Voice level: rises while it talks or hears you, settles to a slow breath otherwise.
    level(st) {
      const t = st.t;
      if (st.mode === 'talk' && st.voice != null) return clamp(0.3 + st.voice * 0.9, 0, 1); // the real voice
      if (st.mode === 'talk') return clamp(0.45 + 0.35 * Math.abs(Math.sin(t * 11.3)) * Math.abs(Math.sin(t * 2.9 + 1)) + 0.2 * Math.sin(t * 23), 0, 1);
      if (st.mode === 'listen') return clamp(st.heard ?? 0.35 + 0.3 * Math.abs(Math.sin(t * 4.1)), 0, 1);
      if (st.mode === 'think') return 0.25;
      return 0.12 + 0.05 * Math.sin(t * 1.4);
    },

    // The globe. st: { t, mode, act, actA, open, look:[x,y], speed, sq, wide, dizzy, sleepy }
    // cx, cy are cells; rad the radius in cells. put(x, y, level) writes a cell, the brightest write wins.
    body(k, cx, cy, rad, st) {
      const { put, L, th } = k, t = st.t;
      const dots = rad < 9 ? DOTS.small : DOTS.default;
      const v = this.level(st);
      const mode = st.mode, A = st.act;
      // Spin: slow at rest, faster thinking, a quick whirl while 'hype'; dizzy wobbles it.
      const spinRate = mode === 'think' ? 1.6 : A === 'hype' ? 3 : st.sleepy > 0.5 ? 0.1 : 0.32;
      st.spin = (st.spin ?? 0) + spinRate * (st.dt ?? 0.016);
      const yaw = st.spin + st.look[0] * 0.5, pitch = -0.42 + st.look[1] * 0.25 + (st.dizzy > 0.5 ? Math.sin(t * 9) * 0.3 : 0);
      const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      // Squash from the body's bounces, and a pulse out when it hears or speaks.
      const sx = 1 + st.sq * 0.05, sy = 1 - st.sq * 0.04;
      // Upset (or a voice that's angry or shouting): a tremor.
      const shake = A === 'upset' && st.actA % 0.9 < 0.32 ? Math.sin(t * 48) * 0.6 : st.feel === 'angry' || st.feel === 'shout' ? Math.sin(t * 48) * 0.35 : 0;
      const breath = 1 + (st.sleepy > 0.5 ? 0.03 : 0.015) * Math.sin(t * 1.4);
      const wavy = mode === 'talk' || mode === 'listen' ? v : A === 'hype' ? 0.7 : 0.12;
      for (const p of dots) {
        // Ripples run over the surface: the voice raises them, a sound wave bulging the points outward.
        const band = Math.sin(p[1] * 7 - t * (mode === 'talk' ? 9 : 3)) * 0.5 + Math.sin(p[3] + t * 4) * 0.5;
        const r = rad * breath * (1 + wavy * 0.16 * band);
        let x = p[0] * cyw + p[2] * syw, z = -p[0] * syw + p[2] * cyw;
        const y = p[1] * cp - z * sp; z = p[1] * sp + z * cp;
        const px = cx + x * r * sx + shake, py = cy + y * r * sy;
        if (z < -0.15) { if (th(Math.floor(px), Math.floor(py)) < 0.5) put(px, py, 1); continue; }
        // Lit from the top left, brighter toward the viewer and on a ripple crest.
        const lam = clamp(-x * 0.45 - y * 0.6 + z * 0.66, 0, 1);
        const lv = 1 + lam * 1.6 + Math.max(0, band) * wavy * 1.4 + (z > 0.7 ? 0.4 : 0);
        put(px, py, clamp(Math.round(lv), 1, L - 1));
      }
      // The heart: a bright core that swells with the voice; it dims to a dot asleep and closes on a blink.
      const open = st.open, sleepy = st.sleepy > 0.5;
      const low = st.feel === 'sad' || st.feel === 'cry' || st.feel === 'tired'; // a sad voice: the heart shrinks
      const hr = Math.max(1, Math.round(rad * (sleepy ? 0.1 : 0.17 + v * 0.07) * (A === 'hype' ? 1.25 : low ? 0.75 : 1)));
      const hx = Math.round(cx + st.look[0] * rad * 0.18), hy = Math.round(cy + st.look[1] * rad * 0.14);
      const hh = Math.max(0, Math.round(hr * (st.wide > 0.5 ? 1.25 : Math.min(1, open))));
      for (let y = -hr - 1; y <= hr + 1; y++) for (let x = -hr - 1; x <= hr + 1; x++) {
        const d = Math.hypot(x / (hr + 0.5), y / (hh + 0.5 || 0.5));
        if (d > 1.35) continue;
        put(hx + x, hy + y, d < 0.55 ? L : d < 1 ? L - 1 : 2);
      }
      if (hh === 0) for (let x = -hr; x <= hr; x++) put(hx + x, hy, L);
      // Thinking: a short arc of light sweeping round the globe, like the HUD scanning.
      if (mode === 'think') for (let i = 0; i < 10; i++) {
        const a = t * 3.2 - i * 0.07;
        put(cx + Math.cos(a) * (rad + 2), cy + Math.sin(a) * (rad + 2) * 0.96, i < 3 ? L : i < 6 ? L - 1 : 2);
      }
    },

    // Cursor form: a HUD reticle round the body point (cx, cy), its lit heart in the middle and a tick at the
    // hotspot (hx, hy), where the arrow's tip would be. It holds still at rest (the native follower shows a still
    // picture of it while it follows); it turns while it thinks or talks.
    cursor(k, cx, cy, hx, hy, st) {
      const { put, L } = k, t = st.t, v = this.level(st), A = st.act;
      const busy = st.mode === 'think' || st.mode === 'talk' || st.mode === 'listen' || !!A;
      const spin = busy ? (st.spin = (st.spin ?? 0) + (st.mode === 'think' ? 2.4 : 0.9) * (st.dt ?? 0.016)) : (st.spin ?? 0);
      // Four ring arcs with gaps; the voice pushes them out a touch.
      const r = 4.6 + (st.mode === 'talk' || st.mode === 'listen' ? v * 1.1 : 0) + (A === 'hype' ? 0.8 * Math.abs(Math.sin(t * 6.5)) : 0);
      for (let i = 0; i < 64; i++) {
        if (((i + 4) % 16) < 3) continue;
        const a = (i / 64) * TAU + spin;
        put(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3);
      }
      // Bracket ticks at the diagonals.
      for (let q = 0; q < 4; q++) {
        const a = q * (TAU / 4) + TAU / 8 - spin * 0.3;
        for (let d = 6.4; d <= 7.4; d += 0.5) put(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 2);
      }
      // The heart: a dot that closes to a line on a blink and dims asleep; a cross while it talks.
      const sleepy = st.sleepy > 0.5;
      if (sleepy) put(cx, cy, 2);
      else if (st.open < 0.35) { put(cx - 1, cy, L - 1); put(cx, cy, L); put(cx + 1, cy, L - 1); }
      else {
        put(cx, cy, L); put(cx + 1, cy, L - 1); put(cx - 1, cy, L - 1); put(cx, cy + 1, L - 1); put(cx, cy - 1, L - 1);
        if (st.mode === 'talk' && v > 0.55) for (const [dx, dy] of [[1, 1], [-1, -1], [1, -1], [-1, 1]]) put(cx + dx, cy + dy, 2);
      }
      // Dizzy: the heart wanders; happy: a little arc of light over it.
      if (st.happy > 0.5) for (let i = -2; i <= 2; i++) put(cx + i, cy - 2 - (Math.abs(i) === 2 ? 0 : 1), 3);
      // The hotspot: a short bright tick from the tip toward the ring, so it still reads as a pointer.
      const dx = cx - hx, dy = cy - hy, n = Math.hypot(dx, dy) || 1;
      for (let i = 0; i <= 2; i++) put(hx + (dx / n) * i, hy + (dy / n) * i, i === 0 ? L : L - 1);
      // Thinking: one bright dot chasing round the ring.
      if (st.mode === 'think') { const a = t * 5; put(cx + Math.cos(a) * r, cy + Math.sin(a) * r, L); }
    },

    // The blob's moments as HUD read-outs: a bracketed panel with the glyph, a pulsing ring and a short label.
    // Returns nothing; draws with put. gx, gy: the panel's bottom-centre cell.
    readout(k, gx, gy, icon, a, dur, small) {
      const { put, L } = k;
      const rows = GLYPH[icon];
      if (!rows) return;
      const sc = small ? 1 : 2, w = rows[0].length * sc, h = rows.length * sc;
      // Brackets fly out from the glyph and settle; they close again at the end.
      const open = smooth(a / 0.22) * (1 - smooth((a - (dur - 0.2)) / 0.2));
      if (open < 0.02) return;
      const pad = Math.round(2 + 2 * open), x0 = gx - Math.ceil(w / 2) - pad, x1 = gx + Math.floor(w / 2) + pad, y0 = gy - h - pad * 2, y1 = gy;
      const arm = Math.max(1, Math.round(3 * open));
      for (const [x, y, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
        for (let i = 0; i <= arm; i++) { put(x + dx * i, y, L - 1); put(x, y + dy * i, L - 1); }
      }
      // A scan line drops through the panel as it opens.
      if (a < 0.4) { const sy = Math.round(y0 + (y1 - y0) * (a / 0.4)); for (let x = x0 + 1; x < x1; x++) put(x, sy, 2); }
      // The glyph: hot cells, flickering in like a projector for its first moment.
      if (a > 0.12) rows.forEach((row, j) => {
        for (let i = 0; i < row.length; i++) if (row[i] === '#') {
          if (a < 0.3 && ((i * 7 + j * 3 + Math.floor(a * 40)) % 3) === 0) continue;
          for (let p = 0; p < sc; p++) for (let q = 0; q < sc; q++) put(gx - Math.ceil(w / 2) + i * sc + q, y0 + pad + j * sc + p, L);
        }
      });
      // A small bar under the panel fills over the moment, like a HUD timer.
      const fill = Math.round((x1 - x0 - 2) * clamp(a / dur, 0, 1));
      for (let x = 0; x <= x1 - x0 - 2; x++) put(x0 + 1 + x, y1 + 2, x <= fill ? 2 : 1);
    },
  };

  // Ultron: sculpted angular cybernetic visage with central crest, recessed angled slit eyes, and glowing voice reactor jaw.
  R.ultron = {
    level: (st) => R.jarvis.level(st),

    body(k, cx, cy, rad, st) {
      const { put, L, th } = k, t = st.t;
      const v = this.level(st);
      const mode = st.mode, A = st.act;
      const sleepy = st.sleepy > 0.5;
      const breath = 1 + (sleepy ? 0.02 : 0.014) * Math.sin(t * 1.5);
      const shake = (A === 'upset' && st.actA % 0.9 < 0.32) || st.feel === 'angry' || st.feel === 'shout' ? Math.sin(t * 50) * 0.5 : 0;
      const r = rad * breath;
      const sx = 1 + (st.sq ?? 0) * 0.04, sy = 1 - (st.sq ?? 0) * 0.03;
      const ox = cx + shake, oy = cy;
      const rx = r * 0.88 * sx, ry = r * 1.0 * sy;
      const x0 = Math.floor(ox - rx - 1), x1 = Math.ceil(ox + rx + 1);
      const y0 = Math.floor(oy - ry - 1), y1 = Math.ceil(oy + ry + 1);
      const lookX = (st.look?.[0] ?? 0) * r * 0.12;
      const lookY = (st.look?.[1] ?? 0) * r * 0.08;

      for (let gy = y0; gy <= y1; gy++) {
        const ny = (gy - oy) / ry;
        if (ny < -1.04 || ny > 1.04) continue;
        // Sculpted helmet width: broad angular brow/temples, tapered crown, narrow machined jaw.
        const maxW = ny < -0.55
          ? 0.58 + (ny + 1.04) * 0.72
          : ny < 0.1
            ? 0.94 - Math.abs(ny + 0.18) * 0.16
            : Math.max(0.32, 0.86 - (ny - 0.1) * 0.56);
        const hw = rx * maxW;
        for (let gx = x0; gx <= x1; gx++) {
          const dx = gx - ox;
          const ax = Math.abs(dx) / Math.max(0.5, hw);
          if (ax > 1.02) continue;
          // Recessed angular eye sockets carved out below the brow ridge.
          const eyeY = -0.18 + (st.look?.[1] ?? 0) * 0.04;
          const eyeSlope = Math.abs(dx) / Math.max(1, rx) * 0.22;
          const inSocket = ny > eyeY - 0.16 + eyeSlope * 0.35 && ny < eyeY + 0.14 + eyeSlope * 0.25 && Math.abs(dx) > rx * 0.14 && Math.abs(dx) < rx * 0.72;
          if (inSocket) continue;
          // Faceted armour shading: central ridge crest, crisp cheek highlights, dark recessed seams.
          const seam = ax > 0.88;
          const crest = Math.abs(dx) < Math.max(0.9, rx * 0.11) && ny < 0.25;
          const cheek = ny > -0.05 && ny < 0.45 && ax > 0.56 && ax < 0.82;
          const browRidge = Math.abs(ny - (-0.34 + Math.abs(dx) / Math.max(1, rx) * 0.16)) < 0.09 && ax < 0.85;
          if (crest) put(gx, gy, ny < -0.1 ? L - 1 : 2);
          else if (browRidge) put(gx, gy, Math.min(L - 1, 3));
          else if (seam) put(gx, gy, th(gx, gy) < 0.65 ? 2 : 1);
          else if (cheek) put(gx, gy, 2);
          else if (ny > 0.72 && th(gx, gy) > 0.5) continue;
          else put(gx, gy, (ny < -0.4 && ax < 0.55) ? 2 : 1);
        }
      }

      // Temple horn/wing accents flaring sharply beside the brow.
      const wSpan = Math.max(1, Math.round(r * 0.2));
      for (const s of [-1, 1]) {
        for (let i = 0; i <= wSpan; i++) {
          put(Math.round(ox + s * (rx * 0.94 + i * 0.25)), Math.round(oy - ry * 0.25 - i * 0.9), i === wSpan ? L - 1 : 2);
        }
      }

      // Twin angled glowing slit eyes.
      const blink = sleepy || st.open < 0.35;
      const eyeInner = Math.max(1, Math.round(rx * 0.22));
      const eyeOuter = Math.max(eyeInner + 1, Math.round(rx * 0.66));
      for (const s of [-1, 1]) {
        for (let dx = eyeInner; dx <= eyeOuter; dx++) {
          const frac = (dx - eyeInner) / Math.max(1, eyeOuter - eyeInner);
          const ex = Math.round(ox + s * dx + lookX);
          const ey = Math.round(oy - ry * (0.14 + frac * 0.12) + lookY);
          put(ex, ey, sleepy ? 2 : L);
          if (!blink && r >= 8 && frac > 0.12 && frac < 0.92) put(ex, ey - 1, st.wide > 0.5 ? L : L - 1);
        }
      }

      // Glowing reactor jaw / mouth grill expanding with voice energy.
      const jawW = Math.max(1, Math.round(rx * (0.38 + (mode === 'talk' ? v * 0.12 : 0))));
      const jawY = Math.round(oy + ry * 0.42);
      const jawOpen = mode === 'talk' ? Math.max(1, Math.round(v * Math.max(2, r * 0.22))) : mode === 'listen' ? 1 : 0;
      for (let dx = -jawW; dx <= jawW; dx++) {
        const edge = Math.abs(dx) === jawW;
        put(Math.round(ox + dx), jawY, edge ? 2 : (mode === 'talk' || v > 0.35 ? L : L - 1));
        for (let h = 1; h <= jawOpen; h++) {
          if (Math.abs(dx) <= Math.max(0, jawW - (h === jawOpen ? 1 : 0))) {
            put(Math.round(ox + dx), jawY + h, (h === 1 && !edge) ? L : L - 1);
          }
        }
      }

      // Thinking: twin jagged counter-rotating arcs orbiting the helmet.
      if (mode === 'think') {
        const orad = r + 1.8;
        for (let side = 0; side < 2; side++) {
          for (let i = 0; i < 7; i++) {
            const a = t * 3.8 + side * Math.PI - i * 0.11;
            const jag = (i % 2 === 0 ? 0.35 : -0.2);
            put(Math.round(ox + Math.cos(a) * (orad + jag)), Math.round(oy + Math.sin(a) * (orad + jag)), i < 2 ? L : i < 5 ? L - 1 : 2);
          }
        }
      }
    },

    cursor(k, cx, cy, hx, hy, st) {
      const { put, L } = k, t = st.t, v = this.level(st);
      const busy = st.mode === 'think' || st.mode === 'talk' || st.mode === 'listen' || !!st.act;
      const spin = busy ? (st.spin = (st.spin ?? 0) + (st.mode === 'think' ? 2.6 : 0.8) * (st.dt ?? 0.016)) : (st.spin ?? 0);
      const r = 5.4 + (st.mode === 'talk' || st.mode === 'listen' ? v * 1.0 : 0);
      // Angular octagonal/diamond blade perimeter.
      for (let i = 0; i < 4; i++) {
        const a0 = i * (Math.PI / 2) + spin, a1 = (i + 1) * (Math.PI / 2) + spin;
        const steps = 10;
        for (let s = 0; s <= steps; s++) {
          if (s === 0 || s === steps) continue;
          const u = s / steps;
          const x = Math.cos(a0) * r * (1 - u) + Math.cos(a1) * r * u;
          const y = Math.sin(a0) * r * (1 - u) + Math.sin(a1) * r * u;
          put(Math.round(cx + x), Math.round(cy + y), s === 5 ? L - 1 : 3);
        }
        // Sharp corner spikes.
        for (let d = 0.8; d <= 1.8; d += 0.5) {
          put(Math.round(cx + Math.cos(a0) * (r + d)), Math.round(cy + Math.sin(a0) * (r + d)), 2);
        }
      }
      // Twin mini glowing slits inside the reticle.
      if (st.sleepy > 0.5 || st.open < 0.35) {
        for (let dx = -2; dx <= 2; dx++) put(cx + dx, cy, L - 1);
      } else {
        put(cx - 2, cy - 1, L - 1); put(cx - 1, cy, L);
        put(cx + 2, cy - 1, L - 1); put(cx + 1, cy, L);
        if (st.mode === 'talk' && v > 0.4) { put(cx - 1, cy + 2, L - 1); put(cx, cy + 2, L); put(cx + 1, cy + 2, L - 1); }
      }
      const dx = cx - hx, dy = cy - hy, n = Math.hypot(dx, dy) || 1;
      for (let i = 0; i <= 2; i++) put(Math.round(hx + (dx / n) * i), Math.round(hy + (dy / n) * i), i === 0 ? L : L - 1);
      if (st.mode === 'think') { const a = t * 5.2; put(Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r), L); }
    },

    readout: (k, gx, gy, icon, a, dur, small) => R.jarvis.readout(k, gx, gy, icon, a, dur, small),
  };

  // E.D.I.T.H.: iconic Stark tactical AR twin-lens glasses HUD with targeting irises and live lens telemetry bars.
  R.edith = {
    level: (st) => R.jarvis.level(st),

    body(k, cx, cy, rad, st) {
      const { put, L, th } = k, t = st.t;
      const v = this.level(st);
      const mode = st.mode, A = st.act;
      const sleepy = st.sleepy > 0.5;
      const breath = 1 + (sleepy ? 0.02 : 0.015) * Math.sin(t * 1.4);
      const shake = (A === 'upset' && st.actA % 0.9 < 0.32) || st.feel === 'angry' || st.feel === 'shout' ? Math.sin(t * 48) * 0.4 : 0;
      const r = rad * breath;
      const ox = cx + shake, oy = cy;
      // Frame proportions sized to stay cleanly inside span < 40 (default) and < 24 (small).
      const lensW = Math.max(2.6, r * 0.42);
      const lensH = Math.max(2.4, r * 0.38);
      const gap = Math.max(1.2, r * 0.22);
      const offX = gap * 0.5 + lensW;
      const topY = Math.round(oy - lensH);
      const botY = Math.round(oy + lensH);
      const lookX = (st.look?.[0] ?? 0) * (lensW * 0.3);
      const lookY = (st.look?.[1] ?? 0) * (lensH * 0.25);

      // Sleek top brow bar & nose bridge.
      const browStart = Math.round(ox - offX - lensW + 1), browEnd = Math.round(ox + offX + lensW - 1);
      for (let x = browStart; x <= browEnd; x++) {
        put(x, topY, Math.abs(x - ox) < gap ? L : L - 1);
      }
      if (r >= 9) {
        const b0 = Math.round(ox - gap * 0.6), b1 = Math.round(ox + gap * 0.6);
        for (let x = b0; x <= b1; x++) put(x, topY + 1, L - 1);
      }
      // Subtle angled temple arms peeking at the upper outer corners.
      const armLen = Math.max(1, Math.round(r * 0.14));
      for (const s of [-1, 1]) {
        const ax0 = Math.round(ox + s * (offX + lensW));
        for (let i = 1; i <= armLen; i++) put(ax0 + s * i, topY - (i > 1 ? 1 : 0), i === 1 ? 2 : 1);
      }

      // Twin tactical lenses: crisp frame border, dithered glass fill, tracking target iris, live equalizer bars.
      const blink = sleepy || st.open < 0.35;
      for (const s of [-1, 1]) {
        const lx = ox + s * offX;
        const x0 = Math.round(lx - lensW), x1 = Math.round(lx + lensW);
        for (let gy = topY; gy <= botY; gy++) {
          const ny = (gy - oy) / Math.max(1, lensH);
          const bevel = ny > 0.55 ? (ny - 0.55) * 0.45 : 0;
          const bx0 = Math.round(x0 + (s < 0 ? bevel * lensW * 0.6 : 0));
          const bx1 = Math.round(x1 - (s > 0 ? bevel * lensW * 0.6 : 0));
          for (let gx = bx0; gx <= bx1; gx++) {
            const onEdge = gy === topY || gy === botY || gx === bx0 || gx === bx1;
            if (onEdge) put(gx, gy, gy === topY || gx === bx0 || gx === bx1 ? L - 1 : 2);
            else if (th(gx, gy) < 0.35 || (mode === 'listen' && (gy === topY + 1 || gy === botY - 1))) put(gx, gy, 1);
          }
        }
        // Optical targeting iris inside each lens.
        const ix = Math.round(lx + lookX), iy = Math.round(oy - lensH * 0.1 + lookY);
        if (blink) {
          for (let dx = -1; dx <= 1; dx++) put(ix + dx, iy, sleepy ? 2 : L);
        } else {
          put(ix, iy, L);
          if (r >= 9) {
            put(ix - 1, iy, L - 1); put(ix + 1, iy, L - 1);
            put(ix, iy - 1, L - 1); put(ix, iy + 1, L - 1);
            if (st.wide > 0.5 || mode === 'talk') {
              put(ix - 1, iy - 1, 2); put(ix + 1, iy - 1, 2);
              put(ix - 1, iy + 1, 2); put(ix + 1, iy + 1, 2);
            }
          }
        }
        // Voice telemetry bars along the lower lens rim.
        const bars = r >= 9 ? 5 : 3;
        const step = bars === 5 ? Math.max(1, Math.floor((lensW * 1.3) / 4)) : 1;
        const startBx = Math.round(lx - ((bars - 1) * step) / 2);
        for (let b = 0; b < bars; b++) {
          const wave = Math.abs(Math.sin(t * (mode === 'talk' ? 12 : 4) + b * 1.1 + (s > 0 ? 0.6 : 0)));
          const amp = mode === 'talk' || mode === 'listen' ? v * wave : A === 'hype' ? 0.85 * wave : 0.15 * wave;
          const bh = Math.min(Math.max(1, Math.floor(lensH * 0.7)), Math.round(amp * Math.max(1.5, lensH * 0.9)));
          const bx = startBx + b * step;
          for (let h = 1; h <= bh; h++) {
            const by = botY - h;
            if (by > topY) put(bx, by, h === bh ? L : L - 1);
          }
        }
      }

      // Thinking: precision targeting scan ticks rotating around the visor HUD.
      if (mode === 'think') {
        const srX = offX + lensW + 1.5, srY = lensH + 1.8;
        for (let i = 0; i < 8; i++) {
          const a = t * 3.4 - i * 0.12;
          put(Math.round(ox + Math.cos(a) * srX), Math.round(oy + Math.sin(a) * srY), i < 2 ? L : i < 5 ? L - 1 : 2);
        }
      }
      // Subtle lower holographic reticle tick beneath the bridge to ground the glasses icon.
      if (r >= 9) {
        put(Math.round(ox), botY + 1, 2);
        put(Math.round(ox - 1), botY + 1, 1); put(Math.round(ox + 1), botY + 1, 1);
        put(Math.round(ox), botY - 1, 2);
      }
    },

    cursor(k, cx, cy, hx, hy, st) {
      const { put, L } = k, t = st.t, v = this.level(st);
      const busy = st.mode === 'think' || st.mode === 'talk' || st.mode === 'listen' || !!st.act;
      const spin = busy ? (st.spin = (st.spin ?? 0) + (st.mode === 'think' ? 2.8 : 0.9) * (st.dt ?? 0.016)) : (st.spin ?? 0);
      const r = 4.9 + (st.mode === 'talk' || st.mode === 'listen' ? v * 0.9 : 0);
      // Twin-arc optical targeting ring with crisp cardinal ticks.
      for (let i = 0; i < 48; i++) {
        if ((i % 12) < 2) continue;
        const a = (i / 48) * TAU + spin;
        put(Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r), 3);
      }
      for (let q = 0; q < 4; q++) {
        const a = q * (TAU / 4);
        for (let d = 5.6; d <= 7.2; d += 0.6) put(Math.round(cx + Math.cos(a) * d), Math.round(cy + Math.sin(a) * d), 2);
      }
      // Crisp optical iris center.
      if (st.sleepy > 0.5) put(cx, cy, 2);
      else if (st.open < 0.35) { put(cx - 1, cy, L - 1); put(cx, cy, L); put(cx + 1, cy, L - 1); }
      else {
        put(cx, cy, L);
        put(cx - 2, cy, L - 1); put(cx + 2, cy, L - 1);
        put(cx, cy - 1, L - 1); put(cx, cy + 1, L - 1);
      }
      const dx = cx - hx, dy = cy - hy, n = Math.hypot(dx, dy) || 1;
      for (let i = 0; i <= 2; i++) put(Math.round(hx + (dx / n) * i), Math.round(hy + (dy / n) * i), i === 0 ? L : L - 1);
      if (st.mode === 'think') { const a = t * 5.2; put(Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r), L); }
    },

    readout: (k, gx, gy, icon, a, dur, small) => R.jarvis.readout(k, gx, gy, icon, a, dur, small),
  };
})();
