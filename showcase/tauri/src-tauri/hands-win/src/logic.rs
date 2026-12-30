// The parts of the hands helper that don't touch Windows: which window to use, how text matches, what's risky to
// click, key names, fitting a guessed box to the pixels. Ported from hands/main.swift; checked by `cargo test` on
// any system and by `jarvis-hands --self-test`.

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub const fn new(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }
    pub fn max_x(&self) -> f64 {
        self.x + self.w
    }
    pub fn max_y(&self) -> f64 {
        self.y + self.h
    }
    pub fn mid_x(&self) -> f64 {
        self.x + self.w / 2.0
    }
    pub fn mid_y(&self) -> f64 {
        self.y + self.h / 2.0
    }
    pub fn area(&self) -> f64 {
        self.w * self.h
    }
    pub fn is_empty(&self) -> bool {
        !(self.w > 0.0 && self.h > 0.0)
    }
    pub fn intersection(&self, o: &Rect) -> Option<Rect> {
        let (x0, y0) = (self.x.max(o.x), self.y.max(o.y));
        let (x1, y1) = (self.max_x().min(o.max_x()), self.max_y().min(o.max_y()));
        (x1 > x0 && y1 > y0).then(|| Rect::new(x0, y0, x1 - x0, y1 - y0))
    }
    pub fn intersects(&self, o: &Rect) -> bool {
        self.intersection(o).is_some()
    }
    pub fn union(&self, o: &Rect) -> Rect {
        let (x0, y0) = (self.x.min(o.x), self.y.min(o.y));
        Rect::new(x0, y0, self.max_x().max(o.max_x()) - x0, self.max_y().max(o.max_y()) - y0)
    }
    pub fn contains(&self, px: f64, py: f64) -> bool {
        px >= self.x && px < self.max_x() && py >= self.y && py < self.max_y()
    }
    pub fn inset(&self, dx: f64, dy: f64) -> Rect {
        Rect::new(self.x + dx, self.y + dy, self.w - 2.0 * dx, self.h - 2.0 * dy)
    }
    pub fn ints(&self) -> [i64; 4] {
        [self.x as i64, self.y as i64, self.w as i64, self.h as i64]
    }
    pub fn tenths(&self) -> [f64; 4] {
        [self.x, self.y, self.w, self.h].map(|v| (v * 10.0).round() / 10.0)
    }
}

/// One app window. `id` is its HWND, `exe` the program's file name without ".exe".
#[derive(Clone, Debug, Default)]
pub struct Win {
    pub id: i64,
    pub pid: u32,
    pub app: String,
    pub exe: String,
    pub title: String,
    pub r: Rect,
}

/// An app's window to use, from its windows front to back: the frontmost one, passing over small untitled ones
/// floating above a much bigger window (CapCut's EditPilot button).
pub fn main_window(wins: &[Win]) -> Option<&Win> {
    let big = wins.iter().map(|w| w.r.area()).fold(0.0, f64::max);
    wins.iter().find(|w| !w.title.is_empty() || w.r.area() >= big * 0.05).or(wins.first())
}

// The same app's windows that opened over the plan's window (a new document, a dialog), front first, at most 3;
// all of that app's windows when the plan's window has closed. Never the older windows behind it.
pub fn newer_windows(all: &[Win], pinned: &Win) -> Vec<Win> {
    let own: Vec<&Win> = all.iter().filter(|w| w.pid == pinned.pid).collect();
    let end = own.iter().position(|w| w.id == pinned.id).unwrap_or(own.len());
    own[..end].iter().take(3).map(|w| (*w).clone()).collect()
}

// The plan's window as it is now (it may have moved or been resized); once it has closed, that app's front window.
// None: the app has no window open.
pub fn current_window(all: &[Win], pinned: &Win) -> Option<Win> {
    all.iter().find(|w| w.id == pinned.id).cloned().or_else(|| {
        let own: Vec<Win> = all.iter().filter(|w| w.pid == pinned.pid).cloned().collect();
        main_window(&own).cloned()
    })
}

const BROWSER_EXES: &[&str] = &["chrome", "msedge", "brave", "firefox", "opera", "vivaldi", "chromium", "arc", "zen", "librewolf", "waterfox", "floorp", "thorium"];

pub fn is_browser(exe: &str) -> bool {
    BROWSER_EXES.contains(&exe.to_lowercase().as_str())
}

/// Fuzzy app match: "browser" finds a known browser; otherwise a case-insensitive match on the app's name or its
/// program's file name ("notepad", "msedge").
pub fn app_matches(app: &str, exe: &str, want: &str) -> bool {
    let w = want.trim().to_lowercase();
    let w = w.strip_suffix(".exe").unwrap_or(&w);
    if w.is_empty() {
        return false;
    }
    if ["browser", "web browser", "my browser"].contains(&w) {
        return is_browser(exe);
    }
    [app.to_lowercase(), exe.to_lowercase()].iter().any(|a| !a.is_empty() && (a == w || a.contains(w) || w.contains(a.as_str())))
}

/// Apps Sidekick may point at but never type or click in (by program file name): typing into a terminal would run
/// commands past every check, and the others hold passwords or security settings.
pub fn hands_off(exe: &str) -> Option<&'static str> {
    Some(match exe.to_lowercase().as_str() {
        "cmd" => "Command Prompt",
        "powershell" | "powershell_ise" | "pwsh" => "PowerShell",
        "windowsterminal" | "openconsole" => "Windows Terminal",
        "conhost" => "Console",
        "mintty" => "mintty",
        "wsl" | "wslhost" | "wslg" => "WSL",
        "alacritty" => "Alacritty",
        "wezterm-gui" | "wezterm" => "WezTerm",
        "hyper" => "Hyper",
        "tabby" => "Tabby",
        "warp" => "Warp",
        "putty" => "PuTTY",
        "regedit" => "Registry Editor",
        "mmc" => "Management Console",
        "taskmgr" => "Task Manager",
        "systemsettings" => "Settings",
        "consent" => "User Account Control",
        "credentialuibroker" => "Windows Security",
        "1password" => "1Password",
        "bitwarden" => "Bitwarden",
        "keepass" => "KeePass",
        "keepassxc" => "KeePassXC",
        "devenv" => "Visual Studio",
        _ => return None,
    })
}

// ---------- UI Automation control types, named like the macOS helper names roles ----------

pub const CT_BUTTON: i32 = 50000;
pub const CT_CHECKBOX: i32 = 50002;
pub const CT_COMBOBOX: i32 = 50003;
pub const CT_EDIT: i32 = 50004;
pub const CT_HYPERLINK: i32 = 50005;
pub const CT_IMAGE: i32 = 50006;
pub const CT_LISTITEM: i32 = 50007;
pub const CT_LIST: i32 = 50008;
pub const CT_MENU: i32 = 50009;
pub const CT_MENUBAR: i32 = 50010;
pub const CT_MENUITEM: i32 = 50011;
pub const CT_RADIO: i32 = 50013;
pub const CT_SLIDER: i32 = 50015;
pub const CT_SPINNER: i32 = 50016;
pub const CT_TABITEM: i32 = 50019;
pub const CT_TEXT: i32 = 50020;
pub const CT_TREE: i32 = 50023;
pub const CT_TREEITEM: i32 = 50024;
pub const CT_CUSTOM: i32 = 50025;
pub const CT_GROUP: i32 = 50026;
pub const CT_DATAITEM: i32 = 50029;
pub const CT_DOCUMENT: i32 = 50030;
pub const CT_SPLITBUTTON: i32 = 50031;
pub const CT_WINDOW: i32 = 50032;
pub const CT_PANE: i32 = 50033;
pub const CT_TABLE: i32 = 50036;

/// The role word for a control, as the macOS helper words it ("button", "text field"…). None: not a control.
/// `editable`: a combo box you can type in, or a document you can edit (a text area, not a web page).
pub fn role_word(ct: i32, editable: bool, password: bool) -> Option<&'static str> {
    Some(match ct {
        CT_BUTTON => "button",
        CT_CHECKBOX => "checkbox",
        CT_COMBOBOX if editable => "combo box",
        CT_COMBOBOX => "dropdown",
        CT_EDIT if password => "password field",
        CT_EDIT => "text field",
        CT_DOCUMENT if editable => "text area",
        CT_HYPERLINK => "link",
        CT_RADIO => "radio",
        CT_SLIDER => "slider",
        CT_SPINNER => "stepper",
        CT_TABITEM => "tab",
        CT_SPLITBUTTON => "menu button",
        CT_MENUITEM => "menu item",
        CT_LISTITEM => "list item",
        CT_TREEITEM => "tree item",
        CT_DATAITEM => "item",
        _ => return None,
    })
}

/// Any element's role in find-text results: its control word, else its kind ("text", "image", "group").
pub fn kind_word(ct: i32) -> &'static str {
    match ct {
        CT_TEXT => "statictext",
        CT_IMAGE => "image",
        CT_GROUP => "group",
        CT_LIST => "list",
        CT_MENU => "menu",
        CT_DOCUMENT => "webarea",
        CT_WINDOW => "window",
        CT_PANE => "pane",
        CT_CUSTOM => "custom",
        CT_TABLE => "table",
        _ => "element",
    }
}

/// One character's key events for KEYEVENTF_UNICODE as (UTF-16 unit, key up): both halves of an emoji go down
/// before either comes up, so apps join them into one character.
pub fn unicode_strokes(ch: char) -> Vec<(u16, bool)> {
    let mut buf = [0u16; 2];
    let units = ch.encode_utf16(&mut buf);
    units.iter().map(|&u| (u, false)).chain(units.iter().map(|&u| (u, true))).collect()
}

/// Whether a type step may go ahead. Typing outside a text field fires page shortcuts, so normally the focused thing
/// must be editable. Apps that don't show their fields to UI Automation report only the window or a pane as focused:
/// there, right after a click at a spot, the typing goes into what was clicked.
pub fn may_type(editable: bool, focus_ct: Option<i32>, clicked_spot: bool) -> bool {
    editable || (clicked_spot && focus_ct.is_none_or(|c| c == CT_WINDOW || c == CT_PANE))
}

// ---------- text ----------

fn norm_unicode(s: &str) -> String {
    s.to_lowercase()
        .replace('\u{2026}', "...")
        .replace(['\u{2018}', '\u{2019}'], "'")
        .replace(['\u{201C}', '\u{201D}'], "\"")
        .replace(['\u{2013}', '\u{2014}'], "-")
        .replace('\u{00A0}', " ")
}

