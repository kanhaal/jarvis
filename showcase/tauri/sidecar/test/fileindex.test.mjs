// Local file index, known user-folder resolution, Windows Start Menu scanning, and open/find_file tool integration. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileIndex, looksLikeFileName, resolveKnownFolder } from '../fileindex.mjs';
import { createTools } from '../tools.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fileindex-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// looksLikeFileName distinguishes real user documents from web domains, URLs, app bundles, and executables.
{
  for (const ok of ['report.pdf', 'notes.txt', 'budget.xlsx', 'photo.jpg', 'archive.zip', 'Downloads/slides.pptx', 'C:\\Users\\k\\a.docx']) {
    assert.equal(looksLikeFileName(ok), true, `expected file name: ${ok}`);
  }
  for (const no of ['example.com', 'bbc.co.uk', 'https://example.com/a.pdf', 'www.report.pdf', 'Brave', 'Notes.app', 'setup.exe', 'run.bat', 'evil.ps1', '']) {
    assert.equal(looksLikeFileName(no), false, `expected NOT file name: ${no}`);
  }
}

// resolveKnownFolder handles standard folders, OneDrive fallbacks, subpaths, and second brain.
{
  const fakeHome = path.join(TMP, 'home-folders');
  const brain = path.join(fakeHome, 'Desktop', 'Test OS');
  fs.mkdirSync(path.join(fakeHome, 'Downloads'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, 'OneDrive', 'Documents'), { recursive: true });
  fs.mkdirSync(brain, { recursive: true });

  assert.equal(resolveKnownFolder('Downloads', { home: fakeHome }), path.join(fakeHome, 'Downloads'));
  assert.equal(resolveKnownFolder('my downloads folder', { home: fakeHome }), path.join(fakeHome, 'Downloads'));
  assert.equal(resolveKnownFolder('Documents', { home: fakeHome }), path.join(fakeHome, 'OneDrive', 'Documents'), 'falls back to OneDrive/Documents when ~/Documents is absent');
  assert.equal(resolveKnownFolder('Downloads/report.pdf', { home: fakeHome }), path.join(fakeHome, 'Downloads', 'report.pdf'));
  assert.equal(resolveKnownFolder('Second Brain', { home: fakeHome, secondBrainDir: brain }), brain);
  assert.equal(resolveKnownFolder('Spotify', { home: fakeHome }), null);
  assert.equal(resolveKnownFolder('Downloads', { home: 'C:\\Users\\test', exists: () => false }), 'C:\\Users\\test\\Downloads', 'preserves Windows separators');
  assert.equal(resolveKnownFolder('Downloads/report.pdf', { home: 'C:\\Users\\test', exists: () => false }), 'C:\\Users\\test\\Downloads\\report.pdf');
  assert.equal(resolveKnownFolder('Downloads', { home: '/tmp/u', exists: () => false }), '/tmp/u/Downloads', 'preserves POSIX separators even on Windows');
}

