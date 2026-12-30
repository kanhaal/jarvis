// Universal zero-dependency document, Office (DOCX/XLSX/PPTX), RTF, PDF, ZIP, and local image parser.
// Uses only Node 22 built-ins plus the already-bundled `unpdf` dynamic import and safety.mjs archive/read guards.
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { BLOCK, checkArchivePath, checkRead } from './safety.mjs';

export const MAX_ZIP_ENTRY_BYTES = 10 * 1024 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 500;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
export const OFFICE_EXTS = new Set(['.docx', '.xlsx', '.pptx', '.rtf']);
export const DOC_READ_EXTS = new Set(['.pdf', '.docx', '.xlsx', '.pptx', '.rtf', '.zip', ...IMAGE_EXTS]);

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

/** Decode common XML / HTML character entities. */
export function decodeXmlEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x')) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    if (ent.startsWith('#')) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return m;
  });
}

const stripTags = (xml) => decodeXmlEntities(String(xml ?? '').replace(/<[^>]+>/g, ''));

// ---------- Pure-Node ZIP reader & safe extractor ----------

function findEocdOffset(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return -1;
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= buf.length) return i;
    }
  }
  return -1;
}

/** Parse Central Directory entries from a ZIP buffer. */
export function parseZipEntries(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const eocd = findEocdOffset(b);
  if (eocd < 0) throw new Error('Invalid or truncated ZIP archive (missing end-of-central-directory).');
  const totalEntries = b.readUInt16LE(eocd + 10);
  const cdOffset = b.readUInt32LE(eocd + 16);
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > b.length || b.readUInt32LE(pos) !== CD_SIG) {
      throw new Error('Corrupt ZIP central directory.');
    }
    const method = b.readUInt16LE(pos + 10);
    const compressedSize = b.readUInt32LE(pos + 20);
    const uncompressedSize = b.readUInt32LE(pos + 24);
    const nameLen = b.readUInt16LE(pos + 28);
    const extraLen = b.readUInt16LE(pos + 30);
    const commentLen = b.readUInt16LE(pos + 32);
    const extAttrs = b.readUInt32LE(pos + 38);
    const localHeaderOffset = b.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > b.length) {
      throw new Error('Truncated ZIP entry metadata.');
    }
    const rawName = b.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const isSymlink = ((extAttrs >>> 16) & 0o170000) === 0o120000;
    const isDir = rawName.endsWith('/') || rawName.endsWith('\\');
    const pathCheck = checkArchivePath(rawName);
    entries.push({
      name: rawName,
      normalizedName: rawName.replace(/\\/g, '/'),
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDir,
      isSymlink,
      safe: pathCheck.level !== BLOCK && !isSymlink,
      unsafeReason: isSymlink ? 'symbolic links inside archives are skipped' : pathCheck.reason,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Return a safe listing of archive entries (capped at MAX_ZIP_ENTRIES). */
export function listZipEntries(buf, { maxEntries = MAX_ZIP_ENTRIES } = {}) {
  const all = parseZipEntries(buf);
  const shown = all.slice(0, maxEntries).map((e) => ({
    name: e.normalizedName,
    isDir: e.isDir,
    compressedSize: e.compressedSize,
    uncompressedSize: e.uncompressedSize,
    safe: e.safe,
    ...(e.safe ? {} : { reason: e.unsafeReason }),
  }));
  return { total: all.length, truncated: all.length > maxEntries, entries: shown };
}

function readEntryBuffer(buf, entry, maxBytes) {
  const check = checkArchivePath(entry.name);
  if (check.level === BLOCK) throw new Error(`Blocked for safety: ${check.reason}`);
  if (entry.isSymlink) throw new Error(`Blocked for safety: archive entry "${entry.name}" is a symbolic link.`);
  if (entry.uncompressedSize > maxBytes) {
    throw new Error(`Archive entry "${entry.name}" exceeds size limit (${entry.uncompressedSize} > ${maxBytes} bytes).`);
  }
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== LFH_SIG) {
    throw new Error(`Corrupt local file header for "${entry.name}".`);
  }
  const localNameLen = buf.readUInt16LE(off + 26);
  const localExtraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new Error(`Truncated archive data for "${entry.name}".`);
  }
  const comp = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (comp.length > maxBytes) {
      throw new Error(`Archive entry "${entry.name}" exceeds size limit (${comp.length} > ${maxBytes} bytes).`);
    }
    return Buffer.from(comp);
  }
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(comp, { maxOutputLength: maxBytes });
    } catch (err) {
      if (err?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength/i.test(String(err?.message ?? ''))) {
        throw new Error(`Archive entry "${entry.name}" exceeded decompressed size limit (${maxBytes} bytes; possible zip bomb).`);
      }
      throw new Error(`Failed to decompress "${entry.name}": ${err?.message || String(err)}`);
    }
  }
  throw new Error(`Unsupported ZIP compression method ${entry.method} for "${entry.name}".`);
}

