// `act`: runs a list of steps in another app, like the act command in hands/main.swift, with the same steps, checks
// and messages. Whatever UI Automation can do happens without the cursor (press, select, set a value); real clicks,
// keys, typing and scrolling borrow the user's cursor and keyboard (with the same "borrow"/"return" progress
// events), then give them back when the run ends.
use crate::logic::*;
use crate::uia::*;
use crate::win::*;
use crate::progress;
use serde_json::{json, Value};
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};

fn ms(n: u64) {
    sleep(Duration::from_millis(n));
}

struct ClickSnap {
    front_pid: Option<u32>,
    front_title: String,
    focus_key: String,
    el_state: String,
    patch: Option<Vec<u8>>,
}

fn capture_click_snap(pt: Option<(f64, f64)>, el: Option<&windows::Win32::UI::Accessibility::IUIAutomationElement>) -> ClickSnap {
    let focus_key = focused()
        .map(|(el, pid, ct)| {
            let nm = unsafe { el.CurrentName().map(|n| n.to_string()).unwrap_or_default() };
            let r = live_rect(&el).map(|b| format!("{},{},{},{}", b.x.round() as i32, b.y.round() as i32, b.w.round() as i32, b.h.round() as i32)).unwrap_or_default();
            format!("{pid}|{ct}|{nm}|{r}")
        })
        .unwrap_or_default();
    let el_state = el.map(|e| format!("{}|{}", is_focused(e), value(e))).unwrap_or_default();
    let patch = pt.and_then(|(x, y)| crate::capture::patch_signature(x, y));
    ClickSnap {
        front_pid: front_pid(),
        front_title: front_title(),
        focus_key,
        el_state,
        patch,
    }
}

fn click_snap_changed(a: &ClickSnap, b: &ClickSnap) -> bool {
    if a.front_pid != b.front_pid || a.front_title != b.front_title || a.focus_key != b.focus_key || a.el_state != b.el_state {
        return true;
    }
    match (a.patch.as_deref(), b.patch.as_deref()) {
        (Some(pa), Some(pb)) => signature_diff(pa, pb) >= 0.012,
        _ => false,
    }
}

fn ocr_bounds(m: &Value) -> Option<Rect> {
    let b = m.get("bounds").and_then(Value::as_array).filter(|a| a.len() == 4)?;
    let (x, y, w, h) = (
        b[0].as_f64().unwrap_or(0.0),
        b[1].as_f64().unwrap_or(0.0),
        b[2].as_f64().unwrap_or(0.0),
        b[3].as_f64().unwrap_or(0.0),
    );
    (w > 0.0 && h > 0.0).then_some(Rect::new(x, y, w, h))
}

// ---------- input ----------

fn send(inputs: &[INPUT]) {
    unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
}
fn key_input(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, ..Default::default() } } }
}
fn mouse_input(flags: MOUSE_EVENT_FLAGS, data: i32) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { mouseData: data as _, dwFlags: flags, ..Default::default() } } }
}

fn send_combo_raw(mods: u8, vk: u16) {
    let mod_keys: Vec<u16> = [(crate::logic::MOD_CTRL, 0x11), (crate::logic::MOD_SHIFT, 0x10), (crate::logic::MOD_ALT, 0x12), (crate::logic::MOD_WIN, 0x5B)].iter().filter(|m| mods & m.0 != 0).map(|m| m.1).collect();
    let ext = if is_extended(vk) { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) };
    let mut seq: Vec<INPUT> = mod_keys.iter().map(|&m| key_input(m, 0, KEYBD_EVENT_FLAGS(0))).collect();
    seq.push(key_input(vk, 0, ext));
    seq.push(key_input(vk, 0, ext | KEYEVENTF_KEYUP));
    seq.extend(mod_keys.iter().rev().map(|&m| key_input(m, 0, KEYEVENTF_KEYUP)));
    send(&seq);
}

pub fn press_combo(mods: u8, vk: u16) {
    send_combo_raw(mods, vk);
    ms(if B.lock().unwrap().fast { 10 } else { 50 });
}

/// Sends a single virtual-key tap immediately (no sleeps; used only for allowlisted safe media/volume VKs).
pub fn send_vk(vk: u16) {
    let ext = if is_extended(vk) { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) };
    send(&[key_input(vk, 0, ext), key_input(vk, 0, ext | KEYEVENTF_KEYUP)]);
}

/// "cmd+a", "shift+tab", "return", "*" (cmd is Ctrl).
pub fn press_key(combo: &str) -> bool {
    match parse_combo(combo) {
        Some((m, k)) => {
            press_combo(m, k);
            true
        }
        None => false,
    }
}

/// Types text as characters (any language); batches printable chars in fast mode except in WinUI Notepad.
pub fn type_text_for(s: &str, fast: bool, notepad: bool) {
    if !fast || notepad {
        for ch in s.chars() {
            match ch {
                '\r' => {}
                '\n' | '\t' => press_combo(0, if ch == '\n' { 0x0D } else { 0x09 }),
                _ => {
                    let strokes: Vec<INPUT> = unicode_strokes(ch).into_iter().map(|(unit, up)| key_input(0, unit, if up { KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } else { KEYEVENTF_UNICODE })).collect();
                    send(&strokes);
                    // The WinUI Notepad on Windows 11 garbles characters that arrive in one big burst.
                    ms(8);
                }
            }
        }
        return;
    }
    let mut batch: Vec<INPUT> = Vec::with_capacity(128);
    for ch in s.chars() {
        match ch {
            '\r' => {}
            '\n' | '\t' => {
                if !batch.is_empty() {
                    send(&batch);
                    batch.clear();
                    ms(1);
                }
                send_combo_raw(0, if ch == '\n' { 0x0D } else { 0x09 });
                ms(1);
            }
            _ => {
                for (unit, up) in unicode_strokes(ch) {
                    batch.push(key_input(0, unit, if up { KEYEVENTF_UNICODE | KEYEVENTF_KEYUP } else { KEYEVENTF_UNICODE }));
                }
                if batch.len() >= 128 {
                    send(&batch);
                    batch.clear();
                    ms(1);
                }
            }
        }
    }
    if !batch.is_empty() {
        send(&batch);
        ms(1);
    }
}

pub fn move_to(x: f64, y: f64) {
    let (px, py) = pt_to_px(x, y);
    let _ = unsafe { SetCursorPos(px, py) };
    B.lock().unwrap().last_cursor = Some((px, py));
}

pub fn click(x: f64, y: f64) {
    let gap = if B.lock().unwrap().fast { 8 } else { 40 };
    move_to(x, y);
    ms(gap);
    send(&[mouse_input(MOUSEEVENTF_LEFTDOWN, 0)]);
    ms(gap);
    send(&[mouse_input(MOUSEEVENTF_LEFTUP, 0)]);
    ms(gap);
}

fn mouse_button_flags(btn: &str) -> (MOUSE_EVENT_FLAGS, MOUSE_EVENT_FLAGS) {
    match btn {
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
    }
}

fn mouse_move_rel(dx: i32, dy: i32) {
    send(&[INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx, dy, dwFlags: MOUSEEVENTF_MOVE, ..Default::default() },
        },
    }]);
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) }.is_ok() {
        B.lock().unwrap().last_cursor = Some((p.x, p.y));
    }
}

pub fn click_btn(x: f64, y: f64, btn: &str) {
    let gap = if B.lock().unwrap().fast { 8 } else { 40 };
    match btn {
        "right" => {
            move_to(x, y);
            ms(gap);
            send(&[mouse_input(MOUSEEVENTF_RIGHTDOWN, 0)]);
            ms(gap);
            send(&[mouse_input(MOUSEEVENTF_RIGHTUP, 0)]);
            ms(gap);
        }
        "middle" => {
            move_to(x, y);
            ms(gap);
            send(&[mouse_input(MOUSEEVENTF_MIDDLEDOWN, 0)]);
            ms(gap);
            send(&[mouse_input(MOUSEEVENTF_MIDDLEUP, 0)]);
            ms(gap);
        }
        "double" => {
            move_to(x, y);
            ms(gap);
            send(&[mouse_input(MOUSEEVENTF_LEFTDOWN, 0), mouse_input(MOUSEEVENTF_LEFTUP, 0)]);
            ms(30);
            send(&[mouse_input(MOUSEEVENTF_LEFTDOWN, 0), mouse_input(MOUSEEVENTF_LEFTUP, 0)]);
            ms(gap);
        }
        _ => click(x, y),
    }
}

/// Turns the wheel at a spot: notches up (positive) or down, and right (positive) or left.
pub fn wheel(x: f64, y: f64, dy: i32, dx: i32) {
    move_to(x, y);
    ms(if B.lock().unwrap().fast { 10 } else { 30 });
    if dy != 0 {
        send(&[mouse_input(MOUSEEVENTF_WHEEL, dy * 120)]);
    }
    if dx != 0 {
        send(&[mouse_input(MOUSEEVENTF_HWHEEL, dx * 120)]);
    }
}

/// Fast key chord on the front window with HANDS_OFF safety check and zero UIA tree walks.
pub fn run_key_fast(combo: &str) -> Value {
    if let Some(name) = front_hands_off() {
        return json!({ "ok": false, "error": format!("Blocked for safety: {name} is in front, and I never type or click in it.") });
    }
    let Some((mods, vk)) = parse_combo(combo) else {
        return json!({ "ok": false, "error": format!("unknown key {combo}") });
    };
    send_combo_raw(mods, vk);
    ms(8);
    json!({ "ok": true, "key": combo })
}

/// Fast wheel scroll on the front window with HANDS_OFF checks, cursor restore, and zero UIA walks.
pub fn run_scroll_fast(dir: &str, amount: i32) -> Value {
    if let Some(name) = front_hands_off() {
        return json!({ "ok": false, "error": format!("Blocked for safety: {name} is in front, and I never scroll in it.") });
    }
    let h = front_hwnd();
    let r = if !h.0.is_null() { px_to_pt(frame_px(h)) } else { primary().pt() };
    let area = if r.w > 10.0 && r.h > 10.0 { r } else { primary().pt() };
    let (cx, cy) = (area.mid_x(), area.mid_y());
    if let Some(name) = window_at(cx, cy).and_then(|u| hands_off(&u.exe)) {
        return json!({ "ok": false, "error": format!("Blocked for safety: that spot is on {name}, and I never scroll in it.") });
    }
    let (dy, dx) = match dir.to_lowercase().as_str() {
        "up" => (1, 0),
        "left" => (0, -1),
        "right" => (0, 1),
        _ => (-1, 0),
    };
    let count = amount.clamp(1, 30);
    let mut saved = POINT::default();
    let has_saved = unsafe { GetCursorPos(&mut saved) }.is_ok();
    let (px, py) = pt_to_px(cx, cy);
    let _ = unsafe { SetCursorPos(px, py) };
    ms(8);
    let mut evs = Vec::with_capacity(2);
    if dy != 0 {
        evs.push(mouse_input(MOUSEEVENTF_WHEEL, dy * count * 120));
    }
    if dx != 0 {
        evs.push(mouse_input(MOUSEEVENTF_HWHEEL, dx * count * 120));
    }
    send(&evs);
    ms(8);
    if has_saved {
        let mut cur = POINT::default();
        if unsafe { GetCursorPos(&mut cur) }.is_ok() && !user_moved_mouse((px, py), (cur.x, cur.y), 40) {
            let _ = unsafe { SetCursorPos(saved.x, saved.y) };
        }
    }
    json!({ "ok": true, "direction": dir, "amount": count })
}

/// Fast global click with HANDS_OFF checks, cursor restore, and zero UIA walks.
pub fn run_click_fast(x: f64, y: f64) -> Value {
    if let Some(name) = front_hands_off() {
        return json!({ "ok": false, "error": format!("Blocked for safety: {name} is in front, and I never click in it.") });
    }
    if let Some(name) = window_at(x, y).and_then(|u| hands_off(&u.exe)) {
        return json!({ "ok": false, "error": format!("Blocked for safety: that spot is on {name}, and I never click in it.") });
    }
    let mut saved = POINT::default();
    let has_saved = unsafe { GetCursorPos(&mut saved) }.is_ok();
    let (px, py) = pt_to_px(x, y);
    let _ = unsafe { SetCursorPos(px, py) };
    ms(8);
    send(&[mouse_input(MOUSEEVENTF_LEFTDOWN, 0)]);
    ms(8);
    send(&[mouse_input(MOUSEEVENTF_LEFTUP, 0)]);
    ms(8);
    if has_saved {
        let mut cur = POINT::default();
        if unsafe { GetCursorPos(&mut cur) }.is_ok() && !user_moved_mouse((px, py), (cur.x, cur.y), 40) {
            let _ = unsafe { SetCursorPos(saved.x, saved.y) };
        }
    }
    json!({ "ok": true, "x": x, "y": y })
}

