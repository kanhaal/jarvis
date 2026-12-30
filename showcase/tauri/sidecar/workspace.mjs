// Google Workspace Apps Script bridge client and tool.
// The Web App deployment URL is stored in the OS secret store (never in config.json or chat logs)
// and validated via safety.mjs checkWorkspaceUrl + checkFetch on every call.
import { z } from 'zod';
import { ASK, BLOCK, WORKSPACE_SECRET_NAME, checkFetch, checkWorkspaceAction, checkWorkspaceUrl, normalizeWorkspaceUrl } from './safety.mjs';

export const WORKSPACE_SECRET = WORKSPACE_SECRET_NAME;

export const WORKSPACE_BRIDGE_SCRIPT = String.raw`/*
 * Jarvis Google Workspace Apps Script Bridge
 *
 * Deploy as a Web App at https://script.google.com:
 *   - Execute as: Me
 *   - Who has access: Anyone (required so Jarvis can POST JSON without an OAuth server)
 *   - Optional: enable the Google Tasks API Advanced Service for tasks_list / tasks_create
 *
 * Paste the resulting https://script.google.com/macros/s/.../exec URL into Jarvis
 * under Abilities → Connections → Google Workspace.
 */

function doGet() {
  return jsonResponse({ status: "success", action: "test", data: testConnection() });
}

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    var action = body.action || "";
    var params = body.params || {};

    var handlers = {
      test: testConnection,
      gmail_list_unread: gmailListUnread,
      gmail_search: gmailSearch,
      gmail_read_thread: gmailReadThread,
      gmail_summarize: gmailSummarize,
      gmail_detect_urgent: gmailDetectUrgent,
      gmail_draft_reply: gmailDraftReply,
      gmail_mark_read: gmailMarkRead,
      gmail_archive: gmailArchive,
      gmail_send: gmailSend,
      calendar_get_events: calendarGetEvents,
      calendar_create_event: calendarCreateEvent,
      calendar_update_event: calendarUpdateEvent,
      calendar_delete_event: calendarDeleteEvent,
      drive_list_files: driveListFiles,
      drive_search: driveSearch,
      drive_read_doc: driveReadDoc,
      drive_create_doc: driveCreateDoc,
      drive_rename_file: driveRenameFile,
      drive_move_file: driveMoveFile,
      drive_delete_file: driveDeleteFile,
      sheets_read: sheetsRead,
      sheets_write: sheetsWrite,
      sheets_append: sheetsAppend,
      tasks_list: tasksList,
      tasks_create: tasksCreate,
      tasks_complete: tasksComplete
    };

    if (!Object.prototype.hasOwnProperty.call(handlers, action)) {
      return jsonResponse({ status: "error", error: "Unknown action: " + action });
    }

    var data = handlers[action](params);
    return jsonResponse({ status: "success", action: action, data: data });
  } catch (err) {
    return jsonResponse({ status: "error", error: String(err) });
  }
}

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function testConnection() {
  return {
    message: "Jarvis Google Workspace bridge is running",
    timestamp: new Date().toISOString()
  };
}

function gmailListUnread(params) {
  var max = Math.min(50, Math.max(1, Number(params.limit || 10)));
  var threads = GmailApp.search("is:unread", 0, max);
  return threads.map(function(t) {
    var msgs = t.getMessages();
    var m = msgs[msgs.length - 1];
    return {
      threadId: t.getId(),
      subject: m.getSubject(),
      from: m.getFrom(),
      date: m.getDate()
    };
  });
}

function gmailSearch(params) {
  var q = params.query || "";
  if (params.from) q += " from:" + params.from;
  if (params.subject) q += " subject:(" + params.subject + ")";
  if (params.keyword) q += " " + params.keyword;
  q = q.trim() || "in:inbox";

  var max = Math.min(50, Math.max(1, Number(params.limit || 10)));
  var threads = GmailApp.search(q, 0, max);
  return threads.map(function(t) {
    var msgs = t.getMessages();
    var m = msgs[msgs.length - 1];
    return {
      threadId: t.getId(),
      subject: m.getSubject(),
      from: m.getFrom(),
      snippet: m.getPlainBody().slice(0, 200),
      date: m.getDate()
    };
  });
}

function gmailSummarize(params) {
  var period = String(params.period || "today");
  var query = period === "today" ? "newer_than:1d" : "newer_than:7d";
  var threads = GmailApp.search(query, 0, 20);
  return {
    period: period,
    count: threads.length,
    subjects: threads.map(function(t) { return t.getFirstMessageSubject(); })
  };
}

function gmailDetectUrgent() {
  var threads = GmailApp.search("is:unread (subject:urgent OR subject:asap OR \"high priority\")", 0, 20);
  return threads.map(function(t) {
    var msgs = t.getMessages();
    var m = msgs[msgs.length - 1];
    return {
      threadId: t.getId(),
      subject: m.getSubject(),
      from: m.getFrom(),
      date: m.getDate()
    };
  });
}

function gmailDraftReply(params) {
  if (!params.threadId) throw new Error("threadId is required");
  var thread = GmailApp.getThreadById(params.threadId);
  if (!thread) throw new Error("Thread not found");
  thread.createDraftReply(params.replyText || "");
  return { drafted: true, threadId: params.threadId };
}

function gmailSend(params) {
  if (!params.to) throw new Error("to is required");
  GmailApp.sendEmail(params.to, params.subject || "(No subject)", params.body || "", {
    cc: params.cc || "",
    bcc: params.bcc || ""
  });
  return { sent: true, to: params.to };
}

function calendarGetEvents(params) {
  var cal = CalendarApp.getDefaultCalendar();
  var start = params.timeMin ? new Date(params.timeMin) : new Date();
  var end = params.timeMax ? new Date(params.timeMax) : new Date(Date.now() + 24 * 60 * 60 * 1000);
  var events = cal.getEvents(start, end);
  return events.map(function(e) {
    return {
      id: e.getId(),
      title: e.getTitle(),
      start: e.getStartTime().toISOString(),
      end: e.getEndTime().toISOString(),
      location: e.getLocation()
    };
  });
}

function calendarCreateEvent(params) {
  var cal = CalendarApp.getDefaultCalendar();
  var start = new Date(params.startTime);
  var end = new Date(params.endTime);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) {
    throw new Error("startTime and endTime must be valid dates");
  }
  var event = cal.createEvent(
    params.title || "Untitled Event",
    start,
    end,
    {
      description: params.description || "",
      location: params.location || ""
    }
  );
  return { id: event.getId(), title: event.getTitle(), start: event.getStartTime().toISOString(), end: event.getEndTime().toISOString() };
}

function driveListFiles(params) {
  var limit = Math.min(50, Math.max(1, Number(params.limit || 20)));
  var files = [];
  var iter = DriveApp.getFiles();
  while (iter.hasNext() && files.length < limit) {
    var f = iter.next();
    files.push({ id: f.getId(), name: f.getName(), mimeType: f.getMimeType() });
  }
  return files;
}

function driveReadDoc(params) {
  if (!params.docId) throw new Error("docId is required");
  var doc = DocumentApp.openById(params.docId);
  return { id: params.docId, title: doc.getName(), content: doc.getBody().getText() };
}

function driveCreateDoc(params) {
  var doc = DocumentApp.create(params.title || "Untitled Document");
  if (params.content) doc.getBody().setText(params.content);
  return { id: doc.getId(), title: doc.getName(), url: doc.getUrl() };
}

function driveRenameFile(params) {
  if (!params.fileId) throw new Error("fileId is required");
  var file = DriveApp.getFileById(params.fileId);
  file.setName(params.newName || file.getName());
  return { renamed: true, id: file.getId(), name: file.getName() };
}

function driveMoveFile(params) {
  if (!params.fileId || !params.targetFolderId) throw new Error("fileId and targetFolderId are required");
  var file = DriveApp.getFileById(params.fileId);
  var folder = DriveApp.getFolderById(params.targetFolderId);
  file.moveTo(folder);
  return { moved: true, fileId: file.getId(), folderId: folder.getId() };
}

function driveDeleteFile(params) {
  if (!params.fileId) throw new Error("fileId is required");
  var file = DriveApp.getFileById(params.fileId);
  file.setTrashed(true);
  return { trashed: true, fileId: file.getId() };
}

function sheetsRead(params) {
  if (!params.spreadsheetId) throw new Error("spreadsheetId is required");
  var ss = SpreadsheetApp.openById(params.spreadsheetId);
  var sheet = params.sheetName ? ss.getSheetByName(params.sheetName) : ss.getSheets()[0];
  if (!sheet) throw new Error("Sheet not found");
  var range = params.range || sheet.getDataRange().getA1Notation();
  return sheet.getRange(range).getValues();
}

function sheetsWrite(params) {
  if (!params.spreadsheetId) throw new Error("spreadsheetId is required");
  if (!params.range || typeof params.range !== "string") throw new Error("range is required");
  if (!Array.isArray(params.values) || !params.values.length) throw new Error("values must be a non-empty 2D array");
  var ss = SpreadsheetApp.openById(params.spreadsheetId);
  var sheet = params.sheetName ? ss.getSheetByName(params.sheetName) : ss.getSheets()[0];
  if (!sheet) throw new Error("Sheet not found");
  sheet.getRange(params.range).setValues(params.values);
  return { written: true, range: params.range };
}

function sheetsAppend(params) {
  if (!params.spreadsheetId) throw new Error("spreadsheetId is required");
  var ss = SpreadsheetApp.openById(params.spreadsheetId);
  var sheet = params.sheetName ? ss.getSheetByName(params.sheetName) : ss.getSheets()[0];
  if (!sheet) throw new Error("Sheet not found");
  var rows = Array.isArray(params.values) ? params.values : [];
  rows.forEach(function(row) { sheet.appendRow(row); });
  return { appended: true, rows: rows.length };
}

function requireTasksService() {
  if (typeof Tasks === "undefined") {
    throw new Error("Google Tasks API is not enabled. In Apps Script, open Services (+), add Google Tasks API, and redeploy.");
  }
}

function tasksList(params) {
  requireTasksService();
  var dueMin = params.dueMin ? new Date(params.dueMin) : null;
  var dueMax = params.dueMax ? new Date(params.dueMax) : null;
  var lists = Tasks.Tasklists.list().items || [];
  var out = [];

  lists.forEach(function(list) {
    var tasks = Tasks.Tasks.list(list.id, { showCompleted: false, maxResults: params.limit || 20 }).items || [];
    tasks.forEach(function(t) {
      if (dueMin || dueMax) {
        if (!t.due) return;
        var due = new Date(t.due);
        if (dueMin && due < dueMin) return;
        if (dueMax && due > dueMax) return;
      }
      out.push({ list: list.title, id: t.id, title: t.title, due: t.due || "", notes: t.notes || "" });
    });
  });

  return out;
}

function gmailReadThread(params) {
  if (!params.threadId) throw new Error("threadId is required");
  var thread = GmailApp.getThreadById(params.threadId);
  if (!thread) throw new Error("Thread not found");
  var maxMsgs = Math.min(20, Math.max(1, Number(params.maxMessages || 10)));
  var msgs = thread.getMessages();
  var slice = msgs.slice(Math.max(0, msgs.length - maxMsgs));
  return {
    threadId: thread.getId(),
    subject: thread.getFirstMessageSubject(),
    messageCount: msgs.length,
    messages: slice.map(function(m) {
      return {
        from: m.getFrom(),
        to: m.getTo(),
        date: m.getDate().toISOString(),
        body: String(m.getPlainBody() || "").slice(0, 4000)
      };
    })
  };
}

function gmailMarkRead(params) {
  if (!params.threadId) throw new Error("threadId is required");
  var thread = GmailApp.getThreadById(params.threadId);
  if (!thread) throw new Error("Thread not found");
  thread.markRead();
  return { markedRead: true, threadId: params.threadId };
}

function gmailArchive(params) {
  if (!params.threadId) throw new Error("threadId is required");
  var thread = GmailApp.getThreadById(params.threadId);
  if (!thread) throw new Error("Thread not found");
  thread.moveToArchive();
  return { archived: true, threadId: params.threadId };
}

function calendarUpdateEvent(params) {
  if (!params.eventId) throw new Error("eventId is required");
  var cal = CalendarApp.getDefaultCalendar();
  var event = cal.getEventById(params.eventId);
  if (!event) throw new Error("Event not found");
  if (params.title) event.setTitle(params.title);
  if (params.description !== undefined) event.setDescription(params.description || "");
  if (params.location !== undefined) event.setLocation(params.location || "");
  if (params.startTime && params.endTime) {
    var s = new Date(params.startTime);
    var e = new Date(params.endTime);
    if (isNaN(s.getTime()) || isNaN(e.getTime())) throw new Error("Invalid startTime or endTime");
    event.setTime(s, e);
  }
  return { id: event.getId(), title: event.getTitle(), start: event.getStartTime().toISOString(), end: event.getEndTime().toISOString() };
}

function calendarDeleteEvent(params) {
  if (!params.eventId) throw new Error("eventId is required");
  var cal = CalendarApp.getDefaultCalendar();
  var event = cal.getEventById(params.eventId);
  if (!event) throw new Error("Event not found");
  var title = event.getTitle();
  event.deleteEvent();
  return { deleted: true, id: params.eventId, title: title };
}

function driveSearch(params) {
  if (!params.query) throw new Error("query is required");
  var limit = Math.min(50, Math.max(1, Number(params.limit || 20)));
  var escaped = String(params.query).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  var iter = DriveApp.searchFiles("fullText contains '" + escaped + "' and trashed = false");
  var files = [];
  while (iter.hasNext() && files.length < limit) {
    var f = iter.next();
    files.push({ id: f.getId(), name: f.getName(), mimeType: f.getMimeType() });
  }
  return files;
}

function tasksComplete(params) {
  requireTasksService();
  if (!params.taskId) throw new Error("taskId is required");
  var lists = Tasks.Tasklists.list().items || [];
  var targetListId = params.taskListId || "";
  if (!targetListId) {
    for (var i = 0; i < lists.length; i++) {
      try {
        var found = Tasks.Tasks.get(lists[i].id, params.taskId);
        if (found) { targetListId = lists[i].id; break; }
      } catch (e) {}
    }
  }
  if (!targetListId) throw new Error("Task not found");
  var updated = Tasks.Tasks.patch({ status: "completed" }, targetListId, params.taskId);
  return { completed: true, id: updated.id, title: updated.title || "" };
}

function tasksCreate(params) {
  requireTasksService();
  if (!params.title) throw new Error("title is required");
  var lists = Tasks.Tasklists.list().items || [];
  if (!lists.length) throw new Error("No Google Tasks list found.");
  var task = { title: params.title };
  if (params.notes) task.notes = params.notes;
  if (params.due) task.due = new Date(params.due).toISOString();
  var created = Tasks.Tasks.insert(task, lists[0].id);
  return { id: created.id, title: created.title, list: lists[0].title, due: created.due || "" };
}`;

