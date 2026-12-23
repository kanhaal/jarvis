// Online/offline connectivity detector for automatic local model failover.
import dns from 'node:dns/promises';

const NETWORK_ERR_RE = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|fetch failed|network error|socket hang up|\boffline\b/i;

export function isNetworkError(err) {
  for (let e = err, depth = 0; e != null && depth < 4; e = e.cause, depth++) {
    const text = typeof e === 'object' ? `${e.code ?? ''} ${e.message ?? ''} ${e.name ?? ''}` : String(e);
    if (NETWORK_ERR_RE.test(text)) return true;
  }
  return false;
}

export function defaultProbe({ host = 'generativelanguage.googleapis.com', timeoutMs = 3000 } = {}) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
  });
  const lookup = dns.lookup(host).then(() => true, () => false);
  return Promise.race([lookup, timeout]).finally(() => clearTimeout(timer));
}

export function createConnectivityMonitor({
  probe = defaultProbe,
  intervalMs = 30_000,
  failureThreshold = 2,
  onChange = () => {},
  now = () => Date.now(),
} = {}) {
  let online = true;
  let consecutiveFailures = 0;
  let lastCheckedAt = 0;
  let lastChangedAt = 0;
  let timer = null;

  const setOnline = (next) => {
    if (next === online) return;
    online = next;
    lastChangedAt = now();
    try { onChange({ online, mode: online ? 'online' : 'offline' }); } catch { /* listener errors ignored */ }
  };

  const status = () => ({
    online,
    mode: online ? 'online' : 'offline',
    lastCheckedAt,
    lastChangedAt,
  });

  async function check() {
    let ok = false;
    try { ok = Boolean(await probe()); } catch { ok = false; }
    lastCheckedAt = now();
    if (ok) {
      consecutiveFailures = 0;
      setOnline(true);
    } else {
      consecutiveFailures++;
      if (consecutiveFailures >= failureThreshold) setOnline(false);
    }
    return status();
  }

  function reportError(err) {
    if (!isNetworkError(err)) return false;
    consecutiveFailures = failureThreshold;
    setOnline(false);
    return true;
  }

  function reportSuccess() {
    consecutiveFailures = 0;
    setOnline(true);
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { check().catch(() => {}); }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return { check, reportError, reportSuccess, status, start, stop };
}
