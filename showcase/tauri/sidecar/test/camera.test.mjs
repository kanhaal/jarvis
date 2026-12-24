// On-demand webcam vision tests: schema, alwaysAsk gating, multimodal response, error/timeout, host.js track cleanup. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { createCamera, createCameraTools } from '../camera.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Tool schema & Live declarations: flat, no string formats, no unions.
{
  const uiMsgs = [];
  const camera = createCamera({ ui: (m) => uiMsgs.push(m), timeoutMs: 200 });
  let allow = false;
  let answer = 'no';
  let asks = 0;
  const [tool] = createCameraTools({
    camera,
    allowActions: () => allow,
    isYes: (x) => x === 'yes',
    ask: async () => { asks++; return answer; },
    userName: 'Alex',
  });

  const schema = resolveToolSchema(tool);
  assert.equal(hasFormat(schema), false, 'camera_snapshot has no string format');
  assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(schema)), 'camera_snapshot has no unions');
  assert.deepEqual(liveDeclarations([tool])[0].functionDeclarations.map((d) => d.name), ['camera_snapshot']);

  // Refuses when allowActions is off.
  await assert.rejects(tool.execute({}), /Allow actions is off/);
  assert.equal(asks, 0);

  // Always asks when allowActions is on.
  allow = true;
  await assert.rejects(tool.execute({}), /Alex said no/);
  assert.equal(asks, 1);

  // Approved capture returns text + image blocks.
  answer = 'yes';
  const p = tool.execute({ note: 'desk check' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(uiMsgs.at(-1).kind, 'camera_snap');
  assert.equal(camera.onResult({ id: uiMsgs.at(-1).id, data: 'aGVsbG8=', mediaType: 'image/jpeg' }), true);
  const res = await p;
  assert.equal(res.content[0].type, 'text');
  assert.match(res.content[0].text, /desk check/);
  assert.deepEqual(res.content[1], { type: 'image', data: 'aGVsbG8=', mediaType: 'image/jpeg' });

  // Unsupported format & explicit error & cancelAll & timeout.
  const badFmt = camera.capture();
  camera.onResult({ id: uiMsgs.at(-1).id, data: 'abc', mediaType: 'image/svg+xml' });
  await assert.rejects(badFmt, /Unsupported webcam image format/);

  const errCap = camera.capture();
  camera.onResult({ id: uiMsgs.at(-1).id, error: 'Permission denied' });
  await assert.rejects(errCap, /Permission denied/);

  const cancelled = camera.capture();
  camera.cancelAll();
  await assert.rejects(cancelled, /cancelled/);

  const hold = setTimeout(() => {}, 300);
  const timedOut = camera.capture();
  await assert.rejects(timedOut, /timed out/);
  clearTimeout(hold);

  // AbortSignal cancels capture and emits camera_cancel.
  const ac = new AbortController();
  const aborted = camera.capture(ac.signal);
  const cancelId = uiMsgs.at(-1).id;
  ac.abort();
  await assert.rejects(aborted, /cancelled/);
  assert.deepEqual(uiMsgs.at(-1), { kind: 'camera_cancel', id: cancelId });
}

// host.js must handle camera_snap and always stop media tracks inside finally.
{
  const hostSrc = fs.readFileSync(new URL('../../../jarvis/host.js', import.meta.url), 'utf8');
  assert.match(hostSrc, /if \(m\.kind === 'camera_snap'\) \{ snapCamera\(m\.id\); return; \}/);
  assert.match(hostSrc, /finally \{\s*if \(stream\) \{\s*for \(const t of stream\.getTracks\(\)\) t\.stop\(\);/);
}

console.log('camera tests: passed');