/** Read and safely decompress a single named entry from a ZIP buffer. */
export function readZipEntry(buf, entryName, { maxBytes = MAX_ZIP_ENTRY_BYTES } = {}) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const check = checkArchivePath(entryName);
  if (check.level === BLOCK) throw new Error(`Blocked for safety: ${check.reason}`);
  const want = String(entryName).replace(/\\/g, '/').replace(/^\.\//, '');
  const entries = parseZipEntries(b);
  const hit = entries.find((e) => !e.isDir && e.normalizedName.replace(/^\.\//, '') === want);
  if (!hit) throw new Error(`Entry "${entryName}" not found in archive.`);
  return readEntryBuffer(b, hit, maxBytes);
}

/** Safely extract a ZIP buffer into destDir with zip-slip, secret-path, symlink, and zip-bomb protections. */
export async function extractZipSafe(buf, destDir, { home, maxTotalBytes = MAX_ZIP_TOTAL_BYTES, maxEntries = MAX_ZIP_ENTRIES, maxEntryBytes = MAX_ZIP_ENTRY_BYTES } = {}) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const entries = parseZipEntries(b);
  const root = path.resolve(destDir);
  const rootPrefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  await fs.mkdir(root, { recursive: true });
  const extracted = [];
  const skipped = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (extracted.length + skipped.length >= maxEntries && extracted.length >= maxEntries) {
      skipped.push({ name: entry.normalizedName, reason: `entry cap (${maxEntries}) reached` });
      continue;
    }
    if (!entry.safe) {
      skipped.push({ name: entry.normalizedName, reason: entry.unsafeReason || 'unsafe archive path' });
      continue;
    }
    const cleanRel = entry.normalizedName.replace(/^\.\//, '');
    if (!cleanRel) continue;
    const destPath = path.resolve(root, cleanRel);
    if (destPath !== root && !destPath.startsWith(rootPrefix)) {
      skipped.push({ name: entry.normalizedName, reason: 'escapes destination directory' });
      continue;
    }
    if (home && checkRead(destPath, home).level === BLOCK) {
      skipped.push({ name: entry.normalizedName, reason: 'blocked secret or protected path' });
      continue;
    }
    if (entry.isDir) {
      await fs.mkdir(destPath, { recursive: true });
      continue;
    }
    const remaining = maxTotalBytes - totalBytes;
    if (remaining <= 0) {
      throw new Error(`Archive extraction exceeded total size limit (${maxTotalBytes} bytes; possible zip bomb).`);
    }
    const data = readEntryBuffer(b, entry, Math.min(maxEntryBytes, remaining));
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`Archive extraction exceeded total size limit (${maxTotalBytes} bytes; possible zip bomb).`);
    }
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, data);
    extracted.push(path.relative(root, destPath).split(path.sep).join('/'));
  }

  return { extracted, skipped, totalBytes };
}

// ---------- OOXML & rich document extractors ----------

