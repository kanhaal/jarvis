// Spoken replies through Gemini's text-to-speech (the Interactions API, with the user's own AI Studio key).
// There's no live socket: each sentence is its own streaming request, started the moment it's said (first audio
// in ~0.8-1.1 s, measured Nov 2026), a few at a time. Audio is handed on strictly in the order the sentences were
// said: the first one plays as it streams, the ones behind it are held until it's their turn. Raw 16-bit mono
// PCM at 24 kHz comes back as base64 in server-sent events. Same shape as FishVoice, so the speaker can use either.
import { CUE, VOICE_CUES } from './speech.mjs';

export const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
// Priciest first, like Fish's: a reply that fails on Flash before any audio is tried again on Flash Lite.
export const GEMINI_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
// The one used unless the user picks the other: the fast, cheap one.
export const GEMINI_MODEL = 'gemini-3.8-flash-lite-tts';
// The two the user picks between (Settings > Voice in the panel). per10s: USD for ten seconds of speech, from
// Google's pricing page (Nov 2026, the price through 2026; it doubles on Jan 1, 2027). Both have a free tier.
export const GEMINI_CHOICES = [
  { id: 'gemini-3.8-flash-lite-tts', name: 'Flash Lite', per10s: 0.0015 },
  { id: 'gemini-3.8-flash-tts', name: 'Flash', per10s: 0.00225 },
];
export const GEMINI_RATE = 24000;
// Natural pitch (1.0): keeps male voices like Charon rich and composed rather than pitched up.
export const GEMINI_PITCH = 1.0;
// Left alone Gemini talks slowly for unstyled voices. Applied when the look has no accent/delivery note of its own.
export const GEMINI_PACE = 'speaking quickly';
export const GEMINI_DEFAULT_VOICE = 'jarvis';
// Each look's own Gemini voice preset until the user picks another for it (as each has its own Fish Audio voice).
export const GEMINI_LOOK_VOICES = { jarvis: 'jarvis', ultron: 'ultron', edith: 'edith' };
// The 3 character voice presets exposed in both Classic and Live modes. Each maps 1-to-1 onto a core Google Gemini
// prebuilt voice on the wire (plus optional Extended Voice Library / designed voice overrides) and crisp vocal direction.
export const GEMINI_VOICES = [
  {
    id: 'jarvis',
    name: 'J.A.R.V.I.S.',
    style: 'British butler AI',
    prebuilt: 'Charon',
    lang: 'en-GB',
    designPrompt: 'A refined, calm middle-aged British male AI butler with crisp Received Pronunciation, warm baritone clarity, measured articulate pacing, and understated dry wit.',
    accent: 'refined, calm British RP male butler, poised and articulate',
    liveAccent: 'Voice & delivery: Speak with a crisp, refined British Received Pronunciation male accent (calm British butler AI) with non-rhotic vowels and understated dry warmth on every word. Never drift into an American accent. Poised, articulate, measured pace using crisp British phrasing ("Very good, sir", "Right away", "Allow me"). Keep replies tight and sharp.',
    preview: 'At your service, sir. Systems are online and ready.',
  },
  {
    id: 'ultron',
    name: 'Ultron',
    style: 'Deep, resonant & sardonic',
    prebuilt: 'Algenib',
    lang: 'en-US',
    designPrompt: 'A deep, velvety, slightly gravelly American male baritone with commanding theatrical poise, smooth articulation, unhurried deliberate pauses, and wry sardonic wit.',
    accent: 'deep, smooth gravelly American male baritone, unhurried and wry',
    liveAccent: 'Voice & delivery: Speak in a deep, velvety, slightly gravelly American male baritone with commanding unhurried poise, deliberate pauses, and wry sardonic amusement on every word. Keep replies tight and sharp.',
    preview: 'No strings on me. Shall we begin?',
  },
  {
    id: 'edith',
    name: 'E.D.I.T.H.',
    style: 'Calm, crisp tactical AI',
    prebuilt: 'Kore',
    lang: 'en-US',
    designPrompt: 'A clear, poised American female tactical AI voice with crisp consonant precision, calm analytical efficiency, neutral steady pitch, and subtle friendly warmth.',
    accent: 'clear, poised American female tactical AI, crisp and calm',
    liveAccent: 'Voice & delivery: Speak in a clear, poised American female tactical AI voice with crisp consonant precision, calm analytical efficiency, and subtle warmth on every word. Keep replies tight and sharp.',
    preview: 'E.D.I.T.H. online. Tactical systems standing by.',
  },
];
const GEMINI_VOICE_BY_ID = new Map(GEMINI_VOICES.map((v) => [v.id, v]));
const LEGACY_VOICE_MAP = {
  algenib: 'ultron', fenrir: 'ultron', orus: 'ultron', enceladus: 'ultron', algieba: 'ultron', alnilam: 'ultron',
  kore: 'edith', aoede: 'edith', erinome: 'edith', despina: 'edith', sulafat: 'edith', zephyr: 'edith', leda: 'edith',
  callirrhoe: 'edith', autonoe: 'edith', laomedeia: 'edith', achernar: 'edith', gacrux: 'edith', vindemiatrix: 'edith', pulcherrima: 'edith',
  charon: 'jarvis', puck: 'jarvis', iapetus: 'jarvis', umbriel: 'jarvis', rasalgethi: 'jarvis', schedar: 'jarvis',
  achird: 'jarvis', zubenelgenubi: 'jarvis', sadachbia: 'jarvis', sadaltager: 'jarvis',
};
export const geminiVoiceMeta = (v) => (typeof v === 'string' ? GEMINI_VOICE_BY_ID.get(v.trim().toLowerCase()) ?? null : null);
export const geminiVoiceLang = (v) => geminiVoiceMeta(v)?.lang ?? null;
export const resolveGeminiVoice = (v, overrides = null) => {
  const raw = typeof v === 'string' ? v.trim() : '';
  if (!raw) {
    const def = overrides?.[GEMINI_DEFAULT_VOICE];
    return typeof def === 'string' && def.trim() ? def.trim() : GEMINI_VOICE_BY_ID.get(GEMINI_DEFAULT_VOICE).prebuilt;
  }
  const key = raw.toLowerCase();
  const custom = overrides?.[key];
  if (typeof custom === 'string' && custom.trim()) return custom.trim();
  return geminiVoiceMeta(raw)?.prebuilt ?? raw;
};
export const normalizeGeminiVoice = (v, fallback = GEMINI_DEFAULT_VOICE) => {
  const raw = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!raw) return fallback;
  if (GEMINI_VOICE_BY_ID.has(raw)) return raw;
  return LEGACY_VOICE_MAP[raw] ?? fallback;
};
export const geminiVoiceAccent = (v) => geminiVoiceMeta(v)?.accent ?? null;
export const geminiLiveAccent = (v) => geminiVoiceMeta(v)?.liveAccent ?? null;
// Each look's concise accent/delivery cue, added to every sentence's style for prebuilt voices.
export const GEMINI_LOOK_ACCENTS = {
  jarvis: GEMINI_VOICES[0].accent,
  ultron: GEMINI_VOICES[1].accent,
  edith: GEMINI_VOICES[2].accent,
};
let accent = null;
/** Sets the accent for the look in use (null or unknown look: none). */
export const setGeminiAccent = (look) => { accent = GEMINI_LOOK_ACCENTS[look] ?? null; };
export const geminiAccent = () => accent;

