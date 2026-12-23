// Connectivity detector tests: error classification, debounce threshold, instant error trip, transition callbacks. Run: npm test
import assert from 'node:assert/strict';
import { createConnectivityMonitor, isNetworkError } from '../connectivity.mjs';

// isNetworkError: direct, nested cause, and non-network errors.
assert.equal(isNetworkError(new Error('fetch failed')), true);
assert.equal(isNetworkError(Object.assign(new Error('boom'), { code: 'ENOTFOUND' })), true);
assert.equal(isNetworkError(new Error('wrapper', { cause: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) })), true);
assert.equal(isNetworkError(new Error('ECONNRESET')), true);
assert.equal(isNetworkError(new Error('Invalid API key (401)')), false);
assert.equal(isNetworkError(new Error('Quota exceeded (429)')), false);

// Debounced probe failures and instant network-error failover.
{
  let up = false;
  const changes = [];
  const c = createConnectivityMonitor({
    probe: async () => up,
    failureThreshold: 2,
    onChange: (ev) => changes.push(ev),
  });
  assert.equal(c.status().online, true);
  assert.equal((await c.check()).online, true, 'single failure does not flip offline');
  assert.equal(changes.length, 0);
  assert.equal((await c.check()).online, false, 'second consecutive failure flips offline');
  assert.deepEqual(changes, [{ online: false, mode: 'offline' }]);
  assert.equal((await c.check()).online, false, 'no duplicate offline event');
  assert.equal(changes.length, 1);

  up = true;
  assert.equal((await c.check()).online, true, 'single success restores online');
  assert.deepEqual(changes, [{ online: false, mode: 'offline' }, { online: true, mode: 'online' }]);

  // Non-network error ignored; network error trips offline immediately.
  assert.equal(c.reportError(new Error('401 Unauthorized')), false);
  assert.equal(c.status().online, true);
  assert.equal(c.reportError(Object.assign(new Error('dns fail'), { code: 'EAI_AGAIN' })), true);
  assert.equal(c.status().online, false);
  c.reportSuccess();
  assert.equal(c.status().online, true);
}

console.log('connectivity tests: passed');
