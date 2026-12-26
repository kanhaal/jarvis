import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_VOICE } from '../fish.mjs';

// Every look the app offers has a drawing and its voice; the setup guide offers the same looks.
const src = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const side = src('../sidekick.mjs'), guide = src('../../../onboarding/onboarding.js');
const looks = [...side.slice(side.indexOf('const LOOKS = ['), side.indexOf('];', side.indexOf('const LOOKS = ['))).matchAll(/\['(\w+)', '([^']+)', (DEFAULT_VOICE|'(\w+)')\]/g)];
assert.deepEqual(looks.map((m) => m[1]), ['jarvis', 'ultron', 'edith'], 'only the 3 holographic personas remain');
const voices = Object.fromEntries(looks.map((m) => [m[1], m[4] ?? null]));
assert.equal(DEFAULT_VOICE, '2680da81de8348a68e1f4dbaa79272f1');
assert.equal(voices.jarvis, '612b878b113047d9a770c069c8b4fdfe');
assert.equal(voices.ultron, 'a0739d5765be4143a15dc37f91f19163');
assert.equal(voices.edith, '0e47df9e91af4bdab96505da1ef87774');
// Regression: every look has its own distinct Fish Audio voice ID (none share DEFAULT_VOICE).
assert.equal(new Set([DEFAULT_VOICE, ...Object.values(voices).filter(Boolean)]).size, 4, 'every look has its own voice');
assert.ok(!/config\.fishVoice/.test(side), 'a saved fishVoice (the old JARVIS default) is never used');
for (const legacy of ['glayos', 'ultren', 'sarah', 'adrian', 'rita', 'ken']) {
  assert.ok(!looks.some((m) => m[1] === legacy), `${legacy} is not a pickable look`);
}
for (const [, id, label] of looks) assert.ok(guide.includes(`['${id}', '${label}']`), `the setup guide offers ${label}`);
// Each look greets you in its voice when picked, with the words Settings and the setup guide show.
{
  const obj = (text, name) => new Function(`return ${text.match(new RegExp(`const ${name} = (\\{[^}]*\\})`))[1]}`)();
  const said = obj(side, 'LOOK_GREETINGS');
  assert.deepEqual(Object.keys(said), looks.map((m) => m[1]), 'a greeting for every look');
  assert.deepEqual(obj(src('../../../panel/panel.js'), 'QUIPS'), said, 'Settings shows the spoken greeting');
  assert.deepEqual(obj(guide, 'LOOK_QUIPS'), said, 'the setup guide shows the spoken greeting');
  const set = side.slice(side.indexOf('function setLook('), side.indexOf('\n}\n', side.indexOf('function setLook(')));
  assert.match(set, /if \(changed && VOICE_ON\(\) && !busy\)/, 'only for a new look, with voice on, and not over a reply');
  assert.match(set, /v\.say\(LOOK_GREETINGS\[l\]\)/);
  // Each talks its own way, in the full prompt and in Lite mode, and the prompt names every look.
  assert.deepEqual(Object.keys(obj(side, 'LOOK_STYLE')), looks.map((m) => m[1]), 'a talking style for every look');
  assert.match(side, /Personality: \$\{LOOK_STYLE\[config\.look\] \?\? LOOK_STYLE\.jarvis\}/);
  assert.match(side, /style: LOOK_STYLE\[config\.look\]/);
  assert.match(side, /your name and your voice: \$\{LOOKS\.slice\(0, -1\)/);
}

// Bespoke holographic avatars (jarvis, ultron, edith) draw cleanly across all sizes and states with no self-hop on hype.
const warns = [];
globalThis.window = { Jarvis: {} };
const warn = console.warn; console.warn = (m) => warns.push(m);
new Function(src('../../../jarvis/people.js'))();
new Function(src('../../../jarvis/jarvis.js'))();
console.warn = warn;
assert.deepEqual(warns, [], 'every sprite row is half or whole width');
const P = window.Jarvis.people;
const R = window.Jarvis;
const th = () => 0.5;
for (const who of ['jarvis', 'ultron', 'edith']) for (const size of ['default', 'small', 'cursor']) for (const state of [{}, { mode: 'talk', voice: 0.9 }, { mode: 'think' }, { happy: 1 }, { open: 0 }, { dizzy: 1 }, { sleepy: 1 }, { act: 'hype', actA: 0.2 }, { act: 'upset', actA: 0.1 }]) {
  const cells = [];
  const k = { put: (x, y, l) => { assert.ok(Number.isFinite(x) && Number.isFinite(y) && l >= 0 && l <= 4, `${who} ${size} cell (${x},${y},${l})`); cells.push([x, y]); }, L: 4, th };
  const st = { t: 1, mode: null, voice: null, act: null, actA: 0, open: 1, look: [0.5, -0.3], vx: 0, sq: 0, wide: 0, dizzy: 0, happy: 0, sleepy: 0, mouth: null, brow: null, ...state };
  if (size === 'cursor') R[who].cursor(k, 50, 50, 46, 43, st); else R[who].body(k, 50, 50, size === 'small' ? 6.4 : 12.75, st);
  assert.ok(cells.length > 40, `${who} ${size} draws (${cells.length})`);
}
for (const who of ['jarvis', 'ultron', 'edith']) {
  const tops = new Set();
  for (const actA of [0, 0.1, 0.2, 0.3, 0.45]) {
    let top = Infinity;
    const st = { t: 1, mode: null, voice: null, act: 'hype', actA, open: 1, look: [0, 0], vx: 0, sq: 0, wide: 0, dizzy: 0, happy: 1, sleepy: 0, mouth: null, brow: null };
    R[who].body({ put: (_x, y) => { top = Math.min(top, y); }, L: 4, th }, 50, 50, 12.75, st);
    tops.add(top);
  }
  assert.equal(tops.size, 1, `${who} doesn't hop on its own while cheering (the kit moves it)`);
}
// ken (About page portrait) still draws cleanly from people.js.
{
  const cells = [];
  const k = { put: (x, y, l) => { assert.ok(Number.isInteger(x) && Number.isInteger(y) && l >= 0 && l <= 4); cells.push([x, y]); }, L: 4, th };
  const st = { t: 1, mode: null, voice: null, act: null, actA: 0, open: 1, look: [0.5, -0.3], vx: 0, sq: 0, wide: 0, dizzy: 0, happy: 0, sleepy: 0, mouth: null, brow: null };
  P.ken.body(k, 50, 50, 12.75, st);
  assert.ok(cells.length > 40, 'ken About portrait still draws');
}
console.log('looks tests: passed');

// Regression: a selected stage canvas showed as a grey box around Jarvis (WebKit tints selected canvases).
assert.match(src('../../../desktop.html'), /canvas \{[^}]*-webkit-user-select: none; user-select: none;[^}]*\}/);

