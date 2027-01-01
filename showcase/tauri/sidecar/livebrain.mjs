// Jarvis's own brain inside a Gemini Live call (live.mjs): the same prompt Classic builds, plus a few lines for talking
// out loud, and the same tools. The tools are declared to Gemini here, in one place, and every call Gemini makes runs
// through that tool's own execute, so Allow prompts, allowActions, skipAllow and read-only folders work as in Classic.
// Everything else (the hotkey, playback, captions, the panel) stays with the caller, which hears it through emit():
// every live.mjs event except toolCall/toolCancel (handled here), plus
//   {type:'tool', id, name, args}      a tool started (args as Gemini sent them)
//   {type:'toolEnd', id, name, ok, output}  it finished (ok false: it failed, was refused or was cancelled); output: its
//                                      answer's text or error (none when cancelled)
// A cancelled call (they cut in) is aborted and gets no answer. A picture in a tool's result (a screenshot) goes into
// the call as an image, its text as the answer. news() holds a background agent's report until the call is quiet.
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { unknownToolMessage } from '@kenkaiiii/gg-agent';
import { createLive, val } from './live.mjs';
import { compactDesc, createLiveDuplex, liveInteractionTools } from './liveduplex.mjs';
import { liveThinkingOf } from './voicemode.mjs';
import { SLOW_TOOLS } from './tools.mjs';

export const PRIMARY_LANGUAGE = 'English';
export const EXTRA_LANGUAGES = ['Hindi', 'French', 'Arabic', 'Japanese', 'Malayalam'];

export const LIVE_GUIDANCE = `You're in a live voice call: everything you say is heard out loud, the moment you say it, and they can cut in any time. Talk like on the phone: one to three short sentences, plain words, contractions. No markdown, lists, emoji, links, code, file paths, or any spoken or written stage directions, bracketed cues, or parenthesized tags like [happy], [warm], (warm), (calm), or *chuckles*: convey emotion purely through your vocal tone, never say or output cue words. Name the site, file or app instead. Before anything slow (the web, a page, the screen, an app, a command), say a short beat like "On it, one sec." and keep talking with them while it runs. When a result comes back, tell them briefly. Never say you don't know something about them before looking it up with your tools (their second brain, if they have one). Languages: ${PRIMARY_LANGUAGE} is the primary language, with ${EXTRA_LANGUAGES.slice(0, -1).join(', ')}, and ${EXTRA_LANGUAGES.at(-1)} as supplementary languages — recognize and pick up speech or code-switching in any of these languages immediately. Reply in the language they're speaking and keep that one language for the whole call unless they switch: never switch because a bit of audio was unclear or sounded foreign, only when they clearly switch themselves. If you're not sure, use English. For hard reasoning, math, coding, debugging, or multi-step planning, call deep_think so your frontier brain works through it while you keep talking.`;

const VISION_GUIDANCE = `\nLive screen vision is active: you receive a continuous 1 FPS view of their desktop. Act directly with act_in_app or answer what you see without calling take_screenshot first unless tiny text requires a higher-resolution crop.`;
const DUPLEX_GUIDANCE = `\nFull-duplex mode is active: start clear actions right away even before the user finishes speaking, keep spoken acknowledgements ultra-brief (a few words), and adapt instantly if they redirect you mid-task.`;
const SKYDIVE_GUIDANCE = `\nSpeed mode is active: for desktop, system, media, scroll, shortcut, tab, window, file, or open commands, call the tool IMMEDIATELY with ZERO pre-tool spoken filler (do NOT say "On it" or "One sec" first), then confirm in 1 to 4 words. To switch browser/app tabs (by name, number, ordinal, or "last"), call switch_tab directly (omit tab to list all open tabs). For multi-step UI tasks (search + click + fill + wait + submit), chain all ordered steps into a single act_in_app call: click_text ranks interactive controls first and uses UIA with automatic OCR fallback (supports button:'right'|'middle'|'double'), switch_tab/hover/drag/wait_for/key_hold/mouse_move/mouse_hold can be used as steps (with repeat/interval_ms and see_after: true for games/canvas apps). For coding, use list_files (recursive), edit_file (batch edits), file_ops, and run_command (cwd/timeout_sec). For texting, check contacts and clipboard, then use open + act_in_app for desktop apps (WhatsApp, Discord, Telegram, Signal, Slack, Teams) or send_whatsapp/telegram_bot when explicitly configured. For iterative tasks, enumerate items up front, verify each step/error, adapt immediately from returned visible controls instead of repeating a failing call, and complete every item. To find or open any user file (PDF, document, image, video, download), call find_file with open: true directly instead of hunting in File Explorer. To switch to or launch an app, call focus_window or open once (never call open or start_app twice for the same app, and never take a screenshot just to confirm an app opened). Follow the user's exact request literally and autonomously without inventing unasked messaging, calling, or detour actions. Only speak a short beat before genuinely slow web searches, shell commands, or background agents. When they say they're going to play a game without naming one, ask crisply which game they'd like to launch; once they name a game, call launch_game immediately to start the game and its companion apps together. For current weather, call get_weather right away (omit location to auto-detect). For latest news or current events, call get_news with open_in_browser: true (unless gaming or asked not to) so their browser pulls up the search while you deliver a concise spoken summary.`;

