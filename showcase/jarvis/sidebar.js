// Game mode: while a game fills the screen, the cursor is hidden or held by it, so Jarvis can't follow it. It docks
// cleanly at the right edge of the screen instead (no backdrop overlay behind the icon): Jarvis sits near the top,
// cards stack below it, and talking works as always. When the game leaves full screen, it's back to normal.
// macOS: Jarvis already knows when a fullscreen game is in front (fullscreen.rs sets Jarvis.game; clicks then go to
// the game). Windows: the sidecar reports the front window's bounds every few seconds (host.js → front()).
(() => {
  const R = window.Jarvis;
  if (!R) return;
  const W_PANEL = 420, TOP = 230;
  const S = { on: false, seen: 0, enabled: true, game: false };
  const safe = () => R.safe ?? {};
  // On while switched on and a game is in front (macOS), or the front window filled the screen twice running (Windows).
  const update = () => set(S.enabled && (S.game || S.seen >= 2));
  function set(on) {
    if (on === S.on) return;
    S.on = on;
    if (typeof document !== 'undefined') document.documentElement?.classList?.toggle('jarvis-sidebar', on);
    R.ink?.sidebarChanged?.();
  }
  R.sidebar = {
    get on() { return S.on; },
    width: W_PANEL,
    // Where cards start, from the top of the screen: below Jarvis.
    top: TOP,
    // Where Jarvis sits while it's on, or null.
    dock: () => (S.on ? [innerWidth - (safe().right ?? 0) - W_PANEL / 2, (safe().top ?? 0) + 120] : null),
    // { rect: the front window's bounds in screen points, enabled }. Two readings in a row before it switches on, so
    // a window that only passes through full screen doesn't flip it; one to switch off.
    front(m) {
      S.enabled = m.enabled !== false;
      const r = m.rect && R.ink?.toLocal ? R.ink.toLocal(m.rect) : null;
      const full = S.enabled && !!r && r[0] <= 2 && r[1] <= 2 && r[0] + r[2] >= innerWidth - 2 && r[1] + r[3] >= innerHeight - 2;
      S.seen = full ? S.seen + 1 : 0;
      update();
    },
    set,
  };
  // Jarvis.game (macOS) is watched here. Never render a translucent backdrop layer behind the Jarvis icon.
  setInterval(() => {
    if (!!R.game !== S.game) { S.game = !!R.game; update(); }
  }, 250);
})();
