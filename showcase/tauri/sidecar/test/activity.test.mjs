import assert from 'node:assert/strict';
import { createActivity, describe } from '../activity.mjs';

// Plain words, and never a path, command or search text.
assert.deepEqual(describe('read_file', { path: '/Users/ken/Secret Plans/notes.md' }), ['Reading notes.md', 'Read notes.md']);
assert.deepEqual(describe('run_command', { command: 'rm -rf ~/x' }), ['Running a command', 'Ran a command']);
assert.deepEqual(describe('web_fetch', { url: 'https://www.example.com/a?token=1' }), ['Opening example.com', 'Read example.com']);
assert.deepEqual(describe('search_files', { pattern: 'password' }), ['Searching your files', 'Searched your files']);
assert.deepEqual(describe('take_screenshot', { target: 'screen' }), ['Looking at your screen', 'Looked at your screen']);
assert.deepEqual(describe('take_screenshot', { target: 'Safari' }), ['Looking at Safari', 'Looked at Safari']);
assert.deepEqual(describe('open', { target: 'https://github.com/x' }), ['Opening github.com', 'Opened github.com']);
assert.deepEqual(describe('list_files', { dir: 'C:\\Users\\ken\\Desktop\\' }), ['Looking in Desktop', 'Looked in Desktop']);
assert.equal(describe('plan_steps', {}), null);
assert.deepEqual(describe('draw', { beats: [{ say: 'Here', marks: [] }] }), ['Drawing on your screen', 'Drew on your screen']);
assert.deepEqual(describe('draw', { edit: [{ do: 'clear' }] }), ['Changing the drawing', 'Changed the drawing']);
assert.equal(describe('point_at', {}), null, 'the old pointing tool is gone');
// Looking at a picture before labelling it: never the search words, only the site for a link.
assert.deepEqual(describe('see_photo', { query: 'Acoustic guitar' }), ['Looking at a picture', 'Looked at a picture']);
assert.deepEqual(describe('see_photo', { url: 'https://upload.wikimedia.org/x/guitar.jpg?sig=1' }), ['Looking at a picture on upload.wikimedia.org', 'Looked at a picture on upload.wikimedia.org']);
{
  const a = createActivity();
  a.handoff('Book the flights to Rome for next Friday morning, window seats, and the hotel');
  assert.equal(a.recent[0].text, 'Handed off: Book the flights to Rome for next Friday morning, window se…');
}
assert.equal(describe('web_fetch', { url: 'not a url' })[1], 'Read a page');

