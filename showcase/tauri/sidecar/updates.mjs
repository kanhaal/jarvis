// App update state, checks, installs and status handling (extracted from sidekick.mjs).
export function createUpdater({ version, repo, tray, linux, send, say, panel, menu, logLine, problem, explain, linked }) {
  // The app checks the signed feed and installs (Rust: updater::update()); this side decides what to say and offers the menu item.
  // page: this copy can't replace itself (Linux, installed from a .deb or .rpm), so "install" opens the download page.
  const state = { available: null, told: null, manual: false, installing: false, checking: false, result: null, page: false, done: null };
  function check(manual = false) {
    if (state.installing || (state.checking && !manual)) return;
    state.manual = manual;
    if (manual) { state.checking = true; state.result = null; panel(); }
    send({ type: 'update', install: false });
  }
  function install() {
    if (state.installing) return;
    state.installing = true; menu();
    send({ type: 'update', install: true });
  }
  function onStatus(m) {
    logLine('update_status', { state: String(m.state ?? ''), ...(m.version ? { version: String(m.version) } : {}), manual: !!state.manual });
    const manual = state.manual;
    state.checking = false;
    // A check in the background that fails says nothing, so it isn't kept as the last problem either.
    const shown = manual || !!state.available;
    const p = m.state !== 'error' ? null : shown ? problem('update', m.error) : explain('update', m.error);
    state.result = m.state === 'off' ? { ok: true, off: true } : m.state === 'none' ? { ok: true, at: Date.now() } : p ? { ok: false, error: p.text, ...(shown ? linked(p) : {}) } : null;
    panel();
    if (m.state === 'off') {
      state.available = null; state.manual = false; state.installing = false; menu();
      if (manual) say('Updates are off in this build.', 'happy');
    } else if (m.state === 'none') {
      state.available = null; state.manual = false; state.installing = false;
      if (manual) say(`You're up to date (${version}).`, 'happy');
    } else if (m.state === 'available') {
      state.available = m.version; state.page = !!m.page; state.manual = false; state.installing = false; menu();
      // Say it once per version; the menu item stays until it's installed.
      if (manual || state.told !== m.version) {
        state.told = m.version;
        if (state.page) say(`Jarvis ${m.version} is out. Pick Get Jarvis ${m.version} in my ${tray} icon's menu for the download page.`, 'happy');
        else say(`Jarvis ${m.version} is ready. ${linux ? `Open my ${tray} icon's menu` : `Click my ${tray} icon`} and pick Install and Restart. I'll be right back.`, 'happy');
      }
    } else if (m.state === 'page') {
      state.installing = false; menu();
      say(`I opened the download page for Jarvis ${m.version}. Install it the way you installed me.`, 'happy');
    } else if (m.state === 'downloading') {
      say(`Downloading Jarvis ${m.version}…`, 'determined');
    } else if (m.state === 'installed') {
      state.done = m.version; state.installing = false; panel();
      say(`Installed ${m.version}. Restarting!`, 'happy');
    } else if (m.state === 'error') {
      state.installing = false; state.manual = false; menu();
      if (shown) say(`${p.text} You can always grab it from github.com/${repo}/releases.`, 'concerned');
      else console.error('update check', String(m.error ?? 'unknown error').slice(0, 300));
    }
  }
  return { state, check, install, onStatus };
}
