// Outgoing n8n/webhook triggers and an optional localhost-only incoming webhook server (127.0.0.1)
// secured with a constant-time verified secret token stored in the OS secret store.
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { ASK, BLOCK, WEBHOOK_NAME, WEBHOOK_TOKEN_SECRET, checkFetch, checkWebhookTrigger, checkWebhookUrl } from './safety.mjs';
import { readJson, writeJson } from './store.mjs';

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i;
const MAX_BODY_BYTES = 64 * 1024;

/** Constant-time token comparison using SHA-256 digests so lengths never leak. */
export function verifyWebhookToken(provided, expected) {
  const a = String(provided ?? '');
  const b = String(expected ?? '');
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const keyOf = (name) => String(name ?? '').trim().toLowerCase();

export function createWebhooks({
  dir,
  fetch: doFetch = (...a) => fetch(...a),
  guard = checkFetch,
  timeoutMs = 15_000,
} = {}) {
  const file = path.join(dir, 'webhooks.json');

  const loadAll = () => {
    const raw = readJson(file);
    return raw && typeof raw === 'object' && raw.webhooks && typeof raw.webhooks === 'object' ? raw.webhooks : {};
  };

  const saveAll = (webhooks) => writeJson(file, { webhooks });

  const list = () => Object.values(loadAll()).filter((w) => w && w.name);

  const get = (name) => {
    const k = keyOf(name);
    const all = loadAll();
    return Object.hasOwn(all, k) ? all[k] : null;
  };

  async function save({ name, url, description = '' }) {
    const cleanName = String(name ?? '').trim();
    const cleanUrl = String(url ?? '').trim();
    if (!WEBHOOK_NAME.test(cleanName)) {
      throw new Error('Blocked for safety: Webhook name must be 1 to 32 letters, digits, dashes or underscores.');
    }
    const uv = checkWebhookUrl(cleanUrl);
    if (uv.level === BLOCK) throw new Error(`Blocked for safety: ${uv.reason}`);
    const entry = { name: cleanName, url: cleanUrl, description: String(description ?? '').trim().slice(0, 200) };
    const all = loadAll();
    all[keyOf(cleanName)] = entry;
    await saveAll(all);
    return entry;
  }

  async function remove(name) {
    const k = keyOf(name);
    const all = loadAll();
    if (!Object.hasOwn(all, k)) throw new Error(`No webhook named "${name}".`);
    const removed = all[k];
    delete all[k];
    await saveAll(all);
    return removed;
  }

  async function validateTarget(targetUrl) {
    const uv = checkWebhookUrl(targetUrl);
    if (uv.level === BLOCK) throw new Error(`Blocked for safety: ${uv.reason}`);
    const host = new URL(targetUrl).hostname;
    if (!LOCAL_HOST_RE.test(host)) {
      const fv = await guard(targetUrl);
      if (fv.level === BLOCK) throw new Error(`Blocked for safety: ${fv.reason}`);
    }
  }

  async function trigger(name, { event = 'jarvis', command = '', payload = '' } = {}) {
    const wh = get(name);
    if (!wh) throw new Error(`No webhook named "${name}".`);
    let bodyPayload = payload;
    if (typeof payload === 'string' && payload.trim()) {
      try {
        const parsed = JSON.parse(payload);
        if (parsed && typeof parsed === 'object') bodyPayload = parsed;
      } catch { /* keep raw string */ }
    }
    const jsonBody = JSON.stringify({
      source: 'jarvis',
      event: String(event || 'jarvis'),
      command: String(command || ''),
      payload: bodyPayload,
      timestamp: new Date().toISOString(),
    });
    let currentUrl = wh.url;
    let res = null;
    for (let hop = 0; hop <= 3; hop++) {
      await validateTarget(currentUrl);
      res = await doFetch(currentUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: jsonBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.('location');
        if (!loc) break;
        if (hop === 3) throw new Error('Webhook redirected too many times.');
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }
    const text = await res.text();
    return { status: res.status, ok: res.ok, body: text.slice(0, 2000) };
  }

  return { list, get, save, remove, trigger };
}

export function createWebhookServer({
  secrets,
  port = () => 18765,
  onCommand = async () => 'ok',
  log = () => {},
} = {}) {
  let server = null;
  let actualPort = 0;
  let token = null;

  async function ensureToken() {
    if (!secrets) throw new Error('Secret store is unavailable.');
    const existing = await secrets.get(WEBHOOK_TOKEN_SECRET).catch(() => null);
    if (typeof existing === 'string' && existing.trim()) {
      token = existing.trim();
      return token;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    await secrets.set(WEBHOOK_TOKEN_SECRET, generated);
    token = generated;
    return token;
  }

  async function rotateToken() {
    if (!secrets) throw new Error('Secret store is unavailable.');
    const generated = crypto.randomBytes(32).toString('hex');
    await secrets.set(WEBHOOK_TOKEN_SECRET, generated);
    token = generated;
    return token;
  }

  const sendJson = (res, statusCode, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(statusCode, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };

  const extractToken = (req) => {
    const h = req.headers['x-jarvis-token'];
    if (typeof h === 'string' && h.trim()) return h.trim();
    const auth = req.headers.authorization;
    if (typeof auth === 'string') {
      const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
      if (m) return m[1].trim();
    }
    return '';
  };

  async function handleRequest(req, res) {
    const urlPath = (req.url || '/').split('?')[0];
    if (req.method === 'GET' && urlPath === '/health') {
      return sendJson(res, 200, { status: 'ok', service: 'jarvis-webhook-bridge' });
    }
    if (req.method === 'POST' && urlPath === '/webhook/jarvis') {
      if (!verifyWebhookToken(extractToken(req), token)) {
        log('webhook_denied', { reason: 'bad_token' });
        return sendJson(res, 401, { status: 'error', error: 'Unauthorized' });
      }
      const chunks = [];
      let total = 0;
      let tooLarge = false;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          tooLarge = true;
          break;
        }
        chunks.push(chunk);
      }
      if (tooLarge) return sendJson(res, 413, { status: 'error', error: 'Payload too large' });
      let data;
      try {
        data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return sendJson(res, 400, { status: 'error', error: 'Invalid JSON' });
      }
      const command = typeof data?.command === 'string' ? data.command.trim() : '';
      if (!command) return sendJson(res, 400, { status: 'error', error: "Missing 'command' field" });
      try {
        const reply = await onCommand(command);
        return sendJson(res, 200, { status: 'success', command, reply: String(reply ?? '') });
      } catch (err) {
        return sendJson(res, 500, { status: 'error', error: err?.message || String(err) });
      }
    }
    return sendJson(res, 404, { status: 'error', error: 'Not found' });
  }

  async function start() {
    if (server) return status();
    await ensureToken();
    const wantPort = Number(port() ?? 18765);
    if (!Number.isInteger(wantPort) || (wantPort !== 0 && (wantPort < 1024 || wantPort > 65535))) {
      throw new Error('Webhook server port must be 0 or between 1024 and 65535.');
    }
    const srv = http.createServer((req, res) => {
      handleRequest(req, res).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { status: 'error', error: 'Internal error' });
      });
    });
    await new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(wantPort, '127.0.0.1', () => {
        srv.off('error', reject);
        resolve();
      });
    });
    srv.unref();
    server = srv;
    actualPort = srv.address()?.port ?? wantPort;
    log('webhook_server_start', { host: '127.0.0.1', port: actualPort });
    return status();
  }

  async function stop() {
    if (!server) return;
    const srv = server;
    server = null;
    actualPort = 0;
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  const status = () => ({
    running: !!server,
    host: '127.0.0.1',
    port: actualPort,
    endpoint: server ? `http://127.0.0.1:${actualPort}/webhook/jarvis` : '',
  });

  return { ensureToken, getToken: ensureToken, rotateToken, start, stop, status };
}