/// True for control types users directly click, toggle, select, or type into.
pub fn is_interactive_ct(ct: i32) -> bool {
    matches!(
        ct,
        CT_BUTTON
            | CT_HYPERLINK
            | CT_MENUITEM
            | CT_SPLITBUTTON
            | CT_TABITEM
            | CT_CHECKBOX
            | CT_RADIO
            | CT_COMBOBOX
            | CT_EDIT
            | CT_LISTITEM
            | CT_TREEITEM
            | CT_SLIDER
    )
}

/// Suggests visible controls ranked by similarity to `query` (deduped by role+label, truncated to 45 chars).
pub fn suggest_controls(controls: &[serde_json::Value], query: &str, max: usize) -> Vec<String> {
    if max == 0 {
        return vec![];
    }
    let q = fold(query);
    let q_tokens: Vec<&str> = q.split_whitespace().filter(|t| t.len() >= 2).collect();
    let mut ranked: Vec<(i32, usize, String, String)> = vec![];
    for (idx, c) in controls.iter().enumerate() {
        if c.get("offscreen").and_then(serde_json::Value::as_bool) == Some(true) {
            continue;
        }
        let label = c.get("label").and_then(serde_json::Value::as_str).unwrap_or("").trim();
        if label.is_empty() {
            continue;
        }
        let role = c.get("role").and_then(serde_json::Value::as_str).unwrap_or("control");
        let lf = fold(label);
        let sim = if q.is_empty() {
            0
        } else if lf == q {
            100
        } else if lf.contains(&q) {
            60
        } else if q.contains(&lf) && lf.chars().count() >= 3 {
            40
        } else {
            let l_tokens: Vec<&str> = lf.split_whitespace().collect();
            let mut score = 0i32;
            for qt in &q_tokens {
                if l_tokens.iter().any(|lt| lt == qt) {
                    score += 12;
                } else if lf.contains(qt) {
                    score += 6;
                }
            }
            score
        };
        let short: String = label.chars().take(45).collect();
        ranked.push((sim, idx, role.to_string(), short));
    }
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(max.min(ranked.len()));
    for (_, _, role, label) in ranked {
        if seen.insert((role.clone(), label.clone())) {
            out.push(format!("{role} \"{label}\""));
            if out.len() >= max {
                break;
            }
        }
    }
    out
}

/// Text as click_text compares it: lowercased, with smart quotes, dashes, nbsp and "…" normalized.
pub fn text_fold(s: &str) -> String {
    norm_unicode(s)
}

#[derive(Debug, PartialEq, Eq)]
pub enum TypeVerdict {
    Took,
    Dropped,
    Unconfirmed,
}
/// Whether typed text landed, from the focused field's readable value before and after (None: it gives none). Like the
/// Mac helper, an empty value counts as nothing to read: typing there is unconfirmed (check the screen), never a stop.
pub fn type_verdict(before: Option<&str>, now: Option<&str>, text: &str) -> TypeVerdict {
    let strip_zw = |v: &str| v.replace(['\u{200B}', '\u{FEFF}'], "");
    let now_clean = now.map(strip_zw);
    let Some(now) = now_clean.as_deref().filter(|v| !v.is_empty()) else { return TypeVerdict::Unconfirmed };
    let before_clean = strip_zw(before.unwrap_or(""));
    let want: String = fold(text).chars().take(40).collect();
    if now == before_clean && !fold(now).contains(&want) { TypeVerdict::Dropped } else { TypeVerdict::Took }
}
/// The done line for typing that couldn't be read back (the same words as the Mac helper's TYPED_UNCONFIRMED).
pub const TYPED_UNCONFIRMED: &str = "typed text, but couldn't confirm the field took it (check the screen)";

pub fn fold(s: &str) -> String {
    // "…" (one character) on the page and "..." typed from a screenshot are the same words.
    norm_unicode(s).replace(['*', ':'], "").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}
const JOINERS: &[char] = &['.', '/', ':', '@', '\\'];

/// How text (lowercased, trimmed) holds the query: 0 the whole text, 1 a whole word or phrase in it, 2 only inside
/// other words. Joined by . : _ / @ or \ isn't a word of its own: "speed" in "MTLSVideoP:speed.mp4" is part of a name.
pub fn match_score(low: &str, q: &str) -> usize {
    if low == q {
        return 0;
    }
    let (l, qc): (Vec<char>, Vec<char>) = (low.chars().collect(), q.chars().collect());
    let n = qc.len();
    if n == 0 || n > l.len() {
        return 2;
    }
    for i in 0..=l.len() - n {
        if l[i..i + n] != qc[..] {
            continue;
        }
        let before = i == 0 || !(is_word(l[i - 1]) || JOINERS.contains(&l[i - 1]));
        let j = i + n;
        let after = j == l.len() || (!is_word(l[j]) && !(JOINERS.contains(&l[j]) && j + 1 < l.len() && l[j + 1].is_alphanumeric()));
        if before && after {
            return 1;
        }
    }
    2
}

pub const MATCH_NAMES: [&str; 3] = ["exact", "word", "partial"];

/// What click_text may click: the words as a whole label or a whole word in one, never inside other words.
pub fn click_match(m: &str) -> bool {
    m != "partial"
}

/// A whole label or heading, not the same words buried in a paragraph.
pub fn whole_match(m: &str, text: &str, q: &str) -> bool {
    m != "partial" || text.chars().count() <= 40.max(q.chars().count() * 3)
}

// Clicks that delete, pay, send or sign out run only when the sidecar has asked the user ("confirmed").
// Kept in sync with RISKY_CLICK in sidecar/safety.mjs (its regex, written out).
fn risky_words() -> Vec<String> {
    let mut v: Vec<String> = [
        "delete", "remove", "erase", "destroy", "wipe", "reset", "deactivate", "unsubscribe", "pay", "purchase", "buy", "checkout", "check out",
        "send", "transfer", "withdraw", "uninstall", "empty trash", "discard", "sign out", "log out", "logout", "format", "revoke", "publish",
        "eliminar", "borrar", "pagar", "comprar", "enviar", "cerrar sesion", "cerrar sesión", "supprimer", "effacer", "payer", "acheter", "envoyer",
        "se deconnecter", "se déconnecter", "deconnexion", "déconnexion", "loschen", "löschen", "entfernen", "bezahlen", "kaufen", "senden",
        "abmelden", "excluir", "apagar", "terminar sessao", "terminar sessão", "elimina", "cancella", "paga", "acquista", "invia", "esci",
        "verwijderen", "betalen", "kopen", "verzenden", "uitloggen", "afmelden", "padam", "hapus", "bayar", "beli", "hantar", "kirim",
        "log keluar", "nyahlanggan",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    for who in ["", "my ", "your "] {
        v.push(format!("close {who}account"));
    }
    for who in ["", "my ", "your ", "the "] {
        for what in ["subscription", "plan", "membership", "account", "order"] {
            v.push(format!("cancel {who}{what}"));
        }
    }
    for who in ["", "the ", "your "] {
        v.push(format!("place {who}order"));
    }
    for what in ["payment", "order", "purchase", "transfer"] {
        v.push(format!("confirm {what}"));
    }
    v
}
const RISKY_CJK: &[&str] = &[
    "删除", "刪除", "移除", "清空", "支付", "付款", "购买", "購買", "发送", "發送", "退出登录", "登出", "注销", "削除", "消去", "支払", "購入", "送信", "ログアウト", "退会",
    "삭제", "결제", "구매", "전송", "보내기", "로그아웃",
];

pub fn risky(s: &str) -> bool {
    if RISKY_CJK.iter().any(|w| s.contains(w)) {
        return true;
    }
    let l: Vec<char> = s.to_lowercase().chars().collect();
    risky_words().iter().any(|w| {
        let p: Vec<char> = w.chars().collect();
        (0..(l.len() + 1).saturating_sub(p.len())).any(|i| {
            l[i..i + p.len()] == p[..] && (i == 0 || !l[i - 1].is_alphabetic()) && l.get(i + p.len()).is_none_or(|c| !c.is_alphabetic())
        })
    })
}

/// The waits (by index) that come right after a click or key, so they can end once the page has reacted.
pub fn react_waits(dos: &[&str]) -> Vec<usize> {
    let reacts = ["click", "click_text", "press_button", "key", "click_at", "choose"];
    (1..dos.len()).filter(|&i| dos[i] == "wait" && reacts.contains(&dos[i - 1])).collect()
}

/// Of many matches (every post's "Reply" button), the one that belongs with the anchor text: prefer vertically
/// overlapping same-row controls, then the first one at or below the anchor's top, else the nearest one above.
pub fn nearest_after(anchor: &Rect, cands: &[Rect]) -> Option<usize> {
    let same_row = |r: &Rect| r.max_y() >= anchor.y && r.y <= anchor.max_y();
    let row_cost = |r: &Rect| (r.mid_y() - anchor.mid_y()).abs() + (r.x - anchor.x).abs() * 0.25;
    let cost = |r: &Rect| (r.y - anchor.y) + (r.x - anchor.x).abs() * 0.2;
    let row = (0..cands.len()).filter(|&i| same_row(&cands[i])).min_by(|&a, &b| row_cost(&cands[a]).total_cmp(&row_cost(&cands[b])));
    row.or_else(|| (0..cands.len()).filter(|&i| cands[i].y >= anchor.y - 4.0).min_by(|&a, &b| cost(&cands[a]).total_cmp(&cost(&cands[b]))))
        .or_else(|| (0..cands.len()).min_by(|&a, &b| (anchor.y - cands[a].max_y()).total_cmp(&(anchor.y - cands[b].max_y()))))
}

/// On-screen text lines (y, x, text), top to bottom, capped.
pub fn page_text(mut found: Vec<(f64, f64, String)>, cap: usize) -> Vec<String> {
    found.sort_by(|a, b| if (a.0 - b.0).abs() > 4.0 { a.0.total_cmp(&b.0) } else { a.1.total_cmp(&b.1) });
    let (mut out, mut total) = (vec![], 0);
    for (k, (_, _, t)) in found.iter().enumerate() {
        let n = t.chars().count();
        if total + n > cap {
            out.push(format!("…({} more lines further down this screen; read_window shows them all)", found.len() - k));
            break;
        }
        out.push(t.clone());
        total += n + 1;
    }
    out
}

/// Text scrolled out of view, top to bottom. When it's long, the start and the end are kept, with a note between.
pub fn offscreen_text(mut found: Vec<(f64, String)>, cap: usize) -> Vec<String> {
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    let lines: Vec<String> = found.into_iter().map(|f| f.1).collect();
    if lines.iter().map(|l| l.chars().count() + 1).sum::<usize>() <= cap {
        return lines;
    }
    let (mut head, mut tail, mut h, mut t) = (vec![], vec![], 0, 0);
    for l in &lines {
        if h + l.chars().count() > cap / 2 {
            break;
        }
        head.push(l.clone());
        h += l.chars().count() + 1;
    }
    for l in lines.iter().rev() {
        if t + l.chars().count() > cap / 2 {
            break;
        }
        tail.insert(0, l.clone());
        t += l.chars().count() + 1;
    }
    let mid = lines.len() - head.len() - tail.len();
    head.push(format!("…({mid} more lines in between; point_at or click_text with their words scrolls there)"));
    head.extend(tail);
    head
}

// ---------- keys ----------

pub const MOD_CTRL: u8 = 1;
pub const MOD_SHIFT: u8 = 2;
pub const MOD_ALT: u8 = 4;
pub const MOD_WIN: u8 = 8;

fn key_alias(k: &str) -> Option<&'static str> {
    Some(match k {
        "*" | "multiply" | "times" => "shift+8",
        "+" | "plus" | "add" => "shift+=",
        "minus" | "subtract" => "-",
        "divide" | "slash" => "/",
        "equals" | "equal" => "=",
        "period" | "dot" | "decimal" => ".",
        "comma" => ",",
        "%" | "percent" => "shift+5",
        "(" => "shift+9",
        ")" => "shift+0",
        "!" => "shift+1",
        "@" => "shift+2",
        "#" => "shift+3",
        "$" => "shift+4",
        "^" => "shift+6",
        "&" => "shift+7",
        "_" => "shift+-",
        "?" => "shift+/",
        ":" => "shift+;",
        "\"" => "shift+'",
        "<" => "shift+,",
        ">" => "shift+.",
        "{" => "shift+[",
        "}" => "shift+]",
        "|" => "shift+\\",
        "~" => "shift+`",
        "page_up" | "pgup" => "pageup",
        "page_down" | "pgdn" => "pagedown",
        "arrowleft" => "left",
        "arrowright" => "right",
        "arrowup" => "up",
        "arrowdown" => "down",
        "spacebar" => "space",
        "back" => "backspace",
        "del" | "forwarddelete" => "delete",
        "ins" => "insert",
        _ => return None,
    })
}