// ---------- borrowing the real cursor ----------

struct Borrow {
    /// Background mode (the default; JARVIS_BG=0 turns it off): the target app stays behind until a step needs the
    /// real cursor or keyboard.
    bg: bool,
    fast: bool,
    keep_front: bool,
    win: Option<Win>,
    fg_active: bool,
    saved: Option<(POINT, isize)>,
    last_cursor: Option<(i32, i32)>,
    used_real: bool,
    user_busy: bool,
}
static B: Mutex<Borrow> = Mutex::new(Borrow { bg: true, fast: false, keep_front: false, win: None, fg_active: false, saved: None, last_cursor: None, used_real: false, user_busy: false });

/// True when the user physically moved the mouse away from where Jarvis last placed it.
fn check_user_override() -> bool {
    let expected = {
        let b = B.lock().unwrap();
        if !b.fg_active {
            return false;
        }
        b.last_cursor
    };
    let Some(exp) = expected else { return false };
    let mut p = POINT::default();
    if unsafe { GetCursorPos(&mut p) }.is_err() {
        return false;
    }
    if user_moved_mouse(exp, (p.x, p.y), 40) {
        let mut b = B.lock().unwrap();
        // Never yank the cursor back if the user took control.
        b.saved = None;
        b.last_cursor = None;
        b.fg_active = false;
        progress(json!({ "ev": "user_override" }));
        return true;
    }
    false
}

fn idle_ms() -> u32 {
    let mut li = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    if !unsafe { GetLastInputInfo(&mut li) }.as_bool() {
        return u32::MAX;
    }
    unsafe { GetTickCount() }.wrapping_sub(li.dwTime)
}

/// Makes sure this run has the real cursor and keyboard. The first time: tell the user (the Sidekick says so), and
/// if they're using the mouse or keyboard give them a moment to let go; if they keep going, don't take over (false).
fn take_real() -> bool {
    let fast = {
        let b = B.lock().unwrap();
        if !b.bg || b.fg_active {
            return true;
        }
        b.fast
    };
    B.lock().unwrap().used_real = true;
    progress(json!({ "ev": "borrow" }));
    let need_idle = if fast { 60 } else { 1000 };
    if !fast {
        ms(900);
    }
    let until = Instant::now() + Duration::from_secs(if fast { 2 } else { 8 });
    while idle_ms() < need_idle {
        if Instant::now() > until {
            progress(json!({ "ev": "return" }));
            B.lock().unwrap().user_busy = true;
            return false;
        }
        ms(if fast { 15 } else { 100 });
    }
    let mut p = POINT::default();
    let _ = unsafe { GetCursorPos(&mut p) };
    let mut b = B.lock().unwrap();
    b.saved = Some((p, front_hwnd().0 as isize));
    b.last_cursor = Some((p.x, p.y));
    b.fg_active = true;
    true
}

/// Gives the cursor and the front app back, if a step borrowed them.
pub fn give_back() {
    let (saved, win, keep_front) = {
        let mut b = B.lock().unwrap();
        b.fg_active = false;
        b.last_cursor = None;
        let kf = b.keep_front;
        b.keep_front = false;
        (b.saved.take(), b.win.clone(), kf)
    };
    let (Some((p, fg)), Some(w)) = (saved, win) else { return };
    let fg = HWND(fg as *mut std::ffi::c_void);
    let _ = unsafe { SetCursorPos(p.x, p.y) };
    let pid = pid_of(fg);
    let cur = front_pid();
    let third_app_opened = cur.is_some_and(|c| c != pid && c != w.pid);
    if !keep_front && !third_app_opened && !fg.0.is_null() && pid != w.pid && !is_jarvis(pid, &proc_names(pid).1) {
        force_front(fg);
    }
    progress(json!({ "ev": "return" }));
}

// ---------- the run ----------

const FIELD_CTS: [i32; 3] = [CT_EDIT, CT_COMBOBOX, CT_DOCUMENT];
const DROP_CTS: [i32; 4] = [CT_COMBOBOX, CT_SPLITBUTTON, CT_EDIT, CT_BUTTON];

struct Ctx {
    w: Win,
    target: String,
    controls: Vec<(Node, Value)>,
    controls_loaded: bool,
    tree_cache: Option<Tree>,
    fast: bool,
    done: Vec<String>,
    i: usize,
    clicked_spot: bool,
    switched: bool,
    ocr_tried: bool,
}