// The recent list: newest first, capped; failures say so; "doing" is the tool still running.
let t = 0;
const a = createActivity({ max: 3, now: () => ++t });
a.asked('what is on my calendar today and can you move the standup to 10am please, thanks so much buddy');
assert.equal(a.recent[0].kind, 'ask');
assert.ok(a.recent[0].text.length <= 80 && a.recent[0].text.endsWith('…'));
assert.equal(a.start('1', 'web_search', {}), 'Searching the web');
assert.equal(a.doing(), 'Searching the web');
a.end('1', false);
assert.equal(a.doing(), null);
assert.equal(a.recent[0].text, 'Searched the web');
a.start('2', 'read_file', { path: '/a/b.txt' }); a.end('2', true);
assert.equal(a.recent[0].text, "Couldn't finish: read b.txt");
assert.equal(a.recent[0].kind, 'bad');
a.start('3', 'forget_fact', {}); a.end('3', false);
assert.equal(a.recent.length, 3);
assert.deepEqual(a.recent.map((r) => r.text), ['Forgot it', "Couldn't finish: read b.txt", 'Searched the web']);
assert.equal(a.start('4', 'plan_steps', {}), null);
a.start('5', 'web_search', {}); a.stopped(); assert.equal(a.doing(), null);
// Regression: a screenshot cut off by Stop never reported back, so its tag stayed up on every later request.
{
  const b = createActivity();
  b.start('s1', 'take_screenshot', { target: 'CapCut' }); b.start('p1', 'plan_steps', {}); b.start('r1', 'read_window', {});
  b.end('r1', false);
  assert.equal(b.doing(), 'Looking at CapCut', 'a tool with no line never hides the one still running');
  assert.deepEqual(b.stopped(), ['s1', 'p1'], 'the ones that never finished, so their tags can be ended');
  assert.equal(b.doing(), null);
  assert.deepEqual(b.stopped(), [], 'nothing left after');
}
assert.deepEqual(describe('system_control', { action: 'battery' }), ['Checking battery', 'Checked battery']);
assert.deepEqual(describe('system_control', { action: 'volume_set', level: 40 }), ['Adjusting volume', 'Adjusted volume']);
assert.deepEqual(describe('system_control', { action: 'brightness_up' }), ['Adjusting brightness', 'Adjusted brightness']);
assert.deepEqual(describe('system_control', { action: 'wifi_status' }), ['Checking Wi-Fi', 'Updated Wi-Fi']);
assert.deepEqual(describe('system_control', { action: 'bluetooth_off' }), ['Checking Bluetooth', 'Updated Bluetooth']);
assert.deepEqual(describe('system_control', { action: 'start_app', app: 'Spotify' }), ['Starting Spotify', 'Started Spotify']);
assert.deepEqual(describe('system_control', { action: 'close_app', app: 'Spotify' }), ['Closing Spotify', 'Closed Spotify']);
assert.deepEqual(describe('system_control', { action: 'quit_app', app: 'Chrome' }), ['Closing Chrome', 'Closed Chrome']);
assert.deepEqual(describe('system_control', { action: 'quit_jarvis' }), ['Quitting Jarvis', 'Quit Jarvis']);
assert.deepEqual(describe('system_control', { action: 'lock' }), ['Running a system control', 'Updated system setting']);
assert.deepEqual(describe('get_weather', { location: 'secret address' }), ['Checking the weather', 'Checked the weather']);
assert.deepEqual(describe('media_control', { action: 'play_pause' }), ['Controlling media', 'Controlled media']);
assert.deepEqual(describe('run_workflow', { name: 'coding' }), ['Running coding', 'Ran coding']);
assert.deepEqual(describe('manage_workflow', { action: 'save' }), ['Updating workflows', 'Updated workflows']);
assert.deepEqual(describe('google_workspace', { action: 'gmail_send', to: 'secret@example.com', body: 'private' }), ['Checking Gmail', 'Used Gmail']);
assert.deepEqual(describe('google_workspace', { action: 'calendar_get_events' }), ['Checking Calendar', 'Used Calendar']);
assert.deepEqual(describe('google_workspace', { action: 'drive_list_files' }), ['Checking Drive', 'Used Drive']);
assert.deepEqual(describe('google_workspace', { action: 'sheets_read' }), ['Checking Sheets', 'Used Sheets']);
assert.deepEqual(describe('google_workspace', { action: 'tasks_list' }), ['Checking Tasks', 'Used Tasks']);
assert.deepEqual(describe('google_workspace', { action: 'configure' }), ['Connecting Google Workspace', 'Updated Google Workspace']);
assert.deepEqual(describe('background_events', { action: 'list' }), ['Checking background alerts', 'Checked background alerts']);
assert.deepEqual(describe('contacts', { action: 'find', query: 'Alice', phone: '+97312345678' }), ['Checking contacts', 'Updated contacts']);
assert.deepEqual(describe('send_whatsapp', { action: 'send', to: 'Alice', message: 'secret text' }), ['Sending a WhatsApp message', 'Sent a WhatsApp message']);
assert.deepEqual(describe('send_whatsapp', { action: 'draft', to: 'Alice', message: 'hi' }), ['Opening WhatsApp', 'Updated WhatsApp']);
assert.deepEqual(describe('telegram_bot', { action: 'start' }), ['Updating Telegram bot', 'Updated Telegram bot']);
assert.deepEqual(describe('trigger_webhook', { name: 'n8n-flow', payload: '{"secret":1}' }), ['Triggering n8n-flow', 'Triggered n8n-flow']);
assert.deepEqual(describe('manage_webhook', { action: 'server_start' }), ['Updating webhooks', 'Updated webhooks']);
assert.deepEqual(describe('index_documents', { folder: '~/Docs' }), ['Indexing local documents', 'Indexed local documents']);
assert.deepEqual(describe('search_documents', { query: 'secret' }), ['Searching your documents', 'Searched your documents']);
assert.deepEqual(describe('camera_snapshot', {}), ['Taking a camera snapshot', 'Took a camera snapshot']);
console.log('activity tests: passed');
