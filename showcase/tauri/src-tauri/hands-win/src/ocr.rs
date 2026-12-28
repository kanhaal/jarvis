// Text read off a window (or the main display) with Windows' own OCR, with the box of each match: words anywhere,
// inside paragraphs, images and canvases too, and single characters (case-sensitive), top to bottom.
use crate::capture::{pixels_of_bgra, Shot};
use crate::logic::{fit_rect, ocr_matches, Rect, Win};
use image::imageops::FilterType;
use image::RgbaImage;
use serde_json::{json, Value};
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::{OcrEngine, OcrResult};
use windows::Storage::Streams::DataWriter;

pub const NO_LANGUAGE: &str = "Windows has no OCR language installed (Settings → Time & language → Language: add one with Optical character recognition).";

fn bitmap_bgra(s: &Shot) -> windows::core::Result<SoftwareBitmap> {
    let wr = DataWriter::new()?;
    wr.WriteBytes(&s.rgba)?;
    SoftwareBitmap::CreateCopyFromBuffer(&wr.DetachBuffer()?, BitmapPixelFormat::Bgra8, s.w as i32, s.h as i32)
}

fn recognize_window(win: Option<&Win>) -> Result<Option<(Shot, Rect, OcrResult, f64, f64)>, String> {
    let Some((shot, area)) = pixels_of_bgra(win) else { return Ok(None) };
    if area.is_empty() {
        return Ok(None);
    }
    let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| NO_LANGUAGE.to_string())?;
    // OCR takes pictures up to a size: shrink bigger ones, and map their boxes back.
    let max = OcrEngine::MaxImageDimension().unwrap_or(4096) as usize;
    let long = shot.w.max(shot.h);
    let (src_w, src_h, res) = if long > max {
        let k = max as f64 / long as f64;
        // Resizing treats 4 channels identically regardless of R/B order, so raw BGRA stays BGRA with zero swap.
        let img = RgbaImage::from_raw(shot.w as u32, shot.h as u32, shot.rgba.clone()).ok_or("bad picture")?;
        let r = image::imageops::resize(&img, (shot.w as f64 * k) as u32, (shot.h as f64 * k) as u32, FilterType::Triangle);
        let small = Shot { w: r.width() as usize, h: r.height() as usize, rgba: r.into_raw() };
        let res = bitmap_bgra(&small).and_then(|b| engine.RecognizeAsync(&b)?.join()).map_err(|e| format!("Reading the screen failed: {e}"))?;
        (small.w, small.h, res)
    } else {
        let res = bitmap_bgra(&shot).and_then(|b| engine.RecognizeAsync(&b)?.join()).map_err(|e| format!("Reading the screen failed: {e}"))?;
        (shot.w, shot.h, res)
    };
    let (sx, sy) = (area.w / src_w as f64, area.h / src_h as f64);
    Ok(Some((shot, area, res, sx, sy)))
}

/// Reads visible text lines and their screen-point bounding boxes via Windows OCR (used to enrich opaque/canvas apps).
pub fn ocr_read_lines(win: Option<&Win>, max_lines: usize) -> Result<Vec<(String, Rect)>, String> {
    if max_lines == 0 {
        return Ok(vec![]);
    }
    let Some((_shot, area, res, sx, sy)) = recognize_window(win)? else { return Ok(vec![]) };
    let mut lines: Vec<(String, Rect)> = vec![];
    for line in res.Lines().map_err(|e| e.to_string())? {
        let text = line.Text().map(|t| t.to_string()).unwrap_or_default().trim().to_string();
        if text.is_empty() {
            continue;
        }
        let mut x0 = f64::INFINITY;
        let mut y0 = f64::INFINITY;
        let mut x1 = f64::NEG_INFINITY;
        let mut y1 = f64::NEG_INFINITY;
        if let Ok(words) = line.Words() {
            for w in words {
                if let Ok(b) = w.BoundingRect() {
                    x0 = x0.min(b.X as f64);
                    y0 = y0.min(b.Y as f64);
                    x1 = x1.max(b.X as f64 + b.Width as f64);
                    y1 = y1.max(b.Y as f64 + b.Height as f64);
                }
            }
        }
        let rect = if x0.is_finite() && x1 > x0 && y1 > y0 {
            Rect::new(area.x + x0 * sx, area.y + y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy)
        } else {
            Rect::default()
        };
        lines.push((text, rect));
    }
    lines.sort_by(|a, b| if (a.1.y - b.1.y).abs() > 4.0 { a.1.y.total_cmp(&b.1.y) } else { a.1.x.total_cmp(&b.1.x) });
    lines.truncate(max_lines);
    Ok(lines)
}

pub fn ocr_find(win: Option<&Win>, needle: &str, all: bool) -> Result<Vec<Value>, String> {
    let q = needle.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let Some((shot, area, res, sx, sy)) = recognize_window(win)? else { return Ok(vec![]) };
    let single = q.chars().count() == 1;
    let mut found: Vec<(Rect, String)> = vec![];
    for line in res.Lines().map_err(|e| e.to_string())? {
        let text = line.Text().map(|t| t.to_string()).unwrap_or_default();
        let words: Vec<(String, Rect)> = line
            .Words()
            .map(|ws| {
                ws.into_iter()
                    .filter_map(|w| {
                        let b = w.BoundingRect().ok()?;
                        Some((w.Text().ok()?.to_string(), Rect::new(b.X as f64, b.Y as f64, b.Width as f64, b.Height as f64)))
                    })
                    .collect()
            })
            .unwrap_or_default();
        for r in ocr_matches(&words, q) {
            let mut rect = Rect::new(area.x + r.x * sx, area.y + r.y * sy, r.w * sx, r.h * sy);
            // The box for one character is cut from its word by position: fit it to the glyph's own pixels.
            if single {
                let mut rgba = shot.rgba.clone();
                for p in rgba.chunks_exact_mut(4) {
                    p.swap(0, 2);
                    p[3] = 255;
                }
                if let Some(tight) = fit_rect(&rgba, shot.w, shot.h, area, rect) {
                    rect = tight;
                }
            }
            found.push((rect, text.clone()));
        }
    }
    found.sort_by(|a, b| if (a.0.y - b.0.y).abs() > 4.0 { a.0.y.total_cmp(&b.0.y) } else { a.0.x.total_cmp(&b.0.x) });
    if !all {
        found.truncate(1);
    }
    Ok(found.into_iter().map(|(r, s)| json!({ "text": s, "role": "text", "bounds": r.tenths() })).collect())
}
