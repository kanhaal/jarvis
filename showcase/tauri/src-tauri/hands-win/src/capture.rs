// Pictures of a window (its own pixels, even under other windows) or of part of the screen, and saving them.
use crate::logic::{fit_rect, Rect, Win};
use crate::win::{frame_px, hwnd, primary, px_to_pt, rect_to_px, window_rect_px};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{RgbImage, RgbaImage};
use std::ffi::c_void;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};

/// RGBA pixels, top row first.
pub struct Shot {
    pub w: usize,
    pub h: usize,
    pub rgba: Vec<u8>,
}

/// Draws into a fresh top-down 32-bit bitmap and hands back its raw GDI BGRA pixels (zero per-pixel swap).
fn with_bitmap_raw(w: i32, h: i32, draw: impl FnOnce(HDC) -> bool) -> Option<Shot> {
    if w <= 0 || h <= 0 {
        return None;
    }
    unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let Ok(bmp) = CreateDIBSection(Some(mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(mem);
            ReleaseDC(None, screen);
            return None;
        };
        let old = SelectObject(mem, bmp.into());
        let ok = draw(mem);
        let shot = if ok && !bits.is_null() {
            let n = (w * h * 4) as usize;
            let rgba = std::slice::from_raw_parts(bits as *const u8, n).to_vec();
            Some(Shot { w: w as usize, h: h as usize, rgba })
        } else {
            None
        };
        SelectObject(mem, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        shot
    }
}

/// Draws into a fresh top-down 32-bit bitmap and hands back its pixels (BGRA turned into RGBA, opaque).
fn with_bitmap(w: i32, h: i32, draw: impl FnOnce(HDC) -> bool) -> Option<Shot> {
    let mut s = with_bitmap_raw(w, h, draw)?;
    for p in s.rgba.chunks_exact_mut(4) {
        p.swap(0, 2);
        p[3] = 255;
    }
    Some(s)
}

/// Raw GDI BGRA pixels on screen in a physical-pixel rect (avoids full-frame R/B swap for capture-mem).
pub fn grab_screen_bgra(r: RECT) -> Option<Shot> {
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    with_bitmap_raw(w, h, |mem| unsafe {
        let screen = GetDC(None);
        let ok = BitBlt(mem, 0, 0, w, h, Some(screen), r.left, r.top, SRCCOPY).is_ok();
        ReleaseDC(None, screen);
        ok
    })
}

/// What's on screen in a physical-pixel rect. Jarvis' overlays are left out (they're excluded from capture).
pub fn grab_screen(r: RECT) -> Option<Shot> {
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    with_bitmap(w, h, |mem| unsafe {
        let screen = GetDC(None);
        let ok = BitBlt(mem, 0, 0, w, h, Some(screen), r.left, r.top, SRCCOPY).is_ok();
        ReleaseDC(None, screen);
        ok
    })
}

fn crop(s: &Shot, x: usize, y: usize, w: usize, h: usize) -> Shot {
    let (w, h) = (w.min(s.w.saturating_sub(x)), h.min(s.h.saturating_sub(y)));
    let mut rgba = Vec::with_capacity(w * h * 4);
    for row in y..y + h {
        rgba.extend_from_slice(&s.rgba[(row * s.w + x) * 4..(row * s.w + x + w) * 4]);
    }
    Shot { w, h, rgba }
}

/// Raw BGRA pixels for a window's visible frame (falls back to screen grab if PrintWindow returns blank).
pub fn grab_window_bgra(h: HWND) -> Option<(Shot, RECT)> {
    let (wr, fr) = (window_rect_px(h), frame_px(h));
    let full = with_bitmap_raw(wr.right - wr.left, wr.bottom - wr.top, |mem| unsafe { PrintWindow(h, mem, PRINT_WINDOW_FLAGS(2)).as_bool() });
    if let Some(full) = full {
        let s = crop(&full, (fr.left - wr.left).max(0) as usize, (fr.top - wr.top).max(0) as usize, (fr.right - fr.left) as usize, (fr.bottom - fr.top) as usize);
        if s.w > 0 && s.h > 0 && !crate::logic::is_blank_frame(&s.rgba) {
            return Some((s, fr));
        }
    }
    grab_screen_bgra(fr).map(|s| (s, fr))
}

/// A window's own pixels, as it draws them (even when it's covered), cut to its visible frame. Falls back to what's on
/// screen there when the window draws nothing for PrintWindow (some GPU apps).
pub fn grab_window(h: HWND) -> Option<(Shot, RECT)> {
    let (wr, fr) = (window_rect_px(h), frame_px(h));
    let full = with_bitmap(wr.right - wr.left, wr.bottom - wr.top, |mem| unsafe { PrintWindow(h, mem, PRINT_WINDOW_FLAGS(2)).as_bool() });
    if let Some(full) = full {
        let s = crop(&full, (fr.left - wr.left).max(0) as usize, (fr.top - wr.top).max(0) as usize, (fr.right - fr.left) as usize, (fr.bottom - fr.top) as usize);
        if s.w > 0 && s.h > 0 && !crate::logic::is_blank_frame(&s.rgba) {
            return Some((s, fr));
        }
    }
    grab_screen(fr).map(|s| (s, fr))
}

/// A window's raw BGRA pixels and the area they cover in screen points, or the main display's when `win` is None.
pub fn pixels_of_bgra(win: Option<&Win>) -> Option<(Shot, Rect)> {
    match win {
        Some(w) => grab_window_bgra(hwnd(w.id)).map(|(s, r)| (s, px_to_pt(r))),
        None => {
            let m = primary();
            grab_screen_bgra(m.px).map(|s| (s, m.pt()))
        }
    }
}

/// Compact 4x4 luminance signature around a screen-point coordinate for before/after click verification.
pub fn patch_signature(gx: f64, gy: f64) -> Option<Vec<u8>> {
    let mut px = rect_to_px(Rect::new(gx - 24.0, gy - 24.0, 48.0, 48.0));
    if px.right - px.left < 8 {
        px.right = px.left + 8;
    }
    if px.bottom - px.top < 8 {
        px.bottom = px.top + 8;
    }
    let s = grab_screen_bgra(px)?;
    let sig = crate::logic::patch_signature_bgra(&s.rgba, s.w, s.h);
    (!sig.is_empty()).then_some(sig)
}

/// A window's pixels and the area they cover in screen points, or the main display's when `win` is None.
pub fn pixels_of(win: Option<&Win>) -> Option<(Shot, Rect)> {
    match win {
        Some(w) => grab_window(hwnd(w.id)).map(|(s, r)| (s, px_to_pt(r))),
        None => {
            let m = primary();
            grab_screen(m.px).map(|s| (s, m.pt()))
        }
    }
}

struct EncodeScratch {
    rgb_buf: Vec<u8>,
    jpeg_buf: Vec<u8>,
    x_lut: Vec<usize>,
}

impl EncodeScratch {
    fn new() -> Self {
        Self { rgb_buf: Vec::new(), jpeg_buf: Vec::with_capacity(48 * 1024), x_lut: Vec::new() }
    }
}

struct ScreenScratch {
    w: i32,
    h: i32,
    mem: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
}

impl Drop for ScreenScratch {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.mem, self.old);
            let _ = DeleteObject(self.bmp.into());
            let _ = DeleteDC(self.mem);
        }
    }
}

