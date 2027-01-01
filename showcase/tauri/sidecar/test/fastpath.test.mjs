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
assert.equal(matchFastIntent('open notion', { platform: 'win32' })?.target, 'Notion');
assert.equal(matchFastIntent('open youtube', { platform: 'win32' })?.target, 'https://www.youtube.com/');
assert.equal(matchFastIntent('go to github', { platform: 'win32' })?.target, 'https://github.com/');
assert.equal(matchFastIntent('search google for rust async', { platform: 'win32' })?.target, 'https://www.google.com/search?q=rust%20async');
assert.equal(matchFastIntent('search youtube for lofi beats', { platform: 'win32' })?.debounceMs, 280);
assert.equal(matchFastIntent('open settings', { platform: 'win32' }), null, 'ms-settings: skipped on fast-path');

// Scroll and navigation shortcuts are strictly gated on allowActions
assert.equal(matchFastIntent('scroll down', { platform: 'win32', allowActions: false }), null);
assert.equal(matchFastIntent('scroll down', { platform: 'win32', allowActions: true })?.direction, 'down');
assert.equal(matchFastIntent('new tab', { platform: 'win32', allowActions: false }), null);
assert.equal(matchFastIntent('new tab', { platform: 'win32', allowActions: true })?.key, 'ctrl+t');
assert.equal(matchFastIntent('new tab', { platform: 'darwin', allowActions: true })?.key, 'cmd+t');
assert.equal(matchFastIntent('refresh page', { platform: 'win32', allowActions: true })?.key, 'ctrl+r');
assert.equal(matchFastIntent('switch window', { platform: 'win32', allowActions: true })?.key, 'alt+tab');
assert.equal(matchFastIntent('scroll to top', { platform: 'win32', allowActions: true })?.key, 'home');
assert.equal(matchFastIntent('captions', { platform: 'win32', allowActions: true })?.key, 'c');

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
  'lock screen',
  'close tab',
  'open terminal',
  'open /bin/sh',
  'open https://example.com',
  'google https://evil.com',
  'google a;rm -rf /',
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

// Extra safe navigation shortcuts (allowActions-gated, show desktop on Windows only).
{
  assert.equal(matchFastIntent('find on page', { platform: 'win32', allowActions: false }), null);
  assert.equal(matchFastIntent('find on page', { platform: 'win32', allowActions: true })?.key, 'ctrl+f');
  assert.equal(matchFastIntent('focus address bar', { platform: 'darwin', allowActions: true })?.key, 'cmd+l');
  assert.equal(matchFastIntent('reset zoom', { platform: 'win32', allowActions: true })?.key, 'ctrl+0');
  assert.equal(matchFastIntent('show desktop', { platform: 'win32', allowActions: true })?.key, 'win+d');
  assert.equal(matchFastIntent('show desktop', { platform: 'darwin', allowActions: true }), null);
}