const clip = (s, n = 8000) => {
  const text = String(s ?? '');
  return text.length > n ? `${text.slice(0, n)}\n…(${text.length - n} more characters)` : text;
};

const SETUP_HELP = 'Google Workspace is not connected yet. Open Abilities → Connections → Google Workspace (or call google_workspace with action "configure") to set up your Apps Script Web App URL.';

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
  if (action === 'gmail_read_thread') {
    const msgs = Array.isArray(data?.messages) ? data.messages : [];
    if (!msgs.length) return `Thread ${data?.threadId || ''} has no messages.`;
    return clip(`Thread: ${data?.subject || '(No subject)'} (${data?.messageCount ?? msgs.length} message(s))\n\n` + msgs.map((m) => `From: ${m.from || 'unknown'} | ${m.date || ''}\n${m.body || ''}`).join('\n\n---\n\n'));
  }
  if (action === 'gmail_mark_read') return `Marked Gmail thread ${data?.threadId || ''} as read.`;
  if (action === 'gmail_archive') return `Archived Gmail thread ${data?.threadId || ''}.`;
  if (action === 'gmail_send') return `Sent email to ${data?.to || 'recipient'}.`;
  if (action === 'calendar_get_events') {
    const events = Array.isArray(data) ? data : [];
    if (!events.length) return 'No calendar events in that window.';
    return events.map((e) => `- ${e.title || 'Untitled'} [id: ${e.id || ''}]: ${e.start || ''} → ${e.end || ''}${e.location ? ` (${e.location})` : ''}`).join('\n');
  }
  if (action === 'calendar_create_event') return `Created calendar event "${data?.title || 'Event'}" (${data?.start || ''} → ${data?.end || ''}).`;
  if (action === 'calendar_update_event') return `Updated calendar event "${data?.title || data?.id || 'Event'}" (${data?.start || ''} → ${data?.end || ''}).`;
  if (action === 'calendar_delete_event') return `Deleted calendar event "${data?.title || data?.id || 'Event'}".`;
  if (action === 'drive_list_files' || action === 'drive_search') {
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
    return tasks.map((t) => `- ${t.title || 'Untitled'} [id: ${t.id || ''}]${t.list ? ` [${t.list}]` : ''}${t.due ? ` (due ${t.due})` : ''}`).join('\n');
  }
  if (action === 'tasks_create') return `Created Google Task "${data?.title || ''}"${data?.list ? ` in ${data.list}` : ''}.`;
  if (action === 'tasks_complete') return `Completed Google Task "${data?.title || data?.id || ''}".`;
  return typeof data === 'string' ? data : JSON.stringify(data);
}