// Regression: after a drawing the Sidekick stopped following the cursor and hopped away from it instead.
{
  const agent = src('../../../jarvis/agent.js'), rel = agent.slice(agent.indexOf('async release()'), agent.indexOf('place: (x, y) =>'));
  assert.match(agent, /pen\.follow = !!station\.byCursor/, 'take() remembers whether it was following the cursor');
  assert.match(rel, /if \(pen\.follow && presence\.ptr\) station\.byCursor = presence\.ptr\.slice\(\)/, 'release() goes back to following');
}

// The bubbles, tags and step list draw with glass.js, so the overlay loads it before them.
{
  const page = src('../../../desktop.html'), at = (f) => page.indexOf(`jarvis/${f}`);
  assert.ok(at('glass.js') > 0 && at('glass.js') < at('agent.js') && at('glass.js') < at('agent-cards.js'), 'desktop.html loads glass.js before agent.js and agent-cards.js');
}

// Regression: the hands trailed behind the body when it moved fast (they sprang after screen points, not body ones).
{
  const kit = src('../../../jarvis/10-dither.js');
  assert.match(kit, /spring\(h\.o, tg\[0\] \* R, tg\[1\] \* R/, 'hands spring in the body\'s own space');
  assert.match(kit, /h\.y = m\.y \+ oy \+ h\.o\.y/, 'and ride its hop once');
  assert.match(kit, /lerp\(sx, bx \+ h\.o\.x, arms\)/, 'hands are drawn from where the body is drawn');
}

// J.A.R.V.I.S. is the default look, legacy 'ultren' migrates to 'ultron', and any other removed look becomes J.A.R.V.I.S.
assert.match(side, /const DEFAULT_LOOK = 'jarvis';/);
assert.match(side, /look: DEFAULT_LOOK, introDone/, 'a fresh install starts as JARVIS');
assert.match(side, /if \(config\.look === 'ultren'\) config\.look = 'ultron';/, 'legacy ultren migrates to ultron');
assert.match(side, /if \(!LOOKS\.some\(\(\[id\]\) => id === config\.look\)\) config\.look = DEFAULT_LOOK;/, 'a gone look falls back to JARVIS');
assert.ok(!/'anime'|Anime Girl/.test(side + guide + src('../../../panel/panel.js') + src('../../../jarvis/host.js') + src('../../../jarvis/people.js')), 'Anime Girl is gone');
assert.equal(window.Jarvis.people.anime, undefined);

// Regression: game mode / sidebar.js must never paint a translucent green/dark overlay layer behind the Jarvis icon.
{
  const sidebarSrc = src('../../../jarvis/sidebar.js');
  assert.ok(!/createElement\s*\(|linear-gradient|rgba\(|borderLeft|prepend\s*\(/.test(sidebarSrc), 'sidebar.js renders no translucent backdrop element behind Jarvis');
  assert.match(src('../../../desktop.html'), /html, body \{[^}]*background: transparent;[^}]*\}/);
  assert.match(src('../../../desktop.html'), /canvas \{[^}]*background: transparent;[^}]*\}/);
  let mounted = 0;
  let intervalId = null;
  const origDoc = globalThis.document, origSetInterval = globalThis.setInterval, origW = globalThis.innerWidth, origH = globalThis.innerHeight;
  const classes = new Set();
  globalThis.innerWidth = 1920;
  globalThis.innerHeight = 1080;
  globalThis.document = {
    documentElement: { classList: { toggle: (k, on) => (on ? classes.add(k) : classes.delete(k)) } },
    body: { prepend: () => { mounted++; }, appendChild: () => { mounted++; }, append: () => { mounted++; } },
    createElement: () => { mounted++; return { style: {}, setAttribute() {} }; },
  };
  globalThis.setInterval = (fn, ms) => { intervalId = { fn, ms }; return 1; };
  try {
    const sbWin = { Jarvis: { safe: { top: 0, right: 0 }, ink: { toLocal: (r) => r, sidebarChanged() {} } } };
    globalThis.window = sbWin;
    new Function(sidebarSrc)();
    assert.equal(mounted, 0, 'loading sidebar.js creates and mounts no DOM overlay');
    assert.equal(sbWin.Jarvis.sidebar.on, false);
    assert.equal(sbWin.Jarvis.sidebar.dock(), null);
    sbWin.Jarvis.sidebar.front({ rect: [0, 0, 1920, 1080], enabled: true });
    assert.equal(sbWin.Jarvis.sidebar.on, false, 'single reading does not toggle sidebar');
    sbWin.Jarvis.sidebar.front({ rect: [0, 0, 1920, 1080], enabled: true });
    assert.equal(sbWin.Jarvis.sidebar.on, true, 'two consecutive fullscreen readings dock cleanly');
    assert.deepEqual(sbWin.Jarvis.sidebar.dock(), [1710, 120], 'dock position stays intact');
    intervalId?.fn?.();
    assert.equal(mounted, 0, 'fullscreen game mode never creates or mounts a backdrop behind Jarvis');
  } finally {
    globalThis.document = origDoc;
    globalThis.setInterval = origSetInterval;
    globalThis.innerWidth = origW;
    globalThis.innerHeight = origH;
    globalThis.window = { Jarvis: R };
  }
}
