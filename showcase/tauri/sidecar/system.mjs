// System and laptop controls (battery, system info, volume, brightness, Wi-Fi, Bluetooth, power, closing apps)
// plus non-blocking Windows adaptive audio ducking while Jarvis speaks. Every action goes through safety.mjs first,
// and dynamic inputs are passed via environment variables or execFile argument arrays (never interpolated into scripts).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ASK, BLOCK, checkSystemAction } from './safety.mjs';
import { run } from './tools.mjs';

const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(n)));

const formatUptime = (seconds) => {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
};

const toGb = (bytes) => (Number(bytes || 0) / (1024 ** 3)).toFixed(1);

// Windows Core Audio COM interop for master volume & mute. Reads JARVIS_VOL_ACTION and JARVIS_VOL_LEVEL from env.
const WIN_VOLUME_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  '[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IAudioEndpointVolume {',
  '  int f(); int g(); int h(); int i();',
  '  int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);',
  '  int j();',
  '  int GetMasterVolumeLevelScalar(out float pfLevel);',
  '  int k(); int l(); int m(); int n();',
  '  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);',
  '  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);',
  '}',
  '[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IMMDevice { int Activate(ref Guid id, int clsCtx, IntPtr actParams, out IAudioEndpointVolume aev); }',
  '[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }',
  '[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}',
  'public class JarvisVol {',
  '  static IAudioEndpointVolume GetVol() {',
  '    var e = (IMMDeviceEnumerator)new MMDeviceEnumerator();',
  '    IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));',
  '    var iid = typeof(IAudioEndpointVolume).GUID;',
  '    IAudioEndpointVolume v; Marshal.ThrowExceptionForHR(d.Activate(ref iid, 23, IntPtr.Zero, out v));',
  '    return v;',
  '  }',
  '  public static float Get() { float l; Marshal.ThrowExceptionForHR(GetVol().GetMasterVolumeLevelScalar(out l)); return l; }',
  '  public static void Set(float l) { var g = Guid.Empty; Marshal.ThrowExceptionForHR(GetVol().SetMasterVolumeLevelScalar(l, ref g)); }',
  '  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(GetVol().GetMute(out m)); return m; }',
  '  public static void SetMute(bool m) { var g = Guid.Empty; Marshal.ThrowExceptionForHR(GetVol().SetMute(m, ref g)); }',
  '}',
  '"@',
  '$a = $env:JARVIS_VOL_ACTION',
  '$cur = [int][Math]::Round([JarvisVol]::Get() * 100)',
  '$muted = [bool][JarvisVol]::GetMute()',
  'if ($a -eq "up") { $cur = [Math]::Min(100, $cur + 10); [JarvisVol]::Set($cur / 100.0) }',
  'elseif ($a -eq "down") { $cur = [Math]::Max(0, $cur - 10); [JarvisVol]::Set($cur / 100.0) }',
  'elseif ($a -eq "set") { $cur = [Math]::Max(0, [Math]::Min(100, [int]$env:JARVIS_VOL_LEVEL)); [JarvisVol]::Set($cur / 100.0) }',
  'elseif ($a -eq "mute") { [JarvisVol]::SetMute($true); $muted = $true }',
  'elseif ($a -eq "unmute") { [JarvisVol]::SetMute($false); $muted = $false }',
  'elseif ($a -eq "toggle_mute") { $muted = -not $muted; [JarvisVol]::SetMute($muted) }',
  '@{ level = [int][Math]::Round([JarvisVol]::Get() * 100); muted = [bool][JarvisVol]::GetMute() } | ConvertTo-Json -Compress',
].join('\n');

const WIN_BATTERY_SCRIPT = 'Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object EstimatedChargeRemaining,BatteryStatus,EstimatedRunTime | ConvertTo-Json -Compress';

const WIN_BRIGHTNESS_SCRIPT = [
  '$b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1',
  'if (-not $b) { Write-Output \'{"supported":false}\'; exit 0 }',
  '$cur = [int]$b.CurrentBrightness',
  '$a = $env:JARVIS_BRIGHT_ACTION',
  'if ($a -eq "get") { @{ supported = $true; level = $cur } | ConvertTo-Json -Compress; exit 0 }',
  '$target = if ($a -eq "up") { [Math]::Min(100, $cur + 10) } elseif ($a -eq "down") { [Math]::Max(0, $cur - 10) } else { [Math]::Max(0, [Math]::Min(100, [int]$env:JARVIS_BRIGHT_LEVEL)) }',
  'Invoke-CimMethod -InputObject (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1) -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$target } | Out-Null',
  '@{ supported = $true; level = $target } | ConvertTo-Json -Compress',
].join('\n');

const WIN_WIFI_SET_SCRIPT = [
  '$a = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.InterfaceDescription -match "Wi-Fi|Wireless|802\\.11|WLAN" -or $_.Name -match "Wi-Fi|Wireless|WLAN" } | Select-Object -First 1',
  'if (-not $a) { [Console]::Error.WriteLine("No Wi-Fi adapter found."); exit 1 }',
  'if ($env:JARVIS_NET_ACTION -eq "on") { Enable-NetAdapter -Name $a.Name -Confirm:$false -ErrorAction Stop }',
  'else { Disable-NetAdapter -Name $a.Name -Confirm:$false -ErrorAction Stop }',
  'Write-Output $a.Name',
].join('\n');

const WIN_BT_STATUS_SCRIPT = [
  'try {',
  '  Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq \'IAsyncOperation`1\' })[0]',
  '  function Await($op, $t) { $m = $asTask.MakeGenericMethod($t); $task = $m.Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }',
  '  [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null',
  '  [Windows.Devices.Radios.RadioState,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null',
  '  $radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])',
  '  $bt = $radios | Where-Object { $_.Kind -eq "Bluetooth" } | Select-Object -First 1',
  '  if ($bt) { @{ state = if ($bt.State -eq [Windows.Devices.Radios.RadioState]::On) { "on" } else { "off" } } | ConvertTo-Json -Compress; exit 0 }',
  '} catch {}',
  'Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue | Select-Object -First 5 Status,FriendlyName | ConvertTo-Json -Compress',
].join('\n');

const WIN_BT_SET_SCRIPT = [
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq \'IAsyncOperation`1\' })[0]',
  'function Await($op, $t) { $m = $asTask.MakeGenericMethod($t); $task = $m.Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }',
  '[Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null',
  '[Windows.Devices.Radios.RadioState,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null',
  '[Windows.Devices.Radios.RadioAccessStatus,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null',
  '$radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])',
  '$bt = $radios | Where-Object { $_.Kind -eq "Bluetooth" } | Select-Object -First 1',
  'if (-not $bt) { [Console]::Error.WriteLine("No Bluetooth radio found."); exit 1 }',
  '$want = if ($env:JARVIS_BT_ACTION -eq "on") { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }',
  'Await ($bt.SetStateAsync($want)) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null',
  'Write-Output $env:JARVIS_BT_ACTION',
].join('\n');

