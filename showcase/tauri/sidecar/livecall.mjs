// A Live call as Jarvis runs it: the glue between the Live brain (livebrain.mjs) and the rest of the app. A tap of the
// talk chord opens or hangs up the call (toggle), the helper's mic frames go in (pcm), her voice goes to the overlay's
// player as speech chunks, cutting in stops it at once, captions become bubbles (yours in the listening bubble, hers
// as a reply in the agent stream, the same one Classic uses), and the tool tags show as in Classic. A failure hangs up
// and shows one card offering Classic. Overlay messages (through ui):
//   {kind:'live', state, hint}  connecting | listening | thinking | closed; hint: the listening bubble's words
//   {kind:'live', heard}        what they're saying, so far
//   {kind:'live', turn:true}    she's answering: the listening bubble makes way for her reply
// The helper hears {type:'live_capture', on} (through send) to start and stop the call's mic.
import { toolLog } from './safety.mjs';
import { stripVoiceCues } from './speech.mjs';

const ERRORS = {
  key: 'Live mode needs a Gemini key. Add one on the Speaking page in Settings, or switch to Classic.',
  quota: 'Gemini Live is out of quota for now. Switch to Classic to keep talking?',
  network: "I couldn't reach Gemini Live. Check the internet, or switch to Classic.",
  dropped: 'The Live call dropped. Switch to Classic to keep talking?',
  mic: "I can't use the microphone for the Live call. Switch to Classic?",
};
const MIC_PERMISSION = {
  darwin: "macOS isn't letting me use the microphone for the Live call. Turn on Jarvis in the Privacy settings I just opened, or switch to Classic.",
  win32: "Windows isn't letting me use the microphone for the Live call. Turn on microphone access in the Privacy settings I just opened, or switch to Classic.",
  other: "I don't have permission to use the microphone for the Live call. Check your system Privacy settings, or switch to Classic.",
};
export const liveErrorText = (reason, platform = process.platform) => (reason === 'mic_permission' ? (MIC_PERMISSION[platform] ?? MIC_PERMISSION.other) : (ERRORS[reason] ?? ERRORS.dropped));
export const SWITCH_TO_CLASSIC = 'Switch to Classic';
// ponytail: how long held draw marks wait for her voice before drawing anyway (a walkthrough step waiting for a click
// gets no voice until after it). A guess: needs a calibration pass on a real call, with a real mic and speakers.
export const DRAW_HOLD_MS = 5000;
// ponytail: cutting in on her locally (story 10). Mic loudness (RMS, fraction of full scale) held this long while her
// reply plays stops it before Gemini's `interrupted` arrives. A guess: needs a real-mic calibration pass by Eric (echo
// cancellation leaves some of her own voice in; too low and she cuts herself off, too high and she talks over him).
export const CUT_IN = { rms: 0.04, holdMs: 150 };
// After a hang-up the wake word waits until her voice sent so far has had time to play, plus this long, so her goodbye
// ("Very good, Jarvis signing off") can't open a new call.
export const WAKE_SETTLE_MS = 1000;
// A hung-up call gets a memory pass only when he said at least this many characters in it.
export const MIN_LEARN_CHARS = 20;

// RMS of a base64 16 kHz s16le mono frame, as a fraction of full scale, and its length in ms.
const frameLevel = (data) => {
  const b = Buffer.from(data, 'base64'), n = b.length >> 1;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2) / 32768; sum += v * v; }
  return { rms: n ? Math.sqrt(sum / n) : 0, ms: n / 16 };
};

// Cached silent 20 ms 16 kHz s16le mono PCM frame (640 bytes), used while the echo gate holds back speaker bleed.
const ZERO_640 = Buffer.alloc(640).toString('base64');
const silenceFor = (data) => {
  const bytes = Buffer.byteLength(data, 'base64');
  return bytes === 640 ? ZERO_640 : Buffer.alloc(bytes).toString('base64');
};

