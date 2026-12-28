// Persistent warm Windows PowerShell worker tests + system/media fast-path routing. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createWinWorker } from '../winworker.mjs';
import { createAudioDucker, createSystemController } from '../system.mjs';
import { createMediaController } from '../media.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-winworker-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const writeFake = (name, body) => {
  const f = path.join(TMP, name);
  fs.writeFileSync(f, body);
  return f;
};

// Non-win32 without injected spawnFn is a clean no-op.
{
  const w = createWinWorker({ platform: 'linux' });
  assert.equal(w.warm(), false);
  assert.equal(await w.call('ping'), null);
  assert.equal(w.alive, false);
  w.dispose();
}

// Multiplexes concurrent JSON-lines ops over one persistent worker process.
{
  const script = writeFake('worker.mjs', `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const m = JSON.parse(line);
      if (m.op === 'ping') return process.stdout.write(JSON.stringify({ id: m.id, ok: true }) + '\\n');
      if (m.op === 'vol') return setTimeout(() => process.stdout.write(JSON.stringify({ id: m.id, ok: true, level: m.level ?? 42, muted: false, pid: process.pid }) + '\\n'), 15);
      if (m.op === 'media_vk') return process.stdout.write(JSON.stringify({ id: m.id, ok: true, vk: m.vk, pid: process.pid }) + '\\n');
      if (m.op === 'open') return process.stdout.write(JSON.stringify({ id: m.id, ok: true, target: m.target, pid: process.pid }) + '\\n');
      if (m.op === 'hang') return;
      process.stdout.write(JSON.stringify({ id: m.id, ok: false, error: 'unknown' }) + '\\n');
    });
  `);
  let spawns = 0;
  const worker = createWinWorker({
    platform: 'win32',
    spawnFn: (_bin, _args, opts) => { spawns++; return spawn(process.execPath, [script], opts); },
  });
  assert.equal(worker.warm(), true);
  const [v, m, o] = await Promise.all([
    worker.call('vol', { action: 'set', level: 55 }),
    worker.call('media_vk', { vk: 0xB3 }),
    worker.call('open', { target: 'Spotify', app: '' }),
  ]);
  assert.equal(spawns, 1, 'one persistent worker handles all calls');
  assert.equal(v.ok, true);
  assert.equal(v.level, 55);
  assert.equal(m.vk, 0xB3);
  assert.equal(o.target, 'Spotify');
  assert.equal(v.pid, m.pid);
  assert.equal(m.pid, o.pid);

  // Timeout kills the hung worker and next call respawns cleanly.
  assert.equal(await worker.call('hang', {}, { timeout: 30 }), null);
  const after = await worker.call('ping');
  assert.equal(after?.ok, true);
  assert.equal(spawns, 2, 'worker respawned cleanly after timeout');
  worker.dispose();
}

// System controller routes volume up/down to fastHands VK, set/brightness/battery/closeApp to winWorker, and falls back when worker returns null.
{
  const fastCalls = [];
  const workerCalls = [];
  const execCalls = [];
  const win = createSystemController({
    platform: 'win32',
    fastHands: async (args) => { fastCalls.push(args); return { ok: true }; },
    winWorker: {
      call: async (op, params) => {
        workerCalls.push({ op, params });
        if (op === 'vol') return { ok: true, level: 60, muted: false };
        if (op === 'brightness') return { ok: true, supported: true, level: 75 };
        if (op === 'battery') return { ok: true, data: { EstimatedChargeRemaining: 88, BatteryStatus: 2, EstimatedRunTime: 90 } };
        if (op === 'close_app') return { ok: true, found: true, closed: 1, count: 1 };
        return null;
      },
    },
    exec: async (cmd, args) => {
      execCalls.push({ cmd, args });
      return { err: null, stdout: '{"level":33,"muted":false}', stderr: '' };
    },
  });
  await win.volume('up');
  await win.volume('down');
  assert.deepEqual(fastCalls, [['vk', 'volume_up'], ['vk', 'volume_down']]);
  assert.equal((await win.volume('set', 60)).level, 60);
  assert.equal((await win.brightness('set', 75)).level, 75);
  assert.equal((await win.battery()).percent, 88);
  assert.equal((await win.closeApp('Notepad')).closed, 1);
  assert.equal(execCalls.length, 0, 'zero PowerShell spawns when fastHands + winWorker succeed');

  // Fallback when winWorker returns null.
  const fb = createSystemController({
    platform: 'win32',
    winWorker: { call: async () => null },
    exec: async () => ({ err: null, stdout: '{"level":33,"muted":false}', stderr: '' }),
  });
  assert.equal((await fb.volume('set', 33)).level, 33);

  // Audio ducker uses winWorker when available.
  const duckOps = [];
  const ducker = createAudioDucker({
    enabled: () => true,
    platform: 'win32',
    appPid: 99,
    winWorker: {
      call: async (op, params) => { duckOps.push({ op, params }); return op === 'duck' ? { ok: true, data: { '555': 0.8 } } : { ok: true, data: 'ok' }; },
    },
    exec: async () => { throw new Error('should not spawn powershell'); },
  });
  ducker.duck();
  await new Promise((r) => setTimeout(r, 15));
  ducker.restore();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(duckOps.map((x) => x.op), ['duck', 'restore']);
}

