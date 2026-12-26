// Sub-50 ms speculative local fast-path: executes unambiguous, strictly SAFE intents on partial transcripts
// (volume, mute, brightness, media, scroll, open allowlisted app, stop) before the user finishes speaking.
import { SAFE, checkFastPathAction } from './safety.mjs';

export const FAST_OPEN_APPS = {
  chrome: { canon: 'chrome', darwin: 'Google Chrome', win32: 'chrome', linux: 'google-chrome', label: 'Chrome' },
  'google chrome': { canon: 'chrome', darwin: 'Google Chrome', win32: 'chrome', linux: 'google-chrome', label: 'Chrome' },
  edge: { canon: 'edge', darwin: 'Microsoft Edge', win32: 'msedge', linux: 'microsoft-edge', label: 'Edge' },
  'microsoft edge': { canon: 'edge', darwin: 'Microsoft Edge', win32: 'msedge', linux: 'microsoft-edge', label: 'Edge' },
  firefox: { canon: 'firefox', darwin: 'Firefox', win32: 'firefox', linux: 'firefox', label: 'Firefox' },
  'mozilla firefox': { canon: 'firefox', darwin: 'Firefox', win32: 'firefox', linux: 'firefox', label: 'Firefox' },
  brave: { canon: 'brave', darwin: 'Brave Browser', win32: 'brave', linux: 'brave-browser', label: 'Brave' },
  'brave browser': { canon: 'brave', darwin: 'Brave Browser', win32: 'brave', linux: 'brave-browser', label: 'Brave' },
  browser: { canon: 'browser', darwin: 'Safari', win32: 'msedge', linux: 'xdg-open', label: 'Browser' },
  spotify: { canon: 'spotify', darwin: 'Spotify', win32: 'Spotify', linux: 'spotify', label: 'Spotify' },
  calculator: { canon: 'calculator', darwin: 'Calculator', win32: 'calc', linux: 'gnome-calculator', label: 'Calculator' },
  calc: { canon: 'calculator', darwin: 'Calculator', win32: 'calc', linux: 'gnome-calculator', label: 'Calculator' },
  notepad: { canon: 'notepad', darwin: 'Notes', win32: 'notepad', linux: 'gedit', label: 'Notepad' },
  notes: { canon: 'notes', darwin: 'Notes', win32: 'notepad', linux: 'gnome-text-editor', label: 'Notes' },
  vscode: { canon: 'vscode', darwin: 'Visual Studio Code', win32: 'code', linux: 'code', label: 'VS Code' },
  'vs code': { canon: 'vscode', darwin: 'Visual Studio Code', win32: 'code', linux: 'code', label: 'VS Code' },
  'visual studio code': { canon: 'vscode', darwin: 'Visual Studio Code', win32: 'code', linux: 'code', label: 'VS Code' },
  code: { canon: 'vscode', darwin: 'Visual Studio Code', win32: 'code', linux: 'code', label: 'VS Code' },
  files: { canon: 'files', darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'Files' },
  explorer: { canon: 'files', darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'Explorer' },
  'file explorer': { canon: 'files', darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'File Explorer' },
  'windows explorer': { canon: 'files', darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'File Explorer' },
  finder: { canon: 'files', darwin: 'Finder', win32: 'explorer', linux: 'nautilus', label: 'Finder' },
  calendar: { canon: 'calendar', darwin: 'Calendar', win32: 'outlookcal', linux: 'gnome-calendar', label: 'Calendar' },
  mail: { canon: 'mail', darwin: 'Mail', win32: 'outlookmail', linux: 'thunderbird', label: 'Mail' },
  slack: { canon: 'slack', darwin: 'Slack', win32: 'Slack', linux: 'slack', label: 'Slack' },
  discord: { canon: 'discord', darwin: 'Discord', win32: 'Discord', linux: 'discord', label: 'Discord' },
  whatsapp: { canon: 'whatsapp', darwin: 'WhatsApp', win32: 'WhatsApp', linux: 'whatsapp', label: 'WhatsApp' },
  telegram: { canon: 'telegram', darwin: 'Telegram', win32: 'Telegram', linux: 'telegram-desktop', label: 'Telegram' },
  teams: { canon: 'teams', darwin: 'Microsoft Teams', win32: 'Teams', linux: 'teams', label: 'Teams' },
  'microsoft teams': { canon: 'teams', darwin: 'Microsoft Teams', win32: 'Teams', linux: 'teams', label: 'Teams' },
  zoom: { canon: 'zoom', darwin: 'zoom.us', win32: 'Zoom', linux: 'zoom', label: 'Zoom' },
  vlc: { canon: 'vlc', darwin: 'VLC', win32: 'vlc', linux: 'vlc', label: 'VLC' },
  'vlc media player': { canon: 'vlc', darwin: 'VLC', win32: 'vlc', linux: 'vlc', label: 'VLC' },
  notion: { canon: 'notion', darwin: 'Notion', win32: 'Notion', linux: 'notion', label: 'Notion' },
  figma: { canon: 'figma', darwin: 'Figma', win32: 'Figma', linux: 'figma', label: 'Figma' },
  obsidian: { canon: 'obsidian', darwin: 'Obsidian', win32: 'Obsidian', linux: 'obsidian', label: 'Obsidian' },
  steam: { canon: 'steam', darwin: 'Steam', win32: 'steam', linux: 'steam', label: 'Steam' },
  word: { canon: 'word', darwin: 'Microsoft Word', win32: 'winword', linux: 'libreoffice-writer', label: 'Word' },
  'microsoft word': { canon: 'word', darwin: 'Microsoft Word', win32: 'winword', linux: 'libreoffice-writer', label: 'Word' },
  excel: { canon: 'excel', darwin: 'Microsoft Excel', win32: 'excel', linux: 'libreoffice-calc', label: 'Excel' },
  'microsoft excel': { canon: 'excel', darwin: 'Microsoft Excel', win32: 'excel', linux: 'libreoffice-calc', label: 'Excel' },
  powerpoint: { canon: 'powerpoint', darwin: 'Microsoft PowerPoint', win32: 'powerpnt', linux: 'libreoffice-impress', label: 'PowerPoint' },
  'microsoft powerpoint': { canon: 'powerpoint', darwin: 'Microsoft PowerPoint', win32: 'powerpnt', linux: 'libreoffice-impress', label: 'PowerPoint' },
  settings: { canon: 'settings', darwin: 'System Settings', win32: 'ms-settings:', linux: 'gnome-control-center', label: 'Settings' },
  paint: { canon: 'paint', darwin: 'Preview', win32: 'mspaint', linux: 'gimp', label: 'Paint' },
  postman: { canon: 'postman', darwin: 'Postman', win32: 'Postman', linux: 'postman', label: 'Postman' },
  cursor: { canon: 'cursor', darwin: 'Cursor', win32: 'Cursor', linux: 'cursor', label: 'Cursor' },
  obs: { canon: 'obs', darwin: 'OBS', win32: 'obs64', linux: 'obs', label: 'OBS' },
  blender: { canon: 'blender', darwin: 'Blender', win32: 'blender', linux: 'blender', label: 'Blender' },
  photoshop: { canon: 'photoshop', darwin: 'Adobe Photoshop', win32: 'Photoshop', linux: 'gimp', label: 'Photoshop' },
  'adobe photoshop': { canon: 'photoshop', darwin: 'Adobe Photoshop', win32: 'Photoshop', linux: 'gimp', label: 'Photoshop' },
  outlook: { canon: 'outlook', darwin: 'Microsoft Outlook', win32: 'outlook', linux: 'thunderbird', label: 'Outlook' },
  'microsoft outlook': { canon: 'outlook', darwin: 'Microsoft Outlook', win32: 'outlook', linux: 'thunderbird', label: 'Outlook' },
  docker: { canon: 'docker', darwin: 'Docker', win32: 'Docker Desktop', linux: 'docker-desktop', label: 'Docker Desktop' },
  'docker desktop': { canon: 'docker', darwin: 'Docker', win32: 'Docker Desktop', linux: 'docker-desktop', label: 'Docker Desktop' },
  'github desktop': { canon: 'github desktop', darwin: 'GitHub Desktop', win32: 'GitHubDesktop', linux: 'github-desktop', label: 'GitHub Desktop' },
  audacity: { canon: 'audacity', darwin: 'Audacity', win32: 'audacity', linux: 'audacity', label: 'Audacity' },
  gimp: { canon: 'gimp', darwin: 'GIMP', win32: 'gimp', linux: 'gimp', label: 'GIMP' },
  'epic games': { canon: 'epic games', darwin: 'Epic Games Launcher', win32: 'EpicGamesLauncher', linux: 'heroic', label: 'Epic Games' },
  'epic games launcher': { canon: 'epic games', darwin: 'Epic Games Launcher', win32: 'EpicGamesLauncher', linux: 'heroic', label: 'Epic Games' },
  'task manager': { canon: 'task manager', darwin: 'Activity Monitor', win32: 'taskmgr', linux: 'gnome-system-monitor', label: 'Task Manager' },
};