thread_local! {
    static SCREEN_SCRATCH: std::cell::RefCell<Option<ScreenScratch>> = const { std::cell::RefCell::new(None) };
    static ENCODE_SCRATCH: std::cell::RefCell<Option<EncodeScratch>> = const { std::cell::RefCell::new(None) };
}

pub enum CaptureMem {
    Unchanged { sig: Vec<u8> },
    Frame { data_b64: String, pixels: [u32; 2], sig: Vec<u8> },
}

fn fit_size(w: usize, h: usize, max: Option<u32>) -> (u32, u32) {
    let long = w.max(h) as u32;
    match max {
        Some(m) if long > m && m > 0 => {
            let k = m as f64 / long as f64;
            (((w as f64 * k).round() as u32).max(1), ((h as f64 * k).round() as u32).max(1))
        }
        _ => (w as u32, h as u32),
    }
}

fn encode_capture_mem(bgra: &[u8], w: usize, h: usize, row_pitch: usize, max: Option<u32>, quality: u8, prev_sig: Option<&[u8]>) -> Result<CaptureMem, String> {
    let sig = crate::logic::frame_signature_bgra_strided(bgra, w, h, row_pitch);
    if let Some(prev) = prev_sig {
        if crate::logic::signature_diff(prev, &sig) < 0.025 {
            return Ok(CaptureMem::Unchanged { sig });
        }
    }
    let (nw, nh) = fit_size(w, h, max);
    ENCODE_SCRATCH.with(|cell| {
        let mut slot = cell.borrow_mut();
        let enc = slot.get_or_insert_with(EncodeScratch::new);
        let mut rgb_buf = std::mem::take(&mut enc.rgb_buf);
        crate::logic::downsample_bgra_strided_to_rgb_into(bgra, w, h, row_pitch, nw as usize, nh as usize, &mut rgb_buf, &mut enc.x_lut);
        let rgb = RgbImage::from_raw(nw, nh, rgb_buf).ok_or("bad picture")?;
        enc.jpeg_buf.clear();
        let enc_res = JpegEncoder::new_with_quality(&mut enc.jpeg_buf, quality).encode_image(&rgb);
        enc.rgb_buf = rgb.into_raw();
        enc_res.map_err(|e| e.to_string())?;
        let data_b64 = crate::logic::base64_encode(&enc.jpeg_buf);
        Ok(CaptureMem::Frame { data_b64, pixels: [nw, nh], sig })
    })
}