/// A key's Windows virtual-key code. "delete" is the Delete key, as on Windows keyboards.
pub fn vk(name: &str) -> Option<u16> {
    let b = name.as_bytes();
    if b.len() == 1 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) {
        return Some(b[0].to_ascii_uppercase() as u16);
    }
    if let Some(n) = name.strip_prefix('f').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=24).contains(n)) {
        return Some(0x6F + n);
    }
    Some(match name {
        "return" | "enter" => 0x0D,
        "tab" => 0x09,
        "space" => 0x20,
        "backspace" => 0x08,
        "delete" => 0x2E,
        "insert" => 0x2D,
        "escape" | "esc" => 0x1B,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "=" => 0xBB,
        "-" => 0xBD,
        "/" => 0xBF,
        "." => 0xBE,
        "," => 0xBC,
        ";" => 0xBA,
        "'" => 0xDE,
        "[" => 0xDB,
        "]" => 0xDD,
        "\\" => 0xDC,
        "`" => 0xC0,
        _ => return None,
    })
}

/// Keys that need the "extended" flag when sent (arrows and the block above them).
pub fn is_extended(vk: u16) -> bool {
    (0x21..=0x28).contains(&vk) || vk == 0x2D || vk == 0x2E
}

/// "cmd+a", "shift+tab", "return", "*": the modifiers (cmd is Ctrl on Windows) and the key's code.
pub fn parse_combo(combo: &str) -> Option<(u8, u16)> {
    let mut c = combo.trim().to_lowercase().replace(' ', "");
    if let Some(a) = key_alias(&c) {
        c = a.to_string();
    }
    // "+" alone, or "cmd++": the last + is the key itself.
    let mut parts: Vec<String> = c.split('+').filter(|p| !p.is_empty()).map(String::from).collect();
    if c.ends_with("++") || c == "+" {
        parts.extend(["shift".into(), "=".into()]);
    }
    let parts: Vec<String> = parts.into_iter().flat_map(|p| key_alias(&p).map_or(vec![p.clone()], |a| a.split('+').map(String::from).collect())).collect();
    let (mut mods, mut key) = (0u8, None);
    for p in &parts {
        match p.as_str() {
            "cmd" | "command" | "ctrl" | "control" => mods |= MOD_CTRL,
            "opt" | "option" | "alt" => mods |= MOD_ALT,
            "shift" => mods |= MOD_SHIFT,
            "win" | "windows" | "meta" | "super" => mods |= MOD_WIN,
            other => key = vk(other),
        }
    }
    key.map(|k| (mods, k))
}

/// Parses one or more keys to hold simultaneously (e.g. "w", "shift", "shift+w+d", "up,right").
/// Deduplicates while preserving order, caps at 6 keys, and rejects unknown tokens.
pub fn parse_hold_keys(spec: &str) -> Option<Vec<u16>> {
    let mut out: Vec<u16> = Vec::new();
    for raw in spec.split(|c| c == '+' || c == ',') {
        let tok = raw.trim().to_lowercase();
        if tok.is_empty() {
            continue;
        }
        let expanded = key_alias(&tok).unwrap_or(tok.as_str());
        for part in expanded.split('+') {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            let code = match p {
                "shift" | "lshift" => 0x10,
                "rshift" => 0xA1,
                "ctrl" | "control" | "lctrl" | "cmd" | "command" => 0x11,
                "rctrl" => 0xA3,
                "alt" | "opt" | "option" | "lalt" => 0x12,
                "ralt" => 0xA5,
                "win" | "windows" | "meta" | "super" => 0x5B,
                other => vk(other)?,
            };
            if !out.contains(&code) {
                out.push(code);
            }
        }
    }
    if out.is_empty() || out.len() > 6 {
        return None;
    }
    Some(out)
}

// ---------- precise places: a guess fitted to the pixels ----------

/// Grows `m` by `r` pixels (square), so nearby ink counts as one piece: a word's letters, an icon's strokes.
fn dilate(m: &[bool], w: usize, h: usize, r: usize) -> Vec<bool> {
    if r == 0 {
        return m.to_vec();
    }
    let mut a = vec![false; w * h];
    for y in 0..h {
        let mut d = r + 1;
        for x in 0..w {
            d = if m[y * w + x] { 0 } else { d + 1 };
            if d <= r {
                a[y * w + x] = true;
            }
        }
        d = r + 1;
        for x in (0..w).rev() {
            d = if m[y * w + x] { 0 } else { d + 1 };
            if d <= r {
                a[y * w + x] = true;
            }
        }
    }
    let mut b = vec![false; w * h];
    for x in 0..w {
        let mut d = r + 1;
        for y in 0..h {
            d = if a[y * w + x] { 0 } else { d + 1 };
            if d <= r {
                b[y * w + x] = true;
            }
        }
        d = r + 1;
        for y in (0..h).rev() {
            d = if a[y * w + x] { 0 } else { d + 1 };
            if d <= r {
                b[y * w + x] = true;
            }
        }
    }
    b
}

/// The tight box of what's drawn in `px` (RGBA, w×h, top row first) that the guessed box `g` (pixels) was meant for.
/// The background is read off the edges; whatever differs from it is ink; ink within `join` px counts as one piece;
/// the pieces centred in the guess make the box. Else the nearest piece of about the right size, else None.
pub fn fit_box(px: &[u8], w: usize, h: usize, g: Rect, join: usize) -> Option<Rect> {
    if w < 3 || h < 3 || px.len() < w * h * 4 || g.is_empty() {
        return None;
    }
    let (mut rs, mut gs, mut bs) = (vec![], vec![], vec![]);
    let mut edge = |x: usize, y: usize| {
        let i = (y * w + x) * 4;
        rs.push(px[i]);
        gs.push(px[i + 1]);
        bs.push(px[i + 2]);
    };
    for x in 0..w {
        edge(x, 0);
        edge(x, h - 1);
    }
    for y in 1..h - 1 {
        edge(0, y);
        edge(w - 1, y);
    }
    let median = |a: &mut Vec<u8>| {
        a.sort_unstable();
        a[a.len() / 2] as i32
    };
    let bg = (median(&mut rs), median(&mut gs), median(&mut bs));
    let mut ink = vec![false; w * h];
    let mut count = 0;
    for i in 0..w * h {
        let d = (px[i * 4] as i32 - bg.0).abs().max((px[i * 4 + 1] as i32 - bg.1).abs()).max((px[i * 4 + 2] as i32 - bg.2).abs());
        if d > 38 {
            ink[i] = true;
            count += 1;
        }
    }
    if count == 0 || count as f64 > 0.6 * (w * h) as f64 {
        return None;
    }
    let joined = dilate(&ink, w, h, join);
    let mut label = vec![-1i32; w * h];
    let (mut pieces, mut sizes, mut stack): (Vec<Option<Rect>>, Vec<usize>, Vec<usize>) = (vec![], vec![], vec![]);
    for start in 0..w * h {
        if !joined[start] || label[start] >= 0 {
            continue;
        }
        let id = pieces.len() as i32;
        let (mut x0, mut y0, mut x1, mut y1, mut n) = (usize::MAX, usize::MAX, 0usize, 0usize, 0usize);
        label[start] = id;
        stack.push(start);
        while let Some(i) = stack.pop() {
            let (x, y) = (i % w, i / w);
            if ink[i] {
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(x);
                y1 = y1.max(y);
                n += 1;
            }
            let near = [(x > 0).then(|| i - 1), (x < w - 1).then(|| i + 1), (y > 0).then(|| i - w), (y < h - 1).then(|| i + w)];
            for j in near.into_iter().flatten() {
                if joined[j] && label[j] < 0 {
                    label[j] = id;
                    stack.push(j);
                }
            }
        }
        pieces.push((n > 0).then(|| Rect::new(x0 as f64, y0 as f64, (x1 - x0 + 1) as f64, (y1 - y0 + 1) as f64)));
        sizes.push(n);
    }
    let area = g.area();
    let roomy = g.inset(-g.w * 0.15, -g.h * 0.15);
    let mut pick: Option<Rect> = None;
    // Specks (anti-aliasing) and panels far bigger than the guess don't count.
    for (r, &n) in pieces.iter().zip(&sizes) {
        if let Some(r) = r {
            if n >= 3 && r.area() <= 6.0 * area && roomy.contains(r.mid_x(), r.mid_y()) {
                pick = Some(pick.map_or(*r, |p| p.union(r)));
            }
        }
    }
    if pick.is_none() {
        let mut best = f64::MAX;
        for (r, &n) in pieces.iter().zip(&sizes) {
            if let (Some(r), true) = (r, n >= 3) {
                let ratio = r.area() / area;
                let d = (r.mid_x() - g.mid_x()).hypot(r.mid_y() - g.mid_y());
                if ratio > 0.08 && ratio < 6.0 && d <= g.w.max(g.h) * 0.75 && d < best {
                    best = d;
                    pick = Some(*r);
                }
            }
        }
    }
    let p = pick?;
    let ratio = p.area() / area;
    (ratio > 0.04 && ratio < 6.0).then_some(p)
}

