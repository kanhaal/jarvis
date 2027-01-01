// Sub-50 ms speculative local fast-path: executes unambiguous, strictly SAFE intents on partial transcripts
// (volume, mute, brightness, media, scroll, window management, focus/switch app, open app/folder/file/site, stop)
// before the user finishes speaking.
import os from 'node:os';
import { SAFE, checkFastPathAction } from './safety.mjs';
import { looksLikeFileName, resolveKnownFolder } from './fileindex.mjs';

export const FAST_OPEN_APPS = {
  chrome: { canon: 'chrome', darwin: 'Google Chrome', win32: 'chrome', linux: 'google-chrome', label: 'Chrome' },
  'google chrome': { canon: 'chrome', darwin: 'Google Chrome', win32: 'chrome', linux: 'google-chrome', label: 'Chrome' },
  edge: { canon: 'edge', darwin: 'Microsoft Edge', win32: 'msedge', linux: 'microsoft-edge', label: 'Edge' },
  'microsoft edge': { canon: 'edge', darwin: 'Microsoft Edge', win32: 'msedge', linux: 'microsoft-edge', label: 'Edge' },
  firefox: { canon: 'firefox', darwin: 'Firefox', win32: 'firefox', linux: 'firefox', label: 'Firefox' },
  'mozilla firefox': { canon: 'firefox', darwin: 'Firefox', win32: 'firefox', linux: 'firefox', label: 'Firefox' },
  brave: { canon: 'brave', darwin: 'Brave Browser', win32: 'brave', linux: 'brave-browser', label: 'Brave' },
  'brave browser': { canon: 'brave', darwin: 'Brave Browser', win32: 'brave', linux: 'brave-browser', label: 'Brave' },
  opera: { canon: 'opera', darwin: 'Opera', win32: 'opera', linux: 'opera', label: 'Opera' },
  vivaldi: { canon: 'vivaldi', darwin: 'Vivaldi', win32: 'vivaldi', linux: 'vivaldi', label: 'Vivaldi' },
  arc: { canon: 'arc', darwin: 'Arc', win32: 'Arc', linux: 'arc', label: 'Arc' },
  zen: { canon: 'zen', darwin: 'Zen Browser', win32: 'zen', linux: 'zen', label: 'Zen' },
  'zen browser': { canon: 'zen', darwin: 'Zen Browser', win32: 'zen', linux: 'zen', label: 'Zen' },
  browser: { canon: 'browser', darwin: 'Safari', win32: 'msedge', linux: 'xdg-open', label: 'Browser' },
  spotify: { canon: 'spotify', darwin: 'Spotify', win32: 'Spotify', linux: 'spotify', label: 'Spotify' },
  calculator: { canon: 'calculator', darwin: 'Calculator', win32: 'calc', linux: 'gnome-calculator', label: 'Calculator' },
  calc: { canon: 'calculator', darwin: 'Calculator', win32: 'calc', linux: 'gnome-calculator', label: 'Calculator' },
  notepad: { canon: 'notepad', darwin: 'Notes', win32: 'notepad', linux: 'gedit', label: 'Notepad' },
  'notepad plus plus': { canon: 'notepad++', darwin: 'Notes', win32: 'notepad++', linux: 'gedit', label: 'Notepad++' },
  notes: { canon: 'notes', darwin: 'Notes', win32: 'notepad', linux: 'gnome-text-editor', label: 'Notes' },
  onenote: { canon: 'onenote', darwin: 'Microsoft OneNote', win32: 'onenote', linux: 'onenote', label: 'OneNote' },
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
  thunderbird: { canon: 'thunderbird', darwin: 'Thunderbird', win32: 'thunderbird', linux: 'thunderbird', label: 'Thunderbird' },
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
  acrobat: { canon: 'acrobat', darwin: 'Adobe Acrobat', win32: 'Acrobat', linux: 'evince', label: 'Acrobat' },
  'adobe acrobat': { canon: 'acrobat', darwin: 'Adobe Acrobat', win32: 'Acrobat', linux: 'evince', label: 'Acrobat' },
  settings: { canon: 'settings', darwin: 'System Settings', win32: 'ms-settings:', linux: 'gnome-control-center', label: 'Settings' },
  paint: { canon: 'paint', darwin: 'Preview', win32: 'mspaint', linux: 'gimp', label: 'Paint' },
  photos: { canon: 'photos', darwin: 'Photos', win32: 'Photos', linux: 'eog', label: 'Photos' },
  'snipping tool': { canon: 'snipping tool', darwin: 'Screenshot', win32: 'SnippingTool', linux: 'gnome-screenshot', label: 'Snipping Tool' },
  clock: { canon: 'clock', darwin: 'Clock', win32: 'Clock', linux: 'gnome-clocks', label: 'Clock' },
  'microsoft store': { canon: 'microsoft store', darwin: 'App Store', win32: 'Microsoft Store', linux: 'gnome-software', label: 'Microsoft Store' },
  'media player': { canon: 'media player', darwin: 'QuickTime Player', win32: 'Media Player', linux: 'vlc', label: 'Media Player' },
  postman: { canon: 'postman', darwin: 'Postman', win32: 'Postman', linux: 'postman', label: 'Postman' },
  cursor: { canon: 'cursor', darwin: 'Cursor', win32: 'Cursor', linux: 'cursor', label: 'Cursor' },
  pycharm: { canon: 'pycharm', darwin: 'PyCharm', win32: 'PyCharm', linux: 'pycharm', label: 'PyCharm' },
  intellij: { canon: 'intellij', darwin: 'IntelliJ IDEA', win32: 'IntelliJ IDEA', linux: 'idea', label: 'IntelliJ IDEA' },
  'intellij idea': { canon: 'intellij', darwin: 'IntelliJ IDEA', win32: 'IntelliJ IDEA', linux: 'idea', label: 'IntelliJ IDEA' },
  'android studio': { canon: 'android studio', darwin: 'Android Studio', win32: 'Android Studio', linux: 'android-studio', label: 'Android Studio' },
  obs: { canon: 'obs', darwin: 'OBS', win32: 'obs64', linux: 'obs', label: 'OBS' },
  blender: { canon: 'blender', darwin: 'Blender', win32: 'blender', linux: 'blender', label: 'Blender' },
  capcut: { canon: 'capcut', darwin: 'CapCut', win32: 'CapCut', linux: 'capcut', label: 'CapCut' },
  premiere: { canon: 'premiere', darwin: 'Adobe Premiere Pro', win32: 'Adobe Premiere Pro', linux: 'kdenlive', label: 'Premiere Pro' },
  'davinci resolve': { canon: 'davinci resolve', darwin: 'DaVinci Resolve', win32: 'DaVinci Resolve', linux: 'resolve', label: 'DaVinci Resolve' },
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
  claude: { url: 'https://claude.ai/', label: 'Claude' },
  gemini: { url: 'https://gemini.google.com/', label: 'Gemini' },
  'whatsapp web': { url: 'https://web.whatsapp.com/', label: 'WhatsApp Web' },
  reddit: { url: 'https://www.reddit.com/', label: 'Reddit' },
  wikipedia: { url: 'https://en.wikipedia.org/', label: 'Wikipedia' },
  netflix: { url: 'https://www.netflix.com/', label: 'Netflix' },
  linkedin: { url: 'https://www.linkedin.com/', label: 'LinkedIn' },
  twitter: { url: 'https://x.com/', label: 'X' },
  x: { url: 'https://x.com/', label: 'X' },
  instagram: { url: 'https://www.instagram.com/', label: 'Instagram' },
  twitch: { url: 'https://www.twitch.tv/', label: 'Twitch' },
  amazon: { url: 'https://www.amazon.com/', label: 'Amazon' },
  'notion web': { url: 'https://www.notion.so/', label: 'Notion' },
  'figma web': { url: 'https://www.figma.com/', label: 'Figma' },
  'google docs': { url: 'https://docs.google.com/', label: 'Google Docs' },
  'google drive': { url: 'https://drive.google.com/', label: 'Google Drive' },
  'google calendar': { url: 'https://calendar.google.com/', label: 'Google Calendar' },
};