function docxBlockToText(xml) {
  const out = [];
  // Split into top-level tables and paragraphs in document order.
  const tokenRe = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  const parseParagraph = (pXml) => {
    const withBreaks = pXml
      .replace(/<w:tab\b[^/]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^/]*\/>/g, '\n');
    const pieces = [];
    for (const m of withBreaks.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|(\t|\n)/g)) {
      if (m[2]) pieces.push(m[2]);
      else pieces.push(decodeXmlEntities(m[1]));
    }
    return pieces.join('').replace(/[ \t]+$/gm, '').trim();
  };
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    const block = m[0];
    if (block.startsWith('<w:tbl')) {
      const rows = [];
      for (const tr of block.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [];
        for (const tc of tr[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)) {
          const ps = [...tc[1].matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)].map((pm) => parseParagraph(pm[0])).filter(Boolean);
          cells.push(ps.join(' / ').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' '));
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) {
        const width = Math.max(...rows.map((r) => r.length));
        const pad = (r) => [...r, ...Array(Math.max(0, width - r.length)).fill('')];
        out.push(`| ${pad(rows[0]).join(' | ')} |`);
        out.push(`| ${Array(width).fill('---').join(' | ')} |`);
        for (let i = 1; i < rows.length; i++) out.push(`| ${pad(rows[i]).join(' | ')} |`);
      }
    } else {
      const text = parseParagraph(block);
      if (text) out.push(text);
    }
  }
  return out.join('\n\n').trim();
}

/** Extract text and Markdown pipe tables from a DOCX buffer. */
export function extractDocx(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const entries = parseZipEntries(b);
  const byName = new Map(entries.filter((e) => !e.isDir && e.safe).map((e) => [e.normalizedName, e]));
  const docEntry = byName.get('word/document.xml');
  if (!docEntry) throw new Error('Invalid DOCX file (missing word/document.xml).');

  const sections = [];
  const headers = [...byName.keys()].filter((n) => /^word\/header\d*\.xml$/i.test(n)).sort();
  const footers = [...byName.keys()].filter((n) => /^word\/footer\d*\.xml$/i.test(n)).sort();
  const footnotes = [...byName.keys()].filter((n) => /^word\/footnotes\.xml$/i.test(n));

  for (const h of headers) {
    const t = docxBlockToText(readEntryBuffer(b, byName.get(h), MAX_ZIP_ENTRY_BYTES).toString('utf8'));
    if (t) sections.push(t);
  }
  const body = docxBlockToText(readEntryBuffer(b, docEntry, MAX_ZIP_ENTRY_BYTES).toString('utf8'));
  if (body) sections.push(body);
  for (const fn of footnotes) {
    const t = docxBlockToText(readEntryBuffer(b, byName.get(fn), MAX_ZIP_ENTRY_BYTES).toString('utf8'));
    if (t) sections.push(`[Footnotes]\n${t}`);
  }
  for (const f of footers) {
    const t = docxBlockToText(readEntryBuffer(b, byName.get(f), MAX_ZIP_ENTRY_BYTES).toString('utf8'));
    if (t) sections.push(t);
  }
  return sections.join('\n\n').trim();
}

function colLettersToIndex(ref) {
  const letters = /^[A-Z]+/i.exec(String(ref ?? ''))?.[0]?.toUpperCase() ?? '';
  if (!letters) return -1;
  let idx = 0;
  for (let i = 0; i < letters.length; i++) idx = idx * 26 + (letters.charCodeAt(i) - 64);
  return idx - 1;
}

function parseSharedStrings(xml) {
  const out = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const parts = [];
    for (const t of si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) parts.push(decodeXmlEntities(t[1]));
    out.push(parts.join(''));
  }
  return out;
}

function resolveWorkbookTarget(target) {
  const t = String(target ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!t) return '';
  if (t.startsWith('xl/')) return t;
  return `xl/${t.replace(/^\.\//, '')}`;
}

function attrOf(tag, name) {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  return decodeXmlEntities(re.exec(tag)?.[1] ?? '');
}

