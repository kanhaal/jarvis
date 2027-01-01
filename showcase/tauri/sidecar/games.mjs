// Smart PC game catalog and parallel game + companion app launcher (Steam, Epic Games, .url shortcuts, Start Menu).
// Every game launch target and companion app is validated via safety.mjs checkOpen before launching.
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { BLOCK, SAFE, checkOpen, isSafeGameUri } from './safety.mjs';
import { readJson, writeJson } from './store.mjs';

export const GAME_ALIASES = {
  val: 'valorant',
  valorant: 'valorant',
  cs: 'counter-strike 2',
  cs2: 'counter-strike 2',
  csgo: 'counter-strike 2',
  gta: 'grand theft auto v',
  'gta 5': 'grand theft auto v',
  'gta v': 'grand theft auto v',
  gta5: 'grand theft auto v',
  gtav: 'grand theft auto v',
  mc: 'minecraft',
  lol: 'league of legends',
  league: 'league of legends',
  cod: 'call of duty',
  warzone: 'call of duty',
  r6: 'rainbow six siege',
  siege: 'rainbow six siege',
  rl: 'rocket league',
  ow: 'overwatch',
  ow2: 'overwatch',
  rdr2: 'red dead redemption 2',
  'red dead': 'red dead redemption 2',
  bg3: "baldur's gate 3",
  fc: 'ea sports fc',
  fifa: 'ea sports fc',
  dota: 'dota 2',
  apex: 'apex legends',
  pubg: 'pubg',
  genshin: 'genshin impact',
  cyberpunk: 'cyberpunk 2077',
  elden: 'elden ring',
  fortnite: 'fortnite',
  roblox: 'roblox',
  helldivers: 'helldivers 2',
  rivals: 'marvel rivals',
  wow: 'world of warcraft',
  poe: 'path of exile',
  poe2: 'path of exile',
};

const KNOWN_GAME_RE = /\b(valorant|league of legends|minecraft|roblox|fortnite|grand theft auto|counter-?strike|dota|apex legends|overwatch|call of duty|rainbow six|rocket league|elden ring|cyberpunk|red dead|pubg|genshin impact|honkai|wuthering waves|baldur'?s gate|helldivers|marvel rivals|fifa|ea sports fc|forza|halo|sea of thieves|terraria|stardew valley|hollow knight|hades|factorio|satisfactory|palworld|lethal company|phasmophobia|dead by daylight|rust|escape from tarkov|destiny|warframe|path of exile|world of warcraft|diablo|hearthstone|starcraft|sims|civilization|trackmania|geometry dash|among us|fall guys|street fighter|tekken|mortal kombat|chess)\b/i;

const SKIP_GAME_RE = /\b(steamworks|redistributable|proton|steam linux runtime|steamvr|dedicated server|sdk|soundtrack|wallpaper engine|lossless scaling|benchmark|uninstall|setup|updater|crash reporter)\b/i;

const COMPANION_CANDIDATES = ['Discord', 'Spotify', 'OBS', 'Medal', 'Steam', 'Xbox'];

const keyOf = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const normText = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const compact = (s) => normText(s).replace(/\s+/g, '');

function isSubsequence(needle, hay) {
  if (!needle || needle.length > hay.length) return false;
  let i = 0;
  for (let j = 0; j < hay.length && i < needle.length; j++) {
    if (hay[j] === needle[i]) i++;
  }
  return i === needle.length;
}

/** Parses Steam libraryfolders.vdf text and returns unique library root paths. */
export function parseSteamLibraryFolders(vdfText) {
  const text = String(vdfText ?? '');
  const out = [];
  const seen = new Set();
  const re = /"path"\s+"((?:\\.|[^"\\])*)"/gi;
  let m;
  while ((m = re.exec(text))) {
    const lib = m[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"').trim();
    if (!lib) continue;
    const k = lib.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(lib);
  }
  return out;
}

