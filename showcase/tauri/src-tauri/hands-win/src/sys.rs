// Native Windows OS controls in Rust (volume, adaptive audio duck/restore, DDC/CI brightness,
// clipboard, close-app, shell open + App Paths + foreground focus, lock workstation).
// Statically links only ole32, user32, and kernel32; loads dxva2, shell32, shlwapi, and advapi32 dynamically.
// Never requires new Cargo crates or Cargo.lock changes.
use crate::{logic, win};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::ffi::c_void;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::{Mutex, OnceLock};
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};

const CLSCTX_ALL: u32 = 23;
const CF_UNICODETEXT: u32 = 13;
const GMEM_MOVEABLE: u32 = 0x0002;
const SW_SHOWNORMAL: i32 = 1;
const WM_CLOSE: u32 = 0x0010;
const PROCESS_TERMINATE: u32 = 0x0001;
const HKEY_CURRENT_USER: isize = (0x8000_0001u32 as i32) as isize;
const HKEY_LOCAL_MACHINE: isize = (0x8000_0002u32 as i32) as isize;
const RRF_RT_ANY: u32 = 0x0000_FFFF;

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

const GUID_NULL: Guid = Guid { data1: 0, data2: 0, data3: 0, data4: [0; 8] };

// BCDE0395-E52F-467C-8E3D-C4579291692E
const CLSID_MM_DEVICE_ENUMERATOR: Guid = Guid {
    data1: 0xBCDE_0395,
    data2: 0xE52F,
    data3: 0x467C,
    data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
};
// A95664D2-9614-4F35-A746-DE8DB63617E6
const IID_IMM_DEVICE_ENUMERATOR: Guid = Guid {
    data1: 0xA956_64D2,
    data2: 0x9614,
    data3: 0x4F35,
    data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
};
// 5CDF2C82-841E-4546-9722-0CF74078229A
const IID_IAUDIO_ENDPOINT_VOLUME: Guid = Guid {
    data1: 0x5CDF_2C82,
    data2: 0x841E,
    data3: 0x4546,
    data4: [0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A],
};
// 77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F
const IID_IAUDIO_SESSION_MANAGER2: Guid = Guid {
    data1: 0x77AA_99A0,
    data2: 0x1BD6,
    data3: 0x484F,
    data4: [0x8B, 0xC7, 0x2C, 0x65, 0x4C, 0x9A, 0x9B, 0x6F],
};
// bfb7ff88-7239-4fc9-8fa2-07c950be9c6d
const IID_IAUDIO_SESSION_CONTROL2: Guid = Guid {
    data1: 0xBFB7_FF88,
    data2: 0x7239,
    data3: 0x4FC9,
    data4: [0x8F, 0xA2, 0x07, 0xC9, 0x50, 0xBE, 0x9C, 0x6D],
};
// 87CE5498-68D6-44E5-9215-6DA47EF883D8
const IID_ISIMPLE_AUDIO_VOLUME: Guid = Guid {
    data1: 0x87CE_5498,
    data2: 0x68D6,
    data3: 0x44E5,
    data4: [0x92, 0x15, 0x6D, 0xA4, 0x7E, 0xF8, 0x83, 0xD8],
};

mod ffi {
    use super::Guid;
    use std::ffi::c_void;

    #[link(name = "ole32")]
    extern "system" {
        pub fn CoCreateInstance(
            rclsid: *const Guid,
            p_unk_outer: *mut c_void,
            dw_cls_context: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn OpenClipboard(h_wnd_new_owner: *mut c_void) -> i32;
        pub fn CloseClipboard() -> i32;
        pub fn EmptyClipboard() -> i32;
        pub fn GetClipboardData(u_format: u32) -> *mut c_void;
        pub fn SetClipboardData(u_format: u32, h_mem: *mut c_void) -> *mut c_void;
        pub fn IsClipboardFormatAvailable(format: u32) -> i32;
        pub fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
        pub fn PostMessageW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> i32;
        pub fn LockWorkStation() -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn LoadLibraryW(lp_lib_file_name: *const u16) -> *mut c_void;
        pub fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
        pub fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> *mut c_void;
        pub fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        pub fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        pub fn GlobalFree(h_mem: *mut c_void) -> *mut c_void;
        pub fn GlobalSize(h_mem: *mut c_void) -> usize;
        pub fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> *mut c_void;
        pub fn TerminateProcess(h_process: *mut c_void, u_exit_code: u32) -> i32;
        pub fn CloseHandle(h_object: *mut c_void) -> i32;
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn err(msg: &str) -> Value {
    json!({ "ok": false, "error": msg })
}

struct ComPtr(*mut c_void);

impl ComPtr {
    unsafe fn vtbl(&self) -> *const *mut c_void {
        *(self.0 as *const *const *mut c_void)
    }

    unsafe fn slot<T: Copy>(&self, idx: usize) -> T {
        let p = *self.vtbl().add(idx);
        std::mem::transmute_copy(&p)
    }

    unsafe fn query_interface(&self, iid: &Guid) -> Option<ComPtr> {
        type Fn = unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32;
        let qi: Fn = self.slot(0);
        let mut out: *mut c_void = null_mut();
        if qi(self.0, iid, &mut out) >= 0 && !out.is_null() {
            Some(ComPtr(out))
        } else {
            None
        }
    }
}

impl Drop for ComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                type Fn = unsafe extern "system" fn(*mut c_void) -> u32;
                let release: Fn = self.slot(2);
                let _ = release(self.0);
            }
        }
    }
}

