// Local document and PDF RAG search backed by built-in SQLite FTS5 (porter unicode61) + hybrid semantic embeddings
// fused via Reciprocal Rank Fusion (with seamless pure-JS BM25 + local-vector fallback if node:sqlite is unavailable).
// Every indexed directory and file passes through safety.mjs checkRagDir / checkRead first.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { z } from 'zod';
import { extractDocx, extractPptx, extractRtf, extractXlsx } from './docparse.mjs';
import { cosineSim, localEmbed, packVector, reciprocalRankFusion, unpackVector } from './embeddings.mjs';
import { BLOCK, RAG_MAX_FILE_BYTES, checkRagDir, checkRead } from './safety.mjs';
import { readJson, writeJson } from './store.mjs';

const SUPPORTED_EXTS = new Set(['.md', '.txt', '.json', '.csv', '.tsv', '.jsonl', '.log', '.xml', '.eml', '.html', '.htm', '.yml', '.yaml', '.pdf', '.docx', '.xlsx', '.pptx', '.rtf']);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'target', '.next', '__pycache__', '.venv', 'venv']);
const pathKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'into', 'about', 'what',
  'when', 'where', 'which', 'will', 'would', 'could', 'should',
]);

let DatabaseSyncCtor;
function getDatabaseSync() {
  if (DatabaseSyncCtor !== undefined) return DatabaseSyncCtor;
  try {
    const req = createRequire(import.meta.url);
    const mod = req('node:sqlite');
    DatabaseSyncCtor = typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    DatabaseSyncCtor = null;
  }
  return DatabaseSyncCtor;
}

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