const NEGATION_OR_QUESTION_RE = /\b(don'?t|do not|never|not|no|won'?t|shouldn'?t|wouldn'?t|what|why|how|when|where|who|which|if|whether|did|does|is|are|was|were|should|could i|would)\b/i;
const DYNAMIC_APP_DENY = new Set(['settings', 'terminal', 'cmd', 'command prompt', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'regedit', 'registry editor']);
const FOLDER_WORDS = 'downloads|download|desktop|documents|document|pictures|photos|screenshots|videos|music|onedrive|recent(?:\\s+files)?';
const FOLDER_LABELS = {
  downloads: 'Downloads', download: 'Downloads', desktop: 'Desktop', documents: 'Documents', document: 'Documents',
  pictures: 'Pictures', photos: 'Pictures', screenshots: 'Screenshots', videos: 'Videos', music: 'Music',
  onedrive: 'OneDrive', recent: 'Recent', 'recent files': 'Recent',
};
const FILE_TYPES_RE = 'pdf|pdfs|file|document|documents|doc|docs|image|images|photo|photos|picture|pictures|screenshot|screenshots|video|videos|spreadsheet|spreadsheets|excel|word|powerpoint|slides|archive|zip|download';
const EXEC_EXT_RE = /\.(exe|bat|cmd|ps1|sh|bash|zsh|msi|dmg|pkg|app|appimage|deb|rpm|vbs|js|mjs|jar|scr|com)$/i;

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