unsafe fn default_audio_endpoint() -> Option<ComPtr> {
    let mut enumerator_raw: *mut c_void = null_mut();
    let hr = ffi::CoCreateInstance(
        &CLSID_MM_DEVICE_ENUMERATOR,
        null_mut(),
        CLSCTX_ALL,
        &IID_IMM_DEVICE_ENUMERATOR,
        &mut enumerator_raw,
    );
    if hr < 0 || enumerator_raw.is_null() {
        return None;
    }
    let enumerator = ComPtr(enumerator_raw);
    // IMMDeviceEnumerator slot 4: GetDefaultAudioEndpoint(eRender=0, eMultimedia=1, &endpoint)
    type GetDefaultFn = unsafe extern "system" fn(*mut c_void, i32, i32, *mut *mut c_void) -> i32;
    let get_default: GetDefaultFn = enumerator.slot(4);
    let mut dev_raw: *mut c_void = null_mut();
    if get_default(enumerator.0, 0, 1, &mut dev_raw) < 0 || dev_raw.is_null() {
        return None;
    }
    Some(ComPtr(dev_raw))
}

unsafe fn activate_endpoint(dev: &ComPtr, iid: &Guid) -> Option<ComPtr> {
    // IMMDevice slot 3: Activate(iid, clsCtx, actParams, &iface)
    type ActivateFn = unsafe extern "system" fn(*mut c_void, *const Guid, u32, *mut c_void, *mut *mut c_void) -> i32;
    let activate: ActivateFn = dev.slot(3);
    let mut out: *mut c_void = null_mut();
    if activate(dev.0, iid, CLSCTX_ALL, null_mut(), &mut out) < 0 || out.is_null() {
        return None;
    }
    Some(ComPtr(out))
}

unsafe fn session_enumerator() -> Option<ComPtr> {
    let dev = default_audio_endpoint()?;
    let mgr = activate_endpoint(&dev, &IID_IAUDIO_SESSION_MANAGER2)?;
    // IAudioSessionManager2 slot 5: GetSessionEnumerator(&enum)
    type GetEnumFn = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32;
    let get_enum: GetEnumFn = mgr.slot(5);
    let mut en_raw: *mut c_void = null_mut();
    if get_enum(mgr.0, &mut en_raw) < 0 || en_raw.is_null() {
        return None;
    }
    Some(ComPtr(en_raw))
}

/// Master volume & mute via Core Audio COM (zero PowerShell).
pub fn volume(action: &str, level: Option<i32>) -> Value {
    unsafe {
        let Some(dev) = default_audio_endpoint() else {
            return err("Could not get default audio endpoint");
        };
        let Some(aev) = activate_endpoint(&dev, &IID_IAUDIO_ENDPOINT_VOLUME) else {
            return err("Could not activate IAudioEndpointVolume");
        };
        // Verified vtable indices (see winworker.mjs:17-26): 7=SetScalar, 9=GetScalar, 14=SetMute, 15=GetMute
        type SetScalarFn = unsafe extern "system" fn(*mut c_void, f32, *const Guid) -> i32;
        type GetScalarFn = unsafe extern "system" fn(*mut c_void, *mut f32) -> i32;
        type SetMuteFn = unsafe extern "system" fn(*mut c_void, i32, *const Guid) -> i32;
        type GetMuteFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;
        let set_scalar: SetScalarFn = aev.slot(7);
        let get_scalar: GetScalarFn = aev.slot(9);
        let set_mute: SetMuteFn = aev.slot(14);
        let get_mute: GetMuteFn = aev.slot(15);

        let mut cur_f = 0.0f32;
        if get_scalar(aev.0, &mut cur_f) < 0 {
            return err("GetMasterVolumeLevelScalar failed");
        }
        let mut muted_i = 0i32;
        let _ = get_mute(aev.0, &mut muted_i);
        let cur = (cur_f * 100.0).round() as i32;

        match action {
            "get" => {}
            "up" => {
                let next = (cur + 10).clamp(0, 100);
                if set_scalar(aev.0, next as f32 / 100.0, &GUID_NULL) < 0 {
                    return err("SetMasterVolumeLevelScalar failed");
                }
            }
            "down" => {
                let next = (cur - 10).clamp(0, 100);
                if set_scalar(aev.0, next as f32 / 100.0, &GUID_NULL) < 0 {
                    return err("SetMasterVolumeLevelScalar failed");
                }
            }
            "set" => {
                let Some(lv) = level else {
                    return err("missing volume level");
                };
                let next = lv.clamp(0, 100);
                if set_scalar(aev.0, next as f32 / 100.0, &GUID_NULL) < 0 {
                    return err("SetMasterVolumeLevelScalar failed");
                }
            }
            "mute" => {
                if set_mute(aev.0, 1, &GUID_NULL) < 0 {
                    return err("SetMute failed");
                }
            }
            "unmute" => {
                if set_mute(aev.0, 0, &GUID_NULL) < 0 {
                    return err("SetMute failed");
                }
            }
            "toggle_mute" => {
                let next = if muted_i == 0 { 1 } else { 0 };
                if set_mute(aev.0, next, &GUID_NULL) < 0 {
                    return err("SetMute failed");
                }
            }
            other => return err(&format!("unknown volume action: {other}")),
        }

        let mut final_f = cur_f;
        let _ = get_scalar(aev.0, &mut final_f);
        let mut final_m = muted_i;
        let _ = get_mute(aev.0, &mut final_m);
        json!({
            "ok": true,
            "level": (final_f.clamp(0.0, 1.0) * 100.0).round() as i32,
            "muted": final_m != 0,
        })
    }
}

