/*
 * Jarvis Google Workspace Apps Script Bridge
 *
 * Adapted (MIT License) from pranithvelar/Jarvis (apps_script/velar_bridge.gs)
 * and pranithvelar/jarvis_experiment (apps_script/workspace_bridge.gs).
 *
 * Deploy as a Web App at https://script.google.com:
 *   - Execute as: Me
 *   - Who has access: Anyone (required so Jarvis can POST JSON without an OAuth server)
 *   - Optional: enable the Google Tasks API Advanced Service for tasks_list / tasks_create
 *
 * Paste the resulting https://script.google.com/macros/s/.../exec URL into Jarvis
 * when prompted by google_workspace (action: "configure").
 */

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    var action = body.action || "";
    var params = body.params || {};

    var handlers = {
      test: testConnection,
      gmail_list_unread: gmailListUnread,
      gmail_search: gmailSearch,
      gmail_summarize: gmailSummarize,
      gmail_detect_urgent: gmailDetectUrgent,
      gmail_draft_reply: gmailDraftReply,
      gmail_send: gmailSend,
      calendar_get_events: calendarGetEvents,
      calendar_create_event: calendarCreateEvent,
      drive_list_files: driveListFiles,
      drive_read_doc: driveReadDoc,
      drive_create_doc: driveCreateDoc,
      drive_rename_file: driveRenameFile,
      drive_move_file: driveMoveFile,
      drive_delete_file: driveDeleteFile,
      sheets_read: sheetsRead,
      sheets_write: sheetsWrite,
      sheets_append: sheetsAppend,
      tasks_list: tasksList,
      tasks_create: tasksCreate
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
}
