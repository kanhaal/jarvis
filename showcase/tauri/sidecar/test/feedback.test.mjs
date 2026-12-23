// Feedback learning loop tests: classification, false-positive guards, persistence, threshold offsets, summaries. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyFeedback, createFeedbackLoop } from '../feedback.mjs';

// classifyFeedback: brief praise/pushback only; reject long sentences and questions.
assert.deepEqual(classifyFeedback('thanks!'), { signal: 'positive', score: 1.0 });
assert.deepEqual(classifyFeedback('Great job Jarvis.'), { signal: 'positive', score: 1.0 });
assert.deepEqual(classifyFeedback('perfect'), { signal: 'positive', score: 1.0 });
assert.deepEqual(classifyFeedback('too noisy'), { signal: 'negative', score: -1.0 });
assert.deepEqual(classifyFeedback('stop interrupting me'), { signal: 'negative', score: -1.0 });
assert.deepEqual(classifyFeedback('wrong'), { signal: 'negative', score: -1.0 });
assert.equal(classifyFeedback('thanks?'), null, 'questions ignored');
assert.equal(classifyFeedback('yes, and can you also open VS Code and check my email for the latest invoice from Alice?'), null, 'long follow-up ignored');
assert.equal(classifyFeedback('open the weather report'), null);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fb-'));
try {
  let t = 1_000_000;
  const fb = createFeedbackLoop({ dir: tmp, now: () => t, windowMs: 60_000 });
  assert.equal(fb.preferenceSummary(), '');
  assert.equal(fb.thresholdOffsetFor('email'), 0);

  // Outside window: ignored.
  assert.equal(await fb.observeUserMessage('wrong', { target: 'email', category: 'alert', at: t - 120_000 }), null);
  assert.equal(fb.statsFor('email').count, 0);

  // Inside window: two negatives → offset +2; four negatives → offset +3.
  await fb.observeUserMessage('too noisy', { target: 'email', category: 'alert', at: t - 5000 });
  await fb.observeUserMessage('stop alerting', { target: 'email', category: 'alert', at: t - 2000 });
  assert.equal(fb.thresholdOffsetFor('email'), 2);
  await fb.record({ target: 'email', category: 'alert', signal: 'negative', score: -1 });
  await fb.record({ target: 'email', category: 'alert', signal: 'negative', score: -1 });
  assert.equal(fb.thresholdOffsetFor('email'), 3);

  await fb.record({ target: 'system_control', category: 'tool', signal: 'positive', score: 1 });
  await fb.record({ target: 'system_control', category: 'tool', signal: 'positive', score: 1 });
  const summary = fb.preferenceSummary();
  assert.match(summary, /Prefer less of: email alerts/);
  assert.match(summary, /Positive feedback on: system_control/);

  // Persistence reload.
  const reloaded = createFeedbackLoop({ dir: tmp, now: () => t });
  assert.equal(reloaded.thresholdOffsetFor('email'), 3);
  assert.equal(reloaded.statsFor('system_control').positive, 2);

  await reloaded.reset('email');
  assert.equal(reloaded.thresholdOffsetFor('email'), 0);
  assert.equal(reloaded.statsFor('system_control').positive, 2);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('feedback tests: passed');
