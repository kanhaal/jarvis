// Open at Login and signed in-app updates (extracted from main.rs).
use super::*;

/// Open at Login. Only an installed copy registers (in Applications on macOS, not a build folder or the DMG),
/// so stray copies never end up starting at login. `set`: None just reports. Replies login_item_status.
pub(crate) fn login_item(app: &AppHandle, set: Option<bool>) {
    let exe = std::env::current_exe().unwrap_or_default();
    // Linux: an AppImage runs from a temporary mount, so where it is means the AppImage file.
    #[cfg(target_os = "linux")]
    let exe = linux::appimage().unwrap_or(exe);
    let exe_s = exe.to_string_lossy().replace('\\', "/");
    let installed = !exe_s.contains("/target/") && !exe_s.starts_with("/Volumes/") && !exe_s.contains("/AppTranslocation/") && !exe_s.starts_with("/tmp/");
    #[cfg(target_os = "macos")]
    let (supported, on, approval) = {
        use objc2_service_management::{SMAppService, SMAppServiceStatus};
        let in_apps = exe_s.starts_with("/Applications/") || exe_s.contains("/Applications/Jarvis.app/");
        if !objc2::available!(macos = 13.0) || !installed || !in_apps {
            (false, false, false)
        } else {
            // SAFETY: ServiceManagement calls with no arguments beyond the shared main-app service.
            unsafe {
                let svc = SMAppService::mainAppService();
                match set {
                    Some(true) if svc.status() != SMAppServiceStatus::Enabled => { let _ = svc.registerAndReturnError(); }
                    Some(false) if svc.status() != SMAppServiceStatus::NotRegistered => { let _ = svc.unregisterAndReturnError(); }
                    _ => {}
                }
                let st = svc.status();
                (true, st == SMAppServiceStatus::Enabled || st == SMAppServiceStatus::RequiresApproval, st == SMAppServiceStatus::RequiresApproval)
            }
        }
    };
    #[cfg(windows)]
    let (supported, on, approval) = {
        // The per-user Run key: what Task Manager's Startup apps lists and can switch off.
        const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        use std::os::windows::process::CommandExt;
        let reg = |args: &[&str]| Command::new("reg").args(args).creation_flags(0x0800_0000).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false);
        if !installed {
            (false, false, false)
        } else {
            let add = || { let v = format!("\"{}\"", exe.display()); reg(&["add", KEY, "/v", "Jarvis", "/t", "REG_SZ", "/d", &v, "/f"]) };
            // Before the rename the entry was "Roamies", pointing at roamies.exe: it's replaced by "Jarvis" (this exe),
            // so login never starts the old file.
            if reg(&["query", KEY, "/v", "Roamies"]) {
                reg(&["delete", KEY, "/v", "Roamies", "/f"]);
                if set != Some(false) { add(); }
            }
            match set {
                Some(true) => { add(); }
                Some(false) => { reg(&["delete", KEY, "/v", "Jarvis", "/f"]); }
                None => {}
            }
            (true, reg(&["query", KEY, "/v", "Jarvis"]), false)
        }
    };
    #[cfg(target_os = "linux")]
    let (supported, on, approval) = {
        let (supported, on) = linux::login_item(set, installed);
        (supported, on, false)
    };
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    let (supported, on, approval) = { let _ = (set, installed); (false, false, false) };
    to_sidecar(app, &json!({ "type": "login_item_status", "supported": supported, "on": on, "approval": approval }));
}

/// Update checks are on: the feed is kanhaal/jarvis's own (plugins.updater in tauri.conf.json), so only this fork's
/// signed releases ever replace this build, never upstream's.
pub(crate) const UPDATES_ENABLED: bool = true;

