// Speculative sub-50 ms local fast-path tests (fastpath.mjs). Run: npm test
import assert from 'node:assert/strict';
import { createFastPath, matchFastIntent } from '../fastpath.mjs';

// Positive matches
assert.deepEqual(matchFastIntent('volume up', { platform: 'win32' })?.args, { action: 'volume_up' });
assert.deepEqual(matchFastIntent('Hey Jarvis, turn down the volume', { platform: 'win32' })?.args, { action: 'volume_down' });
assert.deepEqual(matchFastIntent('set volume to 50', { platform: 'win32' })?.args, { action: 'volume_set', level: 50 });
assert.deepEqual(matchFastIntent('mute', { platform: 'win32' })?.args, { action: 'volume_mute' });
assert.deepEqual(matchFastIntent('unmute the audio', { platform: 'win32' })?.args, { action: 'volume_unmute' });
assert.deepEqual(matchFastIntent('brightness down', { platform: 'win32' })?.args, { action: 'brightness_down' });
assert.deepEqual(matchFastIntent('set brightness to 80%', { platform: 'win32' })?.args, { action: 'brightness_set', level: 80 });
assert.deepEqual(matchFastIntent('pause the music', { platform: 'win32' })?.args, { action: 'play_pause' });
assert.deepEqual(matchFastIntent('next song', { platform: 'win32' })?.args, { action: 'next' });
assert.deepEqual(matchFastIntent('previous track', { platform: 'win32' })?.args, { action: 'previous' });
assert.equal(matchFastIntent('stop', { platform: 'win32' })?.kind, 'stop');
assert.equal(matchFastIntent('open spotify', { platform: 'win32' })?.target, 'Spotify');
assert.equal(matchFastIntent('open chrome', { platform: 'darwin' })?.target, 'Google Chrome');

// Scroll is strictly gated on allowActions
assert.equal(matchFastIntent('scroll down', { platform: 'win32', allowActions: false }), null);
assert.equal(matchFastIntent('scroll down', { platform: 'win32', allowActions: true })?.direction, 'down');

// Negative guards: negations, questions, multi-clause sentences, unsafe commands
for (const bad of [
  "don't mute",
  'do not turn down the volume',
  'never open chrome',
  'why is my volume low',
  'should I open spotify?',
  'open chrome and send an email',
  'volume 150',
  'shut down the computer',
  'sleep now',
  'open terminal',
  'open /bin/sh',
  'open https://example.com',
]) {
  assert.equal(matchFastIntent(bad, { platform: 'win32', allowActions: true }), null, `should reject: ${bad}`);
}

// Debounced numeric utterances: "set volume to 5" followed by "set volume to 50" only fires 50 once.
{
  const ran = [];
  const done = [];
  const fp = createFastPath({
    platform: 'win32',
    allowActions: () => true,
    execute: async (intent) => { ran.push(intent); return true; },
    onExecuted: (ev) => done.push(ev),
  });
  fp.newTurn();
  assert.equal(fp.feedPartial('set volume to 5'), true);
  assert.equal(fp.feedPartial('set volume to 50'), true);
  await new Promise((r) => setTimeout(r, 270));
  assert.deepEqual(ran.map((r) => r.args), [{ action: 'volume_set', level: 50 }], 'debounced partial fires only final number');
  assert.ok(fp.wasHandled('set volume to 50'), 'wasHandled matches completed fast-path turn');
  assert.equal(fp.wasHandled('open spotify'), null);

  // Deduplicates within same turn
  assert.equal(fp.feedPartial('set volume to 50'), false);
  assert.equal(done.length, 1);

  // Resets on new turn
  fp.newTurn();
  assert.equal(fp.wasHandled('set volume to 50'), null);
  assert.equal(fp.feedPartial('mute'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ran.length, 2);
  fp.clear();
}

// Longer trailing sentence cancels pending debounced numeric command.
{
  const ran = [];
  const fp = createFastPath({
    platform: 'win32',
    execute: async (intent) => { ran.push(intent); },
  });
  fp.newTurn();
  assert.equal(fp.feedPartial('set volume to 5'), true);
  assert.equal(fp.feedPartial('set volume to 5 and then play my coding playlist'), false);
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(ran.length, 0, 'cancelled when sentence became multi-clause');
  fp.clear();
}

console.log('fastpath tests: passed');
