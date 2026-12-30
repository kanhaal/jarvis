// System controls and Windows adaptive audio ducking tests. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createAudioDucker, createSystemController, createSystemTools, launchWinExeDirect, resolveAppProcessNames, resolveWinAppExe } from '../system.mjs';

assert.ok(resolveAppProcessNames('vs code', 'win32').includes('Code'));
assert.ok(resolveAppProcessNames('edge', 'win32').includes('msedge'));
assert.ok(resolveAppProcessNames('word', 'win32').includes('WINWORD'));
assert.ok(resolveAppProcessNames('chrome', 'darwin').includes('Google Chrome'));

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Schema & Live declarations: flat object, no string formats.
{
  const tools = createSystemTools({ ask: async () => 'yes', isYes: () => true });
  const schema = resolveToolSchema(tools[0]);
  assert.equal(hasFormat(schema), false, 'system_control schema has no string format');
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['system_control']);
}

// Controller: win32 mocked execution (battery JSON, desktop no-battery, volume, brightness, wifi, bluetooth, closeApp env passing).
{
  const calls = [];
  const winExec = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const joined = args.join(' ');
    if (joined.includes('Win32_Battery')) return { err: null, stdout: '{"EstimatedChargeRemaining":72,"BatteryStatus":1,"EstimatedRunTime":140}', stderr: '' };
    if (joined.includes('JarvisVol')) return { err: null, stdout: '{"level":50,"muted":false}', stderr: '' };
    if (joined.includes('WmiMonitorBrightness')) return { err: null, stdout: '{"supported":true,"level":65}', stderr: '' };
    if (cmd === 'netsh') return { err: null, stdout: '    State : connected\n    SSID : HomeNet\n', stderr: '' };
    if (joined.includes('Get-PnpDevice')) return { err: null, stdout: '[{"Status":"OK","FriendlyName":"Intel BT"}]', stderr: '' };
    if (joined.includes('CloseMainWindow')) return { err: null, stdout: '{"closed":1,"found":true,"count":1}', stderr: '' };
    return { err: null, stdout: 'ok', stderr: '' };
  };
  const win = createSystemController({
    platform: 'win32',
    exec: winExec,
    osInfo: { hostname: 'PC', platform: 'win32', release: '10.0', arch: 'x64', cpus: [{ model: 'Ryzen 7' }, { model: 'Ryzen 7' }], totalmem: 16 * 1024 ** 3, freemem: 8 * 1024 ** 3, uptime: 90061 },
  });
  const info = await win.systemInfo();
  assert.match(info.text, /PC \(win32 10\.0, x64\).*2x Ryzen 7.*8\.0\/16\.0 GB RAM free.*1d 1h 1m/);
  const bat = await win.battery();
  assert.equal(bat.hasBattery, true);
  assert.equal(bat.percent, 72);
  assert.equal(bat.charging, false);
  assert.equal(bat.minutesRemaining, 140);
  const vol = await win.volume('set', 50);
  assert.equal(vol.level, 50);
  assert.equal(calls.at(-1).opts.env.JARVIS_VOL_ACTION, 'set');
  assert.equal(calls.at(-1).opts.env.JARVIS_VOL_LEVEL, '50');
  const br = await win.brightness('get');
  assert.equal(br.level, 65);
  const wifi = await win.wifi('status');
  assert.equal(wifi.ssid, 'HomeNet');
  const bt = await win.bluetooth('status');
  assert.equal(bt.state, 'on');
  const closed = await win.closeApp('Notepad');
  assert.equal(closed.closed, 1);
  assert.equal(calls.at(-1).opts.env.JARVIS_APP, 'Notepad', 'app name passed via env');
  assert.ok(!calls.at(-1).args.join(' ').includes('Notepad'), 'app name never interpolated into PowerShell script');

  // Desktop PC without battery and monitor without WMI brightness.
  const desktop = createSystemController({
    platform: 'win32',
    exec: async (_c, args) => (args.join(' ').includes('WmiMonitorBrightness') ? { err: null, stdout: '{"supported":false}', stderr: '' } : { err: null, stdout: '', stderr: '' }),
  });
  assert.equal((await desktop.battery()).hasBattery, false);
  assert.equal((await desktop.brightness('set', 40)).supported, false);
}