// createFileIndex searches safely, ranks by relevance & recency, excludes secrets & executables from auto-open.
{
  const home = path.join(TMP, 'home-index');
  const dl = path.join(home, 'Downloads');
  const docs = path.join(home, 'Documents');
  const ssh = path.join(home, '.ssh');
  fs.mkdirSync(dl, { recursive: true });
  fs.mkdirSync(docs, { recursive: true });
  fs.mkdirSync(ssh, { recursive: true });

  const oldPdf = path.join(dl, 'invoice_q3.pdf');
  const newPdf = path.join(dl, 'report_final.pdf');
  const exe = path.join(dl, 'setup.exe');
  const plan = path.join(docs, 'project_plan.docx');
  const secret = path.join(ssh, 'id_rsa');

  fs.writeFileSync(oldPdf, 'pdf1');
  fs.writeFileSync(newPdf, 'pdf2');
  fs.writeFileSync(exe, 'mz');
  fs.writeFileSync(plan, 'doc');
  fs.writeFileSync(secret, 'PRIVATE KEY');

  const past = new Date(Date.now() - 60_000);
  const now = new Date();
  fs.utimesSync(oldPdf, past, past);
  fs.utimesSync(newPdf, now, now);

  const idx = createFileIndex({ home, platform: 'linux' });
  const r1 = await idx.search({ query: 'report_final.pdf' });
  assert.equal(r1.matches[0]?.path, newPdf, 'exact filename match ranks first');

  const r2 = await idx.search({ type: 'pdf', latest: true });
  assert.equal(r2.matches[0]?.path, newPdf, 'latest pdf ranks newest file first');

  const r3 = await idx.search({ query: 'project plan' });
  assert.equal(r3.matches[0]?.path, plan, 'multi-token fuzzy search finds docx in Documents');

  const rSec = await idx.search({ query: 'id_rsa' });
  assert.equal(rSec.matches.length, 0, 'hidden/secret .ssh files are never indexed');

  const rExe = await idx.findBestOpenable({ query: 'setup.exe' });
  assert.equal(rExe.best, null, 'executables are never returned as openable');

  // Start Menu scanner filters out Uninstall/Readme/Startup shortcuts and caches apps synchronously.
  const sm = path.join(TMP, 'start-menu');
  fs.mkdirSync(path.join(sm, 'Startup'), { recursive: true });
  fs.mkdirSync(path.join(sm, 'Browsers'), { recursive: true });
  fs.writeFileSync(path.join(sm, 'Browsers', 'Brave Browser.lnk'), '');
  fs.writeFileSync(path.join(sm, 'Browsers', 'Uninstall Brave.lnk'), '');
  fs.writeFileSync(path.join(sm, 'Startup', 'AutoRunner.lnk'), '');

  const foundApp = await idx.findInstalledApp('brave', { startMenuDirs: [sm] });
  assert.equal(foundApp?.name, 'Brave Browser');
  assert.equal(await idx.findInstalledApp('uninstall', { startMenuDirs: [sm] }), null, 'uninstall shortcuts skipped');
  assert.equal(await idx.findInstalledApp('autorunner', { startMenuDirs: [sm] }), null, 'Startup folder skipped');
  assert.equal(idx.findCachedApp('brave')?.name, 'Brave Browser', 'sync cached app lookup works for fastpath');
  idx.addKnownAppNames(['Adobe Acrobat', 'Uninstall Helper']);
  assert.equal(idx.findCachedApp('acrobat')?.name, 'Adobe Acrobat');
  assert.equal(idx.findCachedApp('uninstall helper'), null);

  // Tools integration: find_file & open never rewrite report_final.pdf to https://report_final.pdf.
  const noop = async () => {};
  const { tools } = createTools({
    allowActions: () => true, ui: () => {}, ask: async () => false, openUrl: noop,
    onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '',
    userName: 'Test', fileIndex: idx,
  });
  const findFile = tools.find((t) => t.name === 'find_file');
  const openTool = tools.find((t) => t.name === 'open');
  assert.ok(findFile, 'find_file tool registered');

  const listOut = await findFile.execute({ query: 'report', folder: dl });
  assert.match(listOut, /report_final\.pdf/, 'find_file lists matching file');

  await assert.rejects(
    openTool.execute({ target: 'nonexistent_xyz_987.pdf' }),
    /Couldn't find a file named "nonexistent_xyz_987\.pdf"/,
    'missing .pdf reports missing file, never tries https:// or "no app called"',
  );
  await assert.rejects(
    openTool.execute({ target: exe }),
    /Blocked for safety/,
    'opening executable in Downloads is blocked by safety.mjs',
  );
  // Native Rust scan-dir integration: filters unsafe paths through safety.mjs and falls back to Node on error.
  {
    const scanCalls = [];
    const safeFile = path.join(dl, 'native_doc.pdf');
    const secretFile = path.join(home, '.ssh', 'id_rsa');
    fs.writeFileSync(safeFile, 'pdf');
    const rustIdx = createFileIndex({
      home,
      platform: 'linux',
      handsClient: {
        callJson: async (args) => {
          scanCalls.push(args);
          return {
            ok: true,
            entries: [
              { path: safeFile, name: 'native_doc.pdf', folder: 'Downloads', ext: 'pdf', size: 3, mtimeMs: Date.now() },
              { path: secretFile, name: 'id_rsa', folder: '.ssh', ext: '', size: 11, mtimeMs: Date.now() },
            ],
          };
        },
      },
    });
    const rustRes = await rustIdx.search({ folder: dl, query: 'native' });
    assert.equal(scanCalls[0]?.[0], 'scan-dir');
    assert.equal(rustRes.matches.length, 1);
    assert.equal(rustRes.matches[0]?.path, safeFile);

    const secCheck = await rustIdx.search({ folder: dl, query: 'id_rsa' });
    assert.equal(secCheck.matches.length, 0, 'blocked paths from scan-dir are filtered by safety.mjs');

    const fbIdx = createFileIndex({
      home,
      platform: 'linux',
      handsClient: { callJson: async () => { throw new Error('daemon unavailable'); } },
    });
    const fbRes = await fbIdx.search({ folder: dl, query: 'report_final.pdf' });
    assert.equal(fbRes.matches[0]?.path, newPdf, 'falls back to pure-Node scan on handsClient error');
  }

  // search_files uses handsClient grep-files when rg is absent for plain patterns (filtering blocked hits) and skips it for regex.
  {
    const searchDir = path.join(docs, 'grep_box');
    fs.mkdirSync(searchDir, { recursive: true });
    const okNote = path.join(searchDir, 'ok.md');
    const envFile = path.join(searchDir, '.env');
    fs.writeFileSync(okNote, 'Launch token beta-42\n');
    fs.writeFileSync(envFile, 'SECRET=beta-42\n');

    const grepCalls = [];
    const { tools: gTools } = createTools({
      allowActions: () => true, ui: () => {}, ask: async () => false, openUrl: noop,
      onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '',
      userName: 'Test', fileIndex: idx,
      handsClient: {
        callJson: async (args) => {
          grepCalls.push(args);
          if (args[0] === 'grep-files') {
            return {
              ok: true,
              hits: [
                { abs: okNote, rel: 'ok.md', line: 1, text: 'Launch token beta-42' },
                { abs: envFile, rel: '.env', line: 1, text: 'SECRET=beta-42' },
              ],
            };
          }
          return null;
        },
      },
    });
    const searchTool = gTools.find((t) => t.name === 'search_files');
    const origPath = process.env.PATH;
    try {
      process.env.PATH = '';
      const plainOut = await searchTool.execute({ pattern: 'beta-42', dir: searchDir });
      assert.equal(grepCalls[0]?.[0], 'grep-files');
      assert.match(plainOut, /ok\.md:1:Launch token beta-42/);
      assert.ok(!plainOut.includes('.env'), 'grep-files hits in .env are blocked by safety.mjs');

      grepCalls.length = 0;
      const reOut = await searchTool.execute({ pattern: 'beta-\\d+', dir: searchDir });
      assert.equal(grepCalls.length, 0, 'regex pattern bypasses literal grep-files');
      assert.match(reOut, /ok\.md:1:Launch token beta-42/);
    } finally {
      process.env.PATH = origPath;
    }
  }
}

console.log('fileindex tests: passed');
