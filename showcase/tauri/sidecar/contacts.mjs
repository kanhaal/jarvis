// Contacts manager with pure-JS fuzzy matching (Levenshtein + Dice bigram + prefix/word boost).
// Persists contacts in DATA_DIR/contacts.json and normalizes phone/WhatsApp numbers via safety.mjs.
import path from 'node:path';
import { z } from 'zod';
import { normalizePhone } from './safety.mjs';
import { readJson, writeJson } from './store.mjs';

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function diceBigrams(a, b) {
  if (a.length < 2 || b.length < 2) return 0;
  const counts = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const n = counts.get(bg) ?? 0;
    if (n > 0) {
      overlap++;
      counts.set(bg, n - 1);
    }
  }
  return (2 * overlap) / ((a.length - 1) + (b.length - 1));
}

/** Case-insensitive string similarity in [0, 1] combining Levenshtein, Dice bigrams, and prefix/word boost. */
export function similarity(a, b) {
  const s1 = String(a ?? '').trim().toLowerCase();
  const s2 = String(b ?? '').trim().toLowerCase();
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  const maxLen = Math.max(s1.length, s2.length);
  const lev = 1 - levenshtein(s1, s2) / maxLen;
  const dice = diceBigrams(s1, s2);
  let score = Math.max(lev, dice);
  if (s1.length >= 2) {
    const words = s2.split(/\s+/);
    if (s2.startsWith(s1) || words.includes(s1)) {
      score = Math.max(score, 0.85);
    }
  }
  return Math.max(0, Math.min(1, score));
}

const cleanAliases = (aliases) => {
  if (!Array.isArray(aliases)) return [];
  const seen = new Set();
  const out = [];
  for (const a of aliases) {
    const s = String(a ?? '').trim();
    const k = s.toLowerCase();
    if (!s || seen.has(k)) continue;
    seen.add(k);
    out.push(s.slice(0, 60));
    if (out.length >= 10) break;
  }
  return out;
};

const validatePhoneField = (val, label) => {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const norm = normalizePhone(s);
  if (!norm) throw new Error(`Invalid ${label} number "${s}". Use 7 to 15 digits (include country code).`);
  return norm;
};

export function createContacts({ dir } = {}) {
  const file = path.join(dir, 'contacts.json');
  let seq = 0;

  const loadAll = () => {
    const raw = readJson(file);
    if (Array.isArray(raw)) return raw;
    if (raw && Array.isArray(raw.contacts)) return raw.contacts;
    return [];
  };

  const saveAll = (contacts) => writeJson(file, { contacts });

  const list = () => loadAll().map((c) => ({ ...c, aliases: [...(c.aliases ?? [])] }));

  function resolve(query, { threshold = 0.65, ambiguityGap = 0.08 } = {}) {
    const q = String(query ?? '').trim();
    if (!q) return { status: 'none', matches: [] };
    const ql = q.toLowerCase();
    const qPhone = normalizePhone(q);
    const all = loadAll();

    // Exact pass: name, alias, email, or normalized phone/whatsapp.
    const exact = all.filter((c) => {
      if (String(c.name ?? '').trim().toLowerCase() === ql) return true;
      if ((c.aliases ?? []).some((a) => String(a).trim().toLowerCase() === ql)) return true;
      if (c.email && String(c.email).trim().toLowerCase() === ql) return true;
      if (qPhone) {
        const cp = normalizePhone(c.phone);
        const cw = normalizePhone(c.whatsapp);
        if (cp === qPhone || cw === qPhone) return true;
      }
      return false;
    });
    if (exact.length === 1) return { status: 'exact', contact: exact[0], score: 1.0, matches: exact };
    if (exact.length > 1) return { status: 'ambiguous', matches: exact };

    // Fuzzy pass over name and aliases.
    const hits = [];
    for (const c of all) {
      const labels = [c.name, ...(c.aliases ?? [])].filter(Boolean);
      let best = 0;
      for (const lbl of labels) {
        const s = similarity(q, lbl);
        if (s > best) best = s;
      }
      if (best >= threshold) hits.push({ contact: c, score: best });
    }
    hits.sort((a, b) => b.score - a.score);
    if (!hits.length) return { status: 'none', matches: [] };
    if (hits.length > 1 && hits[0].score - hits[1].score <= ambiguityGap) {
      return { status: 'ambiguous', matches: hits.slice(0, 4).map((h) => h.contact) };
    }
    return { status: 'fuzzy', contact: hits[0].contact, score: hits[0].score, matches: hits.slice(0, 3).map((h) => h.contact) };
  }

  async function add({ name, aliases = [], phone = '', email = '', whatsapp = '', telegram = '', discord = '', preferred_app = '', notes = '' } = {}) {
    const cleanName = String(name ?? '').trim();
    if (!cleanName || cleanName.length > 80) throw new Error('Contact name must be 1 to 80 characters.');
    const entry = {
      id: `c-${Date.now().toString(36)}-${++seq}`,
      name: cleanName,
      aliases: cleanAliases(aliases),
      phone: validatePhoneField(phone, 'phone'),
      email: String(email ?? '').trim().slice(0, 120),
      whatsapp: validatePhoneField(whatsapp, 'WhatsApp'),
      telegram: String(telegram ?? '').trim().slice(0, 60),
      discord: String(discord ?? '').trim().slice(0, 60),
      preferred_app: String(preferred_app ?? '').trim().slice(0, 40),
      notes: String(notes ?? '').trim().slice(0, 400),
    };
    const all = loadAll();
    all.push(entry);
    await saveAll(all);
    return entry;
  }

  const findIndexByKey = (all, key) => {
    const k = String(key ?? '').trim().toLowerCase();
    if (!k) return -1;
    let idx = all.findIndex((c) => String(c.id ?? '').toLowerCase() === k);
    if (idx >= 0) return idx;
    idx = all.findIndex((c) => String(c.name ?? '').trim().toLowerCase() === k);
    if (idx >= 0) return idx;
    return all.findIndex((c) => Array.isArray(c.aliases) && c.aliases.some((a) => String(a ?? '').trim().toLowerCase() === k));
  };

  async function update(query, patch = {}) {
    const all = loadAll();
    const idx = findIndexByKey(all, query);
    if (idx < 0) throw new Error(`No contact found matching "${query}".`);
    const cur = all[idx];
    const next = { ...cur };
    if (patch.name !== undefined) {
      const n = String(patch.name).trim();
      if (!n || n.length > 80) throw new Error('Contact name must be 1 to 80 characters.');
      next.name = n;
    }
    if (patch.aliases !== undefined) next.aliases = cleanAliases(patch.aliases);
    if (patch.phone !== undefined) next.phone = validatePhoneField(patch.phone, 'phone');
    if (patch.whatsapp !== undefined) next.whatsapp = validatePhoneField(patch.whatsapp, 'WhatsApp');
    if (patch.email !== undefined) next.email = String(patch.email).trim().slice(0, 120);
    if (patch.telegram !== undefined) next.telegram = String(patch.telegram).trim().slice(0, 60);
    if (patch.discord !== undefined) next.discord = String(patch.discord).trim().slice(0, 60);
    if (patch.preferred_app !== undefined) next.preferred_app = String(patch.preferred_app).trim().slice(0, 40);
    if (patch.notes !== undefined) next.notes = String(patch.notes).trim().slice(0, 400);
    all[idx] = next;
    await saveAll(all);
    return next;
  }

  async function remove(query) {
    const all = loadAll();
    const idx = findIndexByKey(all, query);
    if (idx < 0) throw new Error(`No contact found matching "${query}".`);
    const [removed] = all.splice(idx, 1);
    await saveAll(all);
    return removed;
  }

  return { list, resolve, add, update, remove };
}