// Per-turn consumeToolCall dedupe ledger across all 4 tool families.
{
  let t = 1000;
  let shouldFail = false;
  const fp = createFastPath({
    platform: 'win32',
    allowActions: () => true,
    now: () => t,
    execute: async () => !shouldFail,
  });

  fp.newTurn();
  assert.equal(fp.feedPartial('mute'), true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fp.consumeToolCall('system_control', { action: 'volume_up' }), null, 'non-matching action returns null');
  assert.equal(fp.consumeToolCall('system_control', { action: 'volume_mute' })?.key, 'vol:mute');
  assert.equal(fp.consumeToolCall('system_control', { action: 'volume_mute' }), null, 'consumed only once');

  fp.newTurn();
  assert.equal(fp.feedPartial('new tab'), true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fp.consumeToolCall('media_control', { action: 'browser_new_tab' })?.key, 'ctrl+t');

  fp.newTurn();
  assert.equal(fp.feedPartial('scroll down'), true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fp.consumeToolCall('act_in_app', { steps: [{ do: 'scroll', direction: 'up' }] }), null);
  assert.equal(fp.consumeToolCall('act_in_app', { steps: [{ do: 'scroll', direction: 'down' }] })?.key, 'scroll:down');

  fp.newTurn();
  assert.equal(fp.feedPartial('open youtube'), true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fp.consumeToolCall('open', { target: 'https://www.youtube.com' })?.key, 'site:youtube');

  fp.newTurn();
  shouldFail = true;
  assert.equal(fp.feedPartial('volume up'), true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fp.consumeToolCall('system_control', { action: 'volume_up' }), null, 'failed fast-path allows fallback');

  shouldFail = false;
  fp.newTurn();
  assert.equal(fp.feedPartial('pause music'), true);
  await new Promise((r) => setTimeout(r, 5));
  t += 5000;
  assert.equal(fp.consumeToolCall('media_control', { action: 'play_pause' }), null, 'expired entry ignored');
  fp.newTurn();
  assert.equal(fp.consumeToolCall('media_control', { action: 'play_pause' }), null, 'cleared on newTurn');
  fp.newTurn();
  assert.equal(fp.feedPartial('media_control'), false);
  fp.clear();
}

