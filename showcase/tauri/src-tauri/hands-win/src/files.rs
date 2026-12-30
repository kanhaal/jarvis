// Cross-platform fast recursive file scanner and literal content searcher.
// Compiled on all OSes so `cargo test --locked` verifies every path on Linux/macOS too.
// Note: callers (sidecar fileindex.mjs / tools.mjs) always gate every root and returned path through safety.mjs.
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const DEFAULT_SCAN_SKIP_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    ".hg",
    ".svn",
    ".venv",
    "venv",
    "__pycache__",
    ".cache",
    ".npm",
    ".cargo",
    ".rustup",
    "dist",
    "build",
    "target",
    ".next",
    ".nuxt",
    ".turbo",
    "$recycle.bin",
    "system volume information",
    "appdata",
    "library",
];

// Matches SEARCH_SKIP_DIRS in tools.mjs plus Python cache/venv dirs; does NOT blanket-skip dot-dirs (.agents, .github).
const GREP_SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    "build",
    "__pycache__",
    ".venv",
    "venv",
];

const MAX_GREP_HITS: usize = 300;
const BINARY_SNIFF_BYTES: usize = 4096;
const MAX_LINE_CHARS: usize = 200;

fn err(msg: &str) -> Value {
    json!({ "ok": false, "error": msg })
}

fn file_ext_lower(name: &str) -> String {
    match name.rfind('.') {
        Some(dot) if dot > 0 && dot + 1 < name.len() => name[dot + 1..].to_ascii_lowercase(),
        _ => String::new(),
    }
}