// Controller: darwin & linux.
{
  const mac = createSystemController({
    platform: 'darwin',
    exec: async (cmd, args) => {
      if (cmd === 'pmset') return { err: null, stdout: ' -InternalBattery-0\t88%; discharging; 4:15 remaining', stderr: '' };
      if (cmd === 'osascript' && args[1] === 'get volume settings') return { err: null, stdout: 'output volume:42, input volume:50, alert volume:100, output muted:false', stderr: '' };
      if (cmd === 'networksetup') return { err: null, stdout: 'Wi-Fi Power (en0): On\n', stderr: '' };
      if (cmd === 'blueutil') return { err: null, stdout: '1\n', stderr: '' };
      return { err: null, stdout: '', stderr: '' };
    },
  });
  assert.equal((await mac.battery()).percent, 88);
  assert.equal((await mac.battery()).minutesRemaining, 255);
  assert.equal((await mac.volume('get')).level, 42);
  assert.match((await mac.wifi('status')).text, /On/);
  assert.equal((await mac.bluetooth('status')).state, 'on');

  const linux = createSystemController({
    platform: 'linux',
    readdir: () => ['AC', 'BAT0'],
    readFile: (p) => (p.endsWith('capacity') ? '54\n' : 'Charging\n'),
    exec: async (cmd) => {
      if (cmd === 'wpctl') return { err: null, stdout: 'Volume: 0.70\n', stderr: '' };
      if (cmd === 'brightnessctl') return { err: null, stdout: 'intel_backlight,backlight,70,70%,100\n', stderr: '' };
      if (cmd === 'nmcli') return { err: null, stdout: 'enabled\n', stderr: '' };
      if (cmd === 'rfkill') return { err: null, stdout: 'Soft blocked: yes\n', stderr: '' };
      return { err: null, stdout: '', stderr: '' };
    },
  });
  assert.equal((await linux.battery()).charging, true);
  assert.equal((await linux.volume('get')).level, 70);
  assert.equal((await linux.brightness('get')).level, 70);
  assert.equal((await linux.wifi('status')).state, 'enabled');
  assert.equal((await linux.bluetooth('status')).state, 'off');
}

