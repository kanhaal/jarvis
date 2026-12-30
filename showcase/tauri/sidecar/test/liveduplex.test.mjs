// Gemini Live Duplex 1 tests (liveduplex.mjs) + LiveCall Duplex-to-Live-1 fallback. Run: npm test
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createLiveDuplex, liveInteractionTools, SILENCE_100MS_B64 } from '../liveduplex.mjs';
import { createLiveBrain } from '../livebrain.mjs';
import { createLiveCall } from '../livecall.mjs';

const fakeTransport = () => {
  const created = [], sent = [];
  let pushEvent = null, endStream = null, detached = false, completed = false;
  return {
    created, sent,
    get detached() { return detached; },
    get completed() { return completed; },
    emitServer: (ev) => pushEvent?.(ev),
    closeServer: () => endStream?.(),
    create: async (params) => { created.push(params); return { id: `ix-${created.length}` }; },
    connect: async (id) => {
      const queue = [];
      let waiter = null, done = false;
      const push = (ev) => {
        if (waiter) { const w = waiter; waiter = null; w({ value: ev, done: false }); }
        else queue.push(ev);
      };
      pushEvent = push;
      endStream = () => {
        done = true;
        if (waiter) { const w = waiter; waiter = null; w({ value: undefined, done: true }); }
      };
      return {
        id,
        send: async (ev) => { sent.push(ev); },
        complete: async () => { completed = true; endStream(); },
        detach: () => { detached = true; endStream(); },
        receive: async function* () {
          while (!done || queue.length) {
            if (queue.length) yield queue.shift();
            else {
              const item = await new Promise((res) => { waiter = res; });
              if (item.done) return;
              yield item.value;
            }
          }
        },
      };
    },
  };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

{ // liveInteractionTools converts zod tools to Interactions API schema and skips unconvertible ones.
  const tools = liveInteractionTools([
    { name: 'get_time', description: 'Time.', parameters: z.object({ tz: z.string().optional() }), execute: async () => '' },
  ]);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].type, 'function');
  assert.equal(tools[0].name, 'get_time');
  assert.equal(tools[0].parameters.type, 'object');
}

