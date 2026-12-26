// Spoken replies through Gemini's text-to-speech (the Interactions API, with the user's own AI Studio key).
// There's no live socket: each sentence is its own streaming request, started the moment it's said (first audio
// in ~0.8-1.1 s, measured Nov 2026), a few at a time. Audio is handed on strictly in the order the sentences were
// said: the first one plays as it streams, the ones behind it are held until it's their turn. Raw 16-bit mono
// PCM at 24 kHz comes back as base64 in server-sent events. Same shape as FishVoice, so the speaker can use either.
import { CUE, PAREN_CUE, VOICE_CUES, normalizeCueInner } from './speech.mjs';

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
    style: 'Deep British butler AI',
    prebuilt: 'Charon',
    lang: 'en-GB',
    region: 'GB',
    accentName: 'British',
    gender: 'male',
    pitch: 'low',
    designPrompt: 'A composed British man in his mid-40s with a deep, rich, resonant baritone voice and polished modern London Received Pronunciation. Warm low chest resonance, crisp studio-clean articulation, poised unhurried butler cadence, and subtle calm intelligence with understated dry wit.',
    accent: 'deep resonant British baritone, polished RP, calm, poised, dry wit',
    delivery: 'deep resonant baritone, composed, poised, understated dry wit',
    liveAccent: 'Voice & delivery: Speak in a deep, rich, resonant British baritone with polished modern London Received Pronunciation (warm low chest resonance, non-rhotic vowels, crisp t-releases — like an unflappable British AI chief of staff). Poised, unhurried, deep and warm yet dryly understated on every word — never high-pitched, never thin, never American, never bubbly, never robotic. Natural phrasing ("Very good, sir", "Right away", "Allow me", "Might I suggest"). Keep replies tight and sharp.',
    preview: 'At your service, sir. All systems are online and calibrated.',
  },
  {
    id: 'ultron',
    name: 'Ultron',
    style: 'Deep, resonant & sardonic',
    prebuilt: 'Algenib',
    lang: 'en-US',
    region: 'US',
    accentName: 'American',
    gender: 'male',
    pitch: 'low',
    designPrompt: 'A commanding American man in his early 50s with a deep, velvety, subtly husky baritone voice and cultured educated Northeastern American diction. Deliberate, theatrical, unhurried cadence with crisp consonants, silky smooth resonance, and wry sardonic poise.',
    accent: 'smooth velvety baritone, deliberate, wryly sardonic',
    delivery: 'unhurried, theatrical poise, wryly sardonic',
    liveAccent: 'Voice & delivery: Speak in a deep, velvety, subtly husky American baritone with cultured Northeastern diction and crisp consonant precision. Unhurried theatrical cadence with deliberate micro-pauses before dry, darkly amused turns — commanding and silky, never shouting or robotic. Keep replies tight and sharp.',
    preview: 'No strings on me. Shall we begin?',
  },
  {
    id: 'edith',
    name: 'E.D.I.T.H.',
    style: 'Calm, crisp tactical AI',
    prebuilt: 'Kore',
    lang: 'en-US',
    region: 'US',
    accentName: 'American',
    gender: 'female',
    pitch: 'medium',
    designPrompt: 'A poised American woman in her early 30s with a clear, steady mid-range alto voice and neutral General American accent. Ultra-crisp articulation, smooth studio-clean tone, brisk analytical tactical assistant cadence, and subtle calm warmth.',
    accent: 'clear, crisp, calm, analytical',
    delivery: 'calm, crisp, analytical',
    liveAccent: 'Voice & delivery: Speak in a clear, steady, poised General American female alto with ultra-crisp consonant precision and clean tactical HUD clarity. Calm, brisk, analytical status-report cadence with subtle helpful warmth — never bubbly or flatly robotic. Keep replies tight and sharp.',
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
const CORE_PREBUILT = new Set(Object.keys(LEGACY_VOICE_MAP));
const isLibraryVoice = (v) => {
  const s = String(v ?? '').trim();
  if (!s || /^voice(?:key)?_/.test(s)) return false;
  const low = s.toLowerCase();
  return !GEMINI_VOICE_BY_ID.has(low) && !CORE_PREBUILT.has(low);
};
export const geminiVoiceMeta = (v) => (typeof v === 'string' ? GEMINI_VOICE_BY_ID.get(v.trim().toLowerCase()) ?? null : null);
export const geminiVoiceLang = (v) => geminiVoiceMeta(v)?.lang ?? null;
export const geminiVoiceDelivery = (v) => geminiVoiceMeta(v)?.delivery ?? null;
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
// Each look's concise accent/delivery cue, added to every sentence's style for core prebuilt voices.
export const GEMINI_LOOK_ACCENTS = {
  jarvis: GEMINI_VOICES[0].accent,
  ultron: GEMINI_VOICES[1].accent,
  edith: GEMINI_VOICES[2].accent,
};
let accent = null;
let delivery = null;
/** Sets the accent and delivery cues for the look/preset in use (null or unknown look: none). */
export const setGeminiAccent = (look) => {
  accent = GEMINI_LOOK_ACCENTS[look] ?? null;
  delivery = geminiVoiceDelivery(look);
};
export const geminiAccent = () => accent;

const DISCOVERY_SPECS = {
  jarvis: {
    query: 'type=prebuilt&language_code=en-GB&gender=male&page_size=250',
    langPrefix: 'en-gb',
    gender: 'male',
    named: {},
    strong: /\b(?:deep|baritone|resonant|rich|velvety|bass|rp|received pronunciation|southern english|london|winchester|oxford|cambridge|british|butler|concierge|advisor|narrator|assistant|professional)\b/gi,
    mild: /\b(?:refined|polished|calm|composed|articulate|formal|poised|warm|smooth|clear)\b/gi,
    penalty: /\b(?:scottish|scotland|glasgow|edinburgh|highland|welsh|wales|cardiff|irish|dublin|belfast|cockney|brixton|yorkshire|liverpool|scouse|manchester|geordie|brummie|birmingham|northern|west country|cornish|australian|elderly|senior|old|teen|child|youthful|energetic|excitable|upbeat|casual|gravelly|raspy|shouting|high|thin|light|bright|airy|tenor|squeaky)\b/gi,
    pitchBonus: { low: 4, medium: 0.5 },
  },
  ultron: {
    query: 'type=prebuilt&language_code=en-US&gender=male&pitch=low&page_size=250',
    langPrefix: 'en-us',
    gender: 'male',
    named: { neno: 8, cruz: 5, arlo: 4, riko: 3 },
    strong: /\b(?:velvety|silky|resonant|baritone|deep|smooth|husky|commanding|poised|theatrical|villain|dark|dramatic|authoritative|digital assistant|gravelly)\b/gi,
    mild: null,
    penalty: /\b(?:cheerful|upbeat|bubbly|friendly|southern|texas|country|midwest|youthful|teen|child|casual|laid-back|chill|energetic|excitable|high)\b/gi,
    pitchBonus: { low: 2 },
  },
  edith: {
    query: 'type=prebuilt&language_code=en-US&gender=female&page_size=250',
    langPrefix: 'en-us',
    gender: 'female',
    named: { tari: 8, enya: 7, zuri: 5, nyla: 4 },
    strong: /\b(?:digital assistant|tech support|assistant|tactical|professional|clear|crisp|direct|poised|calm|analytical|neutral|articulate|confident)\b/gi,
    mild: null,
    penalty: /\b(?:elderly|senior|southern|texas|country|sultry|seductive|breathy|whisper|raspy|gravelly|dramatic|child|bubbly|excited|boisterous|valley)\b/gi,
    pitchBonus: { medium: 1.5 },
  },
};

function scoreLibraryVoice(v, spec) {
  const id = typeof v?.id === 'string' ? v.id.trim() : '';
  if (!id || CORE_PREBUILT.has(id.toLowerCase())) return -Infinity;
  const lang = String(v.language_code ?? '').toLowerCase();
  const gen = String(v.gender ?? '').toLowerCase();
  if (!lang.startsWith(spec.langPrefix) || gen !== spec.gender) return -Infinity;
  const hay = [id, v.display_name, v.accent, v.persona, v.context, v.description].filter(Boolean).join(' ').toLowerCase();
  const uniqCount = (re) => (re ? new Set((hay.match(re) ?? []).map((m) => m.toLowerCase())).size : 0);
  let score = spec.named[id.toLowerCase()] ?? 0;
  score += uniqCount(spec.strong) * 2;
  score += uniqCount(spec.mild) * 1.5;
  score += spec.pitchBonus[String(v.pitch ?? '').toLowerCase()] ?? 0;
  score += 0.5; // non-core Extended Voice Library bonus
  score -= uniqCount(spec.penalty) * 4;
  return score;
}

/** Queries Gemini's Extended Voice Library (GET /v1beta/voices?type=prebuilt) with filtered parallel calls per persona. */
export async function discoverGeminiVoices(key, { fetchImpl = fetch, timeout = 8000 } = {}) {
  if (!key) return {};
  const entries = await Promise.all(Object.entries(DISCOVERY_SPECS).map(async ([preset, spec]) => {
    try {
      const r = await fetchImpl(`${GEMINI_API}/voices?${spec.query}`, {
        headers: { 'x-goog-api-key': key },
        signal: AbortSignal.timeout(timeout),
      });
      if (!r.ok) return [preset, null];
      const data = await r.json().catch(() => null);
      const list = Array.isArray(data?.voices) ? data.voices : [];
      let best = null;
      let bestScore = 0;
      for (const v of list) {
        const s = scoreLibraryVoice(v, spec);
        if (s > bestScore) { bestScore = s; best = v.id.trim(); }
      }
      return [preset, best];
    } catch {
      return [preset, null];
    }
  }));
  const out = {};
  for (const [preset, id] of entries) if (id) out[preset] = id;
  return out;
}

/** Lists existing prompted Voice Design personas stored in the project (newest match per character). */
export async function listDesignedGeminiVoices(key, { fetchImpl = fetch, timeout = 6000 } = {}) {
  if (!key) return {};
  try {
    const r = await fetchImpl(`${GEMINI_API}/voices?type=prompted&page_size=100`, {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(timeout),
    });
    if (!r.ok) return {};
    const data = await r.json().catch(() => null);
    const list = Array.isArray(data?.voices) ? data.voices : [];
    const nameMap = { 'j.a.r.v.i.s.': 'jarvis', jarvis: 'jarvis', ultron: 'ultron', 'e.d.i.t.h.': 'edith', edith: 'edith' };
    const out = {};
    for (const v of list) {
      const id = typeof v?.id === 'string' ? v.id.trim() : '';
      if (!id.startsWith('voice_')) continue;
      const preset = nameMap[String(v.display_name ?? '').trim().toLowerCase()];
      if (preset && !out[preset]) out[preset] = id;
    }
    return out;
  } catch {
    return {};
  }
}

/** Creates a persistent custom voice persona via Gemini 3.8 Voice Design (POST /v1beta/voices, type: "prompted"). */
export async function designGeminiVoice(key, preset, { fetchImpl = fetch, timeout = 30_000, tweak = '' } = {}) {
  const id = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const meta = GEMINI_VOICE_BY_ID.get(id);
  if (!meta) return { ok: false, error: 'Unknown voice preset.' };
  if (!key) return { ok: false, error: 'Missing Gemini API key.' };
  const cleanTweak = String(tweak ?? '').trim().slice(0, 300);
  const input = cleanTweak ? `${meta.designPrompt} ${cleanTweak}` : meta.designPrompt;
  try {
    const r = await fetchImpl(`${GEMINI_API}/voices`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        store: true,
        voice: {
          model: 'gemini-3.8-flash-tts',
          type: 'prompted',
          display_name: meta.name,
          language_code: meta.lang,
          region_code: meta.region,
          accent: meta.accentName,
          gender: meta.gender,
          pitch: meta.pitch,
          prompted: { input },
        },
      }),
      signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || typeof data?.id !== 'string' || !data.id.trim()) {
      const msg = data?.error?.message || `HTTP ${r.status}`;
      return { ok: false, error: msg };
    }
    return { ok: true, id: data.id.trim(), sampleAudio: data?.sample_audio?.data || null };
  } catch (e) {
    return { ok: false, error: e?.message || 'Could not design voice.' };
  }
}