export const APP_LAUNCH_ALIASES = {
  chrome: { win32: 'chrome', darwin: 'Google Chrome', linux: 'google-chrome', label: 'Chrome', procs: { win32: ['chrome'], darwin: ['Google Chrome'] } },
  'google chrome': { win32: 'chrome', darwin: 'Google Chrome', linux: 'google-chrome', label: 'Chrome', procs: { win32: ['chrome'], darwin: ['Google Chrome'] } },
  edge: { win32: 'msedge', darwin: 'Microsoft Edge', linux: 'microsoft-edge', label: 'Edge', procs: { win32: ['msedge'] } },
  'microsoft edge': { win32: 'msedge', darwin: 'Microsoft Edge', linux: 'microsoft-edge', label: 'Edge', procs: { win32: ['msedge'] } },
  firefox: { win32: 'firefox', darwin: 'Firefox', linux: 'firefox', label: 'Firefox', procs: { win32: ['firefox'] } },
  'mozilla firefox': { win32: 'firefox', darwin: 'Firefox', linux: 'firefox', label: 'Firefox', procs: { win32: ['firefox'] } },
  brave: { win32: 'brave', darwin: 'Brave Browser', linux: 'brave-browser', label: 'Brave', procs: { win32: ['brave'] } },
  'brave browser': { win32: 'brave', darwin: 'Brave Browser', linux: 'brave-browser', label: 'Brave', procs: { win32: ['brave'] } },
  vscode: { win32: 'code', darwin: 'Visual Studio Code', linux: 'code', label: 'VS Code', procs: { win32: ['Code'], darwin: ['Visual Studio Code'] } },
  'vs code': { win32: 'code', darwin: 'Visual Studio Code', linux: 'code', label: 'VS Code', procs: { win32: ['Code'], darwin: ['Visual Studio Code'] } },
  'visual studio code': { win32: 'code', darwin: 'Visual Studio Code', linux: 'code', label: 'VS Code', procs: { win32: ['Code'], darwin: ['Visual Studio Code'] } },
  code: { win32: 'code', darwin: 'Visual Studio Code', linux: 'code', label: 'VS Code', procs: { win32: ['Code'], darwin: ['Visual Studio Code'] } },
  cursor: { win32: 'Cursor', darwin: 'Cursor', linux: 'cursor', label: 'Cursor', procs: { win32: ['Cursor'] } },
  word: { win32: 'winword', darwin: 'Microsoft Word', linux: 'libreoffice-writer', label: 'Word', procs: { win32: ['WINWORD'] } },
  'microsoft word': { win32: 'winword', darwin: 'Microsoft Word', linux: 'libreoffice-writer', label: 'Word', procs: { win32: ['WINWORD'] } },
  excel: { win32: 'excel', darwin: 'Microsoft Excel', linux: 'libreoffice-calc', label: 'Excel', procs: { win32: ['EXCEL'] } },
  'microsoft excel': { win32: 'excel', darwin: 'Microsoft Excel', linux: 'libreoffice-calc', label: 'Excel', procs: { win32: ['EXCEL'] } },
  powerpoint: { win32: 'powerpnt', darwin: 'Microsoft PowerPoint', linux: 'libreoffice-impress', label: 'PowerPoint', procs: { win32: ['POWERPNT'] } },
  'microsoft powerpoint': { win32: 'powerpnt', darwin: 'Microsoft PowerPoint', linux: 'libreoffice-impress', label: 'PowerPoint', procs: { win32: ['POWERPNT'] } },
  outlook: { win32: 'outlook', darwin: 'Microsoft Outlook', linux: 'thunderbird', label: 'Outlook', procs: { win32: ['OUTLOOK', 'olk'] } },
  'microsoft outlook': { win32: 'outlook', darwin: 'Microsoft Outlook', linux: 'thunderbird', label: 'Outlook', procs: { win32: ['OUTLOOK', 'olk'] } },
  calculator: { win32: 'calc', darwin: 'Calculator', linux: 'gnome-calculator', label: 'Calculator', procs: { win32: ['CalculatorApp', 'Calculator', 'calc'] } },
  calc: { win32: 'calc', darwin: 'Calculator', linux: 'gnome-calculator', label: 'Calculator', procs: { win32: ['CalculatorApp', 'Calculator', 'calc'] } },
  notepad: { win32: 'notepad', darwin: 'Notes', linux: 'gedit', label: 'Notepad', procs: { win32: ['Notepad'] } },
  'file explorer': { win32: 'explorer', darwin: 'Finder', linux: 'nautilus', label: 'File Explorer', procs: { win32: ['explorer'] } },
  'windows explorer': { win32: 'explorer', darwin: 'Finder', linux: 'nautilus', label: 'File Explorer', procs: { win32: ['explorer'] } },
  settings: { win32: 'ms-settings:', darwin: 'System Settings', linux: 'gnome-control-center', label: 'Settings', procs: { win32: ['SystemSettings'] } },
  spotify: { win32: 'Spotify', darwin: 'Spotify', linux: 'spotify', label: 'Spotify', procs: { win32: ['Spotify'] } },
  discord: { win32: 'Discord', darwin: 'Discord', linux: 'discord', label: 'Discord', procs: { win32: ['Discord'] } },
  slack: { win32: 'Slack', darwin: 'Slack', linux: 'slack', label: 'Slack', procs: { win32: ['Slack'] } },
  whatsapp: { win32: 'WhatsApp', darwin: 'WhatsApp', linux: 'whatsapp', label: 'WhatsApp', procs: { win32: ['WhatsApp', 'WhatsApp.Root'] } },
  telegram: { win32: 'Telegram', darwin: 'Telegram', linux: 'telegram-desktop', label: 'Telegram', procs: { win32: ['Telegram'] } },
  teams: { win32: 'Teams', darwin: 'Microsoft Teams', linux: 'teams', label: 'Teams', procs: { win32: ['ms-teams', 'Teams'] } },
  'microsoft teams': { win32: 'Teams', darwin: 'Microsoft Teams', linux: 'teams', label: 'Teams', procs: { win32: ['ms-teams', 'Teams'] } },
  zoom: { win32: 'Zoom', darwin: 'zoom.us', linux: 'zoom', label: 'Zoom', procs: { win32: ['Zoom'] } },
  vlc: { win32: 'vlc', darwin: 'VLC', linux: 'vlc', label: 'VLC', procs: { win32: ['vlc'] } },
  'vlc media player': { win32: 'vlc', darwin: 'VLC', linux: 'vlc', label: 'VLC', procs: { win32: ['vlc'] } },
  notion: { win32: 'Notion', darwin: 'Notion', linux: 'notion', label: 'Notion', procs: { win32: ['Notion'] } },
  figma: { win32: 'Figma', darwin: 'Figma', linux: 'figma', label: 'Figma', procs: { win32: ['Figma'] } },
  obsidian: { win32: 'Obsidian', darwin: 'Obsidian', linux: 'obsidian', label: 'Obsidian', procs: { win32: ['Obsidian'] } },
  steam: { win32: 'steam', darwin: 'Steam', linux: 'steam', label: 'Steam', procs: { win32: ['steam', 'Steam'] } },
  obs: { win32: 'obs64', darwin: 'OBS', linux: 'obs', label: 'OBS', procs: { win32: ['obs64', 'obs32', 'obs'] } },
  blender: { win32: 'blender', darwin: 'Blender', linux: 'blender', label: 'Blender', procs: { win32: ['blender'] } },
  photoshop: { win32: 'Photoshop', darwin: 'Adobe Photoshop', linux: 'gimp', label: 'Photoshop', procs: { win32: ['Photoshop'] } },
  'adobe photoshop': { win32: 'Photoshop', darwin: 'Adobe Photoshop', linux: 'gimp', label: 'Photoshop', procs: { win32: ['Photoshop'] } },
  docker: { win32: 'Docker Desktop', darwin: 'Docker', linux: 'docker-desktop', label: 'Docker Desktop', procs: { win32: ['Docker Desktop', 'com.docker.backend'] } },
  'docker desktop': { win32: 'Docker Desktop', darwin: 'Docker', linux: 'docker-desktop', label: 'Docker Desktop', procs: { win32: ['Docker Desktop', 'com.docker.backend'] } },
  'task manager': { win32: 'taskmgr', darwin: 'Activity Monitor', linux: 'gnome-system-monitor', label: 'Task Manager', procs: { win32: ['Taskmgr'] } },
  terminal: { win32: 'wt', darwin: 'Terminal', linux: 'gnome-terminal', label: 'Terminal', procs: { win32: ['WindowsTerminal', 'wt'] } },
  'phone link': { win32: 'Phone Link', darwin: 'Messages', linux: 'kdeconnect-app', label: 'Phone Link', procs: { win32: ['PhoneExperienceHost'] } },
  signal: { win32: 'Signal', darwin: 'Signal', linux: 'signal-desktop', label: 'Signal', procs: { win32: ['Signal'] } },
  messenger: { win32: 'Messenger', darwin: 'Messenger', linux: 'messenger', label: 'Messenger', procs: { win32: ['Messenger'] } },
  instagram: { win32: 'Instagram', darwin: 'Instagram', linux: 'instagram', label: 'Instagram', procs: { win32: ['Instagram'] } },
  'epic games': { win32: 'EpicGamesLauncher', darwin: 'Epic Games Launcher', linux: 'heroic', label: 'Epic Games', procs: { win32: ['EpicGamesLauncher'] } },
  xbox: { win32: 'Xbox', darwin: 'Xbox', linux: 'xbox', label: 'Xbox', procs: { win32: ['XboxPcApp', 'XboxApp'] } },
  minecraft: { win32: 'Minecraft Launcher', darwin: 'Minecraft', linux: 'minecraft-launcher', label: 'Minecraft', procs: { win32: ['Minecraft', 'MinecraftLauncher', 'javaw'] } },
  roblox: { win32: 'Roblox', darwin: 'Roblox', linux: 'roblox', label: 'Roblox', procs: { win32: ['RobloxPlayerBeta', 'Roblox'] } },
  'riot client': { win32: 'Riot Client', darwin: 'Riot Client', linux: 'riot-client', label: 'Riot Client', procs: { win32: ['RiotClientServices', 'RiotClientUx'] } },
  valorant: { win32: 'VALORANT', darwin: 'VALORANT', linux: 'valorant', label: 'VALORANT', procs: { win32: ['VALORANT-Win64-Shipping', 'VALORANT'] } },
  'battle.net': { win32: 'Battle.net', darwin: 'Battle.net', linux: 'battlenet', label: 'Battle.net', procs: { win32: ['Battle.net'] } },
  windsurf: { win32: 'Windsurf', darwin: 'Windsurf', linux: 'windsurf', label: 'Windsurf', procs: { win32: ['Windsurf'] } },
  intellij: { win32: 'IntelliJ IDEA', darwin: 'IntelliJ IDEA', linux: 'intellij-idea', label: 'IntelliJ IDEA', procs: { win32: ['idea64'] } },
  pycharm: { win32: 'PyCharm', darwin: 'PyCharm', linux: 'pycharm', label: 'PyCharm', procs: { win32: ['pycharm64'] } },
  'android studio': { win32: 'Android Studio', darwin: 'Android Studio', linux: 'android-studio', label: 'Android Studio', procs: { win32: ['studio64'] } },
  postman: { win32: 'Postman', darwin: 'Postman', linux: 'postman', label: 'Postman', procs: { win32: ['Postman'] } },
  'github desktop': { win32: 'GitHub Desktop', darwin: 'GitHub Desktop', linux: 'github-desktop', label: 'GitHub Desktop', procs: { win32: ['GitHubDesktop'] } },
  premiere: { win32: 'Adobe Premiere Pro', darwin: 'Adobe Premiere Pro', linux: 'premiere', label: 'Premiere Pro', procs: { win32: ['Adobe Premiere Pro'] } },
  'after effects': { win32: 'Adobe After Effects', darwin: 'Adobe After Effects', linux: 'after-effects', label: 'After Effects', procs: { win32: ['AfterFX'] } },
  capcut: { win32: 'CapCut', darwin: 'CapCut', linux: 'capcut', label: 'CapCut', procs: { win32: ['CapCut'] } },
  'davinci resolve': { win32: 'Resolve', darwin: 'DaVinci Resolve', linux: 'resolve', label: 'DaVinci Resolve', procs: { win32: ['Resolve'] } },
  paint: { win32: 'mspaint', darwin: 'Preview', linux: 'gimp', label: 'Paint', procs: { win32: ['mspaint'] } },
  mspaint: { win32: 'mspaint', darwin: 'Preview', linux: 'gimp', label: 'Paint', procs: { win32: ['mspaint'] } },
  audacity: { win32: 'Audacity', darwin: 'Audacity', linux: 'audacity', label: 'Audacity', procs: { win32: ['Audacity'] } },
};

