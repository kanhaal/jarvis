// DXGI Desktop Duplication fast path for primary-display screen capture (zero new crates; uses windows 0.62.2).
// Falls back cleanly to GDI BitBlt on DXGI_ERROR_ACCESS_LOST, RDP/headless, HDR, rotated monitors, or init errors.
use std::cell::RefCell;
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::{HMODULE, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_B8G8R8A8_UNORM_SRGB, DXGI_FORMAT_B8G8R8X8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    IDXGIDevice, IDXGIOutput1, IDXGIOutputDuplication, IDXGIResource, DXGI_ERROR_ACCESS_LOST,
    DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
};

pub enum DxgiOutcome<T> {
    Unchanged,
    Captured(T),
    Unavailable,
}

struct FrameGuard<'a>(&'a IDXGIOutputDuplication);
impl Drop for FrameGuard<'_> {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.ReleaseFrame();
        }
    }
}

struct MapGuard<'a>(&'a ID3D11DeviceContext, &'a ID3D11Texture2D);
impl Drop for MapGuard<'_> {
    fn drop(&mut self) {
        unsafe {
            self.0.Unmap(self.1, 0);
        }
    }
}

struct DxgiDup {
    device: ID3D11Device,
    ctx: ID3D11DeviceContext,
    dupl: IDXGIOutputDuplication,
    staging: Option<ID3D11Texture2D>,
    staging_w: u32,
    staging_h: u32,
    staging_fmt: i32,
    rect: RECT,
    has_frame: bool,
    last_sig: Option<Vec<u8>>,
}

struct DxgiSlot {
    dup: Option<DxgiDup>,
    retry_after: Option<Instant>,
}

thread_local! {
    static DXGI_SLOT: RefCell<DxgiSlot> = const { RefCell::new(DxgiSlot { dup: None, retry_after: None }) };
}

fn same_rect(a: RECT, b: RECT) -> bool {
    a.left == b.left && a.top == b.top && a.right == b.right && a.bottom == b.bottom
}

fn init_dupl(target: RECT) -> Option<DxgiDup> {
    unsafe {
        let mut device: Option<ID3D11Device> = None;
        let mut ctx: Option<ID3D11DeviceContext> = None;
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut ctx),
        )
        .ok()?;
        let device = device?;
        let ctx = ctx?;
        let dxgi_dev: IDXGIDevice = device.cast().ok()?;
        let adapter = dxgi_dev.GetAdapter().ok()?;
        for i in 0..16u32 {
            let Ok(out) = adapter.EnumOutputs(i) else { break };
            let Ok(desc) = out.GetDesc() else { continue };
            if !desc.AttachedToDesktop.as_bool() {
                continue;
            }
            if !same_rect(desc.DesktopCoordinates, target) {
                continue;
            }
            // Identity/unspecified rotation only; rotated monitors fall back cleanly to GDI BitBlt.
            if desc.Rotation.0 > 1 {
                return None;
            }
            let out1: IDXGIOutput1 = out.cast().ok()?;
            let dupl = out1.DuplicateOutput(&device).ok()?;
            return Some(DxgiDup {
                device,
                ctx,
                dupl,
                staging: None,
                staging_w: 0,
                staging_h: 0,
                staging_fmt: 0,
                rect: target,
                has_frame: false,
                last_sig: None,
            });
        }
        None
    }
}

