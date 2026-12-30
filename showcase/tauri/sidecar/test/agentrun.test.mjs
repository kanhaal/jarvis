// A background agent end to end: the real worker (agentrun.mjs) in its own process, driven by a scripted model
// (test/fakeagent.mjs), managed by agents.mjs in a temp JARVIS_DATA_DIR. Run: npm test
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-agentrun-')));
// The worker's home is the temp folder too, so nothing it does can reach the real one.
process.env.HOME = process.env.USERPROFILE = tmp;
process.env.JARVIS_DATA_DIR = path.join(tmp, 'data');
process.env.JARVIS_FAKE_AGENT = fileURLToPath(new URL('./fakeagent.mjs', import.meta.url));
process.env.FAKE_LOG = path.join(tmp, 'fake.log');
const { agentsRoot, createAgents } = await import('../agents.mjs');
const { checkOpen, checkRead, checkWrite } = await import('../safety.mjs');

// A fake hands helper for the operator: every window read and act shows the same window, which never changes.
const handsFake = path.join(tmp, 'hands.mjs');
fs.writeFileSync(handsFake, `import fs from 'node:fs'; const a = process.argv.slice(2);
const win = { id: 7, app: 'Chrome', title: 'Cards', bounds: [0, 0, 800, 600] };
let o = { ok: true, window: win };
if (a[0] === 'act') o = { ok: true, done: JSON.parse(a[1]).steps.map((s) => s.do), window: win, controls: [{ role: 'button', label: 'Video +' }], texts: [] };
if (a[0] === 'capture') { fs.writeFileSync(a[1], 'x'); o = { ok: true, file: a[1], window: win, pixels: [800, 600] }; }
console.log(JSON.stringify(o));
`);
process.env.JARVIS_HANDS = handsFake;

const events = [], handsUi = [];
let onEnd = null;
const mgr = createAgents({
  fork, root: agentsRoot(), userName: 'Ken', home: tmp, runner: fileURLToPath(new URL('../agentrun.mjs', import.meta.url)), safety: { checkRead, checkWrite, checkOpen },
  config: { model: async () => ({ provider: 'anthropic', model: 'fake', route: 'api' }), creds: async () => ({}), allowActions: () => true, image: () => null, open: async () => {}, reveal: async () => {} },
  ui: (m) => {
    if (m.kind === 'hands') return handsUi.push(m);
    const { e } = m;
    events.push(e);
    // The yes from the row's Allow button.
    if (e.type === 'ask') setTimeout(() => mgr.answer(e.agent.id, true), 50);
    if (e.type === 'done' || e.type === 'fail' || e.type === 'gone') onEnd?.(e);
  },
});
// The next agent's end (done, failed or stopped), within 20 s.
const ended = () => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`no result in 20 s: ${JSON.stringify(events.map((e) => e.type))}`)), 20_000);
  onEnd = (e) => { clearTimeout(t); onEnd = null; resolve(e); };
});
const done = ended();
const a = await mgr.start({ type: 'maker', title: 'Dog brand landing page', brief: 'Make a landing page for Woof Co.' });
const end = await done;
const log = fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