/** Extract sheet list and formatted rows from an XLSX buffer. */
export function extractXlsx(buf, { sheet, offset = 1, limit = 200 } = {}) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const entries = parseZipEntries(b);
  const byName = new Map(entries.filter((e) => !e.isDir && e.safe).map((e) => [e.normalizedName, e]));
  const wbEntry = byName.get('xl/workbook.xml');
  if (!wbEntry) throw new Error('Invalid XLSX file (missing xl/workbook.xml).');

  const relsMap = new Map();
  const relsEntry = byName.get('xl/_rels/workbook.xml.rels');
  if (relsEntry) {
    const relsXml = readEntryBuffer(b, relsEntry, MAX_ZIP_ENTRY_BYTES).toString('utf8');
    for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const id = attrOf(m[0], 'Id');
      const target = resolveWorkbookTarget(attrOf(m[0], 'Target'));
      if (id && target) relsMap.set(id, target);
    }
  }

  const wbXml = readEntryBuffer(b, wbEntry, MAX_ZIP_ENTRY_BYTES).toString('utf8');
  const sheets = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = attrOf(m[0], 'name') || `Sheet${sheets.length + 1}`;
    const rid = attrOf(m[0], 'r:id');
    const target = relsMap.get(rid) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    if (byName.has(target)) sheets.push({ name, target });
  }
  if (!sheets.length) {
    const fallback = [...byName.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n)).sort();
    for (const [i, target] of fallback.entries()) sheets.push({ name: `Sheet${i + 1}`, target });
  }
  if (!sheets.length) throw new Error('XLSX workbook contains no readable worksheets.');

  let active = sheets[0];
  if (sheet != null && String(sheet).trim() !== '') {
    const want = String(sheet).trim();
    const asNum = /^\d+$/.test(want) ? Number(want) : -1;
    const hit = sheets.find((s) => s.name === want)
      ?? sheets.find((s) => s.name.toLowerCase() === want.toLowerCase())
      ?? (asNum >= 1 && asNum <= sheets.length ? sheets[asNum - 1] : null);
    if (!hit) throw new Error(`Sheet "${want}" not found. Available sheets: ${sheets.map((s) => s.name).join(', ')}.`);
    active = hit;
  }

  const ssEntry = byName.get('xl/sharedStrings.xml');
  const shared = ssEntry ? parseSharedStrings(readEntryBuffer(b, ssEntry, MAX_ZIP_ENTRY_BYTES).toString('utf8')) : [];
  const wsXml = readEntryBuffer(b, byName.get(active.target), MAX_ZIP_ENTRY_BYTES).toString('utf8');

  const rows = [];
  let maxCols = 0;
  for (const rm of wsXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    let nextCol = 0;
    for (const cm of rm[1].matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const inner = cm[2] ?? '';
      const ref = attrOf(attrs, 'r');
      const col = ref ? colLettersToIndex(ref) : nextCol;
      const type = attrOf(attrs, 't');
      let val = '';
      if (type === 'inlineStr') {
        val = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXmlEntities(t[1])).join('');
      } else {
        const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const rawV = vm ? decodeXmlEntities(vm[1]) : '';
        if (type === 's') {
          const idx = Number.parseInt(rawV, 10);
          val = Number.isInteger(idx) && idx >= 0 && idx < shared.length ? shared[idx] : rawV;
        } else if (type === 'b') {
          val = rawV === '1' ? 'TRUE' : 'FALSE';
        } else {
          val = rawV;
        }
      }
      if (col >= 0) {
        while (row.length < col) row.push('');
        row[col] = val.replace(/\s*\r?\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
        nextCol = col + 1;
      }
    }
    if (row.some((c) => c !== '')) {
      maxCols = Math.max(maxCols, row.length);
      rows.push(row);
    }
  }

  const totalRows = rows.length;
  const start = Math.max(1, Number(offset) || 1);
  const count = Math.max(1, Math.min(2000, Number(limit) || 200));
  const end = Math.min(totalRows, start + count - 1);
  const header = `Sheets: ${sheets.map((s) => s.name).join(', ')} | Active: ${active.name} (rows ${totalRows ? start : 0}–${totalRows ? end : 0} of ${totalRows})`;
  if (!totalRows || start > totalRows) return header;

  const slice = rows.slice(start - 1, end);
  const width = Math.max(1, maxCols);
  const pad = (r) => [...r, ...Array(Math.max(0, width - r.length)).fill('')];
  const lines = [header, ''];
  lines.push(`| ${pad(slice[0]).join(' | ')} |`);
  lines.push(`| ${Array(width).fill('---').join(' | ')} |`);
  for (let i = 1; i < slice.length; i++) lines.push(`| ${pad(slice[i]).join(' | ')} |`);
  return lines.join('\n');
}

