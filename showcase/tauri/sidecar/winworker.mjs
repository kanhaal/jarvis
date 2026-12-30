// Persistent warm Windows PowerShell worker: compiles Core Audio / Media / Duck COM interop ONCE per app lifetime
// and caches Get-StartApps, turning 1.2–2.2 s cold PowerShell + Add-Type spawns into ~5–20 ms JSON-lines calls.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Startup script sent once to the persistent stdin. Uses the same COM vtables verified in test/system.test.mjs.
const WIN_WORKER_INIT = [
  "$ErrorActionPreference = 'Stop'",
  '$ProgressPreference = "SilentlyContinue"',
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Collections.Generic;',
  'using System.Diagnostics;',
  'using System.IO;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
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
  'interface IMMDevice { int Activate(ref Guid id, int clsCtx, IntPtr actParams, out IntPtr iface); }',
  '[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
  'interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }',
  '[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}',
  'public class JarvisVol {',
  '  static IAudioEndpointVolume GetVol() {',
  '    var e = (IMMDeviceEnumerator)new MMDeviceEnumerator();',
  '    IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));',
  '    var iid = typeof(IAudioEndpointVolume).GUID; IntPtr ptr;',
  '    Marshal.ThrowExceptionForHR(d.Activate(ref iid, 23, IntPtr.Zero, out ptr));',
  '    try { return (IAudioEndpointVolume)Marshal.GetObjectForIUnknown(ptr); } finally { Marshal.Release(ptr); }',
  '  }',
  '  public static float Get() { float l; Marshal.ThrowExceptionForHR(GetVol().GetMasterVolumeLevelScalar(out l)); return l; }',
  '  public static void Set(float l) { var g = Guid.Empty; Marshal.ThrowExceptionForHR(GetVol().SetMasterVolumeLevelScalar(l, ref g)); }',
  '  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(GetVol().GetMute(out m)); return m; }',
  '  public static void SetMute(bool m) { var g = Guid.Empty; Marshal.ThrowExceptionForHR(GetVol().SetMute(m, ref g)); }',
  '}',
  'public class JarvisDuck {',
  '  static IAudioSessionEnumerator GetEnum() {',
  '    var e = (IMMDeviceEnumerator)new MMDeviceEnumerator();',
  '    IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d)); if (d == null) return null;',
  '    var iid = typeof(IAudioSessionManager2).GUID; IntPtr ptr;',
  '    Marshal.ThrowExceptionForHR(d.Activate(ref iid, 23, IntPtr.Zero, out ptr));',
  '    IAudioSessionManager2 m; try { m = (IAudioSessionManager2)Marshal.GetObjectForIUnknown(ptr); } finally { Marshal.Release(ptr); }',
  '    if (m == null) return null;',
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
  'public class JarvisMedia {',
  '  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);',
  '  public static void Tap(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }',
  '}',
  'public class JarvisBright {',
  '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PHYSICAL_MONITOR { public IntPtr hPhysicalMonitor; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szPhysicalMonitorDescription; }',
  '  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }',
  '  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint dwFlags);',
  '  [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, out uint pdwNumberOfPhysicalMonitors);',
  '  [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, uint dwPhysicalMonitorArraySize, [Out] PHYSICAL_MONITOR[] pPhysicalMonitorArray);',
  '  [DllImport("dxva2.dll", SetLastError = true)] static extern bool GetMonitorBrightness(IntPtr hMonitor, out uint pdwMinimumBrightness, out uint pdwCurrentBrightness, out uint pdwMaximumBrightness);',
  '  [DllImport("dxva2.dll", SetLastError = true)] static extern bool SetMonitorBrightness(IntPtr hMonitor, uint dwNewBrightness);',
  '  [DllImport("dxva2.dll", SetLastError = true)] static extern bool DestroyPhysicalMonitors(uint dwPhysicalMonitorArraySize, [In] PHYSICAL_MONITOR[] pPhysicalMonitorArray);',
  '  static int Run(bool set, uint target) {',
  '    IntPtr hm = MonitorFromPoint(new POINT { X = 0, Y = 0 }, 1);',
  '    uint count = 0; if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hm, out count) || count == 0) return -1;',
  '    var arr = new PHYSICAL_MONITOR[count];',
  '    if (!GetPhysicalMonitorsFromHMONITOR(hm, count, arr)) return -1;',
  '    try {',
  '      uint min = 0, cur = 0, max = 100;',
  '      if (!GetMonitorBrightness(arr[0].hPhysicalMonitor, out min, out cur, out max) || max <= min) return -1;',
  '      if (!set) return (int)Math.Round((cur - min) * 100.0 / (max - min));',
  '      uint val = min + (uint)Math.Round(Math.Max(0, Math.Min(100, (int)target)) * (max - min) / 100.0);',
  '      return SetMonitorBrightness(arr[0].hPhysicalMonitor, val) ? (int)Math.Max(0, Math.Min(100, (int)target)) : -1;',
  '    } finally { DestroyPhysicalMonitors(count, arr); }',
  '  }',
  '  public static int Get() { return Run(false, 0); }',
  '  public static int Set(uint level) { return Run(true, level); }',
  '}',
  'public class JarvisWin {',
  '  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
  '  [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint dwProcessId);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);',
  '  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
  '  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);',
  '  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int nIndex);',
  '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);',
  '  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();',
  '  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);',
  '  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);',
  '  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern uint AssocQueryStringW(uint flags, uint str, string pszAssoc, string pszExtra, StringBuilder pszOut, ref uint pcchOut);',
  '  static readonly HashSet<string> SkipProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "jarvis", "jarvis-voice", "jarvis-hands", "TextInputHost", "SearchHost", "StartMenuExperienceHost", "ShellExperienceHost" };',
  '  static readonly HashSet<string> SkipClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "NotifyIconOverflowWindow", "Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow" };',
  '  public static void Allow() { try { AllowSetForegroundWindow(0xFFFFFFFFu); } catch {} }',
  '  public static string GetAssocExe(string assoc) {',
  '    if (string.IsNullOrEmpty(assoc)) return "";',
  '    try {',
  '      uint len = 512; var sb = new StringBuilder((int)len);',
  '      if (AssocQueryStringW(0, 2, assoc, null, sb, ref len) == 0 && sb.Length > 0) {',
  '        return Path.GetFileNameWithoutExtension(sb.ToString());',
  '      }',
  '    } catch {}',
  '    return "";',
  '  }',
  '  static string ProcOf(IntPtr h) {',
  '    uint pid = 0; GetWindowThreadProcessId(h, out pid);',
  '    if (pid == 0) return "";',
  '    try { using (var p = Process.GetProcessById((int)pid)) { return p.ProcessName; } } catch { return ""; }',
  '  }',
  '  static string TitleOf(IntPtr h) {',
  '    var sb = new StringBuilder(512); int n = GetWindowTextW(h, sb, sb.Capacity);',
  '    return n > 0 ? sb.ToString(0, n) : "";',
  '  }',
  '  static string ClassOf(IntPtr h) {',
  '    var sb = new StringBuilder(128); int n = GetClassNameW(h, sb, sb.Capacity);',
  '    return n > 0 ? sb.ToString(0, n) : "";',
  '  }',
  '  static bool IsAppWindow(IntPtr h) {',
  '    if (!IsWindowVisible(h)) return false;',
  '    if ((GetWindowLong(h, -20) & 0x80) != 0) return false;',
  '    string cls = ClassOf(h); if (SkipClasses.Contains(cls)) return false;',
  '    string title = TitleOf(h); if (string.IsNullOrEmpty(title)) return false;',
  '    string proc = ProcOf(h); if (string.IsNullOrEmpty(proc) || SkipProcs.Contains(proc)) return false;',
  '    return true;',
  '  }',
  '  public static long[] Snapshot() {',
  '    var list = new List<long>();',
  '    EnumWindows((h, l) => { if (IsAppWindow(h)) list.Add(h.ToInt64()); return true; }, IntPtr.Zero);',
  '    return list.ToArray();',
  '  }',
  '  public static bool ForceFront(IntPtr h) {',
  '    if (h == IntPtr.Zero) return false;',
  '    Allow();',
  '    if (IsIconic(h)) ShowWindow(h, 9);',
  '    IntPtr fg = GetForegroundWindow();',
  '    uint fgPid = 0; uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;',
  '    uint tgtPid = 0; uint tgtTid = GetWindowThreadProcessId(h, out tgtPid);',
  '    uint me = GetCurrentThreadId();',
  '    bool a1 = fgTid != 0 && fgTid != me && AttachThreadInput(me, fgTid, true);',
  '    bool a2 = tgtTid != 0 && tgtTid != me && tgtTid != fgTid && AttachThreadInput(me, tgtTid, true);',
  '    try {',
  '      SetForegroundWindow(h);',
  '      BringWindowToTop(h);',
  '    } finally {',
  '      if (a2) AttachThreadInput(me, tgtTid, false);',
  '      if (a1) AttachThreadInput(me, fgTid, false);',
  '    }',
  '    if (GetForegroundWindow() != h) {',
  '      SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0043);',
  '      SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x0043);',
  '      JarvisMedia.Tap(0x12);',
  '      SetForegroundWindow(h);',
  '      BringWindowToTop(h);',
  '    }',
  '    return GetForegroundWindow() == h;',
  '  }',
  '  public static IntPtr FindMatch(string[] procs, string titleSub, long[] beforeHwnds) {',
  '    var want = new HashSet<string>(StringComparer.OrdinalIgnoreCase);',
  '    if (procs != null) { foreach (var p in procs) { if (!string.IsNullOrWhiteSpace(p)) want.Add(p.Trim()); } }',
  '    var prev = new HashSet<long>(beforeHwnds ?? new long[0]);',
  '    string tSub = (titleSub ?? "").Trim();',
  '    IntPtr newExact = IntPtr.Zero, newAny = IntPtr.Zero, titleHit = IntPtr.Zero, procHit = IntPtr.Zero, softHit = IntPtr.Zero;',
  '    EnumWindows((h, l) => {',
  '      if (!IsAppWindow(h)) return true;',
  '      long id = h.ToInt64();',
  '      string proc = ProcOf(h);',
  '      string title = TitleOf(h);',
  '      bool isNew = prev.Count > 0 && !prev.Contains(id);',
  '      bool procMatch = want.Contains(proc);',
  '      if (!procMatch && want.Count > 0) {',
  '        foreach (var w in want) {',
  '          if (proc.IndexOf(w, StringComparison.OrdinalIgnoreCase) >= 0 || title.IndexOf(w, StringComparison.OrdinalIgnoreCase) >= 0) { procMatch = true; break; }',
  '        }',
  '      }',
  '      bool titleMatch = !string.IsNullOrEmpty(tSub) && title.IndexOf(tSub, StringComparison.OrdinalIgnoreCase) >= 0;',
  '      if (isNew && (procMatch || titleMatch) && newExact == IntPtr.Zero) newExact = h;',
  '      if (isNew && newAny == IntPtr.Zero) newAny = h;',
  '      if (titleMatch && titleHit == IntPtr.Zero) titleHit = h;',
  '      if (want.Contains(proc) && procHit == IntPtr.Zero) procHit = h;',
  '      if (procMatch && softHit == IntPtr.Zero) softHit = h;',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    if (newExact != IntPtr.Zero) return newExact;',
  '    if (titleHit != IntPtr.Zero) return titleHit;',
  '    if (newAny != IntPtr.Zero && want.Count == 0 && string.IsNullOrEmpty(tSub)) return newAny;',
  '    if (procHit != IntPtr.Zero) return procHit;',
  '    if (newAny != IntPtr.Zero) return newAny;',
  '    return softHit;',
  '  }',
  '  public static bool WindowOp(IntPtr h, string action) {',
  '    if (h == IntPtr.Zero) return false;',
  '    if (action == "minimize") return ShowWindow(h, 6);',
  '    if (action == "maximize") { ForceFront(h); return ShowWindow(h, 3); }',
  '    if (action == "restore") { ShowWindow(h, 9); return ForceFront(h); }',
  '    return ForceFront(h);',
  '  }',
  '  public static string[] InfoOf(IntPtr h) {',
  '    if (h == IntPtr.Zero) return new string[] { "", "" };',
  '    return new string[] { ProcOf(h), TitleOf(h) };',
  '  }',
  '}',
  '"@',
  '$script:startApps = $null',
  '$script:startAppsAt = 0',
  '$script:brightMethodObj = $null',
  '$script:brightLast = $null',
  '$script:brightAt = 0',
  '$script:wvPids = @()',
  '$script:wvPidsAt = 0',
  'function JarvisEmit($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6)); [Console]::Out.Flush() }',
  'while (($line = [Console]::In.ReadLine()) -ne $null) {',
  '  if ([string]::IsNullOrWhiteSpace($line)) { continue }',
  '  $id = 0',
  '  try {',
  '    $req = $line | ConvertFrom-Json',
  '    $id = [int]$req.id',
  '    $op = [string]$req.op',
  '    if ($op -eq "ping") {',
  '      JarvisEmit @{ id = $id; ok = $true }',
  '    } elseif ($op -eq "warm_apps") {',
  '      $script:startApps = @(Get-StartApps -ErrorAction SilentlyContinue)',
  '      $script:startAppsAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
  '      JarvisEmit @{ id = $id; ok = $true; count = $script:startApps.Count }',
  '    } elseif ($op -eq "list_start_apps") {',
  '      $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
  '      if ($null -eq $script:startApps -or ($now - $script:startAppsAt) -gt 300000) {',
  '        $script:startApps = @(Get-StartApps -ErrorAction SilentlyContinue)',
  '        $script:startAppsAt = $now',
  '      }',
  '      $names = @($script:startApps | ForEach-Object { [string]$_.Name } | Where-Object { $_ } | Select-Object -Unique)',
  '      JarvisEmit @{ id = $id; ok = $true; apps = $names }',
  '    } elseif ($op -eq "focus_window") {',
  '      $t = [string]$req.target',
  '      $act = if ($req.action) { [string]$req.action } else { "focus" }',
  '      $procs = @()',
  '      if ($req.aliases) { foreach ($al in $req.aliases) { $s = ([string]$al).Trim() -replace "\\.(exe|app)$", ""; if ($s) { $procs += $s } } }',
  '      if ($t -and $t -ne "front") { $b = $t.Trim() -replace "\\.(exe|app)$", ""; if ($b -and ($procs -notcontains $b)) { $procs += $b } }',
  '      $hwnd = if ($t -eq "front" -or -not $t) { [JarvisWin]::GetForegroundWindow() } else { [JarvisWin]::FindMatch([string[]]$procs, $t, [long[]]@()) }',
  '      if ($hwnd -eq [IntPtr]::Zero) {',
  '        JarvisEmit @{ id = $id; ok = $true; found = $false }',
  '      } else {',
  '        $okAct = [JarvisWin]::WindowOp($hwnd, $act)',
  '        $info = [JarvisWin]::InfoOf($hwnd)',
  '        JarvisEmit @{ id = $id; ok = $true; found = $true; focused = [bool]$okAct; app = $info[0]; process = $info[0]; title = $info[1] }',
  '      }',
  '    } elseif ($op -eq "vol") {',
  '      $a = [string]$req.action',
  '      $cur = [int][Math]::Round([JarvisVol]::Get() * 100)',
  '      $muted = [bool][JarvisVol]::GetMute()',
  '      if ($a -eq "up") { $cur = [Math]::Min(100, $cur + 10); [JarvisVol]::Set($cur / 100.0) }',
  '      elseif ($a -eq "down") { $cur = [Math]::Max(0, $cur - 10); [JarvisVol]::Set($cur / 100.0) }',
  '      elseif ($a -eq "set") { $cur = [Math]::Max(0, [Math]::Min(100, [int]$req.level)); [JarvisVol]::Set($cur / 100.0) }',
  '      elseif ($a -eq "mute") { [JarvisVol]::SetMute($true); $muted = $true }',
  '      elseif ($a -eq "unmute") { [JarvisVol]::SetMute($false); $muted = $false }',
  '      elseif ($a -eq "toggle_mute") { $muted = -not $muted; [JarvisVol]::SetMute($muted) }',
  '      JarvisEmit @{ id = $id; ok = $true; level = [int][Math]::Round([JarvisVol]::Get() * 100); muted = [bool][JarvisVol]::GetMute() }',
  '    } elseif ($op -eq "brightness") {',
  '      $a = [string]$req.action',
  '      $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
  '      $b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1',
  '      if ($b) {',
  '        $cur = if ($a -ne "get" -and $null -ne $script:brightLast -and ($now - $script:brightAt) -lt 3000) { [int]$script:brightLast } else { [int]$b.CurrentBrightness }',
  '        if ($a -eq "get") { $script:brightLast = [int]$b.CurrentBrightness; $script:brightAt = $now; JarvisEmit @{ id = $id; ok = $true; supported = $true; level = [int]$b.CurrentBrightness } }',
  '        else {',
  '          $target = if ($a -eq "up") { [Math]::Min(100, $cur + 10) } elseif ($a -eq "down") { [Math]::Max(0, $cur - 10) } else { [Math]::Max(0, [Math]::Min(100, [int]$req.level)) }',
  '          if (-not $script:brightMethodObj) { $script:brightMethodObj = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1 }',
  '          try {',
  '            Invoke-CimMethod -InputObject $script:brightMethodObj -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$target } | Out-Null',
  '          } catch {',
  '            $script:brightMethodObj = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1',
  '            Invoke-CimMethod -InputObject $script:brightMethodObj -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$target } | Out-Null',
  '          }',
  '          $script:brightLast = $target; $script:brightAt = $now',
  '          JarvisEmit @{ id = $id; ok = $true; supported = $true; level = $target }',
  '        }',
  '      } else {',
  '        $dcur = [JarvisBright]::Get()',
  '        if ($dcur -lt 0) { JarvisEmit @{ id = $id; ok = $true; supported = $false } }',
  '        elseif ($a -eq "get") { $script:brightLast = $dcur; $script:brightAt = $now; JarvisEmit @{ id = $id; ok = $true; supported = $true; level = $dcur } }',
  '        else {',
  '          $base = if ($null -ne $script:brightLast -and ($now - $script:brightAt) -lt 3000) { [int]$script:brightLast } else { $dcur }',
  '          $target = if ($a -eq "up") { [Math]::Min(100, $base + 10) } elseif ($a -eq "down") { [Math]::Max(0, $base - 10) } else { [Math]::Max(0, [Math]::Min(100, [int]$req.level)) }',
  '          $setRes = [JarvisBright]::Set([uint32]$target)',
  '          if ($setRes -lt 0) { JarvisEmit @{ id = $id; ok = $true; supported = $false } }',
  '          else { $script:brightLast = $setRes; $script:brightAt = $now; JarvisEmit @{ id = $id; ok = $true; supported = $true; level = $setRes } }',
  '        }',
  '      }',
  '    } elseif ($op -eq "battery") {',
  '      $bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object EstimatedChargeRemaining,BatteryStatus,EstimatedRunTime',
  '      JarvisEmit @{ id = $id; ok = $true; data = $bat }',
  '    } elseif ($op -eq "media_vk") {',
  '      [JarvisMedia]::Tap([byte][int]$req.vk)',
  '      JarvisEmit @{ id = $id; ok = $true }',
  '    } elseif ($op -eq "open") {',
  '      $t = [string]$req.target',
  '      $app = [string]$req.app',
  '      $aliases = @()',
  '      if ($req.aliases) { foreach ($al in $req.aliases) { $s = ([string]$al).Trim() -replace "\\.(exe|app)$", ""; if ($s) { $aliases += $s } } }',
  '      [JarvisWin]::Allow()',
  '      $beforeFg = [JarvisWin]::GetForegroundWindow()',
  '      $beforeHwnds = [JarvisWin]::Snapshot()',
  '      $isUrl = $t -match "^[a-z][a-z0-9+.-]*://|^mailto:"',
  '      $isDir = (-not $isUrl) -and (Test-Path -LiteralPath $t -PathType Container -ErrorAction SilentlyContinue)',
  '      $isFile = (-not $isUrl) -and (-not $isDir) -and (Test-Path -LiteralPath $t -PathType Leaf -ErrorAction SilentlyContinue)',
  '      $isPlainApp = (-not $app) -and (-not $isUrl) -and (-not $isDir) -and (-not $isFile) -and ($t -notmatch \'[\\\\/:]\')',
  '      $wantProcs = @()',
  '      $titleHint = ""',
  '      if ($app) { $wantProcs += ($app -replace "\\.(exe|app)$", "") }',
  '      elseif ($isUrl) { $ae = [JarvisWin]::GetAssocExe("https"); if ($ae) { $wantProcs += $ae } }',
  '      elseif ($isDir) { $wantProcs += "explorer"; $titleHint = [System.IO.Path]::GetFileName($t.TrimEnd([char[]]@([char]92, [char]47))) }',
  '      elseif ($isFile) {',
  '        $ext = [System.IO.Path]::GetExtension($t)',
  '        $ae = if ($ext) { [JarvisWin]::GetAssocExe($ext) } else { "" }',
  '        if ($ae) { $wantProcs += $ae }',
  '        $titleHint = [System.IO.Path]::GetFileNameWithoutExtension($t)',
  '      } else {',
  '        $b = $t.Trim() -replace "\\.(exe|app)$", ""',
  '        if ($b) { $wantProcs += $b }',
  '      }',
  '      foreach ($al in $aliases) { if ($wantProcs -notcontains $al) { $wantProcs += $al } }',
  '      $alreadyFocused = $false',
  '      if ($isPlainApp -and ($req.preferFocus -ne $false) -and ($t.ToLower() -ne "explorer")) {',
  '        $existing = [JarvisWin]::FindMatch([string[]]$wantProcs, $t, [long[]]@())',
  '        if ($existing -ne [IntPtr]::Zero) {',
  '          [void][JarvisWin]::ForceFront($existing)',
  '          $alreadyFocused = $true',
  '        }',
  '      }',
  '      if ($alreadyFocused) {',
  '        JarvisEmit @{ id = $id; ok = $true; focused = $true; reused = $true }',
  '      } else {',
  '        $launched = $false',
  '        $errMsg = ""',
  '        try {',
  '          if ($app) { Start-Process -FilePath $app -ArgumentList (\'"\' + $t + \'"\') -ErrorAction Stop; $launched = $true }',
  '          else { Start-Process -FilePath $t -ErrorAction Stop; $launched = $true }',
  '        } catch {',
  '          $errMsg = $_.Exception.Message',
  '          if ($isPlainApp) {',
  '            $exeKey = if ($t.ToLower().EndsWith(".exe")) { $t } else { $t + ".exe" }',
  '            foreach ($rp in @("HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + $exeKey, "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + $exeKey)) {',
  '              try {',
  '                $ap = (Get-ItemProperty -LiteralPath $rp -ErrorAction Stop)."(default)"',
  '                if ($ap -and (Test-Path -LiteralPath $ap)) { Start-Process -FilePath $ap -ErrorAction Stop; $launched = $true; break }',
  '              } catch {}',
  '            }',
  '          }',
  '          if (-not $launched -and $isPlainApp) {',
  '            $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
  '            if ($null -eq $script:startApps -or ($now - $script:startAppsAt) -gt 300000) {',
  '              $script:startApps = @(Get-StartApps -ErrorAction SilentlyContinue)',
  '              $script:startAppsAt = $now',
  '            }',
  '            $w = [WildcardPattern]::Escape($t)',
  '            $found = $script:startApps | Where-Object { $_.Name -eq $t } | Select-Object -First 1',
  '            if (-not $found) { $found = $script:startApps | Where-Object { $_.Name -like ($w + "*") } | Select-Object -First 1 }',
  '            if (-not $found) { $found = $script:startApps | Where-Object { $_.Name -like ("*" + $w + "*") } | Select-Object -First 1 }',
  '            if ($found) { Start-Process -FilePath ("shell:AppsFolder\\" + $found.AppID) -ErrorAction Stop; $launched = $true }',
  '          }',
  '        }',
  '        if (-not $launched) {',
  '          JarvisEmit @{ id = $id; ok = $false; error = ("Unable to find application: " + $errMsg) }',
  '        } else {',
  '          $didFocus = $false',
  '          for ($i = 0; $i -lt 16; $i++) {',
  '            Start-Sleep -Milliseconds 50',
  '            $curFg = [JarvisWin]::GetForegroundWindow()',
  '            if ($curFg -ne [IntPtr]::Zero -and $curFg -ne $beforeFg) {',
  '              $info = [JarvisWin]::InfoOf($curFg)',
  '              if ($info[0] -and $info[0] -notmatch "^jarvis") { $didFocus = $true; break }',
  '            }',
  '            $hit = [JarvisWin]::FindMatch([string[]]$wantProcs, $titleHint, $beforeHwnds)',
  '            if ($hit -ne [IntPtr]::Zero -and ($hit -ne $beforeFg -or $i -ge 2)) {',
  '              if ([JarvisWin]::ForceFront($hit)) { $didFocus = $true; break }',
  '            }',
  '          }',
  '          JarvisEmit @{ id = $id; ok = $true; focused = $didFocus }',
  '        }',
  '      }',
  '    } elseif ($op -eq "copy") {',
  '      Set-Clipboard -Value ([string]$req.text)',
  '      JarvisEmit @{ id = $id; ok = $true }',
  '    } elseif ($op -eq "get_clipboard") {',
  '      $t = Get-Clipboard -Raw -ErrorAction SilentlyContinue',
  '      if ($null -eq $t) { $t = "" }',
  '      JarvisEmit @{ id = $id; ok = $true; text = [string]$t }',
  '    } elseif ($op -eq "close_app") {',
  '      $target = [string]$req.app',
  '      $aliases = @()',
  '      if ($req.aliases) { foreach ($al in $req.aliases) { $s = ([string]$al).Trim().ToLower() -replace "\\.(exe|app)$", ""; if ($s) { $aliases += $s } } }',
  '      $base = $target.ToLower() -replace "\\.(exe|app)$", ""',
  '      if ($base -and ($aliases -notcontains $base)) { $aliases += $base }',
  '      $force = [bool]$req.force',
  '      $escTarget = if ($target) { [System.Management.Automation.WildcardPattern]::Escape($target) } else { "" }',
  '      $procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { ($aliases -contains $_.ProcessName.ToLower()) -or ($escTarget -and $_.MainWindowTitle -and $_.MainWindowTitle -like ("*" + $escTarget + "*")) })',
  '      if ($procs.Count -eq 0) { JarvisEmit @{ id = $id; ok = $true; found = $false; closed = 0; count = 0 } }',
  '      else {',
  '        $closed = 0',
  '        foreach ($p in $procs) {',
  '          if ($force) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; $closed++ } catch {} }',
  '          elseif ($p.CloseMainWindow()) { $closed++ }',
  '        }',
  '        JarvisEmit @{ id = $id; ok = $true; found = $true; closed = $closed; count = $procs.Count; force = $force }',
  '      }',
  '    } elseif ($op -eq "duck") {',
  '      $skipSet = New-Object "System.Collections.Generic.HashSet[uint32]"',
  '      foreach ($p in @($req.skipPids)) { if ($p -ne $null -and [string]$p -match "^\\d+$") { [void]$skipSet.Add([uint32]$p) } }',
  '      $appPid = [uint32]0; if ($req.appPid -ne $null -and [string]$req.appPid -match "^\\d+$") { $appPid = [uint32]$req.appPid }',
  '      if ($appPid -gt 0) {',
  '        [void]$skipSet.Add($appPid)',
  '        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()',
  '        if (($now - $script:wvPidsAt) -gt 60000 -or $script:wvPids.Count -eq 0) {',
  '          $list = @()',
  '          try {',
  '            $children = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $appPid) -ErrorAction SilentlyContinue)',
  '            foreach ($c in $children) {',
  '              if ($c.Name -match "msedgewebview2") {',
  '                $list += [uint32]$c.ProcessId',
  '                $sub = @(Get-CimInstance Win32_Process -Filter ("ParentProcessId=" + $c.ProcessId) -ErrorAction SilentlyContinue)',
  '                foreach ($sc in $sub) { $list += [uint32]$sc.ProcessId }',
  '              }',
  '            }',
  '          } catch {}',
  '          $script:wvPids = $list',
  '          $script:wvPidsAt = $now',
  '        }',
  '        foreach ($wp in $script:wvPids) { [void]$skipSet.Add([uint32]$wp) }',
  '      }',
  '      $skipArr = [uint32[]]::new($skipSet.Count); $skipSet.CopyTo($skipArr)',
  '      $map = [JarvisDuck]::Duck($skipArr, [float]$req.level)',
  '      $out = @{}; foreach ($k in $map.Keys) { $out[[string]$k] = $map[$k] }',
  '      JarvisEmit @{ id = $id; ok = $true; data = $out }',
  '    } elseif ($op -eq "restore") {',
  '      $dict = New-Object "System.Collections.Generic.Dictionary[uint32,float]"',
  '      if ($req.saved) {',
  '        foreach ($p in $req.saved.PSObject.Properties) { $dict[[uint32]$p.Name] = [float]$p.Value }',
  '      }',
  '      [JarvisDuck]::Restore($dict)',
  '      JarvisEmit @{ id = $id; ok = $true; data = "ok" }',
  '    } else {',
  '      JarvisEmit @{ id = $id; ok = $false; error = ("unknown op: " + $op) }',
  '    }',
  '  } catch {',
  '    JarvisEmit @{ id = $id; ok = $false; error = $_.Exception.Message }',
  '  }',
  '}',
  '',
].join('\n');

