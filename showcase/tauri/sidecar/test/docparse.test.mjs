// Universal document/archive/image parser tests (pure Node 22 ZIP/OOXML/RTF/PDF/PNG). Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  extractDocumentText,
  extractDocx,
  extractPdfPages,
  extractPptx,
  extractRtf,
  extractXlsx,
  extractZipSafe,
  listZipEntries,
  parsePageRanges,
  readLocalImage,
  readZipEntry,
} from '../docparse.mjs';

/** Build a minimal valid ZIP buffer in memory using stored (method 0) or DEFLATE (method 8). */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data, deflate = true } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const comp = deflate ? zlib.deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + comp.length;
  }
  const cdSize = centralParts.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

// 1. ZIP stored + DEFLATE + zip-slip + zip-bomb + safe extract skipping .env.
{
  const zip = buildZip([
    { name: 'hello.txt', data: 'Hello stored!', deflate: false },
    { name: 'sub/note.md', data: 'Compressed markdown content.', deflate: true },
    { name: '../evil.txt', data: 'nope' },
    { name: '/etc/passwd', data: 'nope' },
    { name: 'C:\\Windows\\bad.txt', data: 'nope' },
    { name: '.env', data: 'SECRET=123' },
  ]);
  const listing = listZipEntries(zip);
  assert.equal(listing.total, 6);
  assert.equal(listing.entries.find((e) => e.name === 'hello.txt').safe, true);
  assert.equal(listing.entries.find((e) => e.name === '../evil.txt').safe, false);
  assert.equal(readZipEntry(zip, 'hello.txt').toString('utf8'), 'Hello stored!');
  assert.equal(readZipEntry(zip, 'sub/note.md').toString('utf8'), 'Compressed markdown content.');
  assert.throws(() => readZipEntry(zip, '../evil.txt'), /Blocked for safety/);
  assert.throws(() => readZipEntry(zip, '/etc/passwd'), /Blocked for safety/);
  assert.throws(() => readZipEntry(zip, 'C:\\Windows\\bad.txt'), /Blocked for safety/);

  // Zip-bomb guard on maxOutputLength
  const bomb = buildZip([{ name: 'big.txt', data: 'A'.repeat(20_000), deflate: true }]);
  assert.throws(() => readZipEntry(bomb, 'big.txt', { maxBytes: 1000 }), /size limit/);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-docparse-'));
  try {
    const out = path.join(tmp, 'out');
    const res = await extractZipSafe(zip, out, { home: tmp });
    assert.deepEqual(res.extracted.sort(), ['hello.txt', 'sub/note.md']);
    assert.ok(res.skipped.some((s) => s.name === '../evil.txt'));
    assert.ok(res.skipped.some((s) => s.name === '.env'));
    assert.equal(await fs.readFile(path.join(out, 'sub', 'note.md'), 'utf8'), 'Compressed markdown content.');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

// 2. DOCX extraction (paragraphs, entities, tables).
{
  const docx = buildZip([
    {
      name: 'word/document.xml',
      data: `<w:document><w:body>
        <w:p><w:r><w:t>Project &amp; Budget</w:t></w:r></w:p>
        <w:tbl>
          <w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:p><w:r><w:t>Servers</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>$420</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>
        <w:p><w:r><w:t>Approved by team.</w:t></w:r></w:p>
      </w:body></w:document>`,
    },
  ]);
  const text = extractDocx(docx);
  assert.match(text, /Project & Budget/);
  assert.match(text, /\| Item \| Cost \|/);
  assert.match(text, /\| Servers \| \$420 \|/);
  assert.match(text, /Approved by team\./);
}

// 3. XLSX extraction (2 sheets, sharedStrings, inlineStr, numbers, booleans).
{
  const xlsx = buildZip([
    {
      name: 'xl/workbook.xml',
      data: `<workbook><sheets>
        <sheet name="Summary" sheetId="1" r:id="rId1"/>
        <sheet name="Data" sheetId="2" r:id="rId2"/>
      </sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<Relationships>
        <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>
      </Relationships>`,
    },
    {
      name: 'xl/sharedStrings.xml',
      data: `<sst><si><t>Metric</t></si><si><t>Value</t></si><si><t>Latency</t></si></sst>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>145</v></c></row>
      </sheetData></worksheet>`,
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      data: `<worksheet><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>Flag</t></is></c><c r="B1" t="inlineStr"><is><t>On</t></is></c></row>
        <row r="2"><c r="A2" t="str"><v>FastMode</v></c><c r="B2" t="b"><v>1</v></c></row>
      </sheetData></worksheet>`,
    },
  ]);
  const s1 = extractXlsx(xlsx);
  assert.match(s1, /Sheets: Summary, Data \| Active: Summary/);
  assert.match(s1, /\| Latency \| 145 \|/);
  const s2 = extractXlsx(xlsx, { sheet: 'data' });
  assert.match(s2, /Active: Data/);
  assert.match(s2, /\| FastMode \| TRUE \|/);
  assert.throws(() => extractXlsx(xlsx, { sheet: 'Missing' }), /Available sheets: Summary, Data/);
}

// 4. PPTX extraction (ordered slides + speaker notes).
{
  const pptx = buildZip([
    { name: 'ppt/slides/slide2.xml', data: '<p:sld><a:p><a:r><a:t>Second slide</a:t></a:r></a:p></p:sld>' },
    { name: 'ppt/slides/slide1.xml', data: '<p:sld><a:p><a:r><a:t>Title Deck</a:t></a:r></a:p></p:sld>' },
    { name: 'ppt/notesSlides/notesSlide1.xml', data: '<p:notes><a:p><a:r><a:t>Welcome audience</a:t></a:r></a:p></p:notes>' },
  ]);
  const text = extractPptx(pptx);
  assert.ok(text.indexOf('Slide 1') < text.indexOf('Slide 2'));
  assert.match(text, /Title Deck[\s\S]*\[Notes\]: Welcome audience[\s\S]*Second slide/);
}

// 5. RTF extraction.
{
  const rtf = '{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red0\\green0\\blue0;}Hello\\tab world\\par Next line\\endash ok \\u233?}';
  const text = extractRtf(rtf);
  assert.equal(text, 'Hello\tworld\nNext line–ok é');
}

// 6. PDF page range parsing + injected extractPdfPages.
{
  assert.deepEqual(parsePageRanges('1-3, 5', 6), [1, 2, 3, 5]);
  assert.deepEqual(parsePageRanges('', 3), [1, 2, 3]);
  assert.throws(() => parsePageRanges('9-12', 4), /No pages/);
  const res = await extractPdfPages(Buffer.from('%PDF-1.4'), {
    pages: '2,4',
    extractPdf: async () => [
      { page: 1, text: 'one' },
      { page: 2, text: 'two' },
      { page: 3, text: 'three' },
      { page: 4, text: 'four' },
    ],
  });
  assert.equal(res.totalPages, 4);
  assert.deepEqual(res.selectedPages, [2, 4]);
  assert.match(res.text, /Page 2 of 4[\s\S]*two[\s\S]*Page 4 of 4[\s\S]*four/);
  assert.doesNotMatch(res.text, /three/);
}

// 7. Local PNG dimension parsing + unified extractDocumentText.
{
  const pngHeader = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngHeader, 0);
  pngHeader.writeUInt32BE(13, 8);
  pngHeader.write('IHDR', 12, 'ascii');
  pngHeader.writeUInt32BE(2, 16);
  pngHeader.writeUInt32BE(3, 20);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-img-'));
  try {
    const imgPath = path.join(tmp, 'tiny.png');
    await fs.writeFile(imgPath, pngHeader);
    const info = await readLocalImage(imgPath);
    assert.equal(info.mediaType, 'image/png');
    assert.equal(info.width, 2);
    assert.equal(info.height, 3);
    assert.ok(info.data.length > 0);

    const rtfPath = path.join(tmp, 'note.rtf');
    await fs.writeFile(rtfPath, '{\\rtf1 Hello RTF\\par Line 2}');
    assert.equal(await extractDocumentText(rtfPath), 'Hello RTF\nLine 2');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

console.log('docparse tests: passed');