/// Captures the screen via DXGI Desktop Duplication when available (zero-copy unchanged-frame shortcut),
/// falling back seamlessly to a reusable per-resolution GDI DIBSection with shared RGB/JPEG/LUT scratch buffers.
pub fn capture_screen_mem(r: RECT, max: Option<u32>, quality: u8, prev_sig: Option<&[u8]>) -> Result<CaptureMem, String> {
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    if w <= 0 || h <= 0 {
        return Err("bad screen size".into());
    }
    match crate::dxgi::capture_primary_with(r, prev_sig, |bgra, dw, dh, pitch| {
        let cm = encode_capture_mem(bgra, dw, dh, pitch, max, quality, prev_sig)?;
        let sig = match &cm {
            CaptureMem::Frame { sig, .. } | CaptureMem::Unchanged { sig } => Some(sig.clone()),
        };
        Ok((cm, sig))
    }) {
        Ok(crate::dxgi::DxgiOutcome::Unchanged) => {
            if let Some(prev) = prev_sig {
                return Ok(CaptureMem::Unchanged { sig: prev.to_vec() });
            }
        }
        Ok(crate::dxgi::DxgiOutcome::Captured(cm)) => return Ok(cm),
        Ok(crate::dxgi::DxgiOutcome::Unavailable) | Err(_) => {}
    }
    SCREEN_SCRATCH.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.as_ref().is_none_or(|sc| sc.w != w || sc.h != h) {
            *slot = None;
            unsafe {
                let screen = GetDC(None);
                let mem = CreateCompatibleDC(Some(screen));
                let bmi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut bits: *mut c_void = std::ptr::null_mut();
                let bmp = CreateDIBSection(Some(mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0);
                ReleaseDC(None, screen);
                let Ok(bmp) = bmp else {
                    let _ = DeleteDC(mem);
                    return Err("CreateDIBSection failed".into());
                };
                if bits.is_null() {
                    let _ = DeleteObject(bmp.into());
                    let _ = DeleteDC(mem);
                    return Err("CreateDIBSection returned null bits".into());
                }
                let old = SelectObject(mem, bmp.into());
                *slot = Some(ScreenScratch {
                    w,
                    h,
                    mem,
                    bmp,
                    old,
                    bits: bits as *mut u8,
                });
            }
        }
        let sc = slot.as_mut().unwrap();
        let ok = unsafe {
            let screen = GetDC(None);
            let ok = BitBlt(sc.mem, 0, 0, w, h, Some(screen), r.left, r.top, SRCCOPY).is_ok();
            ReleaseDC(None, screen);
            ok
        };
        if !ok {
            return Err("Screen capture failed.".into());
        }
        let n = (w as usize).saturating_mul(h as usize).saturating_mul(4);
        let bgra = unsafe { std::slice::from_raw_parts(sc.bits as *const u8, n) };
        encode_capture_mem(bgra, w as usize, h as usize, (w as usize).saturating_mul(4), max, quality, prev_sig)
    })
}

