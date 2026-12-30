// Google Workspace client and tool tests: schema, secret key format, URL guard, error handling, and confirmation gating. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { WORKSPACE_SECRET, createWorkspaceClient, createWorkspaceTools } from '../workspace.mjs';

const VALID_URL = 'https://script.google.com/macros/s/AKfycbzTestDeployment_123/exec';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

const memSecrets = () => {
  const map = new Map();
  return {
    map,
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
  };
};

// Secret name matches secrets.mjs NAME pattern.
assert.match(WORKSPACE_SECRET, /^[a-z0-9-]{1,40}$/);

// Schema & Live declarations: flat, no string formats, no unions.
{
  const client = createWorkspaceClient({ secrets: memSecrets() });
  const tools = createWorkspaceTools({ client, ask: async () => 'yes', isYes: () => true });
  const schema = resolveToolSchema(tools[0]);
  assert.equal(hasFormat(schema), false, 'google_workspace has no string format');
  assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(schema)), 'google_workspace has no unions');
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['google_workspace']);
}

// Client: URL validation, call success, non-JSON login page error, safety guard block.
{
  const secrets = memSecrets();
  const seen = [];
  const client = createWorkspaceClient({
    secrets,
    guard: async () => ({ level: 'safe' }),
    fetch: async (url, init) => {
      seen.push({ url, body: JSON.parse(init.body) });
      const { action } = JSON.parse(init.body);
      if (action === 'test') return { ok: true, text: async () => JSON.stringify({ status: 'success', data: { message: 'ok', timestamp: '2026-12-23T10:00:00Z' } }) };
      if (action === 'gmail_list_unread') return { ok: true, text: async () => JSON.stringify({ status: 'success', data: [{ threadId: 't1', subject: 'Invoice', from: 'billing@x.com' }] }) };
      if (action === 'calendar_get_events') return { ok: true, text: async () => JSON.stringify({ status: 'success', data: [{ title: 'Standup', start: '2026-12-23T09:00:00Z', end: '2026-12-23T09:30:00Z' }] }) };
      if (action === 'drive_list_files') return { ok: true, text: async () => JSON.stringify({ status: 'success', data: [{ id: 'f1', name: 'Notes', mimeType: 'text/plain' }] }) };
      if (action === 'sheets_read') return { ok: true, text: async () => JSON.stringify({ status: 'success', data: [['A', 'B'], ['1', '2']] }) };
      if (action === 'tasks_list') return { ok: true, text: async () => JSON.stringify({ status: 'success', data: [{ list: 'Main', title: 'Ship v2', due: '2026-12-24' }] }) };
      return { ok: true, text: async () => '<html>Sign in</html>' };
    },
  });
  await assert.rejects(client.setUrl('https://evil.example/exec'), /Blocked for safety/);
  await assert.rejects(client.call('test'), /not connected/);
  await client.setUrl(VALID_URL);
  assert.equal(client.configured(), true);
  assert.equal(secrets.map.get(WORKSPACE_SECRET), VALID_URL);
  assert.match(client.formatResult('gmail_list_unread', await client.call('gmail_list_unread')), /Invoice/);
  assert.match(client.formatResult('calendar_get_events', await client.call('calendar_get_events')), /Standup/);
  assert.match(client.formatResult('drive_list_files', await client.call('drive_list_files')), /Notes/);
  assert.match(client.formatResult('sheets_read', await client.call('sheets_read')), /A \| B/);
  assert.match(client.formatResult('tasks_list', await client.call('tasks_list')), /Ship v2/);
  await assert.rejects(client.call('gmail_summarize'), /non-JSON response/);
  await client.clearUrl();
  assert.equal(client.configured(), false);

  // Guard blocks private DNS resolution.
  const guarded = createWorkspaceClient({
    secrets: memSecrets(),
    guard: async () => ({ level: 'block', reason: 'local IP' }),
    fetch: async () => { throw new Error('must not fetch'); },
  });
  await guarded.setUrl(VALID_URL);
  await assert.rejects(guarded.call('test'), /Blocked for safety: local IP/);
}

