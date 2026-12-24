// Google Workspace Apps Script bridge client and tool.
// The Web App deployment URL is stored in the OS secret store (never in config.json or chat logs)
// and validated via safety.mjs checkWorkspaceUrl + checkFetch on every call.
import { z } from 'zod';
import { ASK, BLOCK, WORKSPACE_SECRET_NAME, checkFetch, checkWorkspaceAction, checkWorkspaceUrl } from './safety.mjs';

export const WORKSPACE_SECRET = WORKSPACE_SECRET_NAME;

const clip = (s, n = 8000) => {
  const text = String(s ?? '');
  return text.length > n ? `${text.slice(0, n)}\n…(${text.length - n} more characters)` : text;
};

const SETUP_HELP = 'Google Workspace is not connected yet. Call google_workspace with action "configure" to paste your Apps Script Web App URL (from docs/apps_script/jarvis_workspace_bridge.gs).';

export function formatWorkspaceResult(action, data) {
  if (action === 'test') {
    return data?.message ? `${data.message}${data.timestamp ? ` (${data.timestamp})` : ''}` : 'Google Workspace connection is working.';
  }
  if (action === 'gmail_list_unread' || action === 'gmail_search' || action === 'gmail_detect_urgent') {
    const items = Array.isArray(data) ? data : [];
    if (!items.length) return action === 'gmail_detect_urgent' ? 'No urgent unread emails.' : 'No matching emails found.';
    return items.map((m) => {
      const snippet = m.snippet ? ` — ${String(m.snippet).replace(/\s+/g, ' ').slice(0, 120)}` : '';
      return `- ${m.subject || '(No subject)'} | from ${m.from || 'unknown'} | threadId: ${m.threadId || ''}${snippet}`;
    }).join('\n');
  }
  if (action === 'gmail_summarize') {
    const subjects = Array.isArray(data?.subjects) ? data.subjects : [];
    return `${data?.count ?? subjects.length} email(s) (${data?.period || 'recent'}):${subjects.length ? `\n${subjects.map((s) => `- ${s}`).join('\n')}` : ''}`;
  }
  if (action === 'gmail_draft_reply') return `Saved draft reply in Gmail (thread ${data?.threadId || ''}).`;
  if (action === 'gmail_send') return `Sent email to ${data?.to || 'recipient'}.`;
  if (action === 'calendar_get_events') {
    const events = Array.isArray(data) ? data : [];
    if (!events.length) return 'No calendar events in that window.';
    return events.map((e) => `- ${e.title || 'Untitled'}: ${e.start || ''} → ${e.end || ''}${e.location ? ` (${e.location})` : ''}`).join('\n');
  }
  if (action === 'calendar_create_event') return `Created calendar event "${data?.title || 'Event'}" (${data?.start || ''} → ${data?.end || ''}).`;
  if (action === 'drive_list_files') {
    const files = Array.isArray(data) ? data : [];
    if (!files.length) return 'No files found in Google Drive.';
    return files.map((f) => `- ${f.name || 'Untitled'} (${f.mimeType || 'file'}) | id: ${f.id || ''}`).join('\n');
  }
  if (action === 'drive_read_doc') {
    return `${data?.title || 'Document'} (${data?.id || ''}):\n\n${clip(data?.content || '')}`;
  }
  if (action === 'drive_create_doc') return `Created Google Doc "${data?.title || 'Untitled Document'}"${data?.url ? `: ${data.url}` : ''}`;
  if (action === 'drive_rename_file') return `Renamed Drive file to "${data?.name || ''}".`;
  if (action === 'drive_move_file') return `Moved Drive file ${data?.fileId || ''} to folder ${data?.folderId || ''}.`;
  if (action === 'drive_delete_file') return `Moved Drive file ${data?.fileId || ''} to Trash.`;
  if (action === 'sheets_read') {
    const rows = Array.isArray(data) ? data : [];
    if (!rows.length) return 'No rows found in that range.';
    return clip(rows.map((r) => (Array.isArray(r) ? r.join(' | ') : String(r))).join('\n'));
  }
  if (action === 'sheets_write') return `Updated sheet range ${data?.range || ''}.`;
  if (action === 'sheets_append') return `Appended ${data?.rows ?? 0} row(s) to the sheet.`;
  if (action === 'tasks_list') {
    const tasks = Array.isArray(data) ? data : [];
    if (!tasks.length) return 'No matching Google Tasks.';
    return tasks.map((t) => `- ${t.title || 'Untitled'}${t.list ? ` [${t.list}]` : ''}${t.due ? ` (due ${t.due})` : ''}`).join('\n');
  }
  if (action === 'tasks_create') return `Created Google Task "${data?.title || ''}"${data?.list ? ` in ${data.list}` : ''}.`;
  return typeof data === 'string' ? data : JSON.stringify(data);
}

