// Game catalog & parallel launcher tests: Steam VDF/ACF, Epic manifests, .url shortcuts, aliases, companions, schema. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createGameCatalog, createGameTools, parseEpicManifest, parseSteamLibraryFolders, parseSteamManifest, parseUrlShortcut } from '../games.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Pure manifest & shortcut parsers.
{
  const vdf = `"libraryfolders" { "0" { "path" "C:\\\\Program Files (x86)\\\\Steam" } "1" { "path" "D:\\\\SteamLibrary" } }`;
  assert.deepEqual(parseSteamLibraryFolders(vdf), ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);

  const cs2 = `"AppState" { "appid" "730" "name" "Counter-Strike 2" }`;
  assert.deepEqual(parseSteamManifest(cs2), { name: 'Counter-Strike 2', appId: '730', target: 'steam://rungameid/730', source: 'steam' });
  assert.equal(parseSteamManifest(`"AppState" { "appid" "228980" "name" "Steamworks Common Redistributables" }`), null);
  assert.equal(parseSteamManifest(`"AppState" { "appid" "999" "name" "Proton Experimental" }`), null);

  const epicOk = JSON.stringify({ DisplayName: 'Fortnite', CatalogNamespace: 'fn', CatalogItemId: '4fe75', AppName: 'Fortnite', bIsIncompleteInstall: false });
  const epicParsed = parseEpicManifest(epicOk);
  assert.equal(epicParsed?.name, 'Fortnite');
  assert.equal(epicParsed?.target, 'com.epicgames.launcher://apps/fn:4fe75:Fortnite?action=launch&silent=true');
  assert.equal(parseEpicManifest(JSON.stringify({ DisplayName: 'Half', CatalogNamespace: 'a', CatalogItemId: 'b', AppName: 'c', bIsIncompleteInstall: true })), null);

  assert.deepEqual(parseUrlShortcut('[InternetShortcut]\r\nURL=steam://rungameid/570\r\n'), { target: 'steam://rungameid/570' });
  assert.equal(parseUrlShortcut('[InternetShortcut]\nURL=javascript:alert(1)'), null);
  assert.equal(parseUrlShortcut('[InternetShortcut]\nURL=steam://open/console'), null);
  assert.equal(parseUrlShortcut('[InternetShortcut]\nURL=https://example.com'), null);
}