/** Parses one Steam appmanifest_*.acf file into a safe game entry (or null if skipped/invalid). */
export function parseSteamManifest(acfText) {
  const text = String(acfText ?? '');
  const idMatch = /"appid"\s+"(\d{1,12})"/i.exec(text);
  const nameMatch = /"name"\s+"((?:\\.|[^"\\])*)"/i.exec(text);
  if (!idMatch || !nameMatch) return null;
  const appId = idMatch[1];
  if (appId === '228980') return null; // Steamworks Common Redistributables
  const name = nameMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
  if (!name || SKIP_GAME_RE.test(name)) return null;
  const target = `steam://rungameid/${appId}`;
  if (!isSafeGameUri(target)) return null;
  return { name, appId, target, source: 'steam' };
}

/** Parses an Epic Games Launcher .item manifest JSON into a safe game entry (or null). */
export function parseEpicManifest(jsonText) {
  let obj;
  try { obj = JSON.parse(String(jsonText ?? '')); } catch { return null; }
  if (!obj || typeof obj !== 'object' || obj.bIsIncompleteInstall === true) return null;
  const name = String(obj.DisplayName ?? '').trim();
  const ns = String(obj.CatalogNamespace ?? '').trim();
  const item = String(obj.CatalogItemId ?? '').trim();
  const appName = String(obj.AppName ?? '').trim();
  if (!name || !ns || !item || !appName || SKIP_GAME_RE.test(name)) return null;
  const spec = `${encodeURIComponent(ns)}:${encodeURIComponent(item)}:${encodeURIComponent(appName)}`;
  const target = `com.epicgames.launcher://apps/${spec}?action=launch&silent=true`;
  if (!isSafeGameUri(target)) return null;
  return { name, target, source: 'epic' };
}

/** Parses a Windows .url internet shortcut and keeps it only when it points to a strictly safe game URI. */
export function parseUrlShortcut(iniText) {
  const m = /^\s*URL\s*=\s*(.+?)\s*$/im.exec(String(iniText ?? ''));
  if (!m) return null;
  const url = m[1].trim();
  if (!isSafeGameUri(url)) return null;
  return { target: url };
}

function scoreGame(gameName, rawQuery, aliasQuery) {
  const nameLow = keyOf(gameName);
  const nameNorm = normText(gameName);
  const nameCompact = compact(gameName);
  const candidates = [...new Set([keyOf(rawQuery), keyOf(aliasQuery)].filter(Boolean))];
  let best = -1;

  for (const q of candidates) {
    const qNorm = normText(q);
    const qCompact = compact(q);
    if (!qNorm) continue;
    let score = -1;
    if (nameLow === q || nameNorm === qNorm) score = 120;
    else if (nameNorm.startsWith(qNorm)) score = 100;
    else {
      const nTokens = nameNorm.split(' ').filter(Boolean);
      const qTokens = qNorm.split(' ').filter(Boolean);
      const allWhole = qTokens.length > 0 && qTokens.every((t) => nTokens.includes(t));
      if (allWhole) score = 88 + (qTokens.length / Math.max(nTokens.length, 1)) * 8;
      else if (qNorm.length >= 3 && nameNorm.includes(qNorm)) score = 74;
      else if (qTokens.length > 1) {
        const hits = qTokens.filter((t) => nTokens.includes(t) || nameNorm.includes(t)).length;
        if (hits / qTokens.length >= 0.6) score = 55 * (hits / qTokens.length);
      } else if (qCompact.length >= 3 && isSubsequence(qCompact, nameCompact) && qCompact.length / Math.max(nameCompact.length, 1) >= 0.35) {
        score = 38 * (qCompact.length / Math.max(nameCompact.length, 1));
      }
    }
    if (score > best) best = score;
  }
  return best;
}

function defaultState() {
  return { defaultCompanions: null, profiles: {}, recent: [] };
}