export function createWorkspaceClient({
  secrets,
  fetch: doFetch = (...a) => fetch(...a),
  guard = checkFetch,
  timeoutMs = 15_000,
} = {}) {
  let cachedUrl = null;
  let loaded = false;

  async function init() {
    if (!secrets) { cachedUrl = null; loaded = true; return false; }
    try {
      const saved = await secrets.get(WORKSPACE_SECRET);
      cachedUrl = typeof saved === 'string' && saved.trim() ? saved.trim() : null;
    } catch {
      cachedUrl = null;
    }
    loaded = true;
    return !!cachedUrl;
  }

  async function getUrl() {
    if (!loaded) await init();
    return cachedUrl;
  }

  async function setUrl(raw) {
    const trimmed = String(raw ?? '').trim();
    const v = checkWorkspaceUrl(trimmed);
    if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
    if (!secrets) throw new Error('Secret store is unavailable.');
    await secrets.set(WORKSPACE_SECRET, trimmed);
    cachedUrl = trimmed;
    loaded = true;
    return true;
  }

  async function clearUrl() {
    if (secrets) await secrets.delete(WORKSPACE_SECRET).catch(() => {});
    cachedUrl = null;
    loaded = true;
  }

  async function callWithUrl(url, action, params = {}) {
    const uv = checkWorkspaceUrl(url);
    if (uv.level === BLOCK) throw new Error(`Blocked for safety: ${uv.reason}`);
    const fv = await guard(url);
    if (fv.level === BLOCK) throw new Error(`Blocked for safety: ${fv.reason}`);

    const res = await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, params }),
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Google Apps Script returned a non-JSON response. Make sure the Web App deployment has "Who has access" set to "Anyone".');
    }
    if (!res.ok || parsed?.status !== 'success') {
      throw new Error(parsed?.error || `Google Workspace request failed (HTTP ${res.status}).`);
    }
    return parsed.data;
  }

  async function testUrl(raw) {
    const trimmed = String(raw ?? '').trim();
    return callWithUrl(trimmed, 'test', {});
  }

  async function call(action, params = {}) {
    const url = await getUrl();
    if (!url) throw new Error(SETUP_HELP);
    return callWithUrl(url, action, params);
  }

  return {
    init,
    configured: () => !!cachedUrl,
    getUrl,
    setUrl,
    testUrl,
    clearUrl,
    call,
    formatResult: formatWorkspaceResult,
  };
}

export function createWorkspaceTools({
  client,
  ask,
  isYes,
  allowActions = () => false,
  skipAllow = () => false,
  userName = 'the user',
  keyStore = 'secret store',
} = {}) {
  return [{
    name: 'google_workspace',
    description: 'Access Google Workspace (Gmail, Calendar, Drive, Docs, Sheets, Tasks) through the user\'s Apps Script Web App bridge. Use action "configure" once to store the deployment URL securely.',
    parameters: z.object({
      action: z.enum([
        'configure', 'disconnect', 'test',
        'gmail_list_unread', 'gmail_search', 'gmail_summarize', 'gmail_detect_urgent', 'gmail_draft_reply', 'gmail_send',
        'calendar_get_events', 'calendar_create_event',
        'drive_list_files', 'drive_read_doc', 'drive_create_doc', 'drive_rename_file', 'drive_move_file', 'drive_delete_file',
        'sheets_read', 'sheets_write', 'sheets_append',
        'tasks_list', 'tasks_create',
      ]),
      limit: z.number().int().min(1).max(50).optional(),
      query: z.string().optional(),
      from: z.string().optional(),
      subject: z.string().optional(),
      keyword: z.string().optional(),
      period: z.string().optional(),
      to: z.string().optional(),
      cc: z.string().optional(),
      bcc: z.string().optional(),
      body: z.string().optional(),
      threadId: z.string().optional(),
      replyText: z.string().optional(),
      timeMin: z.string().optional(),
      timeMax: z.string().optional(),
      title: z.string().optional(),
      startTime: z.string().optional(),
      endTime: z.string().optional(),
      description: z.string().optional(),
      location: z.string().optional(),
      docId: z.string().optional(),
      fileId: z.string().optional(),
      newName: z.string().optional(),
      targetFolderId: z.string().optional(),
      content: z.string().optional(),
      spreadsheetId: z.string().optional(),
      sheetName: z.string().optional(),
      range: z.string().optional(),
      values: z.array(z.array(z.string())).optional(),
      dueMin: z.string().optional(),
      dueMax: z.string().optional(),
      due: z.string().optional(),
      notes: z.string().optional(),
    }),
    execute: async (args, ctx) => {
      const { action, ...rest } = args;
      if (action === 'configure') {
        const raw = await ask({
          prompt: `Paste your Google Apps Script Web App URL (kept in your ${keyStore}, never in the chat)`,
          placeholder: 'https://script.google.com/macros/s/…/exec',
          mask: true,
        }, ctx?.signal);
        if (!String(raw ?? '').trim()) throw new Error(`${userName} cancelled Google Workspace setup.`);
        try {
          const res = await client.testUrl(raw);
          await client.setUrl(raw);
          return `Google Workspace connected. ${client.formatResult('test', res)}`;
        } catch (err) {
          throw new Error(`Could not connect to Google Workspace (${err?.message || String(err)}). Your previous setting was kept.`);
        }
      }
      if (action === 'disconnect') {
        const ans = await ask({
          placeholder: 'Disconnect Google Workspace and remove the saved Apps Script URL?',
          choices: ['Disconnect', 'Keep'],
        }, ctx?.signal);
        if (!isYes(ans) && String(ans ?? '').trim().toLowerCase() !== 'disconnect') {
          return 'Kept Google Workspace connected.';
        }
        await client.clearUrl();
        return 'Disconnected Google Workspace and removed the saved URL.';
      }
      const v = checkWorkspaceAction(args);
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
      if (v.level === ASK) {
        if (!allowActions()) {
          throw new Error(`Allow actions is off, so I can't run ${action}. Ask ${userName} to turn on Allow actions in Settings.`);
        }
        if (v.always || !skipAllow()) {
          const ans = await ask({ placeholder: v.reason, choices: ['Allow', "Don't allow"] }, ctx?.signal);
          if (!isYes(ans)) throw new Error(`${userName} said no, so I didn't run ${action}.`);
        }
      }
      const params = Object.fromEntries(Object.entries(rest).filter(([, val]) => val !== undefined));
      const data = await client.call(action, params);
      return client.formatResult(action, data);
    },
  }];
}
