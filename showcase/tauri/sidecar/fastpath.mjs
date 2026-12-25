// Sub-50 ms speculative local fast-path: executes unambiguous, strictly SAFE intents on partial transcripts
// (volume, mute, brightness, media, scroll, open allowlisted app, stop) before the user finishes speaking.
import { SAFE, checkFastPathAction } from './safety.mjs';

export const FAST_OPEN_APPS = {
  chrome: { darwin: 'Google Chrome', win32: 'chrome', linux: 'google-chrome', label: 'Chrome' },
  browser: { darwin: 'Safari', win32: 'msedge', linux: 'xdg-open', label: 'Browser' },
  spotify: { darwin: 'Spotify', win32: 'Spotify', linux: 'spotify', label: 'Spotify' },
  calculator: { darwin: 'Calculator', win32: 'calc', linux: 'gnome-calculator', label: 'Calculator' },
  calc: { darwin: 'Calculator', win32: 'calc', linux: 'gnome-calculator', label: 'Calculator' },
  notepad: { darwin: 'Notes', win32: 'notepad', linux: 'gedit', label: 'Notepad' },
  notes: { darwin: 'Notes', win32: 'notepad', linux: 'gnome-text-editor', label: 'Notes' },
  vscode: { darwin: 'Visual Studio Code', win32: 'code', linux: 'code', label: 'VS Code' },
  'vs code': { darwin: 'Visual Studio Code', win32: 'code', linux: 'code', label: 'VS Code' },
  code: { darwin: 'Visual Studio Code', win32: 'code', linux: 'code', label: 'VS Code' },
  files: { darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'Files' },
  explorer: { darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'Explorer' },
  finder: { darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'Finder' },
  calendar: { darwin: 'Calendar', win32: 'outlookcal', linux: 'gnome-calendar', label: 'Calendar' },
  mail: { darwin: 'Mail', win32: 'outlookmail', linux: 'thunderbird', label: 'Mail' },
  slack: { darwin: 'Slack', win32: 'Slack', linux: 'slack', label: 'Slack' },
  discord: { darwin: 'Discord', win32: 'Discord', linux: 'discord', label: 'Discord' },
};

const NEGATION_OR_QUESTION_RE = /\b(don'?t|do not|never|not|no|won'?t|shouldn'?t|wouldn'?t|what|why|how|when|where|who|which|if|whether|did|does|is|are|was|were|should|could i|would)\b/i;

function normalize(raw) {
  let s = String(raw ?? '').toLowerCase().trim();
  s = s.replace(/[.,!?]+$/g, '').replace(/\s+/g, ' ');
  s = s.replace(/^(?:hey\s+jarvis|ok(?:ay)?\s+jarvis|jarvis)[,\s]+/i, '');
  s = s.replace(/^(?:please|can you|could you|just)\s+/i, '');
  s = s.replace(/\s+please$/i, '').trim();
  return s;
}

