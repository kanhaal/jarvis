// Telegram remote bot tests: schema, fail-closed allowlist, commands, chunking, masked setup, allow_chat confirmation, clean stop. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createTelegramBridge, createTelegramTools } from '../telegram.mjs';

const VALID_TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

const memSecrets = () => {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
};

{
  const secrets = memSecrets();
  const sent = [];
  let allowed = [];
  let enabled = false;
  let stopped = 0;
  const commands = [];

  const bridge = createTelegramBridge({
    secrets,
    allowedChats: () => allowed,
    onStatus: async () => 'Jarvis online',
    onBrief: async () => '2 reminders today',
    onEvents: async () => 'No alerts',
    onStop: async () => { stopped++; },
    onCommand: async (t) => { commands.push(t); return `Reply to: ${t}`; },
    guard: async () => ({ level: 'safe' }),
    fetch: async (url, init) => {
      if (url.endsWith('/getMe')) {
        return { ok: true, json: async () => ({ ok: true, result: { id: 42, username: 'my_jarvis_bot' } }) };
      }
      if (url.endsWith('/sendMessage')) {
        sent.push(JSON.parse(init.body));
        return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
      }
      if (url.endsWith('/getUpdates')) {
        return new Promise((_res, rej) => {
          init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        });
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    },
  });

  let reply = 'yes';
  const prompts = [];
  const [tool] = createTelegramTools({
    bridge,
    getAllowed: () => allowed,
    setAllowed: (ids) => { allowed = ids; },
    setEnabled: (on) => { enabled = on; },
    isYes: (x) => x === 'yes',
    ask: async (opts) => {
      prompts.push(opts);
      return opts.mask ? VALID_TOKEN : reply;
    },
    userName: 'Alex',
  });

  // Schema & Live check.
  const schema = resolveToolSchema(tool);
  assert.equal(hasFormat(schema), false, 'telegram_bot has no string format');
  assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(schema)), 'telegram_bot has no unions');
  assert.deepEqual(liveDeclarations([tool])[0].functionDeclarations.map((d) => d.name), ['telegram_bot']);

  // Configure via masked prompt.
  assert.match(await tool.execute({ action: 'configure' }), /@my_jarvis_bot/);
  assert.equal(prompts[0].mask, true);

  // Fail-closed: empty allowlist blocks everyone.
  const denied1 = await bridge.handleUpdate({ update_id: 1, message: { chat: { id: 999 }, text: 'hi' } });
  assert.equal(denied1.blocked, true);
  assert.match(sent.at(-1).text, /not authorized/);
  assert.equal(commands.length, 0);

  // allow_chat always asks confirmation.
  reply = 'no';
  await assert.rejects(tool.execute({ action: 'allow_chat', chat_id: '555111' }), /Alex said no/);
  assert.deepEqual(allowed, []);
  reply = 'yes';
  assert.match(await tool.execute({ action: 'allow_chat', chat_id: '555111' }), /Allowed Telegram chat ID 555111/);
  assert.deepEqual(allowed, ['555111']);

  // Unknown chat still blocked.
  const denied2 = await bridge.handleUpdate({ update_id: 2, message: { chat: { id: 999 }, text: '/status' } });
  assert.equal(denied2.blocked, true);

  // Authorized commands.
  await bridge.handleUpdate({ update_id: 3, message: { chat: { id: 555111 }, text: '/start' } });
  assert.match(sent.at(-1).text, /connected/);
  await bridge.handleUpdate({ update_id: 4, message: { chat: { id: 555111 }, text: '/status' } });
  assert.equal(sent.at(-1).text, 'Jarvis online');
  await bridge.handleUpdate({ update_id: 5, message: { chat: { id: 555111 }, text: '/brief' } });
  assert.equal(sent.at(-1).text, '2 reminders today');
  await bridge.handleUpdate({ update_id: 6, message: { chat: { id: 555111 }, text: '/events' } });
  assert.equal(sent.at(-1).text, 'No alerts');
  await bridge.handleUpdate({ update_id: 7, message: { chat: { id: 555111 }, text: '/stop' } });
  assert.equal(stopped, 1);
  await bridge.handleUpdate({ update_id: 8, message: { chat: { id: 555111 }, text: 'check weather' } });
  assert.deepEqual(commands, ['check weather']);
  assert.equal(sent.at(-1).text, 'Reply to: check weather');

  // Chunking for long replies (>4000 chars).
  sent.length = 0;
  await bridge.sendMessage(555111, 'a'.repeat(4500));
  assert.equal(sent.length, 2);
  assert.equal(sent[0].text.length, 4000);
  assert.equal(sent[1].text.length, 500);

  // Start & clean abort stop.
  assert.match(await tool.execute({ action: 'start' }), /Started/);
  assert.equal(enabled, true);
  assert.equal(bridge.status().running, true);
  await tool.execute({ action: 'stop' });
  assert.equal(enabled, false);
  assert.equal(bridge.status().running, false);

  // Remove chat & disconnect.
  await tool.execute({ action: 'remove_chat', chat_id: '555111' });
  assert.deepEqual(allowed, []);
  reply = 'Disconnect';
  assert.match(await tool.execute({ action: 'disconnect' }), /Disconnected/);
  assert.equal(bridge.status().configured, false);
}

// /stop executes immediately via pollOnce even while an earlier non-control command is still running.
{
  const secrets = memSecrets();
  await secrets.set('telegram-bot-token', VALID_TOKEN);
  let releaseCmd;
  let stopCount = 0;
  let pollStep = 0;
  const sent = [];
  const bridge = createTelegramBridge({
    secrets,
    allowedChats: () => ['555111'],
    pollTimeoutSec: 0,
    retryDelayMs: 5,
    onStop: async () => { stopCount++; releaseCmd?.(); },
    onCommand: async () => new Promise((res) => { releaseCmd = () => res('done'); }),
    guard: async () => ({ level: 'safe' }),
    fetch: async (url, init) => {
      if (url.endsWith('/getMe')) return { ok: true, json: async () => ({ ok: true, result: { id: 1, username: 'tbot' } }) };
      if (url.endsWith('/sendMessage')) { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) }; }
      if (url.endsWith('/getUpdates')) {
        pollStep++;
        if (pollStep === 1) return { ok: true, json: async () => ({ ok: true, result: [{ update_id: 1, message: { chat: { id: 555111 }, text: 'slow task' } }] }) };
        if (pollStep === 2) return { ok: true, json: async () => ({ ok: true, result: [{ update_id: 2, message: { chat: { id: 555111 }, text: '/stop' } }] }) };
        return new Promise((_res, rej) => {
          init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        });
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    },
  });
  await bridge.init();
  bridge.start();
  await new Promise((r) => setTimeout(r, 150));
  bridge.stop();
  assert.equal(stopCount, 1, '/stop fired while slow task was pending');
  assert.ok(sent.some((m) => /Stop signal sent/.test(m.text)));
}

console.log('telegram tests: passed');