export function createWinWorker({
  spawnFn,
  platform = process.platform,
  timeoutMs = 8000,
  idleTimeoutMs = spawnFn ? 0 : 180_000,
} = {}) {
  const active = platform === 'win32' || typeof spawnFn === 'function';
  const doSpawn = spawnFn ?? spawn;
  let child = null;
  let rl = null;
  let nextId = 1;
  let disposed = false;
  let current = null;
  let restartTimer = null;
  let idleTimer = null;
  const queue = [];
  const MAX_QUEUE = 32;

  const clearRestart = () => { if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; } };
  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
  const scheduleIdle = () => {
    clearIdle();
    if (idleTimeoutMs > 0 && !disposed && child && !current && !queue.length) {
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (!current && !queue.length) teardown();
      }, idleTimeoutMs);
      idleTimer.unref?.();
    }
  };

  function failQueue() {
    while (queue.length) {
      const item = queue.shift();
      item.resolve(null);
    }
  }

  function failActive() {
    if (!current) return;
    const entry = current;
    current = null;
    clearTimeout(entry.timer);
    entry.resolve(null);
  }

  function failAll(includeQueue = true) {
    failActive();
    if (includeQueue) failQueue();
  }

  let crashTimes = [];
  function schedulePump(delayMs = 0) {
    if (disposed || !active || current || !queue.length || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      pump();
    }, delayMs);
    restartTimer.unref?.();
  }
  function nextCrashDelay() {
    const now = Date.now();
    crashTimes = crashTimes.filter((t) => now - t < 10_000);
    crashTimes.push(now);
    return crashTimes.length >= 3 ? 5000 : 0;
  }

  function teardown() {
    clearRestart();
    clearIdle();
    if (rl) { try { rl.close(); } catch {} rl = null; }
    if (child) {
      const c = child;
      child = null;
      try { c.stdin?.end(); } catch {}
      try { c.kill(); } catch {}
    }
  }

  function ensureWorker() {
    if (!active || disposed) return null;
    if (child && !child.killed && child.exitCode == null) return child;
    let c;
    try {
      c = doSpawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch {
      return null;
    }
    child = c;
    c.stderr?.on('data', () => {});
    rl = createInterface({ input: c.stdout });
    rl.on('line', (line) => {
      const s = String(line ?? '').trim();
      if (!s || s[0] !== '{') return;
      let msg;
      try { msg = JSON.parse(s); } catch { return; }
      if (!current || current.id !== msg?.id) return;
      const entry = current;
      current = null;
      clearTimeout(entry.timer);
      entry.resolve(msg);
      if (queue.length) pump();
      else scheduleIdle();
    });
    c.on('error', () => {
      if (child === c) {
        teardown();
        failAll(disposed);
        if (!disposed && queue.length) schedulePump(nextCrashDelay());
      }
    });
    c.on('close', () => {
      if (child === c) {
        child = null;
        clearIdle();
        if (rl) { try { rl.close(); } catch {} rl = null; }
        failAll(disposed);
        if (!disposed && queue.length) schedulePump(nextCrashDelay());
      }
    });
    try {
      // Only push the PowerShell bootstrap for real win32 powershell.exe (tests using a fake spawnFn handle stdin directly).
      if (!spawnFn) c.stdin.write(WIN_WORKER_INIT);
    } catch {
      teardown();
      return null;
    }
    return c;
  }

  function pump() {
    if (current || !active || disposed || !queue.length) return;
    clearIdle();
    const c = ensureWorker();
    if (!c) {
      failQueue();
      return;
    }
    const item = queue.shift();
    const id = nextId++;
    const waitMs = item.opts.timeout ?? timeoutMs;
    const timer = setTimeout(() => {
      if (current?.id !== id) return;
      const entry = current;
      current = null;
      teardown();
      entry.resolve(null);
      if (!disposed && queue.length) schedulePump();
    }, waitMs);
    timer.unref?.();
    current = { id, timer, resolve: item.resolve };
    try {
      c.stdin.write(`${JSON.stringify({ id, op: item.op, ...item.params })}\n`);
    } catch {
      if (current?.id === id) {
        current = null;
        clearTimeout(timer);
      }
      teardown();
      item.resolve(null);
      if (!disposed && queue.length) schedulePump();
    }
  }

  function call(op, params = {}, opts = {}) {
    if (!active || disposed) return Promise.resolve(null);
    if (queue.length >= MAX_QUEUE) return Promise.resolve(null);
    clearIdle();
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      queue.push({ op, params, opts, resolve: done });
      pump();
    });
  }

  function warm() {
    if (!active || disposed) return false;
    const c = ensureWorker();
    if (!c) return false;
    if (!current && !queue.length) {
      call('ping', {}, { timeout: 15_000 }).catch(() => {});
      if (!spawnFn) {
        const t = setTimeout(() => {
          if (!disposed && active && child && !child.killed && child.exitCode == null) {
            call('warm_apps', {}, { timeout: 15_000 }).catch(() => {});
          }
        }, 1500);
        t.unref?.();
      }
    }
    return true;
  }

  function dispose() {
    disposed = true;
    teardown();
    failAll(true);
  }

  return {
    call,
    warm,
    dispose,
    get alive() { return !!child && !child.killed && child.exitCode == null; },
  };
}