/// Encodes a raw GDI BGRA buffer slice into memory as JPEG in a single BGRA->RGB downsample pass (never enlarged).
pub fn encode_jpeg_bgra_slice(bgra: &[u8], w: usize, h: usize, max: Option<u32>, quality: u8) -> Result<(Vec<u8>, [u32; 2]), String> {
    let (nw, nh) = fit_size(w, h, max);
    let rgb_bytes = crate::logic::downsample_bgra_to_rgb(bgra, w, h, nw as usize, nh as usize);
    let rgb = RgbImage::from_raw(nw, nh, rgb_bytes).ok_or("bad picture")?;
    let mut buf = Vec::with_capacity(48 * 1024);
    JpegEncoder::new_with_quality(&mut buf, quality).encode_image(&rgb).map_err(|e| e.to_string())?;
    Ok((buf, [nw, nh]))
}

/// Encodes a raw GDI BGRA picture into memory as JPEG in a single BGRA->RGB downsample pass (never enlarged).
pub fn encode_jpeg_bgra(s: &Shot, max: Option<u32>, quality: u8) -> Result<(Vec<u8>, [u32; 2]), String> {
    encode_jpeg_bgra_slice(&s.rgba, s.w, s.h, max, quality)
}

/// Encodes the picture into memory as JPEG in a single RGBA->RGB downsample pass (never enlarged).
pub fn encode_jpeg(s: &Shot, max: Option<u32>, quality: u8) -> Result<(Vec<u8>, [u32; 2]), String> {
    let long = s.w.max(s.h) as u32;
    let (nw, nh) = match max {
        Some(m) if long > m && m > 0 => {
            let k = m as f64 / long as f64;
            (((s.w as f64 * k).round() as u32).max(1), ((s.h as f64 * k).round() as u32).max(1))
        }
        _ => (s.w as u32, s.h as u32),
    };
    let rgb_bytes = crate::logic::downsample_rgba_to_rgb(&s.rgba, s.w, s.h, nw as usize, nh as usize);
    let rgb = RgbImage::from_raw(nw, nh, rgb_bytes).ok_or("bad picture")?;
    let mut buf = Vec::with_capacity(48 * 1024);
    JpegEncoder::new_with_quality(&mut buf, quality).encode_image(&rgb).map_err(|e| e.to_string())?;
    Ok((buf, [nw, nh]))
}

/// Saves the picture shrunk to at most `max` px on its long side (never enlarged): JPEG, or PNG for a .png file.
/// Returns its final size.
pub fn save(s: &Shot, file: &str, max: Option<u32>, quality: u8) -> Result<[u32; 2], String> {
    if file.to_lowercase().ends_with(".png") {
        let img = RgbaImage::from_raw(s.w as u32, s.h as u32, s.rgba.clone()).ok_or("bad picture")?;
        let long = s.w.max(s.h) as u32;
        let img = match max {
            Some(m) if long > m && m > 0 => {
                let k = m as f64 / long as f64;
                let (nw, nh) = (((s.w as f64 * k).round() as u32).max(1), ((s.h as f64 * k).round() as u32).max(1));
                image::imageops::resize(&img, nw, nh, FilterType::Triangle)
            }
            _ => img,
        };
        let size = [img.width(), img.height()];
        img.save_with_format(file, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        Ok(size)
    } else {
        let (buf, size) = encode_jpeg(s, max, quality)?;
        std::fs::write(file, buf).map_err(|e| e.to_string())?;
        Ok(size)
    }
}

/// Boxes guessed from a screenshot (screen points) fitted to what's really drawn there; None where nothing clear is.
/// With a window: its own pixels, as its screenshot showed them; else the screen around each guess.
pub fn refine(boxes: &[Vec<f64>], win: Option<&Win>) -> Vec<Option<Rect>> {
    let shown = win.and_then(|w| pixels_of(Some(w)));
    boxes
        .iter()
        .map(|b| {
            if b.len() != 4 || b[2] <= 0.0 || b[3] <= 0.0 {
                return None;
            }
            let g = Rect::new(b[0], b[1], b[2], b[3]);
            if let Some((s, area)) = &shown {
                return fit_rect(&s.rgba, s.w, s.h, *area, g);
            }
            let pad = 12f64.max(0.6 * g.w.max(g.h));
            let px = rect_to_px(g.inset(-pad, -pad));
            let region = px_to_pt(px);
            let s = grab_screen(px)?;
            fit_rect(&s.rgba, s.w, s.h, region, g)
        })
        .collect()
}