/// A guessed box (screen points) fitted to what's drawn around it in `img` (RGBA, iw×ih), a capture of `area`
/// (screen points). Letter-sized guesses join nothing, so neighbouring letters stay apart; bigger ones join ink
/// up to 3 points apart.
pub fn fit_rect(img: &[u8], iw: usize, ih: usize, area: Rect, g: Rect) -> Option<Rect> {
    let scale = iw as f64 / area.w.max(1.0);
    let pad = 12f64.max(0.6 * g.w.max(g.h));
    let want = g.inset(-pad, -pad).intersection(&area)?;
    let cut = Rect::new(((want.x - area.x) * scale).floor(), ((want.y - area.y) * scale).floor(), (want.w * scale).ceil(), (want.h * scale).ceil())
        .intersection(&Rect::new(0.0, 0.0, iw as f64, ih as f64))?;
    let (cx, cy, w, h) = (cut.x as usize, cut.y as usize, cut.w as usize, cut.h as usize);
    let mut buf = Vec::with_capacity(w * h * 4);
    for y in cy..cy + h {
        buf.extend_from_slice(&img[(y * iw + cx) * 4..(y * iw + cx + w) * 4]);
    }
    let (ox, oy) = (area.x + cut.x / scale, area.y + cut.y / scale);
    let gp = Rect::new((g.x - ox) * scale, (g.y - oy) * scale, g.w * scale, g.h * scale);
    let side = g.w.min(g.h);
    let join = if side < 16.0 { 0 } else { (3f64.min(side * 0.1) * scale).round() as usize };
    let r = fit_box(&buf, w, h, gp, join)?;
    Some(Rect::new(ox + r.x / scale, oy + r.y / scale, r.w / scale, r.h / scale))
}

// ---------- text read off the screen ----------

/// Where `q` is in one OCR'd line, given its words and their boxes. Phrases match whole words, ignoring case; a
/// single character matches anywhere, case and all, with a box cut from its word by position (refined later).
pub fn ocr_matches(words: &[(String, Rect)], q: &str) -> Vec<Rect> {
    let qc: Vec<char> = q.trim().chars().collect();
    if qc.is_empty() {
        return vec![];
    }
    if qc.len() == 1 {
        let mut out = vec![];
        for (t, r) in words {
            let cs: Vec<char> = t.chars().collect();
            for (i, c) in cs.iter().enumerate() {
                if *c == qc[0] {
                    let cw = r.w / cs.len() as f64;
                    out.push(Rect::new(r.x + cw * i as f64, r.y, cw, r.h));
                }
            }
        }
        return out;
    }
    // The line as one string, with where each word starts and ends in it.
    let (mut line, mut spans) = (Vec::<char>::new(), vec![]);
    for (t, _) in words {
        if !line.is_empty() {
            line.push(' ');
        }
        let s = line.len();
        line.extend(norm_unicode(t).chars());
        spans.push((s, line.len()));
    }
    let ql: Vec<char> = norm_unicode(q.trim()).chars().collect();
    if ql.is_empty() {
        return vec![];
    }
    let mut out = vec![];
    let mut i = 0;
    while i + ql.len() <= line.len() {
        let end = i + ql.len();
        let edge = |c: Option<&char>| c.is_none_or(|c| !c.is_alphanumeric());
        if line[i..end] == ql[..] && edge(i.checked_sub(1).and_then(|j| line.get(j))) && edge(line.get(end)) {
            let r = spans.iter().zip(words).filter(|((s, e), _)| *s < end && *e > i).map(|(_, (_, r))| *r).reduce(|a, b| a.union(&b));
            out.extend(r);
            i = end;
        } else {
            i += 1;
        }
    }
    let is_cjk = |c: char| matches!(c as u32,
        0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF
    );
    if out.is_empty() && ql.iter().any(|&c| is_cjk(c)) {
        let q_ns: Vec<char> = ql.into_iter().filter(|c| !c.is_whitespace()).collect();
        if !q_ns.is_empty() {
            let (mut joined, mut jspans) = (Vec::<char>::new(), vec![]);
            for (t, _) in words {
                let s = joined.len();
                joined.extend(norm_unicode(t).chars().filter(|c| !c.is_whitespace()));
                jspans.push((s, joined.len()));
            }
            let mut j = 0;
            while j + q_ns.len() <= joined.len() {
                let end = j + q_ns.len();
                if joined[j..end] == q_ns[..] {
                    let r = jspans.iter().zip(words).filter(|((s, e), _)| *s < end && *e > j).map(|(_, (_, r))| *r).reduce(|a, b| a.union(&b));
                    out.extend(r);
                    j = end;
                } else {
                    j += 1;
                }
            }
        }
    }
    out
}

// ---------- checks shared by `cargo test` and `--self-test` ----------

