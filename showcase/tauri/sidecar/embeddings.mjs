// Hybrid embedding helpers for SQLite FTS5 + semantic RAG and long-term fact recall.
// Zero external dependencies: supports Gemini (gemini-embedding-001), OpenAI (text-embedding-3-small),
// and a deterministic offline signed-hash vector fallback (localEmbed).

export const DEFAULT_EMBED_DIM = 256;
export const LOCAL_EMBED_MODEL = 'local-hash-256';
const STOP = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'into', 'about', 'what',
  'when', 'where', 'which', 'will', 'would', 'could', 'should', 'can', 'does',
]);

function stemSimple(word) {
  const w = String(word ?? '').toLowerCase();
  if (w.length < 4 || !/^[a-z]+$/.test(w)) return w;
  let s = w;
  if (s.length >= 5 && (s.endsWith('ies') || s.endsWith('ied'))) s = `${s.slice(0, -3)}y`;
  else if (s.length >= 7 && s.endsWith('tion')) s = s.slice(0, -3);
  else if (s.length >= 6 && s.endsWith('ing')) {
    s = s.slice(0, -3);
    if (s.length >= 3 && s.at(-1) === s.at(-2) && !'lsz'.includes(s.at(-1))) s = s.slice(0, -1);
  } else if (s.length >= 5 && s.endsWith('ed')) {
    s = s.slice(0, -2);
    if (s.length >= 3 && s.at(-1) === s.at(-2) && !'lsz'.includes(s.at(-1))) s = s.slice(0, -1);
  } else if (s.length >= 5 && /(?:ch|sh|x|z|s)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length >= 4 && s.endsWith('s') && !/(?:ss|us|is)$/.test(s)) s = s.slice(0, -1);
  if (s.length >= 5 && s.endsWith('e') && !/[aeiouy]/.test(s.at(-2))) s = s.slice(0, -1);
  return s;
}

/** L2-normalizes a vector into a Float32Array (returns a zero vector if norm is 0). */
export function l2Normalize(vec) {
  const n = vec?.length ?? 0;
  const out = new Float32Array(n);
  if (!n) return out;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = Number(vec[i]) || 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 0 && Number.isFinite(norm)) {
    const inv = 1 / norm;
    for (let i = 0; i < n; i++) out[i] *= inv;
  } else {
    out.fill(0);
  }
  return out;
}

