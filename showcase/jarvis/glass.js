// The card look shared by the Sidekick's own UI (bubbles, the thinking tag, task tags, the step list): the same
// stepped corners, dark glass, teal edge, glint and Martian Mono as the drawings' cards (ink.js) and the reminders.
(() => {
  const R = window.Jarvis;
  if (!R || typeof document === 'undefined') return;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let ACC = '#67e8f9', HOT = '#f8fafc', MID = '#38bdf8', DEEP = '#0c2a3e';
  const EDGE = 'rgba(2,6,14,0.65)';
  const GLASS = 'rgba(10,14,22,0.90)', TEXT = '#f3f6fb', DIM = '#94a3b8', CORAL = '#f87171', NOTE = '#fda4af';
  const THEMES = {
    jarvis: ['#67e8f9', '#38bdf8', '#0c2a3e'],
    ultron: ['#fb7185', '#f43f5e', '#3b0f1b'],
    edith: ['#60a5fa', '#3b82f6', '#0f2547'],
  };
  const MONO = '"Martian Mono", "Jarvis Arabic", ui-monospace, monospace';
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const rgba = (h, a) => `rgba(${hex(h).join(',')},${a})`;

  // The outline, clockwise from the top-left; kept as stepped() for API compatibility while rendering
  // clean VisionQuest rounded rectangles and smooth pointer tails.
  function stepped(x, y, w, h, c = 10, tail = null) {
    const r = clamp(c, 0, Math.min(w, h) / 2);
    const pts = [[x + r, y], [x + w - r, y], [x + w, y + r], [x + w, y + h - r], [x + w - r, y + h], [x + r, y + h], [x, y + h - r], [x, y + r]];
    if (!tail) return pts;
    const b = y + h, rt = x + w;
    const SIDE = { top: [[x, y], [1, 0], [0, -1], 0], right: [[rt, y], [0, 1], [1, 0], 2], bottom: [[rt, b], [-1, 0], [0, 1], 4], left: [[x, b], [0, -1], [-1, 0], 6] }[tail.side];
    if (!SIDE) return pts;
    const [o, e, n, after] = SIDE, len = Math.abs(e[0]) ? w : h;
    const w0 = tail.w ?? 12, along = clamp(Math.abs(e[0]) ? (tail.at - o[0]) * e[0] : (tail.at - o[1]) * e[1], r + w0 / 2 + 2, len - r - w0 / 2 - 2);
    const base = [o[0] + e[0] * along, o[1] + e[1] * along];
    const to = tail.to ?? [base[0] + n[0] * 10, base[1] + n[1] * 10];
    const depth = clamp((to[0] - base[0]) * n[0] + (to[1] - base[1]) * n[1], 6, tail.max ?? 14);
    const shift = (to[0] - base[0]) * e[0] + (to[1] - base[1]) * e[1];
    const P = (a, d) => [base[0] + e[0] * a + n[0] * d, base[1] + e[1] * a + n[1] * d];
    pts.splice(after + 1, 0, P(-w0 / 2, 0), P(shift * 0.45, depth), P(w0 / 2, 0));
    return pts;
  }
  const steppedPath = (x, y, w, h, c = 10, tail = null) => {
    const p = new Path2D();
    const r = Math.max(0, Math.min(c, w / 2, h / 2)), b = y + h, rt = x + w;
    if (!tail && typeof p.roundRect === 'function') {
      p.roundRect(x, y, w, h, r);
      return p;
    }
    const edgeTail = (side, at, w0, to) => {
      const len = side === 'top' || side === 'bottom' ? w : h;
      const o = side === 'top' ? [x, y] : side === 'right' ? [rt, y] : side === 'bottom' ? [rt, b] : [x, b];
      const e = side === 'top' ? [1, 0] : side === 'right' ? [0, 1] : side === 'bottom' ? [-1, 0] : [0, -1];
      const n = side === 'top' ? [0, -1] : side === 'right' ? [1, 0] : side === 'bottom' ? [0, 1] : [-1, 0];
      const along = clamp(Math.abs(e[0]) ? (at - o[0]) * e[0] : (at - o[1]) * e[1], r + w0 / 2 + 2, len - r - w0 / 2 - 2);
      const base = [o[0] + e[0] * along, o[1] + e[1] * along];
      const dst = to ?? [base[0] + n[0] * 10, base[1] + n[1] * 10];
      const depth = clamp((dst[0] - base[0]) * n[0] + (dst[1] - base[1]) * n[1], 6, tail.max ?? 14);
      const shift = (dst[0] - base[0]) * e[0] + (dst[1] - base[1]) * e[1];
      const P = (a, d) => [base[0] + e[0] * a + n[0] * d, base[1] + e[1] * a + n[1] * d];
      p.lineTo(...P(-w0 / 2, 0)); p.lineTo(...P(shift * 0.45, depth)); p.lineTo(...P(w0 / 2, 0));
    };
    const w0 = tail?.w ?? 12;
    p.moveTo(x + r, y);
    if (tail?.side === 'top') edgeTail('top', tail.at, w0, tail.to);
    p.lineTo(rt - r, y); p.quadraticCurveTo(rt, y, rt, y + r);
    if (tail?.side === 'right') edgeTail('right', tail.at, w0, tail.to);
    p.lineTo(rt, b - r); p.quadraticCurveTo(rt, b, rt - r, b);
    if (tail?.side === 'bottom') edgeTail('bottom', tail.at, w0, tail.to);
    p.lineTo(x + r, b); p.quadraticCurveTo(x, b, x, b - r);
    if (tail?.side === 'left') edgeTail('left', tail.at, w0, tail.to);
    p.lineTo(x, y + r); p.quadraticCurveTo(x, y, x + r, y);
    p.closePath();
    return p;
  };

  // Frosted VisionQuest obsidian glass with soft depth shadow, crisp hairline edge, and subtle specular glint.
  function chrome(c, x, y, w, h, o = {}) {
    const path = o.path || steppedPath(x, y, w, h, o.corner ?? 10, o.tail), edge = o.edge || ACC;
    c.save();
    c.fillStyle = GLASS; c.shadowColor = 'rgba(0,0,0,0.48)'; c.shadowBlur = 18; c.shadowOffsetY = 6; c.fill(path);
    c.shadowColor = rgba(edge, 0.38); c.shadowBlur = 6; c.shadowOffsetY = 0; c.strokeStyle = rgba(edge, 0.55); c.lineWidth = 1.25; c.stroke(path);
    if (o.glint !== false && w > 24) {
      c.globalAlpha *= 0.28; c.shadowBlur = 0; c.strokeStyle = '#ffffff'; c.lineWidth = 1;
      c.beginPath(); c.moveTo(x + 12, y + 1); c.lineTo(x + Math.min(w - 12, Math.max(40, w * 0.65)), y + 1); c.stroke();
    }
    c.restore();
  }

  const meas = document.createElement('canvas').getContext('2d');
  const textW = (s, font) => { meas.font = font; return meas.measureText(String(s ?? '')).width; };
  // Words typing themselves in; the last couple land white. Returns the full width.
  function typed(c, str, x, y, font, color, u = 1, o = {}) {
    str = String(str ?? '');
    c.save(); c.font = R.rtlFont ? R.rtlFont(str, font) : font; c.textBaseline = o.baseline || 'middle'; c.textAlign = 'left';
    const full = c.measureText(str).width, x0 = o.anchor === 'middle' ? x - full / 2 : o.anchor === 'end' ? x - full : x;
    const n = Math.floor(str.length * clamp(u, 0, 1));
    if (n >= str.length) { c.fillStyle = color; c.fillText(str, x0, y); }
    else if (n > 0) { const head = str.slice(0, Math.max(0, n - 2)); c.fillStyle = color; c.fillText(head, x0, y); c.fillStyle = '#ffffff'; c.fillText(str.slice(head.length, n), x0 + c.measureText(head).width, y); }
    c.restore();
    return full;
  }
  // Lines of at most w px (a word wider than a line is broken); past max rows the last one ends in an ellipsis.
  function wrapRows(str, w, font, max = Infinity) {
    meas.font = font;
    const fits = (t) => meas.measureText(t).width <= w, rows = [];
    for (const para of String(str ?? '').split('\n')) {
      let row = '';
      for (let wd of para.split(/\s+/).filter(Boolean)) {
        const tr = row ? `${row} ${wd}` : wd;
        if (fits(tr)) { row = tr; continue; }
        if (row) { rows.push(row); row = ''; }
        while (!fits(wd)) { let k = wd.length - 1; while (k > 1 && !fits(wd.slice(0, k))) k--; rows.push(wd.slice(0, k)); wd = wd.slice(k); }
        row = wd;
      }
      rows.push(row);
    }
    if (rows.length > max) {
      const rest = rows.splice(max), full = `${rows[max - 1]} ${rest.join(' ')}`;
      let last = full;
      while (last && !fits(`${last}…`)) last = last.slice(0, -1);
      // End on a whole word when one is close, rather than mid-word.
      const sp = last.lastIndexOf(' ');
      if (full[last.length] !== ' ' && sp > last.length * 0.6) last = last.slice(0, sp);
      rows[max - 1] = `${last.trimEnd()}…`;
    }
    return rows;
  }
  // A hand-drawn ring: a slightly wobbly circle that overshoots where it closes, the same each time for one seed.
  const ringPts = (cx, cy, r, seed = 0) => Array.from({ length: 34 }, (_, i) => {
    const a = -2.2 + (i / 30) * Math.PI * 2, k = 1 + 0.06 * Math.sin(i * 1.7 + seed) + (i > 28 ? 0.08 : 0);
    return [cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k];
  });
  // The pen's stroke (a dark edge so it reads on white, then the colour with a soft glow), drawn up to u of its length.
  function pen(c, pts, color, w = 2.2, u = 1) {
    const n = Math.max(2, Math.ceil(pts.length * clamp(u, 0, 1)));
    if (u <= 0) return;
    const path = new Path2D(); pts.slice(0, n).forEach((q, i) => (i ? path.lineTo(q[0], q[1]) : path.moveTo(q[0], q[1])));
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = EDGE; c.lineWidth = w + 2; c.stroke(path);
    c.shadowColor = rgba(color, 0.7); c.shadowBlur = 6; c.strokeStyle = color; c.lineWidth = w; c.stroke(path);
    c.restore();
  }

  // A sleek VisionQuest button chip: solid accent when filled, dark frosted glass with hairline border otherwise.
  const CHIP_F = `600 11px ${MONO}`, INK_DARK = '#05131a';
  const mix = (a, b, k) => `rgb(${hex(a).map((v, i) => Math.round(v + (hex(b)[i] - v) * k)).join(',')})`;
  const chipW = (label) => Math.round(textW(label, CHIP_F) + 24);
  function chip(c, x, y, w, h, label, o = {}) {
    c.save();
    if (o.focus) { c.strokeStyle = HOT; c.lineWidth = 2; c.stroke(steppedPath(x - 3, y - 3, w + 6, h + 6, 10)); }
    if (o.down) c.translate(0, 1);
    c.fillStyle = 'rgba(0,0,0,0.38)'; c.fill(steppedPath(x, y + (o.down ? 1 : 2), w, h, 8));
    const face = steppedPath(x, y, w, h, 8);
    if (o.filled) {
      c.fillStyle = o.hover ? mix(ACC, '#ffffff', 0.22) : ACC; c.fill(face);
      c.strokeStyle = 'rgba(255,255,255,0.25)'; c.lineWidth = 1; c.stroke(face);
    } else {
      c.fillStyle = GLASS; c.fill(face);
      if (o.hover) { c.fillStyle = rgba(ACC, 0.14); c.fill(face); }
      c.strokeStyle = rgba(ACC, 0.65); c.lineWidth = 1.25; c.stroke(face);
    }
    c.font = CHIP_F; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = o.filled ? INK_DARK : TEXT;
    c.fillText(String(label ?? ''), x + w / 2, y + h / 2 + 0.5);
    c.restore();
  }

  function setTheme(preset) {
    const t = THEMES[preset] ?? THEMES.jarvis;
    [ACC, MID, DEEP] = t;
    R.glass.ACC = ACC; R.glass.MID = MID; R.glass.DEEP = DEEP;
  }

  R.glass = { ACC, HOT, MID, DEEP, EDGE, GLASS, TEXT, DIM, CORAL, NOTE, MONO, rgba, stepped, steppedPath, chrome, textW, typed, wrapRows, ringPts, pen, chip, chipW, CHIP_H: 23, setTheme };
})();
