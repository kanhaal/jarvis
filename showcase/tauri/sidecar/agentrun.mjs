// One background agent, in its own process (forked by agents.mjs): a crash or a heavy task here never slows the chat.
// It talks to the sidecar over Node's IPC channel and exits when the sidecar goes away.
//
// in:  {t:'start', agent, model, content} {t:'reply', id, value} {t:'steer', text} {t:'allow', on}
// out: {t:'beat'} {t:'tick'} {t:'tool', name, detail?} {t:'ui', m} (an operator's {kind:'hands'} overlay message) {t:'turn', usage} {t:'plan', text} {t:'ask', id, question} {t:'ask_cancel', id}
//      {t:'creds', id} {t:'gemini_key', id} {t:'finish', result} {t:'end', ok, error?}
import { Agent } from '@kenkaiiii/gg-agent';
import { pointScale, registerRuntimeModels } from '@kenkaiiii/gg-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { ClaudeCodeAgent } from './claudecode.mjs';
import { CodexAgent } from './codex.mjs';
import { agentEvents } from './agentstream.mjs';
import { createTools, run } from './tools.mjs';
import { createHandsClient } from './handsclient.mjs';
import { guardTools } from './loopguard.mjs';
import { createRagIndex, createRagTools } from './rag.mjs';
import { createEmbedder } from './embeddings.mjs';
import { agentSystem, checkFinish, steersAfterTurn, toolsFor } from './agents.mjs';

const isWorker = typeof process.send === 'function';
let beat = null;
// stdout isn't the app's protocol here, but the sidecar only reads stderr from this process.
if (isWorker) console.log = console.info = (...a) => console.error(...a);
const send = (m, done) => { try { if (process.connected) process.send(m, done); else done?.(); } catch { done?.(); } };

let seq = 0;
const waiting = new Map();
// A question for the sidecar (a yes, credentials); null when the call is cut off.
function request(msg, signal) {
  return new Promise((resolve) => {
    const id = ++seq;
    waiting.set(id, resolve);
    send({ ...msg, id });
    signal?.addEventListener('abort', () => { if (waiting.delete(id)) { send({ t: 'ask_cancel', id }); resolve(null); } }, { once: true });
  });
}

let allow = true, agent = null, route = 'api', started = false, handsClient = null, ragIndex = null;
const queued = [];
function steer(text) {
  const t = `(Message from the user while you work: ${text})`;
  // The API route takes it mid-run; Claude Code and Codex get it as the next turn.
  if (route === 'api' && agent?.running) agent.steer({ role: 'user', content: t });
  else queued.push(t);
}

function end(ok, error) {
  if (beat) clearInterval(beat);
  try { ragIndex?.close?.(); } catch {}
  ragIndex = null;
  try { handsClient?.dispose(); } catch {}
  handsClient = null;
  send({ t: 'end', ok, ...(error ? { error } : {}) }, () => process.exit(0));
}

