// Local document & PDF RAG tests: schema, chunking, BM25 ranking, PDF extraction, incremental updates, safety. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { chunkText, createRagIndex, createRagTools, tokenize } from '../rag.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Ensure unpdf dynamic import loads cleanly in this environment.
{
  const mod = await import('unpdf');
  assert.equal(typeof mod.extractText, 'function', 'unpdf exports extractText');
}

// Tokenizer & chunking.
assert.ok(tokenize('The quick brown fox jumps over the lazy dog').includes('quick'));
assert.ok(!tokenize('The quick and with from').includes('the'));
const chunks = chunkText('Paragraph one sentence. '.repeat(60), { chunkChars: 400, overlapChars: 80 });
assert.ok(chunks.length >= 2, 'long text splits into overlapping chunks');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rag-'));
let rag = null;
try {
  const home = path.join(tmp, 'home');
  const docs = path.join(home, 'Documents');
  const data = path.join(tmp, 'data');
  fs.mkdirSync(docs, { recursive: true });
  fs.mkdirSync(data, { recursive: true });

  fs.writeFileSync(path.join(docs, 'roadmap.md'), '# Project Roadmap\n\nStage four implements offline BM25 document indexing and PDF search for Jarvis.\n');
  fs.writeFileSync(path.join(docs, 'notes.txt'), 'Grocery list: oat milk, sourdough bread, coffee beans.\n');
  fs.writeFileSync(path.join(docs, 'config.json'), JSON.stringify({ theme: 'dark', voice: 'British Jarvis' }));
  fs.writeFileSync(path.join(docs, 'manual.pdf'), '%PDF-1.4 fake bytes');
  fs.writeFileSync(path.join(docs, '.env'), 'API_KEY=secret_should_never_be_indexed');

  rag = createRagIndex({
    dir: data,
    home,
    extractPdf: async () => [
      { page: 1, text: 'Welcome to the turbine safety handbook.' },
      { page: 2, text: 'Emergency shutdown valve calibration procedure requires torque 42 Nm.' },
    ],
  });

  const tools = createRagTools({ rag, defaultDirs: () => [docs], home });
  for (const t of tools) {
    const schema = resolveToolSchema(t);
    assert.equal(hasFormat(schema), false, `${t.name} has no string format`);
    assert.ok(!/"(oneOf|anyOf|allOf)"/.test(JSON.stringify(schema)), `${t.name} has no unions`);
  }
  assert.deepEqual(liveDeclarations(tools)[0].functionDeclarations.map((d) => d.name), ['index_documents', 'search_documents']);

  const [indexTool, searchTool] = tools;

  // Blocks indexing entire home folder or secret folder.
  await assert.rejects(rag.indexDirs([home]), /Blocked for safety/);
  await assert.rejects(rag.indexDirs([path.join(home, '.ssh')]), /Blocked for safety/);

  // User folder named "Data" is indexed (only resolved DATA_DIR is skipped).
  const userDataDir = path.join(docs, 'Data');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(userDataDir, 'research.txt'), 'Quantum ledger benchmarks from 2026.\n');

  // Initial index: skips .env, indexes md/txt/json/pdf + Data/research.txt.
  const first = await rag.indexDirs([docs]);
  assert.equal(first.indexed, 5);
  assert.equal(rag.search('secret_should_never_be_indexed').length, 0, '.env file was never indexed');
  assert.equal(rag.search('quantum ledger')[0].relPath, path.join('Data', 'research.txt'));

  // Search PDF page citation and markdown hit.
  const pdfHits = rag.search('calibration torque');
  assert.equal(pdfHits[0].relPath, 'manual.pdf');
  assert.equal(pdfHits[0].page, 2);
  const mdOut = await searchTool.execute({ query: 'offline BM25 document indexing' });
  assert.match(mdOut, /roadmap\.md/);

  // Incremental re-index: unchanged files skipped and doc-index.sqlite is not rewritten.
  assert.equal(rag.stats().backend, 'sqlite-fts5', 'uses built-in node:sqlite FTS5 backend');
  const indexPath = path.join(data, 'doc-index.sqlite');
  const beforeMtime = fs.statSync(indexPath).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  const second = await rag.indexDirs([docs]);
  assert.equal(second.indexed, 0);
  assert.equal(second.unchanged, 5);
  assert.equal(fs.statSync(indexPath).mtimeMs, beforeMtime, 'unchanged re-index skips disk write');

  // Modified file re-indexed; deleted file pruned.
  const notePath = path.join(docs, 'notes.txt');
  fs.writeFileSync(notePath, 'Updated note mentioning saffron cardamom tea.\n');
  fs.unlinkSync(path.join(docs, 'config.json'));
  const third = await rag.indexDirs([docs]);
  assert.equal(third.indexed, 1);
  assert.equal(third.removed, 1);
  assert.equal(rag.search('saffron cardamom')[0].relPath, 'notes.txt');
  assert.equal(rag.search('theme dark').length, 0);

  // Smarter offline recall: stemming, filename/path boost, and prefix matching.
  const stemHits = rag.search('calibrating valves');
  assert.equal(stemHits[0]?.relPath, 'manual.pdf', 'stemmed query matches valve calibration');
  const idxHits = rag.search('indexing documents');
  assert.equal(idxHits[0]?.relPath, 'roadmap.md', 'stemmed query matches document indexing');
  const pathBoost = rag.search('roadmap');
  assert.equal(pathBoost[0]?.relPath, 'roadmap.md', 'filename match boosts roadmap.md');
  const prefixHits = rag.search('quant');
  assert.equal(prefixHits[0]?.relPath, path.join('Data', 'research.txt'), 'prefix fallback finds quantum');

  assert.match(await indexTool.execute({}), /Total: 4 files/);
  rag.close();

  // Hybrid semantic recall (zero lexical overlap) + graceful fallback when embedder fails.
  const { cosineSim, createEmbedder, l2Normalize, localEmbed, packVector, reciprocalRankFusion, unpackVector } = await import('../embeddings.mjs');
  const norm = l2Normalize([3, 4, 0, 0]);
  assert.ok(Math.abs(Math.hypot(norm[0], norm[1]) - 1) < 1e-5, 'l2Normalize produces unit vector');
  const round = unpackVector(packVector(norm));
  assert.ok(Math.abs(cosineSim(norm, round) - 1) < 1e-5, 'pack/unpack round-trips vector');
  assert.ok(cosineSim(localEmbed('valve calibration'), localEmbed('calibrating valves')) > 0.4, 'localEmbed captures stems');
  const rrfScores = reciprocalRankFusion([{ ids: ['a', 'b'], weight: 1 }, { ids: ['b', 'c'], weight: 1 }], { k: 60 });
  assert.ok(rrfScores.get('b') > rrfScores.get('a') && rrfScores.get('a') > rrfScores.get('c'), 'RRF ranks consensus item first');

  // Verify Gemini embedder normalizes sub-3072 vectors and honors 429 cooldown.
  let fetchCalls = 0;
  let force429 = false;
  const gEmb = createEmbedder({
    dim: 4,
    resolveCreds: async () => ({ provider: 'gemini', apiKey: 'test-key' }),
    fetchImpl: async (url) => {
      fetchCalls++;
      if (force429) return { ok: false, status: 429, json: async () => ({}) };
      if (String(url).includes(':batchEmbedContents')) {
        return { ok: true, status: 200, json: async () => ({ embeddings: [{ values: [3, 4, 0, 0] }, { values: [0, 0, 5, 12] }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ embedding: { values: [6, 8, 0, 0] } }) };
    },
  });
  const qRes = await gEmb.embedQuery('hello');
  assert.ok(Math.abs(Math.hypot(...qRes.vector) - 1) < 1e-5, 'Gemini sub-3072 query embedding is L2-normalized');
  const dRes = await gEmb.embedDocuments(['doc1', 'doc2']);
  assert.ok(Math.abs(Math.hypot(...dRes.vectors[1]) - 1) < 1e-5, 'Gemini batch embeddings are L2-normalized');
  force429 = true;
  assert.equal(await gEmb.embedQuery('trigger-429'), null, 'HTTP 429 returns null gracefully');
  const callsAfter429 = fetchCalls;
  assert.equal(await gEmb.embedQuery('during-cooldown'), null, 'cooldown skips network call');
  assert.equal(fetchCalls, callsAfter429, 'no fetch issued during cooldown');

  const semData = path.join(tmp, 'sem-data');
  const semDocs = path.join(home, 'SemNotes');
  fs.mkdirSync(semData, { recursive: true });
  fs.mkdirSync(semDocs, { recursive: true });
  fs.writeFileSync(path.join(semDocs, 'cars.md'), 'Tips for improving car gas mileage on highway trips.\n');
  fs.writeFileSync(path.join(semDocs, 'pasta.md'), 'Boil salted water before adding fresh pasta dough.\n');
  let failQuery = false;
  const mockEmbedder = {
    embedDocuments: async (texts) => ({
      model: 'mock-4',
      vectors: texts.map((t) => l2Normalize(/car gas mileage/i.test(t) ? [1, 0, 0, 0] : [0, 1, 0, 0])),
    }),
    embedQuery: async (q) => {
      if (failQuery) throw new Error('offline');
      if (/automobile fuel economy/i.test(q)) return { model: 'mock-4', vector: l2Normalize([1, 0, 0, 0]) };
      return null;
    },
  };
  const semRag = createRagIndex({ dir: semData, home, embedder: mockEmbedder });
  try {
    await semRag.indexDirs([semDocs]);
    assert.equal(semRag.stats().semanticChunks, 2, 'semantic vectors stored in SQLite');
    const semHits = await semRag.searchAsync('automobile fuel economy');
    assert.equal(semHits[0]?.relPath, 'cars.md', 'semantic recall finds car gas mileage with zero keyword overlap');
    failQuery = true;
    const fallbackHits = await semRag.searchAsync('pasta dough');
    assert.equal(fallbackHits[0]?.relPath, 'pasta.md', 'falls back to FTS5 BM25 when embedder throws');

    // ensureFresh skips repeated scan within minIntervalMs and indexes newly added DOCX once interval passes.
    assert.equal(await gEmb.activeModel(), null, 'activeModel respects cooldown');
    const zlib = await import('node:zlib');
    const makeDocx = (text) => {
      const nameBuf = Buffer.from('word/document.xml', 'utf8');
      const raw = Buffer.from(`<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`, 'utf8');
      const comp = zlib.deflateRawSync(raw);
      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
      lfh.writeUInt32LE(comp.length, 18); lfh.writeUInt32LE(raw.length, 22); lfh.writeUInt16LE(nameBuf.length, 26);
      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(0x02014b50, 0); cdh.writeUInt16LE(20, 4); cdh.writeUInt16LE(20, 6); cdh.writeUInt16LE(8, 10);
      cdh.writeUInt32LE(comp.length, 20); cdh.writeUInt32LE(raw.length, 24); cdh.writeUInt16LE(nameBuf.length, 28);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
      eocd.writeUInt32LE(cdh.length + nameBuf.length, 12); eocd.writeUInt32LE(lfh.length + nameBuf.length + comp.length, 16);
      return Buffer.concat([lfh, nameBuf, comp, cdh, nameBuf, eocd]);
    };
    fs.writeFileSync(path.join(semDocs, 'brief.docx'), makeDocx('Telemetry calibration protocol for orbital relays.'));
    assert.equal(await semRag.ensureFresh([semDocs], { minIntervalMs: 0 }).then((r) => r?.indexed), 1, 'ensureFresh indexes new DOCX');
    assert.equal(await semRag.ensureFresh([semDocs], { minIntervalMs: 60_000 }), null, 'ensureFresh skips within interval');
    assert.equal(semRag.search('orbital relays')[0]?.relPath, 'brief.docx', 'DOCX content is searchable via RAG');

    // local_vec fallback when FTS5 returns 0 exact matches (small typo/variant).
    const fuzzyHits = semRag.search('calibratd telemetr');
    assert.ok(fuzzyHits.some((h) => h.relPath === 'brief.docx'), 'local_vec fallback recalls DOCX on typo query when FTS5 misses');

    // backfillEmbeddings re-embeds chunks when activeModel changes.
    let modelVer = 'mock-5';
    const v2Emb = {
      get model() { return modelVer; },
      activeModel: async () => modelVer,
      embedDocuments: async (texts) => ({ model: modelVer, vectors: texts.map(() => l2Normalize([0, 0, 1, 0])) }),
      embedQuery: async () => null,
    };
    const v2Rag = createRagIndex({ dir: semData, home, embedder: v2Emb });
    try {
      const bf = await v2Rag.backfillEmbeddings({ batchSize: 10 });
      assert.equal(bf.updated, 3, 'backfillEmbeddings updates all chunks to new model');
      assert.equal(bf.remaining, 0);
    } finally {
      v2Rag.close();
    }
  } finally {
    semRag.close();
  }

  // Embedder exposes model getter and activeModel() before cooldown.
  const cleanEmb = createEmbedder({
    dim: 4,
    resolveCreds: async () => ({ provider: 'openai', apiKey: 'k' }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ embedding: [1, 0, 0, 0] }] }) }),
  });
  assert.equal(cleanEmb.model, null);
  assert.match(await cleanEmb.activeModel(), /text-embedding-3-small/);
  assert.equal(cleanEmb.model, await cleanEmb.activeModel());
} finally {
  rag?.close?.();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('rag tests: passed');
