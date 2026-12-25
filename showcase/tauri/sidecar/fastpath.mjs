// Sub-50 ms speculative local fast-path: executes unambiguous, strictly SAFE intents on partial transcripts
// (volume, mute, brightness, media, scroll, open allowlisted app, stop) before the user finishes speaking.
import { SAFE, checkFastPathAction } from './safety.mjs';

export const FAST_OPEN_APPS = {
  chrome: { darwin: 'Google Chrome', win32: 'chrome', linux: 'google-chrome', label: 'Chrome' },
  edge: { darwin: 'Microsoft Edge', win32: 'msedge', linux: 'microsoft-edge', label: 'Edge' },
  firefox: { darwin: 'Firefox', win32: 'firefox', linux: 'firefox', label: 'Firefox' },
  brave: { darwin: 'Brave Browser', win32: 'brave', linux: 'brave-browser', label: 'Brave' },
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
  whatsapp: { darwin: 'WhatsApp', win32: 'WhatsApp', linux: 'whatsapp', label: 'WhatsApp' },
  telegram: { darwin: 'Telegram', win32: 'Telegram', linux: 'telegram-desktop', label: 'Telegram' },
  teams: { darwin: 'Microsoft Teams', win32: 'Teams', linux: 'teams', label: 'Teams' },
  zoom: { darwin: 'zoom.us', win32: 'Zoom', linux: 'zoom', label: 'Zoom' },
  vlc: { darwin: 'VLC', win32: 'vlc', linux: 'vlc', label: 'VLC' },
  notion: { darwin: 'Notion', win32: 'Notion', linux: 'notion', label: 'Notion' },
  figma: { darwin: 'Figma', win32: 'Figma', linux: 'figma', label: 'Figma' },
  obsidian: { darwin: 'Obsidian', win32: 'Obsidian', linux: 'obsidian', label: 'Obsidian' },
  steam: { darwin: 'Steam', win32: 'steam', linux: 'steam', label: 'Steam' },
  word: { darwin: 'Microsoft Word', win32: 'winword', linux: 'libreoffice-writer', label: 'Word' },
  excel: { darwin: 'Microsoft Excel', win32: 'excel', linux: 'libreoffice-calc', label: 'Excel' },
  powerpoint: { darwin: 'Microsoft PowerPoint', win32: 'powerpnt', linux: 'libreoffice-impress', label: 'PowerPoint' },
  settings: { darwin: 'System Settings', win32: 'ms-settings:', linux: 'gnome-control-center', label: 'Settings' },
  paint: { darwin: 'Preview', win32: 'mspaint', linux: 'gimp', label: 'Paint' },
  postman: { darwin: 'Postman', win32: 'Postman', linux: 'postman', label: 'Postman' },
  cursor: { darwin: 'Cursor', win32: 'Cursor', linux: 'cursor', label: 'Cursor' },
  obs: { darwin: 'OBS', win32: 'obs64', linux: 'obs', label: 'OBS' },
  blender: { darwin: 'Blender', win32: 'blender', linux: 'blender', label: 'Blender' },
  photoshop: { darwin: 'Adobe Photoshop', win32: 'Photoshop', linux: 'gimp', label: 'Photoshop' },
  outlook: { darwin: 'Microsoft Outlook', win32: 'outlook', linux: 'thunderbird', label: 'Outlook' },
  docker: { darwin: 'Docker', win32: 'Docker Desktop', linux: 'docker-desktop', label: 'Docker Desktop' },
  'github desktop': { darwin: 'GitHub Desktop', win32: 'GitHubDesktop', linux: 'github-desktop', label: 'GitHub Desktop' },
  audacity: { darwin: 'Audacity', win32: 'audacity', linux: 'audacity', label: 'Audacity' },
  gimp: { darwin: 'GIMP', win32: 'gimp', linux: 'gimp', label: 'GIMP' },
  'epic games': { darwin: 'Epic Games Launcher', win32: 'EpicGamesLauncher', linux: 'heroic', label: 'Epic Games' },
};