{ // Creates session with store-less v1beta config, sends 100ms keepalive silence, throttles video to 1 FPS,
  // streams interim partialHeard + rolling transcripts, handles function_call -> function_result,
  // reconnects on requires_reconnection to same interactionId, and completes on stop().
  let t = 1000;
  const tr = fakeTransport();
  const out = [];
  const duplex = createLiveDuplex({
    emit: (e) => out.push(e),
    key: 'k',
    voice: 'Charon',
    thinkingLevel: 'minimal', // mapped to 'low' since Duplex rejects 'minimal'
    systemInstruction: 'You are Jarvis.',
    tools: [{ type: 'function', name: 'ping', description: 'Ping.', parameters: { type: 'object', properties: {} } }],
    transport: tr,
    keepaliveMs: 25,
    videoMinIntervalMs: 1000,
    now: () => t,
  });

  await duplex.start();
  assert.equal(tr.created.length, 1);
  assert.equal(tr.created[0].model, 'gemini-live-duplex-1');
  assert.equal(tr.created[0].generation_config.thinking_level, 'low');
  assert.equal(duplex.state, 'listening');

  // Keepalive sends SILENCE_100MS_B64 when idle
  t += 40;
  await wait(45);
  assert.ok(tr.sent.some((e) => e.event_type === 'input.audio.append' && e.data === SILENCE_100MS_B64), 'zero-PCM keepalive sent');

  // Video throttled to 1 FPS
  duplex.pushImage('frame1', 'image/jpeg');
  duplex.pushImage('frame2', 'image/jpeg');
  t += 1001;
  duplex.pushImage('frame3', 'image/jpeg');
  assert.deepEqual(tr.sent.filter((e) => e.event_type === 'input.video.append').map((e) => e.data), ['frame1', 'frame3']);

  // pushNote is silently ignored on Duplex (protocol rejects mid-session text turns)
  const sentBefore = tr.sent.length;
  duplex.pushNote('should ignore');
  assert.equal(tr.sent.length, sentBefore);

  // Rolling transcript with interim partialHeard
  tr.emitServer({ event_type: 'output.transcript.start', transcript_id: 'u1', source: 'user' });
  tr.emitServer({ event_type: 'output.transcript.delta', transcript_id: 'u1', transcription_type: 'interim', text: 'mute' });
  tr.emitServer({ event_type: 'output.transcript.delta', transcript_id: 'u1', transcription_type: 'final', text: 'mute audio' });
  tr.emitServer({ event_type: 'output.transcript.stop', transcript_id: 'u1' });
  await wait(10);
  assert.ok(out.some((e) => e.type === 'turn'));
  assert.ok(out.some((e) => e.type === 'partialHeard' && e.text === 'mute'));
  assert.ok(out.some((e) => e.type === 'caption' && e.who === 'user' && e.done && e.text === 'mute audio'));

  // Audio output marks duplex: true
  tr.emitServer({ event_type: 'output.audio.append', data: 'AQID' });
  await wait(10);
  assert.ok(out.some((e) => e.type === 'audio' && e.duplex === true && e.rate === 24000));

  // Function call + response
  tr.emitServer({ event_type: 'function_call', call_id: 'c1', name: 'ping', arguments: { x: 1 } });
  await wait(10);
  assert.deepEqual(out.find((e) => e.type === 'toolCall'), { type: 'toolCall', calls: [{ id: 'c1', name: 'ping', args: { x: 1 } }] });
  duplex.respond([{ id: 'c1', name: 'ping', response: { output: 'pong' } }]);
  assert.deepEqual(tr.sent.at(-1), { event_type: 'function_result', call_id: 'c1', name: 'ping', is_error: false, result: { output: 'pong' } });

  // Server requires reconnection: reconnects to same interaction id without creating a new one
  tr.emitServer({ event_type: 'interaction.requires_reconnection' });
  await wait(25);
  assert.equal(tr.created.length, 1, 'reconnected to existing interactionId');
  assert.equal(duplex.state, 'listening');

  // Server interrupts speaking turn cleanly
  tr.emitServer({ event_type: 'output.audio.append', data: 'AQID' });
  await wait(10);
  assert.equal(duplex.state, 'speaking');
  tr.emitServer({ event_type: 'output.interrupted' });
  await wait(10);
  assert.ok(out.some((e) => e.type === 'interrupted'));
  assert.equal(duplex.state, 'listening');

  // stop() calls complete() cleanly and detaches the socket once complete() settles
  duplex.stop();
  await Promise.resolve();
  await wait(0);
  assert.equal(tr.completed, true);
  assert.equal(tr.detached, true);
  assert.equal(duplex.state, 'closed');
}

{ // liveCall automatically falls back from Duplex quota error to gemini-live-1 fallbackBrain.
  const fallbacks = [];
  const uis = [];
  const call = createLiveCall({
    makeBrain: async (emit) => createLiveBrain({
      emit,
      key: 'k',
      duplex: true,
      tools: [],
      system: () => 'Jarvis',
      duplexTransport: {
        create: async () => { throw new Error('quota exceeded for gemini-live-duplex-1'); },
        connect: async () => { throw new Error('should not connect'); },
      },
    }),
    fallbackBrain: async (emit) => createLiveBrain({
      emit,
      key: 'k',
      model: 'gemini-live-1',
      tools: [],
      system: () => 'Jarvis',
      connect: async () => ({
        sendRealtimeInput: () => {},
        sendClientContent: () => {},
        sendToolResponse: () => {},
        close: () => {},
      }),
    }),
    onFallback: (reason) => fallbacks.push(reason),
    ui: (m) => uis.push(m),
    send: () => {},
    ask: async () => assert.fail('should fall back silently instead of showing error dialog'),
    toClassic: () => {},
  });
  await call.toggle();
  await wait(25);
  assert.deepEqual(fallbacks, ['quota']);
  assert.equal(call.open, true);
  assert.equal(call.duplex, false, 'now running on fallback Live 1 brain');
  assert.ok(uis.some((m) => m.kind === 'live' && m.state === 'listening'));
  call.hangUp('tap');
}

