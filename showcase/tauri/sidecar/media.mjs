// Media playback keys, music search/play on YouTube and Spotify, and YouTube/browser tab shortcuts.
// Every action passes through safety.mjs checkMediaAction; outbound fetches pass through checkFetch.
import { z } from 'zod';
import { ASK, BLOCK, checkFetch, checkMediaAction } from './safety.mjs';
import { run } from './tools.mjs';

const WIN_MEDIA_VK = {
  play_pause: 0xB3,
  next: 0xB0,
  previous: 0xB1,
  stop: 0xB2,
};

const LINUX_PLAYERCTL = {
  play_pause: 'play-pause',
  next: 'next',
  previous: 'previous',
  stop: 'stop',
};

const LINUX_XDOTOOL = {
  play_pause: 'XF86AudioPlay',
  next: 'XF86AudioNext',
  previous: 'XF86AudioPrev',
  stop: 'XF86AudioStop',
};

const MAC_MEDIA_CMD = {
  play_pause: 'playpause',
  next: 'next track',
  previous: 'previous track',
  stop: 'stop',
};

const WIN_MEDIA_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class JarvisMedia {',
  '  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);',
  '  public static void Tap(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }',
  '}',
  '"@',
  '[JarvisMedia]::Tap([byte][int]$env:JARVIS_MEDIA_VK)',
  'Write-Output "ok"',
].join('\n');

const SHORTCUT_ACTIONS = new Set([
  'youtube_mute', 'youtube_fullscreen', 'youtube_captions', 'youtube_seek_forward', 'youtube_seek_backward',
  'browser_new_tab', 'browser_close_tab', 'browser_next_tab', 'browser_prev_tab', 'browser_reopen_tab',
  'browser_refresh', 'browser_back', 'browser_forward', 'browser_zoom_in', 'browser_zoom_out',
  'browser_fullscreen', 'browser_private_window',
]);

/** Extract the first valid 11-character YouTube videoId from search HTML, or null. */
export function extractFirstYoutubeVideoId(html) {
  const m = /"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/.exec(String(html ?? ''));
  return m ? m[1] : null;
}

/** Map a browser or YouTube shortcut action to its OS key chord string for the hands helper. */
export function browserShortcutFor(action, platform = process.platform) {
  const mod = platform === 'darwin' ? 'cmd' : 'ctrl';
  switch (action) {
    case 'browser_new_tab': return `${mod}+t`;
    case 'browser_close_tab': return `${mod}+w`;
    case 'browser_next_tab': return 'ctrl+tab';
    case 'browser_prev_tab': return 'ctrl+shift+tab';
    case 'browser_reopen_tab': return `${mod}+shift+t`;
    case 'browser_refresh': return `${mod}+r`;
    case 'browser_back': return platform === 'darwin' ? 'cmd+[' : 'alt+left';
    case 'browser_forward': return platform === 'darwin' ? 'cmd+]' : 'alt+right';
    case 'browser_zoom_in': return `${mod}+=`;
    case 'browser_zoom_out': return `${mod}+-`;
    case 'browser_fullscreen': return platform === 'darwin' ? 'ctrl+cmd+f' : 'f11';
    case 'browser_private_window': return `${mod}+shift+n`;
    case 'youtube_mute': return 'm';
    case 'youtube_fullscreen': return 'f';
    case 'youtube_captions': return 'c';
    case 'youtube_seek_forward': return 'l';
    case 'youtube_seek_backward': return 'j';
    default: return null;
  }
}