assert.equal(end.type, 'done', `${end.agent.reason}\n${JSON.stringify(log, null, 1)}`);
assert.deepEqual(log.filter((l) => l.isError), [], 'every tool call worked');
assert.equal(a.dir, path.join(tmp, 'data', 'Jarvis', 'Agents', a.folder), 'its folder is under JARVIS_DATA_DIR');
// What the model was given: its brief, only its tools, a prompt about its folder.
assert.match(log[0].prompt, /Brief from Ken:\nMake a landing page for Woof Co\./);
assert.deepEqual([...log[0].tools].sort(), ['edit_file', 'file_ops', 'find_file', 'finish', 'git_info', 'list_files', 'plan', 'read_file', 'run_command', 'search_files', 'web_fetch', 'web_search', 'write_file']);
assert.ok(log[0].system.includes(`Your folder is ${a.dir}.`));
// It asked once (the command), not for overwriting its own file.
const asks = events.filter((e) => e.type === 'ask');
assert.equal(asks.length, 1);
assert.match(asks[0].agent.ask.question, /^Run `node -e "require\('fs'\)\.writeFileSync\('work\/scratch/);
assert.ok(events.some((e) => e.type === 'update' && e.agent.step === 'Writing the page'), 'its progress line reached the row');
// The folder: what it made, its scratch, its record.
assert.equal(fs.readFileSync(path.join(a.dir, 'files', 'index.html'), 'utf8'), '<h1>Woof Co</h1>');
assert.ok(fs.existsSync(path.join(a.dir, 'work', 'scratch.txt')), 'run_command ran in its folder');
assert.ok(fs.statSync(path.join(a.dir, 'inputs')).isDirectory());
assert.deepEqual(end.agent.result.files, [{ name: 'index.html', rel: 'files/index.html', what: 'the page', dir: false }]);
assert.equal(end.agent.result.outcome, 'Made a one-page site for Woof Co.');
assert.match(fs.readFileSync(path.join(a.dir, 'history.md'), 'utf8'), /^## Run 1 · \d{4}-\d\d-\d\d \d\d:\d\d · done\nAsked: Make a landing page for Woof Co\.\nOutcome: Made a one-page site for Woof Co\.\nFiles: files\/index\.html \(the page\)\n/);
const state = JSON.parse(fs.readFileSync(path.join(a.dir, '.agent.json'), 'utf8'));
assert.equal(state.state, 'done');
assert.deepEqual(state.tokens, { in: 500, out: 50 });
assert.equal(state.turns, 5);
assert.match(fs.readFileSync(path.join(agentsRoot(), 'Agents', 'index.md'), 'utf8'), / · Dog brand landing page · .+ · asked: Make a landing page for Woof Co\. · done: Made a one-page site for Woof Co\.\n$/);
assert.ok(!fs.existsSync(path.join(tmp, 'work')), 'nothing landed in the home folder');
assert.deepEqual(mgr.news().map((n) => [n.id, n.kind]), [[a.id, 'done']], 'its result is news for the chat');

// Asked to find something out: a report back to the chat, where it looked, and no files.
process.env.FAKE_LOG = path.join(tmp, 'fake-answer.log');
const doneB = ended();
const b = await mgr.start({ type: 'researcher', title: 'Latest LLM releases', brief: 'Find out the latest LLM releases.' });
const endB = await doneB;
const logB = fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
assert.equal(endB.type, 'done', `${endB.agent.reason}\n${JSON.stringify(logB, null, 1)}`);
assert.match(logB[0].system, /Ken wants an answer, not a file/);
assert.deepEqual(logB.filter((l) => l.isError).map((l) => l.result), ['report is missing: they asked for an answer, so write what you found or did (answer first, plain text, under 4,000 characters).'], 'told what it got wrong, once');
assert.deepEqual(endB.agent.result.files, []);
assert.deepEqual(endB.agent.result.place, { kind: 'url', name: 'example.com' });
assert.deepEqual(fs.readdirSync(path.join(b.dir, 'files')), [], 'no file made just to have one');
assert.ok(fs.existsSync(path.join(b.dir, 'work', 'notes.md')), 'its notes stay in work/');
assert.match(fs.readFileSync(path.join(b.dir, 'history.md'), 'utf8'), /Outcome: GPT-6 and Claude 6 came out this week\.\nReport: GPT-6 and Claude 6 both came out this week\.\nSources: https:\/\/example\.com\/news\nPlace: https:\/\/example\.com\/news\n/);
assert.match(await mgr.report(b.id), /Report: GPT-6 and Claude 6/, 'agent_report has the report');
assert.equal(mgr.news().find((n) => n.id === b.id).report, 'GPT-6 and Claude 6 both came out this week.\nSources: https://example.com/news');
// An operator, handed a long task in other apps from a Live call: the chat's own screen tools, the loop guard on
// them, the overlay told while it acts, and a report back.
process.env.FAKE_LOG = path.join(tmp, 'fake-operator.log');
const doneC = ended();
const c = await mgr.start({ type: 'operator', title: 'YouTube info cards', brief: 'Add the five cards from the doc to the video.' });
const endC = await doneC;
const logC = fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
assert.equal(endC.type, 'done', `${endC.agent.reason}\n${JSON.stringify(logC, null, 1)}`);
assert.deepEqual([...logC[0].tools].sort(), ['act_in_app', 'clipboard', 'find_file', 'finish', 'focus_window', 'list_files', 'list_windows', 'open', 'plan', 'read_file', 'read_window', 'search_files', 'switch_tab', 'take_screenshot', 'web_fetch', 'web_search']);
const acts = logC.filter((l) => l.name === 'act_in_app');
assert.deepEqual(acts.slice(0, 4).map((l) => l.isError), [false, false, false, true], 'the fourth identical scroll is refused');
// Regression: the operator's tools never start a new request, so one Allow on a Send used to cover every later Send in
// that app for the rest of the job (up to 30 minutes). Each risky click there asks.
assert.deepEqual(acts.slice(4).map((l) => l.isError), [false, false], 'both sends ran after a yes');
assert.equal(events.filter((e) => e.type === 'ask' && e.agent.id === c.id && /Click "Send"/.test(e.agent.ask?.question ?? '')).length, 2, 'each Send in the job asked');
assert.match(acts[3].result, /nothing changed after 3 tries: stop, take_screenshot/);
// Screenshots go through the hands helper on macOS and Windows; on Linux the app takes them, so an agent can't (and Live
// never offers an operator there: its line needs the helper).
if (['darwin', 'win32'].includes(process.platform)) assert.equal(logC.find((l) => l.name === 'take_screenshot').isError, false, 'it can look at the screen');
assert.ok(handsUi.some((m) => m.on === true) && handsUi.at(-1).on === false, 'the overlay heard it take and give back the cursor');
assert.equal(mgr.news().find((n) => n.id === c.id).report, 'The list behind the Cards window does not scroll; open Video + first.');
assert.equal(c.returns, 'answer');
// finish returns endRun: true so gg-agent exits without another LLM round trip.
assert.equal(log.find((l) => l.name === 'finish')?.result?.endRun, true, 'finish signals endRun: true');
// One operator at a time: two would fight over the same mouse and keys.
{
  const doneD = ended();
  await mgr.start({ type: 'operator', title: 'One', brief: 'Do the first thing in Chrome.' });
  await assert.rejects(mgr.start({ type: 'operator', title: 'Two', brief: 'Do another thing in Chrome.' }), /already working on the screen/);
  await doneD;
}

// Worker unit tests: toolHint, cache-friendly trimRun (image collapse + 8-msg block alignment), ragDir search_documents, find_file allowOpen=false.
{
  const { toolHint, trimRun } = await import('../agentrun.mjs');
  assert.equal(toolHint('web_search', { query: 'hello world' }), 'Searching: hello world');
  assert.equal(toolHint('web_fetch', { url: 'https://www.example.com/path?secret=1' }), 'Fetching example.com');
  assert.equal(toolHint('read_file', { path: '/a/b/notes.md' }), 'Reading notes.md');
  assert.equal(toolHint('run_command', { command: 'echo secret=abc' }), 'Running command', 'never leaks command text');
  assert.ok(toolHint('web_search', { query: 'x'.repeat(80) }).length <= 48);

  const imgMsg = { role: 'tool', content: [{ type: 'tool_result', toolCallId: 's', content: [{ type: 'image', mediaType: 'image/png', data: 'AAAA' }] }] };
  const txtMsg = (n) => ({ role: 'tool', content: [{ type: 'tool_result', toolCallId: `t${n}`, content: 'x'.repeat(500) }] });
  const hist = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'go' }, imgMsg, ...Array.from({ length: 18 }, (_, i) => txtMsg(i))];
  const trimmedImgs = trimRun(hist, 1_000_000);
  assert.equal(trimmedImgs[2].content[0].content[0].text, '[earlier screenshot omitted]', 'old images collapse even under budget');
  assert.equal(trimmedImgs[2].content[0].content[0].type, 'text');
  const trimmedBudget = trimRun(hist, 1000);
  const trimmedBudget2 = trimRun([...hist, txtMsg(99)], 1000);
  // floor((21-12)/8)*8 = 8 and floor((22-12)/8)*8 = 8 -> identical prefix across 8-message blocks.
  assert.deepEqual(trimmedBudget.slice(0, 8), trimmedBudget2.slice(0, 8), 'trimRun aligns prefix cutoff to 8-message block');
  assert.match(trimmedBudget[3].content[0].content, /trimmed to save space/);
  assert.equal(trimmedBudget[10].content[0].content.length, 500, 'messages past block cutoff remain intact');

  // find_file with allowOpen: false blocks opening GUI windows.
  const { createTools } = await import('../tools.mjs');
  const { tools: noOpenTools } = createTools({
    allowActions: () => true, allowOpen: false, ui: () => {}, ask: async () => false, openUrl: () => {}, onCommitments: () => {},
    showList: () => {}, fmtWhen: String, commitmentsText: () => '', userName: 'Ken', workdir: tmp,
  });
  await assert.rejects(noOpenTools.find((t) => t.name === 'find_file').execute({ query: 'foo', open: true }), /open: false/);
}

// Context with ragDir exposes search_documents to non-operator workers and closes SQLite cleanly on exit.
{
  const ragDir = path.join(tmp, 'rag-data');
  const notesDir = path.join(tmp, 'notes');
  fs.mkdirSync(ragDir, { recursive: true });
  fs.mkdirSync(notesDir, { recursive: true });
  fs.writeFileSync(path.join(notesDir, 'guide.md'), 'Calibration torque is 42 Nm.');
  process.env.FAKE_LOG = path.join(tmp, 'fake-rag.log');
  const mgrRag = createAgents({
    fork, root: path.join(tmp, 'rag-root'), userName: 'Ken', home: tmp, runner: fileURLToPath(new URL('../agentrun.mjs', import.meta.url)), safety: { checkRead, checkWrite, checkOpen },
    config: {
      model: async () => ({ provider: 'anthropic', model: 'fake', route: 'api' }),
      creds: async () => ({}), allowActions: () => true, image: () => null, open: async () => {}, reveal: async () => {},
      context: () => ({ os: 'Linux', secondBrain: notesDir, front: 'Editor', facts: ['Prefers concise replies'], ragDir }),
    },
    ui: (m) => {
      if (m.kind === 'hands') return;
      if (m.e.type === 'ask') setTimeout(() => mgrRag.answer(m.e.agent.id, true), 30);
      if (['done', 'fail', 'gone'].includes(m.e.type)) onEnd?.(m.e);
    },
  });
  const doneR = ended();
  await mgrRag.start({ type: 'maker', title: 'RAG maker', brief: 'Make a page.' });
  const endR = await doneR;
  assert.equal(endR.type, 'done', endR.agent?.reason);
  const logR = fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(logR[0].tools.includes('search_documents'), 'worker receives search_documents when ragDir is passed');
  assert.match(logR[0].system, /Environment & context:/);
  assert.match(logR[0].system, /Prefers concise replies/);
  mgrRag.stopAll();
}

// Auto-salvage: when a worker stops without calling finish, created files or final text are salvaged cleanly.
{
  const salvageAgent = path.join(tmp, 'salvage-agent.mjs');
  fs.writeFileSync(salvageAgent, `import fs from 'node:fs'; import path from 'node:path';
export default class SalvageAgent {
  constructor(o) { this.o = o; }
  steer() {}
  prompt() {
    const o = this.o;
    const isAns = /wants an answer, not a file/.test(o.system);
    async function* run() {
      if (isAns) {
        yield { type: 'text_delta', delta: 'The answer is 42. Verified across two official documentation sources.' };
        yield { type: 'turn_end', usage: { inputTokens: 10, outputTokens: 10 } };
      } else {
        const dir = o.system.match(/Your folder is (.+?)\\.\\s/)[1];
        fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'files', 'salvaged.html'), '<h1>Saved</h1>');
        yield { type: 'tool_call_start', toolCallId: 't1', name: 'write_file', args: { path: 'files/salvaged.html' } };
        yield { type: 'turn_end', usage: { inputTokens: 10, outputTokens: 10 } };
        yield { type: 'text_delta', delta: 'Built salvaged.html successfully.' };
        yield { type: 'turn_end', usage: { inputTokens: 10, outputTokens: 10 } };
      }
      return { message: { role: 'assistant', content: [] }, totalTurns: 1, totalUsage: {} };
    }
    const g = run();
    return { [Symbol.asyncIterator]: () => g, then: (a, b) => Promise.resolve({}).then(a, b) };
  }
}
`);
  const prevFake = process.env.JARVIS_FAKE_AGENT;
  process.env.JARVIS_FAKE_AGENT = salvageAgent;
  try {
    const doneS1 = ended();
    await mgr.start({ type: 'maker', title: 'Salvage files', brief: 'Build a page.' });
    const endS1 = await doneS1;
    assert.equal(endS1.type, 'done', `files salvaged: ${endS1.agent?.reason}`);
    assert.equal(endS1.agent.result.files[0]?.name, 'salvaged.html');

    const doneS2 = ended();
    await mgr.start({ type: 'researcher', title: 'Salvage answer', brief: 'Find the answer.' });
    const endS2 = await doneS2;
    assert.equal(endS2.type, 'done', `answer salvaged: ${endS2.agent?.reason}`);
    assert.match(endS2.agent.result.outcome, /The answer is 42/);
    assert.equal(mgr.news().find((n) => n.id === endS2.agent.id)?.report, 'The answer is 42. Verified across two official documentation sources.');
  } finally {
    process.env.JARVIS_FAKE_AGENT = prevFake;
  }
}

mgr.stopAll();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('agentrun tests: passed');
