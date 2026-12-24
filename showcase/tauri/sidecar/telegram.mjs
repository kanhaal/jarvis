// Telegram remote control bot via Bot API long polling (zero extra npm deps).
// Fail-closed: only chat IDs explicitly listed in allowedChats() may run commands.
import { z } from 'zod';
import { BLOCK, SAFE, TELEGRAM_TOKEN_SECRET, checkFetch, checkTelegramAccess } from './safety.mjs';

export const TELEGRAM_TOKEN_RE = /^\d{5,20}:[a-zA-Z0-9_-]{20,100}$/;
const CHAT_ID_RE = /^-?\d{1,20}$/;

const chunkText = (text, max = 4000) => {
  const s = String(text ?? '').trim() || '(empty reply)';
  if (s.length <= max) return [s];
  const chunks = [];
  for (let i = 0; i < s.length; i += max) chunks.push(s.slice(i, i + max));
  return chunks;
};

export function createTelegramBridge({
  secrets,
  allowedChats = () => [],
  onCommand = async () => 'Ready.',
  onStatus = async () => 'Online.',
  onBrief = async () => 'No brief items.',
  onEvents = async () => 'No alerts.',
  onStop = async () => {},
  fetch: doFetch = (...a) => fetch(...a),
  guard = checkFetch,
  pollTimeoutSec = 25,
  retryDelayMs = 3000,
  log = () => {},
} = {}) {
  let token = null;
  let loaded = false;
  let botUsername = '';
  let running = false;
  let offset = 0;
  let pollAbort = null;
  let retryTimer = null;

  async function init() {
    if (!secrets) { token = null; loaded = true; return false; }
    try {
      const saved = await secrets.get(TELEGRAM_TOKEN_SECRET);
      token = typeof saved === 'string' && saved.trim() ? saved.trim() : null;
    } catch {
      token = null;
    }
    loaded = true;
    return !!token;
  }

  async function apiCall(method, body = null, { tokenOverride = null, timeoutMs = 15_000, signal = null } = {}) {
    const tok = tokenOverride || token;
    if (!tok) throw new Error('Telegram bot token is not configured yet.');
    const url = `https://api.telegram.org/bot${tok}/${method}`;
    const fv = await guard(url);
    if (fv.level === BLOCK) throw new Error(`Blocked for safety: ${fv.reason}`);
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const sig = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    let res;
    try {
      res = await doFetch(url, {
        method: body ? 'POST' : 'GET',
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
        signal: sig,
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new Error(`Telegram API request (${method}) failed.`);
    }
    let data = null;
    try { data = await res.json(); } catch { /* handled below */ }
    if (!res.ok || !data?.ok) {
      const desc = data?.description ? String(data.description).replaceAll(tok, '[redacted]') : `HTTP ${res.status}`;
      throw new Error(`Telegram API error (${method}): ${desc}`);
    }
    return data.result;
  }

  async function setToken(raw) {
    const trimmed = String(raw ?? '').trim();
    if (!TELEGRAM_TOKEN_RE.test(trimmed)) {
      throw new Error('Invalid Telegram bot token format. Copy the full token from @BotFather.');
    }
    if (!secrets) throw new Error('Secret store is unavailable.');
    const me = await apiCall('getMe', null, { tokenOverride: trimmed });
    await secrets.set(TELEGRAM_TOKEN_SECRET, trimmed);
    token = trimmed;
    botUsername = String(me?.username ?? '');
    loaded = true;
    return { id: me?.id, username: botUsername };
  }

  async function clearToken() {
    stop();
    if (secrets) await secrets.delete(TELEGRAM_TOKEN_SECRET).catch(() => {});
    token = null;
    botUsername = '';
    loaded = true;
  }

  async function sendMessage(chatId, text) {
    const parts = chunkText(text, 4000);
    for (const chunk of parts) {
      await apiCall('sendMessage', { chat_id: chatId, text: chunk });
    }
  }

  async function handleUpdate(update) {
    const msg = update?.message;
    const chatId = msg?.chat?.id;
    const text = String(msg?.text ?? '').trim();
    if (chatId == null || !text) return { ok: false, ignored: true };

    const access = checkTelegramAccess(chatId, allowedChats());
    if (access.level !== SAFE) {
      log('telegram_denied', { chatId: String(chatId), reason: access.reason });
      await sendMessage(chatId, 'This Telegram chat is not authorized for Jarvis. Add your chat ID in Jarvis first.').catch(() => {});
      return { ok: false, blocked: true };
    }

    const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, '');
    let reply;
    if (cmd === '/start' || cmd === '/help') {
      reply = 'Jarvis Telegram remote is connected.\nCommands: /status, /brief, /events, /stop, or send any message.';
    } else if (cmd === '/status') {
      reply = await onStatus();
    } else if (cmd === '/brief') {
      reply = await onBrief();
    } else if (cmd === '/events') {
      reply = await onEvents();
    } else if (cmd === '/stop') {
      await onStop();
      reply = 'Stop signal sent.';
    } else {
      reply = await onCommand(text, String(chatId));
    }
    await sendMessage(chatId, reply);
    return { ok: true, reply };
  }

  const schedulePoll = (delay) => {
    if (!running) return;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { pollOnce().catch(() => {}); }, delay);
    retryTimer.unref?.();
  };

  const CONTROL_CMDS = new Set(['/start', '/help', '/status', '/brief', '/events', '/stop']);
  let cmdChain = Promise.resolve();

  async function pollOnce() {
    if (!running || !token) return;
    const ac = new AbortController();
    pollAbort = ac;
    try {
      const updates = await apiCall(
        'getUpdates',
        { offset, timeout: pollTimeoutSec, allowed_updates: ['message'] },
        { timeoutMs: (pollTimeoutSec + 10) * 1000, signal: ac.signal },
      );
      if (Array.isArray(updates)) {
        for (const u of updates) {
          if (typeof u?.update_id === 'number') offset = Math.max(offset, u.update_id + 1);
          const text = String(u?.message?.text ?? '').trim();
          const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, '');
          if (!text || CONTROL_CMDS.has(cmd)) {
            await handleUpdate(u).catch((e) => log('telegram_error', { error: e?.message || String(e) }));
          } else {
            // Keep polling getUpdates so /stop and /status remain responsive while a command runs.
            cmdChain = cmdChain
              .then(() => handleUpdate(u))
              .catch((e) => log('telegram_error', { error: e?.message || String(e) }));
          }
        }
      }
      schedulePoll(50);
    } catch (err) {
      if (!running || err?.name === 'AbortError') return;
      log('telegram_poll_error', { error: err?.message || String(err) });
      schedulePoll(retryDelayMs);
    } finally {
      if (pollAbort === ac) pollAbort = null;
    }
  }

  function start() {
    if (running) return true;
    if (!token) return false;
    running = true;
    log('telegram_start', { botUsername });
    schedulePoll(0);
    return true;
  }

  function stop() {
    running = false;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    if (pollAbort) { pollAbort.abort(); pollAbort = null; }
  }

  return {
    init,
    setToken,
    clearToken,
    sendMessage,
    handleUpdate,
    start,
    stop,
    status: () => ({
      configured: !!token,
      running,
      botUsername,
      allowedCount: Array.isArray(allowedChats()) ? allowedChats().length : 0,
    }),
  };
}