// End-to-end catalog scan, alias lookup, parallel game + companion launch, exclude_companions, and persistence.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-games-'));
try {
  const dataDir = path.join(tmp, 'data');
  const home = path.join(tmp, 'home');
  const steamRoot = path.join(tmp, 'steam');
  const lib2 = path.join(tmp, 'steam2');
  const epicRoot = path.join(tmp, 'epic');
  const urlDir = path.join(tmp, 'urls');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(steamRoot, 'steamapps'), { recursive: true });
  fs.mkdirSync(path.join(lib2, 'steamapps'), { recursive: true });
  fs.mkdirSync(epicRoot, { recursive: true });
  fs.mkdirSync(urlDir, { recursive: true });

  fs.writeFileSync(path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n  "1"\n  {\n    "path" "${lib2.replace(/\\/g, '\\\\')}"\n  }\n}\n`);
  fs.writeFileSync(path.join(steamRoot, 'steamapps', 'appmanifest_730.acf'), '"AppState" { "appid" "730" "name" "Counter-Strike 2" }');
  fs.writeFileSync(path.join(lib2, 'steamapps', 'appmanifest_271590.acf'), '"AppState" { "appid" "271590" "name" "Grand Theft Auto V" }');
  fs.writeFileSync(path.join(steamRoot, 'steamapps', 'appmanifest_228980.acf'), '"AppState" { "appid" "228980" "name" "Steamworks Common Redistributables" }');
  fs.writeFileSync(path.join(epicRoot, 'fn.item'), JSON.stringify({ DisplayName: 'Fortnite', CatalogNamespace: 'fn', CatalogItemId: 'item1', AppName: 'Fortnite', bIsIncompleteInstall: false }));
  fs.writeFileSync(path.join(urlDir, 'Dota 2.url'), '[InternetShortcut]\nURL=steam://rungameid/570\n');
  fs.writeFileSync(path.join(urlDir, 'Evil.url'), '[InternetShortcut]\nURL=steam://open/console\n');

  const appMap = new Map([
    ['valorant', { name: 'VALORANT', path: '', lnk: false }],
    ['discord', { name: 'Discord', path: '', lnk: false }],
    ['spotify', { name: 'Spotify', path: '', lnk: false }],
    ['notepad', { name: 'Notepad', path: '', lnk: false }],
  ]);
  const fakeFileIndex = {
    scanInstalledApps: async () => appMap,
    findInstalledApp: async (q) => appMap.get(String(q).toLowerCase()) ?? null,
    findCachedApp: (q) => appMap.get(String(q).toLowerCase()) ?? null,
  };

  const events = [];
  const games = createGameCatalog({
    dir: dataDir,
    home,
    platform: 'linux',
    fileIndex: fakeFileIndex,
    steamDirs: [steamRoot],
    epicDir: epicRoot,
    urlDirs: [urlDir],
    openTarget: async (target) => { events.push({ kind: 'open', target }); },
    setVolume: async (lvl) => { events.push({ kind: 'volume', lvl }); },
  });

  const [tool] = createGameTools({ games });
  assert.equal(hasFormat(resolveToolSchema(tool)), false, 'launch_game has no string format');
  assert.deepEqual(liveDeclarations([tool])[0].functionDeclarations.map((d) => d.name), ['launch_game']);

  const listed = await tool.execute({ action: 'list', refresh: true });
  assert.match(listed, /Counter-Strike 2 \[steam\]/);
  assert.match(listed, /Grand Theft Auto V \[steam\]/);
  assert.match(listed, /Fortnite \[epic\]/);
  assert.match(listed, /Dota 2 \[shortcut\]/);
  assert.match(listed, /VALORANT \[app\]/);
  assert.doesNotMatch(listed, /Steamworks|Evil|Notepad/);

  // Alias matching works synchronously after scan.
  assert.equal(games.findCachedGame('val')?.name, 'VALORANT');
  assert.equal(games.findCachedGame('cs2')?.name, 'Counter-Strike 2');
  assert.equal(games.findCachedGame('gta 5')?.name, 'Grand Theft Auto V');
  assert.equal(games.findCachedGame('dota')?.name, 'Dota 2');

  // Auto-default launches Discord alongside game when installed.
  events.length = 0;
  const r1 = await tool.execute({ game: 'val' });
  assert.match(r1, /Launching VALORANT alongside Discord/);
  assert.deepEqual(events.map((e) => e.target).sort(), ['Discord', 'VALORANT']);

  // Configure per-game companions + volume, then verify persistence across a new instance.
  await tool.execute({ action: 'configure', game: 'gta 5', companions: ['Discord', 'Spotify'], volume: 70 });
  const games2 = createGameCatalog({
    dir: dataDir,
    home,
    platform: 'linux',
    fileIndex: fakeFileIndex,
    steamDirs: [steamRoot],
    epicDir: epicRoot,
    urlDirs: [urlDir],
    openTarget: async (target) => { events.push({ kind: 'open', target }); },
    setVolume: async (lvl) => { events.push({ kind: 'volume', lvl }); },
  });
  await games2.scanGames({ refresh: true });
  events.length = 0;
  const r2 = await games2.launch('gta');
  assert.match(r2.summary, /Grand Theft Auto V alongside Discord, Spotify with volume at 70%/);
  assert.ok(events.some((e) => e.kind === 'open' && e.target === 'steam://rungameid/271590'));
  assert.ok(events.some((e) => e.kind === 'open' && e.target === 'Discord'));
  assert.ok(events.some((e) => e.kind === 'open' && e.target === 'Spotify'));
  assert.ok(events.some((e) => e.kind === 'volume' && e.lvl === 70));

  // exclude_companions skips Discord cleanly.
  events.length = 0;
  const r3 = await games2.launch('cs2', { excludeCompanions: ['discord'] });
  assert.equal(r3.companionsOpened.length, 0);
  assert.deepEqual(events, [{ kind: 'open', target: 'steam://rungameid/730' }]);

  // Live summary lists recent games first and ready companions.
  const sum = games2.liveSummary();
  assert.match(sum, /Installed games \(launch_game\): Counter-Strike 2, Grand Theft Auto V, VALORANT/);
  assert.match(sum, /companions ready: Discord, Spotify/);

  // Blocking unsafe companion.
  await assert.rejects(games2.configure({ game: 'cs2', companions: ['javascript:alert(1)'] }), /Blocked for safety/);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('games tests: passed');