const winExeCache = new Map();
const winJoin = (...parts) => path.win32.join(...parts.filter(Boolean));
const WIN_APP_PATHS = {
  brave: (e) => [
    winJoin(e.ProgramFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    winJoin(e['ProgramFiles(x86)'], 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    winJoin(e.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  ],
  chrome: (e) => [
    winJoin(e.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    winJoin(e['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    winJoin(e.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ],
  edge: (e) => [
    winJoin(e['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    winJoin(e.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ],
  firefox: (e) => [
    winJoin(e.ProgramFiles, 'Mozilla Firefox', 'firefox.exe'),
    winJoin(e['ProgramFiles(x86)'], 'Mozilla Firefox', 'firefox.exe'),
  ],
  vscode: (e) => [
    winJoin(e.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    winJoin(e.ProgramFiles, 'Microsoft VS Code', 'Code.exe'),
  ],
  cursor: (e) => [
    winJoin(e.LOCALAPPDATA, 'Programs', 'cursor', 'Cursor.exe'),
    winJoin(e.ProgramFiles, 'Cursor', 'Cursor.exe'),
  ],
  spotify: (e) => [
    winJoin(e.APPDATA, 'Spotify', 'Spotify.exe'),
  ],
  discord: (e) => [
    winJoin(e.LOCALAPPDATA, 'Discord', 'Update.exe'),
  ],
  slack: (e) => [
    winJoin(e.LOCALAPPDATA, 'slack', 'slack.exe'),
    winJoin(e.ProgramFiles, 'Slack', 'slack.exe'),
  ],
  vlc: (e) => [
    winJoin(e.ProgramFiles, 'VideoLAN', 'VLC', 'vlc.exe'),
    winJoin(e['ProgramFiles(x86)'], 'VideoLAN', 'VLC', 'vlc.exe'),
  ],
  obsidian: (e) => [
    winJoin(e.LOCALAPPDATA, 'Obsidian', 'Obsidian.exe'),
    winJoin(e.LOCALAPPDATA, 'Programs', 'obsidian', 'Obsidian.exe'),
  ],
  notion: (e) => [
    winJoin(e.LOCALAPPDATA, 'Programs', 'Notion', 'Notion.exe'),
  ],
  steam: (e) => [
    winJoin(e['ProgramFiles(x86)'], 'Steam', 'steam.exe'),
    winJoin(e.ProgramFiles, 'Steam', 'steam.exe'),
  ],
  obs: (e) => [
    winJoin(e.ProgramFiles, 'obs-studio', 'bin', '64bit', 'obs64.exe'),
  ],
  postman: (e) => [
    winJoin(e.LOCALAPPDATA, 'Postman', 'Postman.exe'),
  ],
  blender: (e) => [
    winJoin(e.ProgramFiles, 'Blender Foundation', 'Blender', 'blender.exe'),
  ],
  notepad: (e) => [winJoin(e.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe')],
  calculator: (e) => [winJoin(e.SystemRoot || 'C:\\Windows', 'System32', 'calc.exe')],
  files: (e) => [winJoin(e.SystemRoot || 'C:\\Windows', 'explorer.exe')],
  paint: (e) => [winJoin(e.SystemRoot || 'C:\\Windows', 'System32', 'mspaint.exe')],
  'task manager': (e) => [winJoin(e.SystemRoot || 'C:\\Windows', 'System32', 'Taskmgr.exe')],
  word: (e) => [
    winJoin(e.ProgramFiles, 'Microsoft Office', 'root', 'Office16', 'WINWORD.EXE'),
    winJoin(e['ProgramFiles(x86)'], 'Microsoft Office', 'root', 'Office16', 'WINWORD.EXE'),
  ],
  excel: (e) => [
    winJoin(e.ProgramFiles, 'Microsoft Office', 'root', 'Office16', 'EXCEL.EXE'),
    winJoin(e['ProgramFiles(x86)'], 'Microsoft Office', 'root', 'Office16', 'EXCEL.EXE'),
  ],
  powerpoint: (e) => [
    winJoin(e.ProgramFiles, 'Microsoft Office', 'root', 'Office16', 'POWERPNT.EXE'),
    winJoin(e['ProgramFiles(x86)'], 'Microsoft Office', 'root', 'Office16', 'POWERPNT.EXE'),
  ],
  outlook: (e) => [
    winJoin(e.ProgramFiles, 'Microsoft Office', 'root', 'Office16', 'OUTLOOK.EXE'),
    winJoin(e['ProgramFiles(x86)'], 'Microsoft Office', 'root', 'Office16', 'OUTLOOK.EXE'),
  ],
  telegram: (e) => [
    winJoin(e.APPDATA, 'Telegram Desktop', 'Telegram.exe'),
  ],
  signal: (e) => [
    winJoin(e.LOCALAPPDATA, 'Programs', 'signal-desktop', 'Signal.exe'),
  ],
  windsurf: (e) => [
    winJoin(e.LOCALAPPDATA, 'Programs', 'Windsurf', 'Windsurf.exe'),
  ],
  'github desktop': (e) => [
    winJoin(e.LOCALAPPDATA, 'GitHubDesktop', 'GitHubDesktop.exe'),
  ],
  capcut: (e) => [
    winJoin(e.LOCALAPPDATA, 'CapCut', 'Apps', 'CapCut.exe'),
  ],
};
const WIN_KEY_MAP = {
  chrome: 'chrome', 'google chrome': 'chrome',
  edge: 'edge', 'microsoft edge': 'edge', msedge: 'edge',
  firefox: 'firefox', 'mozilla firefox': 'firefox',
  brave: 'brave', 'brave browser': 'brave',
  vscode: 'vscode', 'vs code': 'vscode', 'visual studio code': 'vscode', code: 'vscode',
  cursor: 'cursor',
  spotify: 'spotify',
  discord: 'discord',
  slack: 'slack',
  vlc: 'vlc', 'vlc media player': 'vlc',
  obsidian: 'obsidian',
  notion: 'notion',
  steam: 'steam',
  obs: 'obs', obs64: 'obs',
  postman: 'postman',
  blender: 'blender',
  notepad: 'notepad',
  calc: 'calculator', calculator: 'calculator',
  files: 'files', explorer: 'files', 'file explorer': 'files', 'windows explorer': 'files',
  paint: 'paint', mspaint: 'paint',
  'task manager': 'task manager', taskmgr: 'task manager',
  word: 'word', 'microsoft word': 'word', winword: 'word',
  excel: 'excel', 'microsoft excel': 'excel',
  powerpoint: 'powerpoint', 'microsoft powerpoint': 'powerpoint', powerpnt: 'powerpoint',
  outlook: 'outlook', 'microsoft outlook': 'outlook',
  telegram: 'telegram',
  signal: 'signal',
  windsurf: 'windsurf',
  'github desktop': 'github desktop',
  capcut: 'capcut',
};

/** Resolves a Windows desktop app name directly to its installed executable path (<1 ms, cached). */
export function resolveWinAppExe(name, { env = process.env, exists = fs.existsSync } = {}) {
  const raw = String(name ?? '').trim().toLowerCase().replace(/\.exe$/i, '').replace(/\s+/g, ' ');
  const key = WIN_KEY_MAP[raw];
  if (!key) return null;
  const useCache = env === process.env && exists === fs.existsSync;
  if (useCache && winExeCache.has(key)) return winExeCache.get(key);
  const candidates = WIN_APP_PATHS[key]?.(env) ?? [];
  for (const exe of candidates) {
    if (!exe || !path.win32.isAbsolute(exe)) continue;
    try {
      if (exists(exe)) {
        const res = key === 'discord' ? { exe, args: ['--processStart', 'Discord.exe'] } : { exe, args: [] };
        if (useCache) winExeCache.set(key, res);
        return res;
      }
    } catch {}
  }
  return null;
}

/** Launches a known Windows desktop app directly via detached spawn (~2–5 ms, bypassing PowerShell). */
export function launchWinExeDirect(name, { env = process.env, exists = fs.existsSync, spawnFn = spawn } = {}) {
  const found = resolveWinAppExe(name, { env, exists });
  if (!found) return false;
  try {
    const child = spawnFn(found.exe, found.args, { detached: true, stdio: 'ignore', windowsHide: true });
    child?.unref?.();
    return true;
  } catch {
    return false;
  }
}

export function resolveAppProcessNames(name, platform = process.platform) {
  const raw = String(name ?? '').trim();
  if (!raw) return [];
  const key = raw.toLowerCase().replace(/\.(exe|app)$/i, '');
  const entry = APP_LAUNCH_ALIASES[key];
  const list = [];
  if (entry?.procs?.[platform]) list.push(...entry.procs[platform]);
  if (entry?.[platform] && !entry[platform].includes(':')) list.push(entry[platform]);
  list.push(raw.replace(/\.(exe|app)$/i, ''));
  return [...new Set(list.map((s) => String(s).trim()).filter(Boolean))];
}

const WIN_CLOSE_APP_SCRIPT = [
  '$target = [string]$env:JARVIS_APP',
  '$aliases = @()',
  'if ($env:JARVIS_APP_ALIASES) { foreach ($al in ($env:JARVIS_APP_ALIASES -split ",")) { $s = $al.Trim().ToLower() -replace "\\.(exe|app)$", ""; if ($s) { $aliases += $s } } }',
  '$base = $target.ToLower() -replace "\\.(exe|app)$", ""',
  'if ($base -and ($aliases -notcontains $base)) { $aliases += $base }',
  '$force = $env:JARVIS_APP_FORCE -eq "1"',
  '$escTarget = if ($target) { [System.Management.Automation.WildcardPattern]::Escape($target) } else { "" }',
  '$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { ($aliases -contains $_.ProcessName.ToLower()) -or ($escTarget -and $_.MainWindowTitle -and $_.MainWindowTitle -like ("*" + $escTarget + "*")) })',
  'if ($procs.Count -eq 0) { Write-Output \'{"closed":0,"found":false}\'; exit 0 }',
  '$closed = 0',
  'foreach ($p in $procs) {',
  '  if ($force) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; $closed++ } catch {} }',
  '  elseif ($p.CloseMainWindow()) { $closed++ }',
  '}',
  '@{ closed = $closed; found = $true; count = $procs.Count; force = $force } | ConvertTo-Json -Compress',
].join('\n');

const WIN_DUCK_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Collections.Generic;',
  'using System.Runtime.InteropServices;',
  '[Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface ISimpleAudioVolume { int SetMasterVolume(float fLevel, ref Guid ctx); int GetMasterVolume(out float fLevel); int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid ctx); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool bMute); }',
  '[Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IAudioSessionControl {}',
  '[Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IAudioSessionControl2 { int a(); int b(); int c(); int d(); int e(); int f(); int g(); int h(); int i(); int j(); int k(); int GetProcessId(out uint pid); int l(); int m(); }',
  '[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IAudioSessionEnumerator { int GetCount(out int count); int GetSession(int i, out IAudioSessionControl s); }',
  '[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IAudioSessionManager2 { int a(); int b(); int GetSessionEnumerator(out IAudioSessionEnumerator en); }',
  '[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IMMDevice { int Activate(ref Guid id, int clsCtx, IntPtr p, out IAudioSessionManager2 m); }',
  '[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice d); }',
  '[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}',
  'public class JarvisDuck {',
  '  static IAudioSessionEnumerator GetEnum() {',
  '    var e = (IMMDeviceEnumerator)new MMDeviceEnumerator();',
  '    IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d)); if (d == null) return null;',
  '    var iid = typeof(IAudioSessionManager2).GUID;',
  '    IAudioSessionManager2 m; Marshal.ThrowExceptionForHR(d.Activate(ref iid, 23, IntPtr.Zero, out m)); if (m == null) return null;',
  '    IAudioSessionEnumerator en; Marshal.ThrowExceptionForHR(m.GetSessionEnumerator(out en)); return en;',
  '  }',
  '  public static Dictionary<uint, float> Duck(uint[] skipPids, float level) {',
  '    var skip = new HashSet<uint>(skipPids ?? new uint[0]);',
  '    var saved = new Dictionary<uint, float>(); var en = GetEnum(); if (en == null) return saved;',
  '    int count = 0; Marshal.ThrowExceptionForHR(en.GetCount(out count));',
  '    var g = Guid.Empty;',
  '    for (int i = 0; i < count; i++) {',
  '      IAudioSessionControl sc; if (en.GetSession(i, out sc) != 0 || sc == null) continue;',
  '      var s = sc as IAudioSessionControl2; if (s == null) continue;',
  '      uint pid = 0; s.GetProcessId(out pid); if (pid == 0 || skip.Contains(pid)) continue;',
  '      var v = sc as ISimpleAudioVolume; if (v == null) continue;',
  '      float cur = 1f; v.GetMasterVolume(out cur);',
  '      if (cur > level) { saved[pid] = cur; v.SetMasterVolume(level, ref g); }',
  '    }',
  '    return saved;',
  '  }',
  '  public static void Restore(Dictionary<uint, float> saved) {',
  '    var en = GetEnum(); if (en == null) return;',
  '    int count = 0; Marshal.ThrowExceptionForHR(en.GetCount(out count)); var g = Guid.Empty;',
  '    for (int i = 0; i < count; i++) {',
  '      IAudioSessionControl sc; if (en.GetSession(i, out sc) != 0 || sc == null) continue;',
  '      var s = sc as IAudioSessionControl2; if (s == null) continue;',
  '      uint pid = 0; s.GetProcessId(out pid);',
  '      var v = sc as ISimpleAudioVolume; if (v == null) continue;',
  '      float orig; if (saved.TryGetValue(pid, out orig)) v.SetMasterVolume(orig, ref g);',
  '    }',
  '  }',
  '}',
  '"@',
  '$mode = $env:JARVIS_DUCK_MODE',
  'if ($mode -eq "duck") {',
  '  $skipSet = New-Object "System.Collections.Generic.HashSet[uint32]"',
  '  foreach ($p in ($env:JARVIS_SKIP_PIDS -split ",")) { if ($p -match "^\\d+$") { [void]$skipSet.Add([uint32]$p) } }',
  '  $appPid = [uint32]0; if ($env:JARVIS_APP_PID -match "^\\d+$") { $appPid = [uint32]$env:JARVIS_APP_PID }',
  '  if ($appPid -gt 0) {',
  '    [void]$skipSet.Add($appPid)',
  '    try {',
  '      $children = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $appPid) -ErrorAction SilentlyContinue)',
  '      foreach ($c in $children) {',
  '        if ($c.Name -match "msedgewebview2") {',
  '          [void]$skipSet.Add([uint32]$c.ProcessId)',
  '          $sub = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $c.ProcessId) -ErrorAction SilentlyContinue)',
  '          foreach ($sc in $sub) { [void]$skipSet.Add([uint32]$sc.ProcessId) }',
  '        }',
  '      }',
  '    } catch {}',
  '  }',
  '  $skipArr = [uint32[]]::new($skipSet.Count); $skipSet.CopyTo($skipArr)',
  '  $map = [JarvisDuck]::Duck($skipArr, [float]$env:JARVIS_DUCK_LEVEL)',
  '  $out = @{}; foreach ($k in $map.Keys) { $out[[string]$k] = $map[$k] }',
  '  $out | ConvertTo-Json -Compress',
  '} else {',
  '  $raw = $env:JARVIS_DUCK_SAVED | ConvertFrom-Json',
  '  $dict = New-Object "System.Collections.Generic.Dictionary[uint32,float]"',
  '  foreach ($p in $raw.PSObject.Properties) { $dict[[uint32]$p.Name] = [float]$p.Value }',
  '  [JarvisDuck]::Restore($dict)',
  '  Write-Output "ok"',
  '}',
].join('\n');

const parseJson = (text) => {
  const s = String(text ?? '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch {
    const last = s.split('\n').pop()?.trim();
    try { return JSON.parse(last); } catch { return null; }
  }
};

export function createSystemController({
  exec = run,
  platform = process.platform,
  readFile = fs.readFileSync,
  readdir = fs.readdirSync,
  osInfo,
  winWorker = null,
  fastHands = null,
  openTarget = null,
} = {}) {
  const info = () => osInfo ?? {
    hostname: os.hostname(),
    platform,
    release: os.release(),
    arch: os.arch(),
    cpus: os.cpus(),
    totalmem: os.totalmem(),
    freemem: os.freemem(),
    uptime: os.uptime(),
  };

  async function systemInfo() {
    const i = info();
    const cpuCount = i.cpus?.length ?? 0;
    const cpuModel = i.cpus?.[0]?.model?.trim() || 'Unknown CPU';
    return {
      hostname: i.hostname,
      platform: i.platform,
      release: i.release,
      arch: i.arch,
      cpuCount,
      cpuModel,
      totalRamGb: toGb(i.totalmem),
      freeRamGb: toGb(i.freemem),
      uptime: formatUptime(i.uptime),
      text: `${i.hostname} (${i.platform} ${i.release}, ${i.arch}) — ${cpuCount}x ${cpuModel}, ${toGb(i.freemem)}/${toGb(i.totalmem)} GB RAM free, uptime ${formatUptime(i.uptime)}.`,
    };
  }

  async function diskInfo() {
    const target = platform === 'win32' ? `${process.env.SystemDrive || 'C:'}\\` : '/';
    if (typeof fs.promises?.statfs !== 'function') {
      throw new Error('Disk info is unavailable on this Node runtime.');
    }
    const st = await fs.promises.statfs(target);
    const total = Number(st.bsize) * Number(st.blocks);
    const free = Number(st.bsize) * Number(st.bavail);
    const used = Math.max(0, total - free);
    const pct = total > 0 ? Math.round((used / total) * 100) : 0;
    return {
      mount: target,
      totalGb: toGb(total),
      freeGb: toGb(free),
      usedGb: toGb(used),
      usedPercent: pct,
      text: `Disk ${target}: ${toGb(free)} GB free of ${toGb(total)} GB (${pct}% used).`,
    };
  }

  async function networkInfo() {
    const nets = os.networkInterfaces() || {};
    const active = [];
    for (const [name, addrs] of Object.entries(nets)) {
      if (!Array.isArray(addrs)) continue;
      for (const a of addrs) {
        if (a.internal) continue;
        if (a.family === 'IPv4' || a.family === 4 || a.family === 'IPv6' || a.family === 6) {
          active.push({ name, family: String(a.family).includes('6') ? 'IPv6' : 'IPv4', address: a.address });
        }
      }
    }
    const i = info();
    if (!active.length) {
      return { hostname: i.hostname, interfaces: [], text: `${i.hostname}: no active external network interfaces found.` };
    }
    const lines = active.map((x) => `${x.name} (${x.family}): ${x.address}`);
    return { hostname: i.hostname, interfaces: active, text: `${i.hostname} network:\n${lines.join('\n')}` };
  }

  async function topProcesses() {
    if (platform === 'win32') {
      const r = await exec('powershell', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name,Id,CPU,WorkingSet64 | ConvertTo-Json -Compress',
      ]);
      if (r.err && !r.stdout.trim()) throw new Error(r.stderr.trim() || 'Could not list running processes.');
      const parsed = parseJson(r.stdout);
      const list = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []).map((p) => ({
        name: String(p.Name || 'unknown'),
        pid: Number(p.Id) || 0,
        memMb: Math.round(Number(p.WorkingSet64 || 0) / (1024 * 1024)),
        cpu: p.CPU != null && Number.isFinite(Number(p.CPU)) ? Number(p.CPU).toFixed(1) : '0.0',
      }));
      if (!list.length) return { processes: [], text: 'No process data returned.' };
      return {
        processes: list,
        text: `Top processes by RAM:\n${list.map((p) => `- ${p.name} (PID ${p.pid}): ${p.memMb} MB RAM, ${p.cpu}s CPU`).join('\n')}`,
      };
    }
    const r = await exec('ps', ['-axo', 'pid,pcpu,pmem,comm']);
    if (r.err && !r.stdout.trim()) throw new Error(r.stderr.trim() || 'Could not list running processes.');
    const rows = String(r.stdout ?? '').split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = /^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/.exec(l);
      if (!m) return null;
      return { pid: Number(m[1]), cpu: Number(m[2]), memPct: Number(m[3]), name: path.basename(m[4].trim()) };
    }).filter(Boolean).sort((a, b) => b.memPct - a.memPct || b.cpu - a.cpu).slice(0, 10);
    if (!rows.length) return { processes: [], text: 'No process data returned.' };
    return {
      processes: rows,
      text: `Top processes by memory:\n${rows.map((p) => `- ${p.name} (PID ${p.pid}): ${p.memPct.toFixed(1)}% RAM, ${p.cpu.toFixed(1)}% CPU`).join('\n')}`,
    };
  }

  async function battery() {
    if (platform === 'win32') {
      const f = fastHands ? await fastHands(['battery']).catch(() => null) : null;
      if (f?.ok && typeof f.hasBattery === 'boolean') {
        if (!f.hasBattery) {
          return { hasBattery: false, percent: null, charging: null, status: 'ac', minutesRemaining: null, text: 'No battery detected (running on AC power).' };
        }
        const percent = clamp(Number(f.percent));
        const charging = !!f.charging;
        const status = f.status || (charging ? 'charging' : 'discharging');
        const minutesRemaining = typeof f.minutesRemaining === 'number' && Number.isFinite(f.minutesRemaining) ? Math.round(f.minutesRemaining) : null;
        const tail = minutesRemaining != null ? `, about ${minutesRemaining} min remaining` : '';
        return { hasBattery: true, percent, charging, status, minutesRemaining, text: `Battery is at ${percent}% (${status}${tail}).` };
      }
      let parsed;
      const w = winWorker ? await winWorker.call('battery').catch(() => null) : null;
      if (w?.ok) {
        parsed = w.data;
      } else {
        const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_BATTERY_SCRIPT]);
        if (r.err && !r.stdout.trim()) throw new Error(r.stderr.trim() || 'Could not read battery status.');
        parsed = parseJson(r.stdout);
      }
      const b = Array.isArray(parsed) ? parsed[0] : parsed;
      if (!b || b.EstimatedChargeRemaining == null) {
        return { hasBattery: false, percent: null, charging: null, status: 'ac', minutesRemaining: null, text: 'No battery detected (running on AC power).' };
      }
      const percent = clamp(Number(b.EstimatedChargeRemaining));
      const code = Number(b.BatteryStatus);
      const charging = [2, 6, 7, 8, 9].includes(code);
      const status = charging ? 'charging' : code === 3 ? 'full' : 'discharging';
      const mins = Number(b.EstimatedRunTime);
      const minutesRemaining = !charging && Number.isFinite(mins) && mins > 0 && mins < 100_000 ? Math.round(mins) : null;
      const tail = minutesRemaining != null ? `, about ${minutesRemaining} min remaining` : '';
      return { hasBattery: true, percent, charging, status, minutesRemaining, text: `Battery is at ${percent}% (${status}${tail}).` };
    }
    if (platform === 'darwin') {
      const r = await exec('pmset', ['-g', 'batt']);
      if (r.err) throw new Error(r.stderr.trim() || 'Could not read battery status.');
      const m = /(\d+)%;\s*([^;]+)(?:;\s*(\d+:\d+))?/i.exec(r.stdout);
      if (!m) return { hasBattery: false, percent: null, charging: null, status: 'ac', minutesRemaining: null, text: 'No battery detected (running on AC power).' };
      const percent = clamp(Number(m[1]));
      const status = m[2].trim().toLowerCase();
      const charging = /charg|ac attached/i.test(status) && !/discharg/i.test(status);
      let minutesRemaining = null;
      if (m[3]) {
        const [hh, mm] = m[3].split(':').map(Number);
        minutesRemaining = hh * 60 + mm;
      }
      return { hasBattery: true, percent, charging, status, minutesRemaining, text: `Battery is at ${percent}% (${status}).` };
    }
    // Linux: read /sys/class/power_supply/BAT*
    const base = '/sys/class/power_supply';
    let entries = [];
    try { entries = readdir(base); } catch { entries = []; }
    const bat = entries.find((e) => /^BAT/i.test(e));
    if (!bat) return { hasBattery: false, percent: null, charging: null, status: 'ac', minutesRemaining: null, text: 'No battery detected (running on AC power).' };
    const percent = clamp(Number(String(readFile(path.join(base, bat, 'capacity'), 'utf8')).trim()));
    let status = 'unknown';
    try { status = String(readFile(path.join(base, bat, 'status'), 'utf8')).trim().toLowerCase(); } catch { /* optional */ }
    const charging = status === 'charging';
    return { hasBattery: true, percent, charging, status, minutesRemaining: null, text: `Battery is at ${percent}% (${status}).` };
  }

  async function volume(op = 'get', level) {
    if (platform === 'win32') {
      if ((op === 'up' || op === 'down') && fastHands) {
        const f = await fastHands(['vk', `volume_${op}`]).catch(() => null);
        if (f?.ok) return { text: op === 'up' ? 'Turned volume up.' : 'Turned volume down.' };
      }
      if (fastHands) {
        const args = ['vol', op, ...(level == null ? [] : [String(clamp(level))])];
        const f = await fastHands(args).catch(() => null);
        if (f?.ok && typeof f.level === 'number') {
          return { level: f.level, muted: !!f.muted, text: f.muted ? `Volume is muted (${f.level}%).` : `Volume is at ${f.level}%.` };
        }
      }
      if (winWorker) {
        const w = await winWorker.call('vol', { action: op, ...(level == null ? {} : { level: clamp(level) }) }).catch(() => null);
        if (w?.ok) {
          return { level: w.level, muted: !!w.muted, text: w.muted ? `Volume is muted (${w.level}%).` : `Volume is at ${w.level}%.` };
        }
      }
      const env = { ...process.env, JARVIS_VOL_ACTION: op, JARVIS_VOL_LEVEL: level == null ? '' : String(clamp(level)) };
      const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_VOLUME_SCRIPT], { env });
      if (r.err) throw new Error(r.stderr.trim() || 'Could not control Windows volume.');
      const data = parseJson(r.stdout);
      if (!data) throw new Error('Unexpected response from Windows volume control.');
      return { level: data.level, muted: !!data.muted, text: data.muted ? `Volume is muted (${data.level}%).` : `Volume is at ${data.level}%.` };
    }
    if (platform === 'darwin') {
      if (op === 'get') {
        const r = await exec('osascript', ['-e', 'get volume settings']);
        if (r.err) throw new Error(r.stderr.trim() || 'Could not read volume.');
        const lvl = /output volume:(\d+)/i.exec(r.stdout);
        const muted = /output muted:true/i.test(r.stdout);
        const v = lvl ? clamp(Number(lvl[1])) : 0;
        return { level: v, muted, text: muted ? `Volume is muted (${v}%).` : `Volume is at ${v}%.` };
      }
      if (op === 'set') {
        const v = clamp(level);
        const r = await exec('osascript', ['-e', `set volume output volume ${v}`]);
        if (r.err) throw new Error(r.stderr.trim() || 'Could not set volume.');
        return { level: v, muted: false, text: `Volume set to ${v}%.` };
      }
      if (op === 'up' || op === 'down') {
        const cur = await volume('get');
        return volume('set', clamp(cur.level + (op === 'up' ? 10 : -10)));
      }
      if (op === 'mute' || op === 'unmute' || op === 'toggle_mute') {
        const muted = op === 'mute' ? true : op === 'unmute' ? false : !(await volume('get')).muted;
        const r = await exec('osascript', ['-e', `set volume output muted ${muted ? 'true' : 'false'}`]);
        if (r.err) throw new Error(r.stderr.trim() || 'Could not toggle mute.');
        return { muted, text: muted ? 'Volume muted.' : 'Volume unmuted.' };
      }
    }
    // Linux: wpctl first, pactl fallback
    const wp = async (args) => exec('wpctl', args);
    const parseWp = (out) => {
      const m = /Volume:\s*([\d.]+)/i.exec(out);
      return { level: m ? clamp(Number(m[1]) * 100) : null, muted: /MUTED/i.test(out) };
    };
    if (op === 'get') {
      let r = await wp(['get-volume', '@DEFAULT_AUDIO_SINK@']);
      if (!r.err) {
        const d = parseWp(r.stdout);
        return { ...d, text: d.muted ? `Volume is muted (${d.level}%).` : `Volume is at ${d.level}%.` };
      }
      r = await exec('pactl', ['get-sink-volume', '@DEFAULT_SINK@']);
      if (r.err) throw new Error(r.stderr.trim() || 'Could not read volume (need wpctl or pactl).');
      const m = /(\d+)%/.exec(r.stdout);
      const lvl = m ? clamp(Number(m[1])) : 0;
      const muteRes = await exec('pactl', ['get-sink-mute', '@DEFAULT_SINK@']);
      const muted = !muteRes.err && /yes/i.test(muteRes.stdout);
      return { level: lvl, muted, text: muted ? `Volume is muted (${lvl}%).` : `Volume is at ${lvl}%.` };
    }
    let r;
    if (op === 'set') r = await wp(['set-volume', '@DEFAULT_AUDIO_SINK@', `${clamp(level)}%`]);
    else if (op === 'up') r = await wp(['set-volume', '-l', '1', '@DEFAULT_AUDIO_SINK@', '10%+']);
    else if (op === 'down') r = await wp(['set-volume', '@DEFAULT_AUDIO_SINK@', '10%-']);
    else if (op === 'mute') r = await wp(['set-mute', '@DEFAULT_AUDIO_SINK@', '1']);
    else if (op === 'unmute') r = await wp(['set-mute', '@DEFAULT_AUDIO_SINK@', '0']);
    else r = await wp(['set-mute', '@DEFAULT_AUDIO_SINK@', 'toggle']);
    if (!r.err) return volume('get');
    // pactl fallback
    if (op === 'set') r = await exec('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${clamp(level)}%`]);
    else if (op === 'up') r = await exec('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '+10%']);
    else if (op === 'down') r = await exec('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '-10%']);
    else if (op === 'mute') r = await exec('pactl', ['set-sink-mute', '@DEFAULT_SINK@', '1']);
    else if (op === 'unmute') r = await exec('pactl', ['set-sink-mute', '@DEFAULT_SINK@', '0']);
    else r = await exec('pactl', ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']);
    if (r.err) throw new Error(r.stderr.trim() || 'Could not change volume (need wpctl or pactl).');
    return { text: `Volume updated (${op.replace('_', ' ')}).` };
  }

  async function brightness(op = 'get', level) {
    if (platform === 'win32') {
      if (fastHands) {
        const args = ['brightness', op, ...(level == null ? [] : [String(clamp(level))])];
        const f = await fastHands(args).catch(() => null);
        if (f?.ok && f.supported === true && typeof f.level === 'number') {
          return { supported: true, level: f.level, text: `Brightness is at ${f.level}%.` };
        }
      }
      if (winWorker) {
        const w = await winWorker.call('brightness', { action: op, ...(level == null ? {} : { level: clamp(level) }) }).catch(() => null);
        if (w?.ok) {
          if (w.supported === false) {
            return { supported: false, text: 'Hardware brightness control is not exposed by this display.' };
          }
          return { supported: true, level: w.level, text: `Brightness is at ${w.level}%.` };
        }
      }
      const env = { ...process.env, JARVIS_BRIGHT_ACTION: op, JARVIS_BRIGHT_LEVEL: level == null ? '' : String(clamp(level)) };
      const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_BRIGHTNESS_SCRIPT], { env });
      if (r.err && !r.stdout.trim()) throw new Error(r.stderr.trim() || 'Could not control brightness.');
      const data = parseJson(r.stdout);
      if (!data || data.supported === false) {
        return { supported: false, text: 'Hardware brightness control is not exposed by this display.' };
      }
      return { supported: true, level: data.level, text: `Brightness is at ${data.level}%.` };
    }
    if (platform === 'darwin') {
      if (op === 'get') {
        const r = await exec('brightness', ['-l']);
        if (r.err) return { supported: false, text: 'Brightness control on macOS requires the brightness CLI tool.' };
        const m = /brightness\s+([\d.]+)/i.exec(r.stdout);
        const lvl = m ? clamp(Number(m[1]) * 100) : null;
        return { supported: lvl != null, level: lvl, text: lvl != null ? `Brightness is at ${lvl}%.` : 'Could not read display brightness.' };
      }
      const cur = await brightness('get');
      if (!cur.supported) return cur;
      const target = op === 'up' ? clamp(cur.level + 10) : op === 'down' ? clamp(cur.level - 10) : clamp(level);
      const r = await exec('brightness', [String((target / 100).toFixed(2))]);
      if (r.err) throw new Error(r.stderr.trim() || 'Could not set brightness.');
      return { supported: true, level: target, text: `Brightness set to ${target}%.` };
    }
    // Linux: brightnessctl
    if (op === 'get') {
      const r = await exec('brightnessctl', ['-m']);
      if (r.err) return { supported: false, text: 'Hardware brightness control is unavailable (brightnessctl missing or unsupported display).' };
      const m = /,(\d+)%,/.exec(r.stdout);
      const lvl = m ? clamp(Number(m[1])) : null;
      return { supported: lvl != null, level: lvl, text: lvl != null ? `Brightness is at ${lvl}%.` : 'Could not parse brightness.' };
    }
    const arg = op === 'up' ? '+10%' : op === 'down' ? '10%-' : `${clamp(level)}%`;
    const r = await exec('brightnessctl', ['set', arg]);
    if (r.err) return { supported: false, text: 'Hardware brightness control is unavailable (brightnessctl missing or unsupported display).' };
    return brightness('get');
  }

  async function wifi(op = 'status') {
    if (platform === 'win32') {
      if (op === 'status') {
        const r = await exec('netsh', ['wlan', 'show', 'interfaces']);
        if (r.err) throw new Error(r.stderr.trim() || 'Could not read Wi-Fi status.');
        const state = /^\s*State\s*:\s*(.+)$/im.exec(r.stdout)?.[1]?.trim() || 'unknown';
        const ssid = /^\s*SSID\s*:\s*(.+)$/im.exec(r.stdout)?.[1]?.trim() || '';
        const text = ssid ? `Wi-Fi is ${state} (SSID: ${ssid}).` : `Wi-Fi is ${state}.`;
        return { state, ssid, text };
      }
      const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_WIFI_SET_SCRIPT], {
        env: { ...process.env, JARVIS_NET_ACTION: op },
      });
      if (r.err) throw new Error(r.stderr.trim() || `Could not turn Wi-Fi ${op}.`);
      return { state: op, text: `Wi-Fi turned ${op}.` };
    }
    if (platform === 'darwin') {
      const args = op === 'status' ? ['-getairportpower', 'Wi-Fi'] : ['-setairportpower', 'Wi-Fi', op];
      const r = await exec('networksetup', args);
      if (r.err) throw new Error(r.stderr.trim() || 'Could not control Wi-Fi.');
      return { state: op === 'status' ? r.stdout.trim() : op, text: op === 'status' ? r.stdout.trim() : `Wi-Fi turned ${op}.` };
    }
    const args = op === 'status' ? ['radio', 'wifi'] : ['radio', 'wifi', op];
    const r = await exec('nmcli', args);
    if (r.err) throw new Error(r.stderr.trim() || 'Could not control Wi-Fi (nmcli unavailable).');
    const state = op === 'status' ? r.stdout.trim() : op;
    return { state, text: `Wi-Fi is ${state}.` };
  }

  async function bluetooth(op = 'status') {
    if (platform === 'win32') {
      if (op === 'status') {
        const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_BT_STATUS_SCRIPT]);
        if (r.err) throw new Error(r.stderr.trim() || 'Could not read Bluetooth status.');
        const data = parseJson(r.stdout);
        if (data && !Array.isArray(data) && (data.state === 'on' || data.state === 'off')) {
          return { state: data.state, text: `Bluetooth is ${data.state}.` };
        }
        const list = Array.isArray(data) ? data : data ? [data] : [];
        if (!list.length) return { state: 'unavailable', text: 'No Bluetooth device detected.' };
        const on = list.some((d) => String(d.Status).toLowerCase() === 'ok');
        return { state: on ? 'on' : 'off', text: `Bluetooth is ${on ? 'on' : 'off'}.` };
      }
      const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_BT_SET_SCRIPT], {
        env: { ...process.env, JARVIS_BT_ACTION: op },
      });
      if (r.err) throw new Error(r.stderr.trim() || `Could not turn Bluetooth ${op}.`);
      return { state: op, text: `Bluetooth turned ${op}.` };
    }
    if (platform === 'darwin') {
      if (op === 'status') {
        let r = await exec('blueutil', ['-p']);
        if (!r.err) {
          const on = r.stdout.trim() === '1';
          return { state: on ? 'on' : 'off', text: `Bluetooth is ${on ? 'on' : 'off'}.` };
        }
        r = await exec('system_profiler', ['SPBluetoothDataType']);
        if (r.err) throw new Error(r.stderr.trim() || 'Could not check Bluetooth status.');
        const m = /State:\s*(\w+)/i.exec(r.stdout);
        const state = m ? m[1].toLowerCase() : 'unknown';
        return { state, text: `Bluetooth is ${state}.` };
      }
      const r = await exec('blueutil', ['-p', op === 'on' ? '1' : '0']);
      if (r.err) throw new Error('Toggling Bluetooth on macOS requires blueutil.');
      return { state: op, text: `Bluetooth turned ${op}.` };
    }
    if (op === 'status') {
      const r = await exec('rfkill', ['list', 'bluetooth']);
      if (r.err) throw new Error(r.stderr.trim() || 'Could not read Bluetooth status.');
      const blocked = /Soft blocked:\s*yes|Hard blocked:\s*yes/i.test(r.stdout);
      return { state: blocked ? 'off' : 'on', text: `Bluetooth is ${blocked ? 'off' : 'on'}.` };
    }
    const r = await exec('bluetoothctl', ['power', op]);
    if (r.err) throw new Error(r.stderr.trim() || `Could not turn Bluetooth ${op}.`);
    return { state: op, text: `Bluetooth turned ${op}.` };
  }

  async function power(op) {
    let r;
    if (platform === 'win32') {
      if (op === 'lock' && fastHands) {
        const f = await fastHands(['lock']).catch(() => null);
        if (f?.ok && f.locked === true) return { text: 'Screen locked.' };
      }
      if (op === 'lock') r = await exec('rundll32.exe', ['user32.dll,LockWorkStation']);
      else if (op === 'sleep') r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"]);
      else if (op === 'restart') r = await exec('shutdown', ['/r', '/t', '5']);
      else if (op === 'shutdown') r = await exec('shutdown', ['/s', '/t', '5']);
    } else if (platform === 'darwin') {
      if (op === 'lock') r = await exec('pmset', ['displaysleepnow']);
      else if (op === 'sleep') r = await exec('pmset', ['sleepnow']);
      else if (op === 'restart') r = await exec('osascript', ['-e', 'tell application "System Events" to restart']);
      else if (op === 'shutdown') r = await exec('osascript', ['-e', 'tell application "System Events" to shut down']);
    } else {
      if (op === 'lock') r = await exec('loginctl', ['lock-session']);
      else if (op === 'sleep') r = await exec('systemctl', ['suspend']);
      else if (op === 'restart') r = await exec('systemctl', ['reboot']);
      else if (op === 'shutdown') r = await exec('systemctl', ['poweroff']);
    }
    if (!r) throw new Error(`Unknown power action "${op}".`);
    if (r.err) throw new Error(r.stderr.trim() || `Could not ${op} this computer.`);
    return { text: op === 'lock' ? 'Screen locked.' : `${op[0].toUpperCase() + op.slice(1)} initiated.` };
  }

  async function startApp(app) {
    const raw = String(app ?? '').trim();
    const key = raw.toLowerCase().replace(/\.(exe|app)$/i, '');
    const entry = APP_LAUNCH_ALIASES[key];
    const target = entry?.[platform] ?? raw;
    const label = entry?.label ?? raw;
    if (openTarget) {
      await openTarget(target);
      return { launched: true, app: label, text: `Started ${label}.` };
    }
    let r;
    if (platform === 'win32') {
      r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'try { Start-Process -FilePath $env:JARVIS_OPEN -ErrorAction Stop } catch { $w = [WildcardPattern]::Escape($env:JARVIS_OPEN); $a = @(Get-StartApps -ErrorAction SilentlyContinue) | Where-Object { $_.Name -eq $env:JARVIS_OPEN -or $_.Name -like ($w + "*") -or $_.Name -like ("*" + $w + "*") } | Select-Object -First 1; if ($a) { Start-Process -FilePath ("shell:AppsFolder\\" + $a.AppID) -ErrorAction Stop } else { [Console]::Error.WriteLine($_.Exception.Message); exit 1 } }'], { env: { ...process.env, JARVIS_OPEN: target } });
    } else if (platform === 'darwin') {
      r = await exec('open', ['-a', target]);
    } else {
      r = await exec('gtk-launch', [target]);
    }
    if (r?.err) throw new Error(r.stderr.trim() || `Could not start ${label}.`);
    return { launched: true, app: label, text: `Started ${label}.` };
  }

  async function closeApp(app, { force = false } = {}) {
    const name = String(app ?? '').trim();
    const aliases = resolveAppProcessNames(name, platform);
    if (platform === 'win32') {
      let data = null;
      if (fastHands) {
        const f = await fastHands(['close-app', JSON.stringify({ app: name, aliases, force: !!force })]).catch(() => null);
        if (f?.ok && typeof f.found === 'boolean' && typeof f.closed === 'number') data = f;
      }
      if (!data && winWorker) {
        const w = await winWorker.call('close_app', { app: name, aliases, force: !!force }).catch(() => null);
        if (w?.ok) data = w;
      }
      if (!data) {
        const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_CLOSE_APP_SCRIPT], {
          env: { ...process.env, JARVIS_APP: name, JARVIS_APP_ALIASES: aliases.join(','), JARVIS_APP_FORCE: force ? '1' : '0' },
        });
        if (r.err) throw new Error(r.stderr.trim() || `Could not close ${name}.`);
        data = parseJson(r.stdout) ?? { found: false, closed: 0 };
      }
      if (!data.found) return { found: false, closed: 0, text: `${name} doesn't appear to be running.` };
      return { found: true, closed: data.closed, text: force ? `Force-quit ${data.closed} process(es) of ${name}.` : `Asked ${data.closed} window(s) of ${name} to close.` };
    }
    if (platform === 'darwin') {
      const target = aliases[0] ?? name;
      if (force) {
        const r = await exec('killall', ['-9', target]);
        if (r.err) return { found: false, closed: 0, text: `${name} doesn't appear to be running.` };
        return { found: true, closed: 1, text: `Force-quit ${name}.` };
      }
      const r = await exec('osascript', ['-e', 'tell application (system attribute "JARVIS_APP") to quit'], {
        env: { ...process.env, JARVIS_APP: target },
      });
      if (r.err) throw new Error(r.stderr.trim() || `Could not quit ${name}.`);
      return { found: true, closed: 1, text: `Asked ${name} to quit.` };
    }
    if (force) {
      const r = await exec('pkill', ['-KILL', '-x', aliases[0] ?? name]);
      if (r.err) return { found: false, closed: 0, text: `${name} doesn't appear to be running.` };
      return { found: true, closed: 1, text: `Force-quit ${name}.` };
    }
    let r = await exec('wmctrl', ['-c', name]);
    if (!r.err) return { found: true, closed: 1, text: `Asked ${name} to close.` };
    r = await exec('pkill', ['-TERM', '-x', aliases[0] ?? name]);
    if (r.err) return { found: false, closed: 0, text: `${name} doesn't appear to be running.` };
    return { found: true, closed: 1, text: `Sent close signal to ${name}.` };
  }

  return { systemInfo, diskInfo, networkInfo, topProcesses, battery, volume, brightness, wifi, bluetooth, power, startApp, closeApp };
}

