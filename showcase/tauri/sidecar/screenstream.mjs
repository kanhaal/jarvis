// Continuous 1 FPS delta-gated live screen streaming with automatic pause on sensitive/HANDS_OFF windows.
import { createHash } from 'node:crypto';
import { isSensitiveScreenWindow } from './safety.mjs';

function sigMetrics(prev, next) {
  if (!prev || !next || prev.length !== next.length) return { mean: 1, max: 1 };
  let sum = 0;
  let max = 0;
  for (let i = 0; i < prev.length; i++) {
    const d = Math.abs(prev[i] - next[i]);
    sum += d;
    if (d > max) max = d;
  }
  return { mean: sum / (prev.length * 255), max: max / 255 };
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
  onFront = () => {},
  onPrivacyPause = () => {},
  log = () => {},
  intervalMs = 1000,
  maxIntervalMs = intervalMs,
  heartbeatMs = 10_000,
  minBurstGapMs = 120,
  diffThreshold = 0.015,
  maxCellThreshold = 0.08,
  now = Date.now,
} = {}) {
  let running = false;
  let timer = null;
  let inFlight = false;
  let actionBusy = false;
  let unchangedStreak = 0;
  let lastSig = null;
  let lastSigB64 = '';
  let lastFrame = null;
  let lastSentAt = 0;
  let lastActionAt = 0;
  let lastCaptureAt = 0;
  let pausedReason = '';
  let framesSent = 0;
  let framesSkipped = 0;

  function nextDelay() {
    if (unchangedStreak < 3 || maxIntervalMs <= intervalMs) return intervalMs;
    return Math.min(maxIntervalMs, Math.round(intervalMs * Math.pow(1.4, unchangedStreak - 2)));
  }

  function schedule(delayMs) {
    if (!running || actionBusy) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; tick(false); }, delayMs);
  }

  function setPaused(reason) {
    if (reason !== pausedReason) {
      pausedReason = reason;
      if (reason) {
        lastFrame = null;
        lastSig = null;
        lastSigB64 = '';
        lastSentAt = 0;
        onPrivacyPause(reason);
      }
    }
  }

  async function captureOnce(forced = false, { send = true, allowWhileStopped = false } = {}) {
    if (inFlight || (!allowWhileStopped && (!running || actionBusy || !enabled()))) return;
    inFlight = true;
    try {
      const t0 = now();
      lastCaptureAt = t0;
      const age0 = t0 - lastSentAt;
      const prevSig = (forced || !lastSentAt || age0 >= heartbeatMs || lastActionAt > lastSentAt) ? '' : lastSigB64;
      const res = await capture({ prevSig, forced });
      if (!allowWhileStopped && (!running || !enabled())) return;
      if (!res || res.ok === false) return;
      if (res.skipped === 'hands_off') {
        setPaused(`hands_off:${res.app || 'sensitive'}`);
        framesSkipped++;
        unchangedStreak++;
        return;
      }
      const privacy = isSensitiveScreenWindow(res.front ?? res.window ?? {});
      if (privacy.sensitive) {
        setPaused(privacy.reason);
        framesSkipped++;
        unchangedStreak++;
        return;
      }
      setPaused('');
      if (res.front) {
        try { onFront(res.front); } catch {}
      }
      if (res.unchanged === true) {
        if (typeof res.sig === 'string' && res.sig) {
          lastSigB64 = res.sig;
          lastSig = Buffer.from(res.sig, 'base64');
        }
        if (lastFrame && lastActionAt <= lastSentAt) lastFrame = { ...lastFrame, at: now() };
        framesSkipped++;
        unchangedStreak++;
        return;
      }
      if (!res.data) return;
      const sig = toSig(res);
      const t = now();
      const age = t - lastSentAt;
      const delta = lastSig && sig ? sigMetrics(lastSig, sig) : { mean: 1, max: 1 };
      const changed = !lastSig || delta.mean >= diffThreshold || delta.max >= maxCellThreshold;
      const mime = res.mime || 'image/jpeg';
      if (Array.isArray(res.pixels) && Array.isArray(res.bounds)) {
        lastFrame = { data: res.data, mime, pixels: res.pixels, bounds: res.bounds, at: t };
      } else {
        lastFrame = { data: res.data, mime, pixels: null, bounds: null, at: t };
      }
      if (typeof res.sig === 'string' && res.sig) lastSigB64 = res.sig;
      if (!send && !running) {
        lastSig = sig;
        return;
      }
      if (forced || changed || age >= heartbeatMs) {
        lastSig = sig;
        lastSentAt = t;
        framesSent++;
        unchangedStreak = 0;
        if (Array.isArray(res.pixels) && Array.isArray(res.bounds)) {
          onShot({ pixels: res.pixels, bounds: res.bounds });
        }
        sendFrame(res.data, mime);
        log('screenstream_frame', { sent: framesSent, skipped: framesSkipped, forced });
      } else {
        framesSkipped++;
        unchangedStreak++;
      }
    } catch {
      // Capture glitches never break an active voice call.
    } finally {
      inFlight = false;
      if (running && !actionBusy) schedule(nextDelay());
    }
  }

  function tick(forced = false) {
    if (!running || actionBusy || inFlight) return;
    if (!enabled()) { stop(); return; }
    captureOnce(forced);
  }

  function start() {
    if (running || !enabled()) return false;
    running = true;
    pausedReason = '';
    unchangedStreak = 0;
    if (!inFlight && lastFrame && now() - lastFrame.at <= 1500) {
      const t = now();
      lastSentAt = t;
      framesSent++;
      if (Array.isArray(lastFrame.pixels) && Array.isArray(lastFrame.bounds)) {
        onShot({ pixels: lastFrame.pixels, bounds: lastFrame.bounds });
      }
      sendFrame(lastFrame.data, lastFrame.mime);
      log('screenstream_frame', { sent: framesSent, skipped: framesSkipped, forced: true });
      schedule(intervalMs);
      return true;
    }
    lastSig = null;
    lastSigB64 = '';
    lastSentAt = 0;
    if (!inFlight) tick(true);
    return true;
  }

  function stop() {
    running = false;
    actionBusy = false;
    unchangedStreak = 0;
    if (timer) { clearTimeout(timer); timer = null; }
    lastSig = null;
    lastSigB64 = '';
    lastFrame = null;
    pausedReason = '';
  }

  function notifyActionDone() {
    lastActionAt = now();
    if (!running || actionBusy || !enabled()) return;
    unchangedStreak = 0;
    const elapsed = lastActionAt - lastCaptureAt;
    const wait = Math.max(40, minBurstGapMs - elapsed);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; tick(true); }, wait);
  }

  function notifyActivity() {
    unchangedStreak = 0;
    if (running && !actionBusy && !inFlight && timer) {
      schedule(intervalMs);
    }
  }

  function setActionBusy(on) {
    const next = !!on;
    if (actionBusy === next) return;
    actionBusy = next;
    if (actionBusy) {
      if (timer) { clearTimeout(timer); timer = null; }
    } else if (running && !inFlight && !timer) {
      schedule(0);
    }
  }

  function latestFrame(maxAgeMs = 500) {
    if (pausedReason || !lastFrame) return null;
    return now() - lastFrame.at <= maxAgeMs ? lastFrame : null;
  }

  function preCapture() {
    if (inFlight || pausedReason) return false;
    captureOnce(true, { send: running, allowWhileStopped: true });
    return true;
  }

  return {
    start,
    stop,
    notifyActionDone,
    notifyActivity,
    setActionBusy,
    latestFrame,
    preCapture,
    get running() { return running; },
    get pausedReason() { return pausedReason; },
    get stats() { return { sent: framesSent, skipped: framesSkipped, unchangedStreak }; },
  };
}