fn exe_stem_from_buf(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let s = String::from_utf16_lossy(&buf[..end]);
    let base = s.rsplit(['\\', '/']).next().unwrap_or(&s);
    base.strip_suffix(".exe")
        .or_else(|| base.strip_suffix(".EXE"))
        .unwrap_or(base)
        .to_lowercase()
}

fn snapshot_processes() -> Vec<(u32, u32, String)> {
    let mut out = Vec::new();
    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return out;
    };
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    if unsafe { Process32FirstW(snap, &mut entry) }.is_ok() {
        loop {
            out.push((
                entry.th32ProcessID,
                entry.th32ParentProcessID,
                exe_stem_from_buf(&entry.szExeFile),
            ));
            if unsafe { Process32NextW(snap, &mut entry) }.is_err() {
                break;
            }
        }
    }
    let _ = unsafe { CloseHandle(snap) };
    out
}

fn webview_child_pids(app_pid: u32) -> Vec<u32> {
    if app_pid == 0 {
        return Vec::new();
    }
    static CACHE: OnceLock<Mutex<Option<(u32, Instant, Vec<u32>)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((pid, at, ref list)) = *guard {
            if pid == app_pid && at.elapsed() < Duration::from_secs(30) {
                return list.clone();
            }
        }
    }
    let procs = snapshot_processes();
    let mut wv = Vec::new();
    for (pid, ppid, exe) in &procs {
        if *ppid == app_pid && exe.contains("msedgewebview2") {
            wv.push(*pid);
        }
    }
    let wv_set: HashSet<u32> = wv.iter().copied().collect();
    for (pid, ppid, _) in &procs {
        if wv_set.contains(ppid) && !wv_set.contains(pid) {
            wv.push(*pid);
        }
    }
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((app_pid, Instant::now(), wv.clone()));
    }
    wv
}

/// Adaptive audio ducking via Core Audio sessions + ToolHelp32 WebView2 discovery (<1 ms).
pub fn duck(spec_json: &str) -> Value {
    let Ok(spec) = serde_json::from_str::<Value>(spec_json) else {
        return err("bad duck JSON");
    };
    let level = spec.get("level").and_then(Value::as_f64).unwrap_or(0.25).clamp(0.0, 1.0) as f32;
    let app_pid = spec.get("appPid").and_then(Value::as_u64).unwrap_or(0) as u32;
    let mut skip: HashSet<u32> = HashSet::new();
    skip.insert(std::process::id());
    if let Some(arr) = spec.get("skipPids").and_then(Value::as_array) {
        for v in arr {
            if let Some(p) = v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())) {
                if p > 0 {
                    skip.insert(p as u32);
                }
            }
        }
    }
    if app_pid > 0 {
        skip.insert(app_pid);
        for wp in webview_child_pids(app_pid) {
            skip.insert(wp);
        }
    }

    let mut saved = Map::new();
    unsafe {
        let Some(en) = session_enumerator() else {
            return err("Could not get audio session enumerator");
        };
        // IAudioSessionEnumerator: 3=GetCount, 4=GetSession
        type GetCountFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;
        type GetSessionFn = unsafe extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> i32;
        type GetPidFn = unsafe extern "system" fn(*mut c_void, *mut u32) -> i32;
        type GetVolFn = unsafe extern "system" fn(*mut c_void, *mut f32) -> i32;
        type SetVolFn = unsafe extern "system" fn(*mut c_void, f32, *const Guid) -> i32;

        let get_count: GetCountFn = en.slot(3);
        let get_session: GetSessionFn = en.slot(4);
        let mut count = 0i32;
        if get_count(en.0, &mut count) < 0 {
            return err("GetCount failed");
        }
        for i in 0..count {
            let mut sc_raw: *mut c_void = null_mut();
            if get_session(en.0, i, &mut sc_raw) < 0 || sc_raw.is_null() {
                continue;
            }
            let sc = ComPtr(sc_raw);
            let Some(sc2) = sc.query_interface(&IID_IAUDIO_SESSION_CONTROL2) else {
                continue;
            };
            let get_pid: GetPidFn = sc2.slot(14);
            let mut pid = 0u32;
            if get_pid(sc2.0, &mut pid) < 0 || pid == 0 || skip.contains(&pid) {
                continue;
            }
            let Some(vol) = sc.query_interface(&IID_ISIMPLE_AUDIO_VOLUME) else {
                continue;
            };
            let get_vol: GetVolFn = vol.slot(4);
            let set_vol: SetVolFn = vol.slot(3);
            let mut cur = 1.0f32;
            if get_vol(vol.0, &mut cur) >= 0 && cur > level {
                if set_vol(vol.0, level, &GUID_NULL) >= 0 {
                    saved.insert(pid.to_string(), json!(cur));
                }
            }
        }
    }
    json!({ "ok": true, "data": saved })
}

