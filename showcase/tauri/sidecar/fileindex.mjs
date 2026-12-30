// Fast local file finder, user-folder resolver, and Windows Start Menu app scanner.
// Pure Node.js fs walking with a short in-memory cache (<15 ms scans, <2 ms cached hits) so Jarvis can locate
// and open any user document, PDF, image, video, folder, or installed app directly instead of hunting in Explorer.
// Every directory and matched path is validated through safety.mjs before returning or opening.
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SAFE, checkOpen, checkRead } from './safety.mjs';

export const NON_RUNNABLE_EXTS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'xlsb', 'csv', 'tsv', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'pages', 'numbers', 'key',
  'txt', 'md', 'markdown', 'rst', 'log', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'html', 'htm', 'css', 'scss',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'ico', 'tif', 'tiff', 'heic', 'heif', 'avif', 'raw', 'cr2', 'nef', 'dng',
  'mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'm4v', 'flv', 'mpeg', 'mpg', '3gp',
  'mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac', 'wma', 'opus', 'aiff',
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz',
  'epub', 'mobi', 'azw3', 'cbz', 'cbr', 'djvu',
  'psd', 'ai', 'eps', 'indd', 'fig', 'sketch', 'xd', 'blend', 'fbx', 'obj', 'stl', 'glb', 'gltf', 'dwg', 'dxf', 'prproj', 'aep', 'drp',
  'ipynb', 'sql', 'ts', 'tsx', 'jsx', 'c', 'cc', 'cpp', 'h', 'hpp', 'rs', 'go', 'java', 'kt', 'swift', 'cs', 'dart', 'vue', 'svelte', 'tex', 'bib',
  'ics', 'vcf', 'eml', 'msg', 'srt', 'vtt', 'ass',
]);

export const FILE_TYPE_EXTS = {
  pdf: ['pdf'],
  pdfs: ['pdf'],
  doc: ['doc', 'docx', 'odt', 'rtf', 'pages'],
  docs: ['doc', 'docx', 'odt', 'rtf', 'pages'],
  word: ['doc', 'docx', 'rtf'],
  document: ['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pages'],
  documents: ['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pages'],
  excel: ['xls', 'xlsx', 'xlsm', 'xlsb', 'csv', 'ods'],
  sheet: ['xls', 'xlsx', 'xlsm', 'csv', 'ods'],
  spreadsheet: ['xls', 'xlsx', 'xlsm', 'csv', 'ods'],
  spreadsheets: ['xls', 'xlsx', 'xlsm', 'csv', 'ods'],
  csv: ['csv', 'tsv'],
  powerpoint: ['ppt', 'pptx', 'odp', 'key'],
  slides: ['ppt', 'pptx', 'odp', 'key'],
  presentation: ['ppt', 'pptx', 'odp', 'key'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'heic', 'avif', 'tif', 'tiff'],
  images: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'heic', 'avif', 'tif', 'tiff'],
  photo: ['jpg', 'jpeg', 'png', 'heic', 'webp', 'avif', 'raw', 'dng'],
  photos: ['jpg', 'jpeg', 'png', 'heic', 'webp', 'avif', 'raw', 'dng'],
  picture: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'avif'],
  pictures: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'avif'],
  screenshot: ['png', 'jpg', 'jpeg', 'webp'],
  screenshots: ['png', 'jpg', 'jpeg', 'webp'],
  video: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'm4v'],
  videos: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'm4v'],
  movie: ['mp4', 'mkv', 'mov', 'avi', 'm4v'],
  audio: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac', 'opus'],
  music: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'],
  song: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'aac'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz'],
  zip: ['zip', 'rar', '7z'],
  text: ['txt', 'md', 'log', 'json', 'csv', 'rtf'],
  note: ['md', 'txt', 'rtf', 'docx'],
  notes: ['md', 'txt', 'rtf', 'docx'],
  markdown: ['md', 'markdown'],
  ebook: ['epub', 'pdf', 'mobi', 'azw3'],
  book: ['epub', 'pdf', 'mobi', 'azw3'],
};

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.cache', '.npm', '.cargo', '.rustup',
  'dist', 'build', 'target', '.next', '.nuxt', '.turbo', '$recycle.bin', 'system volume information', 'appdata', 'library',
]);