static UPDATING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
struct UpdatingGuard;
impl Drop for UpdatingGuard {
    fn drop(&mut self) {
        UPDATING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Checks the signed update feed (latest.json on the newest GitHub release). With `install`, downloads,
/// verifies the signature, swaps the app in place and restarts. Progress goes to the sidecar as update_status.
pub(crate) fn update(app: &AppHandle, install: bool) {
    use tauri_plugin_updater::UpdaterExt;
    if !UPDATES_ENABLED {
        to_sidecar(app, &json!({ "type": "update_status", "state": "off" }));
        return;
    }
    if UPDATING.compare_exchange(false, true, std::sync::atomic::Ordering::SeqCst, std::sync::atomic::Ordering::SeqCst).is_err() {
        return;
    }
    let app = app.clone();
    // Linux: only an AppImage can swap itself in place. A copy from a .deb or .rpm is told about the new version
    // (page: true) and "install" opens the releases page instead.
    #[cfg(target_os = "linux")]
    let by_page = linux::appimage().is_none();
    #[cfg(not(target_os = "linux"))]
    let by_page = false;
    tauri::async_runtime::spawn(async move {
        let _guard = UpdatingGuard;
        let status = |state: &str, extra: Value| {
            let mut m = json!({ "type": "update_status", "state": state });
            if let (Some(m), Some(e)) = (m.as_object_mut(), extra.as_object()) {
                m.extend(e.clone());
            }
            to_sidecar(&app, &m);
        };
        // The download links in latest.json go through the GitHub API, which serves the file itself only when asked
        // for octet-stream (otherwise it answers with the asset's JSON).
        let found = match app.updater_builder().header("Accept", "application/octet-stream").and_then(|b| b.build()) {
            Ok(u) => u.check().await,
            Err(e) => Err(e),
        };
        match found {
            Ok(None) => status("none", json!({})),
            Ok(Some(u)) if !install => status("available", json!({ "version": u.version, "page": by_page })),
            #[cfg(target_os = "linux")]
            Ok(Some(u)) if by_page => {
                linux::open_releases_page();
                status("page", json!({ "version": u.version }));
            }
            Ok(Some(u)) => {
                status("downloading", json!({ "version": u.version }));
                let app_stop = app.clone();
                let stopped = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                let stopped_cb = stopped.clone();
                let before_install = move || {
                    stopped_cb.store(true, std::sync::atomic::Ordering::SeqCst);
                    crate::sidecar::QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
                    crate::voice::stop_voice(&app_stop);
                    *app_stop.state::<crate::Sidecar>().0.lock().unwrap() = None;
                    thread::sleep(Duration::from_millis(400));
                };
                match u.download_and_install(|_, _| {}, before_install).await {
                    Ok(()) => {
                        status("installed", json!({ "version": u.version }));
                        tokio_sleep(Duration::from_millis(1500)).await;
                        app.restart();
                    }
                    Err(e) => {
                        if stopped.load(std::sync::atomic::Ordering::SeqCst) {
                            crate::sidecar::QUITTING.store(false, std::sync::atomic::Ordering::SeqCst);
                            let (tx, rx) = std::sync::mpsc::channel();
                            let app_r = app.clone();
                            let _ = app.run_on_main_thread(move || {
                                crate::sidecar::spawn_sidecar(&app_r);
                                let _ = tx.send(());
                            });
                            let _ = tauri::async_runtime::spawn_blocking(move || {
                                let _ = rx.recv_timeout(Duration::from_secs(3));
                            }).await;
                        }
                        status("error", json!({ "error": e.to_string() }));
                    }
                }
            }
            Err(e) => status("error", json!({ "error": e.to_string() })),
        }
    });
}

async fn tokio_sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || thread::sleep(d)).await;
}