/// Restores audio session volumes saved by `duck`.
pub fn restore(spec_json: &str) -> Value {
    let Ok(spec) = serde_json::from_str::<Value>(spec_json) else {
        return err("bad restore JSON");
    };
    let Some(obj) = spec.get("saved").and_then(Value::as_object) else {
        return json!({ "ok": true, "data": "ok" });
    };
    let mut map: std::collections::HashMap<u32, f32> = std::collections::HashMap::new();
    for (k, v) in obj {
        if let (Ok(pid), Some(orig)) = (k.parse::<u32>(), v.as_f64()) {
            map.insert(pid, (orig as f32).clamp(0.0, 1.0));
        }
    }
    if map.is_empty() {
        return json!({ "ok": true, "data": "ok" });
    }
    unsafe {
        let Some(en) = session_enumerator() else {
            return err("Could not get audio session enumerator");
        };
        type GetCountFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> i32;
        type GetSessionFn = unsafe extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> i32;
        type GetPidFn = unsafe extern "system" fn(*mut c_void, *mut u32) -> i32;
        type SetVolFn = unsafe extern "system" fn(*mut c_void, f32, *const Guid) -> i32;

        let get_count: GetCountFn = en.slot(3);
        let get_session: GetSessionFn = en.slot(4);
        let mut count = 0i32;
        if get_count(en.0, &mut count) < 0 {
            return err("GetCount failed");
        }
        for i in 0..count {
            let mut sc_raw: *mut c_void = null_mut();
            if get_session(en.0, i, &mut sc_raw) < 0 || sc_raw.is_null() {
                continue;
            }
            let sc = ComPtr(sc_raw);
            let Some(sc2) = sc.query_interface(&IID_IAUDIO_SESSION_CONTROL2) else {
                continue;
            };
            let get_pid: GetPidFn = sc2.slot(14);
            let mut pid = 0u32;
            if get_pid(sc2.0, &mut pid) < 0 {
                continue;
            }
            if let Some(&orig) = map.get(&pid) {
                if let Some(vol) = sc.query_interface(&IID_ISIMPLE_AUDIO_VOLUME) {
                    let set_vol: SetVolFn = vol.slot(3);
                    let _ = set_vol(vol.0, orig, &GUID_NULL);
                }
            }
        }
    }
    json!({ "ok": true, "data": "ok" })
}

// ---------- dynamically loaded DLL helpers ----------

#[repr(C)]
#[derive(Clone, Copy)]
struct PhysicalMonitor {
    h_physical_monitor: *mut c_void,
    sz_physical_monitor_description: [u16; 128],
}

impl Default for PhysicalMonitor {
    fn default() -> Self {
        Self {
            h_physical_monitor: null_mut(),
            sz_physical_monitor_description: [0u16; 128],
        }
    }
}

struct Dxva2 {
    get_count: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32,
    get_monitors: unsafe extern "system" fn(*mut c_void, u32, *mut PhysicalMonitor) -> i32,
    get_bright: unsafe extern "system" fn(*mut c_void, *mut u32, *mut u32, *mut u32) -> i32,
    set_bright: unsafe extern "system" fn(*mut c_void, u32) -> i32,
    destroy: unsafe extern "system" fn(u32, *mut PhysicalMonitor) -> i32,
}