// Tool gating: configure (masked + auto-test rollback on failure), allowActions, alwaysAsk ignores skipAllow.
{
  const secrets = memSecrets();
  let failTest = true;
  const client = createWorkspaceClient({
    secrets,
    guard: async () => ({ level: 'safe' }),
    fetch: async (_u, init) => {
      const { action } = JSON.parse(init.body);
      if (action === 'test' && failTest) return { ok: false, status: 403, text: async () => JSON.stringify({ status: 'error', error: 'denied' }) };
      if (action === 'test') return { ok: true, text: async () => JSON.stringify({ status: 'success', data: { message: 'ready' } }) };
      return { ok: true, text: async () => JSON.stringify({ status: 'success', data: { sent: true, to: 'a@b.com', fileId: 'f1', title: 'Evt' } }) };
    },
  });
  let allow = false;
  let skip = false;
  let reply = 'yes';
  const prompts = [];
  const [tool] = createWorkspaceTools({
    client,
    allowActions: () => allow,
    skipAllow: () => skip,
    isYes: (x) => x === 'yes',
    ask: async (opts) => {
      prompts.push(opts);
      if (opts.mask) return VALID_URL;
      return reply;
    },
    userName: 'Sam',
  });

  // Failed test does not save URL.
  await assert.rejects(tool.execute({ action: 'configure' }), /previous setting was kept/);
  assert.equal(prompts[0].mask, true, 'configure asks with masked input');
  assert.equal(client.configured(), false);

  // Passing test saves URL.
  failTest = false;
  assert.match(await tool.execute({ action: 'configure' }), /connected.*ready/);
  assert.equal(client.configured(), true);

  // Failed re-configure keeps existing working URL.
  failTest = true;
  await assert.rejects(tool.execute({ action: 'configure' }), /previous setting was kept/);
  assert.equal(client.configured(), true);
  failTest = false;

  // Write blocked when allowActions is off; read works.
  await assert.rejects(tool.execute({ action: 'calendar_create_event', title: 'Evt', startTime: '2026-12-23T10:00Z', endTime: '2026-12-23T11:00Z' }), /Allow actions is off/);
  assert.match(await tool.execute({ action: 'test' }), /ready/);

  // skipAllow skips non-always ASK, NOT gmail_send or drive_delete_file.
  allow = true;
  skip = true;
  const before = prompts.length;
  assert.match(await tool.execute({ action: 'calendar_create_event', title: 'Evt', startTime: '2026-12-23T10:00Z', endTime: '2026-12-23T11:00Z' }), /Created calendar event/);
  assert.equal(prompts.length, before, 'skipAllow skipped calendar_create_event');

  reply = 'no';
  await assert.rejects(tool.execute({ action: 'gmail_send', to: 'a@b.com', subject: 'Hi', body: 'Hello' }), /Sam said no/);
  assert.equal(prompts.length, before + 1, 'gmail_send ALWAYS asks even with skipAllow');
  await assert.rejects(tool.execute({ action: 'drive_delete_file', fileId: 'f1' }), /Sam said no/);
  assert.equal(prompts.length, before + 2, 'drive_delete_file ALWAYS asks even with skipAllow');

  // Disconnect respects choice.
  reply = 'Disconnect';
  assert.match(await tool.execute({ action: 'disconnect' }), /Disconnected/);
  assert.equal(client.configured(), false);
}

// URL normalization, actionable HTML diagnostics, and bridge script verbatim sync.
{
  const fs = await import('node:fs');
  const { WORKSPACE_BRIDGE_SCRIPT } = await import('../workspace.mjs');
  const gs = fs.readFileSync(new URL('../../../../docs/apps_script/jarvis_workspace_bridge.gs', import.meta.url), 'utf8');
  const normLf = (s) => String(s).replace(/\r\n/g, '\n').trim();
  assert.equal(normLf(WORKSPACE_BRIDGE_SCRIPT), normLf(gs), 'WORKSPACE_BRIDGE_SCRIPT matches docs/apps_script/jarvis_workspace_bridge.gs verbatim');
  assert.match(WORKSPACE_BRIDGE_SCRIPT, /function doGet\(\)/, 'bridge script includes doGet health check');

  const secrets = memSecrets();
  let nextRes = { ok: true, status: 200, url: VALID_URL, text: async () => JSON.stringify({ status: 'success', data: { message: 'ok' } }) };
  const client = createWorkspaceClient({
    secrets,
    guard: async () => ({ level: 'safe' }),
    fetch: async () => nextRes,
  });
  await client.setUrl('  "https://script.google.com/macros/u/0/s/AKfycbzTestDeployment_123/exec/?foo=1"  ');
  assert.equal(secrets.map.get(WORKSPACE_SECRET), VALID_URL, 'multi-account /u/0 and trailing slash normalized on save');

  nextRes = { ok: true, status: 200, url: 'https://accounts.google.com/ServiceLogin', text: async () => '<html>Google Sign in</html>' };
  await assert.rejects(client.call('test'), /non-JSON response.*Who has access: Anyone/i);

  nextRes = { ok: true, status: 200, url: VALID_URL, text: async () => '<div>Script function not found: doPost</div>' };
  await assert.rejects(client.call('test'), /non-JSON response.*doPost\(\) was not found/i);

  nextRes = { ok: false, status: 404, url: VALID_URL, text: async () => '<html>Page Not Found</html>' };
  await assert.rejects(client.call('test'), /non-JSON response.*404/i);

  assert.match(client.formatResult('gmail_read_thread', { subject: 'Sync', messageCount: 1, messages: [{ from: 'a@b.com', date: '2026-12-30', body: 'Hello world' }] }), /Sync[\s\S]*Hello world/);
  assert.match(client.formatResult('gmail_mark_read', { threadId: 't1' }), /Marked Gmail thread t1/);
  assert.match(client.formatResult('gmail_archive', { threadId: 't1' }), /Archived Gmail thread t1/);
  assert.match(client.formatResult('drive_search', [{ id: 'd1', name: 'Budget', mimeType: 'text/plain' }]), /Budget.*id: d1/);
  assert.match(client.formatResult('calendar_update_event', { title: 'Moved', start: 's', end: 'e' }), /Updated calendar event "Moved"/);
  assert.match(client.formatResult('calendar_delete_event', { id: 'e1' }), /Deleted calendar event "e1"/);
  assert.match(client.formatResult('tasks_complete', { id: 'k1', title: 'Done task' }), /Completed Google Task "Done task"/);
}

console.log('workspace tests: passed');