pub fn self_test() -> Vec<(&'static str, bool)> {
    let win = |id: i64, title: &str, w: f64, h: f64| Win { id, pid: 1, app: "App".into(), exe: "app".into(), title: title.into(), r: Rect::new(0.0, 0.0, w, h) };
    let mw = |v: Vec<Win>| main_window(&v).map(|w| w.id);
    let pw = |id: i64, pid: u32| Win { id, pid, ..Default::default() };
    let nw = |v: Vec<Win>| newer_windows(&v, &pw(2, 1)).iter().map(|w| w.id).collect::<Vec<_>>();
    let cw = |v: Vec<Win>| current_window(&v, &pw(2, 1)).map(|w| (w.id, w.r.x as i64, w.r.y as i64));
    let moved = Win { id: 2, pid: 1, r: Rect::new(40.0, 60.0, 600.0, 400.0), ..Default::default() };
    let canvas = |w: usize, h: usize, rects: &[Rect]| {
        let mut b = vec![0u8; w * h * 4];
        for i in 0..w * h {
            b[i * 4..i * 4 + 4].copy_from_slice(&[22, 24, 29, 255]);
        }
        for r in rects {
            for y in r.y as usize..r.max_y() as usize {
                for x in r.x as usize..r.max_x() as usize {
                    b[(y * w + x) * 4..(y * w + x) * 4 + 3].copy_from_slice(&[230, 230, 230]);
                }
            }
        }
        b
    };
    let img = canvas(100, 60, &[Rect::new(30.0, 10.0, 20.0, 20.0), Rect::new(70.0, 40.0, 6.0, 6.0)]);
    let strokes = canvas(80, 40, &[Rect::new(20.0, 10.0, 6.0, 20.0), Rect::new(28.0, 10.0, 6.0, 20.0)]);
    let words = |ws: &[(&str, f64)]| ws.iter().map(|(t, x)| (t.to_string(), Rect::new(*x, 0.0, 10.0 * t.chars().count() as f64, 12.0))).collect::<Vec<_>>();
    let line = words(&[("Harbor", 0.0), ("harbors", 70.0), ("Open", 150.0), ("now", 200.0)]);
    vec![
        ("a small untitled button over the main window is passed over", mw(vec![win(1, "", 183.0, 88.0), win(2, "CapCut", 1800.0, 1066.0)]) == Some(2)),
        ("even when the main window is untitled", mw(vec![win(1, "", 183.0, 88.0), win(2, "", 1800.0, 1066.0)]) == Some(2)),
        ("a titled small window in front is kept", mw(vec![win(1, "Export", 300.0, 200.0), win(2, "Doc", 1800.0, 1066.0)]) == Some(1)),
        ("a sizeable untitled window in front is kept", mw(vec![win(1, "", 900.0, 600.0), win(2, "Doc", 1800.0, 1066.0)]) == Some(1)),
        ("an app with only a small window still has it", mw(vec![win(1, "", 183.0, 88.0)]) == Some(1)),
        // Regression: click_text "Delete" searched the window the plan started on, not the document it had opened since.
        ("a window in front of the plan's window is searched", nw(vec![pw(5, 1), pw(2, 1)]) == vec![5]),
        ("windows behind the plan's window are not", nw(vec![pw(2, 1), pw(1, 1)]).is_empty()),
        ("another app's window in front is not", nw(vec![pw(9, 7), pw(5, 1), pw(2, 1)]) == vec![5]),
        ("the plan's window gone: that app's windows", nw(vec![pw(9, 7), pw(5, 1), pw(4, 1)]) == vec![5, 4]),
        ("at most 3, front first", nw(vec![pw(8, 1), pw(7, 1), pw(6, 1), pw(5, 1), pw(2, 1)]) == vec![8, 7, 6]),
        // Regression: the plan's window had closed, and click_text "Delete" still looked inside its old rectangle, so it
        // picked the dialog's sentence containing "delete" over the Delete button beside it.
        ("the plan's window still open: as it is now", cw(vec![pw(5, 1), moved]) == Some((2, 40, 60))),
        ("the plan's window gone: that app's front window", cw(vec![pw(9, 7), pw(5, 1), pw(4, 1)]) == Some((5, 0, 0))),
        ("the plan's window gone and none left: nothing", cw(vec![]).is_none()),
        ("another app's windows are never taken", cw(vec![pw(9, 7), pw(8, 7)]).is_none()),
        ("an app is found by its program name", app_matches("Microsoft Edge", "msedge", "msedge") && app_matches("Notepad", "notepad", "notepad.exe")),
        ("an app is found by its own name", app_matches("Microsoft Edge", "msedge", "edge") && !app_matches("Microsoft Edge", "msedge", "")),
        ("'browser' finds a browser, not other apps", app_matches("Google Chrome", "chrome", "browser") && !app_matches("Notepad", "notepad", "browser")),
        ("typing after a click in an app that hides its fields", may_type(false, Some(CT_WINDOW), true) && may_type(false, Some(CT_PANE), true)),
        ("a character types as one key down and up", unicode_strokes('ü') == vec![(0xFC, false), (0xFC, true)]),
        ("an emoji's two halves go down together, then up", unicode_strokes('\u{1F600}') == vec![(0xD83D, false), (0xDE00, false), (0xD83D, true), (0xDE00, true)]),
        ("no typing in such an app without a click first", !may_type(false, Some(CT_WINDOW), false)),
        ("no typing on a web page outside a field, even after a click", !may_type(false, Some(CT_DOCUMENT), true)),
        ("typing in a real text field", may_type(true, Some(CT_EDIT), false)),
        ("a word inside a file name isn't a word match", match_score("mtlsvideop:speed.mp4", "speed") == 2),
        ("so click_text won't click it", !click_match(MATCH_NAMES[match_score("mtlsvideop:speed.mp4", "speed")])),
        ("inside a longer word isn't clickable", !click_match(MATCH_NAMES[match_score("following", "follow")])),
        ("the whole label matches", match_score("speed", "speed") == 0),
        ("a whole word in a label matches", match_score("save changes", "save") == 1 && match_score("speed:", "speed") == 1 && match_score("next \u{2192}", "next") == 1),
        ("an amount with symbols matches", match_score("total $1,250", "$1,250") == 1),
        ("wait after a click, before a screenshot, can end early", react_waits(&["click_at", "wait", "take_screenshot"]) == vec![1]),
        ("wait at the end after a key can end early", react_waits(&["fill", "key", "wait"]) == vec![2]),
        ("a wait first or after typing runs in full", react_waits(&["wait", "type", "wait", "read_window"]).is_empty()),
        ("each wait after a click counts", react_waits(&["click_at", "wait", "click_at", "wait", "take_screenshot"]) == vec![1, 3]),
        ("risky labels need a yes", risky("Delete account") && risky("Place your order") && risky("Cancel my subscription") && risky("Löschen") && risky("削除する")),
        ("everyday labels don't", !risky("Save") && !risky("Undelete") && !risky("Sender name") && !risky("Cancel") && !risky("Payment details")),
        ("cmd is Ctrl on Windows", parse_combo("cmd+a") == Some((MOD_CTRL, 0x41)) && parse_combo("Cmd + S") == Some((MOD_CTRL, 0x53))),
        ("named and symbol keys", parse_combo("return") == Some((0, 0x0D)) && parse_combo("shift+tab") == Some((MOD_SHIFT, 0x09)) && parse_combo("*") == Some((MOD_SHIFT, 0x38)) && parse_combo("+") == Some((MOD_SHIFT, 0xBB))),
        ("cmd++ zooms in, ctrl+end goes to the end", parse_combo("cmd++") == Some((MOD_CTRL | MOD_SHIFT, 0xBB)) && parse_combo("ctrl+end") == Some((MOD_CTRL, 0x23))),
        ("unknown keys fail", parse_combo("cmd+banana").is_none() && parse_combo("").is_none()),
        ("terminals and password apps are hands-off", hands_off("cmd") == Some("Command Prompt") && hands_off("WindowsTerminal").is_some() && hands_off("KeePassXC").is_some()),
        ("everyday apps aren't", hands_off("notepad").is_none() && hands_off("msedge").is_none()),
        ("a guess a few pixels off fits the square", fit_box(&img, 100, 60, Rect::new(25.0, 5.0, 20.0, 20.0), 0) == Some(Rect::new(30.0, 10.0, 20.0, 20.0))),
        ("a loose guess round a small dot fits the dot", fit_box(&img, 100, 60, Rect::new(63.0, 33.0, 20.0, 20.0), 0) == Some(Rect::new(70.0, 40.0, 6.0, 6.0))),
        ("a guess on empty space fits nothing", fit_box(&canvas(100, 60, &[Rect::new(2.0, 2.0, 4.0, 4.0)]), 100, 60, Rect::new(60.0, 30.0, 20.0, 20.0), 0).is_none()),
        ("an icon's strokes join", fit_box(&strokes, 80, 40, Rect::new(18.0, 8.0, 18.0, 24.0), 3) == Some(Rect::new(20.0, 10.0, 14.0, 20.0))),
        ("a letter-sized guess keeps neighbours apart", fit_box(&strokes, 80, 40, Rect::new(19.0, 9.0, 8.0, 22.0), 0) == Some(Rect::new(20.0, 10.0, 6.0, 20.0))),
        ("a fitted rect maps back to screen points", fit_rect(&img, 100, 60, Rect::new(500.0, 300.0, 50.0, 30.0), Rect::new(512.0, 302.0, 10.0, 10.0)) == Some(Rect::new(515.0, 305.0, 10.0, 10.0))),
        ("OCR words match whole words only", ocr_matches(&line, "harbor") == vec![Rect::new(0.0, 0.0, 60.0, 12.0)]),
        ("an OCR phrase spans its words", ocr_matches(&line, "open now") == vec![Rect::new(150.0, 0.0, 80.0, 12.0)]),
        ("one character is cut from its word, case and all", ocr_matches(&line, "O") == vec![Rect::new(150.0, 0.0, 10.0, 12.0)]),
        ("the item below the anchor wins", nearest_after(&Rect::new(0.0, 100.0, 50.0, 10.0), &[Rect::new(0.0, 50.0, 20.0, 10.0), Rect::new(0.0, 130.0, 20.0, 10.0), Rect::new(0.0, 300.0, 20.0, 10.0)]) == Some(1)),
        ("click_text \"Add a reply...\" finds \"Add a reply…\"", text_fold("Add a reply…").contains(&text_fold("Add a reply...")) && match_score(&text_fold("Add a reply…"), &text_fold("Add a reply...")) == 0),
        // Regression (v0.2.10, 2026-11-27): a field that gives no value to read stopped every typing as not typed; like the
        // Mac helper it's unconfirmed (typed, check the screen). A readable field that kept its old text still stops.
        ("a field with nothing to read back is unconfirmed", type_verdict(None, None, "Thank you") == TypeVerdict::Unconfirmed && type_verdict(Some(""), Some(""), "Thank you") == TypeVerdict::Unconfirmed),
        ("a field that shows the text after typing took it", type_verdict(Some(""), Some("Thank you"), "Thank you") == TypeVerdict::Took),
        ("a field that kept its old text stops", type_verdict(Some("old search"), Some("old search"), "new") == TypeVerdict::Dropped),
        ("a label's … matches three typed dots", fold("Add a reply…") == fold("Add a reply...") && fold("Add a reply…").contains(&fold("Add a reply..."))),
        ("long scrolled-off text keeps its start and end", offscreen_text((0..50).map(|i| (i as f64, format!("line number {i}"))).collect(), 100).last().map(String::as_str) == Some("line number 49")),
        ("base64_encode matches RFC 4648", base64_encode(b"") == "" && base64_encode(b"f") == "Zg==" && base64_encode(b"fo") == "Zm8=" && base64_encode(b"foo") == "Zm9v" && base64_encode(b"foobar") == "Zm9vYmFy"),
        ("frame_signature returns 64 samples and detects change", {
            let dark = vec![10u8; 64 * 64 * 4];
            let bright = vec![240u8; 64 * 64 * 4];
            let sd = frame_signature(&dark, 64, 64);
            let sb = frame_signature(&bright, 64, 64);
            sd.len() == 64 && sb.len() == 64 && signature_diff(&sd, &sd) == 0.0 && signature_diff(&sd, &sb) > 0.8 && signature_diff(&sd, &[]) == 1.0 && frame_signature(&[], 0, 0).is_empty()
        }),
        ("user_moved_mouse detects movement past threshold", !user_moved_mouse((100, 100), (140, 100), 40) && user_moved_mouse((100, 100), (141, 100), 40) && user_moved_mouse((100, 100), (100, 59), 40)),
        ("parse_daemon_request parses valid JSON lines and rejects bad ones", {
            parse_daemon_request(r#"{"id":7,"cmd":"capture-mem","args":["screen","1280"]}"#) == Some((7, "capture-mem".into(), vec!["screen".into(), "1280".into()]))
                && parse_daemon_request(r#"{"id":1,"cmd":"windows"}"#) == Some((1, "windows".into(), vec![]))
                && parse_daemon_request("not json").is_none()
                && parse_daemon_request(r#"{"cmd":"windows"}"#).is_none()
        }),
        ("base64_decode roundtrips and rejects invalid input", {
            base64_decode("") == Some(vec![])
                && base64_decode("Zg==") == Some(b"f".to_vec())
                && base64_decode("Zm8=") == Some(b"fo".to_vec())
                && base64_decode("Zm9v") == Some(b"foo".to_vec())
                && base64_decode("Zm9v YmFy") == Some(b"foobar".to_vec())
                && base64_decode("abc").is_none()
                && base64_decode("Zm9!").is_none()
        }),
        ("downsample_rgba_to_rgb strips alpha and resamples cleanly", {
            let src = vec![
                10, 20, 30, 255, 40, 50, 60, 255,
                70, 80, 90, 255, 100, 110, 120, 255,
            ];
            let same = downsample_rgba_to_rgb(&src, 2, 2, 2, 2);
            let small = downsample_rgba_to_rgb(&src, 2, 2, 1, 1);
            same == vec![10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]
                && small.len() == 3
                && downsample_rgba_to_rgb(&[], 0, 0, 1, 1).is_empty()
        }),
        ("plan_needs_controls and remaining_needs_controls detect UIA steps", {
            let s1 = vec![serde_json::json!({"do":"scroll","direction":"down"}), serde_json::json!({"do":"key","key":"ctrl+t"})];
            let s2 = vec![serde_json::json!({"do":"scroll","direction":"down"}), serde_json::json!({"do":"click_text","text":"Save"})];
            let s3 = vec![serde_json::json!({"do":"click_at","x":10,"y":20,"id":3})];
            !plan_needs_controls(&s1)
                && plan_needs_controls(&s2)
                && plan_needs_controls(&s3)
                && remaining_needs_controls(&s2, 0)
                && !remaining_needs_controls(&s2, 1)
        }),
        ("fast_vk only allows safe media and volume keys", {
            fast_vk("volume_mute") == Some(0xAD)
                && fast_vk("volume_down") == Some(0xAE)
                && fast_vk("volume_up") == Some(0xAF)
                && fast_vk("next") == Some(0xB0)
                && fast_vk("previous") == Some(0xB1)
                && fast_vk("stop") == Some(0xB2)
                && fast_vk("play_pause") == Some(0xB3)
                && fast_vk("delete").is_none()
                && fast_vk("enter").is_none()
        }),
        ("BGRA signature and downsample match RGBA equivalents", {
            let rgba: Vec<u8> = (0..(16 * 16)).flat_map(|i| {
                let r = ((i * 37) & 0xFF) as u8;
                let g = ((i * 73) & 0xFF) as u8;
                let b = ((i * 19) & 0xFF) as u8;
                [r, g, b, 255]
            }).collect();
            let bgra: Vec<u8> = rgba.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], 255]).collect();
            frame_signature_bgra(&bgra, 16, 16) == frame_signature(&rgba, 16, 16)
                && downsample_bgra_to_rgb(&bgra, 16, 16, 16, 16) == downsample_rgba_to_rgb(&rgba, 16, 16, 16, 16)
                && downsample_bgra_to_rgb(&bgra, 16, 16, 8, 8) == downsample_rgba_to_rgb(&rgba, 16, 16, 8, 8)
                && downsample_bgra_to_rgb(&[], 0, 0, 1, 1).is_empty()
                && frame_signature_bgra(&[], 0, 0).is_empty()
        }),
        ("pick_tab_index handles numbers, ordinals, last, browser suffixes, and fuzzy titles", {
            let tabs = vec![
                "Inbox - Gmail - Google Chrome".into(),
                "YouTube - Audio playing - Brave".into(),
                "kanhaal/jarvis · GitHub - Microsoft Edge".into(),
                "WhatsApp Web".into(),
            ];
            let s = vec![serde_json::json!({"do":"switch_tab","text":"YouTube"})];
            pick_tab_index(&tabs, "1") == Some(0)
                && pick_tab_index(&tabs, "second") == Some(1)
                && pick_tab_index(&tabs, "3rd") == Some(2)
                && pick_tab_index(&tabs, "last") == Some(3)
                && pick_tab_index(&tabs, "-1") == Some(3)
                && pick_tab_index(&tabs, "youtube") == Some(1)
                && pick_tab_index(&tabs, "gmail") == Some(0)
                && pick_tab_index(&tabs, "jarvis github") == Some(2)
                && pick_tab_index(&tabs, "whatsapp") == Some(3)
                && pick_tab_index(&tabs, "nonexistent").is_none()
                && pick_tab_index(&[], "1").is_none()
                && !plan_needs_controls(&s)
        }),
        ("text_fold and fold normalize smart quotes, dashes, and nbsp", {
            text_fold("Don\u{2019}t allow") == "don't allow"
                && fold("Don\u{2019}t  allow") == "don't allow"
                && text_fold("Sign\u{00A0}in") == "sign in"
                && fold("Sign\u{00A0}in") == "sign in"
                && text_fold("Auto\u{2013}save") == "auto-save"
                && fold("Auto\u{2014}save") == "auto-save"
        }),
        ("is_interactive_ct classifies interactive vs static control types", {
            is_interactive_ct(CT_BUTTON)
                && is_interactive_ct(CT_HYPERLINK)
                && is_interactive_ct(CT_EDIT)
                && !is_interactive_ct(CT_TEXT)
                && !is_interactive_ct(CT_GROUP)
        }),
        ("suggest_controls ranks matches first, skips offscreen, dedupes, and respects max", {
            let ctrls = vec![
                serde_json::json!({"role":"button","label":"Cancel"}),
                serde_json::json!({"role":"button","label":"Send Message","offscreen":true}),
                serde_json::json!({"role":"button","label":"Send"}),
                serde_json::json!({"role":"button","label":"Send"}),
                serde_json::json!({"role":"link","label":"Sender Settings"}),
                serde_json::json!({"role":"button","label":""}),
            ];
            let s = suggest_controls(&ctrls, "send", 2);
            s == vec!["button \"Send\"", "link \"Sender Settings\""]
                && suggest_controls(&ctrls, "send", 0).is_empty()
        }),
        ("plan_needs_controls detects hover text while skipping hover coords, drag, and wait_for", {
            let h_text = vec![serde_json::json!({"do":"hover","text":"Profile"})];
            let h_xy = vec![serde_json::json!({"do":"hover","x":10,"y":20})];
            let drag = vec![serde_json::json!({"do":"drag","x":10,"y":20,"to_x":100,"to_y":200})];
            let wf = vec![serde_json::json!({"do":"wait_for","text":"Saved"})];
            plan_needs_controls(&h_text)
                && !plan_needs_controls(&h_xy)
                && !plan_needs_controls(&drag)
                && !plan_needs_controls(&wf)
        }),
        ("parse_hold_keys parses single, modifier, combo, and comma-separated keys and rejects invalid input", {
            parse_hold_keys("w") == Some(vec![b'W' as u16])
                && parse_hold_keys("shift") == Some(vec![0x10])
                && parse_hold_keys("shift+w+d") == Some(vec![0x10, b'W' as u16, b'D' as u16])
                && parse_hold_keys("up,right") == Some(vec![0x26, 0x27])
                && parse_hold_keys("w+w+d") == Some(vec![b'W' as u16, b'D' as u16])
                && parse_hold_keys("banana").is_none()
                && parse_hold_keys("").is_none()
                && parse_hold_keys("a+b+c+d+e+f+g").is_none()
        }),
        ("plan_needs_controls returns false for key_hold, mouse_move, and mouse_hold", {
            let s = vec![
                serde_json::json!({"do":"key_hold","key":"w","duration_ms":300}),
                serde_json::json!({"do":"mouse_move","dx":50,"dy":-10}),
                serde_json::json!({"do":"mouse_hold","button":"left","duration_ms":200}),
            ];
            !plan_needs_controls(&s)
        }),
        ("downsample_*_into reuses buffers and matches allocating wrappers", {
            let rgba: Vec<u8> = (0..(12 * 10)).flat_map(|i| {
                [((i * 41) & 0xFF) as u8, ((i * 67) & 0xFF) as u8, ((i * 23) & 0xFF) as u8, 255]
            }).collect();
            let bgra: Vec<u8> = rgba.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], 255]).collect();
            let mut buf = Vec::new();
            let mut lut = Vec::new();
            downsample_bgra_to_rgb_into(&bgra, 12, 10, 6, 5, &mut buf, &mut lut);
            let ok1 = buf == downsample_bgra_to_rgb(&bgra, 12, 10, 6, 5);
            downsample_bgra_to_rgb_into(&bgra, 12, 10, 12, 10, &mut buf, &mut lut);
            let ok2 = buf == downsample_bgra_to_rgb(&bgra, 12, 10, 12, 10);
            downsample_rgba_to_rgb_into(&rgba, 12, 10, 5, 4, &mut buf, &mut lut);
            let ok3 = buf == downsample_rgba_to_rgb(&rgba, 12, 10, 5, 4);
            downsample_rgba_to_rgb_into(&rgba, 12, 10, 12, 10, &mut buf, &mut lut);
            let ok4 = buf == downsample_rgba_to_rgb(&rgba, 12, 10, 12, 10);
            downsample_bgra_to_rgb_into(&[], 0, 0, 4, 4, &mut buf, &mut lut);
            let ok5 = buf.is_empty();
            ok1 && ok2 && ok3 && ok4 && ok5
        }),
        ("is_blank_frame handles zero, alpha-only, on-stride, and off-stride non-black pixels", {
            let zero = vec![0u8; 1024 * 4];
            let mut alpha_only = vec![0u8; 256 * 4];
            for p in alpha_only.chunks_exact_mut(4) { p[3] = 255; }
            let mut on_stride = zero.clone();
            on_stride[64 * 4 + 2] = 1;
            let mut off_stride = zero.clone();
            off_stride[63 * 4 + 1] = 1;
            is_blank_frame(&[])
                && is_blank_frame(&zero)
                && is_blank_frame(&alpha_only)
                && !is_blank_frame(&on_stride)
                && !is_blank_frame(&off_stride)
        }),
        ("strided BGRA helpers handle padded DXGI row pitch identically to packed frames", {
            let (w, h, pad) = (8usize, 6usize, 12usize);
            let packed_row = w * 4;
            let pitch = packed_row + pad;
            let mut packed = vec![0u8; packed_row * h];
            let mut strided = vec![0xAAu8; pitch * h];
            for y in 0..h {
                for x in 0..w {
                    let b = ((y * 31 + x * 17) & 0xFF) as u8;
                    let g = ((y * 13 + x * 43) & 0xFF) as u8;
                    let r = ((y * 53 + x * 7) & 0xFF) as u8;
                    let pi = y * packed_row + x * 4;
                    let si = y * pitch + x * 4;
                    packed[pi..pi + 4].copy_from_slice(&[b, g, r, 255]);
                    strided[si..si + 4].copy_from_slice(&[b, g, r, 255]);
                }
            }
            let sig_p = frame_signature_bgra(&packed, w, h);
            let sig_s = frame_signature_bgra_strided(&strided, w, h, pitch);
            let mut out_p = Vec::new();
            let mut out_s = Vec::new();
            let mut lut = Vec::new();
            downsample_bgra_to_rgb_into(&packed, w, h, 4, 3, &mut out_p, &mut lut);
            downsample_bgra_strided_to_rgb_into(&strided, w, h, pitch, 4, 3, &mut out_s, &mut lut);
            let mut out_same_p = Vec::new();
            let mut out_same_s = Vec::new();
            downsample_bgra_to_rgb_into(&packed, w, h, w, h, &mut out_same_p, &mut lut);
            downsample_bgra_strided_to_rgb_into(&strided, w, h, pitch, w, h, &mut out_same_s, &mut lut);
            sig_p.len() == 64
                && sig_p == sig_s
                && out_p == out_s
                && out_same_p == out_same_s
                && frame_signature_bgra_strided(&strided, w, h, packed_row - 4).is_empty()
        }),
        ("patch_signature_bgra detects local click changes and pick_ocr_interactive_index disambiguates uniquely", {
            let a = vec![20u8; 16 * 16 * 4];
            let mut b = a.clone();
            for y in 0..4 {
                for x in 0..4 {
                    let i = (y * 16 + x) * 4;
                    b[i] = 240;
                    b[i + 1] = 240;
                    b[i + 2] = 240;
                }
            }
            let sa = patch_signature_bgra(&a, 16, 16);
            let sb = patch_signature_bgra(&b, 16, 16);
            let ocr = [Rect::new(10.0, 10.0, 40.0, 20.0), Rect::new(200.0, 10.0, 40.0, 20.0)];
            let unique_btn = [Rect::new(195.0, 5.0, 60.0, 30.0)];
            let both_btn = [Rect::new(5.0, 5.0, 60.0, 30.0), Rect::new(195.0, 5.0, 60.0, 30.0)];
            sa.len() == 16
                && signature_diff(&sa, &sa) == 0.0
                && signature_diff(&sa, &sb) > 0.012
                && pick_ocr_interactive_index(&ocr, &unique_btn) == Some(1)
                && pick_ocr_interactive_index(&ocr, &both_btn).is_none()
                && pick_ocr_interactive_index(&ocr, &[]).is_none()
        }),
        ("type_verdict ignores zero-width chars in rich-text editors", {
            type_verdict(Some("\u{200B}"), Some("\u{200B}"), "hi") == TypeVerdict::Unconfirmed
                && type_verdict(Some("\u{FEFF}"), Some("\u{FEFF}"), "hi") == TypeVerdict::Unconfirmed
                && type_verdict(Some("\u{200B}old"), Some("\u{200B}old"), "new") == TypeVerdict::Dropped
                && type_verdict(Some("\u{200B}"), Some("\u{200B}hello"), "hello") == TypeVerdict::Took
        }),
        ("nearest_after prefers vertically overlapping same-row control", {
            let anchor = Rect::new(20.0, 100.0, 80.0, 20.0);
            let cands = [
                Rect::new(20.0, 130.0, 60.0, 20.0),
                Rect::new(140.0, 102.0, 60.0, 20.0),
                Rect::new(300.0, 102.0, 60.0, 20.0),
            ];
            nearest_after(&anchor, &cands) == Some(1)
        }),
        ("ocr_matches normalizes unicode punctuation and matches space-split CJK", {
            let uni = words(&[("Don\u{2019}t", 0.0), ("allow", 60.0)]);
            let cjk = words(&[("設", 0.0), ("定", 20.0), ("開", 50.0), ("く", 70.0)]);
            ocr_matches(&uni, "don't allow") == vec![Rect::new(0.0, 0.0, 110.0, 12.0)]
                && ocr_matches(&cjk, "設定") == vec![Rect::new(0.0, 0.0, 30.0, 12.0)]
        }),
        ("signature_max_diff returns max normalized diff and 1.0 on mismatch", {
            let a = [10u8, 20, 30];
            let b = [10u8, 20, 255];
            signature_max_diff(&a, &a) == 0.0
                && (signature_max_diff(&a, &b) - (225.0 / 255.0)).abs() < 1e-9
                && signature_max_diff(&a, &[10, 20]) == 1.0
                && signature_max_diff(&[], &[]) == 1.0
        }),
    ]
}

