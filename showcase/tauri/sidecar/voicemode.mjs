// Voice mode: how Jarvis talks. 'classic' is on-device speech-to-text, the text brain, then text-to-speech; 'live' is a
// Gemini Live call (speech to speech). Stored in config as voiceMode; read at startup, flipped from Settings.
export const VOICE_MODES = ['classic', 'live'];
export const DEFAULT_VOICE_MODE = 'live';
export const DEFAULT_LIVE_MODEL = 'gemini-live-1';
export const LEGACY_LIVE_MODEL = 'gemini-3.8-live';
export const DUPLEX_LIVE_MODEL = 'gemini-live-duplex-1';
export const LIVE_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high'];

// The active mode: 'classic' when explicitly set, else the default ('live').
export const voiceModeOf = (config) => (config?.voiceMode === 'classic' ? 'classic' : DEFAULT_VOICE_MODE);

// Sets the mode; false (nothing changed) for a value that is not a mode.
export function setVoiceMode(config, mode) {
  if (!VOICE_MODES.includes(mode)) return false;
  config.voiceMode = mode;
  return true;
}

// Active Live model: Duplex 1 when enabled, else configured model (upgrading legacy default to Gemini Live 1).
export function liveModelOf(config) {
  if (config?.liveDuplex === true) return DUPLEX_LIVE_MODEL;
  const m = typeof config?.liveModel === 'string' ? config.liveModel.trim() : '';
  return m && m !== LEGACY_LIVE_MODEL ? m : DEFAULT_LIVE_MODEL;
}

// Validated thinking level: Duplex 1 rejects 'minimal', so missing/'minimal' maps to 'low' in Duplex mode.
export function liveThinkingOf(config, duplex = false) {
  const raw = typeof config?.liveThinking === 'string' ? config.liveThinking.trim().toLowerCase() : '';
  const level = LIVE_THINKING_LEVELS.includes(raw) ? raw : 'minimal';
  if (duplex && level === 'minimal') return 'low';
  return level;
}

// Upgrades saved legacy default ('gemini-3.8-live') to 'gemini-live-1'. Returns true if modified.
export function migrateLiveModel(config) {
  if (config && config.liveModel === LEGACY_LIVE_MODEL) {
    config.liveModel = DEFAULT_LIVE_MODEL;
    return true;
  }
  return false;
}

// The Gemini Live voice: the one in config, else the Gemini voice the current look speaks in (closest to Jarvis today).
export const liveVoiceOf = (config, lookVoice) => config?.liveVoice || lookVoice;

// Picks the Live voice (setup's reply step in Live); false (nothing changed) for a name not in the prebuilt list.
export function setLiveVoice(config, voice, voices) {
  if (!voices.some((v) => v.id === voice)) return false;
  config.liveVoice = voice;
  return true;
}