fn mtime_ms(meta: &fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// Fast BFS directory listing returning `{ ok, entries: [{ path, name, folder, ext, size, mtimeMs }], truncated }`.
pub fn scan_dir_json(spec_json: &str) -> Value {
    let Ok(spec) = serde_json::from_str::<Value>(spec_json) else {
        return err("bad scan-dir JSON");
    };
    let Some(root_str) = spec.get("root").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
        return err("missing root");
    };
    let root = PathBuf::from(root_str);
    if !root.is_dir() {
        return err("root is not a directory");
    }
    let max_depth = spec.get("maxDepth").and_then(Value::as_u64).unwrap_or(3).min(8) as usize;
    let max_files = spec.get("maxFiles").and_then(Value::as_u64).unwrap_or(2500).clamp(1, 10_000) as usize;
    let include_hidden = spec.get("includeHidden").and_then(Value::as_bool).unwrap_or(false);

    let skip_dirs: HashSet<String> = match spec.get("skipDirs").and_then(Value::as_array) {
        Some(arr) => arr.iter().filter_map(Value::as_str).map(|s| s.to_lowercase()).collect(),
        None => DEFAULT_SCAN_SKIP_DIRS.iter().map(|s| (*s).to_string()).collect(),
    };
    let ext_filter: Option<HashSet<String>> = spec.get("extFilter").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect()
    });

    let mut entries: Vec<Value> = Vec::with_capacity(max_files.min(512));
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((root, 0));
    let mut truncated = false;

    while let Some((dir, depth)) = queue.pop_front() {
        if entries.len() >= max_files {
            truncated = true;
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        let folder = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        for item in rd {
            if entries.len() >= max_files {
                truncated = true;
                break;
            }
            let Ok(entry) = item else {
                continue;
            };
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.is_empty() {
                continue;
            }
            if !include_hidden && name.starts_with('.') {
                continue;
            }
            let name_low = name.to_lowercase();
            if name_low == "desktop.ini" || name_low == "thumbs.db" {
                continue;
            }
            if ft.is_dir() {
                if depth < max_depth && !skip_dirs.contains(&name_low) {
                    queue.push_back((entry.path(), depth + 1));
                }
            } else if ft.is_file() {
                let ext = file_ext_lower(&name);
                if let Some(ref allow) = ext_filter {
                    if !allow.is_empty() && !allow.contains(&ext) {
                        continue;
                    }
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if !meta.is_file() {
                    continue;
                }
                entries.push(json!({
                    "path": entry.path().to_string_lossy().into_owned(),
                    "name": name,
                    "folder": folder,
                    "ext": ext,
                    "size": meta.len(),
                    "mtimeMs": mtime_ms(&meta),
                }));
            }
        }
    }

    json!({
        "ok": true,
        "entries": entries,
        "truncated": truncated,
    })
}

fn contains_ascii_ci(hay: &[u8], needle_low: &[u8]) -> bool {
    if needle_low.is_empty() {
        return true;
    }
    if needle_low.len() > hay.len() {
        return false;
    }
    let first = needle_low[0];
    let n = needle_low.len();
    for i in 0..=(hay.len() - n) {
        if hay[i].to_ascii_lowercase() != first {
            continue;
        }
        let mut matched = true;
        for j in 1..n {
            if hay[i + j].to_ascii_lowercase() != needle_low[j] {
                matched = false;
                break;
            }
        }
        if matched {
            return true;
        }
    }
    false
}

fn clip_line(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

fn rel_posix(root: &Path, full: &Path) -> String {
    match full.strip_prefix(root) {
        Ok(rel) => rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/"),
        Err(_) => full.to_string_lossy().replace('\\', "/"),
    }
}

/// Fast recursive literal content search returning `{ ok, hits: [{ abs, rel, line, text }], truncated }`.
pub fn grep_files_json(spec_json: &str) -> Value {
    let Ok(spec) = serde_json::from_str::<Value>(spec_json) else {
        return err("bad grep-files JSON");
    };
    let Some(dir_str) = spec.get("dir").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
        return err("missing dir");
    };
    let Some(pattern) = spec.get("pattern").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return err("empty pattern");
    };
    let root = PathBuf::from(dir_str);
    if !root.is_dir() {
        return err("dir is not a directory");
    }

    let max_chars = spec.get("maxChars").and_then(Value::as_u64).unwrap_or(12_000).clamp(64, 200_000) as usize;
    let max_per_file = spec.get("maxPerFile").and_then(Value::as_u64).unwrap_or(5).clamp(1, 50) as usize;
    let max_bytes = spec.get("maxBytes").and_then(Value::as_u64).unwrap_or(2 * 1024 * 1024).clamp(1, 32 * 1024 * 1024);
    let case_insensitive = spec.get("caseInsensitive").and_then(Value::as_bool).unwrap_or(true);

    let ascii_ci = case_insensitive && pattern.is_ascii();
    let pat_ascii_low: Vec<u8> = if ascii_ci { pattern.bytes().map(|b| b.to_ascii_lowercase()).collect() } else { Vec::new() };
    let pat_unicode_low: String = if case_insensitive && !ascii_ci { pattern.to_lowercase() } else { String::new() };
    let skip_dirs: HashSet<&str> = GREP_SKIP_DIRS.iter().copied().collect();

    let mut hits: Vec<Value> = Vec::new();
    let mut total_chars = 0usize;
    let mut truncated = false;
    let mut stack: Vec<PathBuf> = vec![root.clone()];

    'walk: while let Some(cur) = stack.pop() {
        let Ok(rd) = fs::read_dir(&cur) else {
            continue;
        };
        let mut subdirs: Vec<PathBuf> = Vec::new();
        for item in rd {
            let Ok(entry) = item else {
                continue;
            };
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if ft.is_dir() {
                if !skip_dirs.contains(name.to_ascii_lowercase().as_str()) {
                    subdirs.push(entry.path());
                }
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() || meta.len() > max_bytes {
                continue;
            }
            let full = entry.path();
            let Ok(bytes) = fs::read(&full) else {
                continue;
            };
            let sniff = bytes.len().min(BINARY_SNIFF_BYTES);
            if bytes[..sniff].contains(&0) {
                continue;
            }
            let text = String::from_utf8_lossy(&bytes);
            let rel = rel_posix(&root, &full);
            let abs = full.to_string_lossy().into_owned();
            let mut file_hits = 0usize;
            for (idx, line) in text.split('\n').enumerate() {
                let line = line.strip_suffix('\r').unwrap_or(line);
                let matched = if !case_insensitive {
                    line.contains(pattern)
                } else if ascii_ci {
                    contains_ascii_ci(line.as_bytes(), &pat_ascii_low)
                } else {
                    line.to_lowercase().contains(&pat_unicode_low)
                };
                if !matched {
                    continue;
                }
                let snippet = clip_line(line, MAX_LINE_CHARS);
                let line_no = idx + 1;
                total_chars += rel.len() + 1 + 6 + 1 + snippet.chars().count() + 1;
                hits.push(json!({
                    "abs": abs,
                    "rel": rel,
                    "line": line_no,
                    "text": snippet,
                }));
                file_hits += 1;
                if total_chars > max_chars || hits.len() >= MAX_GREP_HITS {
                    truncated = true;
                    break 'walk;
                }
                if file_hits >= max_per_file {
                    break;
                }
            }
        }
        for d in subdirs.into_iter().rev() {
            stack.push(d);
        }
    }

    json!({
        "ok": true,
        "hits": hits,
        "truncated": truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
            let p = std::env::temp_dir().join(format!("jarvis-files-test-{tag}-{}-{stamp}", std::process::id()));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn scan_dir_respects_skip_depth_hidden_ext_and_max() {
        let tmp = TempDir::new("scan");
        let root = &tmp.0;
        fs::create_dir_all(root.join("sub/deep/deeper")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git/objects")).unwrap();
        fs::write(root.join("report.PDF"), "pdf").unwrap();
        fs::write(root.join("notes.txt"), "hello").unwrap();
        fs::write(root.join(".hidden"), "secret").unwrap();
        fs::write(root.join("Thumbs.db"), "thumb").unwrap();
        fs::write(root.join("sub/plan.md"), "plan").unwrap();
        fs::write(root.join("sub/deep/nested.txt"), "deep").unwrap();
        fs::write(root.join("sub/deep/deeper/too_deep.txt"), "too deep").unwrap();
        fs::write(root.join("node_modules/pkg/index.js"), "ignored").unwrap();
        fs::write(root.join(".git/objects/abc"), "ignored").unwrap();

        let res = scan_dir_json(&json!({ "root": root, "maxDepth": 2 }).to_string());
        assert_eq!(res["ok"], true);
        let names: Vec<&str> = res["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"report.PDF"));
        assert!(names.contains(&"notes.txt"));
        assert!(names.contains(&"plan.md"));
        assert!(names.contains(&"nested.txt"));
        assert!(!names.contains(&"too_deep.txt"));
        assert!(!names.contains(&".hidden"));
        assert!(!names.contains(&"Thumbs.db"));
        assert!(!names.contains(&"index.js"));
        assert!(!names.contains(&"abc"));

        let pdf_only = scan_dir_json(&json!({ "root": root, "extFilter": ["pdf"] }).to_string());
        assert_eq!(pdf_only["entries"].as_array().unwrap().len(), 1);
        assert_eq!(pdf_only["entries"][0]["ext"], "pdf");

        let capped = scan_dir_json(&json!({ "root": root, "maxFiles": 2 }).to_string());
        assert_eq!(capped["entries"].as_array().unwrap().len(), 2);
        assert_eq!(capped["truncated"], true);

        let bad = scan_dir_json(&json!({ "root": root.join("missing") }).to_string());
        assert_eq!(bad["ok"], false);
    }

    #[test]
    fn grep_files_handles_ci_cs_unicode_dotdirs_binary_and_size_caps() {
        let tmp = TempDir::new("grep");
        let root = &tmp.0;
        fs::create_dir_all(root.join(".agents/skills")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join("Build")).unwrap();
        fs::create_dir_all(root.join("Dist")).unwrap();
        fs::write(root.join("a.txt"), "Hello World\nhello world\nHELLO again\n").unwrap();
        fs::write(root.join("unicode.md"), "Café au lait\nSaffron cardamom\n").unwrap();
        fs::write(root.join(".agents/skills/tip.md"), "Use Hello shortcut\n").unwrap();
        fs::write(root.join("node_modules/pkg/skip.js"), "Hello ignored\n").unwrap();
        fs::write(root.join("Build/out.txt"), "Hello ignored build\n").unwrap();
        fs::write(root.join("Dist/bundle.js"), "Hello ignored dist\n").unwrap();
        fs::write(root.join("bin.dat"), b"hello\0world").unwrap();
        fs::write(root.join("big.txt"), "hello\n".repeat(400)).unwrap();

        let ci = grep_files_json(&json!({ "dir": root, "pattern": "hello", "maxPerFile": 2, "maxBytes": 1024 }).to_string());
        assert_eq!(ci["ok"], true);
        let hits = ci["hits"].as_array().unwrap();
        let a_hits: Vec<_> = hits.iter().filter(|h| h["rel"] == "a.txt").collect();
        assert_eq!(a_hits.len(), 2);
        assert!(hits.iter().any(|h| h["rel"] == ".agents/skills/tip.md"));
        assert!(!hits.iter().any(|h| h["rel"].as_str().unwrap().contains("node_modules")));
        assert!(!hits.iter().any(|h| h["rel"].as_str().unwrap().starts_with("Build/")));
        assert!(!hits.iter().any(|h| h["rel"].as_str().unwrap().starts_with("Dist/")));
        assert!(!hits.iter().any(|h| h["rel"] == "bin.dat"));
        assert!(!hits.iter().any(|h| h["rel"] == "big.txt"));

        let cs = grep_files_json(&json!({ "dir": root, "pattern": "HELLO", "caseInsensitive": false }).to_string());
        let cs_hits: Vec<_> = cs["hits"].as_array().unwrap().iter().filter(|h| h["rel"] == "a.txt").collect();
        assert_eq!(cs_hits.len(), 1);
        assert_eq!(cs_hits[0]["line"], 3);

        let uni = grep_files_json(&json!({ "dir": root, "pattern": "café" }).to_string());
        assert_eq!(uni["hits"].as_array().unwrap().len(), 1);
        assert_eq!(uni["hits"][0]["rel"], "unicode.md");

        let empty = grep_files_json(&json!({ "dir": root, "pattern": "" }).to_string());
        assert_eq!(empty["ok"], false);
    }

    #[test]
    fn grep_clips_long_lines() {
        let tmp = TempDir::new("clip");
        let root = &tmp.0;
        let long = format!("needle {}", "x".repeat(260));
        fs::write(root.join("long.txt"), &long).unwrap();
        let res = grep_files_json(&json!({ "dir": root, "pattern": "needle" }).to_string());
        let snippet = res["hits"][0]["text"].as_str().unwrap();
        assert!(snippet.ends_with('…'));
        assert_eq!(snippet.chars().count(), MAX_LINE_CHARS + 1);
    }
}