export function createWebhookTools({
  webhooks,
  server,
  setServerEnabled = () => {},
  ask,
  isYes,
  allowActions = () => false,
  skipAllow = () => false,
  userName = 'the user',
} = {}) {
  return [
    {
      name: 'trigger_webhook',
      description: 'Send a JSON event to a saved n8n or external webhook by name.',
      parameters: z.object({
        name: z.string(),
        event: z.string().optional(),
        command: z.string().optional(),
        payload: z.string().optional(),
      }),
      execute: async ({ name, event, command, payload }, ctx) => {
        const wh = webhooks.get(name);
        if (!wh) throw new Error(`No webhook named "${name}". Use manage_webhook to list or save webhooks.`);
        const v = checkWebhookTrigger({ name: wh.name, url: wh.url });
        if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
        if (v.level === ASK) {
          if (!allowActions()) {
            throw new Error(`Allow actions is off, so I can't trigger webhooks. Ask ${userName} to turn on Allow actions in Settings.`);
          }
          if (v.always || !skipAllow()) {
            const ans = await ask({ placeholder: v.reason, choices: ['Allow', "Don't allow"] }, ctx?.signal);
            if (!isYes(ans)) throw new Error(`${userName} said no, so webhook "${wh.name}" was not triggered.`);
          }
        }
        const res = await webhooks.trigger(wh.name, { event, command, payload });
        return `Webhook "${wh.name}" responded HTTP ${res.status}${res.ok ? '' : ' (error)'}${res.body ? `: ${res.body.slice(0, 300)}` : ''}`;
      },
    },
    {
      name: 'manage_webhook',
      description: 'List, save, or delete outgoing webhooks, or check/start/stop the localhost-only incoming webhook server for n8n.',
      parameters: z.object({
        action: z.enum(['list', 'save', 'delete', 'server_status', 'server_start', 'server_stop']),
        name: z.string().optional(),
        url: z.string().optional(),
        description: z.string().optional(),
      }),
      execute: async ({ action, name, url, description }, ctx) => {
        if (action === 'list') {
          const all = webhooks.list();
          return all.length ? all.map((w) => `- ${w.name}: ${w.url}${w.description ? ` (${w.description})` : ''}`).join('\n') : 'No webhooks saved yet.';
        }
        if (action === 'save') {
          const cleanName = String(name ?? '').trim();
          const cleanUrl = String(url ?? '').trim();
          if (!WEBHOOK_NAME.test(cleanName)) {
            throw new Error('Blocked for safety: Webhook name must be 1 to 32 letters, digits, dashes or underscores.');
          }
          const uv = checkWebhookUrl(cleanUrl);
          if (uv.level === BLOCK) throw new Error(`Blocked for safety: ${uv.reason}`);
          const ans = await ask({
            placeholder: `Save webhook "${cleanName}" pointing to ${cleanUrl}?`,
            choices: ['Allow', "Don't allow"],
          }, ctx?.signal);
          if (!isYes(ans)) throw new Error(`${userName} said no, so webhook "${cleanName}" was not saved.`);
          const saved = await webhooks.save({ name: cleanName, url: cleanUrl, description });
          return `Saved webhook "${saved.name}".`;
        }
        if (action === 'delete') {
          const rem = await webhooks.remove(name);
          return `Deleted webhook "${rem.name}".`;
        }
        if (action === 'server_status') {
          const s = server.status();
          return s.running ? `Incoming webhook server is running at ${s.endpoint} (token stored in your secret store).` : 'Incoming webhook server is stopped.';
        }
        if (action === 'server_start') {
          const ans = await ask({
            placeholder: 'Start the localhost-only incoming webhook server (127.0.0.1) for n8n commands?',
            choices: ['Allow', "Don't allow"],
          }, ctx?.signal);
          if (!isYes(ans)) throw new Error(`${userName} said no, so the webhook server was not started.`);
          const s = await server.start();
          await setServerEnabled(true);
          return `Started incoming webhook server at ${s.endpoint}. Requests require your saved jarvis-webhook-token header (X-Jarvis-Token or Authorization: Bearer).`;
        }
        await server.stop();
        await setServerEnabled(false);
        return 'Stopped incoming webhook server.';
      },
    },
  ];
}