export function createGameCatalog({
  dir,
  home = os.homedir(),
  env = process.env,
  platform = process.platform,
  fileIndex = null,
  openTarget = null,
  setVolume = null,
  steamDirs = null,
  epicDir = null,
  urlDirs = null,
  cacheTtlMs = 120_000,
} = {}) {
  const stateFile = path.join(dir, 'games.json');
  let gameCache = [];
  let companionCache = [];
  let cacheAt = 0;

  function loadState() {
    const raw = readJson(stateFile);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultState();
    return {
      defaultCompanions: Array.isArray(raw.defaultCompanions) ? raw.defaultCompanions.filter((c) => typeof c === 'string' && c.trim()) : null,
      profiles: raw.profiles && typeof raw.profiles === 'object' && !Array.isArray(raw.profiles) ? { ...raw.profiles } : {},
      recent: Array.isArray(raw.recent) ? raw.recent.filter((g) => typeof g === 'string' && g.trim()).slice(0, 12) : [],
    };
  }

  async function saveState(st) {
    await writeJson(stateFile, st);
  }

  function resolveSteamRoots() {
    if (Array.isArray(steamDirs)) return steamDirs;
    if (platform === 'win32') {
      return [
        path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam'),
        path.join(env.ProgramFiles || 'C:\\Program Files', 'Steam'),
      ];
    }
    if (platform === 'darwin') return [path.join(home, 'Library', 'Application Support', 'Steam')];
    return [
      path.join(home, '.local', 'share', 'Steam'),
      path.join(home, '.steam', 'steam'),
    ];
  }

  function resolveEpicDir() {
    if (epicDir !== null) return epicDir;
    if (platform === 'win32') {
      return path.join(env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
    }
    return '';
  }

  function resolveUrlDirs() {
    if (Array.isArray(urlDirs)) return urlDirs;
    if (platform !== 'win32') return [];
    return [
      path.join(home, 'Desktop'),
      path.join(home, 'OneDrive', 'Desktop'),
      env.ProgramData ? path.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
      env.APPDATA ? path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
    ].filter(Boolean);
  }

  function detectCompanionsFromApps(appsMap) {
    const found = [];
    const seen = new Set();
    for (const cand of COMPANION_CANDIDATES) {
      const low = cand.toLowerCase();
      let matched = false;
      if (appsMap?.size) {
        if (appsMap.has(low)) matched = true;
        else {
          for (const k of appsMap.keys()) {
            if (k === low || k.startsWith(`${low} `) || k.includes(` ${low}`)) { matched = true; break; }
          }
        }
      }
      if (!matched && fileIndex?.findCachedApp?.(low)) matched = true;
      if (matched && !seen.has(low)) {
        seen.add(low);
        found.push(cand);
      }
    }
    return found;
  }

  async function scanGames({ refresh = false } = {}) {
    if (!refresh && gameCache.length && Date.now() - cacheAt < cacheTtlMs) return gameCache;
    const byKey = new Map();
    const put = (entry) => {
      if (!entry?.name || !entry?.target) return;
      if (SKIP_GAME_RE.test(entry.name)) return;
      if (checkOpen(entry.target, home).level !== SAFE) return;
      const k = keyOf(entry.name);
      if (!byKey.has(k)) byKey.set(k, entry);
    };

    // 1. Steam libraries + manifests.
    const libPaths = new Set();
    for (const root of resolveSteamRoots()) {
      if (!root) continue;
      libPaths.add(root);
      const vdf = await fs.readFile(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8').catch(() => '');
      for (const p of parseSteamLibraryFolders(vdf)) libPaths.add(p);
    }
    for (const lib of libPaths) {
      const appsDir = path.join(lib, 'steamapps');
      const files = await fs.readdir(appsDir).catch(() => []);
      for (const f of files) {
        if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
        const acf = await fs.readFile(path.join(appsDir, f), 'utf8').catch(() => '');
        const parsed = parseSteamManifest(acf);
        if (parsed) put(parsed);
      }
    }

    // 2. Epic Games Launcher manifests.
    const epicRoot = resolveEpicDir();
    if (epicRoot) {
      const files = await fs.readdir(epicRoot).catch(() => []);
      for (const f of files) {
        if (!f.toLowerCase().endsWith('.item')) continue;
        const raw = await fs.readFile(path.join(epicRoot, f), 'utf8').catch(() => '');
        const parsed = parseEpicManifest(raw);
        if (parsed) put(parsed);
      }
    }

    // 3. .url game shortcuts (Desktop / Start Menu).
    for (const root of resolveUrlDirs()) {
      const queue = [{ dir: root, depth: 0 }];
      while (queue.length) {
        const cur = queue.shift();
        const ents = await fs.readdir(cur.dir, { withFileTypes: true }).catch(() => []);
        for (const ent of ents) {
          const full = path.join(cur.dir, ent.name);
          if (ent.isDirectory() && cur.depth < 2 && ent.name.toLowerCase() !== 'startup') {
            queue.push({ dir: full, depth: cur.depth + 1 });
          } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.url')) {
            const label = ent.name.slice(0, -4).trim();
            if (!label || SKIP_GAME_RE.test(label)) continue;
            const ini = await fs.readFile(full, 'utf8').catch(() => '');
            const parsed = parseUrlShortcut(ini);
            if (parsed) put({ name: label, target: parsed.target, source: 'shortcut' });
          }
        }
      }
    }

    // 4. Installed Start Menu / Get-StartApps games matching known titles.
    let appsMap = null;
    if (fileIndex?.scanInstalledApps) {
      appsMap = await fileIndex.scanInstalledApps({ refresh }).catch(() => null);
      if (appsMap?.size) {
        for (const [, app] of appsMap) {
          if (!app?.name || SKIP_GAME_RE.test(app.name)) continue;
          if (KNOWN_GAME_RE.test(app.name)) {
            const target = app.path && checkOpen(app.path, home).level === SAFE ? app.path : app.name;
            put({ name: app.name, target, source: 'app' });
          }
        }
      }
    }

    // 5. Saved games from games.json profiles.
    const st = loadState();
    for (const [k, prof] of Object.entries(st.profiles)) {
      if (prof?.name && prof?.target && !byKey.has(k)) {
        put({ name: prof.name, target: prof.target, source: prof.source || 'saved' });
      }
    }

    gameCache = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
    companionCache = detectCompanionsFromApps(appsMap);
    cacheAt = Date.now();
    return gameCache;
  }

  function matchFromList(list, query) {
    const raw = String(query ?? '').trim();
    if (!raw || !list.length) return null;
    const alias = GAME_ALIASES[keyOf(raw)] ?? '';
    let best = null;
    let bestScore = -1;
    for (const g of list) {
      const sc = scoreGame(g.name, raw, alias);
      if (sc > bestScore) {
        bestScore = sc;
        best = g;
      }
    }
    return bestScore >= 38 ? best : null;
  }

  function findCachedGame(query) {
    return matchFromList(gameCache, query);
  }

  async function findGame(query, { refresh = false } = {}) {
    const list = await scanGames({ refresh });
    return matchFromList(list, query);
  }

  function installedCompanions() {
    if (companionCache.length) return [...companionCache];
    return detectCompanionsFromApps(null);
  }

  function assertSafeTarget(target, label = 'target') {
    const v = checkOpen(target, home);
    if (v.level === BLOCK) throw new Error(`Blocked for safety (${label}): ${v.reason}`);
    return target;
  }

  async function configure({ game, companions, volume, setDefault = false } = {}) {
    const st = loadState();
    const cleanedCompanions = Array.isArray(companions)
      ? companions.map((c) => String(c ?? '').trim()).filter(Boolean).slice(0, 6)
      : undefined;
    if (cleanedCompanions) {
      for (const c of cleanedCompanions) assertSafeTarget(c, `companion "${c}"`);
    }
    const cleanVol = volume != null ? Math.max(0, Math.min(100, Math.round(Number(volume)))) : undefined;

    if (setDefault) {
      if (cleanedCompanions !== undefined) st.defaultCompanions = cleanedCompanions;
      await saveState(st);
      if (!game) {
        return `Saved default gaming companions: ${cleanedCompanions?.length ? cleanedCompanions.join(', ') : 'none'}.`;
      }
    }

    const gName = String(game ?? '').trim();
    if (!gName) throw new Error('Specify a game name (or set set_default: true for default companions).');
    const found = await findGame(gName).catch(() => null);
    const resolvedName = found?.name ?? gName;
    const k = keyOf(resolvedName);
    const prev = st.profiles[k] && typeof st.profiles[k] === 'object' ? st.profiles[k] : {};
    st.profiles[k] = {
      ...prev,
      name: resolvedName,
      ...(found?.target ? { target: found.target, source: found.source } : {}),
      ...(cleanedCompanions !== undefined ? { companions: cleanedCompanions } : {}),
      ...(cleanVol !== undefined ? { volume: cleanVol } : {}),
    };
    await saveState(st);
    return `Saved gaming setup for ${resolvedName}${cleanedCompanions !== undefined ? ` (companions: ${cleanedCompanions.length ? cleanedCompanions.join(', ') : 'none'})` : ''}${cleanVol !== undefined ? ` (volume: ${cleanVol}%)` : ''}.`;
  }

  async function launch(query, { companions, excludeCompanions = [], volume } = {}) {
    const raw = String(query ?? '').trim();
    if (!raw) throw new Error('Tell me which game to launch.');

    let found = await findGame(raw).catch(() => null);
    if (!found && fileIndex?.findInstalledApp) {
      const inst = await fileIndex.findInstalledApp(raw).catch(() => null);
      if (inst?.name) {
        const t = inst.path && checkOpen(inst.path, home).level === SAFE ? inst.path : inst.name;
        found = { name: inst.name, target: t, source: 'app' };
      }
    }
    const resolvedName = found?.name ?? raw;
    const target = found?.target ?? raw;
    assertSafeTarget(target, `game "${resolvedName}"`);

    const st = loadState();
    const k = keyOf(resolvedName);
    const prof = st.profiles[k] && typeof st.profiles[k] === 'object' ? st.profiles[k] : {};
    const avail = installedCompanions();
    let chosenCompanions;
    if (Array.isArray(companions)) {
      chosenCompanions = companions.map((c) => String(c ?? '').trim()).filter(Boolean).slice(0, 6);
    } else if (Array.isArray(prof.companions)) {
      chosenCompanions = [...prof.companions];
    } else if (Array.isArray(st.defaultCompanions)) {
      chosenCompanions = [...st.defaultCompanions];
    } else {
      chosenCompanions = avail.some((c) => c.toLowerCase() === 'discord') ? ['Discord'] : [];
    }

    const excluded = new Set((Array.isArray(excludeCompanions) ? excludeCompanions : []).map((c) => keyOf(c)));
    const seenComp = new Set([k]);
    const finalCompanions = [];
    for (const c of chosenCompanions) {
      const ck = keyOf(c);
      if (!ck || seenComp.has(ck) || excluded.has(ck)) continue;
      assertSafeTarget(c, `companion "${c}"`);
      seenComp.add(ck);
      finalCompanions.push(c);
    }

    const targetVol = volume != null
      ? Math.max(0, Math.min(100, Math.round(Number(volume))))
      : (prof.volume != null ? Math.max(0, Math.min(100, Math.round(Number(prof.volume)))) : null);

    const openFn = openTarget ?? (async () => {});
    const gamePromise = Promise.resolve().then(() => openFn(target));
    const compPromises = finalCompanions.map((c) => Promise.resolve().then(() => openFn(c)).then(() => ({ name: c, ok: true }), (err) => ({ name: c, ok: false, err: err?.message ?? String(err) })));
    const volPromise = targetVol != null && typeof setVolume === 'function'
      ? Promise.resolve().then(() => setVolume(targetVol)).then(() => true, () => false)
      : Promise.resolve(false);

    const [gameRes, compRes, volOk] = await Promise.all([
      gamePromise.then(() => ({ ok: true }), (err) => ({ ok: false, err: err?.message ?? String(err) })),
      Promise.all(compPromises),
      volPromise,
    ]);

    if (!gameRes.ok) {
      throw new Error(`Couldn't launch ${resolvedName}: ${gameRes.err}`);
    }

    const companionsOpened = compRes.filter((r) => r.ok).map((r) => r.name);
    const companionsFailed = compRes.filter((r) => !r.ok).map((r) => r.name);

    st.profiles[k] = {
      ...prof,
      name: resolvedName,
      target,
      source: found?.source || prof.source || 'app',
      lastPlayed: Date.now(),
      ...(Array.isArray(companions) ? { companions: finalCompanions } : {}),
      ...(volume != null ? { volume: targetVol } : {}),
    };
    st.recent = [resolvedName, ...st.recent.filter((n) => keyOf(n) !== k)].slice(0, 12);
    await saveState(st).catch(() => {});

    const compPart = companionsOpened.length ? ` alongside ${companionsOpened.join(', ')}` : '';
    const volPart = volOk && targetVol != null ? ` with volume at ${targetVol}%` : '';
    const failPart = companionsFailed.length ? ` (Couldn't open: ${companionsFailed.join(', ')}.)` : '';
    return {
      ok: true,
      game: resolvedName,
      source: found?.source || 'app',
      target,
      companionsOpened,
      companionsFailed,
      volumeSet: volOk ? targetVol : null,
      summary: `Launching ${resolvedName}${compPart}${volPart}, sir.${failPart}`,
    };
  }

  function liveSummary() {
    if (!gameCache.length) return '';
    const st = loadState();
    const recentKeys = new Set(st.recent.map(keyOf));
    const ordered = [
      ...st.recent.filter((n) => gameCache.some((g) => keyOf(g.name) === keyOf(n))),
      ...gameCache.map((g) => g.name).filter((n) => !recentKeys.has(keyOf(n))),
    ].slice(0, 12);
    const comps = installedCompanions();
    const parts = [`- Installed games (launch_game): ${ordered.join(', ')}`];
    if (comps.length) parts.push(`companions ready: ${comps.join(', ')}`);
    return parts.join(' · ');
  }

  function warm() {
    scanGames().catch(() => {});
  }

  return { scanGames, findGame, findCachedGame, installedCompanions, configure, launch, liveSummary, warm };
}

export function createGameTools({ games }) {
  return [{
    name: 'launch_game',
    description: 'Launch an installed PC game together with its companion setup (Discord, Spotify, etc.) in parallel, list discovered Steam/Epic/Start Menu games, or save per-game/default companion apps and volume.',
    parameters: z.object({
      action: z.enum(['launch', 'list', 'configure']).optional(),
      game: z.string().max(120).optional(),
      companions: z.array(z.string().max(120)).max(6).optional(),
      exclude_companions: z.array(z.string().max(60)).max(4).optional(),
      volume: z.number().int().min(0).max(100).optional(),
      set_default: z.boolean().optional(),
      refresh: z.boolean().optional(),
    }),
    execute: async ({ action = 'launch', game, companions, exclude_companions, volume, set_default = false, refresh = false }) => {
      if (action === 'list') {
        const list = await games.scanGames({ refresh });
        const comps = games.installedCompanions();
        if (!list.length) return `No installed games discovered yet.${comps.length ? ` Available companions: ${comps.join(', ')}.` : ''}`;
        return `Installed games (${list.length}): ${list.map((g) => `${g.name} [${g.source}]`).join(', ')}.${comps.length ? ` Companions ready: ${comps.join(', ')}.` : ''}`;
      }
      if (action === 'configure') {
        return games.configure({ game, companions, volume, setDefault: set_default });
      }
      const res = await games.launch(game, { companions, excludeCompanions: exclude_companions, volume });
      return res.summary;
    },
  }];
}