fn load_dxva2() -> Option<&'static Dxva2> {
    static API: OnceLock<Option<Dxva2>> = OnceLock::new();
    API.get_or_init(|| unsafe {
        let name = wide("dxva2.dll");
        let h = ffi::LoadLibraryW(name.as_ptr());
        if h.is_null() {
            return None;
        }
        let f1 = ffi::GetProcAddress(h, b"GetNumberOfPhysicalMonitorsFromHMONITOR\0".as_ptr());
        let f2 = ffi::GetProcAddress(h, b"GetPhysicalMonitorsFromHMONITOR\0".as_ptr());
        let f3 = ffi::GetProcAddress(h, b"GetMonitorBrightness\0".as_ptr());
        let f4 = ffi::GetProcAddress(h, b"SetMonitorBrightness\0".as_ptr());
        let f5 = ffi::GetProcAddress(h, b"DestroyPhysicalMonitors\0".as_ptr());
        if f1.is_null() || f2.is_null() || f3.is_null() || f4.is_null() || f5.is_null() {
            return None;
        }
        Some(Dxva2 {
            get_count: std::mem::transmute(f1),
            get_monitors: std::mem::transmute(f2),
            get_bright: std::mem::transmute(f3),
            set_bright: std::mem::transmute(f4),
            destroy: std::mem::transmute(f5),
        })
    })
    .as_ref()
}

struct PhysicalMonitorsGuard {
    api: &'static Dxva2,
    monitors: Vec<PhysicalMonitor>,
}

impl Drop for PhysicalMonitorsGuard {
    fn drop(&mut self) {
        if !self.monitors.is_empty() {
            unsafe {
                let _ = (self.api.destroy)(self.monitors.len() as u32, self.monitors.as_mut_ptr());
            }
        }
    }
}

/// Hardware monitor brightness via DDC/CI (`dxva2.dll`); returns `fallback: "wmi"` for laptop panels.
pub fn brightness(action: &str, level: Option<i32>) -> Value {
    let unsupported = || json!({ "ok": true, "supported": false, "fallback": "wmi" });
    let Some(api) = load_dxva2() else {
        return unsupported();
    };
    let hm = win::primary_hmonitor_ptr();
    if hm.is_null() {
        return unsupported();
    }
    let mut count = 0u32;
    if unsafe { (api.get_count)(hm, &mut count) } == 0 || count == 0 {
        return unsupported();
    }
    let mut monitors = vec![PhysicalMonitor::default(); count as usize];
    if unsafe { (api.get_monitors)(hm, count, monitors.as_mut_ptr()) } == 0 {
        return unsupported();
    }
    let guard = PhysicalMonitorsGuard { api, monitors };
    let h_phys = guard.monitors[0].h_physical_monitor;
    let (mut min_b, mut cur_b, mut max_b) = (0u32, 0u32, 100u32);
    if unsafe { (api.get_bright)(h_phys, &mut min_b, &mut cur_b, &mut max_b) } == 0 || max_b <= min_b {
        return unsupported();
    }
    let hw_pct = (((cur_b.saturating_sub(min_b)) as f64) * 100.0 / ((max_b - min_b) as f64)).round() as i32;

    static LAST: OnceLock<Mutex<Option<(i32, Instant)>>> = OnceLock::new();
    let last = LAST.get_or_init(|| Mutex::new(None));
    let cached = last
        .lock()
        .ok()
        .and_then(|g| (*g).filter(|(_, at)| at.elapsed() < Duration::from_secs(3)).map(|(v, _)| v));

    if action == "get" {
        if let Ok(mut g) = last.lock() {
            *g = Some((hw_pct, Instant::now()));
        }
        return json!({ "ok": true, "supported": true, "level": hw_pct });
    }

    let base = cached.unwrap_or(hw_pct);
    let target = match action {
        "up" => (base + 10).clamp(0, 100),
        "down" => (base - 10).clamp(0, 100),
        "set" => match level {
            Some(lv) => lv.clamp(0, 100),
            None => return err("missing brightness level"),
        },
        other => return err(&format!("unknown brightness action: {other}")),
    };
    let val = min_b + ((target as f64) * ((max_b - min_b) as f64) / 100.0).round() as u32;
    if unsafe { (api.set_bright)(h_phys, val) } == 0 {
        return unsupported();
    }
    if let Ok(mut g) = last.lock() {
        *g = Some((target, Instant::now()));
    }
    json!({ "ok": true, "supported": true, "level": target })
}

// ---------- clipboard ----------

struct ClipboardGuard;
impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = ffi::CloseClipboard();
        }
    }
}

fn open_clipboard_retry() -> Option<ClipboardGuard> {
    for _ in 0..8 {
        if unsafe { ffi::OpenClipboard(null_mut()) } != 0 {
            return Some(ClipboardGuard);
        }
        sleep(Duration::from_millis(12));
    }
    None
}

/// Reads Unicode text from the Windows clipboard (<0.5 ms).
pub fn clipboard_get() -> Value {
    let Some(_guard) = open_clipboard_retry() else {
        return err("OpenClipboard failed");
    };
    unsafe {
        if ffi::IsClipboardFormatAvailable(CF_UNICODETEXT) == 0 {
            return json!({ "ok": true, "text": "" });
        }
        let h = ffi::GetClipboardData(CF_UNICODETEXT);
        if h.is_null() {
            return json!({ "ok": true, "text": "" });
        }
        let size_bytes = ffi::GlobalSize(h);
        let max_units = size_bytes / 2;
        if max_units == 0 {
            return json!({ "ok": true, "text": "" });
        }
        let ptr = ffi::GlobalLock(h) as *const u16;
        if ptr.is_null() {
            return err("GlobalLock failed");
        }
        let slice = std::slice::from_raw_parts(ptr, max_units);
        let len = slice.iter().position(|&c| c == 0).unwrap_or(max_units);
        let text = String::from_utf16_lossy(&slice[..len]);
        let _ = ffi::GlobalUnlock(h);
        json!({ "ok": true, "text": text })
    }
}