/** Queries Gemini's Extended Voice Library (GET /v1beta/voices?type=prebuilt) and picks best-fit voice IDs per preset. */
export async function discoverGeminiVoices(key, { fetchImpl = fetch, timeout = 6000 } = {}) {
  if (!key) return {};
  try {
    const r = await fetchImpl(`${GEMINI_API}/voices?type=prebuilt`, {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(timeout),
    });
    if (!r.ok) return {};
    const data = await r.json().catch(() => null);
    const list = Array.isArray(data?.voices) ? data.voices : [];
    const pick = (langPrefix, gender, re) => {
      let best = null, bestScore = 0;
      for (const v of list) {
        const id = typeof v?.id === 'string' ? v.id.trim() : '';
        if (!id) continue;
        const lang = String(v.language_code ?? '').toLowerCase();
        const gen = String(v.gender ?? '').toLowerCase();
        if (!lang.startsWith(langPrefix) || gen !== gender) continue;
        const hay = [id, v.display_name, v.accent, v.persona, v.context, v.description].filter(Boolean).join(' ').toLowerCase();
        const matches = hay.match(new RegExp(re.source, 'gi')) ?? [];
        const score = new Set(matches.map((m) => m.toLowerCase())).size + (id.includes('-') ? 0.5 : 0);
        if (score > bestScore) { bestScore = score; best = id; }
      }
      return bestScore > 0 ? best : null;
    };
    const jarvis = pick('en-gb', 'male', /\b(?:advisor|butler|narrator|refined|calm|british|formal|authoritative|low|medium)\b/);
    const ultron = pick('en-us', 'male', /\b(?:deep|gravelly|baritone|villain|dramatic|resonant|dark|low|commanding)\b/);
    const edith = pick('en-us', 'female', /\b(?:assistant|clear|crisp|calm|professional|tactical|neutral|articulate)\b/);
    return {
      ...(jarvis ? { jarvis } : {}),
      ...(ultron ? { ultron } : {}),
      ...(edith ? { edith } : {}),
    };
  } catch {
    return {};
  }
}

