// Local document and PDF RAG search using pure-JS Okapi BM25 ranking and dynamic `unpdf` PDF text extraction.
// Every indexed directory and file passes through safety.mjs checkRagDir / checkRead first.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { BLOCK, RAG_MAX_FILE_BYTES, checkRagDir, checkRead } from './safety.mjs';
import { readJson, writeJson } from './store.mjs';

const SUPPORTED_EXTS = new Set(['.md', '.txt', '.json', '.csv', '.html', '.htm', '.yml', '.yaml', '.pdf']);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'target', '.next', '__pycache__', '.venv', 'venv']);
const pathKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'into', 'about', 'what',
  'when', 'where', 'which', 'will', 'would', 'could', 'should',
]);

const expandHome = (p, home) => {
  const s = String(p ?? '').trim();
  if (!s) return '';
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) return path.resolve(home, s.slice(1).replace(/^[/\\]+/, ''));
  return path.resolve(s);
};

/** Extract lowercase Unicode word tokens, dropping common stop words. */
export function tokenize(text) {
  const lower = String(text ?? '').toLowerCase();
  const matches = lower.match(/\p{L}[\p{L}\p{N}_'-]{1,}|\d{2,}/gu) ?? [];
  return matches.filter((t) => !STOP_WORDS.has(t));
}

/** Lightweight deterministic English suffix normalizer for pure ASCII alphabetic tokens. */
export function stemToken(word) {
  const w = String(word ?? '').toLowerCase();
  if (w.length < 4 || !/^[a-z]+$/.test(w)) return w;
  let s = w;
  if (s.length >= 5 && (s.endsWith('ies') || s.endsWith('ied'))) {
    s = `${s.slice(0, -3)}y`;
  } else if (s.length >= 8 && s.endsWith('ation')) {
    s = s.slice(0, -5);
  } else if (s.length >= 7 && s.endsWith('tion')) {
    s = s.slice(0, -3);
  } else if (s.length >= 6 && s.endsWith('ing')) {
    s = s.slice(0, -3);
    if (s.length >= 3 && s.at(-1) === s.at(-2) && !'lsz'.includes(s.at(-1))) s = s.slice(0, -1);
  } else if (s.length >= 5 && s.endsWith('ed')) {
    s = s.slice(0, -2);
    if (s.length >= 3 && s.at(-1) === s.at(-2) && !'lsz'.includes(s.at(-1))) s = s.slice(0, -1);
  } else if (s.length >= 5 && s.endsWith('es') && /(?:ch|sh|x|z|s)es$/.test(s)) {
    s = s.slice(0, -2);
  } else if (s.length >= 4 && s.endsWith('s') && !/(?:ss|us|is)$/.test(s)) {
    s = s.slice(0, -1);
  }
  if (s.length >= 5 && s.endsWith('e') && !/[aeiouy]/.test(s.at(-2)) && s.length - 1 >= 4) {
    s = s.slice(0, -1);
  }
  return s;
}

/** Split text into overlapping chunks near paragraph, sentence, or whitespace boundaries. */
export function chunkText(text, { chunkChars = 900, overlapChars = 150, page = null } = {}) {
  const norm = String(text ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!norm) return [];
  const chunks = [];
  let start = 0;
  while (start < norm.length) {
    let end = Math.min(norm.length, start + chunkChars);
    if (end < norm.length) {
      const slice = norm.slice(start, end);
      const minCut = Math.floor(chunkChars * 0.5);
      const para = slice.lastIndexOf('\n\n');
      const sent = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('?\n'), slice.lastIndexOf('!\n'), slice.lastIndexOf('\n'));
      const space = slice.lastIndexOf(' ');
      if (para >= minCut) end = start + para + 2;
      else if (sent >= minCut) end = start + sent + 1;
      else if (space >= minCut) end = start + space;
    }
    const piece = norm.slice(start, end).trim();
    if (piece) {
      const tokens = tokenize(piece);
      if (tokens.length) chunks.push({ text: piece, page, tokens });
    }
    if (end >= norm.length) break;
    const nextStart = Math.max(start + 1, end - overlapChars);
    start = nextStart;
  }
  return chunks;
}

async function defaultExtractPdf(buf) {
  const { extractText } = await import('unpdf');
  const res = await extractText(new Uint8Array(buf), { mergePages: false });
  const pages = Array.isArray(res?.text) ? res.text : typeof res?.text === 'string' ? [res.text] : [];
  return pages.map((text, i) => ({ page: i + 1, text: String(text ?? '') }));
}

export function createRagIndex({
  dir,
  home,
  extractPdf = defaultExtractPdf,
  maxFiles = 500,
  maxFileBytes = RAG_MAX_FILE_BYTES,
} = {}) {
  const dataDirKey = pathKey(path.resolve(dir));
  const indexFile = path.join(dir, 'doc-index.json');
  let cachedDb = null;
  let cachedIndex = null;

  const invalidateIndex = () => { cachedIndex = null; };

  const load = () => {
    if (cachedDb) return cachedDb;
    const raw = readJson(indexFile);
    cachedDb = raw && raw.version === 1 && raw.files && typeof raw.files === 'object'
      ? raw
      : { version: 1, files: {} };
    return cachedDb;
  };

  const bigramsOf = (stems) => {
    const out = new Set();
    for (let i = 0; i + 1 < stems.length; i++) out.add(`${stems[i]} ${stems[i + 1]}`);
    return out;
  };

  const buildIndex = (db) => {
    if (cachedIndex) return cachedIndex;
    const docs = [];
    let totalLen = 0;
    const df = new Map();
    const stemDf = new Map();
    for (const [abs, info] of Object.entries(db.files)) {
      const absKey = pathKey(abs);
      const relPath = info.relPath || path.basename(abs);
      const pathToks = tokenize(relPath.replace(/[\\/_.-]+/g, ' '));
      const pathTokens = new Set();
      for (const t of pathToks) {
        pathTokens.add(t);
        pathTokens.add(stemToken(t));
      }
      const chunks = info?.chunks ?? [];
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        const tokens = Array.isArray(ch.tokens) ? ch.tokens : tokenize(ch.text);
        if (!tokens.length) continue;
        totalLen += tokens.length;
        const tf = new Map();
        const stemTf = new Map();
        const stems = new Array(tokens.length);
        for (let j = 0; j < tokens.length; j++) {
          const t = tokens[j];
          const s = stemToken(t);
          stems[j] = s;
          tf.set(t, (tf.get(t) ?? 0) + 1);
          stemTf.set(s, (stemTf.get(s) ?? 0) + 1);
        }
        for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
        for (const s of stemTf.keys()) stemDf.set(s, (stemDf.get(s) ?? 0) + 1);
        docs.push({
          abs,
          absKey,
          relPath,
          pathTokens,
          page: ch.page ?? null,
          chunkIndex: i,
          text: ch.text,
          textLower: ch.text.toLowerCase(),
          len: tokens.length,
          tf,
          stemTf,
          bigrams: bigramsOf(stems),
        });
      }
    }
    const avgdl = docs.length ? (totalLen / docs.length || 1) : 1;
    cachedIndex = { docs, df, stemDf, avgdl };
    return cachedIndex;
  };

  const save = (data) => {
    cachedDb = data;
    invalidateIndex();
    return writeJson(indexFile, data);
  };

  async function indexDirs(roots = []) {
    const resolvedRoots = [...new Set(roots.map((r) => expandHome(r, home)).filter(Boolean))];
    if (!resolvedRoots.length) throw new Error('No folder provided to index.');
    for (const root of resolvedRoots) {
      const v = checkRagDir(root, home);
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
    }

    const db = load();
    const seen = new Set();
    let indexed = 0;
    let unchanged = 0;
    let skipped = 0;
    let fileCount = 0;

    const walk = async (root, curDir) => {
      if (fileCount >= maxFiles) return;
      let entries;
      try { entries = fs.readdirSync(curDir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (fileCount >= maxFiles) break;
        if (entry.isSymbolicLink()) { skipped++; continue; }
        const abs = path.join(curDir, entry.name);
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          if (pathKey(path.resolve(abs)) === dataDirKey) continue;
          await walk(root, abs);
          continue;
        }
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!SUPPORTED_EXTS.has(ext)) continue;
        if (checkRead(abs, home).level === BLOCK) { skipped++; continue; }
        let st;
        try { st = fs.statSync(abs); } catch { skipped++; continue; }
        if (st.size > maxFileBytes) { skipped++; continue; }

        fileCount++;
        seen.add(abs);
        const existing = db.files[abs];
        if (existing && existing.mtimeMs === st.mtimeMs && existing.size === st.size) {
          unchanged++;
          continue;
        }

        try {
          let chunks = [];
          if (ext === '.pdf') {
            const buf = fs.readFileSync(abs);
            const pages = await extractPdf(buf);
            for (const p of pages) {
              chunks.push(...chunkText(p.text, { page: p.page }));
            }
          } else {
            const text = fs.readFileSync(abs, 'utf8');
            chunks = chunkText(text, { page: null });
          }
          db.files[abs] = {
            mtimeMs: st.mtimeMs,
            size: st.size,
            root,
            relPath: path.relative(root, abs) || entry.name,
            chunks,
          };
          indexed++;
        } catch {
          skipped++;
        }
      }
    };

    for (const root of resolvedRoots) {
      if (fs.existsSync(root)) await walk(root, root);
    }

    // Prune deleted files under the indexed roots (case-insensitive on Windows).
    const rootKeys = resolvedRoots.map((r) => pathKey(r));
    let removed = 0;
    for (const abs of Object.keys(db.files)) {
      const ak = pathKey(abs);
      const underRoot = rootKeys.some((rk) => ak === rk || ak.startsWith(rk + path.sep));
      if (underRoot && !seen.has(abs)) {
        delete db.files[abs];
        removed++;
      }
    }

    if (indexed > 0 || removed > 0) await save(db);
    const totalFiles = Object.keys(db.files).length;
    const totalChunks = Object.values(db.files).reduce((n, f) => n + (f.chunks?.length ?? 0), 0);
    return { indexed, unchanged, skipped, removed, totalFiles, totalChunks };
  }

  function search(query, { limit = 5, roots = null } = {}) {
    const q = String(query ?? '').trim();
    const qLower = q.toLowerCase();
    const qTokens = tokenize(q);
    if (!qTokens.length) return [];

    const rootFilterKeys = Array.isArray(roots) && roots.length
      ? roots.map((r) => expandHome(r, home)).filter(Boolean).map((r) => pathKey(r))
      : null;

    const db = load();
    const { docs: allDocs, df, stemDf, avgdl } = buildIndex(db);
    const docs = rootFilterKeys
      ? allDocs.filter((d) => rootFilterKeys.some((rk) => d.absKey === rk || d.absKey.startsWith(rk + path.sep)))
      : allDocs;

    if (!docs.length) return [];
    const N = allDocs.length;
    const k1 = 1.5;
    const b = 0.75;
    const uniqueQ = [...new Set(qTokens)];
    const qStems = qTokens.map(stemToken);
    const qBigramSet = bigramsOf(qStems);
    const bm25Term = (freq, nq, docLen) => {
      const idf = Math.log(1 + (N - nq + 0.5) / (nq + 0.5));
      const denom = freq + k1 * (1 - b + b * (docLen / avgdl));
      return idf * ((freq * (k1 + 1)) / denom);
    };

    const scored = [];
    for (const doc of docs) {
      let score = 0;
      let matchedDistinct = 0;
      const seenPathBoost = new Set();
      let docTokensList = null;

      for (const qt of uniqueQ) {
        const qs = stemToken(qt);
        let termMatched = false;

        const freq = doc.tf.get(qt) ?? 0;
        if (freq > 0) {
          score += bm25Term(freq, df.get(qt) ?? 0, doc.len);
          termMatched = true;
        } else {
          const sFreq = doc.stemTf.get(qs) ?? 0;
          if (sFreq > 0) {
            score += 0.72 * bm25Term(sFreq, stemDf.get(qs) ?? 0, doc.len);
            termMatched = true;
          } else if (qt.length >= 4) {
            if (!docTokensList) docTokensList = [...doc.tf.keys()];
            if (docTokensList.some((dt) => dt.startsWith(qt))) {
              score += 0.45 * bm25Term(1, df.get(qt) ?? 0, doc.len);
              termMatched = true;
            }
          }
        }

        if (!seenPathBoost.has(qs) && (doc.pathTokens.has(qt) || doc.pathTokens.has(qs))) {
          seenPathBoost.add(qs);
          score += 1.2;
          termMatched = true;
        }

        if (termMatched) matchedDistinct++;
      }

      for (const bg of qBigramSet) {
        if (doc.bigrams.has(bg)) score += 0.85;
      }
      if (qLower.length >= 3 && doc.textLower.includes(qLower)) score += 1.5;
      if (score > 0 && uniqueQ.length > 1) {
        score *= 0.75 + 0.25 * (matchedDistinct / uniqueQ.length);
      }
      if (score > 0) {
        scored.push({
          path: doc.abs,
          relPath: doc.relPath,
          page: doc.page,
          chunkIndex: doc.chunkIndex,
          score: Number(score.toFixed(4)),
          snippet: doc.text.replace(/\s+/g, ' ').slice(0, 320),
        });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const cap = Math.max(1, Math.min(10, Math.round(Number(limit) || 5)));
    return scored.slice(0, cap);
  }

  function stats() {
    const db = load();
    const files = Object.keys(db.files).length;
    const chunks = Object.values(db.files).reduce((n, f) => n + (f.chunks?.length ?? 0), 0);
    return { files, chunks };
  }

  return { indexDirs, search, stats };
}

export function createRagTools({ rag, defaultDirs = () => [], home } = {}) {
  const resolveRoots = (folder) => {
    const f = String(folder ?? '').trim();
    if (f) return [expandHome(f, home)];
    return (defaultDirs() ?? []).filter(Boolean);
  };

  return [
    {
      name: 'index_documents',
      description: 'Index local markdown, text, JSON, CSV, HTML, YAML, and PDF files for fast offline BM25 search (uses your Second Brain and Jarvis folder when omitted).',
      parameters: z.object({
        folder: z.string().optional(),
      }),
      execute: async ({ folder }) => {
        const dirs = resolveRoots(folder);
        const r = await rag.indexDirs(dirs);
        return `Indexed ${r.indexed} updated file(s) (${r.unchanged} unchanged, ${r.removed} removed, ${r.skipped} skipped). Total: ${r.totalFiles} files, ${r.totalChunks} chunks.`;
      },
    },
    {
      name: 'search_documents',
      description: 'Search indexed local documents and PDFs with offline BM25 ranking and return cited snippets. Automatically indexes when given a folder or when the index is empty.',
      parameters: z.object({
        query: z.string(),
        folder: z.string().optional(),
        limit: z.number().int().min(1).max(10).optional(),
      }),
      execute: async ({ query, folder, limit }) => {
        const dirs = resolveRoots(folder);
        if (folder || rag.stats().files === 0) {
          if (dirs.length) await rag.indexDirs(dirs);
        }
        const hits = rag.search(query, { limit, roots: folder ? dirs : null });
        if (!hits.length) return `No matching local documents found for "${query}".`;
        return hits.map((h, i) => `[${i + 1}] ${h.relPath}${h.page != null ? ` (p. ${h.page})` : ''}: ${h.snippet}`).join('\n\n');
      },
    },
  ];
}