/**
 * makeBrain(emit): a Live brain for one call (async: the key is looked up first). ask: the app's yes/no card.
 * toClassic: switches the voice mode to Classic. anim(name): a tool's tag, as Classic shows it. hangUpHint: how to hang
 * up, for the listening bubble (a value or a function). newTurn: each of their turns in the call starts a new request,
 * the way Classic starts one per message (per-turn Allows, freshness and the hold after send_agent). onEnd(messages,
 * why): at hang-up, what was said in the call as conversation messages (brain.mjs transcript's shape: his words, hers,
 * the tools and what they returned), for the memory pass Classic runs when a conversation ends; only when he said
 * enough (MIN_LEARN_CHARS), and never when the app quits. echoGate: when true (non-macOS without hardware AEC),
 * sends silent PCM while Jarvis is speaking unless sustained loud speech crosses cutIn.
 */
export function createLiveCall({
  makeBrain, fallbackBrain = null, ui, send, ask, toClassic, anim = () => null, hangUpHint = '', newTurn = () => {},
  log = () => {}, inkStarted = () => {}, onEnd = () => {}, onCheckpoint = null, checkpointIdleMs = 20_000, onTurn = () => {}, onPartial = () => {}, onOpen = () => {}, onClose = () => {},
  onFallback = () => {}, onConnecting = () => {}, liveVision = false, preCapture = false, fastAudio = false, bargePreRoll = false,
  holdMs = DRAW_HOLD_MS, cutIn = CUT_IN, echoGate = false, echoTailMs = 350, now = Date.now,
}) {
  let brain = null, call = 0, capturing = false, opening = false;
  let ready = false, usedFallback = false, pending = [], prePcm = [], loudFrames = []; // ready: the call is up; pending: crops; prePcm: buffered mic frames while connecting; loudFrames: barge-in onset
  const preCapOn = () => (typeof preCapture === 'function' ? !!preCapture() : !!preCapture);
  const fastAudOn = () => (typeof fastAudio === 'function' ? !!fastAudio() : !!fastAudio);
  const preRollOn = () => (typeof bargePreRoll === 'function' ? !!bargePreRoll() : !!bargePreRoll);
  let turn = null; // her reply on screen: { shown, speech }
  let request; // the request their turn started (newTurn's), for the log
  let speechId = null; // the reply audio playing now
  let playEnd = 0, wakeAfter = 0; // when her voice received so far ends playing; no wake opens a call before wakeAfter
  let cutId = null, loudMs = 0; // cutId: the reply he cut in on (its late audio is dropped); loudMs: how long he's been loud
  const speaking = () => !!speechId || now() < playEnd + echoTailMs;
  // draw in the call: its lines are said by her after the tool answers, so its overlay segments are held here (by
  // tool call id) and released when her voice after that answer starts. answered: the answer went out.
  const held = new Map(); // id → { segs: [ui message], answered, timer }
  const activeTools = new Set(); // live tool call ids currently in flight (drops orphan toolEnd)
  // The call's words, for the memory pass at hang-up (and idle mid-call checkpoints). A caption is the whole turn so
  // far; kept: how much of it is in messages already (a tool call keeps his words up to it, so his turn comes first).
  let messages = [], words = { user: { text: '', kept: 0 }, jarvis: { text: '', kept: 0 } };
  let checkpointIdx = 0, checkpointTimer = null;
  const CHECKPOINT_CUE = /\b(remember|prefer|always|never|favorite|favourite|my browser|my folder|my project|my group|my workspace|i use|i work|call me|my name)\b/i;
  const clearCheckpoint = () => { if (checkpointTimer) { clearTimeout(checkpointTimer); checkpointTimer = null; } };
  const scheduleCheckpoint = (me) => {
    if (!onCheckpoint || !checkpointIdleMs || checkpointIdleMs <= 0) return;
    clearCheckpoint();
    const pendingSlice = messages.slice(checkpointIdx);
    const unkept = words.user.text.slice(words.user.kept).trim();
    const userTexts = [...pendingSlice.filter((m) => m.role === 'user').map((m) => String(m.content ?? '')), ...(unkept ? [unkept] : [])];
    const userChars = userTexts.reduce((n, t) => n + t.length, 0);
    const hasCue = userTexts.some((t) => CHECKPOINT_CUE.test(t));
    if (userChars < 40 && !hasCue) return;
    const wait = hasCue ? Math.min(checkpointIdleMs, 5000) : checkpointIdleMs;
    checkpointTimer = setTimeout(() => {
      checkpointTimer = null;
      if (me !== call || !brain || !brain.quiet()) return;
      keepAll();
      const slice = messages.slice(checkpointIdx);
      if (!slice.length) return;
      const chars = slice.filter((m) => m.role === 'user').reduce((n, m) => n + String(m.content ?? '').length, 0);
      if (chars < MIN_LEARN_CHARS) return;
      checkpointIdx = messages.length;
      try { Promise.resolve(onCheckpoint(slice, checkpointIdx)).catch((err) => console.error('[live] checkpoint memory', err?.message)); } catch (err) { console.error('[live] checkpoint memory', err?.message); }
    }, wait);
    checkpointTimer.unref?.();
  };
  const keep = (who) => {
    const w = words[who], t = w.text.slice(w.kept).trim();
    w.kept = w.text.length;
    if (t) messages.push(who === 'user' ? { role: 'user', content: t } : { role: 'assistant', content: [{ type: 'text', text: t }] });
  };
  const keepAll = () => { keep('user'); keep('jarvis'); };
  const turnDone = (who) => { keep(who); words[who] = { text: '', kept: 0 }; };
  const release = (id, voiced) => {
    const h = held.get(id);
    if (!h) return;
    held.delete(id); clearTimeout(h.timer);
    for (const m of h.segs) ui(voiced ? m : { ...m, e: { ...m.e, beats: m.e.beats.map((b) => ({ ...b, voiced: false })) } });
  };
  const flushDraws = () => { for (const id of [...held.keys()]) release(id, false); };
  const holdTimer = (id) => { const h = held.get(id); clearTimeout(h.timer); h.timer = setTimeout(() => release(id, false), holdMs); };

  const capture = (on) => { if (capturing !== on) { capturing = on; send({ type: 'live_capture', on }); } };
  const startTurn = () => {
    if (turn) return;
    turn = { shown: '', speech: speechId };
    ui({ kind: 'live', turn: true });
    ui({ kind: 'agent', e: { type: 'start' } });
  };
  const endTurn = () => {
    if (!turn) return;
    ui({ kind: 'agent', e: { type: 'done', speech: turn.speech ?? undefined } });
    turn = null;
  };
  const closed = () => {
    clearCheckpoint();
    flushDraws();
    const wasReady = ready;
    ready = false; pending = []; prePcm = []; loudFrames = [];
    capture(false);
    ui({ kind: 'speech', stop: true });
    endTurn();
    speechId = null;
    playEnd = 0;
    if (wasReady) { try { onClose(); } catch {} }
    ui({ kind: 'live', state: 'closed' });
  };

  function onEvent(me, e) {
    if (me !== call) return; // a call already hung up
    switch (e.type) {
      case 'turn':
        clearCheckpoint();
        stats.turns++;
        request = newTurn();
        try { onTurn(request); } catch {}
        return;
      case 'partialHeard':
        if (e.text) { clearCheckpoint(); try { onPartial(e.text); } catch {} }
        return;
      case 'state':
        if (e.state === 'closed') return; // closed() runs once, from hangUp or the error
        if (e.state !== 'connecting') {
          const firstReady = !ready;
          ready = true;
          for (const frame of prePcm.splice(0)) brain?.pushAudio(frame);
          for (const [d, m] of pending.splice(0)) brain?.pushImage(d, m);
          if (firstReady) { try { onOpen(); } catch {} }
        }
        if (e.state === 'listening') { if (speechId && !turn) speechId = null; capture(true); flushDraws(); if (turn && !speechId) endTurn(); scheduleCheckpoint(me); }
        if (e.state !== 'speaking') {
          const label = (typeof liveVision === 'function' ? liveVision() : liveVision) ? 'Watching' : 'Listening';
          ui({ kind: 'live', state: e.state, hint: e.state === 'listening' ? `Live · ${label}… ${typeof hangUpHint === 'function' ? hangUpHint() : hangUpHint}`.trim() : undefined });
        }
        return;
      case 'audio':
        clearCheckpoint();
        stats.voice++;
        if (e.id === cutId) return;
        for (const [id, h] of [...held]) if (h.answered) release(id, true);
        speechId = e.id;
        playEnd = Math.max(playEnd, now()) + (Buffer.byteLength(e.pcm ?? '', 'base64') / 2 / (e.rate || 24000)) * 1000;
        if (turn) turn.speech ??= e.id;
        ui({ kind: 'speech', id: e.id, rate: e.rate, pcm: e.pcm, ...(e.duplex ? { duplex: true } : {}), ...(fastAudOn() ? { fast: true } : {}) });
        return;
      case 'audioEnd':
        flushDraws();
        ui({ kind: 'speech', id: e.id, end: true });
        if (speechId === e.id) speechId = null;
        return;
      case 'interrupted':
        turnDone('jarvis'); // her half-said reply
        flushDraws();
        ui({ kind: 'speech', stop: true });
        speechId = null;
        playEnd = 0;
        loudFrames = [];
        endTurn();
        return;
      case 'caption': {
        const who = e.who === 'user' ? 'user' : 'jarvis';
        const text = who === 'jarvis' ? stripVoiceCues(e.text, { complete: !!e.done }) : e.text;
        words[who].text = text;
        if (e.done) turnDone(who);
        if (who === 'user') stats.heard = Math.max(stats.heard, text.length);
        if (who === 'user') {
          if (!e.done && text) { try { onPartial(text); } catch {} }
          if (!e.done && !turn) ui({ kind: 'live', heard: text });
          return;
        }
        if (!text && !e.done) return;
        startTurn();
        if (text.length > turn.shown.length && text.startsWith(turn.shown)) {
          ui({ kind: 'agent', e: { type: 'text', text: text.slice(turn.shown.length) } });
          turn.shown = text;
        }
        if (e.done) endTurn();
        return;
      }
      case 'tool':
        clearCheckpoint();
        activeTools.add(e.id);
        log('tool', toolLog({ turn: request, id: e.id, name: e.name, args: e.args }));
        keepAll();
        messages.push({ role: 'assistant', content: [{ type: 'tool_call', name: e.name, args: e.args }] });
        startTurn();
        ui({ kind: 'agent', e: { type: 'tool', id: e.id, anim: anim(e.name, e.args) } });
        return;
      case 'toolEnd':
        if (!activeTools.delete(e.id)) return;
        messages.push({ role: 'tool', content: [{ content: String(e.output ?? ''), isError: !e.ok }] });
        // Cancelled or failed: what it held never draws (a cancelled drawing is taken off the overlay).
        if (held.has(e.id)) { if (e.ok) { held.get(e.id).answered = true; holdTimer(e.id); } else { clearTimeout(held.get(e.id).timer); held.delete(e.id); } }
        ui({ kind: 'agent', e: { type: 'tool_end', id: e.id, isError: !e.ok } });
        return;
      case 'error':
        if (brain?.duplex && !ready && !usedFallback && fallbackBrain && (e.reason === 'quota' || e.reason === 'unavailable')) {
          switchToFallback(e.reason, e.message);
          return;
        }
        fail(e.reason, e.message);
    }
  }

  async function switchToFallback(reason, message) {
    usedFallback = true;
    const old = brain;
    brain = null;
    opening = true;
    activeTools.clear();
    const me = ++call;
    try { old?.stop(); } catch {}
    log('live_fallback', { from: 'duplex', reason, message: String(message ?? '').slice(0, 120) });
    try { onFallback(reason); } catch {}
    try {
      const b = await fallbackBrain((ev) => onEvent(me, ev));
      if (me !== call) { opening = false; return b.stop(); }
      brain = b;
      opening = false;
      await b.start();
    } catch (err) {
      if (me !== call) return;
      opening = false;
      fail('network', err?.message);
    }
  }

  // A call still being made: dropped before it opens (whatever it makes is stopped), and its crops with it.
  const dropOpening = () => { opening = false; call++; activeTools.clear(); pending = []; prePcm = []; loudFrames = []; capture(false); ui({ kind: 'live', state: 'closed' }); };

  // What each call heard, for the log (no words, only counts and levels): mic seconds and level, Gemini's turns,
  // how many characters it transcribed from him, and how many chunks of her voice came back.
  const newStats = () => ({ ms: 0, sq: 0, peak: 0, turns: 0, heard: 0, voice: 0 });
  let stats = newStats();
  const callStats = () => ({ micSecs: +(stats.ms / 1000).toFixed(1), micRms: +(stats.ms ? Math.sqrt(stats.sq / stats.ms) : 0).toFixed(4),
    micPeak: +stats.peak.toFixed(4), turns: stats.turns, heardChars: stats.heard, voiceChunks: stats.voice });

  function hangUp(why = 'tap') {
    if (opening) { dropOpening(); return true; }
    if (!brain) return false;
    const b = brain;
    brain = null; call++;
    activeTools.clear();
    b.stop();
    wakeAfter = Math.max(now(), playEnd) + WAKE_SETTLE_MS;
    closed();
    log('live_end', { why, ...callStats() });
    keepAll();
    const said = messages; messages = []; checkpointIdx = 0;
    // Quitting cuts a pass off at exit (maybe after forgetting a fact, before adding its replacement); a call where he
    // said under ~20 characters ("Hey", "Stop") has nothing to learn.
    const heard = said.filter((m) => m.role === 'user').reduce((n, m) => n + m.content.length, 0);
    if (why !== 'quit' && heard >= MIN_LEARN_CHARS) {
      try { Promise.resolve(onEnd(said, why)).catch((err) => console.error('[live] memory pass', err?.message)); } catch (err) { console.error('[live] memory pass', err?.message); }
    }
    return true;
  }

  async function fail(reason, message) {
    if (brain) { hangUp(reason); log('live_error', { reason, message: String(message ?? '').slice(0, 200) }); }
    const yes = await ask({ placeholder: liveErrorText(reason), choices: [SWITCH_TO_CLASSIC, 'Not now'] });
    if (yes) toClassic();
  }

  return {
    get open() { return !!brain || opening; },
    get duplex() { return !!brain?.duplex; },
    /** Whether a wake word may open a call now: none is open, and her last voice has had time to play out. */
    wakeOk() { return !brain && !opening && now() >= wakeAfter; },
    /** Opens the call, or hangs up the open one. */
    async toggle() {
      if (brain) return hangUp('tap');
      if (opening) return hangUp('tap');
      const me = ++call;
      opening = true;
      usedFallback = false;
      prePcm = [];
      ui({ kind: 'live', state: 'connecting', hint: 'Live · Connecting…' });
      try { onConnecting(); } catch {}
      if (preCapOn()) capture(true);
      let b;
      try { b = await makeBrain((e) => onEvent(me, e)); } catch (err) {
        if (me !== call) return;
        dropOpening();
        return fail('network', err?.message);
      }
      if (me !== call) return b.stop(); // hung up (a mode switch, sleep) while it was being made
      opening = false;
      brain = b;
      stats = newStats();
      messages = []; words = { user: { text: '', kept: 0 }, jarvis: { text: '', kept: 0 } }; checkpointIdx = 0; clearCheckpoint();
      log('live_start', { duplex: !!b.duplex });
      await b.start();
    },
    hangUp,
    /** A problem outside the call itself (the helper's mic): hang up and show the card. */
    fail,
    pcm(data) {
      if (!brain && !opening) return;
      if (!brain || !ready) {
        if (preCapOn()) {
          prePcm.push(data);
          if (prePcm.length > 100) prePcm.shift();
        }
        return;
      }
      const { rms, ms } = frameLevel(data);
      stats.ms += ms; stats.sq += rms * rms * ms; stats.peak = Math.max(stats.peak, rms);
      if (echoGate && speaking()) {
        if (rms >= cutIn.rms) {
          loudMs += ms;
          if (loudMs >= cutIn.holdMs) {
            // Sustained barge-in over the speakers: stop Jarvis, open the gate, flush onset syllables, and forward this frame.
            loudMs = 0;
            if (speechId) { cutId = speechId; speechId = null; }
            playEnd = 0;
            ui({ kind: 'speech', stop: true });
            if (preRollOn()) {
              for (const f of loudFrames.splice(0)) brain.pushAudio(f);
            } else {
              loudFrames = [];
            }
            brain.pushAudio(data);
            return;
          }
          if (preRollOn()) {
            loudFrames.push(data);
            if (loudFrames.length > 8) loudFrames.shift();
          }
        } else {
          loudMs = 0;
          loudFrames = [];
        }
        brain.pushAudio(silenceFor(data));
        return;
      }
      loudFrames = [];
      brain.pushAudio(data);
      if (!speechId) { loudMs = 0; return; }
      loudMs = rms >= cutIn.rms ? loudMs + ms : 0;
      if (loudMs < cutIn.holdMs) return;
      // He's talking over her: stop her now; Gemini's `interrupted` follows and ends the turn.
      loudMs = 0; cutId = speechId; speechId = null; playEnd = 0;
      ui({ kind: 'speech', stop: true });
    },
    pushImage(data, mimeType) { brain?.pushImage(data, mimeType); },
    pushNote(text) { brain?.pushNote?.(text); },
    cancelTools(reason) { return brain?.cancelActiveTools?.(reason) ?? 0; },
    /** A crop for the call: straight in when it is up, held until it is listening while it connects, and it opens a call when there is none. */
    async look(data, mimeType) {
      pending.push([data, mimeType]);
      if (!brain && !opening) await this.toggle();
      if (brain && ready) for (const [d, m] of pending.splice(0)) brain.pushImage(d, m);
    },
    /** draw's speak() while the call is open: the line is said by her after the tool answers ('later'). */
    say: () => (brain ? 'later' : false),
    /**
     * draw's overlay messages while the call is open: a segment is held until her voice for it (true: held). The tool
     * is told it started, so it answers and she can say the lines.
     */
    holdDraw(m) {
      if (!brain || m?.kind !== 'agent' || m.e?.type !== 'draw') return false;
      const { id, seg } = m.e;
      if (!held.has(id)) held.set(id, { segs: [], answered: false, timer: null });
      held.get(id).segs.push(m);
      holdTimer(id);
      setImmediate(() => inkStarted(id, seg)); // after draw starts waiting for it
      return true;
    },
    /** Busy: a call is open and something is going on in it (she's talking or thinking, or a tool runs). */
    busy: () => !!brain && !brain.quiet(),
    /** True when an open Live call can accept injected text notes (non-Duplex). */
    canTakeNews: () => !!brain && !brain.duplex,
    /** A background agent's news for the open call; false when there's no call to take it. */
    news(text) { if (!brain || brain.duplex) return false; brain.news(text); return true; },
  };
}