/** Matches an unambiguous, single-clause imperative intent suitable for speculative execution. */
export function matchFastIntent(rawText, { platform = process.platform, allowActions = false } = {}) {
  const s = normalize(rawText);
  if (!s || s.length > 64) return null;
  // Never speculatively trigger on multi-clause utterances or negations/questions.
  if (/\b(and|then|but|or|after|before)\b/.test(s)) return null;
  if (/^(stop|cancel|abort|never mind|nevermind|hold on stop)$/.test(s)) {
    return { kind: 'stop', key: 'stop', label: 'Stopped', ack: 'Stopped.', debounceMs: 0 };
  }
  if (NEGATION_OR_QUESTION_RE.test(s) || /\?$/.test(String(rawText ?? '').trim())) return null;

  // Volume
  let m;
  if ((m = /^(?:set\s+)?(?:the\s+)?volume(?:\s+level)?(?:\s+to)?\s+(\d{1,3})\s*%?$/.exec(s))) {
    const level = Number(m[1]);
    if (level >= 0 && level <= 100) {
      return { kind: 'system', key: `vol:${level}`, args: { action: 'volume_set', level }, label: `Volume ${level}%`, ack: `Volume set to ${level}%.`, debounceMs: 220 };
    }
  }
  if (/^(?:turn\s+up\s+(?:the\s+)?volume|volume\s+up|louder|increase\s+(?:the\s+)?volume)$/.test(s)) {
    return { kind: 'system', key: 'vol:up', args: { action: 'volume_up' }, label: 'Volume up', ack: 'Turned the volume up.', debounceMs: 0 };
  }
  if (/^(?:turn\s+down\s+(?:the\s+)?volume|volume\s+down|quieter|decrease\s+(?:the\s+)?volume|softer)$/.test(s)) {
    return { kind: 'system', key: 'vol:down', args: { action: 'volume_down' }, label: 'Volume down', ack: 'Turned the volume down.', debounceMs: 0 };
  }
  if (/^(?:mute|mute\s+(?:the\s+)?(?:volume|audio|sound))$/.test(s)) {
    return { kind: 'system', key: 'vol:mute', args: { action: 'volume_mute' }, label: 'Muted audio', ack: 'Muted.', debounceMs: 0 };
  }
  if (/^(?:unmute|unmute\s+(?:the\s+)?(?:volume|audio|sound))$/.test(s)) {
    return { kind: 'system', key: 'vol:unmute', args: { action: 'volume_unmute' }, label: 'Unmuted audio', ack: 'Unmuted.', debounceMs: 0 };
  }

  // Brightness
  if ((m = /^(?:set\s+)?(?:the\s+)?brightness(?:\s+level)?(?:\s+to)?\s+(\d{1,3})\s*%?$/.exec(s))) {
    const level = Number(m[1]);
    if (level >= 0 && level <= 100) {
      return { kind: 'system', key: `bri:${level}`, args: { action: 'brightness_set', level }, label: `Brightness ${level}%`, ack: `Brightness set to ${level}%.`, debounceMs: 220 };
    }
  }
  if (/^(?:brightness\s+up|turn\s+up\s+(?:the\s+)?brightness|brighter|increase\s+(?:the\s+)?brightness)$/.test(s)) {
    return { kind: 'system', key: 'bri:up', args: { action: 'brightness_up' }, label: 'Brightness up', ack: 'Turned brightness up.', debounceMs: 0 };
  }
  if (/^(?:brightness\s+down|turn\s+down\s+(?:the\s+)?brightness|dimmer|decrease\s+(?:the\s+)?brightness)$/.test(s)) {
    return { kind: 'system', key: 'bri:down', args: { action: 'brightness_down' }, label: 'Brightness down', ack: 'Turned brightness down.', debounceMs: 0 };
  }

  // Media
  if (/^(?:pause(?:\s+(?:the\s+)?(?:music|audio|song|track|playback))?|resume(?:\s+(?:the\s+)?(?:music|audio|song|track|playback))?|play\s+(?:the\s+)?music)$/.test(s)) {
    return { kind: 'media', key: 'media:play_pause', args: { action: 'play_pause' }, label: 'Play/pause media', ack: 'Done.', debounceMs: 0 };
  }
  if (/^(?:next\s+(?:song|track)|skip(?:\s+(?:this\s+)?(?:song|track))?)$/.test(s)) {
    return { kind: 'media', key: 'media:next', args: { action: 'next' }, label: 'Next track', ack: 'Skipped.', debounceMs: 0 };
  }
  if (/^(?:previous\s+(?:song|track)|last\s+(?:song|track)|go\s+back\s+a\s+(?:song|track))$/.test(s)) {
    return { kind: 'media', key: 'media:prev', args: { action: 'previous' }, label: 'Previous track', ack: 'Previous track.', debounceMs: 0 };
  }

  // Scroll (gated on allowActions)
  if (allowActions) {
    if (/^(?:scroll\s+down|page\s+down)$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:down', direction: 'down', amount: s.startsWith('page') ? 8 : 5, label: 'Scroll down', ack: 'Scrolled down.', debounceMs: 0 };
    }
    if (/^(?:scroll\s+up|page\s+up)$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:up', direction: 'up', amount: s.startsWith('page') ? 8 : 5, label: 'Scroll up', ack: 'Scrolled up.', debounceMs: 0 };
    }
  }

  // Open allowlisted app
  if ((m = /^(?:open|launch|start)\s+([a-z ]+)$/.exec(s))) {
    const appKey = m[1].trim();
    const spec = FAST_OPEN_APPS[appKey];
    if (spec && spec[platform] && spec[platform] !== 'xdg-open') {
      return { kind: 'open', key: `open:${appKey}`, target: spec[platform], label: `Opening ${spec.label}`, ack: `Opening ${spec.label}.`, debounceMs: 0 };
    }
  }

  return null;
}

export function createFastPath({
  enabled = () => true,
  allowActions = () => false,
  platform = process.platform,
  home,
  execute,
  onExecuted = () => {},
  now = Date.now,
} = {}) {
  let turnId = 0;
  let firedKeys = new Set();
  let pendingTimer = null;
  let pendingKey = null;
  let lastExecuted = null;

  function clear() {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
    pendingKey = null;
  }

  function newTurn() {
    turnId++;
    firedKeys = new Set();
    lastExecuted = null;
    clear();
  }

  function runIntent(intent, rawText, myTurn) {
    if (myTurn !== turnId || firedKeys.has(intent.key)) return;
    firedKeys.add(intent.key);
    lastExecuted = { turnId: myTurn, intent, key: intent.key, label: intent.label, ack: intent.ack, rawText, at: now() };
    const startAt = now();
    Promise.resolve()
      .then(() => execute(intent))
      .then((res) => onExecuted({ intent, label: intent.label, ack: intent.ack, ms: now() - startAt, ok: res !== false, rawText }))
      .catch(() => onExecuted({ intent, label: intent.label, ack: intent.ack, ms: now() - startAt, ok: false, rawText }));
  }

  function feedPartial(text) {
    if (!enabled()) return false;
    const intent = matchFastIntent(text, { platform, allowActions: !!allowActions() });
    if (!intent) {
      // If user kept speaking into a longer sentence, cancel any pending debounced numeric command.
      if (pendingTimer && String(text ?? '').trim().length > 28) clear();
      return false;
    }
    const verdict = checkFastPathAction(intent, home);
    if (verdict.level !== SAFE) return false;
    if (firedKeys.has(intent.key)) return false;

    const myTurn = turnId;
    if (intent.debounceMs > 0) {
      clear();
      pendingKey = intent.key;
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        pendingKey = null;
        runIntent(intent, text, myTurn);
      }, intent.debounceMs);
      return true;
    }
    if (pendingKey && pendingKey !== intent.key) clear();
    runIntent(intent, text, myTurn);
    return true;
  }

  function wasHandled(finalText) {
    if (!lastExecuted || lastExecuted.turnId !== turnId) return null;
    const intent = matchFastIntent(finalText, { platform, allowActions: !!allowActions() });
    if (!intent || intent.key !== lastExecuted.key) return null;
    return lastExecuted;
  }

  return { newTurn, feedPartial, wasHandled, clear, get lastExecuted() { return lastExecuted; } };
}