{ // App launch voice phrases & system_control start_app dedupe
  assert.equal(matchFastIntent('start application spotify', { platform: 'win32' })?.target, 'Spotify');
  assert.equal(matchFastIntent('launch app cursor', { platform: 'win32' })?.target, 'Cursor');
  assert.equal(matchFastIntent('run vs code', { platform: 'win32' })?.target, 'code');
  let t = 5000;
  const fp = createFastPath({ platform: 'win32', allowActions: () => true, now: () => t, execute: async () => true });
  fp.newTurn();
  assert.equal(fp.feedPartial('start spotify'), true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(fp.consumeToolCall('system_control', { action: 'start_app', app: 'Spotify' })?.key, 'open:spotify');

  // "open brave browser" canonicalizes to open:brave, dedupes both open and start_app across newTurn() within 15 s, then expires.
  fp.newTurn();
  const braveIntent = matchFastIntent('open brave browser', { platform: 'win32' });
  assert.equal(braveIntent?.key, 'open:brave');
  assert.equal(fp.feedPartial('open brave browser'), true);
  await new Promise((r) => setTimeout(r, 5));
  fp.newTurn();
  assert.equal(fp.consumeToolCall('open', { target: 'Brave Browser' })?.key, 'open:brave');
  fp.newTurn();
  t += 14_000;
  assert.equal(fp.consumeToolCall('system_control', { action: 'start_app', app: 'Brave Browser' })?.key, 'open:brave');
  t += 2_000;
  assert.equal(fp.consumeToolCall('open', { target: 'Brave Browser' }), null, 'expired after 15 s');
  fp.clear();
}

{ // Broadened brightness/volume phrasings and instant quit positives/negatives
  assert.deepEqual(matchFastIntent('increase brightness', { platform: 'win32' })?.args, { action: 'brightness_up' });
  assert.deepEqual(matchFastIntent('turn brightness down', { platform: 'win32' })?.args, { action: 'brightness_down' });
  assert.deepEqual(matchFastIntent('brightness 80', { platform: 'win32' })?.args, { action: 'brightness_set', level: 80 });
  assert.deepEqual(matchFastIntent('turn the volume up', { platform: 'win32' })?.args, { action: 'volume_up' });

  for (const q of ['quit', 'quit jarvis', 'exit', 'shut down ultron', 'goodbye edith']) {
    assert.equal(matchFastIntent(q, { platform: 'win32' })?.kind, 'quit_jarvis', `should quit: ${q}`);
  }
  for (const bad of ['quit chrome', 'shut down the computer', "don't quit", 'should I quit?']) {
    assert.equal(matchFastIntent(bad, { platform: 'win32' }), null, `should not quit: ${bad}`);
  }
}

{ // Window management, focus/switch app, user folders, file find-and-open, dynamic installed app resolution
  assert.equal(matchFastIntent('maximize window', { platform: 'win32', allowActions: false }), null);
  assert.equal(matchFastIntent('maximize window', { platform: 'win32', allowActions: true })?.action, 'maximize');
  assert.equal(matchFastIntent('minimize', { platform: 'win32', allowActions: true })?.action, 'minimize');
  assert.equal(matchFastIntent('snap left', { platform: 'win32', allowActions: true })?.action, 'snap_left');
  assert.equal(matchFastIntent('snap window right', { platform: 'win32', allowActions: true })?.action, 'snap_right');

  assert.equal(matchFastIntent('switch to brave', { platform: 'win32' })?.kind, 'focus');
  assert.equal(matchFastIntent('focus whatsapp', { platform: 'win32' })?.target, 'WhatsApp');
  assert.equal(matchFastIntent('bring up discord', { platform: 'win32' })?.key, 'focus:discord');

  const dyn = (q) => (q === 'kdenlive' ? { name: 'Kdenlive', label: 'Kdenlive' } : null);
  assert.equal(matchFastIntent('open kdenlive', { platform: 'win32', resolveApp: dyn })?.target, 'Kdenlive');
  assert.equal(matchFastIntent('switch to kdenlive', { platform: 'win32', resolveApp: dyn })?.kind, 'focus');
  assert.equal(matchFastIntent('open terminal', { platform: 'win32', resolveApp: () => 'Terminal' }), null, 'denied apps never bypass via resolveApp');
  assert.equal(matchFastIntent('open settings', { platform: 'win32', resolveApp: () => 'Settings' }), null, 'ms-settings stays skipped on win32');

  const folderWin = matchFastIntent('open downloads', { platform: 'win32', home: 'C:\\Users\\test' });
  assert.equal(folderWin?.kind, 'open_folder');
  assert.equal(folderWin?.target, 'C:\\Users\\test\\Downloads');

  const folderPosix = matchFastIntent('open downloads', { platform: 'darwin', home: '/tmp/u' });
  assert.equal(folderPosix?.kind, 'open_folder');
  assert.equal(folderPosix?.target, '/tmp/u/Downloads');

  const latestPdf = matchFastIntent('open the latest pdf in downloads', { platform: 'win32' });
  assert.equal(latestPdf?.kind, 'open_file');
  assert.equal(latestPdf?.latest, true);
  assert.equal(latestPdf?.type, 'pdf');
  assert.equal(latestPdf?.folder, 'Downloads');

  const namedFile = matchFastIntent('open report.pdf', { platform: 'win32' });
  assert.equal(namedFile?.kind, 'open_file');
  assert.equal(namedFile?.query, 'report.pdf');

  const findAndOpen = matchFastIntent('go to file explorer and find invoice report and open it', { platform: 'win32' });
  assert.equal(findAndOpen?.kind, 'open_file');
  assert.equal(findAndOpen?.query, 'invoice report');

  const folderAndOpen = matchFastIntent('go to downloads and open latest pdf', { platform: 'win32' });
  assert.equal(folderAndOpen?.kind, 'open_file');
  assert.equal(folderAndOpen?.folder, 'Downloads');
  assert.equal(folderAndOpen?.latest, true);
  assert.equal(folderAndOpen?.type, 'pdf');

  assert.equal(matchFastIntent('find setup.exe and open it', { platform: 'win32' }), null, 'executables blocked on file fast-path');
  assert.equal(matchFastIntent('open whatsapp and send a message', { platform: 'win32' }), null, 'multi-clause messaging still rejected');

  // Dedupe across focus_window, open, find_file (tested with Windows home path)
  const fp = createFastPath({ platform: 'win32', allowActions: () => true, home: 'C:\\Users\\test', execute: async () => true });
  fp.newTurn();
  assert.equal(fp.feedPartial('switch to brave'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.consumeToolCall('focus_window', { target: 'Brave Browser', action: 'focus' })?.key, 'focus:brave');
  assert.equal(fp.consumeToolCall('open', { target: 'Brave' })?.key, 'focus:brave');

  fp.newTurn();
  assert.equal(fp.feedPartial('maximize window'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.consumeToolCall('focus_window', { target: 'front', action: 'maximize' })?.key, 'win:maximize');

  fp.newTurn();
  assert.equal(fp.feedPartial('open downloads'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.consumeToolCall('open', { target: 'Downloads' })?.key, 'folder:downloads');

  fp.newTurn();
  assert.equal(fp.feedPartial('open report.pdf'), true);
  await new Promise((r) => setTimeout(r, 270));
  assert.equal(fp.consumeToolCall('find_file', { query: 'report.pdf', open: true })?.key, 'file:q:report.pdf:any');
  fp.clear();

  // POSIX home also resolves and passes fast-path safety cleanly on every host OS.
  const fpPosix = createFastPath({ platform: 'darwin', allowActions: () => true, home: '/tmp/u', execute: async () => true });
  fpPosix.newTurn();
  assert.equal(fpPosix.feedPartial('open downloads'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fpPosix.consumeToolCall('open', { target: 'Downloads' })?.key, 'folder:downloads');
  fpPosix.clear();
}

// Fast-path tab switching (numbered, ordinal, last, named), safety gating, and dedupe.
{
  assert.equal(matchFastIntent('tab 2', { platform: 'win32', allowActions: false }), null, 'tab switch gated by allowActions');
  assert.deepEqual(matchFastIntent('tab 2', { platform: 'win32', allowActions: true })?.key, 'ctrl+2');
  assert.deepEqual(matchFastIntent('go to tab 5', { platform: 'darwin', allowActions: true })?.key, 'cmd+5');
  assert.deepEqual(matchFastIntent('switch to the third tab', { platform: 'win32', allowActions: true })?.key, 'ctrl+3');
  assert.deepEqual(matchFastIntent('last tab', { platform: 'win32', allowActions: true })?.key, 'ctrl+9');
  assert.deepEqual(matchFastIntent('first tab', { platform: 'darwin', allowActions: true })?.key, 'cmd+1');
  const named = matchFastIntent('switch to the youtube tab', { platform: 'win32', allowActions: true });
  assert.equal(named?.kind, 'switch_tab');
  assert.equal(named?.query, 'youtube');
  assert.equal(matchFastIntent('switch to new tab', { platform: 'win32', allowActions: true }), null, 'reserved "new" excluded from switch_tab');
  assert.equal(matchFastIntent('new tab', { platform: 'win32', allowActions: true })?.kind, 'shortcut');

  const fp = createFastPath({ platform: 'win32', allowActions: () => true, home: '/tmp/u', execute: async () => true });
  fp.newTurn();
  assert.equal(fp.feedPartial('go to tab 3'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.consumeToolCall('switch_tab', { tab: '3' })?.key, 'ctrl+3');

  fp.newTurn();
  assert.equal(fp.feedPartial('switch to github tab'), true);
  await new Promise((r) => setTimeout(r, 210));
  assert.equal(fp.consumeToolCall('act_in_app', { steps: [{ do: 'switch_tab', text: 'GitHub' }] })?.key, 'tab:github');
  fp.clear();
}

// Fast-path horizontal scroll (left/right) and dedupe.
{
  assert.equal(matchFastIntent('scroll left', { platform: 'win32', allowActions: false }), null, 'scroll left gated by allowActions');
  assert.equal(matchFastIntent('scroll left', { platform: 'win32', allowActions: true })?.direction, 'left');
  assert.equal(matchFastIntent('scroll right', { platform: 'darwin', allowActions: true })?.direction, 'right');

  const fp = createFastPath({ platform: 'win32', allowActions: () => true, home: '/tmp/u', execute: async () => true });
  fp.newTurn();
  assert.equal(fp.feedPartial('scroll left'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.consumeToolCall('act_in_app', { steps: [{ do: 'scroll', direction: 'left' }] })?.key, 'scroll:left');

  fp.newTurn();
  assert.equal(fp.feedPartial('scroll right'), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fp.consumeToolCall('act_in_app', { steps: [{ do: 'scroll', direction: 'right' }] })?.key, 'scroll:right');
  fp.clear();
}

// Fast-path read-only status queries, safe editing shortcuts, and 2-step safe chains.
{
  assert.equal(matchFastIntent('what time is it', { platform: 'win32' })?.topic, 'time');
  assert.equal(matchFastIntent("what's today's date", { platform: 'win32' })?.topic, 'date');
  assert.equal(matchFastIntent('battery status', { platform: 'win32' })?.topic, 'battery');
  assert.equal(matchFastIntent('what time is it in Tokyo', { platform: 'win32' }), null);

  assert.equal(matchFastIntent('copy', { platform: 'win32', allowActions: false }), null);
  assert.equal(matchFastIntent('copy that', { platform: 'win32', allowActions: true })?.key, 'ctrl+c');
  assert.equal(matchFastIntent('select all', { platform: 'darwin', allowActions: true })?.key, 'cmd+a');
  assert.equal(matchFastIntent('undo', { platform: 'win32', allowActions: true })?.key, 'ctrl+z');
  assert.equal(matchFastIntent('redo', { platform: 'win32', allowActions: true })?.key, 'ctrl+y');
  assert.equal(matchFastIntent('redo', { platform: 'darwin', allowActions: true })?.key, 'cmd+shift+z');
  assert.equal(matchFastIntent('press escape', { platform: 'win32', allowActions: true })?.key, 'escape');

  const openMax = matchFastIntent('open chrome and maximize', { platform: 'win32', allowActions: true });
  assert.equal(openMax?.kind, 'chain');
  assert.equal(openMax?.steps.length, 2);
  assert.equal(openMax?.steps[0].kind, 'open');
  assert.equal(openMax?.steps[1].action, 'maximize');

  const tabPause = matchFastIntent('switch to youtube tab and pause', { platform: 'win32', allowActions: true });
  assert.equal(tabPause?.kind, 'chain');
  assert.equal(tabPause?.steps[0].kind, 'switch_tab');
  assert.equal(tabPause?.steps[1].kind, 'media');

  assert.equal(matchFastIntent('mute and minimize', { platform: 'win32', allowActions: true })?.kind, 'chain');
  assert.equal(matchFastIntent('mute and minimize', { platform: 'win32', allowActions: false }), null);
  assert.equal(matchFastIntent('open chrome and maximize and mute', { platform: 'win32', allowActions: true }), null);
  assert.equal(matchFastIntent('open chrome and quit jarvis', { platform: 'win32', allowActions: true }), null);
  assert.equal(matchFastIntent('open chrome and open report.pdf', { platform: 'win32', allowActions: true }), null);
  assert.equal(matchFastIntent('google rust and maximize', { platform: 'win32', allowActions: true }), null);
  assert.equal(matchFastIntent('open chrome and open /bin/sh', { platform: 'win32', allowActions: true }), null);

  // Status cancellation when phrase grows + dynamic string ack
  const ran = [];
  const fp = createFastPath({
    platform: 'win32',
    allowActions: () => true,
    home: '/tmp/u',
    execute: async (intent) => {
      ran.push(intent.key);
      if (intent.kind === 'status' && intent.topic === 'battery') return 'Battery is at 84% (discharging).';
      return true;
    },
  });
  fp.newTurn();
  assert.equal(fp.feedPartial('what time is it'), true);
  assert.equal(fp.feedPartial('what time is it in Tokyo'), false);
  await new Promise((r) => setTimeout(r, 290));
  assert.equal(ran.length, 0, 'status:time cancelled when user specified a city');

  fp.newTurn();
  assert.equal(fp.feedPartial('battery status'), true);
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(fp.wasHandled('battery status')?.ack, 'Battery is at 84% (discharging).');
  assert.equal(fp.consumeToolCall('system_control', { action: 'battery' })?.key, 'status:battery');

  // Chain execution and independent per-step dedupe
  fp.newTurn();
  assert.equal(fp.feedPartial('open chrome and maximize'), true);
  await new Promise((r) => setTimeout(r, 270));
  assert.equal(fp.consumeToolCall('open', { target: 'chrome' })?.key, 'open:chrome');
  assert.equal(fp.consumeToolCall('focus_window', { target: 'front', action: 'maximize' })?.key, 'win:maximize');
  assert.equal(fp.consumeToolCall('focus_window', { target: 'front', action: 'maximize' }), null, 'second step consumed once');
  fp.clear();
}

{ // wasHandled() returns null when fast-path execution failed (ok === false).
  const fp = createFastPath({
    platform: 'win32',
    allowActions: () => true,
    home: '/tmp/u',
    execute: async () => false,
  });
  fp.newTurn();
  assert.equal(fp.feedPartial('mute'), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fp.wasHandled('mute'), null, 'failed fast-path intent is not treated as handled');
  fp.clear();
}

{ // Conversational game fast-path: direct "play val", music rejection, two-turn "I'm gonna play a game" -> "Valorant", companion parsing, and dedupe.
  const catalog = {
    val: { name: 'VALORANT', target: 'VALORANT' },
    valorant: { name: 'VALORANT', target: 'VALORANT' },
    gta: { name: 'Grand Theft Auto V', target: 'steam://rungameid/271590' },
  };
  const resolveGame = (q) => catalog[String(q).trim().toLowerCase()] ?? null;
  assert.equal(matchFastIntent('play val', { platform: 'win32', resolveGame })?.kind, 'launch_game');
  assert.equal(matchFastIntent('play Bohemian Rhapsody', { platform: 'win32', resolveGame }), null, 'non-game song never matches launch_game');
  assert.deepEqual(
    matchFastIntent('GTA with Discord and Spotify', { platform: 'win32', awaiting: 'game', resolveGame })?.companions,
    ['Discord', 'Spotify'],
  );

  const ran = [];
  const fp = createFastPath({
    platform: 'win32',
    allowActions: () => true,
    home: '/tmp/u',
    resolveGame,
    execute: async (intent) => {
      ran.push(intent);
      return `Launching ${intent.game} alongside Discord, sir.`;
    },
  });
  fp.noteUserUtterance("I'm gonna play a game");
  assert.equal(fp.pendingFollowUp(), 'game');
  fp.noteAssistantReply('Which game shall I launch, sir?');
  fp.newTurn();
  assert.equal(fp.feedPartial('Valorant'), true);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(ran.length, 1);
  assert.equal(ran[0].game, 'VALORANT');
  assert.equal(fp.pendingFollowUp(), null, 'follow-up cleared after launch');
  assert.equal(fp.wasHandled('Valorant')?.ack, 'Launching VALORANT alongside Discord, sir.');
  assert.equal(fp.consumeToolCall('launch_game', { game: 'valorant' })?.key, 'game:valorant');
  assert.equal(fp.consumeToolCall('open', { target: 'VALORANT' })?.key, 'game:valorant');

  // Companion dedupe on explicit companion launch.
  fp.newTurn();
  assert.equal(fp.feedPartial('play GTA with Discord and Spotify'), true);
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(fp.consumeToolCall('open', { target: 'Discord' })?.key, 'game:grand theft auto v');
  assert.equal(fp.consumeToolCall('open', { target: 'steam://rungameid/271590' })?.key, 'game:grand theft auto v');
  fp.clear();
}

console.log('fastpath tests: passed');