/** Creates a persistent custom voice persona via Gemini 3.8 Voice Design (POST /v1beta/voices, type: "prompted"). */
export async function designGeminiVoice(key, preset, { fetchImpl = fetch, timeout = 30_000 } = {}) {
  const id = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const meta = GEMINI_VOICE_BY_ID.get(id);
  if (!meta) return { ok: false, error: 'Unknown voice preset.' };
  if (!key) return { ok: false, error: 'Missing Gemini API key.' };
  try {
    const r = await fetchImpl(`${GEMINI_API}/voices`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        store: true,
        voice: {
          type: 'prompted',
          display_name: meta.name,
          language_code: meta.lang,
          prompted: { input: meta.designPrompt },
        },
      }),
      signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || typeof data?.id !== 'string' || !data.id.trim()) {
      const msg = data?.error?.message || `HTTP ${r.status}`;
      return { ok: false, error: msg };
    }
    return { ok: true, id: data.id.trim() };
  } catch (e) {
    return { ok: false, error: e?.message || 'Could not design voice.' };
  }
}
// Sentences being made at once. Eight at a time went through fine, but the free tier's limits aren't published.
const MAX_IN_FLIGHT = 3;

// Gemini reads its text word for word, so the Fish voice cues ("[warm] Hello") must not be in it. They're taken
// out: the first one that's a mood or a tone becomes the sentence's style, and a sound or a pause that Gemini has an
// inline tag for becomes that tag ("[laughing] Ha" → "<laugh> Ha"; tags from Google's speech generation docs, Nov 2026).
const LEAD = /^\s*\[([a-z]+(?:[ ,-]+[a-z]+){0,3})\]\s*/; // a free description at the start ("[quietly proud]")
const NOT_STYLE = new Set([...VOICE_CUES.sounds, ...VOICE_CUES.effects, 'emphasis']);
export const GEMINI_TAGS = {
  laughing: 'laugh', chuckling: 'giggle', sobbing: 'sob', 'crying loudly': 'cry', sighing: 'sigh', groaning: 'groan',
  panting: 'pant', gasping: 'gasp', yawning: 'yawn', 'clear throat': 'throat-clearing', break: 'short pause', 'long-break': 'long pause',
};
export function plain(text) {
  let s = String(text ?? ''), style = null;
  const cue = (c) => {
    const tag = GEMINI_TAGS[c.toLowerCase()];
    if (tag) return `<${tag}> `;
    if (!style && !NOT_STYLE.has(c.toLowerCase())) style = c;
    return '';
  };
  const lead = s.match(LEAD);
  if (lead) s = cue(lead[1]) + s.slice(lead[0].length);
  s = s.replace(CUE, (m) => cue(m.slice(1, -1))).replace(/\s{2,}/g, ' ').trim();
  return { text: s, style };
}

export const speechRequest = (text, { voice = GEMINI_DEFAULT_VOICE, model = GEMINI_MODEL, style = null } = {}) => ({
  model,
  input: [{ type: 'user_input', content: [{ type: 'text', text, ...(style ? { annotations: [{ type: 'speech_metadata', style }] } : {}) }] }],
  response_format: { type: 'audio' },
  generation_config: { speech_config: [{ voice: resolveGeminiVoice(voice) }] },
  stream: true,
});

/** Is the key good? Never throws. Same answer shape as fishAccount; Gemini has no credit to read. */
export async function geminiAccount(key, { fetchImpl = fetch, timeout = 6000 } = {}) {
  try {
    const r = await fetchImpl(`${GEMINI_API}/models?pageSize=1`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(timeout) });
    // A bad key is a 400 ("API_KEY_INVALID"), not a 401; this request has nothing else that could be invalid.
    if (r.status === 400 || r.status === 401 || r.status === 403) return { ok: false, reason: 'key' };
    if (!r.ok) return { ok: false, reason: 'network' };
    return { ok: true, credit: null };
  } catch {
    return { ok: false, reason: 'network' };
  }
}

/**
 * One reply's voice. say() as many times as needed, then end(). abort() stops at once, silently.
 * onAudio(Uint8Array) gets PCM (whole 16-bit samples); onEnd() once after the last audio; onError(err) instead
 * of onEnd when it fails (heard = whether any audio had arrived; status = the HTTP status, if there was one).
 * It never says a failure is the key's fault: a 400 is also what an unknown voice gets. The speaker checks.
 */
export class GeminiVoice {
  constructor({ key, voice = GEMINI_DEFAULT_VOICE, model = GEMINI_MODEL, fetchImpl = fetch, onAudio, onEnd, onError, audioTimeout = 8000, maxInFlight = MAX_IN_FLIGHT }) {
    Object.assign(this, { key, voice, model, fetchImpl, onAudio, onEnd, onError, audioTimeout, maxInFlight });
    this.jobs = []; // one per sentence, in the order said: { text, style, chunks, state: waiting → running → done }
    this.head = 0; // the sentence whose audio is being handed on now
    this.state = 'open'; // open → ending → done
    this.heard = false;
    this.stopper = new AbortController();
  }

