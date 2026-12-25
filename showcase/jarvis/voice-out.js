// Plays spoken replies: 16-bit mono PCM chunks from the brain (Fish Audio), scheduled back to back so a
// reply plays without gaps or clicks. A new reply's id replaces the old one at once; "stop" fades out fast.
// level() is the live loudness, for the body to move with the voice.
(() => {
  const R = window.Jarvis;
  const LEAD = 0.12; // cushion before a reply's first chunk, so the next chunk is never late
  // Linux (WebKitGTK, #80): a chunk that comes just after the audio ran out (a stream in bursts, or an audio clock
  // running ahead over Bluetooth) restarts it behind a cushion that doubles each time, so the rest join up. Longer
  // pauses (a tool running) don't count; it eases back after a reply with none late. Elsewhere it stays LEAD.
  const ADAPT = !!window.JARVIS_LINUX, MAX_LEAD = 1, JITTER = 0.5;
  let lead = LEAD, late = false;
  let ac = null, out = null, meter = null, buf = null, id = null, endAt = 0, live = [], lv = 0, replyGain = null;
  let preset = 'jarvis', fxNodes = [];
  const PRESETS = new Set(['jarvis', 'ultron', 'edith', 'neutral']);
  const wireFx = () => {
    if (!ac || !out || !meter) return;
    try { out.disconnect?.(); } catch {}
    for (const n of fxNodes) { try { n.disconnect?.(); } catch {} }
    fxNodes = [];
    if (typeof ac.createBiquadFilter !== 'function') { out.connect(meter); return; }
    const bq = (type, freq, q, gain) => {
      const f = ac.createBiquadFilter();
      f.type = type;
      if (f.frequency) f.frequency.value = freq;
      if (q != null && f.Q) f.Q.value = q;
      if (gain != null && f.gain) f.gain.value = gain;
      fxNodes.push(f);
      return f;
    };
    const comp = (threshold, knee, ratio, attack, release) => {
      if (typeof ac.createDynamicsCompressor !== 'function') return null;
      const c = ac.createDynamicsCompressor();
      if (c.threshold) c.threshold.value = threshold;
      if (c.knee) c.knee.value = knee;
      if (c.ratio) c.ratio.value = ratio;
      if (c.attack) c.attack.value = attack;
      if (c.release) c.release.value = release;
      fxNodes.push(c);
      return c;
    };
    const chain = (...nodes) => {
      const list = nodes.filter(Boolean);
      let prev = out;
      for (const n of list) { prev.connect(n); prev = n; }
      prev.connect(meter);
    };
    if (preset === 'jarvis') {
      chain(
        bq('highpass', 75, 0.7),
        bq('peaking', 220, 1.0, 1.8),
        bq('peaking', 3100, 1.1, 2.6),
        bq('highshelf', 7500, null, 1.8),
        comp(-16, 12, 2.5, 0.008, 0.14),
      );
    } else if (preset === 'ultron') {
      const hp = bq('highpass', 50, 0.7);
      const ls = bq('lowshelf', 155, null, 3.8);
      const dip = bq('peaking', 480, 1.2, -2.0);
      const pres = bq('peaking', 2100, 1.4, 2.4);
      const c = comp(-18, 10, 3.0, 0.006, 0.18);
      out.connect(hp); hp.connect(ls); ls.connect(dip); dip.connect(pres);
      if (typeof ac.createDelay === 'function') {
        const dry = ac.createGain(), wet = ac.createGain(), merge = ac.createGain();
        const delay = ac.createDelay(0.05), bp = bq('bandpass', 1600, 1.8);
        if (dry.gain) dry.gain.value = 0.92;
        if (wet.gain) wet.gain.value = 0.18;
        if (delay.delayTime) delay.delayTime.value = 0.0075;
        fxNodes.push(dry, wet, merge, delay);
        pres.connect(dry); dry.connect(merge);
        pres.connect(delay); delay.connect(bp); bp.connect(wet); wet.connect(merge);
        if (c) { merge.connect(c); c.connect(meter); } else merge.connect(meter);
      } else {
        if (c) { pres.connect(c); c.connect(meter); } else pres.connect(meter);
      }
    } else if (preset === 'edith') {
      chain(
        bq('highpass', 110, 0.8),
        bq('peaking', 320, 1.1, -1.5),
        bq('peaking', 2800, 1.2, 2.8),
        bq('highshelf', 6800, null, 2.2),
        comp(-15, 10, 2.4, 0.005, 0.12),
      );
    } else {
      out.connect(meter);
    }
  };
  // How fast the voice talks (characters a second), learned from each whole reply: its audio length against how much
  // text it said. Drawings pace their marks to it (ink.js).
  let rate = 15, secs = 0;
  // Replies that are over: their end arrived, or they were stopped or replaced (auto-listen waits for this).
  const over = new Set();
  // The feelings in a reply (speech.mjs cueFeel): [where it starts in characters, feeling], from the brain ahead of the
  // audio. Placed in time by how much of the reply has played (pauses for tools don't count) and how fast it talks.
  const feels = new Map();
  let sched = []; // the reply's chunks: [start, duration]
  const isOver = (x) => { over.add(x); if (over.size > 20) over.delete(over.values().next().value); };

  const ctx = () => {
    if (!ac) {
      // Use the system's native output rate (e.g. 48 kHz on Windows WASAPI) to avoid 24 -> 44.1 -> 48 kHz double resampling.
      ac = new AudioContext({ latencyHint: 'interactive' });
      out = ac.createGain();
      meter = ac.createAnalyser(); meter.fftSize = 512; buf = new Float32Array(meter.fftSize);
      wireFx(); meter.connect(ac.destination);
    }
    if (ac.state !== 'running') ac.resume().catch(() => {});
    return ac;
  };

  const pcm = (b64, rate) => {
    const raw = atob(b64), n = raw.length >> 1, f = new Float32Array(n);
    for (let i = 0; i < n; i++) { let v = raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8); if (v > 32767) v -= 65536; f[i] = v / 32768; }
    const b = ac.createBuffer(1, Math.max(1, n), rate);
    b.getChannelData(0).set(f);
    return b;
  };

  const stop = () => {
    if (id) isOver(id);
    id = null; endAt = 0;
    const oldGain = replyGain; replyGain = null;
    if (!ac || !live.length) {
      if (oldGain) { try { oldGain.disconnect?.(); } catch {} }
      return;
    }
    const t = ac.currentTime, old = live; live = [];
    const target = oldGain || out;
    target.gain.cancelScheduledValues(t); target.gain.setValueAtTime(target.gain.value, t); target.gain.linearRampToValueAtTime(0, t + 0.04);
    for (const s of old) { try { s.stop(t + 0.05); } catch { /* not started */ } }
    if (oldGain) setTimeout(() => { try { oldGain.disconnect?.(); } catch {} }, 60);
  };

  const play = (m) => {
    const a = ctx();
    if (m.id !== id) { stop(); id = m.id; secs = 0; sched = []; if (!late) lead = Math.max(LEAD, lead * 0.75); late = false; }
    const b = pcm(m.pcm, m.rate || 44100), s = a.createBufferSource();
    const now = a.currentTime;
    // Each reply gets its own GainNode so a new reply arriving right after stop() never cancels the old fade-out.
    if (!replyGain) {
      replyGain = a.createGain();
      replyGain.connect(out);
      replyGain.gain.setValueAtTime(0, now);
      replyGain.gain.linearRampToValueAtTime(1, now + 0.015);
    }
    s.buffer = b; s.connect(replyGain);
    const gap = endAt ? now - endAt : 0; // > 0: what was queued has already played out
    let cushion = m.duplex ? 0.035 : m.fast ? 0.05 : LEAD;
    if (!m.duplex && !m.fast && ADAPT && gap > 0 && gap < JITTER) { late = true; lead = Math.min(MAX_LEAD, lead * 2); cushion = lead; }
    const at = Math.max(endAt, now + cushion);
    s.start(at); endAt = at + b.duration; secs += b.duration; sched.push([at, b.duration]);
    live.push(s);
    s.onended = () => { live = live.filter((x) => x !== s); };
  };

  R.voiceOut = {
    setPreset(name) {
      const next = PRESETS.has(name) ? name : 'jarvis';
      if (next === preset) return;
      preset = next;
      if (ac) wireFx();
    },
    preset: () => preset,
    handle(m) {
      if (typeof m.preset === 'string' && m.preset !== preset) this.setPreset(m.preset);
      if (m.stop) return stop();
      if ('feel' in m) {
        if (!feels.has(m.id)) { feels.set(m.id, []); if (feels.size > 8) feels.delete(feels.keys().next().value); }
        feels.get(m.id).push([m.at ?? 0, m.feel]);
        return;
      }
      if (m.end) { // the last chunk is already scheduled
        isOver(m.id);
        if (m.id === id && m.chars > 20 && secs > 1) rate = Math.min(30, Math.max(8, rate * 0.6 + (m.chars / secs) * 0.4));
        return;
      }
      if (m.pcm) play(m);
    },
    playing: () => !!ac && ac.state === 'running' && live.length > 0 && ac.currentTime < endAt + 0.05,
    cps: () => rate,
    // The feeling in what's being said right now (null: none, or nothing playing).
    feel() {
      const list = feels.get(id);
      if (!list || !this.playing()) return null;
      const t = ac.currentTime;
      let played = 0;
      for (const [s, d] of sched) { if (t <= s) break; played += Math.min(d, t - s); }
      const at = played * rate;
      let f = null;
      for (const [c, x] of list) { if (c > at) break; f = x; }
      return f;
    },
    lead: () => lead,
    // That reply has nothing left to play: its end arrived (or it was stopped), and nothing is still sounding.
    finished(rid) { return !this.playing() && !(ac && ac.state === 'suspended' && live.length > 0) && (!rid || over.has(rid)); },
    // Smoothed RMS, roughly 0 (quiet) to 1 (loud speech).
    level() {
      if (!this.playing()) return (lv = 0);
      meter.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const v = Math.min(1, Math.sqrt(sum / buf.length) * 4);
      return (lv += (v - lv) * (v > lv ? 0.5 : 0.15));
    },
    // The voice itself as it plays: the analyser's latest window of samples (-1..1), or null when silent. Shared
    // buffer, read it before the next call. For drawing a true waveform of what's being said (notch.js).
    samples() {
      if (!this.playing()) return null;
      meter.getFloatTimeDomainData(buf);
      return buf;
    },
    stop,
    // Make the audio context ahead of the first reply (host.js calls it when a request starts), so the first
    // chunk doesn't pay for creating it.
    warm() { try { ctx(); } catch { /* no audio */ } },
  };
})();