export const FAST_OPEN_SITES = {
  youtube: { url: 'https://www.youtube.com/', label: 'YouTube' },
  github: { url: 'https://github.com/', label: 'GitHub' },
  gmail: { url: 'https://mail.google.com/', label: 'Gmail' },
  google: { url: 'https://www.google.com/', label: 'Google' },
  chatgpt: { url: 'https://chatgpt.com/', label: 'ChatGPT' },
  reddit: { url: 'https://www.reddit.com/', label: 'Reddit' },
  wikipedia: { url: 'https://en.wikipedia.org/', label: 'Wikipedia' },
  netflix: { url: 'https://www.netflix.com/', label: 'Netflix' },
  'google docs': { url: 'https://docs.google.com/', label: 'Google Docs' },
  'google drive': { url: 'https://drive.google.com/', label: 'Google Drive' },
  'google calendar': { url: 'https://calendar.google.com/', label: 'Google Calendar' },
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

const cleanQuery = (q) => {
  const s = String(q ?? '').trim();
  if (s.length < 2 || s.length > 80) return null;
  if (/[\x00-\x1f\x7f<>`\\|;]|https?:/i.test(s)) return null;
  return s;
};

/** Matches an unambiguous, single-clause imperative intent suitable for speculative execution. */
export function matchFastIntent(rawText, { platform = process.platform, allowActions = false } = {}) {
  const s = normalize(rawText);
  if (!s || s.length > 100) return null;
  // Never speculatively trigger on multi-clause utterances or negations/questions.
  if (/\b(and|then|but|or|after|before)\b/.test(s)) return null;
  if (/^(stop|cancel|abort|never mind|nevermind|hold on stop)$/.test(s)) {
    return { kind: 'stop', key: 'stop', label: 'Stopped', ack: 'Stopped.', debounceMs: 0 };
  }
  if (NEGATION_OR_QUESTION_RE.test(s) || /\?$/.test(String(rawText ?? '').trim())) return null;

  // Instant web searches (debounced so trailing words settle cleanly).
  let m;
  if ((m = /^(?:search\s+google\s+for|google)\s+(.+)$/.exec(s))) {
    const q = cleanQuery(m[1]);
    if (q) {
      return { kind: 'open', key: `search:google:${q}`, target: `https://www.google.com/search?q=${encodeURIComponent(q)}`, label: `Searching Google for ${q}`, ack: `Searching Google for ${q}.`, debounceMs: 280 };
    }
  }
  if ((m = /^(?:search\s+youtube\s+for|youtube\s+search)\s+(.+)$/.exec(s))) {
    const q = cleanQuery(m[1]);
    if (q) {
      return { kind: 'open', key: `search:youtube:${q}`, target: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, label: `Searching YouTube for ${q}`, ack: `Searching YouTube for ${q}.`, debounceMs: 280 };
    }
  }

  if (s.length > 64) return null;

  // Volume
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

  // Scroll & non-destructive navigation shortcuts (strictly gated on allowActions)
  if (allowActions) {
    if (/^(?:scroll\s+down|page\s+down)$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:down', direction: 'down', amount: s.startsWith('page') ? 8 : 5, label: 'Scroll down', ack: 'Scrolled down.', debounceMs: 0 };
    }
    if (/^(?:scroll\s+up|page\s+up)$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:up', direction: 'up', amount: s.startsWith('page') ? 8 : 5, label: 'Scroll up', ack: 'Scrolled up.', debounceMs: 0 };
    }
    const mod = platform === 'darwin' ? 'cmd' : 'ctrl';
    const shortcuts = [
      [/^new\s+tab$/, `${mod}+t`, 'New tab'],
      [/^next\s+tab$/, 'ctrl+tab', 'Next tab'],
      [/^(?:previous|prev)\s+tab$/, 'ctrl+shift+tab', 'Previous tab'],
      [/^reopen\s+tab$/, `${mod}+shift+t`, 'Reopened tab'],
      [/^(?:refresh|reload)(?:\s+page)?$/, `${mod}+r`, 'Refreshed'],
      [/^go\s+back$/, platform === 'darwin' ? 'cmd+[' : 'alt+left', 'Back'],
      [/^go\s+forward$/, platform === 'darwin' ? 'cmd+]' : 'alt+right', 'Forward'],
      [/^zoom\s+in$/, `${mod}+=`, 'Zoomed in'],
      [/^zoom\s+out$/, `${mod}+-`, 'Zoomed out'],
      [/^(?:reset\s+zoom|actual\s+size)$/, `${mod}+0`, 'Reset zoom'],
      [/^(?:find\s+on\s+page|find\s+in\s+page)$/, `${mod}+f`, 'Find on page'],
      [/^(?:(?:focus\s+)?address\s+bar|url\s+bar)$/, `${mod}+l`, 'Address bar'],
      ...(platform === 'win32' ? [[/^(?:show\s+desktop|minimize\s+all)$/, 'win+d', 'Show desktop']] : []),
      [/^(?:fullscreen|full\s+screen|exit\s+fullscreen|exit\s+full\s+screen)$/, platform === 'darwin' ? 'ctrl+cmd+f' : 'f11', 'Toggled fullscreen'],
      [/^(?:switch\s+window|next\s+window)$/, platform === 'darwin' ? 'cmd+tab' : 'alt+tab', 'Switched window'],
      [/^scroll\s+to\s+top$/, 'home', 'Scrolled to top'],
      [/^scroll\s+to\s+bottom$/, 'end', 'Scrolled to bottom'],
      [/^(?:toggle\s+captions|captions)$/, 'c', 'Toggled captions'],
    ];
    for (const [re, key, label] of shortcuts) {
      if (re.test(s)) {
        return { kind: 'shortcut', key, label, ack: `${label}.`, debounceMs: 0 };
      }
    }
  }

  // Open/start allowlisted app or website
  if ((m = /^(?:open|launch|start|run|go\s+to)\s+(?:(?:the\s+)?(?:app|application)\s+)?([a-z ]+)$/.exec(s))) {
    const key = m[1].trim();
    const site = FAST_OPEN_SITES[key];
    if (site) {
      return { kind: 'open', key: `site:${key}`, target: site.url, label: `Opening ${site.label}`, ack: `Opening ${site.label}.`, debounceMs: 0 };
    }
    const spec = FAST_OPEN_APPS[key];
    if (spec && spec[platform] && spec[platform] !== 'xdg-open' && !spec[platform].includes(':')) {
      return { kind: 'open', key: `open:${key}`, target: spec[platform], label: `Opening ${spec.label}`, ack: `Opening ${spec.label}.`, debounceMs: 0 };
    }
  }

  return null;
}

const DEDUPE_TTL_MS = 4500;
const MEDIA_SHORTCUT_ACTIONS = {
  browser_new_tab: ['ctrl+t', 'cmd+t'],
  browser_reload: ['ctrl+r', 'cmd+r'],
  browser_back: ['alt+left', 'cmd+['],
  browser_forward: ['alt+right', 'cmd+]'],
  browser_next_tab: ['ctrl+tab'],
  browser_prev_tab: ['ctrl+shift+tab'],
  browser_reopen_tab: ['ctrl+shift+t', 'cmd+shift+t'],
  browser_zoom_in: ['ctrl+=', 'cmd+='],
  browser_zoom_out: ['ctrl+-', 'cmd+-'],
  browser_fullscreen: ['f11', 'ctrl+cmd+f'],
  browser_find: ['ctrl+f', 'cmd+f'],
  browser_address_bar: ['ctrl+l', 'cmd+l'],
};

function normOpenTarget(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return '';
  if (/^https?:\/\//.test(s)) {
    try {
      const u = new URL(s);
      return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`;
    } catch {}
  }
  return s.replace(/\/+$/, '');
}

function matchesToolCall(intent, name, args) {
  if (name === 'system_control' && intent.kind === 'open' && args?.action === 'start_app') {
    const a = normOpenTarget(args?.app);
    return !!a && (a === normOpenTarget(intent.target) || `open:${a}` === intent.key);
  }
  if (name === 'system_control' && intent.kind === 'system') {
    if (args?.action !== intent.args?.action) return false;
    if (intent.args?.action === 'volume_set' || intent.args?.action === 'brightness_set') {
      return Number(args?.level) === intent.args?.level;
    }
    return true;
  }
  if (name === 'media_control') {
    if (intent.kind === 'media' && args?.action === intent.args?.action) return true;
    if (intent.kind === 'shortcut') {
      return (MEDIA_SHORTCUT_ACTIONS[args?.action] ?? []).includes(intent.key.toLowerCase());
    }
    return false;
  }
  if (name === 'open' && intent.kind === 'open') {
    const a = normOpenTarget(args?.target);
    return !!a && a === normOpenTarget(intent.target);
  }
  if (name === 'act_in_app' && Array.isArray(args?.steps) && args.steps.length === 1) {
    const step = args.steps[0];
    if (step?.do === 'scroll' && intent.kind === 'scroll') {
      return (step.direction || 'down') === intent.direction;
    }
    if (step?.do === 'key' && intent.kind === 'shortcut') {
      return String(step.key || '').toLowerCase() === intent.key.toLowerCase();
    }
  }
  return false;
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
  let recent = [];
  let pendingTimer = null;
  let pendingKey = null;
  let lastExecuted = null;

  function cancelPending() {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
    pendingKey = null;
  }

  function clear() {
    cancelPending();
    recent = [];
  }

  function newTurn() {
    turnId++;
    firedKeys = new Set();
    recent = [];
    lastExecuted = null;
    cancelPending();
  }

  function runIntent(intent, rawText, myTurn) {
    if (myTurn !== turnId || firedKeys.has(intent.key)) return;
    firedKeys.add(intent.key);
    const entry = { turnId: myTurn, intent, label: intent.label, ack: intent.ack, at: now(), used: false, ok: true };
    recent.push(entry);
    lastExecuted = { turnId: myTurn, intent, key: intent.key, label: intent.label, ack: intent.ack, rawText, at: entry.at };
    const startAt = entry.at;
    Promise.resolve()
      .then(() => execute(intent))
      .then((res) => {
        const ok = res !== false;
        entry.ok = ok;
        onExecuted({ intent, label: intent.label, ack: intent.ack, ms: now() - startAt, ok, rawText });
      })
      .catch(() => {
        entry.ok = false;
        onExecuted({ intent, label: intent.label, ack: intent.ack, ms: now() - startAt, ok: false, rawText });
      });
  }

  function feedPartial(text) {
    if (!enabled()) return false;
    const intent = matchFastIntent(text, { platform, allowActions: !!allowActions() });
    if (!intent) {
      // If user kept speaking into a longer sentence, cancel any pending debounced numeric command.
      if (pendingTimer && String(text ?? '').trim().length > 28) cancelPending();
      return false;
    }
    const verdict = checkFastPathAction(intent, home);
    if (verdict.level !== SAFE) return false;
    if (firedKeys.has(intent.key)) return false;

    const myTurn = turnId;
    if (intent.debounceMs > 0) {
      cancelPending();
      pendingKey = intent.key;
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        pendingKey = null;
        runIntent(intent, text, myTurn);
      }, intent.debounceMs);
      return true;
    }
    if (pendingKey && pendingKey !== intent.key) cancelPending();
    runIntent(intent, text, myTurn);
    return true;
  }

  function consumeToolCall(name, args) {
    const t = now();
    for (const entry of recent) {
      if (entry.turnId !== turnId || entry.used || !entry.ok) continue;
      if (t - entry.at > DEDUPE_TTL_MS) continue;
      if (matchesToolCall(entry.intent, name, args)) {
        entry.used = true;
        return { label: entry.label, ack: entry.ack, key: entry.intent.key };
      }
    }
    return null;
  }

  function wasHandled(finalText) {
    if (!lastExecuted || lastExecuted.turnId !== turnId) return null;
    const intent = matchFastIntent(finalText, { platform, allowActions: !!allowActions() });
    if (!intent || intent.key !== lastExecuted.key) return null;
    return lastExecuted;
  }

  return { newTurn, feedPartial, consumeToolCall, wasHandled, clear, get lastExecuted() { return lastExecuted; } };
}