// ---------- Skydive daemon & live-vision pure helpers (tested on all platforms) ----------

/// RFC 4648 standard base64 encoder with zero external dependencies (pushes ASCII bytes directly).
pub fn base64_encode(bytes: &[u8]) -> String {
    const LUT: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(LUT[((n >> 18) & 63) as usize]);
        out.push(LUT[((n >> 12) & 63) as usize]);
        out.push(if chunk.len() > 1 { LUT[((n >> 6) & 63) as usize] } else { b'=' });
        out.push(if chunk.len() > 2 { LUT[(n & 63) as usize] } else { b'=' });
    }
    String::from_utf8(out).unwrap_or_default()
}

/// RFC 4648 standard base64 decoder with zero external dependencies (ignores ASCII whitespace).
pub fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |b: u8| -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let bytes: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if bytes.is_empty() {
        return Some(Vec::new());
    }
    if bytes.len() % 4 != 0 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.chunks_exact(4) {
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        let pad_c = chunk[2] == b'=';
        let pad_d = chunk[3] == b'=';
        if pad_c && !pad_d {
            return None;
        }
        let c = if pad_c { 0 } else { val(chunk[2])? };
        let d = if pad_d { 0 } else { val(chunk[3])? };
        let n = ((a as u32) << 18) | ((b as u32) << 12) | ((c as u32) << 6) | (d as u32);
        out.push(((n >> 16) & 0xFF) as u8);
        if !pad_c {
            out.push(((n >> 8) & 0xFF) as u8);
        }
        if !pad_d {
            out.push((n & 0xFF) as u8);
        }
    }
    Some(out)
}

