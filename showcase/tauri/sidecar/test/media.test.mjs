// Media playback, YouTube/Spotify search, and browser shortcut tests. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { browserShortcutFor, createMediaController, createMediaTools, extractFirstYoutubeVideoId } from '../media.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Schema & Live declarations: flat, no string formats.
{
  const ctrl = createMediaController({ openTarget: async () => {} });
  const tools = createMediaTools({ controller: ctrl, ask: async () => 'yes', isYes: () => true });
  assert.equal(hasFormat(resolveToolSchema(tools[0])), false, 'media_control has no string format');
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['media_control']);
}

// extractFirstYoutubeVideoId.
{
  assert.equal(extractFirstYoutubeVideoId('..."videoId":"dQw4w9WgXcQ"...'), 'dQw4w9WgXcQ');
  assert.equal(extractFirstYoutubeVideoId('..."videoId": "abc_123-XYZ"...'), 'abc_123-XYZ');
  assert.equal(extractFirstYoutubeVideoId('{"videoId":"short"}'), null);
  assert.equal(extractFirstYoutubeVideoId('no video here'), null);
}

// youtube_play resolves first video ID and falls back to search URL on fetch failure.
{
  const opened = [];
  const ctrl = createMediaController({
    openTarget: async (u) => opened.push(u),
    guard: async () => ({ level: 'safe' }),
    fetch: async () => ({ ok: true, text: async () => 'var x = {"videoId":"AbCdEf12345"};' }),
  });
  await ctrl.playMusic({ service: 'youtube', query: 'hans zimmer time' });
  assert.equal(opened.at(-1), 'https://www.youtube.com/watch?v=AbCdEf12345');

  const fallbackCtrl = createMediaController({
    openTarget: async (u) => opened.push(u),
    guard: async () => ({ level: 'safe' }),
    fetch: async () => { throw new Error('network down'); },
  });
  await fallbackCtrl.playMusic({ service: 'youtube', query: 'lofi hip hop' });
  assert.equal(opened.at(-1), 'https://www.youtube.com/results?search_query=lofi%20hip%20hop');

  await ctrl.playMusic({ service: 'spotify', query: 'daft punk' });
  assert.equal(opened.at(-1), 'https://open.spotify.com/search/daft%20punk');
}

// System media keys across win32, linux, darwin.
{
  const winCalls = [];
  const win = createMediaController({ platform: 'win32', openTarget: async () => {}, exec: async (c, a, o) => { winCalls.push({ c, a, o }); return { err: null, stdout: 'ok', stderr: '' }; } });
  await win.mediaKey('play_pause');
  assert.equal(winCalls[0].o.env.JARVIS_MEDIA_VK, String(0xB3));

  const linuxCalls = [];
  const linux = createMediaController({ platform: 'linux', openTarget: async () => {}, exec: async (c, a) => { linuxCalls.push([c, ...a]); return { err: null, stdout: '', stderr: '' }; } });
  await linux.mediaKey('next');
  assert.deepEqual(linuxCalls[0], ['playerctl', 'next']);

  const macCalls = [];
  const mac = createMediaController({ platform: 'darwin', openTarget: async () => {}, exec: async (c, a) => { macCalls.push([c, ...a]); return { err: null, stdout: '', stderr: '' }; } });
  await mac.mediaKey('previous');
  assert.equal(macCalls[0][0], 'osascript');
  assert.match(macCalls[0][2], /previous track/);
}

// Shortcuts, allowActions gating, and confirmation on browser_close_tab.
{
  assert.equal(browserShortcutFor('browser_new_tab', 'win32'), 'ctrl+t');
  assert.equal(browserShortcutFor('browser_new_tab', 'darwin'), 'cmd+t');
  assert.equal(browserShortcutFor('browser_back', 'darwin'), 'cmd+[');
  assert.equal(browserShortcutFor('browser_back', 'win32'), 'alt+left');

  const handCalls = [];
  const ctrl = createMediaController({
    platform: 'win32',
    openTarget: async () => {},
    hands: async (cmd, arg) => handCalls.push({ cmd, arg }),
  });
  let allow = false;
  let asks = 0;
  let answer = 'no';
  const [tool] = createMediaTools({
    controller: ctrl,
    allowActions: () => allow,
    skipAllow: () => false,
    ask: async () => { asks++; return answer; },
    isYes: (x) => x === 'yes',
    userName: 'Alex',
  });
  await assert.rejects(tool.execute({ action: 'browser_new_tab' }), /Allow actions is off/);
  allow = true;
  await tool.execute({ action: 'browser_new_tab' });
  assert.deepEqual(handCalls[0], { cmd: 'act', arg: { target: 'front', steps: [{ do: 'key', key: 'ctrl+t' }] } });
  await assert.rejects(tool.execute({ action: 'browser_close_tab' }), /Alex said no/);
  assert.equal(asks, 1);
  answer = 'yes';
  await tool.execute({ action: 'browser_close_tab' });
  assert.equal(asks, 2);
  assert.deepEqual(handCalls[1], { cmd: 'act', arg: { target: 'front', steps: [{ do: 'key', key: 'ctrl+w' }] } });
}

console.log('media tests: passed');
