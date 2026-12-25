// Continuous 1 FPS delta-gated live screen streaming with automatic pause on sensitive/HANDS_OFF windows.
import { createHash } from 'node:crypto';
import { isSensitiveScreenWindow } from './safety.mjs';

function sigDiff(prev, next) {
  if (!prev || !next || prev.length !== next.length) return 1;
  let sum = 0;
  for (let i = 0; i < prev.length; i++) sum += Math.abs(prev[i] - next[i]);
  return sum / (prev.length * 255);
}

function toSig(res) {
  if (typeof res?.sig === 'string' && res.sig) {
    return Buffer.from(res.sig, 'base64');
  }
  if (typeof res?.data === 'string' && res.data) {
    return createHash('sha256').update(res.data).digest();
  }
  return null;
}

export function createScreenStream({
  enabled = () => true,
  capture,
  sendFrame,
  onShot = () => {},
  onPrivacyPause = () => {},
  log = () => {},
  intervalMs = 1000,
  heartbeatMs = 10_000,
  minBurstGapMs = 400,
  diffThreshold = 0.025,
  now = Date.now,
} = {}) {
  let running = false;
  let timer = null;
  let inFlight = false;
  let lastSig = null;
  let lastSentAt = 0;
  let lastCaptureAt = 0;
  let pausedReason = '';
  let framesSent = 0;
  let framesSkipped = 0;

  function schedule(delayMs) {
    if (!running) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; tick(false); }, delayMs);
  }

  function setPaused(reason) {
    if (reason !== pausedReason) {
      pausedReason = reason;
      if (reason) onPrivacyPause(reason);
    }
  }

  async function tick(forced = false) {
    if (!running || inFlight) return;
    if (!enabled()) { stop(); return; }
    inFlight = true;
    try {
      lastCaptureAt = now();
      const res = await capture();
      if (!running || !enabled()) return;
      if (!res || res.ok === false) {
        schedule(intervalMs);
        return;
      }
      if (res.skipped === 'hands_off') {
        setPaused(`hands_off:${res.app || 'sensitive'}`);
        framesSkipped++;
        schedule(intervalMs);
        return;
      }
      const privacy = isSensitiveScreenWindow(res.front ?? res.window ?? {});
      if (privacy.sensitive) {
        setPaused(privacy.reason);
        framesSkipped++;
        schedule(intervalMs);
        return;
      }
      setPaused('');
      if (!res.data) {
        schedule(intervalMs);
        return;
      }
      const sig = toSig(res);
      const t = now();
      const age = t - lastSentAt;
      const changed = !lastSig || (sig && sigDiff(lastSig, sig) >= diffThreshold);
      if (forced || changed || age >= heartbeatMs) {
        lastSig = sig;
        lastSentAt = t;
        framesSent++;
        if (Array.isArray(res.pixels) && Array.isArray(res.bounds)) {
          onShot({ pixels: res.pixels, bounds: res.bounds });
        }
        sendFrame(res.data, res.mime || 'image/jpeg');
        log('screenstream_frame', { sent: framesSent, skipped: framesSkipped, forced });
      } else {
        framesSkipped++;
      }
    } catch {
      // Capture glitches never break an active voice call.
    } finally {
      inFlight = false;
      if (running) schedule(intervalMs);
    }
  }

  function start() {
    if (running || !enabled()) return false;
    running = true;
    lastSig = null;
    lastSentAt = 0;
    pausedReason = '';
    tick(true);
    return true;
  }

  function stop() {
    running = false;
    if (timer) { clearTimeout(timer); timer = null; }
    lastSig = null;
    pausedReason = '';
  }

  function notifyActionDone() {
    if (!running || !enabled()) return;
    const elapsed = now() - lastCaptureAt;
    const wait = Math.max(60, minBurstGapMs - elapsed);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; tick(true); }, wait);
  }

  return {
    start,
    stop,
    notifyActionDone,
    get running() { return running; },
    get pausedReason() { return pausedReason; },
    get stats() { return { sent: framesSent, skipped: framesSkipped }; },
  };
}