/// Fast strided blank-frame check (samples every 64th pixel before doing an exact pass if all sampled are black).
pub fn is_blank_frame(px: &[u8]) -> bool {
    if px.is_empty() {
        return true;
    }
    if px.chunks_exact(4).step_by(64).any(|p| p[0] != 0 || p[1] != 0 || p[2] != 0) {
        return false;
    }
    px.chunks_exact(4).all(|p| p[0] == 0 && p[1] == 0 && p[2] == 0)
}

/// Zero-alloc RGBA downsample directly into caller-owned RGB and X-LUT buffers.
pub fn downsample_rgba_to_rgb_into(rgba: &[u8], w: usize, h: usize, nw: usize, nh: usize, out: &mut Vec<u8>, x_lut: &mut Vec<usize>) {
    if w == 0 || h == 0 || nw == 0 || nh == 0 || rgba.len() < w.saturating_mul(h).saturating_mul(4) {
        out.clear();
        return;
    }
    let out_len = nw.saturating_mul(nh).saturating_mul(3);
    out.resize(out_len, 0);
    if nw == w && nh == h {
        for (dst, p) in out.chunks_exact_mut(3).zip(rgba[..w * h * 4].chunks_exact(4)) {
            dst[0] = p[0];
            dst[1] = p[1];
            dst[2] = p[2];
        }
        return;
    }
    let x_step = (w as u64 * 65536) / nw as u64;
    let y_step = (h as u64 * 65536) / nh as u64;
    x_lut.clear();
    x_lut.reserve(nw);
    for dx in 0..nw {
        let sx = (((dx as u64 * x_step) + x_step / 2) >> 16) as usize;
        x_lut.push(sx.min(w - 1) * 4);
    }
    let src_stride = w * 4;
    let dst_stride = nw * 3;
    for dy in 0..nh {
        let sy = (((dy as u64 * y_step) + y_step / 2) >> 16) as usize;
        let row_base = sy.min(h - 1) * src_stride;
        let src_row = &rgba[row_base..row_base + src_stride];
        let dst_row = &mut out[dy * dst_stride..(dy + 1) * dst_stride];
        for (dst, &off) in dst_row.chunks_exact_mut(3).zip(x_lut.iter()) {
            dst[0] = src_row[off];
            dst[1] = src_row[off + 1];
            dst[2] = src_row[off + 2];
        }
    }
}

/// Single-pass RGBA downsample directly into RGB bytes (avoids cloning RGBA or resizing with alpha).
pub fn downsample_rgba_to_rgb(rgba: &[u8], w: usize, h: usize, nw: usize, nh: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut x_lut = Vec::new();
    downsample_rgba_to_rgb_into(rgba, w, h, nw, nh, &mut out, &mut x_lut);
    out
}

/// True when any step in `steps` requires reading the UI Automation control tree.
pub fn plan_needs_controls(steps: &[serde_json::Value]) -> bool {
    steps.iter().any(|s| {
        let act = s.get("do").and_then(serde_json::Value::as_str).unwrap_or("");
        matches!(act, "focus" | "click" | "set" | "press_button" | "fill" | "choose" | "click_text")
            || (act == "hover" && s.get("text").and_then(serde_json::Value::as_str).is_some_and(|t| !t.is_empty()))
            || s.get("id").is_some_and(|v| !v.is_null())
    })
}

/// True when any step strictly after `after_idx` needs the UI Automation control tree refreshed.
pub fn remaining_needs_controls(steps: &[serde_json::Value], after_idx: usize) -> bool {
    after_idx + 1 < steps.len() && plan_needs_controls(&steps[after_idx + 1..])
}

/// Strict allowlist mapping safe media and volume key names to Windows virtual-key codes.
pub fn fast_vk(name: &str) -> Option<u16> {
    match name {
        "volume_mute" => Some(0xAD),
        "volume_down" => Some(0xAE),
        "volume_up" => Some(0xAF),
        "media_next" | "next" => Some(0xB0),
        "media_prev" | "previous" => Some(0xB1),
        "media_stop" | "stop" => Some(0xB2),
        "media_play_pause" | "play_pause" => Some(0xB3),
        _ => None,
    }
}

/// Zero-alloc strided BGRA downsample directly into caller-owned RGB and X-LUT buffers (supports DXGI RowPitch padding).
pub fn downsample_bgra_strided_to_rgb_into(
    bgra: &[u8],
    w: usize,
    h: usize,
    row_pitch: usize,
    nw: usize,
    nh: usize,
    out: &mut Vec<u8>,
    x_lut: &mut Vec<usize>,
) {
    let packed_row = w.saturating_mul(4);
    let needed = row_pitch.saturating_mul(h.saturating_sub(1)).saturating_add(packed_row);
    if w == 0 || h == 0 || nw == 0 || nh == 0 || row_pitch < packed_row || bgra.len() < needed {
        out.clear();
        return;
    }
    let out_len = nw.saturating_mul(nh).saturating_mul(3);
    out.resize(out_len, 0);
    if nw == w && nh == h {
        let dst_stride = w * 3;
        for dy in 0..h {
            let src_row = &bgra[dy * row_pitch..dy * row_pitch + packed_row];
            let dst_row = &mut out[dy * dst_stride..(dy + 1) * dst_stride];
            for (dst, p) in dst_row.chunks_exact_mut(3).zip(src_row.chunks_exact(4)) {
                dst[0] = p[2];
                dst[1] = p[1];
                dst[2] = p[0];
            }
        }
        return;
    }
    let x_step = (w as u64 * 65536) / nw as u64;
    let y_step = (h as u64 * 65536) / nh as u64;
    x_lut.clear();
    x_lut.reserve(nw);
    for dx in 0..nw {
        let sx = (((dx as u64 * x_step) + x_step / 2) >> 16) as usize;
        x_lut.push(sx.min(w - 1) * 4);
    }
    let dst_stride = nw * 3;
    for dy in 0..nh {
        let sy = (((dy as u64 * y_step) + y_step / 2) >> 16) as usize;
        let row_base = sy.min(h - 1) * row_pitch;
        let src_row = &bgra[row_base..row_base + packed_row];
        let dst_row = &mut out[dy * dst_stride..(dy + 1) * dst_stride];
        for (dst, &off) in dst_row.chunks_exact_mut(3).zip(x_lut.iter()) {
            dst[0] = src_row[off + 2];
            dst[1] = src_row[off + 1];
            dst[2] = src_row[off];
        }
    }
}