/// Captures the primary display via DXGI Desktop Duplication, passing raw BGRA bytes and RowPitch to `f`.
/// `f` returns `(value, Option<sig>)` so `dup.last_sig` stays caller-consistent across polls.
pub fn capture_primary_with<T>(
    target: RECT,
    prev_sig: Option<&[u8]>,
    f: impl FnOnce(&[u8], usize, usize, usize) -> Result<(T, Option<Vec<u8>>), String>,
) -> Result<DxgiOutcome<T>, String> {
    DXGI_SLOT.with(|cell| {
        let mut slot = cell.borrow_mut();
        if let Some(dup) = slot.dup.as_ref() {
            if !same_rect(dup.rect, target) {
                slot.dup = None;
            }
        }
        if slot.dup.is_none() {
            if let Some(until) = slot.retry_after {
                if Instant::now() < until {
                    return Ok(DxgiOutcome::Unavailable);
                }
            }
            match init_dupl(target) {
                Some(dup) => {
                    slot.dup = Some(dup);
                    slot.retry_after = None;
                }
                None => {
                    slot.retry_after = Some(Instant::now() + Duration::from_secs(5));
                    return Ok(DxgiOutcome::Unavailable);
                }
            }
        }

        let dup = slot.dup.as_mut().unwrap();
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut res: Option<IDXGIResource> = None;
        let mut use_staging_only = false;
        let acq = unsafe { dup.dupl.AcquireNextFrame(0, &mut info, &mut res) };
        let acq = match acq {
            Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {
                if dup.has_frame && prev_sig.is_some() && dup.last_sig.as_deref() == prev_sig {
                    return Ok(DxgiOutcome::Unchanged);
                }
                if dup.has_frame && dup.staging.is_some() {
                    use_staging_only = true;
                    Ok(())
                } else {
                    res = None;
                    info = DXGI_OUTDUPL_FRAME_INFO::default();
                    unsafe { dup.dupl.AcquireNextFrame(16, &mut info, &mut res) }
                }
            }
            other => other,
        };
        if let Err(e) = acq {
            if e.code() == DXGI_ERROR_WAIT_TIMEOUT {
                return Ok(DxgiOutcome::Unavailable);
            }
            let cooldown = if e.code() == DXGI_ERROR_ACCESS_LOST { 2 } else { 5 };
            slot.dup = None;
            slot.retry_after = Some(Instant::now() + Duration::from_secs(cooldown));
            return Ok(DxgiOutcome::Unavailable);
        }

        if !use_staging_only {
            let frame_guard = FrameGuard(&dup.dupl);
            if info.LastPresentTime == 0 {
                drop(frame_guard);
                if dup.has_frame && prev_sig.is_some() && dup.last_sig.as_deref() == prev_sig {
                    return Ok(DxgiOutcome::Unchanged);
                }
                if !dup.has_frame || dup.staging.is_none() {
                    return Ok(DxgiOutcome::Unavailable);
                }
            } else {
                let Some(res) = res else {
                    return Ok(DxgiOutcome::Unavailable);
                };
                let Ok(tex) = res.cast::<ID3D11Texture2D>() else {
                    return Ok(DxgiOutcome::Unavailable);
                };
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                unsafe { tex.GetDesc(&mut desc) };
                if !matches!(
                    desc.Format,
                    DXGI_FORMAT_B8G8R8A8_UNORM | DXGI_FORMAT_B8G8R8A8_UNORM_SRGB | DXGI_FORMAT_B8G8R8X8_UNORM
                ) || desc.Width == 0
                    || desc.Height == 0
                {
                    drop(frame_guard);
                    slot.dup = None;
                    slot.retry_after = Some(Instant::now() + Duration::from_secs(30));
                    return Ok(DxgiOutcome::Unavailable);
                }

                let need_staging = dup.staging.is_none()
                    || dup.staging_w != desc.Width
                    || dup.staging_h != desc.Height
                    || dup.staging_fmt != desc.Format.0;
                if need_staging {
                    let sdesc = D3D11_TEXTURE2D_DESC {
                        Width: desc.Width,
                        Height: desc.Height,
                        MipLevels: 1,
                        ArraySize: 1,
                        Format: desc.Format,
                        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                        Usage: D3D11_USAGE_STAGING,
                        BindFlags: 0,
                        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                        MiscFlags: 0,
                    };
                    let mut st: Option<ID3D11Texture2D> = None;
                    if unsafe { dup.device.CreateTexture2D(&sdesc, None, Some(&mut st)) }.is_err() {
                        drop(frame_guard);
                        slot.dup = None;
                        slot.retry_after = Some(Instant::now() + Duration::from_secs(5));
                        return Ok(DxgiOutcome::Unavailable);
                    }
                    dup.staging = st;
                    dup.staging_w = desc.Width;
                    dup.staging_h = desc.Height;
                    dup.staging_fmt = desc.Format.0;
                }
                let Some(staging) = dup.staging.as_ref() else {
                    return Ok(DxgiOutcome::Unavailable);
                };
                unsafe { dup.ctx.CopyResource(staging, &tex) };
                // Release the DXGI frame immediately after CopyResource so DWM is never stalled during CPU work.
                drop(frame_guard);
            }
        }
        let Some(staging) = dup.staging.as_ref() else {
            return Ok(DxgiOutcome::Unavailable);
        };
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        if unsafe { dup.ctx.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped)) }.is_err() {
            slot.dup = None;
            slot.retry_after = Some(Instant::now() + Duration::from_secs(2));
            return Ok(DxgiOutcome::Unavailable);
        }
        let _map_guard = MapGuard(&dup.ctx, staging);
        let w = dup.staging_w as usize;
        let h = dup.staging_h as usize;
        let pitch = mapped.RowPitch as usize;
        let min_row = w.saturating_mul(4);
        if mapped.pData.is_null() || pitch < min_row {
            return Ok(DxgiOutcome::Unavailable);
        }
        let total = pitch.saturating_mul(h.saturating_sub(1)).saturating_add(min_row);
        let slice = unsafe { std::slice::from_raw_parts(mapped.pData as *const u8, total) };
        dup.has_frame = true;
        let (val, sig) = f(slice, w, h, pitch)?;
        drop(_map_guard);
        if sig.is_some() {
            dup.last_sig = sig;
        }
        Ok(DxgiOutcome::Captured(val))
    })
}