/// Writes Unicode text to the Windows clipboard (<0.5 ms).
pub fn clipboard_set(text: &str) -> Value {
    let units = wide(text);
    let byte_len = units.len().saturating_mul(2);
    unsafe {
        let h_mem = ffi::GlobalAlloc(GMEM_MOVEABLE, byte_len);
        if h_mem.is_null() {
            return err("GlobalAlloc failed");
        }
        let dst = ffi::GlobalLock(h_mem) as *mut u16;
        if dst.is_null() {
            let _ = ffi::GlobalFree(h_mem);
            return err("GlobalLock failed");
        }
        std::ptr::copy_nonoverlapping(units.as_ptr(), dst, units.len());
        let _ = ffi::GlobalUnlock(h_mem);

        let Some(_guard) = open_clipboard_retry() else {
            let _ = ffi::GlobalFree(h_mem);
            return err("OpenClipboard failed");
        };
        let _ = ffi::EmptyClipboard();
        if ffi::SetClipboardData(CF_UNICODETEXT, h_mem).is_null() {
            let _ = ffi::GlobalFree(h_mem);
            return err("SetClipboardData failed");
        }
    }
    json!({ "ok": true, "copied": true })
}

// ---------- close-app ----------

fn strip_app_ext(s: &str) -> String {
    let low = s.trim().to_lowercase();
    low.strip_suffix(".exe")
        .or_else(|| low.strip_suffix(".app"))
        .unwrap_or(&low)
        .to_string()
}

/// Closes matching app windows politely via WM_CLOSE or terminates processes when `force: true`.
/// Always skips system PIDs (0, 4) and Jarvis itself.
pub fn close_app(spec_json: &str) -> Value {
    let Ok(spec) = serde_json::from_str::<Value>(spec_json) else {
        return err("bad close-app JSON");
    };
    let app = spec.get("app").and_then(Value::as_str).unwrap_or("").trim();
    if app.is_empty() {
        return err("missing app");
    }
    let force = spec.get("force").and_then(Value::as_bool).unwrap_or(false);
    let mut aliases: HashSet<String> = HashSet::new();
    let base = strip_app_ext(app);
    if !base.is_empty() {
        aliases.insert(base);
    }
    if let Some(arr) = spec.get("aliases").and_then(Value::as_array) {
        for v in arr {
            if let Some(s) = v.as_str() {
                let a = strip_app_ext(s);
                if !a.is_empty() {
                    aliases.insert(a);
                }
            }
        }
    }

    let target_trim = app.trim();
    let mut matched_pids: HashSet<u32> = HashSet::new();
    for (pid, _ppid, exe) in snapshot_processes() {
        if pid == 0 || pid == 4 || win::is_jarvis(pid, &exe) {
            continue;
        }
        if aliases.contains(&exe) {
            matched_pids.insert(pid);
        }
    }
    let wins = win::windows();
    for w in &wins {
        if w.pid == 0 || w.pid == 4 || win::is_jarvis(w.pid, &w.exe) {
            continue;
        }
        if logic::app_matches(&w.app, &w.exe, app) {
            matched_pids.insert(w.pid);
        }
    }
    if matched_pids.is_empty() && !force {
        for w in &wins {
            if w.pid == 0 || w.pid == 4 || win::is_jarvis(w.pid, &w.exe) {
                continue;
            }
            if w.title.trim().eq_ignore_ascii_case(target_trim) {
                matched_pids.insert(w.pid);
            }
        }
    }

    if matched_pids.is_empty() {
        return json!({ "ok": true, "found": false, "closed": 0, "count": 0, "force": force });
    }

    let mut closed = 0usize;
    if force {
        for &pid in &matched_pids {
            let h = unsafe { ffi::OpenProcess(PROCESS_TERMINATE, 0, pid) };
            if !h.is_null() {
                if unsafe { ffi::TerminateProcess(h, 1) } != 0 {
                    closed += 1;
                }
                let _ = unsafe { ffi::CloseHandle(h) };
            }
        }
    } else {
        for w in &wins {
            if matched_pids.contains(&w.pid) {
                if unsafe { ffi::PostMessageW(win::hwnd(w.id).0, WM_CLOSE, 0, 0) } != 0 {
                    closed += 1;
                }
            }
        }
    }

    json!({
        "ok": true,
        "found": true,
        "closed": closed,
        "count": matched_pids.len(),
        "force": force,
    })
}