function extractDrawingText(xml) {
  const paras = [];
  for (const pm of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const line = pm[1].replace(/<a:br\b[^/]*\/>/g, '\n');
    const pieces = [];
    for (const m of line.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>|(\n)/g)) {
      if (m[2]) pieces.push('\n');
      else pieces.push(decodeXmlEntities(m[1]));
    }
    const text = pieces.join('').trim();
    if (text) paras.push(text);
  }
  return paras.join('\n').trim() || stripTags(xml).replace(/\s+/g, ' ').trim();
}

/** Extract ordered slides and optional speaker notes from a PPTX buffer. */
export function extractPptx(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const entries = parseZipEntries(b);
  const byName = new Map(entries.filter((e) => !e.isDir && e.safe).map((e) => [e.normalizedName, e]));
  const slides = [];
  for (const name of byName.keys()) {
    const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
    if (m) slides.push({ num: Number(m[1]), name });
  }
  if (!slides.length) throw new Error('Invalid PPTX file (no slides found).');
  slides.sort((a, z) => a.num - z.num);

  const out = [];
  for (const sl of slides) {
    const body = extractDrawingText(readEntryBuffer(b, byName.get(sl.name), MAX_ZIP_ENTRY_BYTES).toString('utf8'));
    const notesName = `ppt/notesSlides/notesSlide${sl.num}.xml`;
    const notesEntry = byName.get(notesName);
    const notes = notesEntry ? extractDrawingText(readEntryBuffer(b, notesEntry, MAX_ZIP_ENTRY_BYTES).toString('utf8')) : '';
    const block = [`--- Slide ${sl.num} ---`, body, ...(notes ? [`[Notes]: ${notes}`] : [])].filter(Boolean).join('\n');
    out.push(block);
  }
  return out.join('\n\n').trim();
}

/** Convert RTF text to plain readable text, stripping header metadata groups. */
export function extractRtf(rawText) {
  const s = String(rawText ?? '');
  const skipGroups = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'themedata', 'colorschememapping', 'datastore', 'latentstyles']);
  let out = '';
  let depth = 0;
  let skipDepth = -1;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{') {
      depth++;
      if (skipDepth < 0) {
        const rest = s.slice(i + 1, i + 24);
        const dest = /^\\\*\\[a-z]+|^\\([a-z]+)/i.exec(rest);
        if (rest.startsWith('\\*') || (dest && dest[1] && skipGroups.has(dest[1].toLowerCase()))) {
          skipDepth = depth;
        }
      }
      i++;
      continue;
    }
    if (ch === '}') {
      if (skipDepth === depth) skipDepth = -1;
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (skipDepth >= 0) { i++; continue; }
    if (ch === '\\') {
      const next = s[i + 1] ?? '';
      if (next === '\\' || next === '{' || next === '}') { out += next; i += 2; continue; }
      if (next === '\n' || next === '\r') { out += '\n'; i += 2; continue; }
      if (next === "'") {
        const hex = s.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += Buffer.from([Number.parseInt(hex, 16)]).toString('latin1');
          i += 4;
          continue;
        }
      }
      const uMatch = /^\\u(-?\d+)\??/.exec(s.slice(i, i + 12));
      if (uMatch) {
        let code = Number.parseInt(uMatch[1], 10);
        if (code < 0) code += 65536;
        if (code >= 0 && code <= 0x10ffff) out += String.fromCodePoint(code);
        i += uMatch[0].length;
        continue;
      }
      const cw = /^\\([a-zA-Z]+)(-?\d*) ?/.exec(s.slice(i, i + 32));
      if (cw) {
        const word = cw[1].toLowerCase();
        if (word === 'par' || word === 'line' || word === 'row') out += '\n';
        else if (word === 'tab' || word === 'cell') out += '\t';
        else if (word === 'emdash') out += '—';
        else if (word === 'endash') out += '–';
        else if (word === 'lquote' || word === 'rquote') out += "'";
        else if (word === 'ldblquote' || word === 'rdblquote') out += '"';
        i += cw[0].length;
        continue;
      }
      i += 2;
      continue;
    }
    if (ch !== '\r' && ch !== '\n') out += ch;
    i++;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Parse page selection syntax like "1-5", "3", "1,3-4" into sorted unique 1-based page numbers within 1..totalPages. */