// Tool gating: SAFE runs when allowActions is off; ASK needs allowActions; alwaysAsk ignores skipAllow; protected proc blocked.
{
  const fakeCtrl = {
    battery: async () => ({ text: 'Battery is at 80%.' }),
    systemInfo: async () => ({ text: 'Info ok.' }),
    diskInfo: async () => ({ text: 'Disk ok.' }),
    networkInfo: async () => ({ text: 'Network ok.' }),
    topProcesses: async () => ({ text: 'Processes ok.' }),
    volume: async () => ({ text: 'Volume ok.' }),
    brightness: async () => ({ text: 'Brightness ok.' }),
    wifi: async (op) => ({ text: `Wi-Fi ${op}.` }),
    bluetooth: async (op) => ({ text: `BT ${op}.` }),
    closeApp: async (a, opts) => ({ text: opts?.force ? `Force-closed ${a}.` : `Closed ${a}.` }),
    startApp: async (a) => ({ text: `Started ${a}.` }),
    power: async (op) => ({ text: `${op} ok.` }),
  };
  let allow = false;
  let skip = false;
  let asks = 0;
  let quitCalls = 0;
  let answer = 'yes';
  const [tool] = createSystemTools({
    controller: fakeCtrl,
    allowActions: () => allow,
    skipAllow: () => skip,
    ask: async () => { asks++; return answer; },
    isYes: (x) => x === 'yes',
    userName: 'Sam',
    onQuit: async () => { quitCalls++; },
  });
  assert.equal(await tool.execute({ action: 'battery' }), 'Battery is at 80%.');
  assert.equal(await tool.execute({ action: 'disk_info' }), 'Disk ok.');
  assert.equal(await tool.execute({ action: 'network_info' }), 'Network ok.');
  assert.equal(await tool.execute({ action: 'top_processes' }), 'Processes ok.');
  assert.equal(await tool.execute({ action: 'start_app', app: 'Spotify' }), 'Started Spotify.');
  await assert.rejects(tool.execute({ action: 'close_app', app: 'explorer' }), /Blocked for safety/);
  await assert.rejects(tool.execute({ action: 'wifi_off' }), /Allow actions is off/);
  allow = true;
  skip = true;
  assert.equal(await tool.execute({ action: 'close_app', app: 'Notepad' }), 'Closed Notepad.');
  assert.equal(await tool.execute({ action: 'quit_app', app: 'Chrome' }), 'Closed Chrome.');
  assert.equal(asks, 0, 'skipAllow skips non-always ask');
  answer = 'no';
  await assert.rejects(tool.execute({ action: 'quit_app', app: 'Chrome', force: true }), /Sam said no/);
  assert.equal(asks, 1, 'force quit ALWAYS asks even with skipAllow');
  answer = 'yes';
  assert.equal(await tool.execute({ action: 'quit_app', app: 'Chrome', force: true }), 'Force-closed Chrome.');
  assert.equal(asks, 2);
  // quit_jarvis runs immediately without confirmation even when allowActions is off.
  allow = false;
  assert.equal(await tool.execute({ action: 'quit_jarvis' }), 'Quitting Jarvis now.');
  assert.equal(quitCalls, 1);
  assert.equal(asks, 2, 'quit_jarvis never asks for confirmation');
  allow = true;
  answer = 'no';
  await assert.rejects(tool.execute({ action: 'shutdown' }), /Sam said no/);
  assert.equal(asks, 3, 'shutdown ALWAYS asks even with skipAllow');
  answer = 'yes';
  assert.equal(await tool.execute({ action: 'restart' }), 'restart ok.');
  assert.equal(asks, 4, 'restart ALWAYS asks even with skipAllow');
  const realCtrl = createSystemController({
    platform: 'linux',
    exec: async (cmd) => (cmd === 'ps' ? { err: null, stdout: '  PID %CPU %MEM COMMAND\n  100 12.5  3.1 /usr/bin/node\n', stderr: '' } : { err: null, stdout: '', stderr: '' }),
  });
  assert.match((await realCtrl.diskInfo()).text, /Disk .*GB free of/);
  assert.equal(typeof (await realCtrl.networkInfo()).text, 'string');
  assert.match((await realCtrl.topProcesses()).text, /node \(PID 100\)/);
}

