// Feedback and preference learning loop: tracks brief user praise/pushback after actions or proactive alerts,
// adjusts background monitor interrupt thresholds, and supplies a concise preference line for live state.
import path from 'node:path';
import { readJson, writeJson } from './store.mjs';

const POSITIVE_RE = /^(?:yes|yeah|yep|yup|perfect|great(?: job)?|thanks|thank you|thx|awesome|nice|exactly|spot on|brilliant|good job|well done|love it|sounds good|that worked)(?:,?\s+(?:jarvis|thanks|thank you|man|mate|sir))?$/i;
const NEGATIVE_RE = /^(?:no|nope|wrong|stop|cancel|abort|undo|never ?mind|forget it|not that|that'?s wrong|don'?t do that|stop alerting(?: me)?|too noisy|stop interrupting(?: me)?|bad)(?:,?\s+(?:jarvis|please))?$/i;

export function classifyFeedback(text) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 80 || raw.endsWith('?')) return null;
  const clean = raw.replace(/[.!,]+$/g, '').trim();
  if (!clean) return null;
  if (NEGATIVE_RE.test(clean)) return { signal: 'negative', score: -1.0 };
  if (POSITIVE_RE.test(clean)) return { signal: 'positive', score: 1.0 };
  return null;
}

export function createFeedbackLoop({
  dir,
  now = () => Date.now(),
  maxEntries = 500,
  windowMs = 120_000,
} = {}) {
  const file = path.join(dir, 'feedback.json');
  const loaded = readJson(file);
  let entries = Array.isArray(loaded) ? loaded.slice(-maxEntries) : [];

  const persist = () => writeJson(file, entries);

  async function record({ target, category = 'tool', signal, score, utterance = '' }) {
    const cleanTarget = String(target ?? '').trim();
    if (!cleanTarget) return null;
    const item = {
      target: cleanTarget,
      category: String(category || 'tool'),
      signal: signal === 'negative' ? 'negative' : 'positive',
      score: Number(score) || (signal === 'negative' ? -1.0 : 1.0),
      utterance: String(utterance ?? '').slice(0, 100),
      at: now(),
    };
    entries.push(item);
    if (entries.length > maxEntries) entries = entries.slice(-maxEntries);
    await persist();
    return item;
  }

  function observeUserMessage(text, lastAction) {
    if (!lastAction?.target) return null;
    if (now() - (Number(lastAction.at) || 0) > windowMs) return null;
    const cls = classifyFeedback(text);
    if (!cls) return null;
    return record({
      target: lastAction.target,
      category: lastAction.category || 'tool',
      signal: cls.signal,
      score: cls.score,
      utterance: text,
    }).then(() => cls);
  }

  function statsFor(target) {
    let positive = 0;
    let negative = 0;
    let score = 0;
    let count = 0;
    for (const e of entries) {
      if (e.target !== target) continue;
      count++;
      score += Number(e.score) || 0;
      if (e.signal === 'positive') positive++;
      else if (e.signal === 'negative') negative++;
    }
    return { positive, negative, score, count };
  }

  function thresholdOffsetFor(source) {
    const s = statsFor(source);
    if (s.negative >= 2 && s.score <= -4) return 3;
    if (s.negative >= 2 && s.score <= -2) return 2;
    return 0;
  }

  function preferenceSummary() {
    const byTarget = new Map();
    for (const e of entries) {
      const cur = byTarget.get(e.target) ?? { target: e.target, category: e.category, score: 0 };
      cur.score += Number(e.score) || 0;
      byTarget.set(e.target, cur);
    }
    const notable = [...byTarget.values()]
      .filter((t) => Math.abs(t.score) >= 2)
      .sort((a, b) => Math.abs(b.score) - Math.abs(a.score))
      .slice(0, 6);
    if (!notable.length) return '';
    const less = notable.filter((t) => t.score < 0).map((t) => (t.category === 'alert' ? `${t.target} alerts` : t.target));
    const more = notable.filter((t) => t.score > 0).map((t) => (t.category === 'alert' ? `${t.target} alerts` : t.target));
    const parts = [];
    if (less.length) parts.push(`Prefer less of: ${less.join(', ')}`);
    if (more.length) parts.push(`Positive feedback on: ${more.join(', ')}`);
    const out = parts.join('; ');
    return out.length > 300 ? `${out.slice(0, 297)}...` : out;
  }

  async function reset(target) {
    if (target) entries = entries.filter((e) => e.target !== target);
    else entries = [];
    await persist();
  }

  return { record, observeUserMessage, statsFor, thresholdOffsetFor, preferenceSummary, reset };
}