export function createMediaController({
  exec = run,
  fetch: doFetch = (...a) => fetch(...a),
  guard = checkFetch,
  openTarget,
  hands = null,
  fastHands = null,
  winWorker = null,
  platform = process.platform,
} = {}) {
  async function mediaKey(action) {
    if (platform === 'win32') {
      const vk = WIN_MEDIA_VK[action];
      if (!vk) throw new Error(`Unknown media key "${action}".`);
      if (fastHands) {
        const f = await fastHands(['vk', action]).catch(() => null);
        if (f?.ok) return `Sent media key: ${action.replace('_', ' ')}.`;
      }
      if (winWorker) {
        const w = await winWorker.call('media_vk', { vk }).catch(() => null);
        if (w?.ok) return `Sent media key: ${action.replace('_', ' ')}.`;
      }
      const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_MEDIA_SCRIPT], {
        env: { ...process.env, JARVIS_MEDIA_VK: String(vk) },
      });
      if (r.err) throw new Error(r.stderr.trim() || `Could not send media key (${action}).`);
      return `Sent media key: ${action.replace('_', ' ')}.`;
    }
    if (platform === 'darwin') {
      const cmd = MAC_MEDIA_CMD[action];
      const script = [
        `if application "Spotify" is running then`,
        `  tell application "Spotify" to ${cmd}`,
        `else if application "Music" is running then`,
        `  tell application "Music" to ${cmd}`,
        `else`,
        `  return "none"`,
        `end if`,
      ].join('\n');
      const r = await exec('osascript', ['-e', script]);
      if (r.err) throw new Error(r.stderr.trim() || `Could not control media (${action}).`);
      if (r.stdout.trim() === 'none') return 'Neither Spotify nor Music is running right now.';
      return `Sent ${action.replace('_', ' ')} to active player.`;
    }
    // Linux: playerctl first, xdotool fallback
    let r = await exec('playerctl', [LINUX_PLAYERCTL[action]]);
    if (!r.err) return `Sent media command: ${action.replace('_', ' ')}.`;
    r = await exec('xdotool', ['key', LINUX_XDOTOOL[action]]);
    if (r.err) throw new Error(r.stderr.trim() || 'Could not control media (need playerctl or xdotool).');
    return `Sent media key: ${action.replace('_', ' ')}.`;
  }

  async function youtubeSearch(query) {
    const q = String(query ?? '').trim();
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
    await openTarget(url);
    return `Opened YouTube search for "${q}".`;
  }

  async function playMusic({ service = 'youtube', query }) {
    const q = String(query ?? '').trim();
    const svc = String(service || 'youtube').trim().toLowerCase();
    if (svc === 'spotify') {
      const url = `https://open.spotify.com/search/${encodeURIComponent(q)}`;
      await openTarget(url);
      return `Opened Spotify search for "${q}".`;
    }
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
    try {
      const v = await guard(searchUrl);
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
      const res = await doFetch(searchUrl, {
        signal: AbortSignal.timeout(5000),
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (res.ok) {
        const html = await res.text();
        const id = extractFirstYoutubeVideoId(html);
        if (id) {
          const watchUrl = `https://www.youtube.com/watch?v=${id}`;
          await openTarget(watchUrl);
          return `Opened "${q}" on YouTube.`;
        }
      }
    } catch (err) {
      if (/^Blocked for safety:/.test(err?.message ?? '')) throw err;
    }
    await openTarget(searchUrl);
    return `Opened YouTube search for "${q}".`;
  }

  async function shortcut(action) {
    const key = browserShortcutFor(action, platform);
    if (!key) throw new Error(`Unknown shortcut action "${action}".`);
    if (platform === 'win32' && fastHands) {
      const f = await fastHands(['key-fast', key]).catch(() => null);
      if (f?.ok) return `Pressed ${key} (${action.replace(/_/g, ' ')}).`;
    }
    if (!hands) {
      throw new Error('Browser and YouTube shortcuts require the desktop hands helper. Use open or system media keys instead.');
    }
    await hands('act', JSON.stringify({ steps: [{ do: 'key', key }] }));
    return `Pressed ${key} (${action.replace(/_/g, ' ')}).`;
  }

  return { mediaKey, playMusic, youtubeSearch, shortcut };
}

export function createMediaTools({
  controller,
  ask,
  isYes,
  allowActions = () => false,
  skipAllow = () => false,
  userName = 'the user',
} = {}) {
  return [{
    name: 'media_control',
    description: 'Control system media playback (play/pause, next, previous, stop), play music on YouTube or Spotify, search YouTube, or send YouTube/browser tab shortcuts to the active window.',
    parameters: z.object({
      action: z.enum([
        'play_pause', 'next', 'previous', 'stop',
        'play_music', 'youtube_play', 'youtube_search',
        'youtube_mute', 'youtube_fullscreen', 'youtube_captions', 'youtube_seek_forward', 'youtube_seek_backward',
        'browser_new_tab', 'browser_close_tab', 'browser_next_tab', 'browser_prev_tab', 'browser_reopen_tab',
        'browser_refresh', 'browser_back', 'browser_forward', 'browser_zoom_in', 'browser_zoom_out',
        'browser_fullscreen', 'browser_private_window',
      ]),
      service: z.enum(['youtube', 'spotify']).optional(),
      query: z.string().optional(),
    }),
    execute: async ({ action, service, query }, ctx) => {
      const v = checkMediaAction({ action, service, query });
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
      if (SHORTCUT_ACTIONS.has(action) && !allowActions()) {
        throw new Error(`Allow actions is off, so I can't send shortcuts to the active window. Ask ${userName} to turn on Allow actions in Settings.`);
      }
      if (v.level === ASK && (v.always || !skipAllow())) {
        const ans = await ask({ placeholder: v.reason, choices: ['Allow', "Don't allow"] }, ctx?.signal);
        if (!isYes(ans)) throw new Error(`${userName} said no, so I didn't run ${action}.`);
      }
      if (action in WIN_MEDIA_VK) return controller.mediaKey(action);
      if (action === 'play_music') return controller.playMusic({ service: service || 'youtube', query });
      if (action === 'youtube_play') return controller.playMusic({ service: 'youtube', query });
      if (action === 'youtube_search') return controller.youtubeSearch(query);
      return controller.shortcut(action);
    },
  }];
}
