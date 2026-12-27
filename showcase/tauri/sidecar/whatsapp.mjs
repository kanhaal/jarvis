// WhatsApp messaging via pre-filled wa.me draft links (works everywhere) and optional Meta Cloud API direct send.
// Cloud API token and phone number ID live in the OS secret store; every draft/send passes safety.mjs first.
import { z } from 'zod';
import { ASK, BLOCK, WHATSAPP_PHONE_SECRET, WHATSAPP_TOKEN_SECRET, checkFetch, checkWhatsappAction, normalizePhone } from './safety.mjs';

const PHONE_ID_RE = /^\d{5,25}$/;

export function buildDraftUrl(phone, message) {
  const norm = normalizePhone(phone);
  if (!norm) throw new Error('A valid phone number (7 to 15 digits with country code) is required.');
  const digits = norm.replace(/^\+/, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(String(message ?? '').trim())}`;
}

export function createWhatsappClient({
  secrets,
  openTarget,
  fetch: doFetch = (...a) => fetch(...a),
  guard = checkFetch,
  timeoutMs = 15_000,
} = {}) {
  let token = null;
  let phoneId = null;
  let loaded = false;

  async function init() {
    if (!secrets) { token = null; phoneId = null; loaded = true; return false; }
    try {
      const [t, p] = await Promise.all([
        secrets.get(WHATSAPP_TOKEN_SECRET).catch(() => null),
        secrets.get(WHATSAPP_PHONE_SECRET).catch(() => null),
      ]);
      token = typeof t === 'string' && t.trim() ? t.trim() : null;
      phoneId = typeof p === 'string' && p.trim() ? p.trim() : null;
    } catch {
      token = null;
      phoneId = null;
    }
    loaded = true;
    return !!(token && phoneId);
  }

  const ensureLoaded = async () => { if (!loaded) await init(); };

  async function setCloudConfig({ token: rawTok, phoneId: rawPid }) {
    const tok = String(rawTok ?? '').trim();
    const pid = String(rawPid ?? '').trim();
    if (!tok || /[\s\x00-\x1f\x7f]/.test(tok)) {
      throw new Error('WhatsApp Cloud API access token must be non-empty with no whitespace.');
    }
    if (!PHONE_ID_RE.test(pid)) {
      throw new Error('WhatsApp Phone Number ID must be 5 to 25 digits.');
    }
    if (!secrets) throw new Error('Secret store is unavailable.');
    await secrets.set(WHATSAPP_TOKEN_SECRET, tok);
    await secrets.set(WHATSAPP_PHONE_SECRET, pid);
    token = tok;
    phoneId = pid;
    loaded = true;
    return true;
  }

  async function clearCloudConfig() {
    if (secrets) {
      await secrets.delete(WHATSAPP_TOKEN_SECRET).catch(() => {});
      await secrets.delete(WHATSAPP_PHONE_SECRET).catch(() => {});
    }
    token = null;
    phoneId = null;
    loaded = true;
  }

  async function openDraft({ phone, message }) {
    const url = buildDraftUrl(phone, message);
    await openTarget(url);
    return { url };
  }

  async function sendCloud({ phone, message }) {
    await ensureLoaded();
    if (!token || !phoneId) {
      throw new Error('WhatsApp Cloud API is not configured yet. Use action "draft" to open a pre-filled WhatsApp chat, or "configure_cloud" to enable direct sending.');
    }
    const norm = normalizePhone(phone);
    if (!norm) throw new Error('A valid phone number (7 to 15 digits with country code) is required.');
    const digits = norm.replace(/^\+/, '');
    const url = `https://graph.facebook.com/v21.0/${phoneId}/messages`;
    const fv = await guard(url);
    if (fv.level === BLOCK) throw new Error(`Blocked for safety: ${fv.reason}`);
    const res = await doFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: digits,
        type: 'text',
        text: { body: String(message ?? '').trim() },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* handled below */ }
    if (!res.ok) {
      throw new Error(data?.error?.message || `WhatsApp Cloud API failed (HTTP ${res.status}).`);
    }
    return { messageId: data?.messages?.[0]?.id || '', to: digits };
  }

  return {
    init,
    ensureLoaded,
    cloudConfigured: () => !!(token && phoneId),
    setCloudConfig,
    clearCloudConfig,
    openDraft,
    sendCloud,
  };
}

