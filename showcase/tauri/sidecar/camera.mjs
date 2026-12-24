// On-demand single-frame webcam capture routed through the overlay webview (`camera_snap` -> `camera_result`).
// Always requires Allow actions AND explicit per-call user confirmation (even with Skip Allow on).
import { z } from 'zod';
import { BLOCK, checkCameraAction } from './safety.mjs';

const MAX_IMAGE_B64 = 8 * 1024 * 1024;
const ALLOWED_MEDIA = new Set(['image/jpeg', 'image/png']);

export function createCamera({ ui, timeoutMs = 12_000 } = {}) {
  const pending = new Map();
  let seq = 0;

  function capture(signal) {
    if (signal?.aborted) return Promise.reject(new Error('Webcam capture cancelled.'));
    const id = `cam-${++seq}`;
    return new Promise((resolve, reject) => {
      let onAbort = null;
      const cleanup = () => {
        clearTimeout(timer);
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      };
      const timer = setTimeout(() => {
        pending.delete(id);
        cleanup();
        reject(new Error('Webcam capture timed out.'));
      }, timeoutMs);
      timer.unref?.();
      if (signal) {
        onAbort = () => {
          if (!pending.delete(id)) return;
          cleanup();
          try { ui({ kind: 'camera_cancel', id }); } catch { /* ignore UI error on abort */ }
          reject(new Error('Webcam capture cancelled.'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pending.set(id, { resolve, reject, timer, cleanup });
      try {
        ui({ kind: 'camera_snap', id });
      } catch (err) {
        pending.delete(id);
        cleanup();
        reject(err);
      }
    });
  }

  function onResult({ id, data, mediaType = 'image/jpeg', error } = {}) {
    const entry = pending.get(id);
    if (!entry) return false;
    pending.delete(id);
    entry.cleanup();
    if (error) {
      entry.reject(new Error(String(error)));
      return true;
    }
    if (!ALLOWED_MEDIA.has(mediaType)) {
      entry.reject(new Error('Unsupported webcam image format.'));
      return true;
    }
    const clean = String(data ?? '').trim();
    if (!clean || clean.length > MAX_IMAGE_B64) {
      entry.reject(new Error('Webcam snapshot was empty or too large.'));
      return true;
    }
    entry.resolve({ data: clean, mediaType });
    return true;
  }

  function cancelAll() {
    for (const [id, entry] of pending) {
      entry.cleanup();
      entry.reject(new Error('Webcam capture cancelled.'));
      pending.delete(id);
    }
  }

  return { capture, onResult, cancelAll };
}

export function createCameraTools({
  camera,
  ask,
  isYes,
  allowActions = () => false,
  userName = 'the user',
} = {}) {
  return [{
    name: 'camera_snapshot',
    description: 'Take a single on-demand snapshot from the webcam to see what is in front of it. Always asks permission first and turns the camera off immediately after.',
    parameters: z.object({
      note: z.string().optional(),
    }),
    execute: async ({ note } = {}, ctx) => {
      const v = checkCameraAction();
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
      if (!allowActions()) {
        throw new Error(`Allow actions is off, so I can't access your webcam. Ask ${userName} to turn on Allow actions in Settings.`);
      }
      const ans = await ask({ placeholder: v.reason, choices: ['Allow', "Don't allow"] }, ctx?.signal);
      if (!isYes(ans)) throw new Error(`${userName} said no, so no webcam snapshot was taken.`);
      const img = await camera.capture(ctx?.signal);
      return {
        content: [
          { type: 'text', text: note ? `Captured a webcam snapshot (${note}).` : 'Captured a single snapshot from the webcam.' },
          { type: 'image', data: img.data, mediaType: img.mediaType },
        ],
      };
    },
  }];
}
