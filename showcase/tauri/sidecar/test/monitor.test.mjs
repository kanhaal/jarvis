// Proactive background monitor tests: scoring, tiers, quiet deferral, feedback offset, dedupe, battery/calendar/email/window watchers. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createBackgroundMonitor, createMonitorTools, scoreEmail } from '../monitor.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Schema & Live declarations: flat, no string formats.
{
  const m = createBackgroundMonitor();
  const tools = createMonitorTools({ monitor: m });
  assert.equal(hasFormat(resolveToolSchema(tools[0])), false, 'background_events has no string format');
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['background_events']);
}

// Email scoring.
assert.equal(scoreEmail('URGENT: server down', 'ops@company.com'), 9);
assert.equal(scoreEmail('Weekly newsletter — unsubscribe', 'news@shop.com'), 2);
assert.equal(scoreEmail('Team meeting tomorrow', 'lead@company.com'), 6);
assert.equal(scoreEmail('Quick hello', 'friend@example.com'), 4);

// Importance tiers, quiet deferral, feedback offset, deduplication.
{
  let t = 1_000_000;
  let quiet = false;
  let offset = 0;
  const interrupts = [];
  const m = createBackgroundMonitor({
    now: () => t,
    isQuiet: () => quiet,
    interruptThreshold: () => 8,
    thresholdOffset: () => offset,
    onInterrupt: (ev, sug) => interrupts.push({ ev, sug }),
  });

  assert.equal(m.pushEvent({ source: 'email', title: 'Promo', importance: 2 }).action, 'ignored');
  assert.equal(m.pushEvent({ source: 'email', title: 'Review', importance: 6, dedupeKey: 'e1' }).action, 'stored');
  assert.equal(m.pushEvent({ source: 'email', title: 'Review', importance: 6, dedupeKey: 'e1' }).action, 'duplicate');
  assert.equal(m.pushEvent({ source: 'email', title: 'Urgent', importance: 9, dedupeKey: 'e2' }).action, 'interrupted');
  assert.equal(interrupts.length, 1);

  // Focus/quiet mode defers interruption without dropping event.
  quiet = true;
  assert.equal(m.pushEvent({ source: 'calendar', title: 'Call', importance: 9, dedupeKey: 'c1' }).action, 'deferred');
  assert.equal(interrupts.length, 1);

  // Positive feedback offset raises threshold from 8 to 10, suppressing score 9.
  quiet = false;
  offset = 2;
  assert.equal(m.pushEvent({ source: 'email', title: 'Urgent 2', importance: 9, dedupeKey: 'e3' }).action, 'stored');
  assert.equal(interrupts.length, 1);
  assert.equal(m.pushEvent({ source: 'battery', title: 'Critical', importance: 10, dedupeKey: 'b1' }).action, 'interrupted');
  assert.equal(interrupts.length, 2);
}

// Battery watcher thresholds & charging reset.
{
  let bat = { hasBattery: true, percent: 25, charging: false };
  const alerts = [];
  const m = createBackgroundMonitor({
    system: { battery: async () => bat },
    onInterrupt: (ev) => alerts.push(ev),
  });
  assert.equal(await m.checkBattery(), null);
  bat = { hasBattery: true, percent: 18, charging: false };
  assert.equal((await m.checkBattery()).event.importance, 8);
  assert.equal(await m.checkBattery(), null, '20% threshold fires once');
  bat = { hasBattery: true, percent: 9, charging: false };
  assert.equal((await m.checkBattery()).event.importance, 9);
  bat = { hasBattery: true, percent: 4, charging: false };
  assert.equal((await m.checkBattery()).event.importance, 10);
  bat = { hasBattery: true, percent: 100, charging: true };
  assert.equal((await m.checkBattery()).action, 'stored', 'full charge stored at importance 6');
  bat = { hasBattery: true, percent: 15, charging: false };
  assert.equal((await m.checkBattery()).event.importance, 8, 're-arms after charging');
  assert.equal(alerts.length, 4);
}