if (isWorker) {
  process.on('disconnect', () => process.exit(0));
  process.on('message', (m) => {
    if (m?.t === 'start' && !started) { started = true; runAgent(m).catch((e) => end(false, String(e?.message ?? e).slice(0, 300))); }
    else if (m?.t === 'reply') { const r = waiting.get(m.id); waiting.delete(m.id); r?.(m.value ?? null); }
    else if (m?.t === 'steer' && typeof m.text === 'string') steer(m.text.slice(0, 4000));
    else if (m?.t === 'allow') allow = !!m.on;
  });
  beat = setInterval(() => send({ t: 'beat' }), 15_000);
  beat.unref?.();
  send({ t: 'beat' });
}

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const baseOf = (p) => { const s = String(p ?? '').trim(); return s ? path.basename(s.replace(/[\\/]+$/, '')) : ''; };
const hostOf = (u) => { try { return new URL(String(u)).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** Builds a short, secret-safe <= 48-char status line describing the tool call currently executing. */
export function toolHint(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'web_search': return clip(a.query ? `Searching: ${a.query}` : 'Searching web', 48);
    case 'web_fetch': { const h = hostOf(a.url); return clip(h ? `Fetching ${h}` : 'Reading web page', 48); }
    case 'read_file': { const b = baseOf(a.path); return clip(b ? `Reading ${b}` : 'Reading file', 48); }
    case 'write_file': { const b = baseOf(a.path); return clip(b ? `Writing ${b}` : 'Writing file', 48); }
    case 'edit_file': { const b = baseOf(a.path); return clip(b ? `Editing ${b}` : 'Editing file', 48); }
    case 'list_files': return 'Scanning folder';
    case 'search_files': return clip(a.pattern ? `Searching: ${a.pattern}` : 'Searching code', 48);
    case 'find_file': return clip(a.query ? `Finding: ${a.query}` : 'Finding files', 48);
    case 'file_ops': return clip((a.action || a.op) ? `Files: ${a.action || a.op}` : 'Organizing files', 48);
    case 'run_command': return 'Running command';
    case 'search_documents': return clip(a.query ? `Notes: ${a.query}` : 'Searching notes', 48);
    case 'act_in_app': return clip(a.target ? `Acting in ${a.target}` : 'Acting in app', 48);
    case 'read_window': return clip(a.target ? `Reading ${a.target}` : 'Reading window', 48);
    case 'take_screenshot': return 'Viewing screen';
    case 'list_windows': return 'Checking windows';
    case 'switch_tab': return clip(a.tab != null ? `Tab: ${a.tab}` : 'Listing tabs', 48);
    case 'focus_window': return clip(a.target ? `Focusing ${a.target}` : 'Focusing window', 48);
    case 'open': return clip(hostOf(a.target) ? `Opening ${hostOf(a.target)}` : baseOf(a.target) ? `Opening ${baseOf(a.target)}` : 'Opening target', 48);
    case 'clipboard': return 'Using clipboard';
    case 'finish': return 'Finishing up';
    default: return '';
  }
}

// Old images collapse promptly, and old tool results trim on 8-message boundaries so KV prompt caches stay warm.
const sizeOf = (c) => (typeof c === 'string' ? c.length : Array.isArray(c) ? c.reduce((n, p) => n + (p?.type === 'image' ? 6000 : String(p?.text ?? p?.content ?? '').length + JSON.stringify(p?.args ?? '').length), 0) : 0);
const msgSize = (m) => (m.role === 'tool' ? m.content.reduce((n, r) => n + sizeOf(r.content), 0) : sizeOf(m.content));
const hasImage = (c) => Array.isArray(c) && c.some((p) => p?.type === 'image');
const stripOldImages = (c) => (hasImage(c) ? c.map((p) => (p?.type === 'image' ? { type: 'text', text: '[earlier screenshot omitted]' } : p)) : c);
export function trimRun(msgs, budgetChars) {
  const imgKeep = Math.max(2, msgs.length - 4);
  let out = msgs;
  if (msgs.some((m, i) => m.role === 'tool' && i > 1 && i < imgKeep && Array.isArray(m.content) && m.content.some((r) => hasImage(r.content)))) {
    out = msgs.map((m, i) => (m.role === 'tool' && i > 1 && i < imgKeep && Array.isArray(m.content) && m.content.some((r) => hasImage(r.content))
      ? { ...m, content: m.content.map((r) => ({ ...r, content: stripOldImages(r.content) })) }
      : m));
  }
  if (out.reduce((n, m) => n + msgSize(m), 0) <= budgetChars) return out;
  const keepTail = out.length - 12;
  const cut = keepTail >= 8 ? Math.floor(keepTail / 8) * 8 : Math.max(2, keepTail);
  const callNames = new Map();
  for (const m of out) {
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const p of m.content) if (p?.type === 'tool_call' && p.id) callNames.set(p.id, p.name);
    }
  }
  const textOf = (c) => (typeof c === 'string' ? c : (Array.isArray(c) ? c.map((p) => (p?.type === 'image' ? '[earlier screenshot omitted]' : p?.text ?? '')).join('') : ''));
  const keepReads = new Set();
  const readHits = [];
  for (let i = 2; i < cut; i++) {
    const m = out[i];
    if (m.role !== 'tool' || !Array.isArray(m.content)) continue;
    for (let j = 0; j < m.content.length; j++) {
      const r = m.content[j];
      const name = callNames.get(r?.toolCallId);
      if (name === 'read_file' || name === 'read_window') readHits.push(`${i}:${j}`);
    }
  }
  for (const k of readHits.slice(-2)) keepReads.add(k);
  const short = (c, max) => { const t = textOf(c); return t.length > max ? `${t.slice(0, max)}\n…(trimmed to save space; read it again if you need it)` : t; };
  return out.map((m, i) => (m.role === 'tool' && i > 1 && i < cut
    ? { ...m, content: m.content.map((r, j) => ({ ...r, content: short(r.content, keepReads.has(`${i}:${j}`) ? 1200 : 300) })) }
    : m));
}

