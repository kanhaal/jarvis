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

  const rag = createRagIndex({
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

  // Incremental re-index: unchanged files skipped and doc-index.json is not rewritten.
  const indexPath = path.join(data, 'doc-index.json');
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
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('rag tests: passed');