export function parsePageRanges(spec, totalPages) {
  const max = Math.max(0, Math.floor(Number(totalPages) || 0));
  if (!max) return [];
  const raw = String(spec ?? '').trim();
  if (!raw) return Array.from({ length: max }, (_, i) => i + 1);
  const picked = new Set();
  for (const part of raw.split(',')) {
    const p = part.trim();
    if (!p) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(p);
    if (range) {
      const a = Math.max(1, Number(range[1]));
      const b = Math.min(max, Number(range[2]));
      for (let k = a; k <= b; k++) picked.add(k);
    } else if (/^\d+$/.test(p)) {
      const n = Number(p);
      if (n >= 1 && n <= max) picked.add(n);
    } else {
      throw new Error(`Invalid page range "${p}". Use formats like "1-5", "3", or "1,3-4".`);
    }
  }
  if (!picked.size) throw new Error(`No pages in "${raw}" fall within 1–${max}.`);
  return [...picked].sort((a, b) => a - b);
}

async function defaultPdfExtract(buf) {
  const { extractText } = await import('unpdf');
  const res = await extractText(new Uint8Array(buf), { mergePages: false });
  const pages = Array.isArray(res?.text) ? res.text : [String(res?.text ?? '')];
  return pages.map((text, idx) => ({ page: idx + 1, text: String(text ?? '') }));
}

/** Extract text from selected PDF pages (uses bundled unpdf dynamically unless extractPdf is injected). */
export async function extractPdfPages(buf, { pages, extractPdf = defaultPdfExtract } = {}) {
  const rawPages = await extractPdf(buf);
  const all = (Array.isArray(rawPages) ? rawPages : []).map((p, idx) => ({
    page: typeof p?.page === 'number' ? p.page : idx + 1,
    text: String(p?.text ?? '').trim(),
  }));
  const totalPages = all.length;
  const selectedNums = parsePageRanges(pages, totalPages);
  const numSet = new Set(selectedNums);
  const chosen = all.filter((p) => numSet.has(p.page));
  const text = chosen.map((p) => `--- Page ${p.page} of ${totalPages} ---\n${p.text}`).join('\n\n');
  return { totalPages, selectedPages: selectedNums, pages: chosen, text };
}

// ---------- Local image reader ----------

function parseImageInfo(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mediaType: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 10 && (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return { mediaType: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    let width = 0, height = 0;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2 || i + 2 + len > buf.length) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        height = buf.readUInt16BE(i + 5);
        width = buf.readUInt16BE(i + 7);
        break;
      }
      i += 2 + len;
    }
    return { mediaType: 'image/jpeg', width, height };
  }
  if (buf.length >= 30 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = buf.subarray(12, 16).toString('ascii');
    let width = 0, height = 0;
    if (chunk === 'VP8X' && buf.length >= 30) {
      width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    } else if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
      width = 1 + (((b1 & 0x3f) << 8) | b0);
      height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    }
    return { mediaType: 'image/webp', width, height };
  }
  return null;
}

/** Validate and read a local PNG/JPEG/GIF/WebP image into a base64 content block payload. */
export async function readLocalImage(filePath, { maxBytes = MAX_IMAGE_BYTES } = {}) {
  const st = await fs.stat(filePath);
  if (!st.isFile()) throw new Error(`Not a file: ${filePath}`);
  if (st.size > maxBytes) throw new Error(`Image too large (${st.size} > ${maxBytes} bytes).`);
  const buf = await fs.readFile(filePath);
  const info = parseImageInfo(buf);
  if (!info) throw new Error(`Unsupported or corrupt image file: ${path.basename(filePath)}`);
  return { ...info, data: buf.toString('base64'), bytes: buf.length };
}

/** Unified file extractor for PDF, DOCX, XLSX, PPTX, and RTF paths. */
export async function extractDocumentText(filePath, opts = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = await fs.readFile(filePath);
  if (ext === '.pdf') return (await extractPdfPages(buf, opts)).text;
  if (ext === '.docx') return extractDocx(buf);
  if (ext === '.xlsx') return extractXlsx(buf, opts);
  if (ext === '.pptx') return extractPptx(buf);
  if (ext === '.rtf') return extractRtf(buf.toString('latin1'));
  return buf.toString('utf8');
}