// Calendar, email, and RAM-only active window watchers + tool actions.
{
  const base = Date.parse('2026-12-23T10:00:00Z');
  let front = { app: 'VS Code', title: 'main.rs' };
  const m = createBackgroundMonitor({
    now: () => base,
    frontNow: async () => front,
    workspace: {
      configured: () => true,
      call: async (action) => {
        if (action === 'calendar_get_events') {
          return [
            { id: 'c1', title: 'Standup', start: '2026-12-23T10:04:00Z' },
            { id: 'c2', title: 'Demo', start: '2026-12-23T10:12:00Z' },
          ];
        }
        return [
          { threadId: 'm1', subject: 'ASAP review needed', from: 'boss@x.com' },
          { threadId: 'm2', subject: 'Monthly newsletter unsubscribe', from: 'promo@x.com' },
        ];
      },
    },
  });
  const cal = await m.checkCalendar();
  assert.equal(cal[0].event.importance, 9);
  assert.equal(cal[1].event.importance, 6);
  const mail = await m.checkEmail();
  assert.equal(mail.length, 1, 'low-importance promo ignored');
  assert.equal(mail[0].event.importance, 9);

  await m.sampleActiveWindow();
  assert.equal(await m.sampleActiveWindow(), null, 'unchanged window deduplicated');
  front = { app: 'Chrome', title: 'Docs' };
  await m.sampleActiveWindow();
  assert.equal(m.recentContext().length, 2);

  const [tool] = createMonitorTools({ monitor: m });
  assert.match(await tool.execute({ action: 'status' }), /3 active event\(s\)/);
  assert.match(await tool.execute({ action: 'list', min_importance: 8 }), /Standup/);
  assert.match(await tool.execute({ action: 'context' }), /Chrome: Docs/);
  const firstId = m.getEvents()[0].id;
  assert.match(await tool.execute({ action: 'dismiss', id: firstId }), /Dismissed/);
}

// Battery jump fallthrough, desktop hasBattery:false skip, offline skip, and deferred alert flush.
{
  let quiet = true;
  let online = false;
  let batCalls = 0;
  let wsCalls = 0;
  const fired = [];
  const m = createBackgroundMonitor({
    isQuiet: () => quiet,
    isOnline: () => online,
    onInterrupt: (ev) => fired.push(ev),
    system: { battery: async () => { batCalls++; return { hasBattery: false }; } },
    workspace: { configured: () => true, call: async () => { wsCalls++; return []; } },
  });
  await m.checkBattery();
  await m.checkBattery();
  assert.equal(batCalls, 1, 'stops polling battery after hasBattery: false');
  await m.checkCalendar();
  await m.checkEmail();
  assert.equal(wsCalls, 0, 'skips workspace polls when offline');
  online = true;
  await m.checkCalendar();
  assert.equal(wsCalls, 1);

  assert.equal(m.pushEvent({ source: 'email', title: 'Deferred urgent', importance: 9 }).action, 'deferred');
  assert.equal(fired.length, 0);
  quiet = false;
  assert.equal(m.flushDeferred(), 1);
  assert.equal(fired.length, 1);
  assert.equal(m.flushDeferred(), 0, 'deferred alert delivered once');

  let pct = 50;
  const batFired = [];
  const m2 = createBackgroundMonitor({
    system: { battery: async () => ({ hasBattery: true, percent: pct, charging: false }) },
    onInterrupt: (ev) => batFired.push(ev.importance),
  });
  assert.equal(await m2.checkBattery(), null);
  pct = 4;
  assert.equal((await m2.checkBattery()).event.importance, 10);
  assert.equal(await m2.checkBattery(), null, 'no stale low10/low20 alerts after jumping straight to critical');
  assert.deepEqual(batFired, [10]);
}

console.log('monitor tests: passed');