// ---------- open (ShellExecuteW + App Paths + AssocQueryStringW + foreground focus) ----------

fn load_shell_exec() -> Option<unsafe extern "system" fn(*mut c_void, *const u16, *const u16, *const u16, *const u16, i32) -> isize> {
    type Fn = unsafe extern "system" fn(*mut c_void, *const u16, *const u16, *const u16, *const u16, i32) -> isize;
    static FN: OnceLock<Option<Fn>> = OnceLock::new();
    *FN.get_or_init(|| unsafe {
        let name = wide("shell32.dll");
        let h = ffi::LoadLibraryW(name.as_ptr());
        if h.is_null() {
            return None;
        }
        let p = ffi::GetProcAddress(h, b"ShellExecuteW\0".as_ptr());
        (!p.is_null()).then(|| std::mem::transmute::<*mut c_void, Fn>(p))
    })
}

fn load_assoc_query() -> Option<unsafe extern "system" fn(u32, u32, *const u16, *const u16, *mut u16, *mut u32) -> i32> {
    type Fn = unsafe extern "system" fn(u32, u32, *const u16, *const u16, *mut u16, *mut u32) -> i32;
    static FN: OnceLock<Option<Fn>> = OnceLock::new();
    *FN.get_or_init(|| unsafe {
        let name = wide("shlwapi.dll");
        let h = ffi::LoadLibraryW(name.as_ptr());
        if h.is_null() {
            return None;
        }
        let p = ffi::GetProcAddress(h, b"AssocQueryStringW\0".as_ptr());
        (!p.is_null()).then(|| std::mem::transmute::<*mut c_void, Fn>(p))
    })
}

fn load_reg_get_value() -> Option<unsafe extern "system" fn(isize, *const u16, *const u16, u32, *mut u32, *mut c_void, *mut u32) -> i32> {
    type Fn = unsafe extern "system" fn(isize, *const u16, *const u16, u32, *mut u32, *mut c_void, *mut u32) -> i32;
    static FN: OnceLock<Option<Fn>> = OnceLock::new();
    *FN.get_or_init(|| unsafe {
        let name = wide("advapi32.dll");
        let h = ffi::LoadLibraryW(name.as_ptr());
        if h.is_null() {
            return None;
        }
        let p = ffi::GetProcAddress(h, b"RegGetValueW\0".as_ptr());
        (!p.is_null()).then(|| std::mem::transmute::<*mut c_void, Fn>(p))
    })
}

fn assoc_exe_stem(assoc: &str) -> Option<String> {
    let f = load_assoc_query()?;
    let a = wide(assoc);
    let mut buf = [0u16; 512];
    let mut len = buf.len() as u32;
    // ASSOCSTR_EXECUTABLE = 2
    if unsafe { f(0, 2, a.as_ptr(), null(), buf.as_mut_ptr(), &mut len) } == 0 && len > 1 {
        let n = (len as usize).min(buf.len());
        let stem = exe_stem_from_buf(&buf[..n]);
        if !stem.is_empty() {
            return Some(stem);
        }
    }
    None
}

fn app_paths_lookup(exe_name: &str) -> Option<String> {
    let f = load_reg_get_value()?;
    let key = if exe_name.to_lowercase().ends_with(".exe") {
        exe_name.to_string()
    } else {
        format!("{exe_name}.exe")
    };
    let sub = wide(&format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{key}"));
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let mut buf = [0u16; 1024];
        let mut bytes = (buf.len() * 2) as u32;
        let mut val_type = 0u32;
        let rc = unsafe { f(hive, sub.as_ptr(), null(), RRF_RT_ANY, &mut val_type, buf.as_mut_ptr() as *mut c_void, &mut bytes) };
        if rc == 0 && (val_type == 1 || val_type == 2) && bytes >= 2 {
            let units = (bytes as usize / 2).min(buf.len());
            let end = buf[..units].iter().position(|&c| c == 0).unwrap_or(units);
            let s = String::from_utf16_lossy(&buf[..end]).trim().trim_matches('"').to_string();
            if !s.is_empty() && Path::new(&s).is_file() {
                return Some(s);
            }
        }
    }
    None
}

