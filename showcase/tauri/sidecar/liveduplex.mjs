// One Gemini Live Interactions API call (full-duplex audio + 1 FPS live video + async tools over WebSocket v1beta).
// Used for `gemini-live-duplex-1`, where the model listens, sees, thinks, and speaks simultaneously with no rigid turn
// boundaries — starting tool calls before the user finishes speaking. Emits the same event contract as live.mjs
// (`state`, `turn`, `audio`, `audioEnd`, `caption`, `partialHeard`, `toolCall`, `error`).
import { DUPLEX_LIVE_MODEL } from './voicemode.mjs';
import { loadGenAI } from './live.mjs';
import { geminiVoiceLang, resolveGeminiVoice } from './gemini.mjs';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';

export const LIVE_IN_RATE = 16000;
export const LIVE_OUT_RATE = 24000;
export const KEEPALIVE_MS = 100;
export const VIDEO_MIN_INTERVAL_MS = 1000;
export const SILENCE_100MS_B64 = Buffer.alloc(3200).toString('base64'); // 100 ms of 16 kHz s16le mono PCM zeros
const RETRIES = 3;

const b64 = (x) => (typeof x === 'string' ? x : Buffer.from(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength ?? x.length).toString('base64'));
const val = (x) => (typeof x === 'function' ? x() : x);

function reasonFor(text) {
  const s = String(text ?? '');
  if (/api[ _-]?key|permission[ _-]?denied|unauthori[sz]ed|\b40[13]\b/i.test(s)) return 'key';
  if (/quota|resource[ _-]?exhausted|rate[ -]?limit/i.test(s)) return 'quota';
  if (/not found|unsupported|invalid model|model.*not.*available|\b404\b/i.test(s)) return 'unavailable';
  return null;
}

const COMPACT_TOOL_DESCS = {
  act_in_app: "Perform ordered UI or game steps in an app in ONE call (target: 'front', app name, or 'browser'; see_after: true attaches a fresh screenshot for games/canvas). Steps: {do:'click_text', text, near?, button?:'left'|'right'|'middle'|'double'}; {do:'switch_tab', text?, index?}; {do:'fill', field, text, near?}; {do:'choose', field, option}; {do:'hover', text?|id?|x?,y?}; {do:'drag', x, y, to_x, to_y, button?}; {do:'wait_for', text, timeout?}; {do:'click', id, button?}; {do:'scroll', direction:'down'|'up'|'left'|'right', amount?, to_end?, text?, id?}; {do:'key', key, repeat?, interval_ms?}; {do:'key_hold', key|keys, duration_ms?}; {do:'mouse_move', x,y | dx,dy, duration_ms?}; {do:'mouse_hold', button?, x?,y?, duration_ms?}; {do:'type', text}; {do:'click_at', x, y, button?, repeat?, interval_ms?}; {do:'wait', seconds}. Failures return visible controls for immediate recovery.",
  switch_tab: "Switch directly to a browser or app tab by visible title, number (1..N), ordinal ('first', 'second'), or 'last'. Omit tab (or pass 'list') to list all open tabs with numbers and active marker. target defaults to 'front' (auto-falls back to open browser).",
  read_window: "List visible controls (id, role, label, value), screen text, and offscreen text in a window. Needed before act_in_app steps that use numeric ids; not needed for click_text or switch_tab.",
  edit_file: "Edit an existing text file by replacing old_text with new_text, or pass edits: [{old_text, new_text, replace_all?}] to apply multiple atomic replacements in one write.",
  read_file: "Read a text file. Pass optional offset (1-based start line) and limit (line count) to read large files in slices with line numbers.",
  list_files: "List files in a directory. Pass recursive: true and optional max_depth (1..6) to inspect a project tree (skips .git, node_modules, target, dist, build).",
  file_ops: "Manage files cross-platform: mkdir, move, copy, delete (recursive for non-empty dirs), or stat (type, size, mtime).",
  clipboard: "Read ('read') or write ('write' with text) the system clipboard.",
  run_command: "Run a shell command with optional cwd (project directory) and timeout_sec (5..300) and return its output.",
  draw: "Draw rings, arrows, boxes, highlights, or text marks on screen to point out buttons, text, or areas. Pass target text, element bounds, or normalized coords.",
  google_workspace: "Access Gmail, Calendar, Drive, Docs, Sheets, and Tasks via the user's Apps Script Web App bridge. Use action 'configure' to set up once, or 'gmail_list_unread', 'gmail_search', 'calendar_get_events', 'drive_list_files', 'sheets_read', 'tasks_list', etc.",
  open: "Open a URL, search URL, app, file, or folder directly and bring it to front. Prefer this over typing URLs into a browser address bar.",
  find_file: "Find files in Downloads, Desktop, Documents, Pictures, Videos, or OneDrive by name, type, or latest. Pass open: true to launch the file immediately.",
  focus_window: "Bring an open app/window to the front, or maximize, minimize, restore, snap_left, or snap_right it. Launches the app if not open when action is 'focus'.",
  system_control: "Control volume, mute, brightness, battery status, power/lock, close_app, start_app, or quit_jarvis directly.",
  media_control: "Control media playback (play_pause, next, previous, stop) or browser navigation shortcuts (browser_new_tab, browser_reload, browser_next_tab, browser_prev_tab, etc.).",
};