const APP_WIRE_TO_CANON = new Map();
for (const [alias, spec] of Object.entries(FAST_OPEN_APPS)) {
  const c = spec.canon ?? alias;
  APP_WIRE_TO_CANON.set(alias, c);
  for (const k of ['darwin', 'win32', 'linux', 'label']) {
    const v = String(spec[k] ?? '').trim().toLowerCase();
    if (v && v !== 'xdg-open') APP_WIRE_TO_CANON.set(v, c);
  }
}
APP_WIRE_TO_CANON.set('msedge', 'edge');
APP_WIRE_TO_CANON.set('winword', 'word');
APP_WIRE_TO_CANON.set('powerpnt', 'powerpoint');
APP_WIRE_TO_CANON.set('obs64', 'obs');
APP_WIRE_TO_CANON.set('mspaint', 'paint');
APP_WIRE_TO_CANON.set('taskmgr', 'task manager');

export function canonicalAppName(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/\.(exe|app)$/i, '').replace(/\s+/g, ' ');
  if (!s) return '';
  return APP_WIRE_TO_CANON.get(s) ?? s;
}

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
  s = s.replace(/^(?:hey|ok(?:ay)?)\s+(?:jarvis|ultron|edith)[,\s]+/i, '');
  s = s.replace(/^(?:jarvis|ultron|edith)[,\s]+/i, '');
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

  // Instant quit Jarvis (zero confirm dialog).
  if (/^(?:quit|exit)$/.test(s) || /^(?:quit|exit|close|shut\s+down|power\s+off|turn\s+off|goodbye|bye)\s+(?:jarvis|ultron|edith)$/.test(s)) {
    return { kind: 'quit_jarvis', key: 'quit:jarvis', label: 'Quitting Jarvis', ack: 'Powering down.', debounceMs: 0 };
  }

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
  if ((m = /^(?:set|change|put|make|adjust)\s+(?:the\s+)?(?:audio\s+|sound\s+)?volume(?:\s+level)?(?:\s+(?:to|at))?\s+(\d{1,3})\s*%?$/.exec(s))
    || (m = /^(?:the\s+)?(?:audio\s+|sound\s+)?volume(?:\s+level)?(?:\s+(?:to|at))?\s+(\d{1,3})\s*%?$/.exec(s))) {
    const level = Number(m[1]);
    if (level >= 0 && level <= 100) {
      return { kind: 'system', key: `vol:${level}`, args: { action: 'volume_set', level }, label: `Volume ${level}%`, ack: `Volume set to ${level}%.`, debounceMs: 220 };
    }
  }
  if (/^(?:max|maximum|full)\s+volume$/.test(s)) {
    return { kind: 'system', key: 'vol:100', args: { action: 'volume_set', level: 100 }, label: 'Volume 100%', ack: 'Volume set to 100%.', debounceMs: 0 };
  }
  if (/^(?:turn\s+up\s+(?:the\s+)?volume|turn\s+(?:the\s+)?volume\s+up|(?:increase|raise|bump\s+up)\s+(?:the\s+)?volume|volume\s+up|louder|make\s+it\s+louder)$/.test(s)) {
    return { kind: 'system', key: 'vol:up', args: { action: 'volume_up' }, label: 'Volume up', ack: 'Turned the volume up.', debounceMs: 0 };
  }
  if (/^(?:turn\s+down\s+(?:the\s+)?volume|turn\s+(?:the\s+)?volume\s+down|(?:decrease|lower|reduce)\s+(?:the\s+)?volume|volume\s+down|quieter|softer|make\s+it\s+(?:quieter|softer))$/.test(s)) {
    return { kind: 'system', key: 'vol:down', args: { action: 'volume_down' }, label: 'Volume down', ack: 'Turned the volume down.', debounceMs: 0 };
  }
  if (/^(?:mute|mute\s+(?:the\s+)?(?:volume|audio|sound))$/.test(s)) {
    return { kind: 'system', key: 'vol:mute', args: { action: 'volume_mute' }, label: 'Muted audio', ack: 'Muted.', debounceMs: 0 };
  }
  if (/^(?:unmute|unmute\s+(?:the\s+)?(?:volume|audio|sound))$/.test(s)) {
    return { kind: 'system', key: 'vol:unmute', args: { action: 'volume_unmute' }, label: 'Unmuted audio', ack: 'Unmuted.', debounceMs: 0 };
  }

  // Brightness
  if ((m = /^(?:set|change|put|make|adjust)\s+(?:the\s+)?(?:screen\s+)?brightness(?:\s+level)?(?:\s+(?:to|at))?\s+(\d{1,3})\s*%?$/.exec(s))
    || (m = /^(?:the\s+)?(?:screen\s+)?brightness(?:\s+level)?(?:\s+(?:to|at))?\s+(\d{1,3})\s*%?$/.exec(s))) {
    const level = Number(m[1]);
    if (level >= 0 && level <= 100) {
      return { kind: 'system', key: `bri:${level}`, args: { action: 'brightness_set', level }, label: `Brightness ${level}%`, ack: `Brightness set to ${level}%.`, debounceMs: 220 };
    }
  }
  if (/^(?:max|maximum|full|highest)\s+(?:screen\s+)?brightness$/.test(s)) {
    return { kind: 'system', key: 'bri:100', args: { action: 'brightness_set', level: 100 }, label: 'Brightness 100%', ack: 'Brightness set to 100%.', debounceMs: 0 };
  }
  if (/^(?:min|minimum|lowest)\s+(?:screen\s+)?brightness$/.test(s)) {
    return { kind: 'system', key: 'bri:10', args: { action: 'brightness_set', level: 10 }, label: 'Brightness 10%', ack: 'Brightness set to 10%.', debounceMs: 0 };
  }
  if (/^(?:brightness\s+up|(?:turn|bump|put)\s+up\s+(?:the\s+)?(?:screen\s+)?brightness|(?:turn|bump|put)\s+(?:the\s+)?(?:screen\s+)?brightness\s+up|(?:increase|raise)\s+(?:the\s+)?(?:screen\s+)?brightness|brighter|brighten\s+(?:the\s+)?screen|make\s+(?:the\s+)?screen\s+brighter)$/.test(s)) {
    return { kind: 'system', key: 'bri:up', args: { action: 'brightness_up' }, label: 'Brightness up', ack: 'Turned brightness up.', debounceMs: 0 };
  }
  if (/^(?:brightness\s+down|(?:turn|bring|put)\s+down\s+(?:the\s+)?(?:screen\s+)?brightness|(?:turn|bring|put)\s+(?:the\s+)?(?:screen\s+)?brightness\s+down|(?:decrease|lower|reduce)\s+(?:the\s+)?(?:screen\s+)?brightness|dimmer|dim\s+(?:the\s+)?screen|darken\s+(?:the\s+)?screen|make\s+(?:the\s+)?screen\s+(?:dimmer|darker))$/.test(s)) {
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
      const canon = spec.canon ?? key;
      return { kind: 'open', key: `open:${canon}`, target: spec[platform], label: `Opening ${spec.label}`, ack: `Opening ${spec.label}.`, debounceMs: 0 };
    }
  }

  return null;
}