function cleanFileQuery(raw) {
  const s = String(raw ?? '').trim().replace(/^(?:the|my|a|an)\s+/i, '').replace(/\s+file$/i, '').trim();
  if (!s || s.length > 70) return null;
  if (/[\x00-\x1f\x7f<>`\\|;:/]|\.\.|https?:/i.test(s)) return null;
  if (EXEC_EXT_RE.test(s)) return null;
  if (/\b(and|then|but|or|send|email|delete|remove|message|call|text)\b/i.test(s)) return null;
  return s;
}

function buildFileIntent({ rawQuery = '', folder = '', type = '', latest = false }) {
  let q = String(rawQuery ?? '').trim();
  let fld = String(folder ?? '').trim().toLowerCase();
  let tp = String(type ?? '').trim().toLowerCase();
  let isLatest = !!latest;

  // Strip trailing "in/from <folder>" if embedded in query.
  const inFolder = new RegExp(`^(.+?)\\s+(?:in|from)\\s+(?:my\\s+|the\\s+)?(${FOLDER_WORDS})(?:\\s+folder)?$`, 'i').exec(q);
  if (inFolder) {
    q = inFolder[1].trim();
    if (!fld) fld = inFolder[2].trim().toLowerCase();
  }

  // Handle "latest/newest/last <type|query>"
  const lat = /^(?:the\s+|my\s+)?(?:latest|last|newest|most\s+recent)\s+(.+)$/i.exec(q);
  if (lat) {
    isLatest = true;
    const rest = lat[1].trim();
    if (new RegExp(`^(?:${FILE_TYPES_RE})$`, 'i').test(rest)) {
      tp = rest.toLowerCase();
      q = '';
    } else {
      q = rest;
    }
  }

  if (tp === 'file' || tp === 'download') tp = '';
  const cleaned = q ? cleanFileQuery(q) : '';
  if (q && !cleaned) return null;
  if (!isLatest && !cleaned && !tp) return null;
  const folderName = fld ? (FOLDER_LABELS[fld] ?? fld) : '';
  const desc = isLatest
    ? `latest ${tp || 'file'}${folderName ? ` in ${folderName}` : ''}`
    : `${cleaned || tp}${folderName ? ` in ${folderName}` : ''}`;
  return {
    kind: 'open_file',
    key: `file:${isLatest ? 'latest' : 'q'}:${cleaned || tp || 'any'}:${fld || 'any'}`,
    query: cleaned,
    folder: folderName,
    type: tp,
    latest: isLatest,
    label: `Opening ${desc}`,
    ack: `Opening ${desc}.`,
    debounceMs: 240,
  };
}

export const WANTS_GAME_RE = /^(?:(?:i'?m|i am)\s+(?:gonna|going\s+to|about\s+to)\s+play\s+(?:a\s+|some\s+)?games?|i\s+(?:want|wanna)\s+(?:to\s+)?play\s+(?:a\s+|some\s+)?games?|let'?s\s+(?:play\s+(?:a\s+|some\s+)?games?|game)|time\s+(?:to\s+game|for\s+(?:a\s+)?games?)|gaming\s+time|boot\s+up\s+a\s+game)$/i;
export const WHICH_GAME_REPLY_RE = /\b(?:which|what)\s+game\b/i;

const GAME_COMPANION_WORDS = {
  discord: 'Discord',
  spotify: 'Spotify',
  obs: 'OBS',
  medal: 'Medal',
  steam: 'Steam',
  chrome: 'Chrome',
  brave: 'Brave',
  edge: 'Edge',
  youtube: 'YouTube',
  browser: 'Browser',
  twitch: 'Twitch',
};

function parseCompanionList(raw) {
  const tokens = String(raw ?? '')
    .split(/\s*(?:,|&|\band\b|\bplus\b)\s*/i)
    .map((x) => x.trim().toLowerCase().replace(/^(?:the|my)\s+/i, ''))
    .filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const tok of tokens) {
    const label = GAME_COMPANION_WORDS[tok];
    if (!label) return null;
    if (!seen.has(tok)) { seen.add(tok); out.push(label); }
  }
  return out.length ? out.slice(0, 4) : null;
}

function parseGameClause(raw, resolveGame, { awaiting = null } = {}) {
  if (typeof resolveGame !== 'function') return null;
  let rest = String(raw ?? '').trim().replace(/^(?:the|some|a|an)\s+/i, '').trim();
  if (!rest || rest.length > 90) return null;
  let companions;
  const excludeCompanions = [];

  const withoutMatch = /\s+(?:without|no)\s+([a-z0-9 ,&]+)$/i.exec(rest);
  if (withoutMatch) {
    const ex = parseCompanionList(withoutMatch[1]);
    if (ex) {
      excludeCompanions.push(...ex);
      rest = rest.slice(0, withoutMatch.index).trim();
    }
  }
  const withMatch = /\s+(?:with|and\s+open|alongside)\s+([a-z0-9 ,&]+)$/i.exec(rest);
  if (withMatch) {
    const cs = parseCompanionList(withMatch[1]);
    if (cs) {
      companions = cs;
      rest = rest.slice(0, withMatch.index).trim();
    }
  }
  if (!rest || rest.length > 64) return null;
  if (/[\x00-\x1f\x7f;&|`$<>\n\r/\\]|\.\./.test(rest)) return null;
  const hit = resolveGame(rest);
  if (!hit?.name) return null;
  const canon = canonicalAppName(hit.name);
  const label = `Launching ${hit.name}`;
  const ack = companions?.length ? `Launching ${hit.name} with ${companions.join(', ')}.` : `Launching ${hit.name}.`;
  return {
    kind: 'launch_game',
    key: `game:${canon}`,
    game: hit.name,
    launchTarget: typeof hit.target === 'string' ? hit.target : '',
    ...(companions ? { companions } : {}),
    ...(excludeCompanions.length ? { excludeCompanions } : {}),
    label,
    ack,
    debounceMs: awaiting === 'game' ? 140 : 180,
  };
}

