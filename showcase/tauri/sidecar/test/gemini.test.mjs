import assert from 'node:assert/strict';
import { GeminiVoice, geminiAccount, plain, speechRequest, GEMINI_API, GEMINI_DEFAULT_VOICE, GEMINI_LOOK_ACCENTS, GEMINI_LOOK_VOICES, GEMINI_MODEL, GEMINI_TAGS, GEMINI_VOICES, setGeminiAccent, geminiAccent, resolveGeminiVoice, normalizeGeminiVoice, geminiVoiceMeta, geminiVoiceAccent, geminiVoiceDelivery, geminiVoiceLang, geminiLiveAccent, discoverGeminiVoices, listDesignedGeminiVoices, designGeminiVoice, remixGeminiVoice } from '../gemini.mjs';
import { VOICE_CUES } from '../speech.mjs';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
// One audio event, as Gemini sends it (checked against the live API).
const audio = (bytes) => `event: step.delta\ndata: ${JSON.stringify({ index: 0, delta: { mime_type: 'audio/l16', data: b64(bytes), channels: 1, sample_rate: 24000, type: 'audio' }, event_type: 'step.delta' })}\n\n`;
const DONE = 'event: done\ndata: [DONE]\n\n';

// A streamed response body the test feeds by hand.
class Body {
  constructor() { this.parts = []; this.over = false; this.wake = null; }
  push(s) { this.parts.push(Buffer.from(s)); this.wake?.(); }
  close() { this.over = true; this.wake?.(); }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.parts.length) yield this.parts.shift();
      if (this.over) return;
      await new Promise((r) => { this.wake = r; });
    }
  }
}
// A fake fetch: every call gets its own Body (or the response `answer` gives), and is kept for the test to read.
const run = (opts = {}, answer = null) => {
  const got = { audio: [], ended: 0, errors: [] }, calls = [];
  const fetchImpl = async (url, init) => {
    const call = { url, init, sent: JSON.parse(init.body), body: new Body() };
    calls.push(call);
    return answer?.(call) ?? { ok: true, status: 200, body: call.body };
  };
  const v = new GeminiVoice({ key: 'AIza-test', voice: 'Puck', fetchImpl, onAudio: (a) => got.audio.push([...a]), onEnd: () => got.ended++, onError: (e) => got.errors.push(e), ...opts });
  return { v, got, calls };
};

// The voices: ONLY 3 character presets, default is jarvis, each with full wire + direction metadata.
assert.equal(GEMINI_VOICES.length, 3);
assert.deepEqual(GEMINI_VOICES.map((x) => x.id), ['jarvis', 'ultron', 'edith']);
assert.equal(GEMINI_DEFAULT_VOICE, 'jarvis');
assert.ok(GEMINI_VOICES.every((x) => x.id && x.name && x.style && x.prebuilt && x.accent && x.delivery && x.region && x.accentName && x.gender && x.pitch && x.designPrompt && x.liveAccent && x.preview));
assert.equal(geminiVoiceMeta('JARVIS')?.prebuilt, 'Charon');
assert.equal(geminiVoiceMeta('nope'), null);
assert.equal(resolveGeminiVoice('jarvis'), 'Charon');
assert.equal(resolveGeminiVoice('ultron'), 'Algenib');
assert.equal(resolveGeminiVoice('edith'), 'Kore');
assert.equal(resolveGeminiVoice('Puck'), 'Puck', 'raw wire names pass through unchanged');
assert.equal(resolveGeminiVoice(''), 'Charon');
assert.equal(resolveGeminiVoice(null), 'Charon');
assert.equal(normalizeGeminiVoice('jarvis'), 'jarvis');
assert.equal(normalizeGeminiVoice('ultron'), 'ultron');
assert.equal(normalizeGeminiVoice('edith'), 'edith');
assert.equal(normalizeGeminiVoice('Charon'), 'jarvis');
assert.equal(normalizeGeminiVoice('Algenib'), 'ultron');
assert.equal(normalizeGeminiVoice('Fenrir'), 'ultron');
assert.equal(normalizeGeminiVoice('Kore'), 'edith');
assert.equal(normalizeGeminiVoice('Aoede'), 'edith');
assert.equal(normalizeGeminiVoice('Zephyr'), 'edith');
assert.equal(normalizeGeminiVoice('Sulafat'), 'edith');
assert.equal(normalizeGeminiVoice('UnknownVoice', 'ultron'), 'ultron');
assert.equal(geminiVoiceAccent('ultron'), GEMINI_VOICES[1].accent);
assert.equal(geminiVoiceDelivery('jarvis'), GEMINI_VOICES[0].delivery);
assert.equal(geminiLiveAccent('edith'), GEMINI_VOICES[2].liveAccent);