// Direct Windows exe resolution & detached hidden spawn bypass PowerShell.
{
  const env = {
    APPDATA: 'C:\\Users\\Me\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\Me\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  };
  const present = new Set([
    'C:\\Users\\Me\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\Me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    'C:\\Users\\Me\\AppData\\Local\\Discord\\Update.exe',
    'C:\\Users\\Me\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe',
    'C:\\Users\\Me\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe',
  ]);
  const exists = (p) => present.has(p);
  assert.deepEqual(resolveWinAppExe('Brave Browser', { env, exists }), {
    exe: 'C:\\Users\\Me\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    args: [],
  });
  assert.equal(resolveWinAppExe('brave', { env, exists })?.exe, 'C:\\Users\\Me\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe');
  assert.equal(resolveWinAppExe('Google Chrome', { env, exists })?.exe, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.equal(resolveWinAppExe('vs code', { env, exists })?.exe, 'C:\\Users\\Me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe');
  assert.equal(resolveWinAppExe('Telegram', { env, exists })?.exe, 'C:\\Users\\Me\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe');
  assert.equal(resolveWinAppExe('Windsurf', { env, exists })?.exe, 'C:\\Users\\Me\\AppData\\Local\\Programs\\Windsurf\\Windsurf.exe');
  assert.deepEqual(resolveWinAppExe('Discord', { env, exists }), {
    exe: 'C:\\Users\\Me\\AppData\\Local\\Discord\\Update.exe',
    args: ['--processStart', 'Discord.exe'],
  });
  assert.equal(resolveWinAppExe('NonexistentApp', { env, exists }), null);

  let spawned = null;
  let unreffed = false;
  const ok = launchWinExeDirect('Brave Browser', {
    env,
    exists,
    spawnFn: (exe, args, opts) => { spawned = { exe, args, opts }; return { unref: () => { unreffed = true; } }; },
  });
  assert.equal(ok, true);
  assert.equal(spawned?.exe, 'C:\\Users\\Me\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe');
  assert.deepEqual(spawned?.args, []);
  assert.equal(spawned?.opts?.detached, true);
  assert.equal(spawned?.opts?.windowsHide, true);
  assert.equal(spawned?.opts?.stdio, 'ignore');
  assert.equal(unreffed, true);
  assert.equal(launchWinExeDirect('NonexistentApp', { env, exists, spawnFn: () => { throw new Error('should not spawn'); } }), false);
}

// Audio ducker: no-op when disabled or non-win32; ref-counted and non-blocking on win32.
{
  const off = createAudioDucker({ enabled: () => false, platform: 'win32', exec: () => { throw new Error('should not run'); } });
  assert.equal(off.duck(), false);
  const linux = createAudioDucker({ enabled: () => true, platform: 'linux', exec: () => { throw new Error('should not run'); } });
  assert.equal(linux.duck(), false);

  const modes = [];
  let resolveDuck;
  const ducker = createAudioDucker({
    enabled: () => true,
    platform: 'win32',
    exec: (_c, _a, opts) => {
      modes.push(opts.env.JARVIS_DUCK_MODE);
      if (opts.env.JARVIS_DUCK_MODE === 'duck') {
        return new Promise((r) => { resolveDuck = () => r({ err: null, stdout: '{"1234":0.8}', stderr: '' }); });
      }
      return Promise.resolve({ err: null, stdout: 'ok', stderr: '' });
    },
  });
  assert.equal(ducker.duck(), true);
  assert.equal(ducker.duck(), true);
  assert.equal(ducker.active(), true);
  await Promise.resolve();
  assert.deepEqual(modes, ['duck'], 'nested duck only triggers PowerShell once');
  ducker.restore();
  assert.equal(ducker.active(), true, 'still active until depth reaches 0');
  ducker.restore();
  assert.equal(ducker.active(), false);
  resolveDuck();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(modes, ['duck', 'restore'], 'restores automatically once in-flight duck completes');
}

// Regression checks for Windows PowerShell/COM scripts & serialized AudioDucker volume preservation.
{
  const fs = await import('node:fs');
  const sysSrc = fs.readFileSync(new URL('../system.mjs', import.meta.url), 'utf8');
  assert.match(sysSrc, /GetMute\(\[MarshalAs\(UnmanagedType\.Bool\)\] out bool pbMute\)/);
  assert.match(sysSrc, /Timeout = \[uint32\]1/);
  assert.match(sysSrc, /ParameterType\.Name -eq \\'IAsyncOperation`1\\'/);
  assert.match(sysSrc, /\[Windows\.Devices\.Radios\.RadioAccessStatus,Windows\.System\.Devices,ContentType=WindowsRuntime\]/);
  assert.match(sysSrc, /interface IAudioSessionManager2 \{ int a\(\); int b\(\); int GetSessionEnumerator/);
  assert.match(sysSrc, /interface IAudioSessionControl \{\}/);

  const calls = [];
  let n = 0;
  const d2 = createAudioDucker({
    enabled: () => true,
    platform: 'win32',
    appPid: 4242,
    exec: async (_c, _a, opts) => {
      const mode = opts.env.JARVIS_DUCK_MODE;
      calls.push({ mode, saved: opts.env.JARVIS_DUCK_SAVED, appPid: opts.env.JARVIS_APP_PID, skip: opts.env.JARVIS_SKIP_PIDS });
      if (mode === 'duck') {
        n++;
        // Second duck sees already-ducked apps and returns {}.
        return { err: null, stdout: n === 1 ? '{"999":0.85}' : '{}', stderr: '' };
      }
      return { err: null, stdout: 'ok', stderr: '' };
    },
  });
  d2.duck();
  d2.restore();
  d2.duck();
  await new Promise((r) => setTimeout(r, 20));
  await d2.dispose();
  assert.equal(calls[0].appPid, '4242');
  assert.ok(calls[0].skip.includes('4242'));
  assert.equal(calls.at(-1).mode, 'restore');
  assert.equal(calls.at(-1).saved, '{"999":0.85}', 'empty second duck does not overwrite saved original volumes');
}

console.log('system tests: passed');
