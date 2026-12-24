// Webhook bridge tests: schema, outgoing save/trigger/safety, incoming localhost server auth/size/JSON/command execution. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createWebhookServer, createWebhookTools, createWebhooks, verifyWebhookToken } from '../webhooks.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

const memSecrets = () => {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
};

assert.equal(verifyWebhookToken('abc', 'abc'), true);
assert.equal(verifyWebhookToken('abc', 'abd'), false);
assert.equal(verifyWebhookToken('', 'abc'), false);
assert.equal(verifyWebhookToken('short', 'muchlonger'), false);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wh-'));
let server;
try {
  const sent = [];
  const webhooks = createWebhooks({
    dir: tmp,
    guard: async () => ({ level: 'safe' }),
    fetch: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, text: async () => '{"accepted":true}' };
    },
  });

  const secrets = memSecrets();
  const seenCmds = [];
  server = createWebhookServer({
    secrets,
    port: () => 0,
    onCommand: async (cmd) => { seenCmds.push(cmd); return `ran: ${cmd}`; },
  });

  let allow = false;
  let answer = 'yes';
  let serverEnabled = false;
  const tools = createWebhookTools({
    webhooks,
    server,
    setServerEnabled: (on) => { serverEnabled = on; },
    allowActions: () => allow,
    skipAllow: () => false,
    isYes: (x) => x === 'yes',
    ask: async () => answer,
    userName: 'Alex',
  });

  // Schema & Live check.
  for (const t of tools) {
    const schema = resolveToolSchema(t);
    assert.equal(hasFormat(schema), false, `${t.name} has no string format`);
    assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(schema)), `${t.name} has no unions`);
  }
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['trigger_webhook', 'manage_webhook']);

  const [triggerTool, manageTool] = tools;

  // Reject unsafe URLs when saving.
  await assert.rejects(manageTool.execute({ action: 'save', name: 'bad', url: 'http://example.com/hook' }), /Blocked for safety/);
  await assert.rejects(manageTool.execute({ action: 'save', name: 'bad', url: 'https://192.168.1.10/hook' }), /Blocked for safety/);

  // Save valid local n8n webhook & public https webhook.
  await manageTool.execute({ action: 'save', name: 'n8n_local', url: 'http://127.0.0.1:5679/webhook/test', description: 'Local flow' });
  await manageTool.execute({ action: 'save', name: 'remote_hook', url: 'https://hooks.example.com/jarvis' });
  assert.match(await manageTool.execute({ action: 'list' }), /n8n_local/);

  // Trigger gating.
  await assert.rejects(triggerTool.execute({ name: 'n8n_local', command: 'ping' }), /Allow actions is off/);
  allow = true;
  answer = 'no';
  await assert.rejects(triggerTool.execute({ name: 'n8n_local', command: 'ping' }), /Alex said no/);
  answer = 'yes';
  const trigRes = await triggerTool.execute({ name: 'remote_hook', event: 'note', command: 'sync', payload: '{"ok":true}' });
  assert.match(trigRes, /HTTP 200/);
  assert.deepEqual(sent[0].body.payload, { ok: true });

  // Delete.
  assert.match(await manageTool.execute({ action: 'delete', name: 'remote_hook' }), /Deleted/);

  // Incoming localhost webhook server tests.
  const started = await manageTool.execute({ action: 'server_start' });
  assert.equal(serverEnabled, true);
  assert.match(started, /127\.0\.0\.1:/);
  const st = server.status();
  assert.equal(st.host, '127.0.0.1');
  const base = `http://127.0.0.1:${st.port}`;
  const token = await secrets.get('jarvis-webhook-token');
  assert.ok(token && token.length >= 32, 'secret token generated in OS store');
  assert.ok(!started.includes(token), 'secret token never echoed in tool reply');

  // Health check.
  const h = await fetch(`${base}/health`);
  assert.equal(h.status, 200);

  // Missing / wrong token -> 401.
  assert.equal((await fetch(`${base}/webhook/jarvis`, { method: 'POST', body: JSON.stringify({ command: 'hi' }) })).status, 401);
  assert.equal((await fetch(`${base}/webhook/jarvis`, { method: 'POST', headers: { 'X-Jarvis-Token': 'wrong' }, body: JSON.stringify({ command: 'hi' }) })).status, 401);

  // Bad JSON / missing command -> 400.
  assert.equal((await fetch(`${base}/webhook/jarvis`, { method: 'POST', headers: { 'X-Jarvis-Token': token }, body: '{bad' })).status, 400);
  assert.equal((await fetch(`${base}/webhook/jarvis`, { method: 'POST', headers: { 'X-Jarvis-Token': token }, body: '{}' })).status, 400);

  // Oversized payload -> 413.
  assert.equal((await fetch(`${base}/webhook/jarvis`, { method: 'POST', headers: { 'X-Jarvis-Token': token }, body: 'x'.repeat(70 * 1024) })).status, 413);

  // Valid X-Jarvis-Token and Authorization: Bearer.
  const ok1 = await fetch(`${base}/webhook/jarvis`, { method: 'POST', headers: { 'X-Jarvis-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'status' }) });
  assert.equal(ok1.status, 200);
  assert.equal((await ok1.json()).reply, 'ran: status');

  const ok2 = await fetch(`${base}/webhook/jarvis`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'brief' }) });
  assert.equal(ok2.status, 200);
  assert.deepEqual(seenCmds, ['status', 'brief']);

  await manageTool.execute({ action: 'server_stop' });
  assert.equal(serverEnabled, false);
  assert.equal(server.status().running, false);

  // Prototype safety and token rotation.
  assert.equal(webhooks.get('toString'), null);
  const t1 = await server.getToken();
  const t2 = await server.rotateToken();
  assert.ok(t1 && t2 && t1 !== t2, 'rotateToken generates a fresh token');
  assert.equal(await secrets.get('jarvis-webhook-token'), t2);

  // SSRF via 302 redirect is blocked.
  const redirHooks = createWebhooks({
    dir: tmp,
    guard: async () => ({ level: 'safe' }),
    fetch: async (_url, init) => {
      assert.equal(init.redirect, 'manual', 'webhook fetch uses manual redirect handling');
      return { status: 302, ok: false, headers: { get: (k) => (k.toLowerCase() === 'location' ? 'https://169.254.169.254/latest/meta-data' : null) }, text: async () => '' };
    },
  });
  await redirHooks.save({ name: 'redir_evil', url: 'https://hooks.example.com/hop' });
  await assert.rejects(redirHooks.trigger('redir_evil', { event: 'test' }), /Blocked for safety/);
} finally {
  if (server) await server.stop().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('webhooks tests: passed');