/// Converts a Tauri/global-hotkey accelerator ("Control+Alt+KeyJ") to a WScript.Shell Shortcut Hotkey ("CTRL+ALT+J").
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn win_shortcut_hotkey(accel: &str) -> Option<String> {
    let mut mods: Vec<&'static str> = Vec::new();
    let mut key: Option<String> = None;
    for raw in accel.split('+') {
        let part = raw.trim();
        match part {
            "Control" | "Ctrl" => {
                if !mods.contains(&"CTRL") { mods.push("CTRL"); }
            }
            "Alt" => {
                if !mods.contains(&"ALT") { mods.push("ALT"); }
            }
            "Shift" => {
                if !mods.contains(&"SHIFT") { mods.push("SHIFT"); }
            }
            "Command" | "Super" => return None,
            _ if key.is_none() => {
                if let Some(ch) = part.strip_prefix("Key").filter(|s| s.len() == 1 && s.bytes().all(|b| b.is_ascii_alphabetic())) {
                    key = Some(ch.to_ascii_uppercase());
                } else if let Some(d) = part.strip_prefix("Digit").filter(|s| s.len() == 1 && s.bytes().all(|b| b.is_ascii_digit())) {
                    key = Some(d.to_owned());
                } else if part.len() == 1 && part.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    key = Some(part.to_ascii_uppercase());
                } else if let Some(n) = part.strip_prefix('F').and_then(|s| s.parse::<u8>().ok()).filter(|n| (1..=12).contains(n)) {
                    key = Some(format!("F{n}"));
                } else {
                    return None;
                }
            }
            _ => return None,
        }
    }
    let key = key?;
    if mods.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(4);
    for m in ["CTRL", "ALT", "SHIFT"] {
        if mods.contains(&m) { out.push(m); }
    }
    out.push(key.as_str());
    Some(out.join("+"))
}

/// On Windows installed builds, keeps `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Jarvis.lnk`
/// wired with `--start` and the force-start hotkey so Windows Explorer can launch Jarvis even when fully closed.
pub(crate) fn sync_start_shortcut(accel: &str) {
    #[cfg(windows)]
    {
        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(_) => return,
        };
        let exe_s = exe.to_string_lossy().replace('\\', "/");
        let installed = !exe_s.contains("/target/") && !exe_s.starts_with("/Volumes/") && !exe_s.contains("/AppTranslocation/") && !exe_s.starts_with("/tmp/");
        if !installed {
            return;
        }
        let hotkey = win_shortcut_hotkey(accel).unwrap_or_default();
        let exe_win = exe.to_string_lossy().into_owned();
        let work_dir = exe.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        thread::spawn(move || {
            use std::os::windows::process::CommandExt;
            let script = r#"
$ErrorActionPreference = 'Stop'
$lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Jarvis.lnk'
$dir = Split-Path -Parent $lnk
if (!(Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnk)
$sc.TargetPath = $env:JARVIS_EXE
$sc.Arguments = '--start'
if ($env:JARVIS_WORKDIR) { $sc.WorkingDirectory = $env:JARVIS_WORKDIR }
if ($env:JARVIS_HOTKEY) { $sc.Hotkey = $env:JARVIS_HOTKEY } else { $sc.Hotkey = '' }
$sc.Save()
"#;
            let _ = Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
                .env("JARVIS_EXE", exe_win)
                .env("JARVIS_WORKDIR", work_dir)
                .env("JARVIS_HOTKEY", hotkey)
                .creation_flags(0x0800_0000)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        });
    }
    #[cfg(not(windows))]
    {
        let _ = accel;
    }
}

#[cfg(test)]
mod tests {
    use super::win_shortcut_hotkey;

    #[test]
    fn converts_accelerators_to_windows_shortcut_hotkeys() {
        assert_eq!(win_shortcut_hotkey("Control+Alt+KeyJ").as_deref(), Some("CTRL+ALT+J"));
        assert_eq!(win_shortcut_hotkey("Alt+Control+Shift+Digit5").as_deref(), Some("CTRL+ALT+SHIFT+5"));
        assert_eq!(win_shortcut_hotkey("Control+Shift+F9").as_deref(), Some("CTRL+SHIFT+F9"));
        assert_eq!(win_shortcut_hotkey("KeyJ"), None);
        assert_eq!(win_shortcut_hotkey("Command+Alt+KeyJ"), None);
        assert_eq!(win_shortcut_hotkey("Control+Alt+Space"), None);
    }
}