/** Matches an unambiguous, single-clause imperative intent (or safe 2-step chain / read-only status query) suitable for speculative execution. */
export function matchFastIntent(rawText, opts = {}) {
  const s = normalize(rawText);
  if (!s || s.length > 120) return null;
  if (/^(stop|cancel|abort|never mind|nevermind|hold on stop)$/.test(s)) {
    return { kind: 'stop', key: 'stop', label: 'Stopped', ack: 'Stopped.', debounceMs: 0 };
  }

  // Strictly read-only local status queries (checked before NEGATION_OR_QUESTION_RE; debounced so longer questions cancel cleanly).
  if (/^(?:what(?:'s| is)\s+(?:the\s+)?(?:current\s+)?time|what\s+time\s+is\s+it|current\s+time|tell\s+me\s+the\s+time)$/.test(s)) {
    return { kind: 'status', key: 'status:time', topic: 'time', label: 'Current time', ack: '', debounceMs: 260 };
  }
  if (/^(?:what(?:'s| is)\s+(?:today'?s\s+)?(?:the\s+)?date|what\s+day\s+is\s+(?:it|today)|today'?s\s+date)$/.test(s)) {
    return { kind: 'status', key: 'status:date', topic: 'date', label: 'Today’s date', ack: '', debounceMs: 260 };
  }
  if (/^(?:(?:check\s+|show\s+)?(?:my\s+|the\s+)?battery(?:\s+(?:level|status|percentage|percent))?|what(?:'s| is)\s+(?:my\s+|the\s+)?battery(?:\s+(?:level|status|percentage|percent|at))?|how\s+much\s+battery(?:\s+(?:do\s+i\s+have|is\s+left))?)$/.test(s)) {
    return { kind: 'status', key: 'status:battery', topic: 'battery', label: 'Battery status', ack: '', debounceMs: 220 };
  }

  // Two-turn game follow-up: after Jarvis asked "Which game?", allow bare "<game>", "<game> with <c1> and <c2>", or "<game> without <c>".
  if (opts.awaiting === 'game' && opts.resolveGame && !/\?$/.test(String(rawText ?? '').trim()) && !/^(?:don'?t|do not|never|cancel|stop|nothing|nope|none|no)\b/i.test(s)) {
    const bare = s.replace(/^(?:let'?s\s+play|i'?ll\s+play|i\s+(?:want|wanna)\s+(?:to\s+)?play|(?:i'?m|i am)\s+(?:gonna|going\s+to)\s+play|play|open|launch|start|boot\s+up)\s+/i, '');
    const gameHit = parseGameClause(bare, opts.resolveGame, { awaiting: 'game' });
    if (gameHit) return gameHit;
  }

  if (NEGATION_OR_QUESTION_RE.test(s) || /\?$/.test(String(rawText ?? '').trim())) return null;

  let m;
  // Direct game launch with optional companion list (supports "play GTA with Discord and Spotify").
  if (opts.resolveGame && (m = /^(?:(?:i'?m|i am)\s+(?:gonna|going\s+to)\s+play|i\s+(?:want|wanna)\s+(?:to\s+)?play|let'?s\s+play|play|launch|start|open|boot\s+up)\s+(.+)$/.exec(s))) {
    const gameHit = parseGameClause(m[1], opts.resolveGame, { awaiting: opts.awaiting });
    if (gameHit) return gameHit;
  }

  // Safe single-goal file find-and-open idioms ("find report.pdf and open it", "go to downloads and open latest pdf").
  if ((m = /^(?:(?:go\s+to\s+(?:file\s+explorer|explorer|my\s+files)\s+and\s+)?find\s+(?:the\s+|my\s+)?(.+?)\s+and\s+open(?:\s+(?:it|that|the\s+file))?)$/.exec(s))) {
    const fi = buildFileIntent({ rawQuery: m[1] });
    if (fi) return fi;
  }
  if ((m = new RegExp(`^(?:go\\s+to|open)\\s+(?:my\\s+|the\\s+)?(${FOLDER_WORDS})(?:\\s+folder)?\\s+and\\s+(?:find\\s+and\\s+)?open\\s+(?:the\\s+|my\\s+)?(.+?)$`).exec(s))) {
    const fi = buildFileIntent({ rawQuery: m[2], folder: m[1] });
    if (fi) return fi;
  }

  // Safe 2-step imperative chains (both halves must independently pass matchSingleClause and exclude search/stop/quit/file/status).
  if (!/\b(but|or|after|before)\b/.test(s) && /\s+(?:and\s+then|and|then)\s+/.test(s)) {
    const parts = s.split(/\s+(?:and\s+then|and|then)\s+/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const a = matchSingleClause(parts[0], opts);
      const b = matchSingleClause(parts[1], opts);
      const denyChain = new Set(['stop', 'quit_jarvis', 'open_file', 'status', 'chain', 'launch_game']);
      if (a && b && !denyChain.has(a.kind) && !denyChain.has(b.kind) && !/^search:/.test(a.key) && !/^search:/.test(b.key)) {
        return {
          kind: 'chain',
          key: `chain:${a.key}+${b.key}`,
          steps: [a, b],
          label: `${a.label}, ${b.label}`,
          ack: `${a.ack} ${b.ack}`.trim(),
          debounceMs: 240,
        };
      }
    }
    return null;
  }

  // Never speculatively trigger on other multi-clause utterances.
  if (/\b(and|then|but|or|after|before)\b/.test(s)) return null;

  return matchSingleClause(s, opts);
}

function matchSingleClause(s, { platform = process.platform, allowActions = false, home = os.homedir(), resolveApp = null, resolveFolder = null } = {}) {
  if (!s || s.length > 100) return null;
  let m;

  // Instant quit Jarvis (zero confirm dialog).
  if (/^(?:quit|exit)$/.test(s) || /^(?:quit|exit|close|shut\s+down|power\s+off|turn\s+off|goodbye|bye)\s+(?:jarvis|ultron|edith)$/.test(s)) {
    return { kind: 'quit_jarvis', key: 'quit:jarvis', label: 'Quitting Jarvis', ack: 'Powering down.', debounceMs: 0 };
  }

  // Instant web searches (debounced so trailing words settle cleanly).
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

  // Single-clause "open latest pdf [in downloads]" or "open report.pdf [in downloads]"
  if ((m = new RegExp(`^(?:open|show)\\s+(?:the\\s+|my\\s+)?(?:latest|last|newest|most\\s+recent)\\s+(${FILE_TYPES_RE})(?:\\s+(?:in|from)\\s+(?:my\\s+|the\\s+)?(${FOLDER_WORDS})(?:\\s+folder)?)?$`).exec(s))) {
    const fi = buildFileIntent({ type: m[1], folder: m[2] ?? '', latest: true });
    if (fi) return fi;
  }
  if ((m = new RegExp(`^(?:open|show)\\s+(?:the\\s+|my\\s+)?(?:file\\s+)?([a-z0-9][a-z0-9 _()-]{0,60}\\.[a-z0-9]{2,8})(?:\\s+(?:in|from)\\s+(?:my\\s+|the\\s+)?(${FOLDER_WORDS})(?:\\s+folder)?)?$`).exec(s))) {
    if (looksLikeFileName(m[1])) {
      const fi = buildFileIntent({ rawQuery: m[1], folder: m[2] ?? '' });
      if (fi) return fi;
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

  // Scroll, window management, and non-destructive navigation shortcuts (strictly gated on allowActions)
  if (allowActions) {
    if (/^(?:scroll\s+down|page\s+down)$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:down', direction: 'down', amount: s.startsWith('page') ? 8 : 5, label: 'Scroll down', ack: 'Scrolled down.', debounceMs: 0 };
    }
    if (/^(?:scroll\s+up|page\s+up)$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:up', direction: 'up', amount: s.startsWith('page') ? 8 : 5, label: 'Scroll up', ack: 'Scrolled up.', debounceMs: 0 };
    }
    if (/^scroll\s+left$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:left', direction: 'left', amount: 5, label: 'Scroll left', ack: 'Scrolled left.', debounceMs: 0 };
    }
    if (/^scroll\s+right$/.test(s)) {
      return { kind: 'scroll', key: 'scroll:right', direction: 'right', amount: 5, label: 'Scroll right', ack: 'Scrolled right.', debounceMs: 0 };
    }
    if (/^(?:maximize|maximise)(?:\s+(?:this|the|current))?(?:\s+window)?$/.test(s)) {
      return { kind: 'window', key: 'win:maximize', action: 'maximize', label: 'Maximized window', ack: 'Maximized.', debounceMs: 0 };
    }
    if (/^(?:minimize|minimise)(?:\s+(?:this|the|current))?(?:\s+window)?$/.test(s)) {
      return { kind: 'window', key: 'win:minimize', action: 'minimize', label: 'Minimized window', ack: 'Minimized.', debounceMs: 0 };
    }
    if (/^restore(?:\s+(?:this|the|current))?\s+window$/.test(s)) {
      return { kind: 'window', key: 'win:restore', action: 'restore', label: 'Restored window', ack: 'Restored.', debounceMs: 0 };
    }
    if (/^snap(?:\s+(?:this|the|current))?(?:\s+window)?\s+(?:to\s+(?:the\s+)?)?left$/.test(s)) {
      return { kind: 'window', key: 'win:snap_left', action: 'snap_left', label: 'Snapped left', ack: 'Snapped left.', debounceMs: 0 };
    }
    if (/^snap(?:\s+(?:this|the|current))?(?:\s+window)?\s+(?:to\s+(?:the\s+)?)?right$/.test(s)) {
      return { kind: 'window', key: 'win:snap_right', action: 'snap_right', label: 'Snapped right', ack: 'Snapped right.', debounceMs: 0 };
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
      [/^(?:copy|copy\s+(?:that|this|selection))$/, `${mod}+c`, 'Copied'],
      [/^select\s+all$/, `${mod}+a`, 'Selected all'],
      [/^undo(?:\s+(?:that|last))?$/, `${mod}+z`, 'Undid'],
      [/^redo(?:\s+(?:that|last))?$/, platform === 'darwin' ? 'cmd+shift+z' : 'ctrl+y', 'Redid'],
      [/^(?:(?:press|hit)\s+)?(?:escape|esc)$/, 'escape', 'Pressed Escape'],
    ];
    for (const [re, key, label] of shortcuts) {
      if (re.test(s)) {
        return { kind: 'shortcut', key, label, ack: `${label}.`, debounceMs: 0 };
      }
    }
    const ordMap = { first: 1, '1st': 1, one: 1, second: 2, '2nd': 2, two: 2, third: 3, '3rd': 3, three: 3, fourth: 4, '4th': 4, four: 4, fifth: 5, '5th': 5, five: 5, sixth: 6, '6th': 6, six: 6, seventh: 7, '7th': 7, seven: 7, eighth: 8, '8th': 8, eight: 8, ninth: 9, '9th': 9, nine: 9, last: 9, final: 9 };
    if ((m = /^(?:(?:switch|go|jump)\s+to\s+(?:the\s+)?)?tab\s+([1-9])$/.exec(s))) {
      const n = Number(m[1]);
      return { kind: 'shortcut', key: `${mod}+${n}`, label: `Tab ${n}`, ack: `Switched to tab ${n}.`, debounceMs: 0 };
    }
    if ((m = /^(?:(?:switch|go|jump)\s+to\s+)?(?:the\s+)?(first|1st|one|second|2nd|two|third|3rd|three|fourth|4th|four|fifth|5th|five|sixth|6th|six|seventh|7th|seven|eighth|8th|eight|ninth|9th|nine|last|final)\s+tab$/.exec(s))) {
      const n = ordMap[m[1]];
      if (n) {
        const lbl = m[1] === 'last' || m[1] === 'final' ? 'Last tab' : `Tab ${n}`;
        return { kind: 'shortcut', key: `${mod}+${n}`, label: lbl, ack: `Switched to ${lbl.toLowerCase()}.`, debounceMs: 0 };
      }
    }
    if ((m = /^(?:switch\s+to|go\s+to|jump\s+to|open)\s+(?:the\s+)?([a-z0-9][a-z0-9 ._-]{1,40})\s+tab$/.exec(s))) {
      const q = m[1].trim();
      if (!/^(?:new|next|prev|previous|close|reopen|last|final|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|1st|2nd|3rd|4th|5th|6th|7th|8th|9th|\d+)$/.test(q)) {
        return { kind: 'switch_tab', key: `tab:${q}`, query: q, label: `Switching to ${q} tab`, ack: `Switched to ${q} tab.`, debounceMs: 180 };
      }
    }
  }

  const appFor = (key) => {
    const spec = FAST_OPEN_APPS[key];
    if (spec) {
      if (spec[platform] && spec[platform] !== 'xdg-open' && !spec[platform].includes(':')) {
        return { canon: spec.canon ?? key, target: spec[platform], label: spec.label };
      }
      return null;
    }
    if (!resolveApp || DYNAMIC_APP_DENY.has(key)) return null;
    const dyn = resolveApp(key);
    const target = typeof dyn === 'string' ? dyn.trim() : String(dyn?.target ?? dyn?.name ?? '').trim();
    if (!target || target.length > 64 || /[;&|`$<>\n\r:/\\]|\.\./.test(target)) return null;
    if (DYNAMIC_APP_DENY.has(target.toLowerCase())) return null;
    const label = (typeof dyn === 'object' && dyn?.label) ? dyn.label : target;
    return { canon: canonicalAppName(target), target, label };
  };

  // Switch to / focus an app window
  if ((m = /^(?:switch\s+to|focus|bring\s+up|pull\s+up|show|jump\s+to|go\s+back\s+to)\s+(?:(?:the\s+)?(?:app|application|window)\s+)?([a-z0-9][a-z0-9 +.-]{1,40})$/.exec(s))) {
    const key = m[1].trim();
    const app = appFor(key);
    if (app) {
      return { kind: 'focus', key: `focus:${app.canon}`, target: app.target, label: `Switching to ${app.label}`, ack: `Switched to ${app.label}.`, debounceMs: 0 };
    }
  }

  // Open standard user folder ("open downloads", "go to desktop", "open documents folder")
  if (s !== 'show desktop' && (m = new RegExp(`^(?:open|go\\s+to|show)\\s+(?:my\\s+|the\\s+)?(${FOLDER_WORDS})(?:\\s+folder)?$`).exec(s))) {
    const rawFolder = m[1].trim().toLowerCase();
    const resolved = resolveFolder ? resolveFolder(rawFolder) : resolveKnownFolder(rawFolder, { home });
    if (resolved) {
      const label = FOLDER_LABELS[rawFolder] ?? rawFolder;
      return { kind: 'open_folder', key: `folder:${rawFolder.replace(/\s+/g, '_')}`, target: resolved, label: `Opening ${label}`, ack: `Opening ${label}.`, debounceMs: 0 };
    }
  }

  // Open/start allowlisted or installed app or website
  if ((m = /^(?:open|launch|start|run|go\s+to)\s+(?:(?:the\s+)?(?:app|application)\s+)?([a-z0-9][a-z0-9 +-]*)$/.exec(s))) {
    const key = m[1].trim();
    const site = FAST_OPEN_SITES[key];
    if (site) {
      return { kind: 'open', key: `site:${key}`, target: site.url, label: `Opening ${site.label}`, ack: `Opening ${site.label}.`, debounceMs: 0 };
    }
    const app = appFor(key);
    if (app) {
      return { kind: 'open', key: `open:${app.canon}`, target: app.target, label: `Opening ${app.label}`, ack: `Opening ${app.label}.`, debounceMs: 0 };
    }
  }

  return null;
}

const DEDUPE_TTL_MS = 4500;
const OPEN_DEDUPE_TTL_MS = 15_000;
const OPEN_KINDS = new Set(['open', 'focus', 'open_folder', 'open_file', 'launch_game']);
const MEDIA_SHORTCUT_ACTIONS = {
  browser_new_tab: ['ctrl+t', 'cmd+t'],
  browser_refresh: ['ctrl+r', 'cmd+r'],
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
  return s.replace(/[\\/]+/g, '/').replace(/\/+$/, '');
}

function matchesToolCall(intent, name, args) {
  if (intent.kind === 'chain') {
    return intent.steps.some((st) => matchesToolCall(st, name, args));
  }
  if (intent.kind === 'launch_game') {
    const gCanon = canonicalAppName(intent.game);
    const matchesGame = (raw) => {
      const r = canonicalAppName(raw);
      return !!r && !!gCanon && (r === gCanon || r.includes(gCanon) || gCanon.includes(r));
    };
    const matchesComp = (raw) => {
      const comps = Array.isArray(intent.companions) ? intent.companions : [];
      const r = canonicalAppName(raw);
      return !!r && comps.some((c) => canonicalAppName(c) === r);
    };
    if (name === 'launch_game') {
      return (!args?.action || args.action === 'launch') && matchesGame(args?.game);
    }
    if (name === 'open') {
      const raw = String(args?.target ?? '').trim();
      return (!!intent.launchTarget && normOpenTarget(raw) === normOpenTarget(intent.launchTarget))
        || matchesGame(raw)
        || matchesComp(raw);
    }
    if (name === 'system_control' && args?.action === 'start_app') {
      return matchesGame(args?.app) || matchesComp(args?.app);
    }
    if (name === 'focus_window' && (!args?.action || args.action === 'focus')) {
      return matchesGame(args?.target) || matchesComp(args?.target);
    }
    return false;
  }
  if (intent.kind === 'status') {
    return name === 'system_control' && intent.topic === 'battery' && args?.action === 'battery';
  }
  if (name === 'system_control' && intent.kind === 'quit_jarvis' && args?.action === 'quit_jarvis') {
    return true;
  }
  if (name === 'system_control' && (intent.kind === 'open' || intent.kind === 'focus') && args?.action === 'start_app') {
    const a = canonicalAppName(args?.app);
    return !!a && (a === canonicalAppName(intent.target) || `open:${a}` === intent.key || `focus:${a}` === intent.key);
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
  if (name === 'focus_window') {
    if (intent.kind === 'window') {
      return String(args?.action || 'focus').toLowerCase() === intent.action;
    }
    if ((intent.kind === 'focus' || intent.kind === 'open') && (!args?.action || args.action === 'focus')) {
      const a = canonicalAppName(args?.target);
      return !!a && (a === canonicalAppName(intent.target) || `focus:${a}` === intent.key || `open:${a}` === intent.key);
    }
    return false;
  }
  if (name === 'find_file' && intent.kind === 'open_file' && args?.open) {
    if (intent.latest && args?.latest) {
      return (!intent.type || !args?.type || String(args.type).toLowerCase() === intent.type);
    }
    const q = String(args?.query ?? '').trim().toLowerCase();
    return !!q && !!intent.query && (q === intent.query.toLowerCase() || q.includes(intent.query.toLowerCase()) || intent.query.toLowerCase().includes(q));
  }
  if (name === 'open') {
    const raw = normOpenTarget(args?.target);
    if (!raw) return false;
    if (intent.kind === 'open') {
      if (/^https?:\/\//.test(raw) || /^https?:\/\//.test(String(intent.target ?? ''))) {
        return raw === normOpenTarget(intent.target);
      }
      const a = canonicalAppName(args?.target);
      return !!a && (a === canonicalAppName(intent.target) || `open:${a}` === intent.key);
    }
    if (intent.kind === 'focus') {
      const a = canonicalAppName(args?.target);
      return !!a && (a === canonicalAppName(intent.target) || `focus:${a}` === intent.key);
    }
    if (intent.kind === 'open_folder') {
      const tgt = normOpenTarget(intent.target);
      const base = tgt.split('/').pop();
      return raw === tgt || raw === base || raw === `~/${base}`;
    }
    if (intent.kind === 'open_file' && intent.query) {
      return raw.includes(intent.query.toLowerCase());
    }
  }
  if (name === 'switch_tab') {
    const q = String(args?.tab ?? '').trim().toLowerCase();
    if (intent.kind === 'switch_tab') {
      return !!q && (q === intent.query.toLowerCase() || q.includes(intent.query.toLowerCase()) || intent.query.toLowerCase().includes(q));
    }
    if (intent.kind === 'shortcut' && /^(?:ctrl|cmd)\+([1-9])$/.test(intent.key.toLowerCase())) {
      const n = intent.key.slice(-1);
      const ordToNum = { first: '1', '1st': '1', second: '2', '2nd': '2', third: '3', '3rd': '3', fourth: '4', '4th': '4', fifth: '5', '5th': '5', sixth: '6', '6th': '6', seventh: '7', '7th': '7', eighth: '8', '8th': '8', ninth: '9', '9th': '9', last: '9', final: '9' };
      return q === n || ordToNum[q] === n;
    }
    return false;
  }
  if (name === 'act_in_app' && Array.isArray(args?.steps) && args.steps.length === 1) {
    const step = args.steps[0];
    if (step?.do === 'scroll' && intent.kind === 'scroll') {
      return (step.direction || 'down') === intent.direction;
    }
    if (step?.do === 'key' && intent.kind === 'shortcut') {
      return String(step.key || '').toLowerCase() === intent.key.toLowerCase();
    }
    if (step?.do === 'switch_tab' && intent.kind === 'switch_tab') {
      const q = String(step.text ?? step.field ?? '').trim().toLowerCase();
      return !!q && (q === intent.query.toLowerCase() || q.includes(intent.query.toLowerCase()) || intent.query.toLowerCase().includes(q));
    }
  }
  return false;
}

export function createFastPath({
  enabled = () => true,
  allowActions = () => false,
  platform = process.platform,
  home = os.homedir(),
  resolveApp = null,
  resolveFolder = null,
  resolveGame = null,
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
  let pendingTextLen = 0;
  let lastExecuted = null;
  let awaiting = null; // { kind: 'game', until: number }

  const pendingFollowUp = () => {
    if (!awaiting) return null;
    if (now() > awaiting.until) { awaiting = null; return null; }
    return awaiting.kind;
  };
  const expectFollowUp = (kind, { ttlMs = 45_000 } = {}) => {
    awaiting = kind ? { kind: String(kind), until: now() + Math.max(1000, ttlMs) } : null;
  };
  const noteUserUtterance = (text) => {
    const s = normalize(text);
    if (!s) return;
    if (WANTS_GAME_RE.test(s)) {
      expectFollowUp('game');
      return;
    }
    if (pendingFollowUp() === 'game' && (/\b(?:cancel|never\s*mind|stop|forget it|not now|no thanks|nope)\b/i.test(s) || s.length > 80)) {
      awaiting = null;
    }
  };
  const noteAssistantReply = (text) => {
    const s = String(text ?? '');
    if (WHICH_GAME_REPLY_RE.test(s)) {
      expectFollowUp('game');
    }
  };

  const matchOpts = () => ({ platform, allowActions: !!allowActions(), home, resolveApp, resolveFolder, resolveGame, awaiting: pendingFollowUp() });

  function cancelPending() {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
    pendingKey = null;
    pendingTextLen = 0;
  }

  function clear() {
    cancelPending();
    recent = [];
    recentOpens = [];
    awaiting = null;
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
    if (intent.kind === 'launch_game' && pendingFollowUp() === 'game') {
      awaiting = null;
    }
    const entry = { turnId: myTurn, intent, label: intent.label, ack: intent.ack, at: now(), used: false, usedSteps: intent.kind === 'chain' ? new Set() : null, ok: true };
    recent.push(entry);
    if (OPEN_KINDS.has(intent.kind)) recentOpens.push(entry);
    if (intent.kind === 'chain') {
      for (const st of intent.steps) {
        if (OPEN_KINDS.has(st.kind)) recentOpens.push({ turnId: myTurn, intent: st, label: st.label, ack: st.ack, at: entry.at, used: false, ok: true });
      }
    }
    const execRecord = { turnId: myTurn, intent, key: intent.key, label: intent.label, ack: intent.ack, rawText, at: entry.at, ok: false };
    lastExecuted = execRecord;
    const startAt = entry.at;
    Promise.resolve()
      .then(() => execute(intent))
      .then((res) => {
        const ok = res !== false;
        entry.ok = ok;
        execRecord.ok = ok;
        if (typeof res === 'string' && res.trim()) {
          entry.ack = res.trim();
          execRecord.ack = entry.ack;
        }
        if (intent.kind === 'chain' && !ok) {
          for (const oe of recentOpens) {
            if (oe.turnId === myTurn && oe.at === entry.at) oe.ok = false;
          }
        }
        onExecuted({ intent, label: intent.label, ack: entry.ack, ms: now() - startAt, ok, rawText });
      })
      .catch(() => {
        entry.ok = false;
        execRecord.ok = false;
        if (intent.kind === 'chain') {
          for (const oe of recentOpens) {
            if (oe.turnId === myTurn && oe.at === entry.at) oe.ok = false;
          }
        }
        onExecuted({ intent, label: intent.label, ack: intent.ack, ms: now() - startAt, ok: false, rawText });
      });
  }

  function feedPartial(text) {
    if (!enabled()) return false;
    const trimmedLen = String(text ?? '').trim().length;
    const intent = matchFastIntent(text, matchOpts());
    if (!intent) {
      // If user kept speaking past the pending phrase (e.g. "what time is it" -> "what time is it in Tokyo"), cancel it.
      if (pendingTimer && (trimmedLen > 28 || (pendingTextLen > 0 && trimmedLen > pendingTextLen + 2))) cancelPending();
      return false;
    }
    const verdict = checkFastPathAction(intent, home);
    if (verdict.level !== SAFE) return false;
    if (firedKeys.has(intent.key)) return false;

    const myTurn = turnId;
    if (intent.debounceMs > 0) {
      cancelPending();
      pendingKey = intent.key;
      pendingTextLen = trimmedLen;
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        pendingKey = null;
        pendingTextLen = 0;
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
      if (entry.intent.kind === 'chain') {
        if (t - entry.at > OPEN_DEDUPE_TTL_MS) continue;
        for (let i = 0; i < entry.intent.steps.length; i++) {
          if (entry.usedSteps.has(i)) continue;
          const st = entry.intent.steps[i];
          const ttl = OPEN_KINDS.has(st.kind) ? OPEN_DEDUPE_TTL_MS : DEDUPE_TTL_MS;
          if (t - entry.at > ttl) continue;
          if (matchesToolCall(st, name, args)) {
            if (!OPEN_KINDS.has(st.kind)) entry.usedSteps.add(i);
            if (entry.usedSteps.size >= entry.intent.steps.length) entry.used = true;
            return { label: st.label, ack: st.ack, key: st.key };
          }
        }
        continue;
      }
      const ttl = OPEN_KINDS.has(entry.intent.kind) ? OPEN_DEDUPE_TTL_MS : DEDUPE_TTL_MS;
      if (t - entry.at > ttl) continue;
      if (matchesToolCall(entry.intent, name, args)) {
        if (!OPEN_KINDS.has(entry.intent.kind)) entry.used = true;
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
    if (!lastExecuted || !lastExecuted.ok || lastExecuted.turnId !== turnId) return null;
    const intent = matchFastIntent(finalText, { ...matchOpts(), awaiting: lastExecuted.intent.kind === 'launch_game' ? 'game' : pendingFollowUp() });
    if (!intent || intent.key !== lastExecuted.key) return null;
    return lastExecuted;
  }

  return {
    newTurn,
    feedPartial,
    consumeToolCall,
    wasHandled,
    clear,
    expectFollowUp,
    noteUserUtterance,
    noteAssistantReply,
    pendingFollowUp,
    get lastExecuted() { return lastExecuted; },
  };
}