{ // preCapture starts mic during connecting, buffers PCM (capped at 100 frames), flushes on ready, and stops capture if hung up while connecting.
  let releaseBrain;
  const pushed = [];
  const sends = [];
  let connectingCalls = 0;
  const call = createLiveCall({
    preCapture: true,
    fastAudio: true,
    onConnecting: () => { connectingCalls++; },
    makeBrain: (emit) => new Promise((res) => {
      releaseBrain = () => res({
        duplex: false,
        state: 'listening',
        start: async () => { emit({ type: 'state', state: 'listening' }); },
        stop: () => {},
        quiet: () => true,
        pushAudio: (d) => pushed.push(d),
        pushImage: () => {},
        news: () => {},
      });
    }),
    ui: () => {},
    send: (m) => sends.push(m),
    ask: async () => null,
    toClassic: () => {},
  });
  const opening = call.toggle();
  assert.equal(connectingCalls, 1);
  assert.deepEqual(sends, [{ type: 'live_capture', on: true }], 'mic starts immediately while connecting');
  call.pcm('AQAC');
  call.pcm('BAUG');
  assert.equal(pushed.length, 0, 'frames buffered until ready');
  releaseBrain();
  await opening;
  assert.deepEqual(pushed, ['AQAC', 'BAUG'], 'buffered frames flushed on ready');
  call.hangUp('tap');

  // Hang up while connecting stops capture and clears buffer.
  const opening2 = call.toggle();
  call.pcm('AAAA');
  call.hangUp('esc');
  releaseBrain();
  await opening2;
  assert.deepEqual(sends.at(-1), { type: 'live_capture', on: false });
}

{ // bargePreRoll: true buffers onset syllables during echoGate and flushes them before the triggering frame.
  let clock = 2000;
  const pushed = [];
  const uis = [];
  let emitFn;
  const call = createLiveCall({
    echoGate: true, echoTailMs: 200, cutIn: { rms: 0.14, holdMs: 60 }, bargePreRoll: true, now: () => clock,
    makeBrain: async (emit) => {
      emitFn = emit;
      return {
        duplex: false, state: 'listening',
        start: async () => { emit({ type: 'state', state: 'listening' }); },
        stop: () => {}, quiet: () => true,
        pushAudio: (d) => pushed.push(d), pushImage: () => {}, news: () => {},
      };
    },
    ui: (m) => uis.push(m), send: () => {}, ask: async () => null, toClassic: () => {},
  });
  const pcmVal = (amp) => {
    const b = Buffer.alloc(640); // 20 ms @ 16 kHz s16le
    const v = Math.round(amp * 32767);
    for (let i = 0; i < b.length; i += 2) b.writeInt16LE(v, i);
    return b.toString('base64');
  };
  await call.toggle();
  emitFn({ type: 'audio', id: 'r1', rate: 24000, pcm: Buffer.alloc(2400 * 2).toString('base64') });
  const l1 = pcmVal(0.25);
  const l2 = pcmVal(0.30);
  const l3 = pcmVal(0.35);
  call.pcm(l1);
  call.pcm(l2);
  call.pcm(l3);
  assert.deepEqual(pushed.slice(-3), [l1, l2, l3], 'onset frames flushed in order before triggering frame');
  assert.ok(uis.some((m) => m.kind === 'speech' && m.stop));
  call.hangUp('tap');
}

{ // Coalesced trailing video frame delivers the latest throttled frame once videoMinIntervalMs elapses.
  const tr = fakeTransport();
  const duplex = createLiveDuplex({
    emit: () => {}, key: 'k', transport: tr, keepaliveMs: 0, videoMinIntervalMs: 40,
  });
  await duplex.start();
  duplex.pushImage('v1', 'image/jpeg');
  duplex.pushImage('v2', 'image/jpeg');
  duplex.pushImage('v3', 'image/jpeg');
  assert.deepEqual(tr.sent.filter((e) => e.event_type === 'input.video.append').map((e) => e.data), ['v1']);
  await wait(60);
  assert.deepEqual(tr.sent.filter((e) => e.event_type === 'input.video.append').map((e) => e.data), ['v1', 'v3'], 'latest coalesced frame delivered on trailing timer');
  duplex.stop();
}