/** Compact tool description for Live modes without stripping step syntax or critical arguments. */
export function compactDesc(name, desc) {
  if (name && Object.prototype.hasOwnProperty.call(COMPACT_TOOL_DESCS, name)) {
    return COMPACT_TOOL_DESCS[name];
  }
  const s = String(desc ?? '');
  if (s.length <= 600) return s;
  const cut = s.slice(0, 600);
  const lastEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('\n'));
  return lastEnd >= 200 ? cut.slice(0, lastEnd + 1).trimEnd() : `${cut.slice(0, 597).trimEnd()}…`;
}

const duplexToolCache = new WeakMap();
/** Converts Jarvis tools into Live Interactions API function tool definitions (memoized per tools array). */
export function liveInteractionTools(tools, { compact = false } = {}) {
  if (!Array.isArray(tools)) return [];
  const sig = `${compact ? 1 : 0}:${tools.length}:${tools[0]?.name ?? ''}:${tools.at(-1)?.name ?? ''}`;
  const hit = duplexToolCache.get(tools);
  if (hit && hit.sig === sig) return hit.out;
  const out = [];
  for (const t of tools) {
    let parameters;
    try { parameters = resolveToolSchema(t); } catch { continue; }
    const description = compact ? compactDesc(t.name, t.description) : t.description;
    out.push({ type: 'function', name: t.name, description, parameters });
  }
  duplexToolCache.set(tools, { sig, out });
  return out;
}

/** Real @google/genai v1beta Live Interactions transport (Node WebSocket). */
export const geminiDuplexConnect = (key, load) => {
  let client = null;
  const getClient = async () => {
    if (client) return client;
    const { GoogleGenAI } = await loadGenAI(load);
    client = new GoogleGenAI({ apiKey: key, apiVersion: 'v1beta' });
    return client;
  };
  return {
    create: async (params) => {
      const ai = await getClient();
      return ai.interactions.create({ ...params, store: false, api_version: 'v1beta' });
    },
    connect: async (id) => {
      const ai = await getClient();
      return ai.interactions.connect(id, { api_version: 'v1beta' });
    },
  };
};

/**
 * Full-duplex session manager. Uses continuous zero-PCM keepalive (required by gemini-live-duplex-1 over WebSocket
 * to prevent 60 s idle disconnects) and 1 FPS video throttling.
 */