// Fish voice cues never reach Gemini (it would read them out); the first mood becomes the style.
assert.deepEqual(plain('[warm] Hello there.'), { text: 'Hello there.', style: 'warm' });
assert.deepEqual(plain('[quietly proud] Done.'), { text: 'Done.', style: 'quietly proud' });
assert.deepEqual(plain('[chuckling] Ha, [emphasis] yes.'), { text: '<chuckle> Ha, yes.', style: null }, 'a sound is a Gemini tag, not a style');
assert.deepEqual(plain('[break] [excited] It worked!'), { text: '<short pause> It worked!', style: 'excited' });
assert.deepEqual(plain('[warm] Long day. [sighing] Right.'), { text: 'Long day. <sigh> Right.', style: 'warm' }, 'a sound mid-reply keeps its place');
assert.deepEqual(plain('[audience laughing] Ta-da.'), { text: 'Ta-da.', style: null }, 'a sound Gemini has no tag for is dropped');
for (const c of Object.keys(GEMINI_TAGS)) assert.ok([...VOICE_CUES.sounds, ...VOICE_CUES.effects].includes(c), `${c} is a Fish cue`);
assert.deepEqual(plain('Dear [Landlord Name], hello.'), { text: 'Dear [Landlord Name], hello.', style: null }, "a draft's brackets stay");
assert.deepEqual(plain('[warm]'), { text: '', style: 'warm' });
// Parenthesized delivery/mood cues like (warm) are also extracted & stripped so Gemini TTS never speaks them aloud.
assert.deepEqual(plain('(warm) At your service, sir.'), { text: 'At your service, sir.', style: 'warm' });
assert.deepEqual(plain('(warmly) Good evening, sir.'), { text: 'Good evening, sir.', style: 'warm' });
assert.deepEqual(plain('(chuckling) Quite right, sir.'), { text: '<chuckle> Quite right, sir.', style: null });
assert.deepEqual(plain('(break) (warm) Right away, sir.'), { text: '<short pause> Right away, sir.', style: 'warm' });
assert.deepEqual(plain('Done, sir. (warm) Anything else?'), { text: 'Done, sir. Anything else?', style: 'warm' });
assert.deepEqual(plain('Done, sir. [quietly proud] All green.'), { text: 'Done, sir. All green.', style: 'quietly proud' });
assert.deepEqual(plain('(warm)'), { text: '', style: 'warm' });
assert.deepEqual(plain('Check section 2 (see page 5).'), { text: 'Check section 2 (see page 5).', style: null }, 'ordinary parenthetical prose stays');

// The request: the documented shape, preset resolution, raw pass-through, and no style note when there's no cue.
assert.deepEqual(speechRequest('Hi.', { voice: 'Kore', style: 'warm' }), {
  model: GEMINI_MODEL,
  input: [{ type: 'user_input', content: [{ type: 'text', text: 'Hi.', annotations: [{ type: 'speech_metadata', style: 'warm' }] }] }],
  response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice: 'Kore' }] }, stream: true,
});
assert.equal(speechRequest('Hi.', { voice: 'jarvis' }).generation_config.speech_config[0].voice, 'Charon');
assert.equal(speechRequest('Hi.', { voice: 'ultron' }).generation_config.speech_config[0].voice, 'Algenib');
assert.equal(speechRequest('Hi.', { voice: 'edith' }).generation_config.speech_config[0].voice, 'Kore');
assert.equal('annotations' in speechRequest('Hi.').input[0].content[0], false);