export function createWhatsappTools({
  client,
  contacts,
  ask,
  isYes,
  allowActions = () => false,
  skipAllow = () => false,
  userName = 'the user',
  keyStore = 'secret store',
} = {}) {
  return [{
    name: 'send_whatsapp',
    description: 'ONLY use when the user explicitly asks to send or draft a WhatsApp text message to a specific person or phone number (opens a pre-filled wa.me link or sends via Meta Cloud API). NEVER call this to open the WhatsApp Desktop app, view a group/chat, read messages, or download files — for those, call open("WhatsApp") and act_in_app directly.',
    parameters: z.object({
      action: z.enum(['draft', 'send', 'status', 'configure_cloud', 'disconnect_cloud']),
      to: z.string().optional(),
      message: z.string().optional(),
    }),
    execute: async ({ action, to, message }, ctx) => {
      if (action === 'status') {
        if (client.ensureLoaded) await client.ensureLoaded();
        else if (client.init) await client.init();
        return `WhatsApp drafts (wa.me): ready. Cloud API direct send: ${client.cloudConfigured() ? 'configured' : 'not configured (use configure_cloud to enable)'}.`;
      }
      if (action === 'configure_cloud') {
        const tok = await ask({
          prompt: `Paste your WhatsApp Cloud API Access Token (kept in your ${keyStore}, never in the chat)`,
          placeholder: 'EAAG…',
          mask: true,
        }, ctx?.signal);
        if (!String(tok ?? '').trim()) throw new Error(`${userName} cancelled WhatsApp Cloud API setup.`);
        const pid = await ask({
          prompt: `Paste your WhatsApp Phone Number ID (kept in your ${keyStore})`,
          placeholder: '123456789012345',
          mask: true,
        }, ctx?.signal);
        if (!String(pid ?? '').trim()) throw new Error(`${userName} cancelled WhatsApp Cloud API setup.`);
        await client.setCloudConfig({ token: tok, phoneId: pid });
        return 'WhatsApp Cloud API configured.';
      }
      if (action === 'disconnect_cloud') {
        const ans = await ask({
          placeholder: 'Remove saved WhatsApp Cloud API credentials?',
          choices: ['Disconnect', 'Keep'],
        }, ctx?.signal);
        if (!isYes(ans) && String(ans ?? '').trim().toLowerCase() !== 'disconnect') {
          return 'Kept WhatsApp Cloud API credentials.';
        }
        await client.clearCloudConfig();
        return 'Removed WhatsApp Cloud API credentials.';
      }

      const rawTo = String(to ?? '').trim();
      if (!rawTo) throw new Error('Specify a recipient name or phone number with country code.');
      let phone = normalizePhone(rawTo);
      let recipient = rawTo;
      if (!phone) {
        if (!contacts) throw new Error('No contacts store available; provide a full phone number with country code.');
        const r = contacts.resolve(rawTo);
        if (r.status === 'ambiguous') {
          return `Multiple contacts matched: ${r.matches.map((c) => c.name).join(', ')}. Ask ${userName} which one to message.`;
        }
        if (r.status === 'none') {
          throw new Error(`No contact matched "${rawTo}". Add them with the contacts tool or provide a phone number with country code.`);
        }
        recipient = r.contact.name;
        phone = normalizePhone(r.contact.whatsapp || r.contact.phone);
        if (!phone) throw new Error(`${recipient} doesn't have a saved phone or WhatsApp number.`);
      }

      if (action === 'send') {
        if (client.ensureLoaded) await client.ensureLoaded();
        else if (client.init) await client.init();
      }
      if (action === 'send' && !client.cloudConfigured()) {
        throw new Error('WhatsApp Cloud API is not configured yet. To text right now without Cloud API, call open("WhatsApp") and send the message with act_in_app — or use action "draft" to open a pre-filled wa.me link, or "configure_cloud" to enable direct API sending.');
      }

      const v = checkWhatsappAction({ mode: action, phone, recipient, message });
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
      if (v.level === ASK) {
        if (!allowActions()) {
          throw new Error(`Allow actions is off, so I can't ${action === 'send' ? 'send' : 'open'} a WhatsApp message. Ask ${userName} to turn on Allow actions in Settings.`);
        }
        if (v.always || !skipAllow()) {
          const ans = await ask({ placeholder: v.reason, choices: ['Allow', "Don't allow"] }, ctx?.signal);
          if (!isYes(ans)) throw new Error(`${userName} said no, so no WhatsApp message was sent.`);
        }
      }

      if (action === 'send') {
        const res = await client.sendCloud({ phone, message });
        return `Sent WhatsApp message to ${recipient}${res.messageId ? ` (id: ${res.messageId})` : ''}.`;
      }
      await client.openDraft({ phone, message });
      return `Opened WhatsApp draft for ${recipient}.`;
    },
  }];
}