const declCache = new WeakMap();
/** The tools as Live function declarations: [{functionDeclarations}] for the session's config.tools (memoized per tools array). */
export function liveDeclarations(tools, slow = SLOW_TOOLS, { compact = false } = {}) {
  if (!Array.isArray(tools)) return [{ functionDeclarations: [] }];
  const slowKey = slow ? [...slow].sort().join(',') : '';
  const sig = `${compact ? 1 : 0}:${slowKey}:${tools.length}:${tools[0]?.name ?? ''}:${tools.at(-1)?.name ?? ''}`;
  const hit = declCache.get(tools);
  if (hit && hit.sig === sig) return hit.out;
  const functionDeclarations = [];
  for (const t of tools) {
    let schema;
    try { schema = resolveToolSchema(t); } catch { continue; } // unconvertible schema: left out
    const description = compact ? compactDesc(t.name, t.description) : t.description;
    functionDeclarations.push({ name: t.name, description, parametersJsonSchema: schema, ...(slow.has(t.name) ? { behavior: 'NON_BLOCKING' } : {}) });
  }
  const out = [{ functionDeclarations }];
  declCache.set(tools, { sig, out });
  return out;
}

const stripNulls = (v) => (Array.isArray(v) ? v.map(stripNulls)
  : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)])) : v);
const parse = (tool, args) => {
  try { return tool.parameters.parse(args); } catch (first) {
    try { return tool.parameters.parse(stripNulls(args)); } catch { throw first; }
  }
};

// A chosen speech language (a locale like 'ar-SA'), as a prompt line; '' for 'auto'.
export const langLine = (code) => {
  if (!code || code === 'auto') return '';
  let name = code;
  try { name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code; } catch {}
  return `\nThey've set their language to ${name}: reply in it unless they speak another.`;
};

/**
 * tools: the tool array (or a function returning it, read on every connect and call). system: a function returning the
 * prompt Classic would send (personality, memory, second brain, focus, crew). The rest goes to createLive (key, model,
 * voice, connect). speechLang: 'auto' or a locale like 'ar-SA' (a value or a function, read on every connect); a locale
 * is named in the prompt. Native-audio Live models take their language from the conversation and the system
 * instruction (the Live API guide), so it isn't sent as speechConfig.languageCode.
 */
