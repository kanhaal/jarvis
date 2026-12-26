// Spoken replies' playback (showcase/jarvis/voice-out.js): on Linux, chunks that come just late grow the cushion
// (#80); elsewhere scheduling is unchanged. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {};
const src = fs.readFileSync(new URL('../../../jarvis/voice-out.js', import.meta.url), 'utf8');
const chunk = Buffer.alloc(4410 * 2).toString('base64'); // 0.1 s at 44.1 kHz
// A player with its own clock; starts: when each chunk was scheduled to play.
function player(linux) {
  const clock = { t: 0 }, starts = [];
  let ctxOpts = null;
  let ctx = null;
  const gains = [];
  class AudioContext {
    constructor(opts) { ctx = this; ctxOpts = opts; this.state = 'running'; this.destination = {}; }
    get currentTime() { return clock.t; }
    resume() {}
    createGain() {
      const calls = [];
      const g = {
        calls,
        gain: {
          value: 1,
          cancelScheduledValues: (t) => calls.push(['cancel', t]),
          setValueAtTime: (v, t) => calls.push(['set', v, t]),
          linearRampToValueAtTime: (v, t) => calls.push(['ramp', v, t]),
        },
        connect: noop,
      };
      gains.push(g);
      return g;
    }
    createAnalyser() { return { connect: noop, getFloatTimeDomainData: noop }; }
    createBuffer(_c, n, rate) { return { duration: n / rate, getChannelData: () => new Float32Array(n) }; }
    createBufferSource() { return { connect: noop, stop: noop, start(at) { starts.push({ at, d: this.buffer.duration }); }, set onended(fn) { this._onended = fn; } }; }
  }
  const window = { Jarvis: {}, ...(linux ? { JARVIS_LINUX: 'x11' } : {}) };
  vm.runInNewContext(src, { window, AudioContext, Float32Array, Math, Set, setTimeout: noop, atob: (s) => Buffer.from(s, 'base64').toString('latin1') });
  const out = window.Jarvis.voiceOut;
  const at = (t, id) => { clock.t = t; out.handle({ id, rate: 44100, pcm: chunk }); return starts.at(-1).at - t; };
  // Silence between chunks, from the nth one on.
  const gaps = (from) => { let g = 0; for (let i = from + 1; i < starts.length; i++) g += Math.max(0, starts[i].at - (starts[i - 1].at + starts[i - 1].d)); return g; };
  return { out, at, gaps, starts, gains, ctx: () => ctx, ctxOpts: () => ctxOpts };
}
const bursty = (p, id, t0) => { for (let i = 0; i < 40; i++) p.at(t0 + i * 0.1 + (i % 2 ? 0.25 : 0), id); };

