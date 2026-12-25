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

console.log('screenstream tests: passed');
