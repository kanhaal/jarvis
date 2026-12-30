// Proactive background monitor with 0–10 importance scoring, deduplication, and RAM-only active window context.
// Events scoring 0–3 are ignored, 4–7 are stored for recall, and >= threshold interrupt when not quiet.
import { z } from 'zod';

const HIGH_EMAIL_RE = /\b(urgent|asap|emergency|deadline today|interview|job offer|payment|action required|security alert)\b/i;
const LOW_EMAIL_RE = /\b(unsubscribe|newsletter|promo|promotion|sale|discount|digest)\b/i;
const MED_EMAIL_RE = /\b(meeting|reminder|due|update|review|feedback|invite|invoice)\b/i;

export function scoreEmail(subject = '', sender = '') {
  const text = `${subject} ${sender}`.toLowerCase();
  if (HIGH_EMAIL_RE.test(text)) return 9;
  if (LOW_EMAIL_RE.test(text)) return 2;
  if (MED_EMAIL_RE.test(text)) return 6;
  return 4;
}

export function formatSuggestion(event) {
  if (event.source === 'battery') return `Battery heads-up: ${event.title}. ${event.details}`.trim();
  if (event.source === 'calendar') return `Upcoming event: ${event.title}. ${event.details}`.trim();
  if (event.source === 'email') return `Important email: ${event.title}. ${event.details}`.trim();
  return `${event.title}${event.details ? `. ${event.details}` : ''}`;
}

