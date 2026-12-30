// Persistent JSON-lines client for jarvis-hands --daemon (falls back cleanly to one-shot calls when unsupported).
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function createHandsClient({
  bin,
  runOneShot,
  spawnFn = spawn,
  daemonEnabled = process.platform === 'win32',
} = {}) {
  let child = null;
  let rl = null;
  let disabled = !daemonEnabled || !bin || bin.endsWith('.mjs');
  let disposed = false;
  let nextId = 1;
  let active = null;
  let activeOnLine = null;
  let stderrBuf = '';
  let everResponded = false;
  let daemonSupported = false;
  let restartTimer = null;
  const queue = [];
  const PRIO = { high: 0, normal: 1, low: 2 };

  const abortErr = () => Object.assign(new Error('aborted'), { code: 'ABORT_ERR' });
  const clearRestart = () => { if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; } };

  function failQueue(reason) {
    const err = new Error(reason);
    while (queue.length) {
      const item = queue.shift();
      item.cleanup();
      item.resolve({ err, stdout: '', stderr: stderrBuf });
    }
  }

  function failActive(reason) {
    if (!active) return;
    const entry = active;
    active = null;
    activeOnLine = null;
    clearTimeout(entry.timer);
    entry.cleanup();
    entry.resolve({ err: new Error(reason), stdout: '', stderr: stderrBuf });
  }

  function failAll(reason, includeQueue = true) {
    failActive(reason);
    if (includeQueue) failQueue(reason);
  }

  function schedulePump() {
    if (disposed || disabled || active || !queue.length || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      pump();
    }, 0);
    restartTimer.unref?.();
  }

  function teardown() {
    clearRestart();
    if (rl) { try { rl.close(); } catch {} rl = null; }
    if (child) {
      const c = child;
      child = null;
      try { c.stdin?.end(); } catch {}
      try { c.kill(); } catch {}
    }
  }

  function ensureDaemon() {
    if (disabled || disposed) return null;
    if (child && !child.killed && child.exitCode == null) return child;
    stderrBuf = '';
    everResponded = false;
    let c;
    try {
      c = spawnFn(bin, ['--daemon'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch {
      disabled = true;
      return null;
    }
    child = c;
    rl = createInterface({ input: c.stdout });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const id = msg?.id;
      if ((id === 0 || (id == null && msg?.ok === false)) && !everResponded && !daemonSupported) {
        // Likely an older binary that doesn't know --daemon.
        disabled = true;
        teardown();
        failAll('daemon unsupported', true);
        return;
      }
      if (!active || active.id !== id) return;
      everResponded = true;
      daemonSupported = true;
      const entry = active;
      active = null;
      activeOnLine = null;
      clearTimeout(entry.timer);
      entry.cleanup();
      entry.resolve({ err: null, stdout: JSON.stringify(msg.result ?? {}), stderr: '' });
      pump();
    });
    let errLineBuf = '';
    c.stderr?.on('data', (chunk) => {
      const text = String(chunk);
      stderrBuf = (stderrBuf + text).slice(-4096);
      errLineBuf += text;
      for (let k; (k = errLineBuf.indexOf('\n')) >= 0; errLineBuf = errLineBuf.slice(k + 1)) {
        const l = errLineBuf.slice(0, k);
        if (l[0] === '@' && activeOnLine) {
          try { activeOnLine(l); } catch {}
        }
      }
    });
    c.on('error', () => {
      if (child === c) {
        const canRetry = everResponded || daemonSupported;
        if (!canRetry) disabled = true;
        teardown();
        failAll('daemon error', !canRetry || disposed || disabled);
        if (canRetry && !disposed && !disabled && queue.length) schedulePump();
      }
    });
    c.on('close', (code) => {
      if (child === c) {
        const canRetry = everResponded || daemonSupported;
        if (!canRetry && code !== 0) disabled = true;
        child = null;
        if (rl) { try { rl.close(); } catch {} rl = null; }
        failAll(`daemon exited (${code ?? '?'})`, !canRetry || disposed || disabled);
        if (canRetry && !disposed && !disabled && queue.length) schedulePump();
      }
    });
    return c;
  }

  function pump() {
    if (active || disabled || disposed || !queue.length) return;
    const c = ensureDaemon();
    if (!c) {
      failQueue('daemon unsupported');
      return;
    }
    const item = queue.shift();
    item.cleanup();
    if (item.opts?.signal?.aborted) {
      item.resolve({ err: abortErr(), stdout: '', stderr: '' });
      pump();
      return;
    }
    const id = nextId++;
    const timeout = item.opts?.timeout ?? 120_000;
    const onLine = item.opts?.onLine ?? null;
    const signal = item.opts?.signal;
    const onAbort = () => {
      if (active?.id !== id) return;
      const wasReady = everResponded;
      const entry = active;
      active = null;
      activeOnLine = null;
      clearTimeout(entry.timer);
      entry.cleanup();
      // Kill active daemon so an in-flight blocking UI action stops immediately.
      teardown();
      entry.resolve({ err: abortErr(), stdout: '', stderr: '' });
      if (wasReady && !disposed && !disabled && queue.length) schedulePump();
      else if (!wasReady || disposed || disabled) failQueue('aborted');
    };
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const timer = setTimeout(() => {
      if (active?.id !== id) return;
      const wasReady = everResponded;
      const entry = active;
      active = null;
      activeOnLine = null;
      entry.cleanup();
      teardown();
      entry.resolve({ err: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), stdout: '', stderr: stderrBuf });
      if (wasReady && !disposed && !disabled && queue.length) schedulePump();
      else if (!wasReady || disposed || disabled) failQueue('timed out');
    }, timeout);
    timer.unref?.();
    activeOnLine = onLine;
    active = { id, timer, cleanup, resolve: item.resolve };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      c.stdin.write(`${JSON.stringify({ id, cmd: item.args[0], args: item.args.slice(1) })}\n`);
    } catch (e) {
      if (active?.id === id) {
        active = null;
        activeOnLine = null;
        clearTimeout(timer);
        cleanup();
      }
      const wasReady = everResponded;
      teardown();
      item.resolve({ err: e, stdout: '', stderr: stderrBuf });
      if (wasReady && !disposed && !disabled && queue.length) schedulePump();
      else if (!wasReady || disposed || disabled) failQueue(e?.message || 'daemon write failed');
    }
  }

  function callDaemon(args, opts = {}) {
    if (opts?.signal?.aborted) {
      return Promise.resolve({ err: abortErr(), stdout: '', stderr: '' });
    }
    if (disabled || disposed) return null;
    const priority = PRIO[opts.priority] ?? PRIO.normal;
    const coalesceKey = opts.coalesceKey || null;
    if (coalesceKey) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].coalesceKey === coalesceKey) {
          const [old] = queue.splice(i, 1);
          old.cleanup();
          old.resolve({ err: null, stdout: '{"ok":true,"skipped":"coalesced"}', stderr: '' });
        }
      }
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      const item = { args, opts, priority, coalesceKey, resolve: done, cleanup: () => {} };
      if (opts?.signal) {
        const onQueuedAbort = () => {
          const idx = queue.indexOf(item);
          if (idx < 0) return;
          queue.splice(idx, 1);
          item.cleanup();
          item.resolve({ err: abortErr(), stdout: '', stderr: '' });
        };
        item.cleanup = () => opts.signal.removeEventListener('abort', onQueuedAbort);
        opts.signal.addEventListener('abort', onQueuedAbort, { once: true });
      }
      let insertAt = queue.length;
      while (insertAt > 0 && queue[insertAt - 1].priority > priority) insertAt--;
      queue.splice(insertAt, 0, item);
      pump();
    });
  }

  async function call(args, opts = {}) {
    if (!disabled && !disposed) {
      const res = await callDaemon(args, opts);
      if (res && !res.err) return res;
      if (opts?.signal?.aborted) return res;
      // Older binaries print {"ok":false,"error":"unknown command --daemon"} and exit.
      if (!everResponded && !daemonSupported && (disabled || /daemon unsupported|unknown command/i.test(res?.stdout || res?.err?.message || ''))) {
        disabled = true;
        failQueue('daemon unsupported');
        return runOneShot(args, opts);
      }
      if (res && /daemon exited|daemon error/i.test(res.err?.message || '') && !everResponded && !daemonSupported) {
        disabled = true;
        failQueue('daemon unsupported');
        return runOneShot(args, opts);
      }
      if (res) return res;
    }
    return runOneShot(args, opts);
  }

  async function callJson(args, opts = {}) {
    const r = await call(args, opts);
    if (r?.err) throw r.err;
    try { return JSON.parse(String(r.stdout ?? '').trim().split('\n').pop() || '{}'); }
    catch { throw new Error(`hands helper returned invalid JSON: ${String(r?.stderr ?? '').slice(0, 120)}`); }
  }

  function warm() {
    if (disabled || disposed) return false;
    const hadChild = !!child && !child.killed && child.exitCode == null;
    if (hadChild && everResponded) return false;
    try {
      const c = ensureDaemon();
      if (!c) return false;
      if (!everResponded && !active && !queue.length) {
        call(['ping'], { timeout: 5000, priority: 'low' }).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  return {
    call,
    callJson,
    warm,
    get usingDaemon() { return !disabled && !disposed && !!child; },
    dispose() {
      disposed = true;
      teardown();
      failAll('disposed', true);
    },
  };
}