/** Ref-counted, non-blocking audio session ducker for Windows so other media dims while Jarvis speaks. */
export function createAudioDucker({
  enabled = () => false,
  exec = run,
  platform = process.platform,
  duckLevel = 0.25,
  ownPid = process.pid,
  appPid = 0,
  winWorker = null,
  fastHands = null,
} = {}) {
  let depth = 0;
  let saved = null;
  let queue = Promise.resolve();

  const skipPids = () => [ownPid, appPid].filter((n) => Number.isInteger(n) && n > 0);

  const enqueueRestore = () => {
    const p = queue.then(async () => {
      if (depth > 0 || !saved || !Object.keys(saved).length) return;
      const snapshot = saved;
      saved = null;
      if (fastHands) {
        const f = await fastHands(['restore', JSON.stringify({ saved: snapshot })]).catch(() => null);
        if (f?.ok && f.data === 'ok') return;
      }
      if (winWorker) {
        const w = await winWorker.call('restore', { saved: snapshot }).catch(() => null);
        if (w?.ok) return;
      }
      await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_DUCK_SCRIPT], {
        env: { ...process.env, JARVIS_DUCK_MODE: 'restore', JARVIS_DUCK_SAVED: JSON.stringify(snapshot) },
      });
    }).catch(() => {});
    queue = p;
    return p;
  };

  function duck() {
    if (!enabled() || platform !== 'win32') return false;
    depth++;
    if (depth > 1) return true;
    const p = queue.then(async () => {
      if (depth === 0) return;
      let parsed = null;
      if (fastHands) {
        const f = await fastHands(['duck', JSON.stringify({ skipPids: skipPids(), appPid: appPid || 0, level: duckLevel })]).catch(() => null);
        if (f?.ok && f.data && typeof f.data === 'object' && !Array.isArray(f.data)) parsed = f.data;
      }
      if (!parsed && winWorker) {
        const w = await winWorker.call('duck', { skipPids: skipPids(), appPid: appPid || 0, level: duckLevel }).catch(() => null);
        if (w?.ok) parsed = w.data;
      }
      if (!parsed) {
        const r = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_DUCK_SCRIPT], {
          env: {
            ...process.env,
            JARVIS_DUCK_MODE: 'duck',
            JARVIS_SKIP_PIDS: skipPids().join(','),
            JARVIS_APP_PID: String(appPid || 0),
            JARVIS_DUCK_LEVEL: String(duckLevel),
          },
        });
        parsed = r && !r.err ? parseJson(r.stdout) : null;
      }
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length) {
        saved = { ...parsed, ...(saved || {}) };
      }
    }).catch(() => {});
    queue = p;
    return true;
  }

  function restore() {
    if (depth === 0) {
      if (saved) enqueueRestore();
      return false;
    }
    depth = Math.max(0, depth - 1);
    if (depth === 0) enqueueRestore();
    return true;
  }

  return {
    duck,
    restore,
    active: () => depth > 0,
    dispose() { depth = 0; return enqueueRestore(); },
  };
}