export function createBackgroundMonitor({
  enabled = () => true,
  interruptThreshold = () => 8,
  thresholdOffset = () => 0,
  isQuiet = () => false,
  isOnline = () => true,
  onInterrupt = () => {},
  system = null,
  workspace = null,
  frontNow = null,
  now = () => Date.now(),
  maxStored = 50,
  maxContext = 20,
  dedupeTtlMs = 6 * 3600_000,
  intervals = { battery: 120_000, calendar: 180_000, email: 300_000, window: 30_000 },
} = {}) {
  let seq = 0;
  let running = false;
  let hasBattery = null;
  const timers = [];
  const events = [];
  const seenKeys = new Map();
  const windowHistory = []; // RAM-only ring buffer; never persisted to disk.
  const batState = { low20: false, low10: false, low5: false, full100: false };

  const pruneSeen = (t) => {
    for (const [k, at] of seenKeys) {
      if (t - at > dedupeTtlMs) seenKeys.delete(k);
    }
  };

  function flushDeferred() {
    if (isQuiet()) return 0;
    let delivered = 0;
    for (const ev of [...events].reverse()) {
      if (!ev.pendingInterrupt || ev.handled) continue;
      ev.pendingInterrupt = false;
      const suggestion = ev.pendingSuggestion || formatSuggestion(ev);
      delete ev.pendingSuggestion;
      try { onInterrupt(ev, suggestion); } catch { /* listener errors must not break monitor */ }
      delivered++;
    }
    return delivered;
  }

  function pushEvent({ source, title, details = '', importance, dedupeKey = '' }) {
    const t = now();
    const score = Math.max(0, Math.min(10, Math.round(Number(importance) || 0)));
    pruneSeen(t);
    if (dedupeKey) {
      if (seenKeys.has(dedupeKey)) return { action: 'duplicate' };
      seenKeys.set(dedupeKey, t);
    }
    if (score <= 3) return { action: 'ignored' };

    const event = {
      id: `ev-${++seq}`,
      source: String(source || 'system'),
      title: String(title || 'Notice').slice(0, 120),
      details: String(details || '').slice(0, 300),
      importance: score,
      timestamp: t,
      handled: false,
      pendingInterrupt: false,
    };
    events.unshift(event);
    if (events.length > maxStored) events.length = maxStored;

    const base = Number(interruptThreshold() ?? 8);
    const offset = Number(thresholdOffset(event.source) ?? 0);
    const threshold = Math.min(10, Math.max(4, base + offset));

    if (score >= threshold) {
      const suggestion = formatSuggestion(event);
      if (!isQuiet()) {
        try { onInterrupt(event, suggestion); } catch { /* listener errors must not break monitor */ }
        return { action: 'interrupted', event, suggestion };
      }
      event.pendingInterrupt = true;
      event.pendingSuggestion = suggestion;
      return { action: 'deferred', event, suggestion };
    }
    return { action: 'stored', event };
  }

  async function checkBattery() {
    if (!system?.battery || hasBattery === false) return null;
    let b;
    try { b = await system.battery(); } catch { return null; }
    if (b?.hasBattery === false) { hasBattery = false; return null; }
    if (!b?.hasBattery || b.percent == null) return null;
    hasBattery = true;
    const pct = Number(b.percent);
    if (b.charging) {
      batState.low20 = false;
      batState.low10 = false;
      batState.low5 = false;
      if (pct >= 100 && !batState.full100) {
        batState.full100 = true;
        return pushEvent({ source: 'battery', title: 'Battery fully charged', details: '100% — safe to unplug.', importance: 6 });
      }
      return null;
    }
    batState.full100 = false;
    if (pct > 20) batState.low20 = false;
    if (pct > 10) batState.low10 = false;
    if (pct > 5) batState.low5 = false;
    if (pct <= 5 && !batState.low5) {
      batState.low5 = true;
      batState.low10 = true;
      batState.low20 = true;
      return pushEvent({ source: 'battery', title: `Battery critical (${pct}%)`, details: 'Plug in immediately to avoid losing work.', importance: 10 });
    }
    if (pct <= 10 && !batState.low10) {
      batState.low10 = true;
      batState.low20 = true;
      return pushEvent({ source: 'battery', title: `Battery very low (${pct}%)`, details: 'Charge your system soon.', importance: 9 });
    }
    if (pct <= 20 && !batState.low20) {
      batState.low20 = true;
      return pushEvent({ source: 'battery', title: `Battery low (${pct}%)`, details: 'Consider plugging in your charger.', importance: 8 });
    }
    return null;
  }

  async function checkCalendar() {
    if (!workspace?.configured?.() || !isOnline()) return [];
    const t = now();
    let list;
    try {
      list = await workspace.call('calendar_get_events', {
        timeMin: new Date(t).toISOString(),
        timeMax: new Date(t + 20 * 60_000).toISOString(),
      });
    } catch { return []; }
    if (!Array.isArray(list)) return [];
    const results = [];
    for (const ev of list) {
      const startMs = Date.parse(ev?.start ?? '');
      if (!Number.isFinite(startMs)) continue;
      const diffMs = startMs - t;
      const title = ev.title || 'Event';
      if (diffMs > 0 && diffMs <= 5 * 60_000) {
        const mins = Math.max(1, Math.round(diffMs / 60_000));
        results.push(pushEvent({
          source: 'calendar',
          title: `Upcoming: ${title}`,
          details: `Starts in ${mins} minute(s).`,
          importance: 9,
          dedupeKey: `cal:${ev.id || title}:5m`,
        }));
      } else if (diffMs > 5 * 60_000 && diffMs <= 15 * 60_000) {
        const mins = Math.round(diffMs / 60_000);
        results.push(pushEvent({
          source: 'calendar',
          title: `Soon: ${title}`,
          details: `Starts in ${mins} minute(s).`,
          importance: 6,
          dedupeKey: `cal:${ev.id || title}:15m`,
        }));
      }
    }
    return results;
  }

  async function checkEmail() {
    if (!workspace?.configured?.() || !isOnline()) return [];
    let list;
    try {
      list = await workspace.call('gmail_list_unread', { limit: 5 });
    } catch { return []; }
    if (!Array.isArray(list)) return [];
    const results = [];
    for (const m of list) {
      const subject = m?.subject || '(No subject)';
      const sender = m?.from || 'Unknown sender';
      const imp = scoreEmail(subject, sender);
      if (imp >= 4) {
        results.push(pushEvent({
          source: 'email',
          title: `Email from ${sender}`,
          details: `Subject: ${subject}`,
          importance: imp,
          dedupeKey: `email:${m.threadId || subject}:${m.id || m.date || ''}`,
        }));
      }
    }
    return results;
  }

  async function sampleActiveWindow() {
    if (!frontNow) return null;
    let f;
    try { f = await frontNow(); } catch { return null; }
    if (!f?.app) return null;
    const title = String(f.title || '').slice(0, 120);
    const prev = windowHistory[0];
    if (prev && prev.app === f.app && prev.title === title) return null;
    const entry = { app: String(f.app), title, at: now() };
    windowHistory.unshift(entry);
    if (windowHistory.length > maxContext) windowHistory.length = maxContext;
    return entry;
  }

  const getEvents = ({ minImportance = 4, includeHandled = false } = {}) =>
    events.filter((e) => e.importance >= minImportance && (includeHandled || !e.handled));

  const dismiss = (id) => {
    const ev = events.find((e) => e.id === id);
    if (!ev) return false;
    ev.handled = true;
    ev.pendingInterrupt = false;
    delete ev.pendingSuggestion;
    return true;
  };

  const recentContext = () => windowHistory.slice();

  const status = () => ({
    running,
    enabled: !!enabled(),
    stored: events.filter((e) => !e.handled).length,
    threshold: Number(interruptThreshold() ?? 8),
    workspaceConnected: !!workspace?.configured?.(),
  });

  function start() {
    if (running) return;
    running = true;
    const schedule = (fn, ms) => {
      if (!ms || ms <= 0) return;
      let busy = false;
      const timer = setInterval(() => {
        if (!enabled() || busy) return;
        busy = true;
        flushDeferred();
        Promise.resolve().then(fn).catch(() => {}).finally(() => { busy = false; });
      }, ms);
      timer.unref?.();
      timers.push(timer);
    };
    schedule(checkBattery, intervals.battery);
    schedule(checkCalendar, intervals.calendar);
    schedule(checkEmail, intervals.email);
    schedule(sampleActiveWindow, intervals.window);
  }

  function stop() {
    running = false;
    while (timers.length) clearInterval(timers.pop());
  }

  return {
    pushEvent,
    flushDeferred,
    checkBattery,
    checkCalendar,
    checkEmail,
    sampleActiveWindow,
    getEvents,
    dismiss,
    recentContext,
    status,
    start,
    stop,
  };
}