const DEDUPE_TTL_MS = 4500;
const OPEN_DEDUPE_TTL_MS = 15_000;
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
  if (name === 'system_control' && intent.kind === 'quit_jarvis' && args?.action === 'quit_jarvis') {
    return true;
  }
  if (name === 'system_control' && intent.kind === 'open' && args?.action === 'start_app') {
    const a = canonicalAppName(args?.app);
    return !!a && (a === canonicalAppName(intent.target) || `open:${a}` === intent.key);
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
    const raw = normOpenTarget(args?.target);
    if (!raw) return false;
    if (/^https?:\/\//.test(raw) || /^https?:\/\//.test(String(intent.target ?? ''))) {
      return raw === normOpenTarget(intent.target);
    }
    const a = canonicalAppName(args?.target);
    return !!a && (a === canonicalAppName(intent.target) || `open:${a}` === intent.key);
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
  let recentOpens = [];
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
    recentOpens = [];
  }

  function newTurn() {
    turnId++;
    firedKeys = new Set();
    recent = [];
    const t = now();
    recentOpens = recentOpens.filter((e) => e.ok && t - e.at <= OPEN_DEDUPE_TTL_MS);
    lastExecuted = null;
    cancelPending();
  }

  function runIntent(intent, rawText, myTurn) {
    if (myTurn !== turnId || firedKeys.has(intent.key)) return;
    firedKeys.add(intent.key);
    const entry = { turnId: myTurn, intent, label: intent.label, ack: intent.ack, at: now(), used: false, ok: true };
    recent.push(entry);
    if (intent.kind === 'open') recentOpens.push(entry);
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
      const ttl = entry.intent.kind === 'open' ? OPEN_DEDUPE_TTL_MS : DEDUPE_TTL_MS;
      if (t - entry.at > ttl) continue;
      if (matchesToolCall(entry.intent, name, args)) {
        if (entry.intent.kind !== 'open') entry.used = true;
        return { label: entry.label, ack: entry.ack, key: entry.intent.key };
      }
    }
    for (const entry of recentOpens) {
      if (!entry.ok) continue;
      if (t - entry.at > OPEN_DEDUPE_TTL_MS) continue;
      if (matchesToolCall(entry.intent, name, args)) {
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