/** Serializes a Float32Array (or array-like) to a little-endian Buffer for SQLite BLOB storage. */
export function packVector(vec) {
  const arr = vec instanceof Float32Array ? vec : new Float32Array(vec ?? []);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

/** Safely reads a Float32Array back from a SQLite Buffer/Uint8Array with arbitrary byteOffset. */
export function unpackVector(buf) {
  if (!buf || !buf.byteLength || buf.byteLength % 4 !== 0) return new Float32Array(0);
  if (buf.byteOffset % 4 === 0) return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const copy = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  return new Float32Array(copy.buffer);
}

/** Cosine similarity (dot product) for L2-normalized Float32Arrays; returns 0 on empty/mismatched vectors. */
export function cosineSim(a, b) {
  if (!a || !b || !a.length || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Number.isFinite(dot) ? dot : 0;
}

function hashPair(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return [h1 >>> 0, h2 >>> 0];
}

function addFeature(out, key, weight, dim) {
  const [h1, h2] = hashPair(key);
  const idx = h1 % dim;
  const sign = (h2 & 1) === 0 ? 1 : -1;
  out[idx] += sign * weight;
}

/** Deterministic offline signed-hash projection embedding (0 ms, 0 network). */
export function localEmbed(text, dim = DEFAULT_EMBED_DIM) {
  const out = new Float32Array(dim);
  const lower = String(text ?? '').toLowerCase();
  const toks = (lower.match(/\p{L}[\p{L}\p{N}_'-]{1,}|\d{2,}/gu) ?? []).filter((t) => !STOP.has(t));
  if (!toks.length) return out;
  const stems = [];
  for (const t of toks) {
    addFeature(out, `t:${t}`, 1.5, dim);
    const st = stemSimple(t);
    stems.push(st);
    addFeature(out, `s:${st}`, 1.2, dim);
    if (t.length >= 4 && /^[a-z0-9]+$/.test(t)) {
      const padded = `^${t}$`;
      for (let i = 0; i + 3 <= padded.length; i++) {
        addFeature(out, `g:${padded.slice(i, i + 3)}`, 0.5, dim);
      }
    }
  }
  for (let i = 0; i + 1 < stems.length; i++) {
    addFeature(out, `b:${stems[i]}_${stems[i + 1]}`, 1.4, dim);
  }
  return l2Normalize(out);
}

/** Reciprocal Rank Fusion across multiple ranked id lists: [{ ids, weight }]. */
export function reciprocalRankFusion(lists, { k = 60 } = {}) {
  const scores = new Map();
  for (const list of lists ?? []) {
    const ids = list?.ids ?? [];
    const weight = Number(list?.weight ?? 1);
    if (!weight || !ids.length) continue;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + i + 1));
    }
  }
  return scores;
}

const COOLDOWN_MS = 60_000;
const LRU_LIMIT = 128;

/** Creates a rate-limited neural embedder using Gemini (gemini-embedding-001) or OpenAI (text-embedding-3-small). */
export function createEmbedder({
  resolveCreds,
  fetchImpl = globalThis.fetch,
  dim = DEFAULT_EMBED_DIM,
  maxBatch = 20,
  timeoutMs = 4000,
} = {}) {
  const queryCache = new Map();
  let cooldownUntil = 0;

  const modelIdFor = (creds) => {
    if (!creds?.apiKey || !creds?.provider) return null;
    if (creds.provider === 'gemini') return `gemini-embedding-001:${dim}`;
    if (creds.provider === 'openai') return `text-embedding-3-small:${dim}`;
    return null;
  };

  const getCached = (key) => {
    if (!queryCache.has(key)) return undefined;
    const val = queryCache.get(key);
    queryCache.delete(key);
    queryCache.set(key, val);
    return val;
  };

  const setCached = (key, val) => {
    if (queryCache.has(key)) queryCache.delete(key);
    queryCache.set(key, val);
    if (queryCache.size > LRU_LIMIT) {
      const oldest = queryCache.keys().next().value;
      queryCache.delete(oldest);
    }
  };

  let lastModel = null;
  const safeCreds = async () => {
    if (!resolveCreds || Date.now() < cooldownUntil || typeof fetchImpl !== 'function') return null;
    try {
      const c = await resolveCreds();
      const id = modelIdFor(c);
      if (!id) return null;
      lastModel = id;
      return c;
    } catch {
      return null;
    }
  };
  async function activeModel() {
    const c = await safeCreds();
    return c ? modelIdFor(c) : null;
  }

  const postJson = async (url, headers, body, ms) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.max(100, ms));
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      if (res.status === 429 || res.status === 401 || res.status === 403) {
        cooldownUntil = Date.now() + COOLDOWN_MS;
        return null;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      if (err?.name !== 'AbortError' && err?.name !== 'TimeoutError') {
        cooldownUntil = Date.now() + COOLDOWN_MS;
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  async function embedQuery(text, opts = {}) {
    const clean = String(text ?? '').trim().slice(0, 2000);
    if (!clean) return null;
    const creds = await safeCreds();
    if (!creds) return null;
    const model = modelIdFor(creds);
    const cacheKey = `${model}|${clean}`;
    const hit = getCached(cacheKey);
    if (hit) return { vector: hit, model };
    const ms = opts.timeoutMs ?? timeoutMs;

    let raw = null;
    if (creds.provider === 'gemini') {
      const data = await postJson(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent',
        { 'x-goog-api-key': creds.apiKey },
        {
          content: { parts: [{ text: clean }] },
          taskType: 'RETRIEVAL_QUERY',
          outputDimensionality: dim,
        },
        ms,
      );
      raw = data?.embedding?.values ?? null;
    } else if (creds.provider === 'openai') {
      const base = String(creds.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const data = await postJson(
        `${base}/embeddings`,
        { authorization: `Bearer ${creds.apiKey}` },
        { model: 'text-embedding-3-small', input: clean, dimensions: dim },
        ms,
      );
      raw = data?.data?.[0]?.embedding ?? null;
    }
    if (!Array.isArray(raw) || raw.length !== dim) return null;
    // Gemini does NOT L2-normalize outputs when outputDimensionality < 3072; always normalize before cosine dot-product.
    const vector = l2Normalize(raw);
    setCached(cacheKey, vector);
    return { vector, model };
  }

  async function embedDocuments(texts, { maxChunks = 200, timeoutMs: ms = timeoutMs } = {}) {
    const list = Array.isArray(texts) ? texts.slice(0, maxChunks).map((t) => String(t ?? '').slice(0, 4000)) : [];
    if (!list.length) return null;
    const creds = await safeCreds();
    if (!creds) return null;
    const model = modelIdFor(creds);
    const vectors = new Array(texts.length).fill(null);
    const step = Math.max(1, Math.min(20, maxBatch));

    for (let i = 0; i < list.length; i += step) {
      if (Date.now() < cooldownUntil) break;
      const batch = list.slice(i, i + step);
      let ok = false;
      if (creds.provider === 'gemini') {
        const requests = batch.map((t) => ({
          model: 'models/gemini-embedding-001',
          content: { parts: [{ text: t }] },
          taskType: 'RETRIEVAL_DOCUMENT',
          outputDimensionality: dim,
        }));
        const data = await postJson(
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents',
          { 'x-goog-api-key': creds.apiKey },
          { requests },
          ms,
        );
        const embs = data?.embeddings;
        if (Array.isArray(embs) && embs.length === batch.length) {
          for (let j = 0; j < batch.length; j++) {
            const vals = embs[j]?.values;
            if (Array.isArray(vals) && vals.length === dim) vectors[i + j] = l2Normalize(vals);
          }
          ok = true;
        }
      } else if (creds.provider === 'openai') {
        const base = String(creds.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
        const data = await postJson(
          `${base}/embeddings`,
          { authorization: `Bearer ${creds.apiKey}` },
          { model: 'text-embedding-3-small', input: batch, dimensions: dim },
          ms,
        );
        const items = data?.data;
        if (Array.isArray(items)) {
          for (const item of items) {
            const idx = Number(item?.index);
            if (Number.isInteger(idx) && idx >= 0 && idx < batch.length && Array.isArray(item.embedding) && item.embedding.length === dim) {
              vectors[i + idx] = l2Normalize(item.embedding);
            }
          }
          ok = true;
        }
      }
      if (!ok) break;
    }
    if (!vectors.some(Boolean)) return null;
    return { vectors, model };
  }

  return {
    get model() { return lastModel; },
    activeModel,
    embedQuery,
    embedDocuments,
    clearCache: () => queryCache.clear(),
  };
}