export function createMonitorTools({ monitor }) {
  return [{
    name: 'background_events',
    description: 'Check proactive background alerts (battery, upcoming calendar events, important unread emails), dismiss an alert, inspect monitor status, or view recent active window context.',
    parameters: z.object({
      action: z.enum(['list', 'dismiss', 'status', 'context']),
      min_importance: z.number().int().min(0).max(10).optional(),
      id: z.string().optional(),
    }),
    execute: async ({ action, min_importance, id }) => {
      if (action === 'status') {
        const s = monitor.status();
        return `Background monitor: ${s.enabled ? (s.running ? 'running' : 'ready') : 'disabled'}, ${s.stored} active event(s), interrupt threshold ${s.threshold}/10, Google Workspace ${s.workspaceConnected ? 'connected' : 'not connected'}.`;
      }
      if (action === 'dismiss') {
        if (!id) throw new Error('Provide the event id to dismiss.');
        return monitor.dismiss(id) ? `Dismissed alert ${id}.` : `No alert found with id ${id}.`;
      }
      if (action === 'context') {
        const ctx = monitor.recentContext();
        if (!ctx.length) return 'No recent active window history recorded yet.';
        return ctx.map((c) => `- ${c.app}${c.title ? `: ${c.title}` : ''}`).join('\n');
      }
      const list = monitor.getEvents({ minImportance: min_importance ?? 4 });
      if (!list.length) return 'No unread background alerts.';
      return list.map((e) => `- [${e.id}] (${e.source}, ${e.importance}/10) ${e.title}${e.details ? ` — ${e.details}` : ''}`).join('\n');
    },
  }];
}