export function createWorkspaceClient({
  secrets,
  fetch: doFetch = (...a) => fetch(...a),
  guard = checkFetch,
  timeoutMs = 25_000,
} = {}) {
  let cachedUrl = null;
  let loaded = false;

  async function init() {
    if (!secrets) { cachedUrl = null; loaded = true; return false; }
    try {
      const saved = await secrets.get(WORKSPACE_SECRET);
      const norm = typeof saved === 'string' ? normalizeWorkspaceUrl(saved) : '';
      cachedUrl = norm || null;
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
    const normalized = normalizeWorkspaceUrl(raw);
    const v = checkWorkspaceUrl(normalized);
    if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
    if (!secrets) throw new Error('Secret store is unavailable.');
    await secrets.set(WORKSPACE_SECRET, normalized);
    cachedUrl = normalized;
    loaded = true;
    return true;
  }

  async function clearUrl() {
    if (secrets) await secrets.delete(WORKSPACE_SECRET).catch(() => {});
    cachedUrl = null;
    loaded = true;
  }

  async function callWithUrl(rawUrl, action, params = {}) {
    const url = normalizeWorkspaceUrl(rawUrl);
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
      const finalUrl = String(res?.url ?? '');
      if (/accounts\.google\.com|ServiceLogin/i.test(finalUrl) || /ServiceLogin|accounts\.google\.com/i.test(text)) {
        throw new Error('Google Apps Script returned a non-JSON response (Google Sign-In page). Redeploy the Web App with "Execute as: Me" and "Who has access: Anyone".');
      }
      if (/Script function not found:\s*doPost/i.test(text)) {
        throw new Error('Google Apps Script returned a non-JSON response: doPost() was not found. Make sure you pasted the full Jarvis bridge script and saved before deploying.');
      }
      if (res.status === 404 || /Page Not Found|Sorry, unable to open the file/i.test(text)) {
        throw new Error('Google Apps Script returned a non-JSON response (404). Check that you copied the complete /exec Web App URL from Deploy → Manage deployments.');
      }
      throw new Error('Google Apps Script returned a non-JSON response. Make sure the Web App deployment has "Who has access" set to "Anyone".');
    }
    if (!res.ok || parsed?.status !== 'success') {
      throw new Error(parsed?.error || `Google Workspace request failed (HTTP ${res.status}).`);
    }
    return parsed.data;
  }

  async function testUrl(raw) {
    return callWithUrl(raw, 'test', {});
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
        'gmail_list_unread', 'gmail_search', 'gmail_read_thread', 'gmail_summarize', 'gmail_detect_urgent', 'gmail_draft_reply', 'gmail_mark_read', 'gmail_archive', 'gmail_send',
        'calendar_get_events', 'calendar_create_event', 'calendar_update_event', 'calendar_delete_event',
        'drive_list_files', 'drive_search', 'drive_read_doc', 'drive_create_doc', 'drive_rename_file', 'drive_move_file', 'drive_delete_file',
        'sheets_read', 'sheets_write', 'sheets_append',
        'tasks_list', 'tasks_create', 'tasks_complete',
      ]),
      limit: z.number().int().min(1).max(50).optional(),
      maxMessages: z.number().int().min(1).max(20).optional(),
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
      eventId: z.string().optional(),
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
      taskId: z.string().optional(),
      taskListId: z.string().optional(),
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
