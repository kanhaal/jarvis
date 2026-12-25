// Persistent JSON-lines hands daemon client tests (handsclient.mjs). Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHandsClient } from '../handsclient.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-handsclient-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// Helper to spawn a fake node daemon script cleanly via a custom spawnFn.
const writeFake = (name, body) => {
  const f = path.join(TMP, name);
  fs.writeFileSync(f, body);
  return f;
};

{ // Multiplexes requests over a single daemon process and forwards '@' progress lines.
  const script = writeFake('daemon.mjs', `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const m = JSON.parse(line);
      if (m.cmd === 'act') process.stderr.write('@{"ev":"step","bounds":[1,2,3,4]}\\n');
      const delay = m.cmd === 'slow' ? 60 : 5;
      setTimeout(() => process.stdout.write(JSON.stringify({ id: m.id, result: { ok: true, cmd: m.cmd, args: m.args, pid: process.pid } }) + '\\n'), delay);
    });
  `);
  let spawns = 0;
  const client = createHandsClient({
    bin: 'fake-jarvis-hands',
    daemonEnabled: true,
    spawnFn: (_bin, args, opts) => {
      assert.deepEqual(args, ['--daemon']);
      spawns++;
      return spawn(process.execPath, [script], opts);
    },
    runOneShot: async () => { throw new Error('should not fall back'); },
  });
  const progress = [];
  const [r1, r2] = await Promise.all([
    client.callJson(['slow', 'a']),
    client.callJson(['act', 'b'], { onLine: (l) => progress.push(l) }),
  ]);
  assert.equal(spawns, 1, 'single daemon handles multiple calls');
  assert.equal(r1.cmd, 'slow');
  assert.equal(r2.cmd, 'act');
  assert.equal(r1.pid, r2.pid);
  assert.deepEqual(progress, ['@{"ev":"step","bounds":[1,2,3,4]}']);
  assert.equal(client.usingDaemon, true);
  client.dispose();
}

{ // Older binary that replies id:0 unknown command falls back permanently to runOneShot.
  const script = writeFake('old.mjs', `
    process.stdout.write(JSON.stringify({ id: 0, result: { ok: false, error: 'unknown command --daemon' } }) + '\\n');
    process.exit(0);
  `);
  let oneShots = 0;
  const client = createHandsClient({
    bin: 'old-hands',
    daemonEnabled: true,
    spawnFn: (_b, _a, opts) => spawn(process.execPath, [script], opts),
    runOneShot: async (args) => { oneShots++; return { err: null, stdout: JSON.stringify({ ok: true, fallback: args[0] }), stderr: '' }; },
  });
  const r1 = await client.callJson(['windows']);
  const r2 = await client.callJson(['front']);
  assert.equal(r1.fallback, 'windows');
  assert.equal(r2.fallback, 'front');
  assert.equal(oneShots, 2);
  client.dispose();
}

{ // Timeout kills the hung daemon and returns ETIMEDOUT; next call restarts cleanly.
  let run = 0;
  const script = writeFake('hang.mjs', `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const m = JSON.parse(line);
      if (m.cmd === 'hang') return;
      process.stdout.write(JSON.stringify({ id: m.id, result: { ok: true, pid: process.pid } }) + '\\n');
    });
  `);
  const client = createHandsClient({
    bin: 'hang-hands',
    daemonEnabled: true,
    spawnFn: (_b, _a, opts) => { run++; return spawn(process.execPath, [script], opts); },
    runOneShot: async () => ({ err: null, stdout: '{}', stderr: '' }),
  });
  const ok1 = await client.callJson(['ping']);
  assert.equal(ok1.ok, true);
  const timed = await client.call(['hang'], { timeout: 40 });
  assert.equal(timed.err?.code, 'ETIMEDOUT');
  const ok2 = await client.callJson(['ping']);
  assert.equal(ok2.ok, true);
  assert.equal(run, 2, 'restarted daemon after timeout');
  client.dispose();
}

{ // AbortSignal immediately aborts in-flight call.
  const script = writeFake('abort.mjs', `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    rl.on('line', () => {});
  `);
  const client = createHandsClient({
    bin: 'abort-hands',
    daemonEnabled: true,
    spawnFn: (_b, _a, opts) => spawn(process.execPath, [script], opts),
    runOneShot: async () => ({ err: null, stdout: '{}', stderr: '' }),
  });
  const ac = new AbortController();
  const p = client.call(['stuck'], { signal: ac.signal });
  setTimeout(() => ac.abort(), 20);
  const r = await p;
  assert.equal(r.err?.code, 'ABORT_ERR');
  client.dispose();
}

console.log('handsclient tests: passed');