{ // On time, back to back: no gaps, and the cushion stays small.
  const p = player(true);
  for (let i = 0; i < 10; i++) p.at(i * 0.1, 'a');
  assert.ok(p.gaps(0) < 1e-9); assert.equal(p.out.lead(), 0.12);
}
{ // Linux, in bursts (real time on average, every other chunk 0.25 s late): the cushion grows, so most of it joins up.
  const p = player(true);
  bursty(p, 'b', 0);
  assert.ok(p.gaps(0) < 0.8, `bursty stream: ${p.gaps(0).toFixed(2)} s of gaps in 4 s`); // a fixed 0.12 s cushion leaves ~7 s
  assert.ok(p.out.lead() > 0.12 && p.out.lead() <= 1);
  // A new reply's first chunk still starts on the usual cushion; a long pause (a tool running) doesn't grow it.
  const grown = p.out.lead();
  assert.ok(Math.abs(p.at(20, 'c') - 0.12) < 1e-9, 'first chunk on the usual cushion');
  assert.ok(Math.abs(p.at(23, 'c') - 0.12) < 1e-9, 'after a long pause too');
  assert.equal(p.out.lead(), grown);
  // Replies with nothing late ease it back down.
  for (const [i, id] of ['d', 'e', 'f'].entries()) p.at(30 + i * 5, id);
  assert.ok(p.out.lead() < grown);
}
{ // Elsewhere: the same bursts are scheduled exactly as before (a fixed 0.12 s cushion).
  const p = player(false);
  let end = 0;
  for (let i = 0; i < 40; i++) {
    const t = i * 0.1 + (i % 2 ? 0.25 : 0), want = Math.max(end, t + 0.12);
    assert.ok(Math.abs(p.at(t, 'b') + t - want) < 1e-9, `chunk ${i} as before`);
    end = want + 0.1;
  }
  assert.equal(p.out.lead(), 0.12);
  assert.equal(p.ctxOpts().sampleRate, undefined, 'uses native system sample rate');
}
{ // stop() followed immediately by a new reply uses a fresh GainNode and leaves the fading reply's GainNode untouched.
  const p = player(false);
  p.at(0, 'r1');
  const firstGain = p.gains.at(-1);
  p.out.handle({ id: 'r1', stop: true });
  const callsAfterStop = firstGain.calls.length;
  assert.ok(firstGain.calls.some(([k]) => k === 'ramp'), 'stop ramps down the old reply gain');
  p.at(0.01, 'r2');
  const secondGain = p.gains.at(-1);
  assert.notEqual(secondGain, firstGain, 'new reply gets its own GainNode');
  assert.equal(firstGain.calls.length, callsAfterStop, 'old fading GainNode is not cancelled or reused');
}
{ // A suspended AudioContext with live scheduled sources is not reported finished yet.
  const p = player(false);
  p.at(0, 'r3');
  p.ctx().state = 'suspended';
  assert.equal(p.out.finished('r3'), false);
}
{ // Duplex chunks use 0.035s cushion and fast chunks use 0.05s without changing default LEAD (0.12s).
  const p = player(false);
  p.out.handle({ id: 'd1', rate: 24000, pcm: chunk, duplex: true });
  assert.ok(Math.abs(p.starts.at(-1).at - 0.035) < 1e-9, `expected 0.035s duplex lead, got ${p.starts.at(-1).at}`);
  const p2 = player(false);
  p2.out.handle({ id: 'f1', rate: 24000, pcm: chunk, fast: true });
  assert.ok(Math.abs(p2.starts.at(-1).at - 0.05) < 1e-9, `expected 0.05s fast lead, got ${p2.starts.at(-1).at}`);
  assert.equal(p.out.lead(), 0.12, 'default lead remains 0.12');
}
{ // Transparent vocal EQ chains wire cleanly for jarvis, ultron, edith, and neutral presets (no compressor/comb-filter distortion).
  const created = { bq: [], comp: [], delay: [] };
  const makeNode = (kind) => ({ kind, frequency: { value: 0 }, Q: { value: 0 }, gain: { value: 0, cancelScheduledValues: noop, setValueAtTime: noop, linearRampToValueAtTime: noop }, threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, delayTime: { value: 0 }, connect: noop, disconnect: noop });
  class FxAudioContext {
    constructor() { this.state = 'running'; this.destination = {}; }
    get currentTime() { return 0; }
    resume() {}
    createGain() { return makeNode('gain'); }
    createAnalyser() { return makeNode('analyser'); }
    createBiquadFilter() { const n = makeNode('bq'); created.bq.push(n); return n; }
    createDynamicsCompressor() { const n = makeNode('comp'); created.comp.push(n); return n; }
    createDelay() { const n = makeNode('delay'); created.delay.push(n); return n; }
    createBuffer(_c, n, rate) { return { duration: n / rate, getChannelData: () => new Float32Array(n) }; }
    createBufferSource() { return { connect: noop, stop: noop, start: noop, set onended(_fn) {} }; }
  }
  const w = { Jarvis: {} };
  vm.runInNewContext(src, { window: w, AudioContext: FxAudioContext, Float32Array, Math, Set, setTimeout: noop, atob: (s) => Buffer.from(s, 'base64').toString('latin1') });
  w.Jarvis.voiceOut.warm();
  assert.equal(w.Jarvis.voiceOut.preset(), 'jarvis');
  assert.equal(created.bq.length, 3);
  assert.ok(created.bq.some((n) => n.type === 'lowshelf' && n.gain.value >= 2), 'jarvis restores deep lowshelf baritone warmth');
  assert.ok(!created.bq.some((n) => n.type === 'highshelf'), 'jarvis avoids thinning highshelf boost');
  assert.equal(created.comp.length, 0);
  assert.equal(created.delay.length, 0);
  created.bq.length = 0; created.comp.length = 0; created.delay.length = 0;
  w.Jarvis.voiceOut.handle({ id: 'u1', rate: 24000, pcm: chunk, preset: 'ultron' });
  assert.equal(w.Jarvis.voiceOut.preset(), 'ultron');
  assert.equal(created.bq.length, 3, 'ultron uses subtle 3-biquad shaping without metallic comb delay');
  assert.equal(created.delay.length, 0);
  assert.equal(created.comp.length, 0);
  created.bq.length = 0; created.comp.length = 0; created.delay.length = 0;
  w.Jarvis.voiceOut.setPreset('edith');
  assert.equal(w.Jarvis.voiceOut.preset(), 'edith');
  assert.equal(created.bq.length, 3);
  assert.equal(created.comp.length, 0);
  assert.equal(created.delay.length, 0);
  created.bq.length = 0; created.comp.length = 0; created.delay.length = 0;
  w.Jarvis.voiceOut.setPreset('neutral');
  assert.equal(created.bq.length, 0);
  assert.equal(created.comp.length, 0);
  assert.equal(created.delay.length, 0);
}
console.log('voiceout tests: passed');