const firstSentence = (text, max = 88) => {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const m = clean.match(/^(.{12,88}?[.!?])(?:\s|$)/);
  return clip(m ? m[1] : clean, max);
};

const listCreatedFiles = (baseDir, cap = 20) => {
  const root = path.join(baseDir, 'files');
  const out = [];
  const walk = (dir) => {
    if (out.length >= cap) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (out.length >= cap) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'node_modules' && !ent.name.startsWith('.')) walk(full); }
      else if (ent.isFile()) out.push(path.relative(baseDir, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out;
};

async function runAgent({ agent: a, model: md, content }) {
  allow = a.allow !== false;
  route = steersAfterTurn(md.route) ? md.route : 'api';
  let result = null;
  const Fake = process.env.JARVIS_FAKE_AGENT ? (await import(pathToFileURL(process.env.JARVIS_FAKE_AGENT).href)).default : null;

  const CRED_TTL_MS = 4 * 60_000;
  let credCache = null, credInflight = null;
  const getCreds = async ({ fresh = false } = {}) => {
    if (!fresh && credCache && Date.now() - credCache.at < CRED_TTL_MS) return credCache.val;
    if (!fresh && credInflight) return credInflight;
    credInflight = request({ t: 'creds' }).then((val) => {
      if (val?.apiKey) credCache = { at: Date.now(), val };
      return val;
    }).finally(() => { credInflight = null; });
    return credInflight;
  };
  let gemKeyCache = null, gemKeyInflight = null;
  const getGeminiKey = async () => {
    if (gemKeyCache && Date.now() - gemKeyCache.at < CRED_TTL_MS) return gemKeyCache.val;
    if (gemKeyInflight) return gemKeyInflight;
    gemKeyInflight = request({ t: 'gemini_key' }).then((val) => {
      const k = typeof val === 'string' && val ? val : null;
      gemKeyCache = { at: Date.now(), val: k };
      return k;
    }).finally(() => { gemKeyInflight = null; });
    return gemKeyInflight;
  };
  // Overlap initial credential fetch with tool & helper setup.
  if (route === 'api' && !Fake) getCreds().catch(() => {});

  if (a.type === 'operator' && process.env.JARVIS_HANDS) {
    const bin = process.env.JARVIS_HANDS;
    handsClient = createHandsClient({
      bin,
      runOneShot: (args, opts) => (bin.endsWith('.mjs') ? run(process.execPath, [bin, ...args], opts) : run(bin, args, opts)),
    });
    try { handsClient.warm?.(); } catch {}
  }

  const { tools: all } = createTools({
    // The overlay hears an operator take the cursor (and where each step lands), as it does for the chat's own act_in_app.
    allowActions: () => allow, allowOpen: a.type === 'operator', ui: (m) => { if (m?.kind === 'hands') send({ t: 'ui', m }); }, openUrl: () => {}, onCommitments: () => {}, showList: () => {}, fmtWhen: (ms) => new Date(ms).toLocaleString(),
    commitmentsText: () => '', userName: a.userName || 'The user', workdir: a.dir, own: a.dir, readOnly: () => a.readOnly ?? [], pointScale: () => pointScale(md.model ?? ''),
    handsClient, fastActions: () => true,
    // Its whole job is one request (nothing here starts a new one), so a yes covers one risky click, never the rest of the run.
    rememberAllow: false,
    ask: (opts, signal) => request({ t: 'ask', question: String(opts?.placeholder ?? '').slice(0, 300) }, signal).then((yes) => (yes ? 'yes' : null)),
    // web_search's side search runs on Anthropic when signed in there, else native Gemini Google Search grounding, else keyless engines.
    sideSearch: async () => {
      if (md.provider === 'anthropic') {
        if (route === 'claude-code') return { cc: md.cc, cwd: a.dir };
        const c = await getCreds();
        return c?.apiKey ? { apiKey: c.apiKey, baseUrl: md.baseUrl } : null;
      }
      if (md.provider === 'gemini') {
        const c = await getCreds();
        if (c?.apiKey) return { geminiApiKey: c.apiKey, ...(md.baseUrl ? { geminiBaseUrl: md.baseUrl } : {}) };
      }
      const gk = await getGeminiKey();
      return gk ? { geminiApiKey: gk } : null;
    },
  });

  const extraTools = [];
  if (a.ragDir) {
    try {
      const embedder = createEmbedder({
        resolveCreds: async () => {
          try {
            if (md.provider === 'gemini') {
              const c = await getCreds();
              if (c?.apiKey) return { provider: 'gemini', apiKey: c.apiKey };
            }
            const gk = await getGeminiKey();
            if (gk) return { provider: 'gemini', apiKey: gk };
            if (md.provider === 'openai') {
              const c = await getCreds();
              if (c?.apiKey && !c.accountId) return { provider: 'openai', apiKey: c.apiKey, baseUrl: md.baseUrl };
            }
          } catch {}
          return null;
        },
      });
      ragIndex = createRagIndex({ dir: a.ragDir, home: os.homedir(), embedder });
      const ragSearch = createRagTools({
        rag: ragIndex,
        defaultDirs: () => [a.context?.secondBrain].filter(Boolean),
        home: os.homedir(),
      }).find((t) => t.name === 'search_documents');
      if (ragSearch) extraTools.push(ragSearch);
    } catch {}
  }

  const tools = [
    ...guardTools([...toolsFor(a.type, all), ...extraTools]),
    {
      name: 'plan', description: 'Say what you are doing now, in one short line (under 60 characters). It shows on your row in the corner of their screen. Call it at the start of each new stage.',
      parameters: z.object({ now: z.string().min(1).max(120) }),
      execute: async ({ now }) => { send({ t: 'plan', text: String(now).replace(/\s+/g, ' ').trim().slice(0, 60) }); return 'ok'; },
    },
    {
      name: 'finish', description: `Report the result, once, when the work is done (or can't be done). outcome: one plain sentence under 90 characters. report: what you found or did, plain text under 4,000 characters, answer first${a.returns === 'answer' ? ' (required: it is passed on to them)' : ' (optional)'}. place: the folder, file or http(s) web address you worked on, if any. files: what they should open, paths from your folder (files/…), each with a few words on what it is. needs_you: under 70 characters, only if they must do something. Then stop.`,
      parameters: z.object({ outcome: z.string(), report: z.string().optional(), place: z.string().optional(), files: z.array(z.object({ path: z.string(), what: z.string().optional() })).max(20).optional(), needs_you: z.string().optional() }),
      execute: async (args) => {
        const r = checkFinish(args, { dir: a.dir, deliverTo: a.deliverTo, returns: a.returns });
        if (r.error) throw new Error(r.error);
        result = r.result;
        send({ t: 'finish', result });
        return { content: 'Saved: that is what they see. You are done; stop now and write nothing more.', endRun: true };
      },
    },
  ];
  if (md.modelInfo) registerRuntimeModels([md.modelInfo]);
  const ctl = new AbortController();
  const budget = (md.budget ?? 100_000) * 3.6;
  const common = {
    model: md.model, system: agentSystem(a.type, { dir: a.dir, userName: a.userName, deliverTo: a.deliverTo, returns: a.returns, context: a.context }), tools, maxTurns: a.maxTurns ?? 160,
    thinking: md.thinking ?? undefined, signal: ctl.signal, priorMessages: [], transformContext: (msgs) => trimRun(msgs, budget),
  };
  if (Fake) agent = new Fake({ ...common, provider: md.provider });
  else if (route === 'claude-code') agent = new ClaudeCodeAgent({ ...common, executable: md.cc.executable, env: md.cc.env, cwd: a.dir });
  // Codex runs headless with our tools served to it over MCP (codex.mjs); md.codex is the CLI to run.
  // Types that make or move files (the Builder, Writer, Tidier) may let Codex write in their folder while actions are
  // allowed (checked again for every turn, so turning actions off mid-run reaches the next one); researchers and
  // operators stay read-only.
  else if (route === 'codex') agent = new CodexAgent({ ...common, codex: md.codex, cwd: a.dir, write: () => allow && (a.type === 'maker' || a.type === 'organizer') });
  else {
    agent = new Agent({
      ...common, provider: md.provider, maxTurnExtensions: 0, baseUrl: md.baseUrl, transportSessionId: a.id ? `jarvis-agent-${a.id}` : undefined,
      resolveCredentials: async () => {
        const c = await getCreds();
        if (!c?.apiKey) throw new Error(c?.error || 'No sign-in for this model.');
        return { apiKey: c.apiKey, ...(c.accountId !== undefined ? { accountId: c.accountId } : {}) };
      },
    });
  }

  let lastTick = 0, outOfTurns = false, turnText = '', lastText = '', turnHadTool = false;
  const tick = () => { const n = Date.now(); if (n - lastTick > 5000) { lastTick = n; send({ t: 'tick' }); } };
  const once = async (input) => {
    for await (const e of agentEvents(agent.prompt(input))) {
      if (e.type === 'text_delta') {
        if (typeof e.delta === 'string') turnText += e.delta;
        else if (typeof e.text === 'string') turnText += e.text;
        tick();
      }
      else if (e.type === 'thinking_delta' || e.type === 'toolcall_delta') tick();
      else if (e.type === 'tool_call_start') {
        turnHadTool = true;
        send({ t: 'tool', name: e.name, detail: toolHint(e.name, e.args) });
      }
      else if (e.type === 'tool_call_end') tick();
      else if (e.type === 'server_tool_call') {
        turnHadTool = true;
        send({ t: 'tool', name: 'web_search', detail: 'Searching web' });
      }
      else if (e.type === 'turn_end') {
        const t = turnText.trim();
        if (!turnHadTool && t && (t.length >= 20 || !lastText)) lastText = t;
        turnText = '';
        turnHadTool = false;
        const u = e.usage ?? {};
        send({ t: 'turn', usage: { in: (u.inputTokens ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0), out: u.outputTokens ?? 0 } });
      }
      else if (e.type === 'max_turns') outOfTurns = true;
      else if (e.type === 'error') throw e.error;
    }
  };
  await once(content);
  // Claude Code and Codex have no mid-run steering: what was said meanwhile is the next turn.
  while (queued.length && !outOfTurns && !result) await once(queued.splice(0).join('\n'));
  if (!result && !outOfTurns) await once('(You stopped without calling finish. Call finish now with what you made. If you couldn\'t make it, finish with an outcome that says so in plain words.)');
  if (!result) {
    // Auto-salvage created files or final answer text if the model forgot finish or ran out of turns.
    const finalText = (turnText.trim().length >= 20 ? turnText.trim() : '') || lastText || turnText.trim();
    if (a.returns === 'files') {
      const found = listCreatedFiles(a.dir, 20);
      if (found.length) {
        const salvaged = checkFinish(
          { outcome: firstSentence(finalText, 88) || 'Finished with created files.', files: found.map((rel) => ({ path: rel })) },
          { dir: a.dir, deliverTo: a.deliverTo, returns: a.returns },
        );
        if (salvaged.result) result = salvaged.result;
      }
    } else if (a.returns === 'answer' && finalText.length >= 20) {
      const salvaged = checkFinish(
        { outcome: firstSentence(finalText, 88) || 'Completed answer.', report: finalText.slice(0, 4000) },
        { dir: a.dir, deliverTo: a.deliverTo, returns: a.returns },
      );
      if (salvaged.result) result = salvaged.result;
    }
    if (result) send({ t: 'finish', result });
  }
  if (result) return end(true);
  end(false, outOfTurns ? `Used all its ${common.maxTurns} turns` : 'Ended without a result');
}