{ // Each sentence is its own request, started at once; audio comes out in the order said, whatever arrives first.
  const { v, got, calls } = run();
  assert.equal(v.open(), v);
  v.say('[warm] One.'); v.say('Two.');
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, `${GEMINI_API}/interactions`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'AIza-test');
  assert.equal(calls[0].sent.input[0].content[0].text, 'One.');
  assert.equal(calls[0].sent.input[0].content[0].annotations[0].style, 'warm, speaking quickly');
  assert.equal(calls[0].sent.generation_config.speech_config[0].voice, 'Puck');
  assert.equal(calls[1].sent.input[0].content[0].text, 'Two.');
  assert.equal(calls[1].sent.input[0].content[0].annotations[0].style, 'speaking quickly', 'no mood: the pace alone');
  calls[1].body.push(audio([7, 8])); await tick();
  assert.deepEqual(got.audio, [], 'the second sentence waits for the first');
  calls[0].body.push('event: step.start\ndata: {"index":0,"step":{"type":"model_output"},"event_type":"step.start"}\n\n' + audio([1, 2])); await tick();
  assert.deepEqual(got.audio, [[1, 2]], 'the first one plays as it streams');
  calls[0].body.push(audio([3, 4]) + DONE); calls[0].body.close(); await tick();
  assert.deepEqual(got.audio, [[1, 2], [3, 4], [7, 8]]);
  v.end(); await tick();
  assert.equal(got.ended, 0, 'not over until the last sentence is');
  calls[1].body.push(audio([9, 10])); calls[1].body.close(); await tick();
  assert.deepEqual(got.audio, [[1, 2], [3, 4], [7, 8], [9, 10]]);
  assert.equal(got.ended, 1); assert.equal(got.errors.length, 0);
  v.say('Late.'); v.end(); await tick();
  assert.equal(calls.length, 2); assert.equal(got.ended, 1);
}
{ // An event split across network chunks, and samples split across events (odd lengths).
  const { v, got, calls } = run();
  v.say('Hi.'); await tick();
  const all = audio([1, 2, 3]) + audio([4, 5, 6]);
  calls[0].body.push(all.slice(0, 40)); await tick();
  assert.deepEqual(got.audio, []);
  calls[0].body.push(all.slice(40)); calls[0].body.close(); v.end(); await tick();
  assert.deepEqual(got.audio, [[1, 2], [3, 4, 5, 6]]);
  assert.equal(got.ended, 1);
}
{ // Only a few at once: the rest start as the earlier ones finish.
  const { v, got, calls } = run({ maxInFlight: 2 });
  for (const s of ['A.', 'B.', 'C.']) v.say(s);
  v.end(); await tick();
  assert.equal(calls.length, 2);
  calls[1].body.push(audio([3, 3])); calls[1].body.close(); await tick();
  assert.equal(calls.length, 3, 'a finished one frees a place, even out of turn');
  calls[0].body.push(audio([1, 1])); calls[0].body.close();
  calls[2].body.push(audio([5, 5])); calls[2].body.close(); await tick();
  assert.deepEqual(got.audio, [[1, 1], [3, 3], [5, 5]]);
  assert.equal(got.ended, 1);
}
{ // Nothing said (or only a cue, or only punctuation): end() reports done without asking Gemini for anything.
  const { v, got, calls } = run();
  v.say(''); v.say('[warm]'); v.say('…'); v.say('[sighing] ...'); v.end(); await tick();
  assert.equal(calls.length, 0); assert.equal(got.ended, 1);
}
{ // abort(): silent, and the requests are cancelled.
  const { v, got, calls } = run();
  v.say('Hi.'); await tick();
  calls[0].body.push(audio([1, 2])); await tick();
  v.abort();
  assert.equal(calls[0].init.signal.aborted, true);
  calls[0].body.push(audio([3, 4])); calls[0].body.close(); await tick();
  assert.deepEqual(got.audio, [[1, 2]]); assert.equal(got.ended, 0); assert.equal(got.errors.length, 0);
}
{ // Refused (an unknown voice is a 400 too, so the voice doesn't call it a key problem): the reason and the status.
  const { v, got } = run({}, () => ({ ok: false, status: 400, text: async () => 'event: error\ndata: {"error":{"message":"No matching speaker voice found for name: Nope","code":"invalid_request"},"event_type":"error"}\n\n' }));
  v.say('Hi.'); v.say('Again.'); await tick();
  assert.equal(got.errors.length, 1, 'one failure is reported once');
  assert.match(got.errors[0].message, /No matching speaker voice/);
  assert.equal(got.errors[0].status, 400); assert.equal(got.errors[0].heard, false); assert.equal(got.ended, 0);
}
{ // Too many requests.
  const { v, got } = run({}, () => ({ ok: false, status: 429, text: async () => '{}' }));
  v.say('Hi.'); await tick();
  assert.match(got.errors[0].message, /rate limiting/); assert.equal(got.errors[0].status, 429);
}
{ // An error in the middle of the stream, after some audio: heard says so.
  const { v, got, calls } = run();
  v.say('Hi.'); await tick();
  calls[0].body.push(audio([1, 2]) + 'event: error\ndata: {"error":{"message":"overloaded"},"event_type":"error"}\n\n'); await tick();
  assert.match(got.errors[0].message, /overloaded/); assert.equal(got.errors[0].heard, true);
}
{ // A reply that ends without any audio is a failure, not a silent success.
  const { v, got, calls } = run();
  v.say('Hi.'); v.end(); await tick();
  calls[0].body.push(DONE); calls[0].body.close(); await tick();
  assert.match(got.errors[0].message, /no audio/); assert.equal(got.ended, 0);
}
{ // Nothing arriving: gives up after the timeout.
  const { v, got } = run({ audioTimeout: 20 });
  v.say('Hi.'); await tick(60);
  assert.match(got.errors[0].message, /stopped sending audio/); assert.equal(got.errors[0].heard, false);
}
{ // The network failing.
  const { v, got } = run({}, () => { throw new Error('offline'); });
  v.say('Hi.'); await tick();
  assert.equal(got.errors[0].message, 'offline');
}