const fmtContact = (c) => {
  const parts = [`${c.name} [${c.id}]`];
  if (c.aliases?.length) parts.push(`aka ${c.aliases.join(', ')}`);
  if (c.phone) parts.push(`phone: ${c.phone}`);
  if (c.whatsapp) parts.push(`whatsapp: ${c.whatsapp}`);
  if (c.email) parts.push(`email: ${c.email}`);
  if (c.telegram) parts.push(`telegram: ${c.telegram}`);
  if (c.discord) parts.push(`discord: ${c.discord}`);
  if (c.preferred_app) parts.push(`preferred: ${c.preferred_app}`);
  if (c.notes) parts.push(`notes: ${c.notes}`);
  return `- ${parts.join(' | ')}`;
};

export function createContactsTools({ contacts }) {
  return [{
    name: 'contacts',
    description: 'Manage local contacts with fuzzy name/alias lookup (list, find, add, update, remove). Used when resolving recipients for WhatsApp, Discord, Telegram, or email.',
    parameters: z.object({
      action: z.enum(['list', 'find', 'add', 'update', 'remove']),
      query: z.string().optional(),
      name: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().optional(),
      whatsapp: z.string().optional(),
      telegram: z.string().optional(),
      discord: z.string().optional(),
      preferred_app: z.string().optional(),
      notes: z.string().optional(),
      aliases: z.array(z.string()).max(10).optional(),
    }),
    execute: async ({ action, query, name, phone, email, whatsapp, telegram, discord, preferred_app, notes, aliases }) => {
      if (action === 'list') {
        const all = contacts.list();
        return all.length ? all.map(fmtContact).join('\n') : 'No contacts saved yet.';
      }
      if (action === 'find') {
        const r = contacts.resolve(query || name || '');
        if (r.status === 'none') return `No contact matched "${query || name || ''}".`;
        if (r.status === 'ambiguous') return `Multiple contacts matched:\n${r.matches.map(fmtContact).join('\n')}`;
        return fmtContact(r.contact);
      }
      if (action === 'add') {
        const c = await contacts.add({ name, aliases, phone, email, whatsapp, telegram, discord, preferred_app, notes });
        return `Saved contact: ${fmtContact(c)}`;
      }
      if (action === 'update') {
        const patch = {};
        for (const [k, v] of Object.entries({ name, aliases, phone, email, whatsapp, telegram, discord, preferred_app, notes })) {
          if (v !== undefined) patch[k] = v;
        }
        const c = await contacts.update(query || name || '', patch);
        return `Updated contact: ${fmtContact(c)}`;
      }
      const removed = await contacts.remove(query || name || '');
      return `Removed contact "${removed.name}".`;
    },
  }];
}
