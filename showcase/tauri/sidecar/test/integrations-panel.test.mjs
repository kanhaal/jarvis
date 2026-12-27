// Stage 4 panel & MCP preset tests: verifies MCP_PRESETS pass checkMcpServer, and panel.js renders Quick MCP presets,
// Built-in integrations, and Automation & sensors and dispatches the expected menu actions. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { MCP_PRESETS } from '../mcp.mjs';
import { ASK, checkMcpServer } from '../safety.mjs';

// Every built-in MCP preset passes safety check as ASK (never BLOCK/SAFE).
assert.ok(MCP_PRESETS.length >= 2);
for (const p of MCP_PRESETS) {
  const v = checkMcpServer({ name: p.name, command: p.command, args: p.args, url: p.url });
  assert.equal(v.level, ASK, `preset ${p.name} must pass checkMcpServer with ASK`);
}

// Render real panel/index.html + panel.js with integrations and extras state in linkedom.
const ROOT = new URL('../../../panel/', import.meta.url);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const loadPanel = async (search, extraState) => {
  const html = fs.readFileSync(new URL('index.html', ROOT), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const w = parseHTML(html);
  const noop = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : noop), apply: () => noop, construct: () => noop });
  const sent = [];
  const capture = (...a) => { const s = a.map(String).join(' '); const m = s.match(/^\[preview\] would send (.*)$/); if (m) sent.push(JSON.parse(m[1])); };
  const page = {
    matchMedia: () => ({ matches: true, addEventListener() {} }), innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, Jarvis: noop,
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, performance, Date, Math, JSON, Promise, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams,
    location: { search }, navigator: { platform: 'Win32', userAgent: 'Windows' },
    console: { log: capture, info() {}, warn() {}, error() {}, debug() {} },
    fetch: () => Promise.resolve({ json: () => ({ updates: [] }) }), CSS: { escape: (s) => String(s).replace(/["\\]/g, '\\$&') },
    getComputedStyle: () => ({ rowGap: '0', getPropertyValue: () => '' }),
    document: w.document,
  };
  for (const k of ['Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'Node', 'HTMLElement']) if (k in w.window) page[k] = w.window[k];
  page.window = page; page.self = page;
  page.addEventListener = () => {}; page.removeEventListener = () => {};
  w.window.HTMLCanvasElement.prototype.getContext = () => noop;
  w.window.HTMLElement.prototype.focus = function () {};
  w.window.HTMLElement.prototype.getClientRects = () => [];
  w.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, width: 10, height: 10, right: 10, bottom: 10 });
  w.window.HTMLElement.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {} });
  vm.runInContext(fs.readFileSync(new URL('panel.js', ROOT), 'utf8'), vm.createContext(page));
  const real = page.__panel;
  page.__panel = (m) => real(m.kind === 'state' ? { ...m, state: { ...m.state, ...extraState } } : m);
  await tick(25);
  return { w, page, sent };
};

// Connections tab renders Quick MCP presets & Built-in integrations and dispatches actions.
{
  const { w, page, sent } = await loadPanel('?tab=abilities', {
    integrations: {
      workspace: { connected: false },
      telegram: { configured: true, running: false, botUsername: 'my_bot', allowedCount: 1 },
      whatsapp: { cloud: false },
      webhooks: { count: 2, server: { running: false, endpoint: '' } },
      presets: MCP_PRESETS.map(({ name, label, hint }) => ({ name, label, hint })),
    },
  });
  // Switch to Connections tab inside Abilities.
  const connTabBtn = [...w.document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Connections');
  assert.ok(connTabBtn, 'Connections tab button exists');
  connTabBtn.dispatchEvent(new page.Event('click'));
  await tick(15);

  const text = w.document.body.textContent;
  assert.match(text, /Quick MCP presets/);
  assert.match(text, /Playwright Browser/);
  assert.match(text, /GitHub/);
  assert.match(text, /Built-in integrations/);
  assert.match(text, /Google Workspace/);
  assert.match(text, /Telegram remote bot/);
  assert.match(text, /@my_bot/);
  assert.match(text, /WhatsApp/);
  assert.match(text, /n8n & Webhook server/);

  w.document.querySelector('[data-k="mcp:preset:github"]').dispatchEvent(new page.Event('click'));
  w.document.querySelector('[data-k="int:workspace:connect"]').dispatchEvent(new page.Event('click'));
  await tick(10);
  const wsInput = w.document.querySelector('#ws-url');
  assert.ok(wsInput, 'inline Google Workspace URL input opens without hiding panel');
  w.document.querySelector('[data-k="int:workspace:copy"]').dispatchEvent(new page.Event('click'));
  w.document.querySelector('[data-k="int:workspace:open"]').dispatchEvent(new page.Event('click'));
  wsInput.value = 'https://script.google.com/macros/s/AKfycbxTest/exec';
  wsInput.dispatchEvent(new page.Event('input'));
  w.document.querySelector('[data-k="int:workspace:save"]').dispatchEvent(new page.Event('click'));
  w.document.querySelector('[data-k="int:telegram:toggle"]').dispatchEvent(new page.Event('click'));
  w.document.querySelector('[data-k="int:webhook:copy"]').dispatchEvent(new page.Event('click'));
  w.document.querySelector('[data-k="int:webhook:toggle"]').dispatchEvent(new page.Event('click'));
  const menuIds = sent.filter((m) => m.type === 'menu').map((m) => m.id);
  assert.ok(menuIds.includes('mcp:preset:github'));
  assert.ok(!menuIds.includes('int:workspace:connect'), 'Workspace connect opens inline card instead of hiding panel');
  assert.ok(menuIds.includes('int:workspace:copy'));
  assert.ok(menuIds.includes('int:workspace:open'));
  assert.ok(sent.some((m) => m.type === 'workspace_connect' && m.url === 'https://script.google.com/macros/s/AKfycbxTest/exec'));
  assert.ok(menuIds.includes('int:telegram:toggle'));
  assert.ok(menuIds.includes('int:webhook:copy'));
  assert.ok(menuIds.includes('int:webhook:toggle'));

  const sidekickSrc = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  assert.match(sidekickSrc, /import\s*\{[^}]*\bcheckMcpServer\b[^}]*\}\s*from\s*'\.\/safety\.mjs'/);
}

// General page renders Automation & sensors group before Help.
{
  const { w, page, sent } = await loadPanel('?tab=general', {
    extras: {
      backgroundMonitor: true,
      interruptThreshold: 8,
      offlineFailover: true,
      online: false,
      adaptiveVolume: true,
      win: true,
      defaultLocation: 'Manama',
      alerts: 3,
    },
  });
  const text = w.document.body.textContent;
  assert.match(text, /Automation & sensors/);
  assert.match(text, /Proactive background monitor/);
  assert.match(text, /Currently offline — using local model/);
  assert.match(text, /Adaptive volume ducking/);
  assert.match(text, /Manama/);
  w.document.querySelector('[data-k="bgmonitor"]').dispatchEvent(new page.Event('click'));
  w.document.querySelector('[data-k="adaptivevol"]').dispatchEvent(new page.Event('click'));
  const menuIds = sent.filter((m) => m.type === 'menu').map((m) => m.id);
  assert.ok(menuIds.includes('bgmonitor'));
  assert.ok(menuIds.includes('adaptivevol'));
}

console.log('integrations panel tests: passed');
process.exit(0); // panel.js starts its own timers (Home clock) that keep the event loop alive