export function createTelegramTools({
  bridge,
  getAllowed = () => [],
  setAllowed = () => {},
  setEnabled = () => {},
  ask,
  isYes,
  userName = 'the user',
  keyStore = 'secret store',
} = {}) {
  return [{
    name: 'telegram_bot',
    description: 'Configure and control the Telegram remote bot (status, configure token, start/stop polling, manage allowlisted chat IDs, disconnect).',
    parameters: z.object({
      action: z.enum(['status', 'configure', 'start', 'stop', 'allow_chat', 'remove_chat', 'disconnect']),
      chat_id: z.string().optional(),
    }),
    execute: async ({ action, chat_id }, ctx) => {
      if (action === 'status') {
        const s = bridge.status();
        return `Telegram bot: ${s.configured ? (s.botUsername ? `@${s.botUsername}` : 'configured') : 'not configured'}, ${s.running ? 'running' : 'stopped'}, ${s.allowedCount} allowed chat ID(s).`;
      }
      if (action === 'configure') {
        const raw = await ask({
          prompt: `Paste your Telegram BotFather token (kept in your ${keyStore}, never in the chat)`,
          placeholder: '123456789:AA…',
          mask: true,
        }, ctx?.signal);
        if (!String(raw ?? '').trim()) throw new Error(`${userName} cancelled Telegram bot setup.`);
        const me = await bridge.setToken(raw);
        return `Connected Telegram bot${me.username ? ` @${me.username}` : ''}. Add your chat ID with allow_chat before starting.`;
      }
      if (action === 'allow_chat') {
        const id = String(chat_id ?? '').trim();
        if (!CHAT_ID_RE.test(id)) throw new Error('Chat ID must be a numeric Telegram ID (for example 123456789).');
        const ans = await ask({
          placeholder: `Allow Telegram chat ID ${id} to send remote commands to Jarvis?`,
          choices: ['Allow', "Don't allow"],
        }, ctx?.signal);
        if (!isYes(ans)) throw new Error(`${userName} said no, so chat ${id} was not added.`);
        const cur = Array.isArray(getAllowed()) ? getAllowed().map(String) : [];
        if (!cur.includes(id)) await setAllowed([...cur, id]);
        return `Allowed Telegram chat ID ${id}.`;
      }
      if (action === 'remove_chat') {
        const id = String(chat_id ?? '').trim();
        if (!id) throw new Error('Provide the chat_id to remove.');
        const cur = Array.isArray(getAllowed()) ? getAllowed().map(String) : [];
        await setAllowed(cur.filter((x) => x !== id));
        return `Removed Telegram chat ID ${id}.`;
      }
      if (action === 'start') {
        if (!bridge.status().configured) {
          throw new Error('Telegram bot token is not configured yet. Call telegram_bot with action "configure" first.');
        }
        bridge.start();
        await setEnabled(true);
        return 'Started Telegram remote bot.';
      }
      if (action === 'stop') {
        bridge.stop();
        await setEnabled(false);
        return 'Stopped Telegram remote bot.';
      }
      // disconnect
      const ans = await ask({
        placeholder: 'Disconnect Telegram bot and delete the saved token?',
        choices: ['Disconnect', 'Keep'],
      }, ctx?.signal);
      if (!isYes(ans) && String(ans ?? '').trim().toLowerCase() !== 'disconnect') {
        return 'Kept Telegram bot connected.';
      }
      await setEnabled(false);
      await bridge.clearToken();
      return 'Disconnected Telegram bot and deleted the saved token.';
    },
  }];
}