// Media controller prefers fastHands VK, then winWorker media_vk, and key-fast when fastHands is provided.
{
  const fastCalls = [];
  const workerCalls = [];
  const media = createMediaController({
    platform: 'win32',
    openTarget: async () => {},
    fastHands: async (args) => { fastCalls.push(args); return { ok: true }; },
    winWorker: { call: async (op, params) => { workerCalls.push({ op, params }); return { ok: true }; } },
    exec: async () => { throw new Error('should not spawn powershell'); },
  });
  await media.mediaKey('play_pause');
  assert.deepEqual(fastCalls[0], ['vk', 'play_pause']);
  await media.shortcut('browser_new_tab');
  assert.deepEqual(fastCalls[1], ['key-fast', 'ctrl+t']);
  assert.equal(workerCalls.length, 0);

  const mediaWorker = createMediaController({
    platform: 'win32',
    openTarget: async () => {},
    winWorker: { call: async (op, params) => { workerCalls.push({ op, params }); return { ok: true }; } },
    exec: async () => { throw new Error('should not spawn powershell'); },
  });
  await mediaWorker.mediaKey('next');
  assert.deepEqual(workerCalls[0], { op: 'media_vk', params: { vk: 0xB0 } });
}

// Serialized queue starts each call's timeout only upon dispatch (slow op + short-timeout fast op both succeed).
{
  const script = path.join(TMP, 'serial-worker.mjs');
  fs.writeFileSync(script, `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const m = JSON.parse(line);
      if (m.op === 'ping') return process.stdout.write(JSON.stringify({ id: m.id, ok: true, pid: process.pid }) + '\\n');
      const delay = m.op === 'slow' ? 180 : 10;
      setTimeout(() => process.stdout.write(JSON.stringify({ id: m.id, ok: true, op: m.op, pid: process.pid }) + '\\n'), delay);
    });
  `);
  let spawns = 0;
  const w = createWinWorker({
    spawnFn: (_c, _a, opts) => { spawns++; return spawn(process.execPath, [script], opts); },
  });
  assert.equal((await w.call('ping'))?.ok, true, 'worker warmed before timing');
  const [rSlow, rFast] = await Promise.all([
    w.call('slow', {}, { timeout: 2000 }),
    w.call('fast', {}, { timeout: 120 }),
  ]);
  assert.equal(spawns, 1, 'both calls share the same worker process');
  assert.equal(rSlow?.ok, true, 'slow call succeeds');
  assert.equal(rFast?.ok, true, 'fast call timeout starts only after dispatch');
  assert.equal(rSlow.pid, rFast.pid);
  w.dispose();
}

// WIN_WORKER_INIT ships DDC/CI monitor brightness, Registry App Paths lookup, warm_apps op, WebView2 PID caching,
// and JarvisWin foreground focus / AssocQueryStringW / focus_window / list_start_apps.
{
  const src = fs.readFileSync(new URL('../winworker.mjs', import.meta.url), 'utf8');
  for (const token of ['JarvisBright', 'App Paths', 'warm_apps', '$script:wvPids', 'JarvisWin', 'AllowSetForegroundWindow', 'AssocQueryStringW', 'ForceFront', 'focus_window', 'list_start_apps']) {
    assert.ok(src.includes(token), `winworker.mjs should contain ${token}`);
  }
  assert.ok(!src.includes('TickCount64'), 'winworker.mjs stays PowerShell 5.1 / .NET 4.8 compatible (no TickCount64)');
  const actRs = fs.readFileSync(new URL('../../src-tauri/hands-win/src/act.rs', import.meta.url), 'utf8');
  assert.ok(actRs.includes('keep_front') && actRs.includes('third_app_opened'), 'hands-win act.rs preserves foreground on keep_front or newly launched apps');
  const mainRs = fs.readFileSync(new URL('../../src-tauri/hands-win/src/main.rs', import.meta.url), 'utf8');
  assert.ok(mainRs.includes('"focus"') && mainRs.includes('bring_to_front'), 'hands-win main.rs exposes focus command');
}

