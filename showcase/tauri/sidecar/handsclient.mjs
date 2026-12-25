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
  let nextId = 1;
  let activeOnLine = null;
  let stderrBuf = '';
  let everResponded = false;
  const pending = new Map();

  function failAll(reason) {
    const err = new Error(reason);
    for (const [id, p] of pending) {
      pending.delete(id);
      clearTimeout(p.timer);
      p.cleanup();
      p.resolve({ err, stdout: '', stderr: stderrBuf });
    }
    activeOnLine = null;
  }

  function teardown() {
    if (rl) { try { rl.close(); } catch {} rl = null; }
    if (child) {
      const c = child;
      child = null;
      try { c.stdin?.end(); } catch {}
      try { c.kill(); } catch {}
    }
  }

  function ensureDaemon() {
    if (disabled) return null;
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
      if ((id === 0 || (id == null && msg?.ok === false)) && !everResponded) {
        // Likely an older binary that doesn't know --daemon.
        disabled = true;
        teardown();
        failAll('daemon unsupported');
        return;
      }
      const entry = pending.get(id);
      if (!entry) return;
      everResponded = true;
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.cleanup();
      if (pending.size === 0) activeOnLine = null;
      entry.resolve({ err: null, stdout: JSON.stringify(msg.result ?? {}), stderr: '' });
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
        if (!everResponded) disabled = true;
        teardown();
        failAll('daemon error');
      }
    });
    c.on('close', (code) => {
      if (child === c) {
        if (!everResponded && code !== 0) disabled = true;
        child = null;
        if (rl) { try { rl.close(); } catch {} rl = null; }
        failAll(`daemon exited (${code ?? '?'})`);
      }
    });
    return c;
  }

  function callDaemon(args, { timeout = 120_000, onLine, signal } = {}) {
    const c = ensureDaemon();
    if (!c) return null;
    if (signal?.aborted) {
      return Promise.resolve({ err: Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }), stdout: '', stderr: '' });
    }
    const id = nextId++;
    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      const onAbort = () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        clearTimeout(timer);
        // Kill active daemon so an in-flight blocking UI action stops immediately.
        teardown();
        failAll('aborted');
        done({ err: Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }), stdout: '', stderr: '' });
      };
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        cleanup();
        teardown();
        failAll('timed out');
        done({ err: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), stdout: '', stderr: stderrBuf });
      }, timeout);
      if (onLine) activeOnLine = onLine;
      signal?.addEventListener('abort', onAbort, { once: true });
      pending.set(id, { resolve: done, timer, cleanup });
      try {
        c.stdin.write(`${JSON.stringify({ id, cmd: args[0], args: args.slice(1) })}\n`);
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        cleanup();
        teardown();
        done({ err: e, stdout: '', stderr: stderrBuf });
      }
    });
  }

  async function call(args, opts = {}) {
    if (!disabled) {
      const res = await callDaemon(args, opts);
      if (res && !res.err) return res;
      if (opts?.signal?.aborted) return res;
      // Older binaries print {"ok":false,"error":"unknown command --daemon"} and exit.
      if (!everResponded && (disabled || /daemon unsupported|unknown command/i.test(res?.stdout || res?.err?.message || ''))) {
        disabled = true;
        return runOneShot(args, opts);
      }
      if (res && /daemon exited|daemon error/i.test(res.err?.message || '') && !everResponded) {
        disabled = true;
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
    if (disabled || (child && !child.killed && child.exitCode == null)) return false;
    try {
      return !!ensureDaemon();
    } catch {
      return false;
    }
  }

  return {
    call,
    callJson,
    warm,
    get usingDaemon() { return !disabled && !!child; },
    dispose() {
      teardown();
      failAll('disposed');
    },
  };
}