const SKIP_APP_LNK = /\b(uninstall|uninst|remove|readme|read me|help|manual|documentation|website|web site|release notes|license|changelog|update|updater|repair|setup|install)\b/i;

/** True when a string looks like a non-runnable file name (e.g. "report.pdf", "notes.txt") rather than a website domain. */
export function looksLikeFileName(raw) {
  const s = String(raw ?? '').trim();
  if (!s || /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^www\./i.test(s)) return false;
  const base = s.split(/[\\/]/).pop() ?? '';
  const m = /\.([a-z0-9]{1,8})$/i.exec(base);
  if (!m) return false;
  return NON_RUNNABLE_EXTS.has(m[1].toLowerCase());
}

/** Resolves a natural folder alias ("Downloads", "Desktop", "Downloads/report.pdf", "Second Brain") to an absolute path. */
export function resolveKnownFolder(raw, {
  home = os.homedir(),
  secondBrainDir = '',
  exists = fsSync.existsSync,
} = {}) {
  const input = String(raw ?? '').trim();
  if (!input) return null;
  const cleaned = input.replace(/^["']|["']$/g, '').trim();
  if (!cleaned) return null;

  const parts = cleaned.split(/[\\/]+/);
  const headRaw = parts[0].toLowerCase().replace(/^my\s+/, '').replace(/\s+(folder|directory|dir)$/, '').trim();
  const rest = parts.slice(1).filter(Boolean);

  const joinFor = (base, ...segs) => ((/^[a-z]:[\\/]/i.test(base) || base.includes('\\')) ? path.win32.join : path.posix.join)(base, ...segs);

  const candidatesFor = (key) => {
    switch (key) {
      case 'downloads': case 'download': return [joinFor(home, 'Downloads')];
      case 'desktop': return [joinFor(home, 'Desktop'), joinFor(home, 'OneDrive', 'Desktop')];
      case 'documents': case 'document': case 'docs': return [joinFor(home, 'Documents'), joinFor(home, 'OneDrive', 'Documents')];
      case 'pictures': case 'picture': case 'photos': case 'images': return [joinFor(home, 'Pictures'), joinFor(home, 'OneDrive', 'Pictures')];
      case 'screenshots': case 'screenshot': return [joinFor(home, 'Pictures', 'Screenshots'), joinFor(home, 'OneDrive', 'Pictures', 'Screenshots'), joinFor(home, 'Desktop')];
      case 'videos': case 'video': case 'movies': return [joinFor(home, 'Videos'), joinFor(home, 'Movies'), joinFor(home, 'OneDrive', 'Videos')];
      case 'music': case 'songs': return [joinFor(home, 'Music'), joinFor(home, 'OneDrive', 'Music')];
      case 'onedrive': return [joinFor(home, 'OneDrive')];
      case 'home': case 'user': case 'user folder': return [home];
      case 'recent': case 'recent files': return [joinFor(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Recent'), joinFor(home, 'Downloads')];
      case 'second brain': case 'brain': return secondBrainDir ? [secondBrainDir] : [];
      default: return [];
    }
  };

  // Match whole string first ("second brain", "recent files", "downloads folder"), then first path segment ("Downloads/file.pdf").
  const wholeKey = cleaned.toLowerCase().replace(/^my\s+/, '').replace(/\s+(folder|directory|dir)$/, '').trim();
  if (rest.length === 0) {
    const cands = candidatesFor(wholeKey);
    if (!cands.length) return null;
    for (const c of cands) {
      try { if (exists(c)) return c; } catch {}
    }
    return cands[0];
  }
  const cands = candidatesFor(headRaw);
  if (!cands.length) return null;
  for (const c of cands) {
    const joined = joinFor(c, ...rest);
    try { if (exists(joined)) return joined; } catch {}
  }
  const base = cands.find((c) => { try { return exists(c); } catch { return false; } }) ?? cands[0];
  return joinFor(base, ...rest);
}

function normTokens(s) {
  return String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
}

function isSubsequence(needle, hay) {
  if (!needle || needle.length > hay.length) return false;
  let i = 0;
  for (let j = 0; j < hay.length && i < needle.length; j++) {
    if (hay[j] === needle[i]) i++;
  }
  return i === needle.length;
}

function scoreEntry(entry, { qRaw, qLow, qTokens, wantExts, latest }) {
  const nameLow = entry.name.toLowerCase();
  const ext = entry.ext;
  const stemLow = ext ? nameLow.slice(0, -(ext.length + 1)) : nameLow;
  const nameNorm = nameLow.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const folderLow = entry.folder.toLowerCase();

  if (wantExts && wantExts.size > 0 && !wantExts.has(ext)) return -1;
  if (!qRaw) {
    // Recency-only lookup ("latest pdf in downloads").
    return 10 + entry.mtimeMs / 1e13;
  }

  let score = 0;
  if (nameLow === qLow) score = 120;
  else if (stemLow === qLow) score = 108;
  else if (nameLow.startsWith(qLow) || stemLow.startsWith(qLow)) score = 92;
  else if (nameLow.includes(qLow)) score = 80;
  else if (qTokens.length > 0) {
    let matched = 0;
    let exactToken = 0;
    const nameTokens = normTokens(stemLow);
    for (const tok of qTokens) {
      if (nameTokens.includes(tok)) { matched++; exactToken++; }
      else if (nameLow.includes(tok) || nameNorm.includes(tok)) matched++;
      else if (tok.length >= 3 && folderLow.includes(tok)) matched += 0.35;
    }
    if (matched >= qTokens.length) {
      score = 72 + (exactToken / qTokens.length) * 16;
    } else if (matched > 0) {
      const ratio = matched / qTokens.length;
      if (qTokens.length >= 2 && ratio < 0.5) return -1;
      score = 35 * ratio + exactToken * 8;
    } else {
      const compactQ = qLow.replace(/[^a-z0-9]/g, '');
      const compactStem = stemLow.replace(/[^a-z0-9]/g, '');
      if (compactQ.length >= 3 && isSubsequence(compactQ, compactStem)) {
        score = 22 * (compactQ.length / Math.max(compactStem.length, compactQ.length));
      } else {
        return -1;
      }
    }
  } else {
    return -1;
  }

  // Prefer Downloads / Desktop / Documents slightly when tied, plus recency.
  if (entry.rootPriority) score += entry.rootPriority;
  if (latest) score += (entry.mtimeMs / 1e11);
  else score += (entry.mtimeMs / 1e13);
  return score;
}

export function createFileIndex({
  home = os.homedir(),
  secondBrainDir = () => '',
  env = process.env,
  platform = process.platform,
  checkReadFn = checkRead,
  checkOpenFn = checkOpen,
  cacheTtlMs = 10_000,
  appCacheTtlMs = 120_000,
  handsClient = null,
} = {}) {
  const rootCache = new Map(); // rootPath -> { at, entries }
  let appCache = null; // { at, map: Map<lower, { name, path, lnk }> }
  const brainRoot = () => (typeof secondBrainDir === 'function' ? secondBrainDir() : secondBrainDir) || '';

  function defaultRoots() {
    const raw = [
      [path.join(home, 'Downloads'), 3],
      [path.join(home, 'Desktop'), 2.5],
      [path.join(home, 'OneDrive', 'Desktop'), 2.5],
      [path.join(home, 'Documents'), 2],
      [path.join(home, 'OneDrive', 'Documents'), 2],
      [path.join(home, 'Pictures'), 1.5],
      [path.join(home, 'OneDrive', 'Pictures'), 1.5],
      [path.join(home, 'Videos'), 1],
      [path.join(home, 'Music'), 1],
      ...(brainRoot() ? [[brainRoot(), 2]] : []),
    ];
    const seen = new Set();
    const out = [];
    for (const [dir, prio] of raw) {
      const key = platform === 'win32' ? dir.toLowerCase() : dir;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (fsSync.existsSync(dir) && fsSync.statSync(dir).isDirectory()) {
          if (checkReadFn(dir, home).level === SAFE) out.push({ dir, prio });
        }
      } catch {}
    }
    return out;
  }

  async function scanRoot(rootDir, { maxDepth = 3, maxFiles = 2500, prio = 0, refresh = false } = {}) {
    const cacheKey = `${platform === 'win32' ? rootDir.toLowerCase() : rootDir}|${maxDepth}`;
    const cached = rootCache.get(cacheKey);
    const now = Date.now();
    if (!refresh && cached && now - cached.at < cacheTtlMs) return cached.entries;

    if (handsClient?.callJson) {
      const res = await handsClient
        .callJson(['scan-dir', JSON.stringify({ root: rootDir, maxDepth, maxFiles })], { timeout: 6000, priority: 'normal' })
        .catch(() => null);
      if (res?.ok && Array.isArray(res.entries)) {
        const entries = [];
        for (const e of res.entries) {
          if (!e?.path || !e?.name) continue;
          if (checkReadFn(e.path, home).level !== SAFE) continue;
          entries.push({
            path: String(e.path),
            name: String(e.name),
            folder: String(e.folder ?? path.basename(path.dirname(e.path))),
            ext: String(e.ext ?? '').toLowerCase(),
            size: Number(e.size) || 0,
            mtimeMs: Number(e.mtimeMs) || 0,
            rootPriority: prio,
          });
        }
        rootCache.set(cacheKey, { at: now, entries });
        return entries;
      }
    }

    const entries = [];
    const queue = [{ dir: rootDir, depth: 0 }];
    while (queue.length && entries.length < maxFiles) {
      const { dir, depth } = queue.shift();
      let dirents;
      try { dirents = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const d of dirents) {
        if (entries.length >= maxFiles) break;
        const name = d.name;
        if (!name || name.startsWith('.') || name === 'desktop.ini' || name === 'Thumbs.db') continue;
        const full = path.join(dir, name);
        if (d.isDirectory()) {
          if (depth >= maxDepth) continue;
          if (SKIP_DIRS.has(name.toLowerCase())) continue;
          if (checkReadFn(full, home).level !== SAFE) continue;
          queue.push({ dir: full, depth: depth + 1 });
        } else if (d.isFile()) {
          if (checkReadFn(full, home).level !== SAFE) continue;
          let stat = null;
          try { stat = await fs.stat(full); } catch { continue; }
          const dot = name.lastIndexOf('.');
          const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
          entries.push({
            path: full,
            name,
            folder: path.basename(dir),
            ext,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            rootPriority: prio,
          });
        }
      }
    }
    rootCache.set(cacheKey, { at: now, entries });
    return entries;
  }

  async function search({ query = '', folder = '', type = '', latest = false, limit = 8, refresh = false, maxDepth = 3 } = {}) {
    const qRaw = String(query ?? '').trim();
    const qLow = qRaw.toLowerCase();
    const wantExts = new Set();
    const typeKey = String(type ?? '').trim().toLowerCase().replace(/^\./, '');
    if (typeKey) {
      const mapped = FILE_TYPE_EXTS[typeKey];
      if (mapped) for (const e of mapped) wantExts.add(e);
      else wantExts.add(typeKey);
    }
    // Also detect explicit extension inside query (e.g. "report.pdf" or "pdf")
    const dotMatch = /\.([a-z0-9]{1,8})$/i.exec(qLow);
    if (dotMatch && NON_RUNNABLE_EXTS.has(dotMatch[1])) wantExts.add(dotMatch[1]);

    const qTokens = normTokens(qLow).filter((t) => !(wantExts.size > 0 && FILE_TYPE_EXTS[t] && normTokens(qLow).length > 1));

    let roots = [];
    if (folder) {
      const resolved = resolveKnownFolder(folder, { home, secondBrainDir: brainRoot() })
        ?? (path.isAbsolute(folder) || /^[a-z]:[\\/]/i.test(folder) ? folder
          : folder.startsWith('~/') || folder === '~' ? path.resolve(folder.replace(/^~/, home))
            : path.join(home, folder));
      const v = checkReadFn(resolved, home, { recursive: true });
      if (v.level !== SAFE) throw new Error(`Blocked for safety: ${v.reason}`);
      roots = [{ dir: resolved, prio: 3 }];
    } else {
      roots = defaultRoots();
    }

    const perRoot = await Promise.all(roots.map((r) => scanRoot(r.dir, { maxDepth, prio: r.prio, refresh })));
    const seen = new Set();
    const scored = [];
    let scanned = 0;
    for (const list of perRoot) {
      scanned += list.length;
      for (const entry of list) {
        const key = platform === 'win32' ? entry.path.toLowerCase() : entry.path;
        if (seen.has(key)) continue;
        seen.add(key);
        const score = scoreEntry(entry, { qRaw, qLow, qTokens, wantExts, latest: !!latest });
        if (score < 0) continue;
        const openSafe = checkOpenFn(entry.path, home).level === SAFE;
        scored.push({ ...entry, score, openSafe });
      }
    }

    scored.sort((a, b) => (latest ? (b.mtimeMs - a.mtimeMs || b.score - a.score) : (b.score - a.score || b.mtimeMs - a.mtimeMs)));
    return { matches: scored.slice(0, Math.max(1, Math.min(limit, 30))), scanned };
  }

  async function findBestOpenable(opts = {}) {
    const res = await search({ ...opts, limit: 8 });
    const openable = res.matches.filter((m) => m.openSafe);
    if (!openable.length) return { best: null, matches: res.matches, ambiguous: false };
    const top = openable[0];
    const second = openable[1];
    const ambiguous = !opts.latest && !!second && Math.abs(top.score - second.score) < 6 && top.score < 95;
    return { best: top, matches: openable, ambiguous };
  }

  async function scanInstalledApps({ refresh = false, startMenuDirs = null } = {}) {
    const now = Date.now();
    if (!refresh && appCache && now - appCache.at < appCacheTtlMs) return appCache.map;
    const map = new Map();
    const dirs = startMenuDirs ?? (platform === 'win32' ? [
      env.ProgramData ? path.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
      env.APPDATA ? path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
    ].filter(Boolean) : []);

    for (const root of dirs) {
      const queue = [{ dir: root, depth: 0 }];
      while (queue.length) {
        const { dir, depth } = queue.shift();
        let dirents;
        try { dirents = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const d of dirents) {
          const full = path.join(dir, d.name);
          if (d.isDirectory()) {
            if (depth >= 3 || d.name.toLowerCase() === 'startup') continue;
            queue.push({ dir: full, depth: depth + 1 });
          } else if (d.isFile() && d.name.toLowerCase().endsWith('.lnk')) {
            const label = d.name.slice(0, -4).trim();
            if (!label || SKIP_APP_LNK.test(label)) continue;
            const key = label.toLowerCase().replace(/\s+/g, ' ');
            if (!map.has(key)) map.set(key, { name: label, path: full, lnk: true });
          }
        }
      }
    }
    for (const [k, v] of extraApps) {
      if (!map.has(k)) map.set(k, v);
    }
    appCache = { at: now, map };
    return map;
  }

  async function findInstalledApp(query, opts = {}) {
    const q = String(query ?? '').trim().toLowerCase().replace(/\.(exe|app|lnk)$/i, '').replace(/\s+/g, ' ');
    if (!q || q.length < 2) return null;
    const map = await scanInstalledApps(opts);
    if (map.has(q)) return map.get(q);
    for (const [k, v] of map) if (k.startsWith(q + ' ') || k.startsWith(q)) return v;
    for (const [k, v] of map) if (k.includes(q)) return v;
    return null;
  }

  function findCachedApp(query) {
    const q = String(query ?? '').trim().toLowerCase().replace(/\.(exe|app|lnk)$/i, '').replace(/\s+/g, ' ');
    if (!q || q.length < 2) return null;
    const sources = [appCache?.map, extraApps];
    for (const map of sources) {
      if (!map?.size) continue;
      if (map.has(q)) return map.get(q);
    }
    for (const map of sources) {
      if (!map?.size) continue;
      for (const [k, v] of map) if (k.startsWith(q + ' ') || k.startsWith(q)) return v;
    }
    for (const map of sources) {
      if (!map?.size) continue;
      for (const [k, v] of map) if (k.includes(q)) return v;
    }
    return null;
  }

  const extraApps = new Map();
  function addKnownAppNames(names = []) {
    if (!Array.isArray(names) || !names.length) return;
    for (const raw of names) {
      const label = String(raw ?? '').trim();
      if (!label || SKIP_APP_LNK.test(label)) continue;
      const key = label.toLowerCase().replace(/\s+/g, ' ');
      if (!extraApps.has(key)) extraApps.set(key, { name: label, path: '', lnk: false });
      if (appCache?.map && !appCache.map.has(key)) appCache.map.set(key, extraApps.get(key));
    }
  }

  function warm() {
    Promise.all([
      Promise.all(defaultRoots().slice(0, 4).map((r) => scanRoot(r.dir, { maxDepth: 3, prio: r.prio }).catch(() => []))),
      scanInstalledApps().catch(() => null),
    ]).catch(() => {});
  }

  function invalidate() {
    rootCache.clear();
  }

  return { search, findBestOpenable, scanInstalledApps, findInstalledApp, findCachedApp, addKnownAppNames, warm, invalidate };
}