export function createLiveDuplex({
  emit,
  key,
  model = DUPLEX_LIVE_MODEL,
  voice,
  voiceOverrides = null,
  onVoiceReject = null,
  language = 'en-US',
  thinkingLevel = 'low',
  systemInstruction = '',
  tools,
  transport,
  connectTimeoutMs = 15_000,
  keepaliveMs = KEEPALIVE_MS,
  videoMinIntervalMs = VIDEO_MIN_INTERVAL_MS,
  retryDelayMs = (attempt) => (attempt <= 1 ? 0 : Math.min(3000, 500 * 2 ** (attempt - 2))),
  now = Date.now,
}) {
  let session = null;
  let interactionId = null;
  let gen = 0;
  let stopped = true;
  let tries = 0;
  let retryTimer = null;
  let keepaliveTimer = null;
  let lastAudioSentAt = 0;
  let lastVideoSentAt = 0;
  let pendingVideo = null;
  let videoTimer = null;
  let turn = 0;
  let audioOut = false;
  let userTurn = true;
  let userText = '';
  let modelText = '';
  const transcripts = new Map(); // transcript_id -> { source, text }
  let allowOverride = true;
  const rejectedVoices = new Set();
  const live = { state: 'closed' };
  const isVoiceReject = (msg) => /voice|prebuilt|invalid_argument|unsupported/i.test(String(msg ?? ''));
  const resolvedOverride = () => {
    if (!allowOverride || !voice) return null;
    const candidate = resolveGeminiVoice(voice, val(voiceOverrides));
    const base = resolveGeminiVoice(voice, null);
    if (!candidate || candidate === base || rejectedVoices.has(candidate)) return null;
    return candidate;
  };
  const usingOverride = () => !!resolvedOverride();
  const markOverrideRejected = () => {
    const bad = resolvedOverride();
    if (bad) {
      rejectedVoices.add(bad);
      try { onVoiceReject?.(bad); } catch {}
    }
    allowOverride = false;
  };

  const setState = (s) => { if (live.state !== s) { live.state = s; emit({ type: 'state', state: s }); } };
  const clearRetry = () => { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } };
  const stopKeepalive = () => { if (keepaliveTimer) { clearInterval(keepaliveTimer); keepaliveTimer = null; } };
  const clearVideoTimer = () => { if (videoTimer) { clearTimeout(videoTimer); videoTimer = null; } pendingVideo = null; };

  const startKeepalive = (g) => {
    stopKeepalive();
    if (!(keepaliveMs > 0)) return;
    lastAudioSentAt = now();
    keepaliveTimer = setInterval(() => {
      if (stopped || g !== gen || !session) return;
      if (now() - lastAudioSentAt >= keepaliveMs) {
        sendEvent({ event_type: 'input.audio.append', data: SILENCE_100MS_B64 });
        lastAudioSentAt = now();
      }
    }, keepaliveMs);
    keepaliveTimer.unref?.();
  };

  function sendEvent(ev) {
    if (!session || stopped) return;
    try {
      const p = session.send(ev);
      if (p?.catch) p.catch(() => {});
    } catch {}
  }

  function flushTurnEnd() {
    if (userText) { emit({ type: 'caption', who: 'user', text: userText, done: true }); userText = ''; }
    if (modelText) { emit({ type: 'caption', who: 'jarvis', text: modelText, done: true }); modelText = ''; }
    if (audioOut) { emit({ type: 'audioEnd', id: `duplex-${turn}` }); audioOut = false; }
    transcripts.clear();
    turn++;
    userTurn = true;
  }

  function hangUp({ complete = false } = {}) {
    stopped = true;
    gen++;
    clearRetry();
    stopKeepalive();
    clearVideoTimer();
    transcripts.clear();
    const s = session;
    session = null;
    if (s) {
      try {
        if (complete && typeof s.complete === 'function') {
          Promise.resolve(s.complete()).catch(() => {}).finally(() => {
            try { s.detach?.(); } catch {}
          });
        } else if (typeof s.detach === 'function') {
          s.detach();
        }
      } catch {}
    }
  }

  function fail(reason, message) {
    hangUp({ complete: false });
    emit({ type: 'error', reason, message: String(message || reason) });
    setState('closed');
  }

  function onServerEvent(ev) {
    tries = 0;
    const type = ev?.event_type;
    if (type === 'output.transcript.start') {
      const source = ev.source === 'user' ? 'user' : 'model';
      transcripts.set(ev.transcript_id, { source, text: '' });
      if (source === 'user' && userTurn) { userTurn = false; emit({ type: 'turn' }); }
      return;
    }
    if (type === 'output.transcript.delta') {
      const entry = transcripts.get(ev.transcript_id);
      if (!entry || !ev.text) return;
      if (entry.source === 'user') {
        const preview = entry.text + ev.text;
        emit({ type: 'partialHeard', text: preview });
        if (ev.transcription_type !== 'interim') {
          if (userTurn) { userTurn = false; emit({ type: 'turn' }); }
          entry.text = preview;
          userText = preview;
          emit({ type: 'caption', who: 'user', text: userText, done: false });
        }
      } else if (ev.transcription_type !== 'interim') {
        entry.text += ev.text;
        modelText = entry.text;
        if (live.state === 'listening') setState('thinking');
        emit({ type: 'caption', who: 'jarvis', text: modelText, done: false });
      }
      return;
    }
    if (type === 'output.transcript.stop') {
      const entry = transcripts.get(ev.transcript_id);
      transcripts.delete(ev.transcript_id);
      if (!entry) return;
      if (entry.source === 'user') {
        if (entry.text) emit({ type: 'caption', who: 'user', text: entry.text, done: true });
        userText = '';
        userTurn = true;
      } else {
        if (entry.text) emit({ type: 'caption', who: 'jarvis', text: entry.text, done: true });
        modelText = '';
      }
      return;
    }
    if (type === 'output.audio.append' && ev.data) {
      audioOut = true;
      setState('speaking');
      emit({ type: 'audio', id: `duplex-${turn}`, rate: LIVE_OUT_RATE, pcm: ev.data, duplex: true });
      return;
    }
    if (type === 'output.audio.stop') {
      if (audioOut) { emit({ type: 'audioEnd', id: `duplex-${turn}` }); audioOut = false; turn++; }
      setState('listening');
      return;
    }
    if (type === 'output.interrupted') {
      if (audioOut) { audioOut = false; turn++; }
      modelText = '';
      transcripts.clear();
      emit({ type: 'interrupted' });
      setState('listening');
      return;
    }
    if (type === 'function_call') {
      setState('thinking');
      emit({
        type: 'toolCall',
        calls: [{ id: ev.call_id, name: ev.name, args: ev.arguments ?? {} }],
      });
      return;
    }
    if (type === 'interaction.status_update') {
      if (ev.status === 'idle') {
        flushTurnEnd();
        setState('listening');
      } else if (ev.status === 'failed') {
        fail('dropped', 'Live Duplex session failed.');
      }
      return;
    }
    if (type === 'interaction.requires_reconnection') {
      if (interactionId) open(true, true);
      return;
    }
    if (type === 'error') {
      const msg = ev.error?.message || ev.message || 'Live Duplex error';
      const why = reasonFor(msg);
      if (why) fail(why, msg);
      else if (interactionId) open(true);
      else fail('dropped', msg);
    }
  }

  async function pump(s, g) {
    try {
      for await (const ev of s.receive()) {
        if (g !== gen || stopped) return;
        onServerEvent(ev);
      }
      if (g === gen && !stopped) {
        if (interactionId) open(true);
        else fail('dropped', 'Live Duplex connection closed.');
      }
    } catch (err) {
      if (g !== gen || stopped) return;
      const why = reasonFor(err?.message);
      if (why) return fail(why, err?.message);
      if (interactionId) open(true);
      else fail('network', err?.message);
    }
  }

  async function withTimeout(promise, label, onLate) {
    if (!(connectTimeoutMs > 0)) return promise;
    let timer;
    let timedOut = false;
    const guarded = onLate
      ? promise.then((val) => {
          if (timedOut) { try { onLate(val); } catch {} }
          return val;
        }, (err) => {
          if (timedOut) return undefined;
          throw err;
        })
      : promise;
    try {
      return await Promise.race([
        guarded,
        new Promise((_, rej) => {
          timer = setTimeout(() => {
            timedOut = true;
            rej(new Error(`Timed out ${label}`));
          }, connectTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function connectNow(g, resuming) {
    const k = val(key);
    if (!k) return fail('key', 'No Gemini key: add one on the keys card');
    const tr = transport ?? geminiDuplexConnect(k);
    try {
      if (!resuming || !interactionId) {
        const declared = val(tools);
        const level = thinkingLevel === 'minimal' ? 'low' : (thinkingLevel || 'low');
        const resolvedLang = val(language);
        const wireVoice = voice ? (resolvedOverride() ?? resolveGeminiVoice(voice, null)) : null;
        const speechLang = resolvedLang === null ? null : (geminiVoiceLang(voice) || resolvedLang);
        const created = await withTimeout(tr.create({
          model,
          system_instruction: val(systemInstruction),
          ...(Array.isArray(declared) && declared.length ? { tools: declared } : {}),
          generation_config: {
            thinking_level: level,
            audio_config: { input_stream: `audio/pcm;rate=${LIVE_IN_RATE}` },
            ...(wireVoice ? { speech_config: [{ voice: wireVoice, ...(speechLang ? { language: speechLang } : {}) }] } : {}),
          },
        }), 'creating Gemini Live Duplex session');
        if (g !== gen || stopped) return;
        interactionId = created?.id;
        if (!interactionId) throw new Error('Gemini Live Duplex returned no interaction id');
      }
      const s = await withTimeout(
        tr.connect(interactionId),
        'connecting to Gemini Live Duplex',
        (late) => { try { late?.detach?.(); } catch {} },
      );
      if (g !== gen || stopped) {
        try { s?.detach?.(); } catch {}
        return;
      }
      session = s;
      startKeepalive(g);
      setState('listening');
      pump(s, g);
    } catch (err) {
      if (g !== gen || stopped) return;
      const why = reasonFor(err?.message);
      if (!resuming && !interactionId && why !== 'key' && why !== 'quota' && usingOverride() && isVoiceReject(err?.message)) {
        markOverrideRejected();
        return connectNow(g, false);
      }
      if (resuming && interactionId && !why) { open(true); return; }
      fail(why ?? 'network', err?.message);
    }
  }

  async function open(resuming, immediate = false) {
    clearRetry();
    stopKeepalive();
    clearVideoTimer();
    if (resuming && ++tries > RETRIES) return fail('dropped', 'The Live Duplex call kept dropping');
    const g = ++gen;
    const old = session;
    session = null;
    try { old?.detach?.(); } catch {}
    if (resuming) flushTurnEnd();
    else setState('connecting');
    if (resuming && !immediate) {
      const delay = typeof retryDelayMs === 'function' ? retryDelayMs(tries) : Number(retryDelayMs) || 0;
      if (delay > 0) {
        retryTimer = setTimeout(() => { retryTimer = null; if (!stopped && g === gen) connectNow(g, resuming); }, delay);
        return;
      }
    }
    await connectNow(g, resuming);
  }

  return Object.assign(live, {
    duplex: true,
    async start() {
      if (!stopped) return;
      stopped = false;
      interactionId = null;
      tries = 0;
      userTurn = true;
      allowOverride = true;
      transcripts.clear();
      await open(false);
    },
    stop() {
      if (stopped) return;
      hangUp({ complete: true });
      setState('closed');
    },
    pushAudio(pcm) {
      if (!session || stopped) return;
      sendEvent({ event_type: 'input.audio.append', data: b64(pcm) });
      lastAudioSentAt = now();
    },
    pushImage(data, mimeType = 'image/jpeg') {
      if (!session || stopped) return;
      const wait = videoMinIntervalMs - (now() - lastVideoSentAt);
      if (wait <= 0) {
        clearVideoTimer();
        lastVideoSentAt = now();
        sendEvent({ event_type: 'input.video.append', mime_type: mimeType, data: b64(data) });
        return;
      }
      pendingVideo = { data, mimeType };
      if (!videoTimer) {
        videoTimer = setTimeout(() => {
          videoTimer = null;
          if (!pendingVideo || !session || stopped) { pendingVideo = null; return; }
          const v = pendingVideo;
          pendingVideo = null;
          lastVideoSentAt = now();
          sendEvent({ event_type: 'input.video.append', mime_type: v.mimeType, data: b64(v.data) });
        }, wait);
        videoTimer.unref?.();
      }
    },
    // gemini-live-duplex-1 rejects mid-session discrete text turns; silently ignore to avoid protocol errors.
    pushNote() {},
    respond(functionResponses) {
      if (!session || stopped) return;
      for (const r of Array.isArray(functionResponses) ? functionResponses : []) {
        const isErr = !!r?.response?.error;
        sendEvent({
          event_type: 'function_result',
          call_id: r.id,
          name: r.name,
          is_error: isErr,
          result: isErr ? { error: String(r.response.error) } : { output: String(r.response?.output ?? '') },
        });
      }
    },
  });
}