export function createLiveBrain({
  emit, tools, system, slow = SLOW_TOOLS, speechLang = 'auto',
  duplex = false, liveVision = false, fastActions = false, dedupeTool = null, thinkingLevel, duplexTransport, ...liveOpts
}) {
  const running = new Map(); // call id → { ac, name }
  const held = []; // agent news waiting for a quiet moment
  const liveSlow = fastActions ? new Set([...slow].filter((n) => !['system_control', 'media_control', 'list_windows', 'open', 'find_file', 'focus_window', 'switch_tab', 'list_files', 'read_file', 'launch_game'].includes(n))) : slow;
  const quiet = () => live.state === 'listening' && !running.size;
  const flush = () => { while (held.length && quiet()) live.pushNote(held.shift()); };
  const buildSystem = () => `${val(system) ?? ''}\n\n${LIVE_GUIDANCE}${liveVision ? VISION_GUIDANCE : ''}${duplex ? DUPLEX_GUIDANCE : ''}${fastActions ? SKYDIVE_GUIDANCE : ''}${langLine(val(speechLang))}`;
  const onLiveEvent = (e) => {
    if (e.type === 'toolCall') return batch(e.calls);
    if (e.type === 'toolCancel') return e.ids.forEach((id) => running.get(id)?.ac.abort());
    emit(e);
    if (e.type === 'state') flush();
  };
  const live = duplex
    ? createLiveDuplex({
        ...liveOpts,
        language: () => {
          const sl = val(speechLang);
          return (!sl || sl === 'auto') ? null : sl;
        },
        transport: duplexTransport,
        thinkingLevel: liveThinkingOf({ liveThinking: thinkingLevel }, true),
        systemInstruction: buildSystem,
        tools: () => liveInteractionTools(val(tools), { compact: !!fastActions }),
        emit: onLiveEvent,
      })
    : createLive({
        ...liveOpts,
        // Keep speechConfig.languageCode unset so native-audio Live recognizes English + Hindi/French/Arabic/Japanese/Malayalam cleanly.
        voiceLang: null,
        thinkingLevel: liveThinkingOf({ liveThinking: thinkingLevel }, false),
        systemInstruction: buildSystem,
        tools: () => liveDeclarations(val(tools), liveSlow, { compact: !!fastActions }),
        emit: onLiveEvent,
      });

  const SEQUENTIAL_TOOLS = new Set(['open', 'focus_window', 'switch_tab', 'act_in_app', 'write_file', 'edit_file', 'file_ops', 'clipboard', 'run_command']);
  const isSequentialCall = (call) => {
    if (SEQUENTIAL_TOOLS.has(call.name)) return true;
    const t = val(tools)?.find?.((x) => x.name === call.name);
    return t?.executionMode === 'sequential';
  };
  let seqTail = Promise.resolve();

  // Parallel calls in one turn are answered together, one toolResponse per kind once the last of that kind is done:
  // one per result made her answer once per result. The quick (blocking) ones and the slow (NON_BLOCKING) ones go
  // separately, so a slow one never holds back what Gemini is waiting on. Sequential calls still run strictly in
  // arrival order across both groups via seqTail so e.g. [open, act_in_app] never race. toolEnd fires as the answer
  // goes out. A cancelled call is dropped at once (its tool may ignore the abort) and gets no answer.
  function batch(calls) {
    const entries = calls.map((call) => {
      if (!isSequentialCall(call)) return { call, waitFor: null, release: null };
      const waitFor = seqTail;
      let release;
      seqTail = new Promise((res) => { release = res; });
      return { call, waitFor, release };
    });
    for (const group of [entries.filter((e) => !liveSlow.has(e.call.name)), entries.filter((e) => liveSlow.has(e.call.name))]) {
      if (group.length) answer(group);
    }
  }
  async function answer(group) {
    const done = (await Promise.all(group.map(run))).filter(Boolean);
    for (const { id, name, ok, response } of done) emit({ type: 'toolEnd', id, name, ok, output: response.output ?? response.error });
    if (done.length) live.respond(done.map(({ id, name, response }) => ({ id, name, response })));
    flush();
  }

  async function run({ call: { id, name, args }, waitFor, release }) {
    const ac = new AbortController();
    running.set(id, { ac, name });
    const cancelled = new Promise((res) => ac.signal.addEventListener('abort', () => {
      running.delete(id);
      flush();
      res(null);
    }, { once: true }));
    try {
      if (waitFor) {
        await Promise.race([waitFor, cancelled]);
        if (ac.signal.aborted) {
          emit({ type: 'toolEnd', id, name, ok: false });
          return null;
        }
      }
      emit({ type: 'tool', id, name, args });
      const hit = dedupeTool?.(name, args);
      if (hit) {
        running.delete(id);
        flush();
        return { id, name, ok: true, response: { output: `Already done locally (${hit.label}). Confirm briefly in 1 to 3 words.` } };
      }
      const work = (async () => {
        let response, ok = false;
        try {
          const tool = val(tools).find((t) => t.name === name);
          if (!tool) throw new Error(unknownToolMessage(name, val(tools).map((t) => t.name)));
          const raw = await tool.execute(parse(tool, args), { signal: ac.signal, toolCallId: id });
          const content = typeof raw === 'string' ? raw : raw?.content ?? '';
          const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
          for (const b of parts) if (b.type === 'image' && !ac.signal.aborted) live.pushImage(b.data, b.mediaType);
          const text = parts.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
          response = { output: text };
          ok = true;
        } catch (err) {
          response = { error: err?.message || String(err) };
        }
        running.delete(id);
        if (ac.signal.aborted) flush();
        return ac.signal.aborted ? null : { id, name, ok, response };
      })();
      const r = await Promise.race([work, cancelled]);
      if (!r) emit({ type: 'toolEnd', id, name, ok: false });
      return r;
    } finally {
      if (release) {
        if (waitFor && ac.signal.aborted) waitFor.then(release, release);
        else release();
      }
    }
  }

  function cancelActiveTools(reason = 'Cancelled by user.') {
    const entries = [...running.entries()];
    running.clear();
    const responses = [];
    for (const [id, { ac, name }] of entries) {
      ac.abort();
      if (duplex) responses.push({ id, name, response: { error: reason } });
    }
    if (responses.length) live.respond(responses);
    flush();
    return entries.length;
  }

  return {
    duplex: !!duplex,
    get state() { return live.state; },
    start: () => live.start(),
    stop() {
      live.stop();
      held.length = 0;
      const controllers = [...running.values()];
      running.clear();
      for (const { ac } of controllers) ac.abort();
    },
    cancelActiveTools,
    /** True when nothing is going on in the call: she isn't talking or thinking and no tool is running. */
    quiet,
    /** A background agent's news (newsDesk's enqueue text): into the call now if quiet, else at the next quiet moment. */
    news(text) { held.push(String(text)); flush(); },
    pushNote(text) { live.pushNote(text); },
    pushAudio: (pcm) => live.pushAudio(pcm),
    pushImage: (data, mimeType) => live.pushImage(data, mimeType),
  };
}