// The key check: a bad key is a 400 from Google, anything else that fails is the network. Never throws.
const fake = (status) => async (url, init) => { fake.last = { url, init }; return { status, ok: status >= 200 && status < 300 }; };
assert.deepEqual(await geminiAccount('k', { fetchImpl: fake(200) }), { ok: true, credit: null });
assert.equal(fake.last.url, `${GEMINI_API}/models?pageSize=1`);
assert.equal(fake.last.init.headers['x-goog-api-key'], 'k');
for (const s of [400, 401, 403]) assert.deepEqual(await geminiAccount('k', { fetchImpl: fake(s) }), { ok: false, reason: 'key' });
assert.deepEqual(await geminiAccount('k', { fetchImpl: fake(503) }), { ok: false, reason: 'network' });
assert.deepEqual(await geminiAccount('k', { fetchImpl: async () => { throw new Error('offline'); } }), { ok: false, reason: 'network' });

// Each look maps to one of the 3 Gemini voice presets.
assert.deepEqual(Object.keys(GEMINI_LOOK_VOICES), ['jarvis', 'ultron', 'edith'], 'the same looks as sidekick.mjs LOOKS');
for (const v of Object.values(GEMINI_LOOK_VOICES)) assert.ok(GEMINI_VOICES.some((x) => x.id === v), `${v} is a Gemini voice`);
assert.equal(new Set(Object.values(GEMINI_LOOK_VOICES)).size, 3);

// Language codes and overrides
assert.equal(geminiVoiceLang('jarvis'), 'en-GB');
assert.equal(geminiVoiceLang('ultron'), 'en-US');
assert.equal(geminiVoiceLang('edith'), 'en-US');
assert.equal(geminiVoiceLang('Charon'), null);
assert.equal(resolveGeminiVoice('jarvis', { jarvis: 'en-GB-Arthur' }), 'en-GB-Arthur');
assert.equal(resolveGeminiVoice('', { jarvis: 'voice_def' }), 'voice_def');
assert.equal(resolveGeminiVoice('ultron', null), 'Algenib');