/**
 * Holding the highlight keys (⌃⌘) in Live (the voice helper's live_open): open the call right away, so she listens
 * while the circle is drawn. quiet runs first, to stop a Classic reply. An open call is left as it is (a hold never
 * hangs up). True: a call was opened.
 */
export async function openForHighlight(call, { quiet = () => {} } = {}) {
  if (call.open) { heldOpen.delete(call); return false; }
  heldOpen.add(call);
  quiet();
  await call.toggle();
  return true;
}

// The calls the latest highlight hold opened (openForHighlight), so a shortcut caught later hangs up only those.
const heldOpen = new WeakSet();

/**
 * The highlight hold was a shortcut after all (a slow ⌃⌘Q, a ⌃⌘-click; the voice helper's live_cancel): hang up the
 * call that hold opened, even while it's still connecting. A call that was already open is left alone. True: hung up.
 */
export function cancelHighlightOpen(call) {
  if (!heldOpen.has(call)) return false;
  heldOpen.delete(call);
  return call.hangUp('shortcut');
}

/**
 * A circle drawn with the highlight keys in a call (the voice helper's live_look): the circled shot goes in as a look, the
 * same as ⌃⌥A's crop, so it opens a call when there is none. prepare/read/remove: the file steps (sidekick passes
 * fitImage and node:fs); the file is the helper's temp shot and is removed either way. quiet: run before a call opens,
 * to stop a Classic reply still streaming or speaking. False: no area to look at.
 */
export async function lookAtArea(call, area, { prepare = async () => {}, read, remove = () => {}, quiet = () => {} }) {
  const file = area?.file;
  if (typeof file !== 'string' || !file) return false;
  try {
    if (!call.open) quiet(); // opening a call: stop a Classic reply first, the same as a tap of the talk chord
    await prepare(file);
    await call.look(await read(file), 'image/png');
    return true;
  } finally { remove(file); }
}
