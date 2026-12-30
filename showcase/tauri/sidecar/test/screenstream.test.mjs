// Continuous 1 FPS delta-gated screen streaming tests (screenstream.mjs). Run: npm test
import assert from 'node:assert/strict';
import { createScreenStream } from '../screenstream.mjs';

const sig = (byte) => Buffer.alloc(64, byte).toString('base64');
const frame = (byte, front = { app: 'Google Chrome', exe: 'chrome', title: 'Docs' }) => ({
  ok: true,
  mime: 'image/jpeg',
  data: `frame-${byte}`,
  sig: sig(byte),
  pixels: [1280, 720],
  bounds: [0, 0, 1280, 720],
  front,
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

{ // First frame sends, identical frame is skipped, changed frame sends, sensitive window pauses, normal resumes.
  let t = 1000;
  let current = frame(10);
  const sent = [];
  const shots = [];
  const pauses = [];
  const stream = createScreenStream({
    enabled: () => true,
    capture: async () => current,
    sendFrame: (data, mime) => sent.push({ data, mime }),
    onShot: (info) => shots.push(info),
    onPrivacyPause: (r) => pauses.push(r),
    intervalMs: 30,
    heartbeatMs: 500,
    minBurstGapMs: 20,
    now: () => t,
  });

  assert.equal(stream.start(), true);
  await wait(15);
  assert.equal(sent.length, 1, 'initial frame sent immediately');
  assert.equal(shots.length, 1, 'onShot updates click coordinates');

  // Identical frame skipped
  t += 30;
  await wait(40);
  assert.equal(sent.length, 1, 'identical frame skipped by delta gate');
  assert.ok(stream.stats.skipped >= 1);

  // Changed frame sent
  current = frame(120);
  t += 30;
  await wait(40);
  assert.equal(sent.length, 2, 'changed frame sent');

  // Sensitive window (1Password) pauses streaming
  current = frame(200, { app: '1Password', exe: '1password.exe', title: 'Vault' });
  t += 30;
  await wait(40);
  assert.equal(sent.length, 2, 'zero frames sent while sensitive app focused');
  assert.ok(stream.pausedReason.includes('1password'));
  assert.equal(pauses.length, 1);

  // hands_off flag from Rust helper also pauses streaming
  current = { ok: true, skipped: 'hands_off', app: 'KeePassXC' };
  t += 30;
  await wait(40);
  assert.equal(sent.length, 2);
  assert.ok(stream.pausedReason.includes('hands_off'));

  // Incognito title pauses streaming
  current = frame(210, { app: 'Chrome', exe: 'chrome', title: 'Private - Incognito' });
  t += 30;
  await wait(40);
  assert.equal(sent.length, 2);

  // Return to safe app resumes sending
  current = frame(220, { app: 'Chrome', exe: 'chrome', title: 'GitHub' });
  t += 30;
  await wait(40);
  assert.equal(sent.length, 3, 'resumed after leaving sensitive window');
  assert.equal(stream.pausedReason, '');

  // Heartbeat forces refresh even if unchanged
  t += 600;
  await wait(45);
  assert.ok(sent.length >= 4, 'heartbeat refreshes unchanged frame');

  // Post-action notifyActionDone forces immediate capture
  const beforeAction = sent.length;
  t += 500;
  stream.notifyActionDone();
  await wait(80);
  assert.ok(sent.length > beforeAction, 'notifyActionDone triggers forced frame');

  stream.stop();
  const afterStop = sent.length;
  await wait(70);
  assert.equal(sent.length, afterStop, 'stop halts streaming cleanly');
}

{ // Delta precheck forwards prevSig, honors unchanged:true, caches latestFrame, clears on sensitive window, and yields while actionBusy.
  let t = 5000;
  const sigsSeen = [];
  let mode = 'normal';
  const s = createScreenStream({
    enabled: () => true,
    intervalMs: 25,
    heartbeatMs: 500,
    now: () => t,
    sendFrame: () => {},
    capture: async ({ prevSig }) => {
      sigsSeen.push(prevSig);
      if (mode === 'unchanged') return { ok: true, unchanged: true, sig: sig(10) };
      if (mode === 'sensitive') return { ok: true, skipped: 'hands_off', app: '1Password' };
      return frame(10);
    },
  });
  s.start();
  await wait(15);
  assert.equal(sigsSeen[0], '', 'first frame sends empty prevSig');
  assert.ok(s.latestFrame(500), 'latestFrame populated after capture');
  assert.equal(s.latestFrame(500).data, 'frame-10');
  t += 600;
  assert.equal(s.latestFrame(500), null, 'stale latestFrame returns null');
  t -= 500;
  mode = 'unchanged';
  await wait(35);
  assert.equal(sigsSeen.at(-1), sig(10), 'subsequent frame forwards previous sig');
  assert.ok(s.stats.skipped >= 1, 'unchanged frame counted as skipped');

  // Action busy pauses background captures
  s.setActionBusy(true);
  const countWhileBusy = sigsSeen.length;
  await wait(60);
  assert.equal(sigsSeen.length, countWhileBusy, 'no capture while actionBusy');
  s.setActionBusy(false);

  // Sensitive window clears cached frame
  mode = 'sensitive';
  await wait(35);
  assert.equal(s.latestFrame(5000), null, 'sensitive window clears cached latestFrame');
  s.stop();
}

{ // preCapture() followed by start() sends pre-captured frame immediately without a second capture; in-flight preCapture still sends if start() runs before it resolves.
  let t = 9000;
  let captures = 0;
  const sent = [];
  const s = createScreenStream({
    enabled: () => true,
    intervalMs: 80,
    heartbeatMs: 500,
    now: () => t,
    sendFrame: (data) => sent.push(data),
    capture: async () => {
      captures++;
      return frame(captures);
    },
  });
  assert.equal(s.preCapture(), true);
  await wait(15);
  assert.equal(captures, 1, 'preCapture runs one capture');
  assert.equal(sent.length, 0, 'preCapture alone does not send before start()');
  assert.equal(s.start(), true);
  assert.equal(sent.length, 1, 'start() sends pre-captured frame immediately');
  assert.equal(sent[0], 'frame-1');
  assert.equal(captures, 1, 'start() avoids a redundant immediate capture');
  s.stop();

  // In-flight preCapture followed immediately by start() sends once it resolves.
  let release;
  const sent2 = [];
  let captures2 = 0;
  const s2 = createScreenStream({
    enabled: () => true,
    intervalMs: 80,
    now: () => t,
    sendFrame: (data) => sent2.push(data),
    capture: () => new Promise((r) => { captures2++; release = () => r(frame(42)); }),
  });
  assert.equal(s2.preCapture(), true);
  assert.equal(s2.start(), true);
  assert.equal(captures2, 1, 'start() does not double-capture while preCapture is in flight');
  release();
  await wait(15);
  assert.deepEqual(sent2, ['frame-42'], 'in-flight preCapture sends when start() fired first');
  s2.stop();
}

{ // unchanged:true refreshes latestFrame timestamp so screenshot cache stays hot.
  let t = 12_000;
  let first = true;
  const s = createScreenStream({
    enabled: () => true,
    intervalMs: 30,
    heartbeatMs: 10_000,
    now: () => t,
    sendFrame: () => {},
    capture: async () => {
      if (first) { first = false; return frame(77); }
      return { ok: true, unchanged: true, sig: sig(77), front: { app: 'Google Chrome', exe: 'chrome', title: 'Docs' } };
    },
  });
  s.start();
  await wait(15);
  assert.equal(s.latestFrame(500)?.data, 'frame-77');
  t += 450;
  await wait(45);
  assert.equal(s.latestFrame(200)?.data, 'frame-77', 'unchanged:true refreshed latestFrame.at');
  s.stop();
}

{ // Adaptive backoff increases delay after repeated unchanged captures and resets on notifyActivity().
  let t = 20_000;
  let calls = 0;
  let first = true;
  const s = createScreenStream({
    enabled: () => true,
    intervalMs: 25,
    maxIntervalMs: 120,
    heartbeatMs: 10_000,
    now: () => t,
    sendFrame: () => {},
    capture: async () => {
      calls++;
      if (first) { first = false; return frame(55); }
      return { ok: true, unchanged: true, sig: sig(55), front: { app: 'Google Chrome', exe: 'chrome', title: 'Docs' } };
    },
  });
  s.start();
  for (let i = 0; i < 60 && s.stats.unchangedStreak < 4; i++) await wait(25);
  assert.ok(s.stats.unchangedStreak >= 3, 'unchangedStreak climbs on idle desktop');
  const callsAfterBackoff = calls;
  // With backoff active (>50ms delay), a short 40ms window should trigger fewer captures than tight 25ms polling.
  await wait(40);
  assert.ok(calls - callsAfterBackoff <= 1, 'adaptive backoff slows idle polling');
  s.notifyActivity();
  assert.equal(s.stats.unchangedStreak, 0, 'notifyActivity resets unchangedStreak immediately');
  s.stop();
}

{ // setPaused clears lastSig so the next unpaused capture sends empty prevSig and restores lastFrame.
  const prevSigs = [];
  let paused = false;
  const s = createScreenStream({
    enabled: () => true,
    intervalMs: 25,
    heartbeatMs: 10_000,
    sendFrame: () => {},
    capture: async ({ prevSig }) => {
      prevSigs.push(prevSig);
      if (paused) return { ok: true, skipped: 'hands_off', app: '1Password' };
      return frame(88);
    },
  });
  s.start();
  await wait(15);
  assert.equal(prevSigs[0], '');
  assert.equal(s.latestFrame(500)?.data, 'frame-88');
  paused = true;
  await wait(40);
  assert.equal(s.latestFrame(500), null);
  paused = false;
  const idxAfterPause = prevSigs.length;
  for (let i = 0; i < 40 && prevSigs.length <= idxAfterPause; i++) await wait(10);
  assert.equal(prevSigs[idxAfterPause], '', 'first capture after pause sends empty prevSig');
  assert.equal(s.latestFrame(500)?.data, 'frame-88', 'lastFrame restored after unpause');
  s.stop();
}

console.log('screenstream tests: passed');