// Extended Voice Library discovery sends filtered page_size=250 queries, scores personas with negative penalties, skips core-30, and falls back to {} on error.
{
  const urls = [];
  const listFetch = async (url, init) => {
    urls.push(url);
    assert.equal(init.headers['x-goog-api-key'], 'k');
    assert.match(url, /page_size=250/);
    if (url.includes('language_code=en-GB')) {
      return {
        ok: true,
        json: async () => ({
          voices: [
            { id: 'Charon', language_code: 'en-GB', gender: 'male', persona: 'british rp london butler advisor' }, // core prebuilt skipped
            { id: 'en-gb-scot-1', language_code: 'en-GB', gender: 'male', persona: 'scottish edinburgh calm advisor' }, // penalized
            { id: 'en-gb-elder-1', language_code: 'en-GB', gender: 'male', persona: 'elderly cockney british butler' }, // penalized
            { id: 'en-gb-advisor-1', language_code: 'en-GB', gender: 'male', pitch: 'medium', persona: 'calm refined london rp british butler advisor' },
            { id: 'en-gb-baritone-1', language_code: 'en-GB', gender: 'male', pitch: 'low', persona: 'deep resonant baritone calm refined london rp british butler advisor' },
          ],
        }),
      };
    }
    if (url.includes('pitch=low')) {
      return {
        ok: true,
        json: async () => ({
          voices: [
            { id: 'en-us-cheerful-1', language_code: 'en-US', gender: 'male', pitch: 'low', persona: 'cheerful upbeat southern friendly deep baritone' },
            { id: 'en-us-deep-1', language_code: 'en-US', gender: 'male', pitch: 'low', persona: 'deep gravelly resonant baritone' },
            { id: 'Neno', language_code: 'en-US', gender: 'male', pitch: 'low', persona: 'deep and velvety baritone' },
          ],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        voices: [
          { id: 'en-us-bubbly-1', language_code: 'en-US', gender: 'female', pitch: 'medium', persona: 'sultry bubbly southern digital assistant' },
          { id: 'en-us-tac-1', language_code: 'en-US', gender: 'female', pitch: 'medium', persona: 'clear crisp tactical assistant' },
          { id: 'Tari', language_code: 'en-US', gender: 'female', pitch: 'medium', persona: 'confident and clear digital assistant' },
        ],
      }),
    };
  };
  assert.deepEqual(await discoverGeminiVoices('k', { fetchImpl: listFetch }), {
    jarvis: 'en-gb-baritone-1',
    ultron: 'Neno',
    edith: 'Tari',
  });
  assert.equal(urls.length, 3);
  assert.deepEqual(await discoverGeminiVoices('k', { fetchImpl: async () => ({ ok: false, status: 500 }) }), {});
  assert.deepEqual(await discoverGeminiVoices('k', { fetchImpl: async () => { throw new Error('offline'); } }), {});
}

// listDesignedGeminiVoices returns the newest prompted voice_... ID per character preset and ignores unknowns.
{
  const listRes = await listDesignedGeminiVoices('k', {
    fetchImpl: async (url, init) => {
      assert.equal(url, `${GEMINI_API}/voices?type=prompted&page_size=100`);
      assert.equal(init.headers['x-goog-api-key'], 'k');
      return {
        ok: true,
        json: async () => ({
          voices: [
            { id: 'voice_j_new', display_name: 'J.A.R.V.I.S.' },
            { id: 'voice_j_old', display_name: 'jarvis' },
            { id: 'not_a_voice', display_name: 'Ultron' },
            { id: 'voice_u_1', display_name: 'Ultron' },
            { id: 'voice_other', display_name: 'Narrator' },
            { id: 'voice_e_1', display_name: 'E.D.I.T.H.' },
          ],
        }),
      };
    },
  });
  assert.deepEqual(listRes, { jarvis: 'voice_j_new', ultron: 'voice_u_1', edith: 'voice_e_1' });
  assert.deepEqual(await listDesignedGeminiVoices('k', { fetchImpl: async () => ({ ok: false, status: 500 }) }), {});
  assert.deepEqual(await listDesignedGeminiVoices(''), {});
}

// Gemini 3.8 Voice Design sends full schema POST /voices with type: 'prompted', returns sampleAudio, and handles errors cleanly.
{
  let sent = null;
  const designFetch = async (url, init) => {
    sent = { url, method: init.method, body: JSON.parse(init.body) };
    return { ok: true, json: async () => ({ id: 'voice_jarvis_1', sample_audio: { data: 'U0FNUExF' } }) };
  };
  assert.deepEqual(await designGeminiVoice('k', 'jarvis', { fetchImpl: designFetch, tweak: 'Drier wit.' }), { ok: true, id: 'voice_jarvis_1', sampleAudio: 'U0FNUExF' });
  assert.equal(sent.url, `${GEMINI_API}/voices`);
  assert.equal(sent.method, 'POST');
  assert.equal(sent.body.voice.model, 'gemini-3.8-flash-tts');
  assert.equal(sent.body.voice.type, 'prompted');
  assert.equal(sent.body.voice.language_code, 'en-GB');
  assert.equal(sent.body.voice.region_code, 'GB');
  assert.equal(sent.body.voice.accent, 'British');
  assert.equal(sent.body.voice.gender, 'male');
  assert.equal(sent.body.voice.pitch, 'low');
  assert.match(sent.body.voice.prompted.input, /Drier wit\.$/);
  const failRes = await designGeminiVoice('k', 'ultron', { fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'bad prompt' } }) }) });
  assert.deepEqual(failRes, { ok: false, error: 'bad prompt' });
  assert.equal((await designGeminiVoice('', 'jarvis')).ok, false);
  assert.equal((await designGeminiVoice('k', 'unknown')).ok, false);
}

