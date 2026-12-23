// WhatsApp tool tests: schema, wa.me draft URLs, contact resolution, ambiguity guard, Cloud API send, alwaysAsk. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createContacts } from '../contacts.mjs';
import { buildDraftUrl, createWhatsappClient, createWhatsappTools } from '../whatsapp.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

const memSecrets = () => {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
};

// buildDraftUrl.
assert.equal(buildDraftUrl('+973 3912-3456', 'Hello world!'), 'https://wa.me/97339123456?text=Hello%20world!');
assert.throws(() => buildDraftUrl('bad', 'hi'), /valid phone/);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wa-'));
try {
  const contacts = createContacts({ dir: tmp });
  await contacts.add({ name: 'Sam Carter', aliases: ['Sam'], whatsapp: '+1 555 010 9988' });
  await contacts.add({ name: 'Lee One', phone: '+15550001111' });
  await contacts.add({ name: 'Lee Two', phone: '+15550002222' });

  const secrets = memSecrets();
  const opened = [];
  const fetched = [];
  const client = createWhatsappClient({
    secrets,
    openTarget: async (u) => opened.push(u),
    guard: async () => ({ level: 'safe' }),
    fetch: async (url, init) => {
      fetched.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization });
      return { ok: true, text: async () => JSON.stringify({ messages: [{ id: 'wamid.123' }] }) };
    },
  });

  let allow = false;
  let skip = false;
  let reply = 'yes';
  const prompts = [];
  const [tool] = createWhatsappTools({
    client,
    contacts,
    allowActions: () => allow,
    skipAllow: () => skip,
    isYes: (x) => x === 'yes',
    ask: async (opts) => {
      prompts.push(opts);
      if (opts.mask) return opts.placeholder.includes('EAAG') ? 'EAAGtesttoken123' : '1234567890123';
      return reply;
    },
    userName: 'Alex',
  });

  // Schema & Live check.
  const schema = resolveToolSchema(tool);
  assert.equal(hasFormat(schema), false, 'send_whatsapp has no string format');
  assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(schema)), 'send_whatsapp has no unions');
  assert.deepEqual(liveDeclarations([tool])[0].functionDeclarations.map((d) => d.name), ['send_whatsapp']);

  // Ambiguous contact does not draft or send.
  assert.match(await tool.execute({ action: 'draft', to: 'Lee', message: 'Hi' }), /Multiple contacts matched/);
  assert.equal(opened.length, 0);

  // Draft blocked when allowActions is off; allowed when on.
  await assert.rejects(tool.execute({ action: 'draft', to: 'Sam', message: 'See you at 5' }), /Allow actions is off/);
  allow = true;
  assert.match(await tool.execute({ action: 'draft', to: 'Sam', message: 'See you at 5' }), /Opened WhatsApp draft for Sam Carter/);
  assert.equal(opened[0], 'https://wa.me/15550109988?text=See%20you%20at%205');

  // Direct send requires Cloud API config first.
  await assert.rejects(tool.execute({ action: 'send', to: 'Sam', message: 'Hi' }), /not configured yet/);
  assert.match(await tool.execute({ action: 'configure_cloud' }), /configured/);
  assert.equal(client.cloudConfigured(), true);

  // Direct send ALWAYS asks even with skipAllow: true.
  skip = true;
  const before = prompts.length;
  reply = 'no';
  await assert.rejects(tool.execute({ action: 'send', to: 'Sam', message: 'Confirm order' }), /Alex said no/);
  assert.equal(prompts.length, before + 1, 'send ALWAYS asks even when skipAllow is on');
  reply = 'yes';
  assert.match(await tool.execute({ action: 'send', to: 'Sam', message: 'Confirm order' }), /wamid\.123/);
  assert.equal(fetched[0].url, 'https://graph.facebook.com/v21.0/1234567890123/messages');
  assert.equal(fetched[0].auth, 'Bearer EAAGtesttoken123');
  assert.equal(fetched[0].body.to, '15550109988');

  // Draft skips confirmation when skipAllow is on.
  const beforeDraft = prompts.length;
  await tool.execute({ action: 'draft', to: 'Sam', message: 'Quick note' });
  assert.equal(prompts.length, beforeDraft, 'skipAllow skips draft confirmation');

  // Disconnect clears secrets.
  reply = 'Disconnect';
  assert.match(await tool.execute({ action: 'disconnect_cloud' }), /Removed/);
  assert.equal(client.cloudConfigured(), false);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('whatsapp tests: passed');