/** Refines an existing voice via Gemini 3.8 Voice Remixing, falling back to fresh Voice Design on Free Tier (400/403). */
export async function remixGeminiVoice(key, preset, tweak, { baseVoice = null, fetchImpl = fetch, timeout = 30_000 } = {}) {
  const id = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  const meta = GEMINI_VOICE_BY_ID.get(id);
  if (!meta) return { ok: false, error: 'Unknown voice preset.' };
  if (!key) return { ok: false, error: 'Missing Gemini API key.' };
  const cleanTweak = String(tweak ?? '').trim().slice(0, 300);
  if (!cleanTweak) return { ok: false, error: 'Enter a refinement instruction first.' };
  const base = typeof baseVoice === 'string' ? baseVoice.trim() : '';
  if (!base) {
    const fallback = await designGeminiVoice(key, preset, { fetchImpl, timeout, tweak: cleanTweak });
    return { ...fallback, remixed: false };
  }
  try {
    const r = await fetchImpl(`${GEMINI_API}/voices`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        store: true,
        voice: {
          model: 'gemini-3.8-flash-tts',
          type: 'prompted',
          display_name: meta.name,
          language_code: meta.lang,
          region_code: meta.region,
          accent: meta.accentName,
          gender: meta.gender,
          pitch: meta.pitch,
          prompted: { base_voice: base, input: cleanTweak },
        },
      }),
      signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok && typeof data?.id === 'string' && data.id.trim()) {
      return { ok: true, id: data.id.trim(), remixed: true, sampleAudio: data?.sample_audio?.data || null };
    }
    if (r.status === 400 || r.status === 403) {
      const fallback = await designGeminiVoice(key, preset, { fetchImpl, timeout, tweak: cleanTweak });
      return { ...fallback, remixed: false };
    }
    return { ok: false, error: data?.error?.message || `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: e?.message || 'Could not remix voice.' };
  }
}
// Sentences being made at once. Eight at a time went through fine, but the free tier's limits aren't published.
const MAX_IN_FLIGHT = 3;

// Gemini reads its text word for word, so voice cues ("[warm] Hello" or "(warm) Hello") must not be in it. They're taken
// out: the first one that's a mood or a tone becomes the sentence's style, and a sound or a pause that Gemini has an
// inline tag for becomes that tag ("[laughing] Ha" → "<laugh> Ha"; tags from Google's speech generation docs, Nov 2026).
const SENTENCE_CUE = /(^|[.!?…:\n]["'”’)\]]*)\s*(?:(<[^>]+>\s*))?\[([a-z]+(?:[ ,-]+[a-z]+){0,3})\]\s*/g; // a free description at a sentence start ("[quietly proud]")
const SENTENCE_PAREN_CUE = /(^|[.!?…:\n]["'”’)\]]*)\s*(?:(<[^>]+>\s*))?\(([^)\n]{1,40})\)\s*/g;
const NOT_STYLE = new Set([...VOICE_CUES.sounds, ...VOICE_CUES.effects, 'emphasis']);
const IS_PAREN_ANY = new RegExp(`^${PAREN_CUE.source}$`, 'i');
const IS_PAREN_SOUND = new RegExp(`^\\((?:${[...VOICE_CUES.tones, ...VOICE_CUES.sounds, ...VOICE_CUES.effects, 'chuckles', 'laughs', 'sighs', 'clears throat', 'pauses'].map((x) => x.replace(/[-]/g, '\\-')).join('|')})\\)$`, 'i');
export const GEMINI_TAGS = {
  laughing: 'laugh', chuckling: 'chuckle', sobbing: 'sob', 'crying loudly': 'cry', sighing: 'sigh', groaning: 'groan',
  panting: 'pant', gasping: 'gasp', yawning: 'yawn', 'clear throat': 'throat-clearing', break: 'short pause', 'long-break': 'long pause',
};
export function plain(text) {
  let s = String(text ?? ''), style = null;
  const cue = (c) => {
    const norm = normalizeCueInner(c);
    const tag = GEMINI_TAGS[norm];
    if (tag) return `<${tag}> `;
    if (!style && !NOT_STYLE.has(norm)) style = norm;
    return '';
  };
  for (let pass = 0; pass < 3; pass++) {
    const prev = s;
    s = s.replace(SENTENCE_CUE, (_m, pre, tag = '', inner) => `${pre ? `${pre} ` : ''}${tag}${cue(inner)}`);
    s = s.replace(SENTENCE_PAREN_CUE, (m, pre, tag = '', inner) => (IS_PAREN_ANY.test(`(${inner})`) ? `${pre ? `${pre} ` : ''}${tag}${cue(inner)}` : m));
    if (s === prev) break;
  }
  s = s.replace(CUE, (m) => cue(m.slice(1, -1)));
  s = s.replace(PAREN_CUE, (m) => (IS_PAREN_SOUND.test(m) ? cue(m.slice(1, -1)) : m));
  s = s.replace(/\s{2,}/g, ' ').trim();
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
      const isLib = isLibraryVoice(this.voice);
      let style = '';
      if (isCustom) {
        style = job.style || '';
      } else if (isLib) {
        // Extended Voice Library IDs already lock gender/accent/timbre: send pure delivery cues only.
        style = [job.style, delivery].filter(Boolean).join(', ');
      } else {
        const voiceAccent = geminiVoiceAccent(this.voice) ?? accent;
        style = [job.style, voiceAccent, !voiceAccent ? GEMINI_PACE : null].filter(Boolean).join(', ');
      }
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