export function createSystemTools({
  controller = createSystemController(),
  ask,
  isYes,
  allowActions = () => false,
  skipAllow = () => false,
  userName = 'the user',
  onQuit = null,
} = {}) {
  return [{
    name: 'system_control',
    description: 'Start or quit applications, quit Jarvis, check battery, system info, disk space, network addresses, or top processes, control volume and screen brightness, check or toggle Wi-Fi and Bluetooth, or lock/sleep/restart/shutdown.',
    parameters: z.object({
      action: z.enum([
        'battery', 'system_info', 'disk_info', 'network_info', 'top_processes',
        'volume_get', 'volume_up', 'volume_down', 'volume_set', 'volume_mute', 'volume_unmute', 'volume_toggle_mute',
        'brightness_get', 'brightness_up', 'brightness_down', 'brightness_set',
        'wifi_status', 'wifi_on', 'wifi_off',
        'bluetooth_status', 'bluetooth_on', 'bluetooth_off',
        'lock', 'sleep', 'restart', 'shutdown',
        'start_app', 'close_app', 'quit_app', 'quit_jarvis',
      ]),
      level: z.number().int().min(0).max(100).optional(),
      app: z.string().optional(),
      force: z.boolean().optional(),
    }),
    execute: async ({ action, level, app, force }, ctx) => {
      const v = checkSystemAction({ action, level, app, force });
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
      if (v.level === ASK) {
        if (!allowActions()) {
          throw new Error(`Allow actions is off, so I can't run ${action}. Ask ${userName} to turn on Allow actions in Settings.`);
        }
        if (v.always || !skipAllow()) {
          const ans = await ask({ placeholder: v.reason, choices: ['Allow', "Don't allow"] }, ctx?.signal);
          if (!isYes(ans)) throw new Error(`${userName} said no, so I didn't run ${action}.`);
        }
      }
      if (action === 'battery') return (await controller.battery()).text;
      if (action === 'system_info') return (await controller.systemInfo()).text;
      if (action === 'disk_info') return (await controller.diskInfo()).text;
      if (action === 'network_info') return (await controller.networkInfo()).text;
      if (action === 'top_processes') return (await controller.topProcesses()).text;
      if (action.startsWith('volume_')) return (await controller.volume(action.slice('volume_'.length), level)).text;
      if (action.startsWith('brightness_')) return (await controller.brightness(action.slice('brightness_'.length), level)).text;
      if (action.startsWith('wifi_')) return (await controller.wifi(action.slice('wifi_'.length))).text;
      if (action.startsWith('bluetooth_')) return (await controller.bluetooth(action.slice('bluetooth_'.length))).text;
      if (action === 'start_app') return (await controller.startApp(app)).text;
      if (action === 'close_app' || action === 'quit_app') return (await controller.closeApp(app, { force: !!force })).text;
      if (action === 'quit_jarvis') {
        await onQuit?.();
        return 'Quitting Jarvis now.';
      }
      return (await controller.power(action)).text;
    },
  }];
}
