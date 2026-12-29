// A background agent's long run: once its messages outgrow the budget, old tool results shrink, while the brief
// (the first two messages) and the latest 12 stay whole. trimRun is pure; importing agentrun.mjs starts its idle
// heartbeat (no IPC channel here, so nothing is sent), so this file exits itself at the end. Run: npm test
import assert from 'node:assert/strict';
import { trimRun } from '../agentrun.mjs';

const big = 'x'.repeat(2000);
const toolMsg = (text) => ({ role: 'tool', content: [{ id: 't', content: text }] });
const msgs = [
  { role: 'user', content: 'brief' },
  toolMsg(big), // index 1: part of the brief, kept whole
  ...Array.from({ length: 6 }, () => toolMsg(big)), // old results: trimmed
  { role: 'assistant', content: big }, // not a tool result: kept whole
  ...Array.from({ length: 12 }, () => toolMsg(big)), // latest 12: kept whole
];

// Under budget: the same array back, untouched.
assert.equal(trimRun(msgs, 1e9), msgs, 'under budget the run is returned as is');

const out = trimRun(msgs, 10_000);
assert.equal(out.length, msgs.length, 'trimming drops no message');
assert.equal(out[1].content[0].content, big, 'the brief tool result stays whole');
for (let i = 2; i < 8; i++) {
  const c = out[i].content[0].content;
  assert.ok(c.startsWith('x'.repeat(300)) && c.includes('trimmed to save space') && c.length < 400, `old result ${i} shrank`);
}
assert.equal(out[8].content, big, 'an assistant message is never trimmed');
for (let i = msgs.length - 12; i < msgs.length; i++) assert.equal(out[i].content[0].content, big, `latest result ${i} stays whole`);
assert.equal(msgs[2].content[0].content, big, 'the original run is not mutated');

// Images count toward the budget (about 6,000 each): brief/recent images fit 20k untouched,
// while old images outside the last 4 messages collapse promptly even under budget.
const img = { role: 'tool', content: [{ id: 'i', content: [{ type: 'image' }, { type: 'text', text: 'ok' }] }] };
const recentImg = [{ role: 'user', content: 'b' }, img, ...Array.from({ length: 12 }, () => ({ role: 'user', content: 'u' })), img, img];
assert.equal(trimRun(recentImg, 20_000), recentImg, 'brief and recent images fit 20k untouched');
const withImg = [{ role: 'user', content: 'b' }, img, img, img, ...Array.from({ length: 12 }, () => ({ role: 'user', content: 'u' }))];
const t = trimRun(withImg, 20_000);
assert.equal(t[1].content[0].content[0].type, 'image', 'the brief image stays whole');
assert.deepEqual(t[2].content[0].content, [{ type: 'text', text: '[earlier screenshot omitted]' }, { type: 'text', text: 'ok' }], 'an old image result collapses to placeholder plus its text');
assert.deepEqual(t[3].content[0].content, [{ type: 'text', text: '[earlier screenshot omitted]' }, { type: 'text', text: 'ok' }], 'older image results collapse too');
assert.equal(withImg[2].content[0].content[0].type, 'image', 'the original image run is not mutated');

console.log('regress-trim: ok');
process.exit(0);