{ // createLiveBrain dedupeTool short-circuits duplicate execution and Duplex cancelActiveTools reports the real tool name.
  const { createLiveBrain } = await import('../livebrain.mjs');
  const tr = fakeTransport();
  let executed = 0;
  let releaseSlow;
  const tools = [
    { name: 'system_control', description: 'Sys.', parameters: z.object({ action: z.string() }), execute: async () => { executed++; return 'ok'; } },
    { name: 'web_search', description: 'Search.', parameters: z.object({ q: z.string() }), execute: () => new Promise((r) => { releaseSlow = () => r('done'); }) },
  ];
  const brain = createLiveBrain({
    emit: () => {}, key: 'k', duplex: true, fastActions: true, duplexTransport: tr, tools,
    system: () => 'Jarvis',
    dedupeTool: (name, args) => (name === 'system_control' && args?.action === 'volume_mute' ? { label: 'Muted audio' } : null),
  });
  await brain.start();
  tr.emitServer({ event_type: 'function_call', call_id: 'c1', name: 'system_control', arguments: { action: 'volume_mute' } });
  await wait(15);
  assert.equal(executed, 0, 'dedupeTool skipped duplicate execution');
  const r1 = tr.sent.find((e) => e.event_type === 'function_result' && e.call_id === 'c1');
  assert.ok(r1 && /Already done locally/.test(r1.result.output));

  tr.emitServer({ event_type: 'function_call', call_id: 'c2', name: 'web_search', arguments: { q: 'hi' } });
  await wait(5);
  assert.equal(brain.cancelActiveTools('Stopped'), 1);
  const r2 = tr.sent.find((e) => e.event_type === 'function_result' && e.call_id === 'c2');
  assert.equal(r2?.name, 'web_search', 'cancelActiveTools uses real tool name');
  assert.equal(r2?.is_error, true);
  releaseSlow?.();
  brain.stop();
}

{ // Character voice presets resolve 1-to-1 to Google prebuilt voice names in Duplex 1 with matching language and overrides.
  for (const [preset, wire, lang] of [['jarvis', 'Charon', 'en-GB'], ['ultron', 'Algenib', 'en-US'], ['edith', 'Kore', 'en-US']]) {
    const tr = fakeTransport();
    const duplex = createLiveDuplex({ emit: () => {}, key: 'k', voice: preset, systemInstruction: 'You are Jarvis.', transport: tr });
    await duplex.start();
    assert.equal(tr.created[0].generation_config.speech_config[0].voice, wire);
    assert.equal(tr.created[0].generation_config.speech_config[0].language, lang);
    duplex.stop();
  }
  const tr = fakeTransport();
  const duplex = createLiveDuplex({ emit: () => {}, key: 'k', voice: 'jarvis', voiceOverrides: { jarvis: 'en-GB-Arthur' }, systemInstruction: 'You are Jarvis.', transport: tr });
  await duplex.start();
  assert.equal(tr.created[0].generation_config.speech_config[0].voice, 'en-GB-Arthur');
  assert.equal(tr.created[0].generation_config.speech_config[0].language, 'en-GB');
  duplex.stop();
}

{ // Rejected Extended Library override in Duplex falls back automatically to the core prebuilt voice.
  const base = fakeTransport();
  let calls = 0;
  const tr = {
    ...base,
    create: async (params) => {
      calls++;
      if (calls === 1) throw new Error('INVALID_ARGUMENT: unsupported voice Neno');
      return base.create(params);
    },
  };
  const out = [];
  const duplex = createLiveDuplex({ emit: (e) => out.push(e), key: 'k', voice: 'ultron', voiceOverrides: { ultron: 'Neno' }, systemInstruction: 'You are Ultron.', transport: tr });
  await duplex.start();
  assert.equal(calls, 2, 'retries create once without rejected override');
  assert.equal(base.created[0].generation_config.speech_config[0].voice, 'Algenib');
  assert.equal(duplex.state, 'listening');
  assert.ok(!out.some((e) => e.type === 'error'));
  duplex.stop();
}

{ // liveCall.news() returns false while on a Duplex call so background updates stay queued instead of rejected.
  const tr = fakeTransport();
  let newsCalled = 0;
  const call = createLiveCall({
    makeBrain: async (emit) => ({
      duplex: true,
      state: 'listening',
      start: async () => { emit({ type: 'state', state: 'listening' }); },
      stop: () => {},
      quiet: () => true,
      pushAudio: () => {},
      pushImage: () => {},
      news: () => { newsCalled++; },
    }),
    ui: () => {},
    send: () => {},
    ask: async () => null,
    toClassic: () => {},
  });
  await call.toggle();
  assert.equal(call.duplex, true);
  assert.equal(call.news('agent done'), false, 'news() returns false on Duplex');
  assert.equal(newsCalled, 0);
  call.hangUp('tap');
  void tr;
}

console.log('liveduplex tests: passed');