/// Zero-alloc BGRA downsample directly into caller-owned RGB and X-LUT buffers.
pub fn downsample_bgra_to_rgb_into(bgra: &[u8], w: usize, h: usize, nw: usize, nh: usize, out: &mut Vec<u8>, x_lut: &mut Vec<usize>) {
    downsample_bgra_strided_to_rgb_into(bgra, w, h, w.saturating_mul(4), nw, nh, out, x_lut);
}

/// Single-pass BGRA downsample directly into RGB bytes (avoids swapping R/B across full-res capture).
pub fn downsample_bgra_to_rgb(bgra: &[u8], w: usize, h: usize, nw: usize, nh: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut x_lut = Vec::new();
    downsample_bgra_to_rgb_into(bgra, w, h, nw, nh, &mut out, &mut x_lut);
    out
}

/// Fast 8x8 luminance signature (64 bytes) sampled evenly across an RGBA frame for delta-gating.
pub fn frame_signature(rgba: &[u8], w: usize, h: usize) -> Vec<u8> {
    if w == 0 || h == 0 || rgba.len() < w.saturating_mul(h).saturating_mul(4) {
        return Vec::new();
    }
    let mut sig = Vec::with_capacity(64);
    for gy in 0..8 {
        let y = (gy * h + h / 2) / 8;
        let y = y.min(h - 1);
        for gx in 0..8 {
            let x = (gx * w + w / 2) / 8;
            let x = x.min(w - 1);
            let i = (y * w + x) * 4;
            let luma = (rgba[i] as u32 * 299 + rgba[i + 1] as u32 * 587 + rgba[i + 2] as u32 * 114) / 1000;
            sig.push(luma as u8);
        }
    }
    sig
}

/// Fast 8x8 luminance signature (64 bytes) sampled directly from raw BGRA pixels with arbitrary row pitch.
pub fn frame_signature_bgra_strided(bgra: &[u8], w: usize, h: usize, row_pitch: usize) -> Vec<u8> {
    let packed_row = w.saturating_mul(4);
    let needed = row_pitch.saturating_mul(h.saturating_sub(1)).saturating_add(packed_row);
    if w == 0 || h == 0 || row_pitch < packed_row || bgra.len() < needed {
        return Vec::new();
    }
    let mut sig = Vec::with_capacity(64);
    for gy in 0..8 {
        let y = ((gy * h + h / 2) / 8).min(h - 1);
        let row_base = y * row_pitch;
        for gx in 0..8 {
            let x = ((gx * w + w / 2) / 8).min(w - 1);
            let i = row_base + x * 4;
            let b = bgra[i] as u32;
            let g = bgra[i + 1] as u32;
            let r = bgra[i + 2] as u32;
            let luma = (r * 299 + g * 587 + b * 114) / 1000;
            sig.push(luma as u8);
        }
    }
    sig
}

/// Fast 8x8 luminance signature (64 bytes) sampled directly from raw GDI BGRA pixels (no full-frame swap).
pub fn frame_signature_bgra(bgra: &[u8], w: usize, h: usize) -> Vec<u8> {
    frame_signature_bgra_strided(bgra, w, h, w.saturating_mul(4))
}

/// Compact 4x4 luminance signature (16 bytes) for fast before/after click-patch verification.
pub fn patch_signature_bgra(bgra: &[u8], w: usize, h: usize) -> Vec<u8> {
    if w == 0 || h == 0 || bgra.len() < w.saturating_mul(h).saturating_mul(4) {
        return Vec::new();
    }
    let mut sig = Vec::with_capacity(16);
    for gy in 0..4 {
        let y = ((gy * h + h / 2) / 4).min(h - 1);
        for gx in 0..4 {
            let x = ((gx * w + w / 2) / 4).min(w - 1);
            let i = (y * w + x) * 4;
            let b = bgra[i] as u32;
            let g = bgra[i + 1] as u32;
            let r = bgra[i + 2] as u32;
            sig.push(((r * 299 + g * 587 + b * 114) / 1000) as u8);
        }
    }
    sig
}

/// When OCR finds multiple matches, returns the unique index whose center lies inside (or within 4pt of) an interactive UIA control.
pub fn pick_ocr_interactive_index(ocr_rects: &[Rect], interactive_rects: &[Rect]) -> Option<usize> {
    let mut hit: Option<usize> = None;
    for (i, r) in ocr_rects.iter().enumerate() {
        let (cx, cy) = (r.mid_x(), r.mid_y());
        let inside_interactive = interactive_rects.iter().any(|c| {
            !c.is_empty()
                && cx >= c.x - 4.0
                && cx <= c.x + c.w + 4.0
                && cy >= c.y - 4.0
                && cy <= c.y + c.h + 4.0
        });
        if inside_interactive {
            if hit.is_some() {
                return None;
            }
            hit = Some(i);
        }
    }
    hit
}

/// Mean normalized absolute difference [0.0, 1.0] between two frame signatures (1.0 when incomparable).
pub fn signature_diff(a: &[u8], b: &[u8]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 1.0;
    }
    let sum: u64 = a.iter().zip(b.iter()).map(|(&x, &y)| x.abs_diff(y) as u64).sum();
    (sum as f64) / (a.len() as f64 * 255.0)
}

/// Maximum per-sample normalized difference between two frame signatures (1.0 when empty or mismatched lengths).
pub fn signature_max_diff(a: &[u8], b: &[u8]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 1.0;
    }
    let max_d = a.iter().zip(b.iter()).map(|(&x, &y)| x.abs_diff(y)).max().unwrap_or(0);
    (max_d as f64) / 255.0
}

/// True when the actual cursor moved past `threshold_px` on either axis from where Jarvis placed it.
pub fn user_moved_mouse(expected: (i32, i32), actual: (i32, i32), threshold_px: i32) -> bool {
    (actual.0.saturating_sub(expected.0)).abs().max((actual.1.saturating_sub(expected.1)).abs()) > threshold_px
}

/// Parses one JSON-lines daemon request: `{"id": N, "cmd": "...", "args": [...]}`.
pub fn parse_daemon_request(line: &str) -> Option<(u64, String, Vec<String>)> {
    let v: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    let id = v.get("id")?.as_u64()?;
    let cmd = v.get("cmd")?.as_str()?.to_string();
    if cmd.is_empty() {
        return None;
    }
    let args = match v.get("args") {
        None | Some(serde_json::Value::Null) => Vec::new(),
        Some(serde_json::Value::Array(arr)) => arr.iter().map(|x| x.as_str().map(str::to_owned).unwrap_or_else(|| x.to_string())).collect(),
        Some(_) => return None,
    };
    Some((id, cmd, args))
}

/// Picks the best tab index from visible tab titles for numeric, ordinal, "last", or fuzzy title queries.
pub fn pick_tab_index(titles: &[String], query: &str) -> Option<usize> {
    if titles.is_empty() {
        return None;
    }
    let raw = query.trim().to_lowercase();
    if raw.is_empty() {
        return None;
    }
    if matches!(raw.as_str(), "last" | "final" | "-1") {
        return Some(titles.len() - 1);
    }
    let ordinal = match raw.as_str() {
        "first" | "1st" | "one" => Some(1usize),
        "second" | "2nd" | "two" => Some(2),
        "third" | "3rd" | "three" => Some(3),
        "fourth" | "4th" | "four" => Some(4),
        "fifth" | "5th" | "five" => Some(5),
        "sixth" | "6th" | "six" => Some(6),
        "seventh" | "7th" | "seven" => Some(7),
        "eighth" | "8th" | "eight" => Some(8),
        "ninth" | "9th" | "nine" => Some(9),
        _ => raw.parse::<usize>().ok().filter(|&n| (1..=99).contains(&n)),
    };
    if let Some(n) = ordinal {
        return (n >= 1 && n <= titles.len()).then_some(n - 1);
    }
    let clean = |s: &str| -> String {
        let mut t = s.trim().to_string();
        loop {
            let before = t.len();
            for suffix in [
                " - google chrome",
                " - brave",
                " - microsoft edge",
                " - mozilla firefox",
                " - audio playing",
                " - memory saver",
                " - active",
                " - high memory usage",
            ] {
                if t.len() >= suffix.len() && t.is_char_boundary(t.len() - suffix.len()) {
                    let cut = t.len() - suffix.len();
                    if t[cut..].eq_ignore_ascii_case(suffix) {
                        t.truncate(cut);
                        t = t.trim().to_string();
                        break;
                    }
                }
            }
            if t.len() == before {
                break;
            }
        }
        fold(&t)
    };
    let q = clean(&raw);
    if q.is_empty() {
        return None;
    }
    let q_words: Vec<&str> = q.split_whitespace().collect();
    let mut best: Option<(u8, usize, usize)> = None; // (rank lower=better, len, idx)
    for (idx, title) in titles.iter().enumerate() {
        let c = clean(title);
        if c.is_empty() {
            continue;
        }
        let rank = if c == q {
            0
        } else if c.starts_with(&q) {
            1
        } else if match_score(&c, &q) <= 1 {
            2
        } else if c.contains(&q) {
            3
        } else if !q_words.is_empty() && q_words.iter().all(|w| c.contains(w)) {
            4
        } else {
            continue;
        };
        let cand = (rank, c.len(), idx);
        if best.is_none_or(|b| cand < b) {
            best = Some(cand);
        }
    }
    best.map(|b| b.2)
}

#[cfg(test)]
mod tests {
    #[test]
    fn self_test_passes() {
        let bad: Vec<_> = super::self_test().into_iter().filter(|c| !c.1).map(|c| c.0).collect();
        assert!(bad.is_empty(), "failed: {bad:?}");
    }
}