// Gemini 3.8 Voice Remixing sends prompted.base_voice and falls back to fresh Voice Design on Free Tier 403/400.
{
  const calls = [];
  const remixFetch = async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ id: 'voice_ultron_rx', sample_audio: { data: 'UlhBVURJTw==' } }) };
  };
  assert.deepEqual(
    await remixGeminiVoice('k', 'ultron', 'Slightly deeper and calmer', { baseVoice: 'Neno', fetchImpl: remixFetch }),
    { ok: true, id: 'voice_ultron_rx', remixed: true, sampleAudio: 'UlhBVURJTw==' },
  );
  assert.equal(calls[0].voice.prompted.base_voice, 'Neno');
  assert.equal(calls[0].voice.prompted.input, 'Slightly deeper and calmer');

  const fbCalls = [];
  const fallbackFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    fbCalls.push(body);
    if (body.voice.prompted.base_voice) return { ok: false, status: 403, json: async () => ({ error: { message: 'Paid tier required' } }) };
    return { ok: true, json: async () => ({ id: 'voice_ultron_fb', sample_audio: { data: 'RkI=' } }) };
  };
  assert.deepEqual(
    await remixGeminiVoice('k', 'ultron', 'More theatrical', { baseVoice: 'voice_u_old', fetchImpl: fallbackFetch }),
    { ok: true, id: 'voice_ultron_fb', remixed: false, sampleAudio: 'RkI=' },
  );
  assert.equal(fbCalls.length, 2);
  assert.equal(fbCalls[1].voice.prompted.base_voice, undefined);
  assert.match(fbCalls[1].voice.prompted.input, /More theatrical$/);
  assert.equal((await remixGeminiVoice('k', 'ultron', '   ')).ok, false);
  assert.equal((await remixGeminiVoice('', 'ultron', 'deeper')).ok, false);
  assert.equal((await remixGeminiVoice('k', 'unknown', 'deeper')).ok, false);
}

// Per-look accent rides on the sentence style for core prebuilt voices; Extended Library IDs receive pure delivery only;
// custom voice_ IDs omit accent/delivery/pace unless an explicit [cue] is present.
{
  setGeminiAccent('jarvis');
  assert.equal(geminiAccent(), GEMINI_LOOK_ACCENTS.jarvis);
  const { v, calls } = run();
  v.open(); v.say('[warm] Systems online.');
  await tick();
  assert.equal(calls[0].sent.input[0].content[0].annotations[0].style, `warm, ${GEMINI_LOOK_ACCENTS.jarvis}`);
  v.abort();
  for (const [preset, wire, expectedAccent] of [['ultron', 'Algenib', GEMINI_VOICES[1].accent], ['edith', 'Kore', GEMINI_VOICES[2].accent]]) {
    const res = run({ voice: preset });
    res.v.open(); res.v.say('[warm] Online.');
    await tick();
    assert.equal(res.calls[0].sent.generation_config.speech_config[0].voice, wire);
    assert.equal(res.calls[0].sent.input[0].content[0].annotations[0].style, `warm, ${expectedAccent}`);
    res.v.abort();
  }
  const lib = run({ voice: 'en-gb-advisor-1' });
  lib.v.open(); lib.v.say('Systems online.');
  await tick();
  assert.equal(lib.calls[0].sent.generation_config.speech_config[0].voice, 'en-gb-advisor-1');
  assert.equal(lib.calls[0].sent.input[0].content[0].annotations[0].style, geminiVoiceDelivery('jarvis'), 'library ID sends delivery only (no accent/pace)');
  lib.v.abort();

  setGeminiAccent('ultron');
  const neno = run({ voice: 'Neno' });
  neno.v.open(); neno.v.say('[calm] Beginning.');
  await tick();
  assert.equal(neno.calls[0].sent.input[0].content[0].annotations[0].style, `calm, ${geminiVoiceDelivery('ultron')}`);
  neno.v.abort();

  const custom = run({ voice: 'voice_test123' });
  custom.v.open(); custom.v.say('Systems online.'); custom.v.say('[dry] Very good.');
  await tick();
  assert.equal(custom.calls[0].sent.generation_config.speech_config[0].voice, 'voice_test123');
  assert.equal(custom.calls[0].sent.input[0].content[0].annotations, undefined, 'custom voice_ ID omits accent/delivery/pace');
  assert.equal(custom.calls[1].sent.input[0].content[0].annotations[0].style, 'dry', 'custom voice_ ID keeps explicit cue only');
  custom.v.abort();
  setGeminiAccent('unknown');
  assert.equal(geminiAccent(), null);
  setGeminiAccent(null);
}
console.log('gemini tests passed');