// Idle auto-teardown frees worker process when idle and transparently respawns on next call.
{
  const script = writeFake('idle-worker.mjs', `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const m = JSON.parse(line);
      process.stdout.write(JSON.stringify({ id: m.id, ok: true, pid: process.pid }) + '\\n');
    });
  `);
  let spawns = 0;
  const w = createWinWorker({
    platform: 'win32',
    idleTimeoutMs: 60,
    spawnFn: (_b, _a, opts) => { spawns++; return spawn(process.execPath, [script], opts); },
  });
  const r1 = await w.call('ping');
  assert.equal(r1?.ok, true);
  assert.equal(w.alive, true);
  for (let i = 0; i < 20 && w.alive; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(w.alive, false, 'worker tears down after idleTimeoutMs');
  const r2 = await w.call('ping');
  assert.equal(r2?.ok, true);
  assert.equal(spawns, 2, 'worker respawns transparently on next call');
  assert.notEqual(r1.pid, r2.pid);
  w.dispose();
}

// Native Rust fastHands routes vol/brightness/close-app/lock/duck/restore ahead of winWorker,
// while falling through to winWorker WMI when DDC/CI returns supported: false.
{
  const fastCalls = [];
  const workerCalls = [];
  const sys = createSystemController({
    platform: 'win32',
    fastHands: async (args) => {
      fastCalls.push(args);
      if (args[0] === 'vol') return { ok: true, level: args[1] === 'mute' ? 40 : 72, muted: args[1] === 'mute' };
      if (args[0] === 'brightness') return args[1] === 'set' ? { ok: true, supported: true, level: 80 } : { ok: true, supported: false, fallback: 'wmi' };
      if (args[0] === 'close-app') return { ok: true, found: true, closed: 2, count: 2 };
      if (args[0] === 'lock') return { ok: true, locked: true };
      return null;
    },
    winWorker: {
      call: async (op, params) => {
        workerCalls.push({ op, params });
        if (op === 'brightness') return { ok: true, supported: true, level: 55 };
        return null;
      },
    },
    exec: async () => { throw new Error('should not spawn powershell'); },
  });
  assert.equal((await sys.volume('get')).level, 72);
  assert.equal((await sys.volume('set', 72)).level, 72);
  assert.equal((await sys.volume('mute')).muted, true);
  assert.equal((await sys.brightness('set', 80)).level, 80);
  assert.equal((await sys.brightness('get')).level, 55, 'DDC/CI unsupported falls through to winWorker WMI');
  assert.equal((await sys.closeApp('Notepad')).closed, 2);
  assert.equal((await sys.power('lock')).text, 'Screen locked.');
  assert.equal(workerCalls.length, 1, 'only WMI brightness fallback hit winWorker');
  assert.equal(workerCalls[0].op, 'brightness');
  assert.ok(fastCalls.some((c) => c[0] === 'vol' && c[1] === 'set'));
  assert.ok(fastCalls.some((c) => c[0] === 'close-app'));
  assert.ok(fastCalls.some((c) => c[0] === 'lock'));

  const duckFast = [];
  const duckWorker = [];
  const ducker = createAudioDucker({
    enabled: () => true,
    platform: 'win32',
    appPid: 42,
    fastHands: async (args) => {
      duckFast.push(args);
      return args[0] === 'duck' ? { ok: true, data: { '777': 0.9 } } : { ok: true, data: 'ok' };
    },
    winWorker: { call: async (op) => { duckWorker.push(op); return { ok: true }; } },
    exec: async () => { throw new Error('should not spawn powershell'); },
  });
  ducker.duck();
  await new Promise((r) => setTimeout(r, 15));
  ducker.restore();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(duckFast.map((c) => c[0]), ['duck', 'restore']);
  assert.equal(duckWorker.length, 0, 'native Rust duck/restore bypass winWorker completely');

  const mainRs = fs.readFileSync(new URL('../../src-tauri/hands-win/src/main.rs', import.meta.url), 'utf8');
  for (const cmd of ['"scan-dir"', '"grep-files"', '"vol"', '"duck"', '"restore"', '"brightness"', '"clipboard-get"', '"clipboard-set"', '"close-app"', '"open"', '"lock"']) {
    assert.ok(mainRs.includes(cmd), `hands-win main.rs dispatches ${cmd}`);
  }
  const captureRs = fs.readFileSync(new URL('../../src-tauri/hands-win/src/capture.rs', import.meta.url), 'utf8');
  assert.ok(!captureRs.includes('CAPTUREBLT'), 'capture.rs no longer uses slow CAPTUREBLT flag');
  assert.ok(fs.existsSync(new URL('../../src-tauri/hands-win/src/sys.rs', import.meta.url)), 'sys.rs exists');
  assert.ok(fs.existsSync(new URL('../../src-tauri/hands-win/src/files.rs', import.meta.url)), 'files.rs exists');
}

console.log('winworker tests: passed');