fn has_uri_scheme(s: &str) -> bool {
    let bytes = s.as_bytes();
    let Some(colon) = bytes.iter().position(|&b| b == b':') else {
        return false;
    };
    if colon < 2 || !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    bytes[1..colon].iter().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

fn shell_execute(file: &str, params: Option<&str>) -> isize {
    let Some(f) = load_shell_exec() else {
        return 0;
    };
    let op_w = wide("open");
    let file_w = wide(file);
    let params_w = params.map(wide);
    let params_ptr = params_w.as_ref().map_or(null(), |v| v.as_ptr());
    unsafe { f(null_mut(), op_w.as_ptr(), file_w.as_ptr(), params_ptr, null(), SW_SHOWNORMAL) }
}

/// Launches an app, file, folder, or URL via native ShellExecuteW + Registry App Paths and brings its window forward.
pub fn open_target(spec_json: &str) -> Value {
    let Ok(spec) = serde_json::from_str::<Value>(spec_json) else {
        return err("bad open JSON");
    };
    let target = spec.get("target").and_then(Value::as_str).unwrap_or("").trim();
    if target.is_empty() {
        return err("missing target");
    }
    let app = spec.get("app").and_then(Value::as_str).unwrap_or("").trim();
    let prefer_focus = spec.get("preferFocus").and_then(Value::as_bool).unwrap_or(true);
    let mut want_procs: Vec<String> = Vec::new();
    let mut push_want = |s: &str| {
        let stem = strip_app_ext(s);
        if !stem.is_empty() && !want_procs.iter().any(|x| x == &stem) {
            want_procs.push(stem);
        }
    };

    let is_url = has_uri_scheme(target);
    let path = Path::new(target);
    let is_dir = !is_url && path.is_dir();
    let is_file = !is_url && !is_dir && path.is_file();
    let is_plain_app = !is_url && !is_dir && !is_file && app.is_empty() && !target.contains(['\\', '/', ':']);

    let mut title_hint = String::new();
    if !app.is_empty() {
        push_want(app);
    } else if is_url {
        if let Some(ae) = assoc_exe_stem("https") {
            push_want(&ae);
        }
    } else if is_dir {
        push_want("explorer");
        if let Some(name) = path.file_name() {
            title_hint = name.to_string_lossy().into_owned();
        }
    } else if is_file {
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            if let Some(ae) = assoc_exe_stem(&format!(".{ext}")) {
                push_want(&ae);
            }
        }
        if let Some(stem) = path.file_stem() {
            title_hint = stem.to_string_lossy().into_owned();
        }
    } else {
        push_want(target);
    }
    if let Some(arr) = spec.get("aliases").and_then(Value::as_array) {
        for v in arr {
            if let Some(s) = v.as_str() {
                push_want(s);
            }
        }
    }

    unsafe {
        let _ = ffi::AllowSetForegroundWindow(0xFFFF_FFFFu32);
    }

    let matches_want = |w: &logic::Win| -> bool {
        let exe_low = w.exe.to_lowercase();
        if want_procs.iter().any(|p| exe_low == *p || logic::app_matches(&w.app, &w.exe, p)) {
            return true;
        }
        !title_hint.is_empty() && w.title.to_lowercase().contains(&title_hint.to_lowercase())
    };

    if is_plain_app && prefer_focus && !target.eq_ignore_ascii_case("explorer") {
        if let Some(existing) = win::windows().into_iter().find(|w| matches_want(w)) {
            let focused = win::bring_to_front(&existing);
            return json!({ "ok": true, "focused": focused, "reused": true });
        }
    }

    let before_fg = win::front_hwnd();
    let before_ids: HashSet<i64> = win::windows().into_iter().map(|w| w.id).collect();

    let mut rc = if !app.is_empty() {
        let params = format!("\"{}\"", target.replace('"', "\\\""));
        shell_execute(app, Some(&params))
    } else {
        shell_execute(target, None)
    };

    if rc <= 32 && is_plain_app {
        if let Some(ap_exe) = app_paths_lookup(target) {
            rc = shell_execute(&ap_exe, None);
        }
    }

    if rc <= 32 {
        if is_plain_app {
            return json!({ "ok": true, "launched": false, "fallback": "start_apps" });
        }
        return err(&format!("ShellExecuteW failed ({rc})"));
    }

    let mut did_focus = false;
    for i in 0..16 {
        sleep(Duration::from_millis(45));
        let cur_fg = win::front_hwnd();
        if !cur_fg.0.is_null() && cur_fg != before_fg && win::front_summary().is_some() {
            did_focus = true;
            break;
        }
        let now_wins = win::windows();
        let candidate = now_wins
            .iter()
            .find(|w| !before_ids.contains(&w.id) && matches_want(w))
            .or_else(|| {
                if !title_hint.is_empty() {
                    now_wins.iter().find(|w| w.title.to_lowercase().contains(&title_hint.to_lowercase()))
                } else {
                    None
                }
            })
            .or_else(|| now_wins.iter().find(|w| !before_ids.contains(&w.id)))
            .or_else(|| if i >= 2 { now_wins.iter().find(|w| matches_want(w)) } else { None });
        if let Some(w) = candidate {
            let h = win::hwnd(w.id);
            win::force_front(h);
            if win::front_hwnd() == h || win::front_pid() == Some(w.pid) {
                did_focus = true;
                break;
            }
        }
    }

    json!({ "ok": true, "launched": true, "focused": did_focus })
}

/// Locks the Windows session natively via `user32!LockWorkStation`.
pub fn lock_workstation() -> Value {
    if unsafe { ffi::LockWorkStation() } != 0 {
        json!({ "ok": true, "locked": true })
    } else {
        err("LockWorkStation failed")
    }
}