fn s_str<'a>(s: &'a Value, k: &str) -> Option<&'a str> {
    s.get(k).and_then(Value::as_str)
}
fn label_of(info: &Value) -> String {
    info["label"].as_str().unwrap_or("").to_string()
}
fn prefix(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
fn center(r: &Rect) -> (f64, f64) {
    (r.mid_x(), r.mid_y())
}
fn page_lines(w: &Win, cap: usize) -> Vec<String> {
    page_text(Tree::of_window(w).scan_text(w.r).0, cap)
}

impl Ctx {
    fn invalidate_tree(&mut self) {
        self.tree_cache = None;
        self.controls_loaded = false;
    }
    fn ensure_controls(&mut self) {
        if !self.controls_loaded {
            let tree = self.tree_cache.take().unwrap_or_else(|| Tree::of_window(&self.w));
            self.controls = tree.walk(self.w.r, 260);
            self.tree_cache = Some(tree);
            self.controls_loaded = true;
        }
    }
    fn n(&self) -> usize {
        self.i + 1
    }
    fn busy(&self) -> String {
        format!("Step {}: needs the real mouse, but the user was typing or using the mouse, so I didn't take over (their keys would have gone into {}). Nothing after it ran. Tell them, and offer to finish when they're free.", self.n(), self.w.app)
    }
    fn stop_json(&self, msg: String) -> Value {
        let mut o = json!({ "ok": false, "error": msg, "done": self.done });
        if self.ocr_tried {
            o["ocr_tried"] = true.into();
        }
        o
    }
    fn hint_controls(&self, query: &str) -> String {
        if !self.controls_loaded || self.controls.is_empty() {
            return String::new();
        }
        let vals: Vec<Value> = self.controls.iter().map(|c| c.1.clone()).collect();
        let list = suggest_controls(&vals, query, 10);
        if list.is_empty() {
            String::new()
        } else {
            format!("\nVisible controls: {}", list.join(", "))
        }
    }
    fn done_hint(&self) -> String {
        if self.done.is_empty() {
            String::new()
        } else {
            format!("\nCompleted so far: {}", self.done.join(", "))
        }
    }
    fn tree(&self) -> Tree {
        Tree::of_window(&self.w)
    }
    fn el(&self, s: &Value) -> Option<(Node, Value)> {
        let id = s.get("id").and_then(Value::as_i64)?;
        (id >= 1 && id as usize <= self.controls.len()).then(|| self.controls[id as usize - 1].clone())
    }
    /// The real cursor, with the target app in front.
    fn real(&self) -> Result<(), String> {
        if !take_real() {
            return Err(self.busy());
        }
        if !bring_to_front(&self.w) {
            return Err(format!("Step {}: Couldn't bring {} to the front, so nothing was typed or clicked. Ask the user to click its window once, then try again.", self.n(), self.w.app));
        }
        Ok(())
    }
    fn real_click_btn(&self, x: f64, y: f64, btn: &str) -> Result<(), String> {
        if let Some(name) = window_at(x, y).and_then(|u| hands_off(&u.exe)) {
            return Err(format!("Blocked for safety: that spot is on {name}, and I never click in it."));
        }
        self.real()?;
        click_btn(x, y, btn);
        Ok(())
    }
    fn real_click(&self, x: f64, y: f64) -> Result<(), String> {
        self.real_click_btn(x, y, "left")
    }
    /// Presses an element, or clicks its middle if it can't be pressed. Scrolls it into view first.
    fn activate(&self, e: &Node) -> Result<(), String> {
        scroll_into_view(&e.el);
        if press(&e.el) {
            return Ok(());
        }
        match live_rect(&e.el).or(e.r) {
            Some(f) => self.real_click(f.mid_x(), f.mid_y()),
            None => Ok(()),
        }
    }

    fn emit_step(&self, what: &str, e: Option<&Node>, at: Option<(f64, f64)>, label: &str, text: Option<&str>) {
        let mut d = json!({ "ev": "step", "i": self.i, "do": what, "label": prefix(label, 60) });
        if let Some(f) = e.and_then(|e| live_rect(&e.el).or(e.r)) {
            d["bounds"] = json!(f.ints());
        } else if let Some((x, y)) = at {
            d["bounds"] = json!([x as i64 - 6, y as i64 - 6, 12, 12]);
        }
        if let Some(t) = text {
            let secure = e.is_some_and(|e| e.password);
            d["text"] = if secure { "•".repeat(t.chars().count().min(24)) } else { prefix(t, 80) }.into();
            if secure {
                d["secure"] = true.into();
            }
        }
        progress(d);
    }

    /// Puts the cursor in a field, replaces its text and reads back what it shows. A native field takes the value
    /// directly; a web page's (or one that refuses) gets real keystrokes, and only once it really has focus.
    fn type_into(&self, e: &Node, text: &str) -> (bool, String) {
        if let Some(f) = live_rect(&e.el) {
            if !self.w.r.contains(f.mid_x(), f.mid_y().min(f.y + 12.0)) {
                scroll_into_view(&e.el);
                ms(if self.fast { 80 } else { 300 });
            }
        }
        focus(&e.el);
        ms(if self.fast { 25 } else { 80 });
        if !e.web && set_value(&e.el, text) && value(&e.el) == text {
            return (true, text.to_string());
        }
        if self.real().is_err() {
            return (false, readable_value(&e.el).unwrap_or_default());
        }
        if let Some(f) = live_rect(&e.el) {
            click(f.mid_x(), if f.h <= 120.0 { f.mid_y() } else { f.y + (f.h * 0.25).min(24.0) });
        }
        ms(if self.fast { 25 } else { 80 });
        let here = is_focused(&e.el)
            || focused().is_some_and(|(f, _, _)| same(&f, &e.el) || live_rect(&f).zip(live_rect(&e.el)).is_some_and(|(a, b)| a.intersects(&b)));
        if !here {
            return (false, readable_value(&e.el).unwrap_or_default());
        }
        press_key("ctrl+a");
        type_text_for(text, self.fast, self.w.exe.eq_ignore_ascii_case("notepad"));
        ms(if self.fast { 40 } else { 120 });
        (true, readable_value(&e.el).unwrap_or_default())
    }

    /// The field a form label names: one whose own label or help text matches, else the field nearest the visible
    /// label text (to its right on the same row, or just below it).
    fn field_for(&mut self, name: &str, cts: &[i32]) -> Option<(Node, Value)> {
        let q = fold(name);
        if q.is_empty() {
            return None;
        }
        let fits = |c: &&(Node, Value)| if cts == FIELD_CTS { c.0.is_field() } else { cts.contains(&c.0.ct) };
        let off = |c: &(Node, Value)| c.1["offscreen"].as_bool() == Some(true);
        let names = |c: &(Node, Value)| -> Vec<String> {
            let l = label_of(&c.1);
            let base = l.split(" (").next().unwrap_or(&l).to_string();
            [l.clone(), base, c.0.help.clone(), c.0.name.clone()].iter().map(|s| fold(s)).filter(|s| !s.is_empty()).collect()
        };
        let direct = {
            let cands: Vec<&(Node, Value)> = self.controls.iter().filter(fits).filter(|c| !off(c)).chain(self.controls.iter().filter(fits).filter(|c| off(c))).collect();
            cands
                .iter()
                .find(|c| names(c).contains(&q))
                .or_else(|| cands.iter().find(|c| names(c).iter().any(|n| n.starts_with(&q) || (q.starts_with(n.as_str()) && n.chars().count() >= 4))))
                .or_else(|| cands.iter().find(|c| names(c).iter().any(|n| match_score(n, &q) <= 1)))
                .map(|c| (**c).clone())
        };
        if direct.is_some() {
            return direct;
        }
        if self.tree_cache.is_none() {
            self.tree_cache = Some(Tree::of_window(&self.w));
        }
        let lab = self
            .tree_cache
            .as_ref()
            .unwrap()
            .find_text(self.w.r, name, true, 8)
            .into_iter()
            .find(|m| whole_match(m.1["match"].as_str().unwrap_or(""), m.1["text"].as_str().unwrap_or(""), name))?;
        let l = lab.0.r?;
        let cands: Vec<&(Node, Value)> = self.controls.iter().filter(fits).filter(|c| !off(c)).chain(self.controls.iter().filter(fits).filter(|c| off(c))).collect();
        // A field on the label's own row beats one below it; "below" means stacked under the label (same left edge).
        let (mut row, mut under): (Option<(f64, &(Node, Value))>, Option<(f64, &(Node, Value))>) = (None, None);
        for c in &cands {
            let Some(f) = c.0.r else { continue };
            if f.x >= l.mid_x() && f.y <= l.mid_y() && f.max_y() >= l.mid_y() && f.x - l.max_x() < 500.0 {
                let d = f.x - l.max_x();
                if row.is_none_or(|r| d < r.0) {
                    row = Some((d, c));
                }
            } else if f.y >= l.y + 2.0 && f.y - l.max_y() <= 60.0 && (f.x - l.x).abs() <= 60.0 {
                let d = f.y - l.max_y();
                if under.is_none_or(|u| d < u.0) {
                    under = Some((d, c));
                }
            }
        }
        row.or(under).map(|r| r.1.clone())
    }

    fn anchor(&self, tree: &Tree, near: &str) -> Option<Rect> {
        tree.find_text(self.w.r, near, true, 8).first().and_then(|m| m.0.r)
    }

    /// Visible text isn't there, but it may be further down the page: scroll the best match into view.
    fn scroll_to_text(&self, tree: &Tree, q: &str) -> bool {
        let Some((e, _)) = tree.find_text(self.w.r, q, true, 8).into_iter().find(|m| {
            whole_match(m.1["match"].as_str().unwrap_or(""), m.1["text"].as_str().unwrap_or(""), q) && !m.0.r.is_some_and(|f| self.w.r.intersects(&f))
        }) else {
            return false;
        };
        let mut cur = tree.index_of(&e.el);
        for _ in 0..4 {
            let Some(c) = cur else { break };
            if scroll_into_view(&tree.nodes[c].el) {
                ms(350);
                return true;
            }
            cur = tree.nodes[c].parent;
        }
        false
    }

    /// Trees for the window and the app's pop-ups (open dropdown lists and menus often live in their own windows).
    fn trees_with_popups(&self) -> Vec<Tree> {
        let mut out = vec![self.tree()];
        for h in popups_of(self.w.pid) {
            if h.0 as isize as i64 == self.w.id {
                continue;
            }
            if let Ok(root) = unsafe { uia().a.ElementFromHandle(h) } {
                out.push(Tree::read(&root, 4000));
            }
        }
        out
    }

    /// A menu item or list option with this text in the window or its pop-ups. Exact text first, then text that
    /// starts with it.
    fn find_option(&self, option: &str, excluding: &Node) -> Option<Node> {
        let q = fold(option);
        let roles = [CT_MENUITEM, CT_TEXT, CT_DATAITEM, CT_LISTITEM, CT_BUTTON, CT_RADIO, CT_HYPERLINK, CT_GROUP, CT_TREEITEM, CT_CUSTOM];
        let mut prefix: Option<Node> = None;
        for t in self.trees_with_popups() {
            let ex = t.index_of(&excluding.el);
            let mut skip = vec![false; t.nodes.len()];
            for (i, n) in t.nodes.iter().enumerate() {
                let up = n.parent.is_some_and(|p| skip[p]);
                // The menu bar isn't a dropdown's options, nor is the text the dropdown itself shows.
                skip[i] = up || n.ct == CT_MENUBAR;
                let inside_ex = ex.is_some_and(|x| {
                    let mut c = n.parent;
                    while let Some(p) = c {
                        if p == x {
                            return true;
                        }
                        c = t.nodes[p].parent;
                    }
                    false
                });
                if skip[i] || Some(i) == ex || (inside_ex && n.ct == CT_EDIT) || !roles.contains(&n.ct) {
                    continue;
                }
                for txt in [&n.name, &n.value, &n.help].map(|s| fold(s)).into_iter().filter(|s| !s.is_empty()) {
                    if txt == q {
                        return Some(n.clone());
                    }
                    if prefix.is_none() && txt.starts_with(&q) && txt.chars().count() <= q.chars().count() + 25 {
                        prefix = Some(n.clone());
                    }
                }
            }
        }
        prefix
    }

    /// The list a dropdown opened: the on-screen list, menu or table nearest below the dropdown (or above it).
    fn open_list(&self, near: Rect) -> Option<Node> {
        let mut best: Option<(f64, Node)> = None;
        for t in self.trees_with_popups() {
            for n in &t.nodes {
                if let (true, Some(f)) = ([CT_LIST, CT_MENU, CT_TABLE, CT_TREE].contains(&n.ct), n.r) {
                    if f.h > 20.0 && (f.intersects(&self.w.r) || t.nodes.first().is_some_and(|r| r.r == n.r)) {
                        let d = (f.y - near.max_y()).abs() + (f.x - near.x).abs() * 0.5;
                        if best.as_ref().is_none_or(|b| d < b.0) {
                            best = Some((d, n.clone()));
                        }
                    }
                }
            }
        }
        best.map(|b| b.1)
    }

    fn option_in(list: &Node, q: &str) -> Option<Node> {
        let t = Tree::read(&list.el, 3000);
        let mut prefix = None;
        for n in &t.nodes {
            let texts: Vec<String> = [&n.name, &n.value, &n.help].map(|s| fold(s)).into_iter().collect();
            if texts.iter().any(|t| t == q) {
                return Some(n.clone());
            }
            if prefix.is_none() && texts.iter().any(|t| t.starts_with(q) && t.chars().count() <= q.chars().count() + 25) {
                prefix = Some(n.clone());
            }
        }
        prefix
    }

    /// Scrolls an open list a screenful at a time, down to its end and then back up, until the option shows up.
    /// Works for long lists and virtualized ones, where rows out of view don't exist until scrolled to.
    fn scroll_list_for(&self, list: &Node, option: &str) -> Result<Option<Node>, String> {
        let q = fold(option);
        if let Some(o) = Self::option_in(list, &q) {
            return Ok(Some(o));
        }
        self.real()?;
        let deadline = Instant::now() + Duration::from_secs(20);
        for dir in [-1, 1] {
            let (mut last, mut same) = (String::new(), 0);
            while Instant::now() < deadline {
                if let Some(o) = Self::option_in(list, &q) {
                    return Ok(Some(o));
                }
                let t = Tree::read(&list.el, 3000);
                let rows: Vec<&Node> = t.nodes.first().map(|r| r.kids.iter().map(|&k| &t.nodes[k]).filter(|n| n.r.is_some_and(|f| f.intersects(&self.w.r) || list.r.is_some_and(|l| l.intersects(&f)))).collect()).unwrap_or_default();
                let Some(bx) = rows.iter().filter_map(|n| n.r).reduce(|a, b| a.union(&b)) else { return Ok(None) };
                if bx.h <= 4.0 {
                    return Ok(None);
                }
                let sig = rows.iter().map(|n| fold(&n.name)).collect::<Vec<_>>().join("|");
                if sig == last {
                    same += 1;
                    if same >= 2 {
                        break;
                    }
                } else {
                    same = 0;
                }
                last = sig;
                // Most of a screenful, so a virtualized list never skips rows between looks.
                let notches = ((bx.h * 0.7) / 40.0).max(1.0) as i32;
                wheel(bx.mid_x(), bx.mid_y(), dir * notches, 0);
                ms(70);
            }
        }
        Ok(Self::option_in(list, &q))
    }

    fn page_sig(&self) -> String {
        let cur = resolve(&self.target).unwrap_or_else(|| self.w.clone());
        format!("{}|{}#", cur.id, cur.title)
            + &Tree::of_window_cap(&cur, 2500)
                .walk(cur.r, 200)
                .iter()
                .map(|c| format!("{}|{}", c.1["role"].as_str().unwrap_or(""), label_of(&c.1)))
                .collect::<Vec<_>>()
                .join(";")
    }

    fn step(&mut self, s: &Value, what: &str, sig_before: &mut Option<String>, early: &[usize], need_refresh: bool) -> Result<(), String> {
        // Earlier steps may have moved the plan's window, or closed it and opened another (Ctrl+N over a dialog):
        // text was looked for inside the old window's rectangle. Step 0 already resolved the window.
        if what != "wait" && self.i > 0 {
            if let Some(cur) = current_window(&windows(), &self.w) {
                let moved = cur.id != self.w.id;
                B.lock().unwrap().win = Some(cur.clone());
                self.w = cur;
                if moved {
                    self.switched = true;
                    self.invalidate_tree();
                    if need_refresh || matches!(what, "focus" | "click" | "set" | "press_button" | "fill" | "choose" | "click_text") {
                        self.ensure_controls();
                    }
                }
            }
        }
        let n = self.n();
        let confirmed = s.get("confirmed").and_then(Value::as_bool) == Some(true);
        match what {
            "focus" | "click" | "set" | "press_button" => {
                self.ensure_controls();
                let Some((e, info)) = self.el(s) else {
                    let bad_id = s.get("id").map_or("?".into(), |v| v.to_string());
                    return Err(format!("Step {n}: no control with id {bad_id}. Call read_window again.{}{}", self.done_hint(), self.hint_controls("")));
                };
                let label = label_of(&info);
                let pressing = what == "click" || what == "press_button";
                let btn = s_str(s, "button").unwrap_or("left").to_lowercase();
                self.emit_step(what, Some(&e), None, &label, if what == "set" { s_str(s, "text") } else { None });
                if pressing && risky(&label) && !confirmed {
                    return Err(format!("Stopped before clicking \"{label}\": it could delete, pay, send or sign out, and the user hasn't said yes to that. Tell them, and let them click it themselves."));
                }
                let or = |d: &str| if label.is_empty() { d.to_string() } else { label.clone() };
                if what == "set" {
                    let text = s_str(s, "text").unwrap_or("");
                    if !self.type_into(&e, text).0 {
                        if B.lock().unwrap().user_busy {
                            return Err(self.busy());
                        }
                        return Err(format!("Step {n}: couldn't put the cursor in \"{}\", so nothing was typed.", or("that field")));
                    }
                    self.done.push(format!("set {}", or(&format!("field {}", info["id"]))));
                } else if what == "focus" {
                    focus(&e.el);
                    self.done.push(format!("focused {}", or("field")));
                } else if btn != "left" {
                    scroll_into_view(&e.el);
                    let Some(f) = live_rect(&e.el).or(e.r) else {
                        return Err(format!("Step {n}: couldn't find screen bounds for \"{}\".", or("control")));
                    };
                    self.real_click_btn(f.mid_x(), f.mid_y(), &btn)?;
                    self.done.push(format!("{btn}-clicked {}", or("control")));
                } else if e.is_field() {
                    // "Pressing" a text box doesn't put the cursor in it: focus it so typing lands there.
                    focus(&e.el);
                    self.done.push(format!("clicked {}", or("field")));
                } else if e.web && [CT_TEXT, CT_GROUP, CT_CUSTOM, CT_IMAGE, CT_LISTITEM, CT_TABITEM].contains(&e.ct) {
                    scroll_into_view(&e.el);
                    if let Some(f) = live_rect(&e.el).or(e.r).filter(|r| self.w.r.intersects(r)) {
                        self.real_click_btn(f.mid_x(), f.mid_y(), "left")?;
                    } else if !press(&e.el) {
                        if let Some(f) = live_rect(&e.el).or(e.r) {
                            self.real_click(f.mid_x(), f.mid_y())?;
                        }
                    }
                    self.done.push(format!("clicked {}", or("control")));
                } else {
                    let click_pt = live_rect(&e.el).or(e.r).map(|f| (f.mid_x(), f.mid_y()));
                    let can_verify = !risky(&label)
                        && front_pid() == Some(self.w.pid)
                        && click_pt.is_some_and(|(x, y)| window_at(x, y).is_some_and(|u| u.pid == self.w.pid));
                    let before_snap = can_verify.then(|| capture_click_snap(click_pt, Some(&e.el)));
                    let mut correction = "";
                    if !press(&e.el) {
                        if let Some(f) = live_rect(&e.el).or(e.r) {
                            self.real_click(f.mid_x(), f.mid_y())?;
                        }
                    } else if let Some(before) = before_snap {
                        ms(if self.fast { 45 } else { 90 });
                        let after_snap = capture_click_snap(click_pt, Some(&e.el));
                        if !click_snap_changed(&before, &after_snap) {
                            scroll_into_view(&e.el);
                            if let Some(f) = live_rect(&e.el).or(e.r) {
                                self.real_click_btn(f.mid_x(), f.mid_y(), &btn)?;
                                correction = " (self-corrected via real click)";
                            }
                        }
                    }
                    self.done.push(format!("clicked {}{correction}", or("control")));
                }
                if pressing {
                    self.invalidate_tree();
                }
                if need_refresh || !self.fast {
                    ms(if self.fast { 35 } else { 150 });
                    if pressing {
                        self.ensure_controls();
                    }
                }
            }
            "click_text" => {
                self.clicked_spot = false;
                self.ensure_controls();
                let q = s_str(s, "text").unwrap_or("").to_string();
                let btn = s_str(s, "button").unwrap_or("left").to_lowercase();
                let near_opt = s_str(s, "near").filter(|n| !n.is_empty()).map(str::to_string);
                let mut tree = self.tree_cache.take().unwrap_or_else(|| Tree::of_window(&self.w));
                // A checkbox or radio by its label: press the control itself; clicking the words doesn't always tick it.
                let boxes: Vec<(Node, Value)> = self.controls.iter().filter(|c| [CT_CHECKBOX, CT_RADIO].contains(&c.0.ct) && fold(&label_of(&c.1)) == fold(&q) && c.1["offscreen"].as_bool() != Some(true)).cloned().collect();
                let mut hit: Option<(Node, String)> = None;
                let mut opened = String::new();
                let mut uia_anchor: Option<Rect> = None;
                if let Some(b) = boxes.iter().find(|b| b.0.web) {
                    hit = Some((b.0.clone(), label_of(&b.1)));
                } else if let Some(near) = near_opt.as_deref() {
                    // Many matches (a "Reply" under every post): the one that goes with the near text.
                    uia_anchor = self.anchor(&tree, near);
                    if let Some(a) = uia_anchor {
                        let all: Vec<(Node, Value)> = tree.find_text(self.w.r, &q, true, 200).into_iter().filter(|m| click_match(m.1["match"].as_str().unwrap_or(""))).collect();
                        let best = all.first().map(|m| m.1["match"].clone());
                        let same: Vec<&(Node, Value)> = all.iter().filter(|m| Some(&m.1["match"]) == best.as_ref()).collect();
                        let rects: Vec<Rect> = same.iter().map(|m| m.0.r.unwrap_or_default()).collect();
                        if let Some(k) = nearest_after(&a, &rects) {
                            hit = Some((same[k].0.clone(), same[k].1["text"].as_str().unwrap_or(&q).to_string()));
                            if !rects[k].is_empty() && !self.w.r.contains(rects[k].mid_x(), rects[k].mid_y()) {
                                scroll_into_view(&same[k].0.el);
                                ms(if self.fast { 80 } else { 300 });
                            }
                        }
                    }
                } else {
                    let first = |t: &Tree| t.find_text_ranked(self.w.r, &q, false, 8, true).into_iter().find(|m| click_match(m.1["match"].as_str().unwrap_or(""))).map(|m| (m.0, m.1["text"].as_str().unwrap_or("").to_string()));
                    hit = first(&tree);
                    if let Some(b) = boxes.first() {
                        if hit.as_ref().is_none_or(|h| !h.0.web) {
                            hit = Some((b.0.clone(), label_of(&b.1)));
                        }
                    }
                    if hit.is_none() && !q.is_empty() && self.scroll_to_text(&tree, &q) {
                        tree = self.tree();
                        hit = first(&tree);
                    }
                    // Not in the plan's window: an earlier step may have opened a new one (Ctrl+N, a dialog). Look there.
                    if hit.is_none() && !q.is_empty() {
                        for nw in newer_windows(&windows(), &self.w) {
                            let t = Tree::of_window(&nw);
                            let Some(m) = t.find_text_ranked(nw.r, &q, false, 8, true).into_iter().find(|m| click_match(m.1["match"].as_str().unwrap_or(""))) else { continue };
                            hit = Some((m.0, m.1["text"].as_str().unwrap_or("").to_string()));
                            opened = if nw.title.is_empty() { " (in the window that opened)".into() } else { format!(" (in the window that opened: {})", nw.title) };
                            tree = t;
                            B.lock().unwrap().win = Some(nw.clone());
                            self.w = nw;
                            self.switched = true;
                            break;
                        }
                    }
                }
                if hit.is_none() && !q.is_empty() {
                    self.ocr_tried = true;
                    let anchor_rect = match near_opt.as_deref() {
                        Some(near) => uia_anchor.or_else(|| {
                            crate::ocr::ocr_find(Some(&self.w), near, false)
                                .ok()
                                .and_then(|ms| ms.first().and_then(ocr_bounds))
                        }),
                        None => None,
                    };
                    if near_opt.is_none() || anchor_rect.is_some() {
                        if let Ok(mut matches) = crate::ocr::ocr_find(Some(&self.w), &q, true) {
                            if matches.is_empty() {
                                let bare = q.trim_end_matches(|c: char| " .:?!,;\u{2026}".contains(c));
                                if !bare.is_empty() && bare != q {
                                    if let Ok(m2) = crate::ocr::ocr_find(Some(&self.w), bare, true) {
                                        matches = m2;
                                    }
                                }
                            }
                            if matches.len() > 1 {
                                let ql = fold(&q);
                                let exact: Vec<Value> = matches
                                    .iter()
                                    .filter(|m| fold(m.get("text").and_then(Value::as_str).unwrap_or("")) == ql)
                                    .cloned()
                                    .collect();
                                if !exact.is_empty() {
                                    matches = exact;
                                }
                            }
                            if let Some(a) = anchor_rect {
                                let rects: Vec<Rect> = matches.iter().filter_map(ocr_bounds).collect();
                                if rects.len() == matches.len() {
                                    if let Some(idx) = nearest_after(&a, &rects) {
                                        matches = vec![matches[idx].clone()];
                                    }
                                }
                            } else if matches.len() > 1 {
                                let ocr_rects: Vec<Rect> = matches.iter().filter_map(ocr_bounds).collect();
                                if ocr_rects.len() == matches.len() {
                                    let interactive_rects: Vec<Rect> = self
                                        .controls
                                        .iter()
                                        .filter(|c| is_interactive_ct(c.0.ct) && c.1["offscreen"].as_bool() != Some(true))
                                        .filter_map(|c| c.0.r)
                                        .collect();
                                    if let Some(idx) = pick_ocr_interactive_index(&ocr_rects, &interactive_rects) {
                                        matches = vec![matches[idx].clone()];
                                    }
                                }
                            }
                            if matches.len() > 1 && near_opt.is_none() {
                                self.tree_cache = Some(tree);
                                return Err(format!("Step {n}: \"{}\" appears {} times on screen, so I didn't guess which. Take a screenshot and use click_at on the one you mean.", q.replace('"', "'"), matches.len()));
                            }
                            if let Some(m) = matches.first() {
                                if let Some(rect) = ocr_bounds(m) {
                                    let text = m.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()).unwrap_or(&q).to_string();
                                    if (risky(&text) || risky(&q)) && !confirmed {
                                        return Err(format!("Stopped before clicking \"{text}\": it could delete, pay, send or sign out, and the user hasn't said yes to that. Tell them, and let them click it themselves."));
                                    }
                                    let (cx, cy) = (rect.mid_x(), rect.mid_y());
                                    self.emit_step("click_text", None, Some((cx, cy)), &text, None);
                                    self.real_click_btn(cx, cy, &btn)?;
                                    self.clicked_spot = true;
                                    self.done.push(format!("clicked \"{text}\" (via OCR)"));
                                    self.invalidate_tree();
                                    if need_refresh || !self.fast {
                                        ms(if self.fast { 35 } else { 150 });
                                        self.ensure_controls();
                                    }
                                    return Ok(());
                                }
                            }
                        }
                    }
                    if let Some(near) = near_opt.as_deref() {
                        if anchor_rect.is_none() {
                            self.tree_cache = Some(tree);
                            return Err(format!("Step {n}: no text \"{near}\" on this page to find \"{q}\" near."));
                        }
                    }
                }
                let (Some((e, text)), false) = (hit, q.is_empty()) else {
                    self.tree_cache = Some(tree);
                    return Err(format!("Step {n}: no visible text \"{q}\" in {}. Check the exact words with a screenshot or read_window.{}{}", self.w.app, self.done_hint(), self.hint_controls(&q)));
                };
                let text = if text.is_empty() { q.clone() } else { text };
                if (risky(&text) || risky(&q)) && !confirmed {
                    return Err(format!("Stopped before clicking \"{text}\": it could delete, pay, send or sign out, and the user hasn't said yes to that. Tell them, and let them click it themselves."));
                }
                self.emit_step("click_text", Some(&e), None, &text, None);
                let click_pt = live_rect(&e.el).or(e.r).map(|f| (f.mid_x(), f.mid_y()));
                let can_verify = !risky(&text)
                    && !risky(&q)
                    && front_pid() == Some(self.w.pid)
                    && click_pt.is_some_and(|(x, y)| window_at(x, y).is_some_and(|u| u.pid == self.w.pid));
                let before_snap = can_verify.then(|| capture_click_snap(click_pt, Some(&e.el)));
                let mut correction = "";
                let mut used_real = false;
                let prefer_real = btn != "left" || (e.web && [CT_TEXT, CT_GROUP, CT_CUSTOM, CT_IMAGE, CT_LISTITEM, CT_TABITEM].contains(&e.ct));
                if prefer_real {
                    scroll_into_view(&e.el);
                    if let Some(f) = live_rect(&e.el).or(e.r).filter(|r| self.w.r.intersects(r)) {
                        self.real_click_btn(f.mid_x(), f.mid_y(), &btn)?;
                        used_real = true;
                        self.clicked_spot = true;
                    } else if btn != "left" {
                        let Some(f) = live_rect(&e.el).or(e.r) else { return Err(format!("Step {n}: couldn't click \"{q}\".")) };
                        self.real_click_btn(f.mid_x(), f.mid_y(), &btn)?;
                        used_real = true;
                        self.clicked_spot = true;
                    } else {
                        let pressed = match tree.index_of(&e.el) {
                            Some(k) => tree.press_text(k),
                            None => press(&e.el),
                        };
                        if !pressed {
                            let Some(f) = live_rect(&e.el).or(e.r) else { return Err(format!("Step {n}: couldn't click \"{q}\".")) };
                            self.real_click(f.mid_x(), f.mid_y())?;
                            used_real = true;
                            self.clicked_spot = true;
                        }
                    }
                } else {
                    let pressed = match tree.index_of(&e.el) {
                        Some(k) => tree.press_text(k),
                        None => press(&e.el),
                    };
                    if !pressed {
                        let Some(f) = live_rect(&e.el).or(e.r) else { return Err(format!("Step {n}: couldn't click \"{q}\".")) };
                        self.real_click(f.mid_x(), f.mid_y())?;
                        used_real = true;
                        self.clicked_spot = true;
                    }
                }
                if !used_real {
                    if let Some(before) = before_snap.as_ref() {
                        ms(if self.fast { 45 } else { 90 });
                        let after_snap = capture_click_snap(click_pt, Some(&e.el));
                        if !click_snap_changed(before, &after_snap) {
                            scroll_into_view(&e.el);
                            if let Some(f) = live_rect(&e.el).or(e.r) {
                                self.real_click_btn(f.mid_x(), f.mid_y(), &btn)?;
                                self.clicked_spot = true;
                                correction = " (self-corrected via real click)";
                            }
                        }
                    }
                }
                if near_opt.is_none() && !self.ocr_tried {
                    if let Some(before) = before_snap.as_ref() {
                        ms(45);
                        let after2 = capture_click_snap(click_pt, Some(&e.el));
                        if !click_snap_changed(before, &after2) {
                            self.ocr_tried = true;
                            if let Ok(mut matches) = crate::ocr::ocr_find(Some(&self.w), &q, true) {
                                if matches.len() > 1 {
                                    let ql = fold(&q);
                                    let exact: Vec<Value> = matches
                                        .iter()
                                        .filter(|m| fold(m.get("text").and_then(Value::as_str).unwrap_or("")) == ql)
                                        .cloned()
                                        .collect();
                                    if !exact.is_empty() {
                                        matches = exact;
                                    }
                                }
                                if matches.len() == 1 {
                                    if let Some(rect) = ocr_bounds(&matches[0]) {
                                        let (ox, oy) = (rect.mid_x(), rect.mid_y());
                                        let outside = e.r.is_none_or(|r| ox < r.x || ox > r.x + r.w || oy < r.y || oy > r.y + r.h);
                                        let drifted = click_pt.is_none_or(|(px, py)| (ox - px).hypot(oy - py) > if used_real { 24.0 } else { 8.0 });
                                        if (used_real && outside) || drifted {
                                            self.real_click_btn(ox, oy, &btn)?;
                                            self.clicked_spot = true;
                                            correction = " (self-corrected via OCR)";
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                self.done.push(format!("clicked \"{text}\"{opened}{correction}"));
                self.invalidate_tree();
                if need_refresh || !self.fast {
                    ms(if self.fast { 35 } else { 150 });
                    self.ensure_controls();
                }
            }
            "type" => {
                // Typing outside a text field fires page shortcuts, so the cursor must be in one (or just clicked there).
                let focus_el = focused().filter(|f| f.1 == self.w.pid);
                let editable = focus_el.as_ref().is_some_and(|f| editable_now(&f.0, f.2));
                if !may_type(editable, focus_el.as_ref().map(|f| f.2), self.clicked_spot) {
                    let opaque = focus_el.as_ref().is_none_or(|f| [CT_WINDOW, CT_PANE].contains(&f.2));
                    let tip = if opaque { "This app doesn't show its fields: click_at the field (from a screenshot) as the step right before typing." } else { "Use {do:'fill', field, text} to fill a field by its label." };
                    return Err(format!("Step {n}: the cursor isn't in a text field, so typing would go nowhere. {tip}"));
                }
                let text = s_str(s, "text").unwrap_or("");
                let password = focus_el.as_ref().is_some_and(|f| unsafe { f.0.CurrentIsPassword() }.is_ok_and(|b| b.as_bool()));
                let before = focus_el.as_ref().and_then(|f| readable_value(&f.0));
                let into = focus_el.as_ref().map(|f| empty_node(f.0.clone(), password));
                self.emit_step("type", into.as_ref(), None, "", Some(text));
                type_text_for(text, self.fast, self.w.exe.eq_ignore_ascii_case("notepad"));
                // Typing the app dropped must stop here: a following Return would submit whatever the field held before.
                // A field with nothing to read back can't be checked: unconfirmed (as on the Mac), not a stop.
                let mut unconfirmed = false;
                if !text.is_empty() && !password && editable {
                    ms(if self.fast { 40 } else { 120 });
                    let now = focus_el.as_ref().and_then(|f| readable_value(&f.0));
                    match type_verdict(before.as_deref(), now.as_deref(), text) {
                        TypeVerdict::Dropped => {
                            return Err(format!("Step {n}: typed, but the text field still shows \"{}\", so I stopped before the next step. Use {{do:'fill', field, text}} instead, or the open tool for a web address or a site's search results page.", prefix(now.as_deref().unwrap_or(""), 80)));
                        }
                        TypeVerdict::Unconfirmed => unconfirmed = true,
                        TypeVerdict::Took => {}
                    }
                }
                self.done.push(if !editable { "typed text (the app doesn't show its fields, so check the result on screen)".into() } else if unconfirmed { TYPED_UNCONFIRMED.into() } else { "typed text".into() });
            }
            "fill" => {
                self.ensure_controls();
                let text = s_str(s, "text").unwrap_or("");
                let mut s = s.clone();
                if s.get("id").is_none() {
                    if let Ok(k) = s_str(&s, "field").unwrap_or("").trim().parse::<i64>() {
                        s["id"] = k.into();
                    }
                }
                let name = s_str(&s, "field").unwrap_or("").to_string();
                let mut cached_hit = self.el(&s).or_else(|| self.field_for(&name, &FIELD_CTS));
                if cached_hit.is_none() {
                    ms(if self.fast { 100 } else { 300 });
                    self.invalidate_tree();
                    self.ensure_controls();
                    cached_hit = self.el(&s).or_else(|| self.field_for(&name, &FIELD_CTS));
                }
                // Same field under every post ("Write a reply…"): the one that goes with the near text.
                let mut near_field = None;
                if let Some(near) = s_str(&s, "near").filter(|n| !n.is_empty()) {
                    let tree = self.tree_cache.take().unwrap_or_else(|| Tree::of_window(&self.w));
                    let a_opt = self.anchor(&tree, near);
                    let Some(a) = a_opt else {
                        self.tree_cache = Some(tree);
                        return Err(format!("Step {n}: no text \"{near}\" on this page to find the field near.{}{}", self.done_hint(), self.hint_controls(&name)));
                    };
                    let q = fold(&name);
                    let fields: Vec<(Node, Value)> = tree.walk(self.w.r, 400).into_iter().filter(|c| c.0.is_field() && (q.is_empty() || [label_of(&c.1), c.0.help.clone()].iter().any(|t| fold(t).contains(&q)))).collect();
                    let rects: Vec<Rect> = fields.iter().map(|c| c.0.r.unwrap_or_default()).collect();
                    near_field = nearest_after(&a, &rects).map(|k| fields[k].clone());
                    self.tree_cache = Some(tree);
                }
                let found_field = near_field.or(cached_hit);
                let Some((e, info)) = found_field else {
                    return Err(format!("Step {n}: no text field called \"{name}\" here. Check its label with read_window.{}{}", self.done_hint(), self.hint_controls(&name)));
                };
                let label = Some(label_of(&info)).filter(|l| !l.is_empty()).unwrap_or(name.clone());
                self.emit_step("fill", Some(&e), None, &label, Some(text));
                let r = self.type_into(&e, text);
                if B.lock().unwrap().user_busy {
                    return Err(self.busy());
                }
                if !r.0 {
                    return Err(format!("Step {n}: couldn't put the cursor in \"{label}\", so nothing was typed."));
                }
                let shows = r.1.trim().to_string();
                // Password fields show dots: the right number of them is a match.
                if e.password && shows.chars().count() != text.chars().count() && !shows.is_empty() {
                    return Err(format!("Step {n}: the password field shows {} characters, not {}. Fill it again.", shows.chars().count(), text.chars().count()));
                }
                let plain = !e.password && FIELD_CTS.contains(&e.ct);
                if plain && (!shows.is_empty() || !text.is_empty()) && !fold(&shows).contains(&prefix(&fold(text), 40)) {
                    if shows.is_empty() && !e.editable() && e.ct != CT_DOCUMENT {
                        return Err(format!("Step {n}: \"{label}\" can't be typed in; it opens a picker. Use click_text on it, then on the month arrows (e.g. 'Next Month') and the day (its label reads like 'Choose Monday, November 16th, 2026')."));
                    }
                    return Err(format!("Step {n}: typed into \"{label}\" but it shows \"{}\". If a cookie banner or pop-up covers the page, close it first (click_text its button), then fill again; otherwise check the field with read_window.", prefix(&shows, 80)));
                }
                self.done.push(format!("{label} = \"{}\"", if e.password { "••••".into() } else { prefix(&shows, 60) }));
                self.invalidate_tree();
                if need_refresh || !self.fast {
                    self.ensure_controls();
                }
            }
            "choose" => {
                self.ensure_controls();
                // A dropdown by label or id: open it, find the option (scrolling the list if needed) and pick it. Falls
                // back to typing the option and Return, which most dropdowns accept.
                let option = s_str(s, "option").or(s_str(s, "text")).unwrap_or("").to_string();
                let mut s = s.clone();
                if s.get("id").is_none() {
                    if let Ok(k) = s_str(&s, "field").unwrap_or("").trim().parse::<i64>() {
                        s["id"] = k.into();
                    }
                }
                let name = s_str(&s, "field").unwrap_or("").to_string();
                // No usable name and the page has exactly one dropdown in view: that's the one.
                let only = {
                    let drops: Vec<&(Node, Value)> = self.controls.iter().filter(|c| c.0.ct == CT_COMBOBOX && c.1["offscreen"].as_bool() != Some(true) && c.0.web).collect();
                    (drops.len() == 1).then(|| drops[0].clone())
                };
                let found = self.el(&s).or_else(|| self.field_for(&name, &DROP_CTS)).or(only);
                let (Some((e, info)), false) = (found, option.is_empty()) else {
                    return Err(format!("Step {n}: no dropdown called \"{name}\" here, or no option given. Check with read_window.{}{}", self.done_hint(), self.hint_controls(&name)));
                };
                let label = Some(label_of(&info)).filter(|l| !l.is_empty()).unwrap_or(name.clone());
                self.emit_step("choose", Some(&e), None, &label, Some(&option));
                if risky(&option) && !confirmed {
                    return Err(format!("Stopped before choosing \"{option}\": it could delete, pay, send or sign out, and the user hasn't said yes to that."));
                }
                if !expand(&e.el) {
                    self.activate(&e)?;
                }
                ms(if self.fast { 120 } else { 350 });
                let typeable = (e.ct == CT_COMBOBOX && e.editable()) || e.ct == CT_EDIT;
                let pick = |o: &Node| -> Result<(), String> {
                    scroll_into_view(&o.el);
                    if !(select(&o.el) || invoke(&o.el)) {
                        self.activate(o)?;
                    }
                    collapse(&e.el);
                    Ok(())
                };
                if let Some(o) = self.find_option(&option, &e) {
                    pick(&o)?;
                } else if typeable && self.type_into(&e, &option).0 && {
                    ms(if self.fast { 180 } else { 500 });
                    true
                } {
                    // Type-to-search: the suggestions appear once there's text in the box.
                    match self.find_option(&option, &e) {
                        Some(o) => pick(&o)?,
                        None => {
                            self.real()?;
                            press_key("return");
                        }
                    }
                } else if let Some(o) = match (!typeable).then(|| live_rect(&e.el).or(e.r)).flatten().and_then(|f| self.open_list(f)) {
                    Some(list) => self.scroll_list_for(&list, &option)?,
                    None => None,
                } {
                    pick(&o)?;
                } else if typeable {
                    if B.lock().unwrap().user_busy {
                        return Err(self.busy());
                    }
                    self.real()?;
                    press_key("return");
                } else {
                    // Typing only goes where focus is a field or the dropdown itself.
                    self.real()?;
                    let f = focused();
                    if f.as_ref().is_some_and(|f| same(&f.0, &e.el) || editable_now(&f.0, f.2)) || e.ct == CT_COMBOBOX {
                        type_text_for(&option, self.fast, self.w.exe.eq_ignore_ascii_case("notepad"));
                        ms(if self.fast { 120 } else { 350 });
                        press_key("return");
                    } else {
                        press_key("escape");
                        return Err(format!("Step {n}: opened \"{label}\" but no option \"{option}\" showed up. Take a screenshot to see the choices."));
                    }
                }
                ms(if self.fast { 120 } else { 450 });
                let shows = Some(value(&e.el)).filter(|v| !v.is_empty()).unwrap_or_default();
                let took = shows.is_empty() || fold(&shows).contains(&prefix(&fold(&option), 40));
                let showing = if shows.is_empty() { String::new() } else { format!(" (shows \"{}\")", prefix(&shows, 60)) };
                self.done.push(if took { format!("chose \"{option}\" in {label}{showing}") } else { format!("tried to choose \"{option}\" in {label}, but it still shows \"{}\"", prefix(&shows, 60)) });
                self.invalidate_tree();
                if need_refresh || !self.fast {
                    self.ensure_controls();
                }
            }
            "scroll" => {
                if s.get("id").is_some_and(|v| !v.is_null()) {
                    self.ensure_controls();
                }
                let dir = s_str(s, "direction").unwrap_or("down").to_lowercase();
                let count = s.get("amount").and_then(Value::as_i64).unwrap_or(5).clamp(1, 30);
                let inner = self.w.r.inset(4.0, 4.0);
                let in_win = |f: Rect| inner.contains(f.mid_x(), f.mid_y()).then(|| center(&f));
                let mut p = center(&self.w.r);
                if let Some(c) = self.el(s).and_then(|(e, _)| live_rect(&e.el).or(e.r)).and_then(in_win) {
                    p = c;
                } else if let Some(q) = s_str(s, "text") {
                    let hit = match self.tree_cache.as_ref() {
                        Some(t) => t.find_text(self.w.r, q, false, 8).iter().filter_map(|m| m.0.r.and_then(in_win)).next(),
                        None => Tree::of_window_cap(&self.w, 3000).find_text(self.w.r, q, false, 8).iter().filter_map(|m| m.0.r.and_then(in_win)).next(),
                    };
                    if let Some(c) = hit {
                        p = c;
                    }
                }
                let (dy, dx) = match dir.as_str() {
                    "up" => (1, 0),
                    "left" => (0, -1),
                    "right" => (0, 1),
                    _ => (-1, 0),
                };
                let to_end = s.get("to_end").and_then(Value::as_bool) == Some(true);
                self.emit_step("scroll", None, Some(p), if to_end { format!("{dir} to the end") } else { dir.clone() }.as_str(), None);
                self.real()?;
                if to_end && (dir == "up" || dir == "down") {
                    // To the very end (or top): keep scrolling, giving a feed time to load more, until nothing changes.
                    let deadline = Instant::now() + Duration::from_secs(25);
                    let (mut last, mut same, mut rounds) = (String::new(), 0, 0);
                    while Instant::now() < deadline && same < 2 {
                        for _ in 0..4 {
                            wheel(p.0, p.1, dy * 15, 0);
                            ms(50);
                        }
                        ms(900);
                        let sig = page_lines(&self.w, 4000).join("|");
                        if sig == last {
                            same += 1;
                        } else {
                            same = 0;
                            rounds += 1;
                        }
                        last = sig;
                    }
                    let more = if rounds > 2 { format!(" (more loaded {} times)", rounds - 1) } else { String::new() };
                    self.done.push(format!("scrolled to the {}{more}", if dir == "up" { "top" } else { "end" }));
                } else if self.fast {
                    wheel(p.0, p.1, dy * count as i32, dx * count as i32);
                    ms(25);
                    self.done.push(format!("scrolled {dir}"));
                } else {
                    for _ in 0..count {
                        wheel(p.0, p.1, dy, dx);
                        ms(40);
                    }
                    ms(250);
                    self.done.push(format!("scrolled {dir}"));
                }
                self.invalidate_tree();
                if need_refresh || !self.fast {
                    self.ensure_controls();
                }
            }
            "switch_tab" => {
                let query = s_str(s, "text")
                    .or_else(|| s_str(s, "field"))
                    .map(str::to_string)
                    .or_else(|| s.get("index").and_then(Value::as_i64).map(|k| k.to_string()))
                    .unwrap_or_default();
                if query.trim().is_empty() {
                    return Err(format!("Step {n}: switch_tab needs text or index."));
                }
                self.emit_step("switch_tab", None, None, &query, None);
                let res = run_switch_tab(&self.w, &query);
                if res.get("ok").and_then(Value::as_bool) != Some(true) {
                    let msg = res.get("error").and_then(Value::as_str).unwrap_or("tab not found");
                    return Err(format!("Step {n}: {msg}"));
                }
                let tab_name = res.get("tab").and_then(Value::as_str).unwrap_or(&query);
                self.done.push(format!("switched to tab \"{tab_name}\""));
                self.invalidate_tree();
                if need_refresh {
                    ms(60);
                    self.ensure_controls();
                }
            }
            "key" => {
                let key = s_str(s, "key").unwrap_or("");
                let repeat = s.get("repeat").and_then(Value::as_u64).unwrap_or(1).clamp(1, 30);
                let interval_ms = s.get("interval_ms").and_then(Value::as_u64).unwrap_or(30).clamp(10, 2000);
                self.emit_step("key", None, None, key, None);
                for k in 0..repeat {
                    if k > 0 {
                        if check_user_override() {
                            return Err("Stopped because you moved the mouse.".into());
                        }
                        ms(interval_ms);
                    }
                    if !press_key(key) {
                        return Err(format!("Step {n}: unknown key {key}"));
                    }
                }
                self.invalidate_tree();
                self.done.push(if repeat > 1 { format!("pressed {key} ({repeat}x)") } else { format!("pressed {key}") });
            }
            "click_at" => {
                let (Some(x), Some(y)) = (s.get("x").and_then(Value::as_f64), s.get("y").and_then(Value::as_f64)) else {
                    return Err(format!("Step {n}: click_at needs x and y"));
                };
                let btn = s_str(s, "button").unwrap_or("left").to_lowercase();
                let repeat = s.get("repeat").and_then(Value::as_u64).unwrap_or(1).clamp(1, 30);
                let interval_ms = s.get("interval_ms").and_then(Value::as_u64).unwrap_or(30).clamp(10, 2000);
                let global = s.get("global").and_then(Value::as_bool) == Some(true);
                let (gx, gy) = if global { (x, y) } else { (self.w.r.x + x, self.w.r.y + y) };
                if let Some(u) = window_at(gx, gy) {
                    if hands_off(&u.exe) {
                        return Err(format!("Stopped before clicking: {} is covering that spot and is hands-off.", u.app));
                    }
                }
                self.emit_step("click_at", None, Some((gx, gy)), "", None);
                let before_snap = (repeat == 1).then(|| capture_click_snap(Some((gx, gy)), None));
                for k in 0..repeat {
                    if k > 0 {
                        if check_user_override() {
                            return Err("Stopped because you moved the mouse.".into());
                        }
                        ms(interval_ms);
                    }
                    click_btn(gx, gy, &btn);
                }
                let mut no_change = "";
                if let Some(before) = before_snap {
                    ms(if self.fast { 45 } else { 75 });
                    let after = capture_click_snap(Some((gx, gy)), None);
                    if !click_snap_changed(&before, &after) {
                        no_change = " (no visible change detected)";
                    }
                }
                self.invalidate_tree();
                let base = if btn == "left" { format!("clicked at {},{}", x as i64, y as i64) } else { format!("{btn}-clicked at {},{}", x as i64, y as i64) };
                self.done.push(if repeat > 1 { format!("{base} ({repeat}x)") } else { format!("{base}{no_change}") });
                self.clicked_spot = true;
            }
            "wait" => {
                let secs = s.get("seconds").and_then(Value::as_f64).unwrap_or(0.5).clamp(0.0, 5.0);
                let end = Instant::now() + Duration::from_secs_f64(secs);
                match sig_before.take().filter(|_| early.contains(&self.i)) {
                    // A wait right after a click or key ends once the page has changed and held still.
                    Some(before) => {
                        let (mut last, mut same) = (String::new(), 0);
                        while Instant::now() < end {
                            let now = self.page_sig();
                            if now != before {
                                same = if now == last { same + 1 } else { 0 };
                                if same >= 2 {
                                    break;
                                }
                            }
                            last = now;
                            ms(150);
                        }
                    }
                    None => sleep(end.saturating_duration_since(Instant::now())),
                }
                self.done.push("waited".into());
            }
            "hover" => {
                let mut label = String::new();
                let target_pt: Option<(f64, f64)> = if s.get("id").is_some_and(|v| !v.is_null()) {
                    self.ensure_controls();
                    let Some((e, info)) = self.el(s) else {
                        let bad_id = s.get("id").map_or("?".into(), |v| v.to_string());
                        return Err(format!("Step {n}: no control with id {bad_id}. Call read_window again.{}{}", self.done_hint(), self.hint_controls("")));
                    };
                    label = label_of(&info);
                    scroll_into_view(&e.el);
                    live_rect(&e.el).or(e.r).map(|f| (f.mid_x(), f.mid_y()))
                } else if let Some(q) = s_str(s, "text").filter(|q| !q.trim().is_empty()).map(str::to_string) {
                    self.ensure_controls();
                    label = q.clone();
                    let mut tree = self.tree_cache.take().unwrap_or_else(|| Tree::of_window(&self.w));
                    let first = |t: &Tree| {
                        t.find_text_ranked(self.w.r, &q, false, 8, true)
                            .into_iter()
                            .find(|m| click_match(m.1["match"].as_str().unwrap_or("")))
                            .map(|m| (m.0, m.1["text"].as_str().unwrap_or("").to_string()))
                    };
                    let mut hit = first(&tree);
                    if hit.is_none() && self.scroll_to_text(&tree, &q) {
                        tree = self.tree();
                        hit = first(&tree);
                    }
                    let pt = if let Some((e, text)) = hit {
                        if !text.is_empty() {
                            label = text;
                        }
                        scroll_into_view(&e.el);
                        live_rect(&e.el).or(e.r).map(|f| (f.mid_x(), f.mid_y()))
                    } else {
                        self.ocr_tried = true;
                        let mut ocr_pt = None;
                        if let Ok(mut matches) = crate::ocr::ocr_find(Some(&self.w), &q, true) {
                            if matches.is_empty() {
                                let bare = q.trim_end_matches(|c: char| " .:?!,;\u{2026}".contains(c));
                                if !bare.is_empty() && bare != q {
                                    if let Ok(m2) = crate::ocr::ocr_find(Some(&self.w), bare, true) {
                                        matches = m2;
                                    }
                                }
                            }
                            if matches.len() > 1 {
                                let ql = fold(&q);
                                let exact: Vec<Value> = matches
                                    .iter()
                                    .filter(|m| fold(m.get("text").and_then(Value::as_str).unwrap_or("")) == ql)
                                    .cloned()
                                    .collect();
                                if !exact.is_empty() {
                                    matches = exact;
                                }
                            }
                            if matches.len() > 1 {
                                self.tree_cache = Some(tree);
                                return Err(format!("Step {n}: \"{}\" appears {} times on screen, so I didn't guess which. Take a screenshot and hover with x, y on the one you mean.", q.replace('"', "'"), matches.len()));
                            }
                            if matches.len() == 1 {
                                if let Some(b) = matches[0].get("bounds").and_then(Value::as_array).filter(|a| a.len() == 4) {
                                    let (x, y, w, h) = (
                                        b[0].as_f64().unwrap_or(0.0),
                                        b[1].as_f64().unwrap_or(0.0),
                                        b[2].as_f64().unwrap_or(0.0),
                                        b[3].as_f64().unwrap_or(0.0),
                                    );
                                    if w > 0.0 && h > 0.0 {
                                        ocr_pt = Some((x + w / 2.0, y + h / 2.0));
                                    }
                                }
                            }
                        }
                        ocr_pt
                    };
                    self.tree_cache = Some(tree);
                    pt
                } else if let (Some(x), Some(y)) = (s.get("x").and_then(Value::as_f64), s.get("y").and_then(Value::as_f64)) {
                    let global = s.get("global").and_then(Value::as_bool) == Some(true);
                    Some(if global { (x, y) } else { (self.w.r.x + x, self.w.r.y + y) })
                } else {
                    return Err(format!("Step {n}: hover needs text, id, or x and y."));
                };
                let Some((gx, gy)) = target_pt else {
                    return Err(format!("Step {n}: no visible text \"{label}\" in {}. Check the exact words with a screenshot or read_window.{}{}", self.w.app, self.done_hint(), self.hint_controls(&label)));
                };
                if let Some(name) = window_at(gx, gy).and_then(|u| hands_off(&u.exe)) {
                    return Err(format!("Blocked for safety: that spot is on {name}, and I never hover in it."));
                }
                self.emit_step("hover", None, Some((gx, gy)), &label, None);
                self.real()?;
                move_to(gx, gy);
                ms(if self.fast { 80 } else { 180 });
                self.done.push(if label.is_empty() { format!("hovered at {},{}", gx as i64, gy as i64) } else { format!("hovered \"{label}\"") });
                self.invalidate_tree();
                if need_refresh || !self.fast {
                    ms(if self.fast { 35 } else { 120 });
                    self.ensure_controls();
                }
            }
            "drag" => {
                let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                    s.get("x").and_then(Value::as_f64),
                    s.get("y").and_then(Value::as_f64),
                    s.get("to_x").and_then(Value::as_f64),
                    s.get("to_y").and_then(Value::as_f64),
                ) else {
                    return Err(format!("Step {n}: drag needs x, y, to_x, and to_y."));
                };
                let btn = s_str(s, "button").unwrap_or("left").to_lowercase();
                let (down_flag, up_flag) = mouse_button_flags(&btn);
                let global = s.get("global").and_then(Value::as_bool) == Some(true);
                let (gx1, gy1) = if global { (x1, y1) } else { (self.w.r.x + x1, self.w.r.y + y1) };
                let (gx2, gy2) = if global { (x2, y2) } else { (self.w.r.x + x2, self.w.r.y + y2) };
                if let Some(name) = window_at(gx1, gy1)
                    .and_then(|u| hands_off(&u.exe))
                    .or_else(|| window_at(gx2, gy2).and_then(|u| hands_off(&u.exe)))
                {
                    return Err(format!("Blocked for safety: that spot is on {name}, and I never drag in it."));
                }
                let dur = s.get("duration_ms").and_then(Value::as_u64).unwrap_or(160).clamp(40, 1000);
                self.emit_step("drag", None, Some((gx1, gy1)), "", None);
                self.real()?;
                move_to(gx1, gy1);
                ms(15);
                send(&[mouse_input(down_flag, 0)]);
                ms(15);
                let steps = 10u64;
                let step_ms = (dur / steps).max(4);
                for k in 1..=steps {
                    if check_user_override() {
                        send(&[mouse_input(up_flag, 0)]);
                        return Err("Stopped because you moved the mouse.".into());
                    }
                    let frac = k as f64 / steps as f64;
                    move_to(gx1 + (gx2 - gx1) * frac, gy1 + (gy2 - gy1) * frac);
                    ms(step_ms);
                }
                send(&[mouse_input(up_flag, 0)]);
                ms(20);
                self.invalidate_tree();
                self.done.push(format!("dragged from {},{} to {},{}", gx1 as i64, gy1 as i64, gx2 as i64, gy2 as i64));
            }
            "key_hold" => {
                let spec = if let Some(k) = s_str(s, "key").filter(|k| !k.trim().is_empty()) {
                    k.trim().to_string()
                } else if let Some(arr) = s.get("keys").and_then(Value::as_array) {
                    arr.iter().filter_map(Value::as_str).map(str::trim).filter(|k| !k.is_empty()).collect::<Vec<_>>().join("+")
                } else {
                    String::new()
                };
                let Some(vks) = parse_hold_keys(&spec) else {
                    return Err(format!("Step {n}: key_hold needs valid key or keys (max 6), got \"{spec}\"."));
                };
                let dur = s.get("duration_ms").and_then(Value::as_u64).unwrap_or(300).clamp(20, 5000);
                self.emit_step("key_hold", None, None, &spec, None);
                self.real()?;
                let downs: Vec<INPUT> = vks
                    .iter()
                    .map(|&vk| {
                        let ext = if is_extended(vk) { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) };
                        key_input(vk, 0, ext)
                    })
                    .collect();
                let ups: Vec<INPUT> = vks
                    .iter()
                    .rev()
                    .map(|&vk| {
                        let ext = if is_extended(vk) { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) };
                        key_input(vk, 0, ext | KEYEVENTF_KEYUP)
                    })
                    .collect();
                send(&downs);
                let deadline = Instant::now() + Duration::from_millis(dur);
                let mut overridden = false;
                while Instant::now() < deadline {
                    if check_user_override() {
                        overridden = true;
                        break;
                    }
                    let rem = deadline.saturating_duration_since(Instant::now());
                    sleep(rem.min(Duration::from_millis(20)));
                }
                send(&ups);
                if overridden {
                    return Err("Stopped because you moved the mouse.".into());
                }
                self.invalidate_tree();
                self.done.push(format!("held \"{spec}\" for {dur}ms"));
            }
            "mouse_move" => {
                let dur = s.get("duration_ms").and_then(Value::as_u64).unwrap_or(0).clamp(0, 1000);
                if s.get("dx").is_some() || s.get("dy").is_some() {
                    let dx = s.get("dx").and_then(Value::as_f64).unwrap_or(0.0).clamp(-4000.0, 4000.0) as i32;
                    let dy = s.get("dy").and_then(Value::as_f64).unwrap_or(0.0).clamp(-4000.0, 4000.0) as i32;
                    if let Some(name) = front_hands_off() {
                        return Err(format!("Blocked for safety: {name} is in front, and I never move the mouse in it."));
                    }
                    self.emit_step("mouse_move", None, None, "", None);
                    self.real()?;
                    if dur >= 40 {
                        let steps = 8i32;
                        let step_ms = (dur / steps as u64).max(4);
                        let (mut prev_x, mut prev_y) = (0i32, 0i32);
                        for k in 1..=steps {
                            if check_user_override() {
                                return Err("Stopped because you moved the mouse.".into());
                            }
                            let tx = (dx as i64 * k as i64 / steps as i64) as i32;
                            let ty = (dy as i64 * k as i64 / steps as i64) as i32;
                            mouse_move_rel(tx - prev_x, ty - prev_y);
                            prev_x = tx;
                            prev_y = ty;
                            ms(step_ms);
                        }
                    } else {
                        mouse_move_rel(dx, dy);
                    }
                    self.done.push(format!("moved mouse by {dx},{dy}"));
                } else if let (Some(x), Some(y)) = (s.get("x").and_then(Value::as_f64), s.get("y").and_then(Value::as_f64)) {
                    let global = s.get("global").and_then(Value::as_bool) == Some(true);
                    let (gx, gy) = if global { (x, y) } else { (self.w.r.x + x, self.w.r.y + y) };
                    if let Some(name) = window_at(gx, gy).and_then(|u| hands_off(&u.exe)) {
                        return Err(format!("Blocked for safety: that spot is on {name}, and I never move the mouse in it."));
                    }
                    self.emit_step("mouse_move", None, Some((gx, gy)), "", None);
                    self.real()?;
                    let (tx, ty) = pt_to_px(gx, gy);
                    let mut start = POINT::default();
                    if dur >= 40 && unsafe { GetCursorPos(&mut start) }.is_ok() {
                        let steps = 10u64;
                        let step_ms = (dur / steps).max(4);
                        for k in 1..=steps {
                            if check_user_override() {
                                return Err("Stopped because you moved the mouse.".into());
                            }
                            let frac = k as f64 / steps as f64;
                            let cx = start.x + ((tx - start.x) as f64 * frac).round() as i32;
                            let cy = start.y + ((ty - start.y) as f64 * frac).round() as i32;
                            let _ = unsafe { SetCursorPos(cx, cy) };
                            B.lock().unwrap().last_cursor = Some((cx, cy));
                            ms(step_ms);
                        }
                    } else {
                        move_to(gx, gy);
                    }
                    self.done.push(format!("moved mouse to {},{}", gx as i64, gy as i64));
                } else {
                    return Err(format!("Step {n}: mouse_move needs dx/dy or x/y."));
                }
            }
            "mouse_hold" => {
                let btn = s_str(s, "button").unwrap_or("left").to_lowercase();
                let (down_flag, up_flag) = mouse_button_flags(&btn);
                let dur = s.get("duration_ms").and_then(Value::as_u64).unwrap_or(300).clamp(20, 5000);
                if let (Some(x), Some(y)) = (s.get("x").and_then(Value::as_f64), s.get("y").and_then(Value::as_f64)) {
                    let global = s.get("global").and_then(Value::as_bool) == Some(true);
                    let (gx, gy) = if global { (x, y) } else { (self.w.r.x + x, self.w.r.y + y) };
                    if let Some(name) = window_at(gx, gy).and_then(|u| hands_off(&u.exe)) {
                        return Err(format!("Blocked for safety: that spot is on {name}, and I never hold the mouse in it."));
                    }
                    self.emit_step("mouse_hold", None, Some((gx, gy)), &btn, None);
                    self.real()?;
                    move_to(gx, gy);
                    ms(10);
                } else {
                    if let Some(name) = front_hands_off() {
                        return Err(format!("Blocked for safety: {name} is in front, and I never hold the mouse in it."));
                    }
                    self.emit_step("mouse_hold", None, None, &btn, None);
                    self.real()?;
                }
                send(&[mouse_input(down_flag, 0)]);
                let deadline = Instant::now() + Duration::from_millis(dur);
                let mut overridden = false;
                while Instant::now() < deadline {
                    if check_user_override() {
                        overridden = true;
                        break;
                    }
                    let rem = deadline.saturating_duration_since(Instant::now());
                    sleep(rem.min(Duration::from_millis(20)));
                }
                send(&[mouse_input(up_flag, 0)]);
                if overridden {
                    return Err("Stopped because you moved the mouse.".into());
                }
                self.invalidate_tree();
                self.done.push(format!("held {btn} mouse button for {dur}ms"));
            }
            "wait_for" => {
                let q = s_str(s, "text").unwrap_or("").trim().to_string();
                if q.is_empty() {
                    return Err(format!("Step {n}: wait_for needs text."));
                }
                let secs = s.get("timeout").and_then(Value::as_f64).unwrap_or(5.0).clamp(0.2, 15.0);
                let deadline = Instant::now() + Duration::from_secs_f64(secs);
                self.emit_step("wait_for", None, None, &q, None);
                let mut last_ocr = Instant::now().checked_sub(Duration::from_millis(250)).unwrap_or_else(Instant::now);
                loop {
                    if check_user_override() {
                        return Err("Stopped because you moved the mouse.".into());
                    }
                    if let Some(cur) = current_window(&windows(), &self.w) {
                        B.lock().unwrap().win = Some(cur.clone());
                        self.w = cur;
                    }
                    let t = Tree::of_window_cap(&self.w, 3000);
                    let found = t
                        .find_text_ranked(self.w.r, &q, true, 1, false)
                        .iter()
                        .any(|m| click_match(m.1["match"].as_str().unwrap_or("")));
                    if found {
                        self.controls = t.walk(self.w.r, 260);
                        self.tree_cache = Some(t);
                        self.controls_loaded = true;
                        self.done.push(format!("waited for \"{q}\""));
                        return Ok(());
                    }
                    if last_ocr.elapsed() >= Duration::from_millis(450) {
                        last_ocr = Instant::now();
                        if crate::ocr::ocr_find(Some(&self.w), &q, false).is_ok_and(|m| !m.is_empty()) {
                            self.controls = t.walk(self.w.r, 260);
                            self.tree_cache = Some(t);
                            self.controls_loaded = true;
                            self.done.push(format!("waited for \"{q}\" (via OCR)"));
                            return Ok(());
                        }
                    }
                    if Instant::now() >= deadline {
                        self.controls = t.walk(self.w.r, 260);
                        self.tree_cache = Some(t);
                        self.controls_loaded = true;
                        return Err(format!("Step {n}: timed out waiting for \"{q}\" in {}.{}{}", self.w.app, self.done_hint(), self.hint_controls(&q)));
                    }
                    ms(100);
                }
            }
            other => return Err(format!("Step {n}: unknown action {other}")),
        }
        Ok(())
    }
}

fn empty_node(el: windows::Win32::UI::Accessibility::IUIAutomationElement, password: bool) -> Node {
    Node {
        el,
        ct: 0,
        name: String::new(),
        help: String::new(),
        value: String::new(),
        r: None,
        enabled: true,
        focused: true,
        focusable: true,
        password,
        val_avail: false,
        val_ro: false,
        invoke: false,
        toggle: false,
        select: false,
        expand: false,
        text_pat: false,
        parent: None,
        kids: vec![],
        web: false,
        web_root: false,
        text_area: false,
    }
}

/// Switches a browser/app tab via shallow UIA CT_TABITEM lookup, falling back to Ctrl+1..9 for numeric queries.
pub fn run_switch_tab(w: &Win, query: &str) -> Value {
    if let Some(name) = hands_off(&w.exe) {
        return json!({ "ok": false, "error": format!("Blocked for safety: I never click or send keys in {name}.") });
    }
    let tabs = list_tabs(w);
    let titles: Vec<String> = tabs.iter().map(|t| t.1.clone()).collect();
    if let Some(idx) = pick_tab_index(&titles, query) {
        let (el, title, _, rect) = &tabs[idx];
        let mut ok = select(el);
        if ok {
            if front_pid() != Some(w.pid) {
                let _ = bring_to_front(w);
            }
        } else if let Some(r) = (*rect).filter(|r| r.w > 2.0 && r.h > 2.0) {
            let (cx, cy) = (r.mid_x(), r.mid_y());
            if let Some(name) = window_at(cx, cy).and_then(|u| hands_off(&u.exe)) {
                return json!({ "ok": false, "error": format!("Blocked for safety: that spot is on {name}, and I never click in it.") });
            }
            if bring_to_front(w) {
                let mut saved = POINT::default();
                let has_saved = unsafe { GetCursorPos(&mut saved) }.is_ok();
                let (px, py) = pt_to_px(cx, cy);
                let _ = unsafe { SetCursorPos(px, py) };
                ms(8);
                send(&[mouse_input(MOUSEEVENTF_LEFTDOWN, 0)]);
                ms(8);
                send(&[mouse_input(MOUSEEVENTF_LEFTUP, 0)]);
                ms(8);
                if has_saved {
                    let mut cur = POINT::default();
                    if unsafe { GetCursorPos(&mut cur) }.is_ok() && !user_moved_mouse((px, py), (cur.x, cur.y), 40) {
                        let _ = unsafe { SetCursorPos(saved.x, saved.y) };
                    }
                }
                ok = true;
            }
        }
        if ok {
            ms(40);
            return json!({
                "ok": true,
                "tab": title,
                "index": idx + 1,
                "total": tabs.len(),
                "window": win_info(w)
            });
        }
    }
    let raw = query.trim().to_lowercase();
    let num = match raw.as_str() {
        "last" | "final" | "-1" => Some(9u8),
        "first" | "1st" | "one" => Some(1),
        "second" | "2nd" | "two" => Some(2),
        "third" | "3rd" | "three" => Some(3),
        "fourth" | "4th" | "four" => Some(4),
        "fifth" | "5th" | "five" => Some(5),
        "sixth" | "6th" | "six" => Some(6),
        "seventh" | "7th" | "seven" => Some(7),
        "eighth" | "8th" | "eight" => Some(8),
        "ninth" | "9th" | "nine" => Some(9),
        _ => raw.parse::<u8>().ok().filter(|&n| (1..=9).contains(&n)),
    };
    if let Some(n) = num {
        if bring_to_front(w) {
            if let Some(name) = front_hands_off() {
                return json!({ "ok": false, "error": format!("Blocked for safety: {name} is in front, and I never send keys in it.") });
            }
            send_combo_raw(crate::logic::MOD_CTRL, b'0' as u16 + n as u16);
            ms(40);
            return json!({
                "ok": true,
                "tab": format!("Tab {n}"),
                "index": n,
                "total": tabs.len(),
                "window": win_info(w)
            });
        }
        return json!({ "ok": false, "error": format!("Couldn't bring {} to the front to switch tabs.", w.app) });
    }
    json!({ "ok": false, "error": format!("No tab matching \"{query}\" found in {}.", w.app), "tabs": titles })
}

/// After a click or key press the page may be loading: re-read until the controls stop changing.
/// Fast mode waits 50 ms and reads a capped tree once; both controls and text come from the same Tree.
fn settle(w: &Win, fast: bool) -> (Vec<(Node, Value)>, Vec<String>) {
    if fast {
        ms(50);
        let tree = Tree::of_window_cap(w, 3000);
        let ctrls = tree.walk(w.r, 260);
        let texts = page_text(tree.scan_text(w.r).0, 2000);
        return (ctrls, texts);
    }
    let sig = |c: &[(Node, Value)]| c.iter().map(|c| format!("{}|{}", c.1["role"], c.1["label"])).collect::<Vec<_>>();
    let mut tree = Tree::of_window(w);
    let mut cur = tree.walk(w.r, 260);
    for _ in 0..4 {
        ms(200);
        let prev = sig(&cur);
        tree = Tree::of_window(w);
        cur = tree.walk(w.r, 260);
        if sig(&cur) == prev {
            break;
        }
    }
    let texts = page_text(tree.scan_text(w.r).0, 2000);
    (cur, texts)
}

pub fn run_act(arg: &str) -> Value {
    let err = |msg: &str| json!({ "ok": false, "error": msg });
    let plan: Value = serde_json::from_str(arg).unwrap_or(Value::Null);
    let Some(steps) = plan.get("steps").and_then(Value::as_array).cloned() else { return err("bad plan") };
    let target = plan.get("window").and_then(Value::as_i64).map(|id| format!("window:{id}")).or_else(|| s_str(&plan, "app").map(|a| format!("app:{a}"))).unwrap_or("front".into());
    let Some(w) = resolve(&target) else { return err("No matching window is open.") };
    if let Some(name) = hands_off(&w.exe) {
        return err(&format!("Blocked for safety: I can point at things in {name}, but I never type or click in it. Show the user where to click instead."));
    }
    if elevated_above_me(w.pid) {
        return err(&format!("{} is running as administrator, so Windows doesn't let Jarvis type or click in it. Show the user where to click instead.", w.app));
    }
    let bg = std::env::var("JARVIS_BG").as_deref() != Ok("0");
    let fast = plan.get("fast").and_then(Value::as_bool).unwrap_or(false);
    let skip_read = plan.get("skip_read").and_then(Value::as_bool).unwrap_or(false);
    let keep_front = plan.get("keep_front").and_then(Value::as_bool).unwrap_or(false);
    {
        let mut b = B.lock().unwrap();
        b.bg = bg;
        b.fast = fast;
        b.keep_front = keep_front;
        b.last_cursor = None;
        b.win = Some(w.clone());
    }
    // Not in background mode: bring the app forward first so keystrokes land there, not in Jarvis.
    if !bg && !bring_to_front(&w) {
        return json!({ "ok": false, "error": format!("Couldn't bring {} to the front, so nothing was typed or clicked. Ask the user to click its window once, then try again.", w.app), "done": [] });
    }
    let load_upfront = plan_needs_controls(&steps);
    let (controls, tree_cache) = if load_upfront {
        let t = Tree::of_window(&w);
        let cs = t.walk(w.r, 260);
        (cs, Some(t))
    } else {
        (vec![], None)
    };
    let mut c = Ctx { controls, controls_loaded: load_upfront, tree_cache, fast, w, target, done: vec![], i: 0, clicked_spot: false, switched: false, ocr_tried: false };
    progress(json!({ "ev": "start", "window": win_info(&c.w), "steps": steps.len() }));
    let dos: Vec<&str> = steps.iter().map(|s| s_str(s, "do").unwrap_or("")).collect();
    let early = react_waits(&dos);
    let mut sig_before: Option<String> = None;
    for (i, s) in steps.iter().enumerate() {
        c.i = i;
        c.ocr_tried = false;
        let what = dos[i];
        let need_refresh = remaining_needs_controls(&steps, i);
        if check_user_override() {
            return json!({ "ok": false, "cancelled": true, "userOverride": true, "error": "Stopped because you moved the mouse.", "done": c.done });
        }
        {
            let mut b = B.lock().unwrap();
            b.used_real = false;
            b.user_busy = false;
        }
        if early.contains(&(i + 1)) {
            sig_before = Some(c.page_sig());
        }
        // A click at a spot only vouches for the typing that follows it; any step that moves focus elsewhere ends it.
        if !["click_at", "click_text", "key", "wait", "type"].contains(&what) {
            c.clicked_spot = false;
        }
        let is_raw = ["key", "type", "click_at", "drag", "key_hold", "mouse_move", "mouse_hold"].contains(&what);
        if what != "wait" {
            if let Some(name) = hands_off(&c.w.exe) {
                return c.stop_json(format!("Blocked for safety: I never type or click in {name}."));
            }
        }
        // Raw keys and typing land in the front app: take the cursor and keyboard and focus the target window before
        // checking front_hands_off()/window_at(...), so we verify what will actually receive the input.
        if is_raw {
            if !take_real() {
                let msg = c.busy();
                return c.stop_json(msg);
            }
            if !bring_to_front(&c.w) {
                let other = front_pid().map_or("another app".to_string(), |p| proc_names(p).0);
                return c.stop_json(format!("Step {}: {other} is in front instead of {}, so I stopped before typing into the wrong app.", i + 1, c.w.app));
            }
            if let Some(name) = front_hands_off() {
                return c.stop_json(format!("Blocked for safety: {name} came to the front, and I never type or click in it."));
            }
        } else if what != "wait" && front_pid() == Some(c.w.pid) {
            if let Some(name) = front_hands_off() {
                return c.stop_json(format!("Blocked for safety: {name} came to the front, and I never type or click in it."));
            }
        }
        if what == "click_at" {
            if let (Some(x), Some(y)) = (s.get("x").and_then(Value::as_f64), s.get("y").and_then(Value::as_f64)) {
                let global = s.get("global").and_then(Value::as_bool) == Some(true);
                let (gx, gy) = if global { (x, y) } else { (c.w.r.x + x, c.w.r.y + y) };
                if let Some(name) = window_at(gx, gy).and_then(|u| hands_off(&u.exe)) {
                    return c.stop_json(format!("Blocked for safety: that spot is on {name}, and I never click in it."));
                }
            }
        } else if what == "drag" {
            if let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                s.get("x").and_then(Value::as_f64),
                s.get("y").and_then(Value::as_f64),
                s.get("to_x").and_then(Value::as_f64),
                s.get("to_y").and_then(Value::as_f64),
            ) {
                let global = s.get("global").and_then(Value::as_bool) == Some(true);
                let (gx1, gy1) = if global { (x1, y1) } else { (c.w.r.x + x1, c.w.r.y + y1) };
                let (gx2, gy2) = if global { (x2, y2) } else { (c.w.r.x + x2, c.w.r.y + y2) };
                if let Some(name) = window_at(gx1, gy1)
                    .and_then(|u| hands_off(&u.exe))
                    .or_else(|| window_at(gx2, gy2).and_then(|u| hands_off(&u.exe)))
                {
                    return c.stop_json(format!("Blocked for safety: that spot is on {name}, and I never drag in it."));
                }
            }
        } else if what == "mouse_move" || what == "mouse_hold" {
            if let (Some(x), Some(y)) = (s.get("x").and_then(Value::as_f64), s.get("y").and_then(Value::as_f64)) {
                let global = s.get("global").and_then(Value::as_bool) == Some(true);
                let (gx, gy) = if global { (x, y) } else { (c.w.r.x + x, c.w.r.y + y) };
                if let Some(name) = window_at(gx, gy).and_then(|u| hands_off(&u.exe)) {
                    return c.stop_json(format!("Blocked for safety: that spot is on {name}, and I never click or move the mouse in it."));
                }
            }
        }
        if let Err(e) = c.step(s, what, &mut sig_before, &early, need_refresh) {
            return c.stop_json(e);
        }
        if B.lock().unwrap().used_real {
            if let Some(last) = c.done.last_mut() {
                last.push_str(" (needed the real cursor)");
            }
        }
    }
    if fast && dos.last() == Some(&"wait_for") && c.tree_cache.is_some() && !skip_read {
        let tree = c.tree_cache.take().unwrap();
        let texts = page_text(tree.scan_text(c.w.r).0, 2000);
        let now: Vec<Value> = c.controls.into_iter().map(|x| x.1).collect();
        return json!({ "ok": true, "done": c.done, "window": win_info(&c.w), "controls": now, "texts": texts });
    }
    // A click or key may have changed the page: hand back what's there now, so no read_window round trip is needed.
    let changing = dos.iter().any(|d| ["click", "click_text", "press_button", "key", "key_hold", "click_at", "mouse_hold", "fill", "choose", "scroll", "set", "switch_tab", "drag", "hover"].contains(d));
    if changing && !skip_read {
        // After a switch to a window the plan opened, show that one while it is still open.
        let w2 = c.switched.then(|| windows().into_iter().find(|x| x.id == c.w.id)).flatten().or_else(|| resolve(&c.target)).unwrap_or_else(|| c.w.clone());
        let (ctrls, texts) = settle(&w2, fast);
        let now: Vec<Value> = ctrls.into_iter().map(|c| c.1).collect();
        return json!({ "ok": true, "done": c.done, "window": win_info(&w2), "controls": now, "texts": texts });
    }
    json!({ "ok": true, "done": c.done, "window": win_info(&c.w) })
}
