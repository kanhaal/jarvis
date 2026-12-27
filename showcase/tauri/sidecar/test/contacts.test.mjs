// Contacts manager tests: schema, fuzzy/alias matching, typo tolerance, ambiguity detection, persistence, validation. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createContacts, createContactsTools, similarity } from '../contacts.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Similarity sanity checks.
assert.equal(similarity('Alice', 'alice'), 1);
assert.ok(similarity('Alcie', 'Alice') >= 0.6, 'typo tolerance');
assert.ok(similarity('Bob', 'Bob Smith') >= 0.85, 'prefix/word boost');
assert.ok(similarity('Zebra', 'Apple') < 0.3);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-contacts-'));
try {
  const contacts = createContacts({ dir: tmp });
  const [tool] = createContactsTools({ contacts });

  // Schema & Live declarations: flat, no string formats, no unions.
  const schema = resolveToolSchema(tool);
  assert.equal(hasFormat(schema), false, 'contacts has no string format');
  assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(schema)), 'contacts has no unions');
  assert.deepEqual(liveDeclarations([tool])[0].functionDeclarations.map((d) => d.name), ['contacts']);

  // Add, phone normalization, alias matching, typo tolerance.
  await tool.execute({
    action: 'add',
    name: 'Sarah Johnson',
    aliases: ['SJ', 'Mom'],
    phone: '+973 3912-3456',
    whatsapp: '+973 (3912) 3456',
    email: 'sarah@example.com',
  });
  await tool.execute({ action: 'add', name: 'Alex Morgan', phone: '+447700900111' });
  await tool.execute({ action: 'add', name: 'Alex Miller', phone: '+447700900222' });

  // Invalid phone rejected.
  await assert.rejects(contacts.add({ name: 'Bad', phone: 'abc' }), /Invalid phone number/);

  // Exact alias and normalized phone lookup.
  assert.equal(contacts.resolve('mom').contact.name, 'Sarah Johnson');
  assert.equal(contacts.resolve('+97339123456').contact.name, 'Sarah Johnson');
  // Typo tolerance.
  assert.equal(contacts.resolve('Sara Jonson').contact.name, 'Sarah Johnson');
  // Ambiguity detection.
  const amb = contacts.resolve('Alex');
  assert.equal(amb.status, 'ambiguous');
  assert.equal(amb.matches.length, 2);
  assert.match(await tool.execute({ action: 'find', query: 'Alex' }), /Multiple contacts matched/);

  // Update, reload persistence, remove.
  await tool.execute({ action: 'update', query: 'Sarah Johnson', notes: 'Prefers text' });
  const reloaded = createContacts({ dir: tmp });
  assert.equal(reloaded.resolve('SJ').contact.notes, 'Prefers text');
  assert.equal(reloaded.resolve('SJ').contact.phone, '+97339123456');

  assert.match(await tool.execute({ action: 'remove', query: 'Alex Miller' }), /Removed contact "Alex Miller"/);
  assert.equal(contacts.resolve('Alex').contact.name, 'Alex Morgan');

  // Discord and preferred_app fields persist and update cleanly.
  await tool.execute({ action: 'add', name: 'Maya Chen', discord: 'maya#1234', preferred_app: 'Discord' });
  await tool.execute({ action: 'update', query: 'Maya Chen', preferred_app: 'WhatsApp' });
  const reloaded2 = createContacts({ dir: tmp });
  const maya = reloaded2.resolve('Maya Chen').contact;
  assert.equal(maya.discord, 'maya#1234');
  assert.equal(maya.preferred_app, 'WhatsApp');
  assert.match(await tool.execute({ action: 'find', query: 'Maya Chen' }), /discord: maya#1234 \| preferred: WhatsApp/);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('contacts tests: passed');