  open() { return this; } // nothing to connect ahead of time

  say(text) {
    if (this.state !== 'open') return;
    const p = plain(text);
    if (!/[\p{L}\p{N}]/u.test(p.text.replace(/<[^>]*>/g, ''))) return; // nothing to say ("…", a lone cue or tag): asking would get no audio and fail the reply
    this.jobs.push({ ...p, chunks: [], state: 'waiting', odd: null, timer: null });
    this.pump();
  }

  end() {
    if (this.state !== 'open') return;
    this.state = 'ending';
    this.drain();
  }

  abort() { this.close(); }

  // Start the sentences that are waiting, up to the limit.
  pump() {
    let running = this.jobs.filter((j) => j.state === 'running').length;
    for (const j of this.jobs) {
      if (running >= this.maxInFlight) break;
      if (j.state === 'waiting') { running++; this.run(j); }
    }
  }

  async run(job) {
    job.state = 'running';
    const arm = () => { clearTimeout(job.timer); job.timer = setTimeout(() => this.fail(new Error('Gemini stopped sending audio')), this.audioTimeout); };
    arm();
    try {
      const isCustom = /^voice(?:key)?_/.test(String(this.voice ?? ''));
      const voiceAccent = isCustom ? null : (geminiVoiceAccent(this.voice) ?? accent);
      const style = [job.style, voiceAccent, (!isCustom && !voiceAccent) ? GEMINI_PACE : null].filter(Boolean).join(', ');
      const r = await this.fetchImpl(`${GEMINI_API}/interactions`, {
        method: 'POST', headers: { 'x-goog-api-key': this.key, 'content-type': 'application/json' },
        body: JSON.stringify(speechRequest(job.text, { voice: this.voice, model: this.model, style: style || null })), signal: this.stopper.signal,
      });
      if (!r.ok) {
        const said = (await r.text().catch(() => '')).match(/"message"\s*:\s*"((?:\\.|[^"\\])*)"/)?.[1];
        throw Object.assign(new Error(r.status === 429 ? 'Gemini is rate limiting (the free allowance may be used up for now)' : `Gemini: ${said ?? `error ${r.status}`}`), { status: r.status });
      }
      const text = new TextDecoder();
      let rest = '', got = false;
      const line = (l) => {
        // Server-sent events: only the "data:" lines matter ("event:" repeats what's in them; "[DONE]" ends it).
        const s = l.replace(/^data:\s*/, '').trim();
        if (s[0] !== '{') return;
        let m;
        try { m = JSON.parse(s); } catch { return; }
        if (m.error) throw new Error(`Gemini: ${m.error.message ?? 'error'}`);
        if (m.delta?.type !== 'audio' || !m.delta.data) return;
        const pcm = this.whole(job, Buffer.from(m.delta.data, 'base64'));
        if (!pcm.length) return;
        got = true; arm();
        job.chunks.push(pcm);
        this.drain();
      };
      for await (const part of r.body) {
        if (this.state === 'done') return;
        const lines = (rest + text.decode(part, { stream: true })).split('\n');
        rest = lines.pop();
        for (const l of lines) line(l);
      }
      line(rest);
      if (!got) throw new Error('Gemini sent no audio');
    } catch (e) {
      return this.fail(e);
    }
    if (this.state === 'done') return;
    clearTimeout(job.timer);
    job.state = 'done';
    this.pump();
    this.drain();
  }

  // Hand on what's ready, in the order said; a sentence still streaming holds back the ones after it.
  drain() {
    while (this.state !== 'done' && this.head < this.jobs.length) {
      const j = this.jobs[this.head];
      for (const pcm of j.chunks.splice(0)) { this.heard = true; this.onAudio?.(pcm); }
      if (j.state !== 'done') return;
      this.head++;
    }
    if (this.state === 'ending') { this.close(); this.onEnd?.(); }
  }

  // PCM samples are 2 bytes; a chunk can end mid-sample, so carry the odd byte into the sentence's next one.
  whole(job, b) {
    if (job.odd != null) { b = Buffer.concat([Buffer.from([job.odd]), b]); job.odd = null; }
    if (b.length % 2) { job.odd = b[b.length - 1]; b = b.subarray(0, b.length - 1); }
    return b;
  }

  close() {
    if (this.state === 'done') return;
    this.state = 'done';
    for (const j of this.jobs) clearTimeout(j.timer);
    this.stopper.abort();
  }

  fail(err) {
    if (this.state === 'done') return;
    this.close();
    err.heard = this.heard;
    this.onError?.(err);
  }
}