function buildFtsQuery(tokens) {
  const uniq = [...new Set(tokens.filter(Boolean))].slice(0, 16);
  const parts = [];
  for (const t of uniq) {
    const safe = t.replace(/"/g, '""');
    parts.push(`"${safe}"`);
    if (t.length >= 4 && /^[\p{L}\p{N}]+$/u.test(t)) parts.push(`"${safe}"*`);
  }
  return parts.join(' OR ');
}

const underAnyRoot = (ak, rootKeys) => !rootKeys || rootKeys.some((rk) => ak === rk || ak.startsWith(rk + path.sep));

export function createRagIndex({
  dir,
  home,
  extractPdf = defaultExtractPdf,
  embedder = null,
  maxFiles = 500,
  maxFileBytes = RAG_MAX_FILE_BYTES,
} = {}) {
  const dataDirKey = pathKey(path.resolve(dir));
  const indexFile = path.join(dir, 'doc-index.json');
  const sqliteFile = path.join(dir, 'doc-index.sqlite');
  let db = null;
  let sqliteFailed = false;
  let exitHandler = null;
  let cachedJson = null;
  let cachedIndex = null;

  const invalidateIndex = () => { cachedIndex = null; };

  function close() {
    if (exitHandler) {
      process.removeListener('exit', exitHandler);
      exitHandler = null;
    }
    if (db) {
      try { db.close(); } catch {}
      db = null;
    }
  }

  function openDb() {
    if (db) return db;
    if (sqliteFailed) return null;
    const DatabaseSync = getDatabaseSync();
    if (!DatabaseSync) { sqliteFailed = true; return null; }
    try {
      fs.mkdirSync(dir, { recursive: true });
      const conn = new DatabaseSync(sqliteFile);
      conn.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS files (
          abs_path TEXT PRIMARY KEY,
          path_key TEXT NOT NULL,
          mtime_ms REAL NOT NULL,
          size INTEGER NOT NULL,
          root TEXT NOT NULL,
          rel_path TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          abs_path TEXT NOT NULL,
          page INTEGER,
          chunk_index INTEGER NOT NULL,
          text TEXT NOT NULL,
          local_vec BLOB NOT NULL,
          sem_vec BLOB,
          sem_model TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_chunks_abs ON chunks(abs_path);
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
          text, rel_path, tokenize='porter unicode61 remove_diacritics 2'
        );
      `);
      db = conn;
      exitHandler = () => close();
      process.prependOnceListener('exit', exitHandler);
      migrateLegacyJson(conn);
      return db;
    } catch {
      sqliteFailed = true;
      return null;
    }
  }

  function migrateLegacyJson(conn) {
    const count = conn.prepare('SELECT COUNT(*) AS n FROM files').get()?.n ?? 0;
    if (count > 0 || !fs.existsSync(indexFile)) return;
    const legacy = readJson(indexFile);
    if (!legacy || legacy.version !== 1 || !legacy.files || typeof legacy.files !== 'object') return;
    const insFile = conn.prepare('INSERT OR REPLACE INTO files(abs_path, path_key, mtime_ms, size, root, rel_path) VALUES(?,?,?,?,?,?)');
    const insChunk = conn.prepare('INSERT INTO chunks(abs_path, page, chunk_index, text, local_vec, sem_vec, sem_model) VALUES(?,?,?,?,?,?,?)');
    const insFts = conn.prepare('INSERT INTO chunks_fts(rowid, text, rel_path) VALUES(?,?,?)');
    conn.exec('BEGIN IMMEDIATE');
    try {
      for (const [abs, info] of Object.entries(legacy.files)) {
        const relPath = info?.relPath || path.basename(abs);
        insFile.run(abs, pathKey(abs), Number(info?.mtimeMs) || 0, Number(info?.size) || 0, String(info?.root ?? ''), relPath);
        const chunks = Array.isArray(info?.chunks) ? info.chunks : [];
        for (let i = 0; i < chunks.length; i++) {
          const ch = chunks[i];
          if (!ch?.text) continue;
          const lv = packVector(localEmbed(`${relPath} ${ch.text}`));
          const r = insChunk.run(abs, ch.page ?? null, i, ch.text, lv, null, null);
          insFts.run(r.lastInsertRowid, ch.text, relPath);
        }
      }
      conn.exec('COMMIT');
    } catch {
      try { conn.exec('ROLLBACK'); } catch {}
    }
  }

  // ---------- fallback pure-JS JSON store (only if node:sqlite is unavailable) ----------
  const loadJson = () => {
    if (cachedJson) return cachedJson;
    const raw = readJson(indexFile);
    cachedJson = raw && raw.version === 1 && raw.files && typeof raw.files === 'object'
      ? raw
      : { version: 1, files: {} };
    return cachedJson;
  };
  const bigramsOf = (stems) => {
    const out = new Set();
    for (let i = 0; i + 1 < stems.length; i++) out.add(`${stems[i]} ${stems[i + 1]}`);
    return out;
  };
  const buildMemIndex = (json) => {
    if (cachedIndex) return cachedIndex;
    const docs = [];
    let totalLen = 0;
    const df = new Map();
    const stemDf = new Map();
    for (const [abs, info] of Object.entries(json.files)) {
      const absKey = pathKey(abs);
      const relPath = info.relPath || path.basename(abs);
      const pathToks = tokenize(relPath.replace(/[\\/_.-]+/g, ' '));
      const pathTokens = new Set();
      for (const t of pathToks) { pathTokens.add(t); pathTokens.add(stemToken(t)); }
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
          abs, absKey, relPath, pathTokens, page: ch.page ?? null, chunkIndex: i,
          text: ch.text, textLower: ch.text.toLowerCase(), len: tokens.length,
          tf, stemTf, bigrams: bigramsOf(stems),
          localVec: localEmbed(`${relPath} ${ch.text}`),
        });
      }
    }
    cachedIndex = { docs, df, stemDf, avgdl: docs.length ? (totalLen / docs.length || 1) : 1 };
    return cachedIndex;
  };

  async function readFileChunks(abs, ext) {
    if (ext === '.pdf') {
      const buf = fs.readFileSync(abs);
      const pages = await extractPdf(buf);
      const out = [];
      for (const p of pages) out.push(...chunkText(p.text, { page: p.page }));
      return out;
    }
    if (ext === '.docx') return chunkText(extractDocx(fs.readFileSync(abs)), { page: null });
    if (ext === '.xlsx') return chunkText(extractXlsx(fs.readFileSync(abs), { limit: 500 }), { page: null });
    if (ext === '.pptx') return chunkText(extractPptx(fs.readFileSync(abs)), { page: null });
    if (ext === '.rtf') return chunkText(extractRtf(fs.readFileSync(abs, 'latin1')), { page: null });
    return chunkText(fs.readFileSync(abs, 'utf8'), { page: null });
  }

  async function indexDirs(roots = []) {
    const resolvedRoots = [...new Set(roots.map((r) => expandHome(r, home)).filter(Boolean))];
    if (!resolvedRoots.length) throw new Error('No folder provided to index.');
    for (const root of resolvedRoots) {
      const v = checkRagDir(root, home);
      if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
    }

    const conn = openDb();
    const existingMap = new Map();
    if (conn) {
      for (const row of conn.prepare('SELECT abs_path, path_key, mtime_ms, size FROM files').all()) {
        existingMap.set(row.abs_path, row);
      }
    } else {
      const json = loadJson();
      for (const [abs, info] of Object.entries(json.files)) {
        existingMap.set(abs, { abs_path: abs, path_key: pathKey(abs), mtime_ms: info.mtimeMs, size: info.size });
      }
    }

    const seen = new Set();
    const toUpsert = [];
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
        const existing = existingMap.get(abs);
        if (existing && existing.mtime_ms === st.mtimeMs && existing.size === st.size) {
          unchanged++;
          continue;
        }
        try {
          const chunks = await readFileChunks(abs, ext);
          toUpsert.push({
            abs,
            pathKey: pathKey(abs),
            mtimeMs: st.mtimeMs,
            size: st.size,
            root,
            relPath: path.relative(root, abs) || entry.name,
            chunks,
          });
        } catch {
          skipped++;
        }
      }
    };

    for (const root of resolvedRoots) {
      if (fs.existsSync(root)) await walk(root, root);
    }

    const rootKeys = resolvedRoots.map((r) => pathKey(r));
    const toRemove = [];
    for (const [abs, info] of existingMap.entries()) {
      if (underAnyRoot(info.path_key, rootKeys) && !seen.has(abs)) toRemove.push(abs);
    }

    if (conn) {
      // Skip any SQLite write transaction when nothing changed so doc-index.sqlite mtime stays untouched.
      if (toUpsert.length > 0 || toRemove.length > 0) {
        const flatTexts = [];
        for (const f of toUpsert) {
          for (const ch of f.chunks) flatTexts.push(`${f.relPath}\n${ch.text}`);
        }
        const semRes = embedder && flatTexts.length
          ? await embedder.embedDocuments(flatTexts, { maxChunks: 200 }).catch(() => null)
          : null;

        const delFtsByAbs = conn.prepare('DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE abs_path = ?)');
        const delChunks = conn.prepare('DELETE FROM chunks WHERE abs_path = ?');
        const delFile = conn.prepare('DELETE FROM files WHERE abs_path = ?');
        const insFile = conn.prepare('INSERT OR REPLACE INTO files(abs_path, path_key, mtime_ms, size, root, rel_path) VALUES(?,?,?,?,?,?)');
        const insChunk = conn.prepare('INSERT INTO chunks(abs_path, page, chunk_index, text, local_vec, sem_vec, sem_model) VALUES(?,?,?,?,?,?,?)');
        const insFts = conn.prepare('INSERT INTO chunks_fts(rowid, text, rel_path) VALUES(?,?,?)');

        conn.exec('BEGIN IMMEDIATE');
        try {
          for (const abs of toRemove) {
            delFtsByAbs.run(abs);
            delChunks.run(abs);
            delFile.run(abs);
          }
          let semIdx = 0;
          for (const f of toUpsert) {
            delFtsByAbs.run(f.abs);
            delChunks.run(f.abs);
            insFile.run(f.abs, f.pathKey, f.mtimeMs, f.size, f.root, f.relPath);
            for (let i = 0; i < f.chunks.length; i++) {
              const ch = f.chunks[i];
              const lv = packVector(localEmbed(`${f.relPath} ${ch.text}`));
              const sv = semRes?.vectors?.[semIdx] ? packVector(semRes.vectors[semIdx]) : null;
              const sm = sv ? semRes.model : null;
              semIdx++;
              const r = insChunk.run(f.abs, ch.page ?? null, i, ch.text, lv, sv, sm);
              insFts.run(r.lastInsertRowid, ch.text, f.relPath);
            }
          }
          conn.exec('COMMIT');
        } catch (err) {
          try { conn.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }
      const totalFiles = conn.prepare('SELECT COUNT(*) AS n FROM files').get()?.n ?? 0;
      const totalChunks = conn.prepare('SELECT COUNT(*) AS n FROM chunks').get()?.n ?? 0;
      return { indexed: toUpsert.length, unchanged, skipped, removed: toRemove.length, totalFiles, totalChunks };
    }

    // Pure-JS JSON fallback.
    const json = loadJson();
    for (const abs of toRemove) delete json.files[abs];
    for (const f of toUpsert) {
      json.files[f.abs] = { mtimeMs: f.mtimeMs, size: f.size, root: f.root, relPath: f.relPath, chunks: f.chunks };
    }
    if (toUpsert.length > 0 || toRemove.length > 0) {
      cachedJson = json;
      invalidateIndex();
      await writeJson(indexFile, json);
    }
    const totalFiles = Object.keys(json.files).length;
    const totalChunks = Object.values(json.files).reduce((n, f) => n + (f.chunks?.length ?? 0), 0);
    return { indexed: toUpsert.length, unchanged, skipped, removed: toRemove.length, totalFiles, totalChunks };
  }

  function runSqliteSearch(conn, query, { limit = 5, roots = null, querySem = null } = {}) {
    const q = String(query ?? '').trim();
    const qLower = q.toLowerCase();
    const qTokens = tokenize(q);
    if (!qTokens.length) return [];
    const rootFilterKeys = Array.isArray(roots) && roots.length
      ? roots.map((r) => expandHome(r, home)).filter(Boolean).map((r) => pathKey(r))
      : null;

    const metaById = new Map();
    const ftsIds = [];
    const ftsQuery = buildFtsQuery(qTokens);
    if (ftsQuery) {
      try {
        const rows = conn.prepare(`
          SELECT c.id, c.abs_path, f.path_key, f.rel_path, c.page, c.chunk_index, c.text, c.local_vec,
                 bm25(chunks_fts, 1.0, 2.5) AS rank
          FROM chunks_fts
          JOIN chunks c ON c.id = chunks_fts.rowid
          JOIN files f ON f.abs_path = c.abs_path
          WHERE chunks_fts MATCH ?
          ORDER BY rank ASC
          LIMIT 80
        `).all(ftsQuery);
        for (const r of rows) {
          if (!underAnyRoot(r.path_key, rootFilterKeys)) continue;
          metaById.set(r.id, r);
          ftsIds.push(r.id);
        }
      } catch {}
    }

    const qLocal = localEmbed(q);
    const localScored = [];
    if (ftsIds.length > 0) {
      for (const id of ftsIds) {
        const r = metaById.get(id);
        const sim = cosineSim(qLocal, unpackVector(r.local_vec));
        if (sim > 0) localScored.push([id, sim]);
      }
      localScored.sort((a, b) => b[1] - a[1]);
    } else {
      const scanRows = conn.prepare(`
        SELECT c.id, c.abs_path, f.path_key, f.rel_path, c.page, c.chunk_index, c.text, c.local_vec
        FROM chunks c
        JOIN files f ON f.abs_path = c.abs_path
        LIMIT 1500
      `).all();
      for (const r of scanRows) {
        if (!underAnyRoot(r.path_key, rootFilterKeys)) continue;
        const sim = cosineSim(qLocal, unpackVector(r.local_vec));
        if (sim >= 0.28) {
          localScored.push([r.id, sim]);
          metaById.set(r.id, r);
        }
      }
      localScored.sort((a, b) => b[1] - a[1]);
      if (localScored.length > 30) localScored.length = 30;
    }

    const semIds = [];
    if (querySem?.vector && querySem?.model) {
      const semRows = conn.prepare(`
        SELECT c.id, f.path_key, c.sem_vec
        FROM chunks c
        JOIN files f ON f.abs_path = c.abs_path
        WHERE c.sem_model = ? AND c.sem_vec IS NOT NULL
      `).all(querySem.model);
      const semScored = [];
      for (const r of semRows) {
        if (!underAnyRoot(r.path_key, rootFilterKeys)) continue;
        const sim = cosineSim(querySem.vector, unpackVector(r.sem_vec));
        if (sim >= 0.42 || metaById.has(r.id)) {
          semScored.push([r.id, sim]);
        }
      }
      semScored.sort((a, b) => b[1] - a[1]);
      const topIds = semScored.slice(0, 60).map(([id]) => id);
      const needMeta = topIds.filter((id) => !metaById.has(id));
      if (needMeta.length) {
        const placeholders = needMeta.map(() => '?').join(',');
        for (const r of conn.prepare(`
          SELECT c.id, c.abs_path, f.path_key, f.rel_path, c.page, c.chunk_index, c.text
          FROM chunks c
          JOIN files f ON f.abs_path = c.abs_path
          WHERE c.id IN (${placeholders})
        `).all(...needMeta)) {
          metaById.set(r.id, r);
        }
      }
      for (const id of topIds) if (metaById.has(id)) semIds.push(id);
    }

    if (!ftsIds.length && !semIds.length && !localScored.length) return [];

    const fused = reciprocalRankFusion([
      { ids: ftsIds, weight: 1.0 },
      { ids: semIds, weight: 1.15 },
      { ids: localScored.map(([id]) => id), weight: ftsIds.length ? 0.45 : 0.9 },
    ], { k: 60 });

    const out = [];
    for (const [id, baseScore] of fused.entries()) {
      const r = metaById.get(id);
      let score = baseScore;
      if (qLower.length >= 3 && r.text.toLowerCase().includes(qLower)) score += 0.004;
      out.push({
        path: r.abs_path,
        relPath: r.rel_path,
        page: r.page ?? null,
        chunkIndex: r.chunk_index,
        score: Number(score.toFixed(6)),
        snippet: r.text.replace(/\s+/g, ' ').slice(0, 320),
      });
    }
    out.sort((a, b) => b.score - a.score);
    const cap = Math.max(1, Math.min(10, Math.round(Number(limit) || 5)));
    return out.slice(0, cap);
  }

  function runMemSearch(query, { limit = 5, roots = null } = {}) {
    const q = String(query ?? '').trim();
    const qLower = q.toLowerCase();
    const qTokens = tokenize(q);
    if (!qTokens.length) return [];
    const rootFilterKeys = Array.isArray(roots) && roots.length
      ? roots.map((r) => expandHome(r, home)).filter(Boolean).map((r) => pathKey(r))
      : null;

    const { docs: allDocs, df, stemDf, avgdl } = buildMemIndex(loadJson());
    const docs = rootFilterKeys ? allDocs.filter((d) => underAnyRoot(d.absKey, rootFilterKeys)) : allDocs;
    if (!docs.length) return [];
    const N = allDocs.length, k1 = 1.5, b = 0.75;
    const uniqueQ = [...new Set(qTokens)];
    const qBigramSet = bigramsOf(qTokens.map(stemToken));
    const qLocal = localEmbed(q);
    const bm25Term = (freq, nq, docLen) => Math.log(1 + (N - nq + 0.5) / (nq + 0.5)) * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (docLen / avgdl))));
    const scored = [];
    for (const doc of docs) {
      let score = 0, matchedDistinct = 0, docTokensList = null;
      const seenPathBoost = new Set();
      for (const qt of uniqueQ) {
        const qs = stemToken(qt);
        let termMatched = false;
        const freq = doc.tf.get(qt) ?? 0;
        if (freq > 0) { score += bm25Term(freq, df.get(qt) ?? 0, doc.len); termMatched = true; }
        else {
          const sFreq = doc.stemTf.get(qs) ?? 0;
          if (sFreq > 0) { score += 0.72 * bm25Term(sFreq, stemDf.get(qs) ?? 0, doc.len); termMatched = true; }
          else if (qt.length >= 4) {
            if (!docTokensList) docTokensList = [...doc.tf.keys()];
            if (docTokensList.some((dt) => dt.startsWith(qt))) { score += 0.45 * bm25Term(1, df.get(qt) ?? 0, doc.len); termMatched = true; }
          }
        }
        if (!seenPathBoost.has(qs) && (doc.pathTokens.has(qt) || doc.pathTokens.has(qs))) { seenPathBoost.add(qs); score += 1.2; termMatched = true; }
        if (termMatched) matchedDistinct++;
      }
      for (const bg of qBigramSet) if (doc.bigrams.has(bg)) score += 0.85;
      if (qLower.length >= 3 && doc.textLower.includes(qLower)) score += 1.5;
      if (score > 0) {
        score *= 0.75 + 0.25 * (matchedDistinct / uniqueQ.length);
        score += Math.max(0, cosineSim(qLocal, doc.localVec)) * 0.5;
        scored.push({
          path: doc.abs, relPath: doc.relPath, page: doc.page, chunkIndex: doc.chunkIndex,
          score: Number(score.toFixed(4)), snippet: doc.text.replace(/\s+/g, ' ').slice(0, 320),
        });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, Math.min(10, Math.round(Number(limit) || 5))));
  }

  function search(query, opts = {}) {
    const conn = openDb();
    return conn ? runSqliteSearch(conn, query, opts) : runMemSearch(query, opts);
  }

  async function searchAsync(query, opts = {}) {
    const conn = openDb();
    if (!conn) return runMemSearch(query, opts);
    const querySem = embedder ? await embedder.embedQuery(query, { timeoutMs: 800 }).catch(() => null) : null;
    return runSqliteSearch(conn, query, { ...opts, querySem });
  }

  function stats() {
    const conn = openDb();
    if (conn) {
      const files = conn.prepare('SELECT COUNT(*) AS n FROM files').get()?.n ?? 0;
      const chunks = conn.prepare('SELECT COUNT(*) AS n FROM chunks').get()?.n ?? 0;
      const semanticChunks = conn.prepare('SELECT COUNT(*) AS n FROM chunks WHERE sem_vec IS NOT NULL').get()?.n ?? 0;
      return { files, chunks, backend: 'sqlite-fts5', semanticChunks };
    }
    const json = loadJson();
    const files = Object.keys(json.files).length;
    const chunks = Object.values(json.files).reduce((n, f) => n + (f.chunks?.length ?? 0), 0);
    return { files, chunks, backend: 'memory', semanticChunks: 0 };
  }

  const lastRefresh = new Map();
  async function ensureFresh(roots = [], { minIntervalMs = 30_000 } = {}) {
    const resolvedRoots = [...new Set(roots.map((r) => expandHome(r, home)).filter(Boolean))].sort();
    if (!resolvedRoots.length) return null;
    const key = resolvedRoots.map(pathKey).join('|');
    const prev = lastRefresh.get(key) ?? 0;
    if (Date.now() - prev < minIntervalMs && stats().files > 0) return null;
    lastRefresh.set(key, Date.now());
    return indexDirs(resolvedRoots);
  }

  async function backfillEmbeddings({ batchSize = 80 } = {}) {
    const conn = openDb();
    if (!conn || !embedder) return { updated: 0, remaining: 0 };
    const activeModel = (typeof embedder.model === 'string' && embedder.model)
      ? embedder.model
      : (typeof embedder.activeModel === 'function' ? await embedder.activeModel().catch(() => null) : null);
    const lim = Math.max(1, Math.min(200, Number(batchSize) || 80));
    const missing = activeModel
      ? conn.prepare(`
          SELECT c.id, f.rel_path, c.text
          FROM chunks c
          JOIN files f ON f.abs_path = c.abs_path
          WHERE c.sem_vec IS NULL OR c.sem_model IS NULL OR c.sem_model != ?
          LIMIT ?
        `).all(activeModel, lim)
      : conn.prepare(`
          SELECT c.id, f.rel_path, c.text
          FROM chunks c
          JOIN files f ON f.abs_path = c.abs_path
          WHERE c.sem_vec IS NULL
          LIMIT ?
        `).all(lim);
    if (!missing.length) return { updated: 0, remaining: 0 };
    const res = await embedder.embedDocuments(
      missing.map((r) => `${r.rel_path}\n${r.text}`),
      { maxChunks: missing.length },
    ).catch(() => null);
    if (!res?.vectors?.some(Boolean)) return { updated: 0, remaining: missing.length };
    const upd = conn.prepare('UPDATE chunks SET sem_vec = ?, sem_model = ? WHERE id = ?');
    let updated = 0;
    conn.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < missing.length; i++) {
        const v = res.vectors[i];
        if (!v) continue;
        upd.run(packVector(v), res.model, missing[i].id);
        updated++;
      }
      conn.exec('COMMIT');
    } catch {
      try { conn.exec('ROLLBACK'); } catch {}
      throw new Error('Failed to persist backfilled embeddings.');
    }
    const modelForCount = res.model || activeModel;
    const remRow = modelForCount
      ? conn.prepare('SELECT COUNT(*) AS n FROM chunks WHERE sem_vec IS NULL OR sem_model IS NULL OR sem_model != ?').get(modelForCount)
      : conn.prepare('SELECT COUNT(*) AS n FROM chunks WHERE sem_vec IS NULL').get();
    return { updated, remaining: remRow?.n ?? 0 };
  }

  return { indexDirs, ensureFresh, backfillEmbeddings, search, searchAsync, stats, close };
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
      description: 'Index local markdown, text, JSON, CSV/TSV/JSONL, logs, XML/EML, HTML, YAML, RTF, PDF, DOCX, XLSX, and PPTX files into SQLite FTS5 with semantic embeddings (uses your Second Brain and Jarvis folder when omitted).',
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
      description: 'Search indexed local documents (markdown, text, code/data, PDF, DOCX, XLSX, PPTX, RTF) using hybrid SQLite FTS5 BM25 + semantic embedding ranking (Reciprocal Rank Fusion) and return cited snippets. Automatically refreshes changed files when needed.',
      parameters: z.object({
        query: z.string(),
        folder: z.string().optional(),
        limit: z.number().int().min(1).max(10).optional(),
      }),
      execute: async ({ query, folder, limit }) => {
        const dirs = resolveRoots(folder);
        if (folder || rag.stats().files === 0) {
          if (dirs.length) await rag.indexDirs(dirs);
        } else if (dirs.length && rag.ensureFresh) {
          await rag.ensureFresh(dirs).catch(() => {});
        }
        const hits = rag.searchAsync
          ? await rag.searchAsync(query, { limit, roots: folder ? dirs : null })
          : rag.search(query, { limit, roots: folder ? dirs : null });
        if (!hits.length) return `No matching local documents found for "${query}".`;
        return hits.map((h, i) => `[${i + 1}] ${h.relPath}${h.page != null ? ` (p. ${h.page})` : ''}: ${h.snippet}`).join('\n\n');
      },
    },
  ];
}
