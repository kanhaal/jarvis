// In-app updater state machine (updates.mjs): check/install messages, available/none/off/downloading/installed/page,
// and error handling (manual vs silent background checks). Run: npm test
import assert from 'node:assert/strict';
import { createUpdater } from '../updates.mjs';

function make({ linux = false } = {}) {
  const sent = [], said = [], logs = [];
  let panels = 0, menus = 0, problems = 0;
  const u = createUpdater({
    version: '0.2.14',
    repo: 'kanhaal/jarvis',
    tray: 'tray',
    linux,
    send: (m) => sent.push(m),
    say: (text, mood) => said.push({ text, mood }),
    panel: () => { panels++; },
    menu: () => { menus++; },
    logLine: (k, v) => logs.push({ k, v }),
    problem: (_kind, err) => { problems++; return { text: `err:${err}`, detail: String(err) }; },
    explain: (_kind, err) => ({ text: `err:${err}` }),
    linked: (p) => ({ detail: p.detail }),
  });
  return { u, sent, said, logs, panels: () => panels, menus: () => menus, problems: () => problems };
}

{ // Background check that fails stays silent and doesn't pollute result.
  const h = make();
  h.u.check(false);
  assert.deepEqual(h.sent, [{ type: 'update', install: false }]);
  h.u.onStatus({ state: 'error', error: 'timeout' });
  assert.equal(h.said.length, 0);
  assert.equal(h.problems(), 0);
  assert.deepEqual(h.u.state.result, { ok: false, error: 'err:timeout' });
}

{ // Manual check: up to date, off, and error.
  const h = make();
  h.u.check(true);
  assert.equal(h.u.state.checking, true);
  h.u.onStatus({ state: 'none' });
  assert.equal(h.u.state.checking, false);
  assert.equal(h.u.state.result.ok, true);
  assert.match(h.said.at(-1).text, /up to date \(0\.2\.14\)/);

  h.u.check(true);
  h.u.onStatus({ state: 'off' });
  assert.deepEqual(h.u.state.result, { ok: true, off: true });
  assert.match(h.said.at(-1).text, /Updates are off/);

  h.u.check(true);
  h.u.onStatus({ state: 'error', error: 'boom' });
  assert.equal(h.problems(), 1);
  assert.match(h.said.at(-1).text, /github\.com\/kanhaal\/jarvis\/releases/);
  assert.equal(h.u.state.result.detail, 'boom');
}

{ // Available announced once per version; install sends once while installing; downloading -> installed.
  const h = make();
  h.u.onStatus({ state: 'available', version: '0.2.15', page: false });
  assert.equal(h.u.state.available, '0.2.15');
  assert.equal(h.said.length, 1);
  h.u.onStatus({ state: 'available', version: '0.2.15', page: false });
  assert.equal(h.said.length, 1, 'not repeated on second background check');

  h.u.install();
  h.u.install(); // ignored while already installing
  assert.deepEqual(h.sent, [{ type: 'update', install: true }]);
  assert.equal(h.u.state.installing, true);

  h.u.onStatus({ state: 'downloading', version: '0.2.15' });
  assert.match(h.said.at(-1).text, /Downloading Jarvis 0\.2\.15/);

  h.u.onStatus({ state: 'installed', version: '0.2.15' });
  assert.equal(h.u.state.done, '0.2.15');
  assert.equal(h.u.state.installing, false);
  assert.match(h.said.at(-1).text, /Installed 0\.2\.15/);
}

{ // Linux non-AppImage: page: true opens the releases page wording.
  const h = make({ linux: true });
  h.u.onStatus({ state: 'available', version: '0.2.15', page: true });
  assert.equal(h.u.state.page, true);
  assert.match(h.said.at(-1).text, /Get Jarvis 0\.2\.15/);
  h.u.install();
  h.u.onStatus({ state: 'page', version: '0.2.15' });
  assert.equal(h.u.state.installing, false);
  assert.match(h.said.at(-1).text, /opened the download page/);
}

{ // Background check(false) during manual check(true) doesn't clobber state.manual or resend, and is ignored while installing.
  const h = make();
  h.u.check(true);
  h.u.check(false);
  assert.equal(h.sent.length, 1, 'second background check does not resend while manual check is in flight');
  assert.equal(h.u.state.manual, true, 'manual flag is preserved');
  h.u.onStatus({ state: 'none' });
  assert.match(h.said.at(-1).text, /up to date/, 'manual up-to-date message still fires');

  h.u.onStatus({ state: 'available', version: '0.2.15', page: false });
  h.u.install();
  assert.equal(h.u.state.installing, true);
  h.sent.length = 0;
  h.u.check(false);
  assert.equal(h.sent.length, 0, 'background check ignored while installing');

  // 'none' and 'available' reset a stale installing flag.
  h.u.onStatus({ state: 'none' });
  assert.equal(h.u.state.installing, false, 'none clears installing');
  h.u.onStatus({ state: 'available', version: '0.2.15', page: false });
  h.u.install();
  assert.equal(h.u.state.installing, true);
  h.u.onStatus({ state: 'available', version: '0.2.16', page: false });
  assert.equal(h.u.state.installing, false, 'available clears installing');
}

console.log('updates tests: passed');
