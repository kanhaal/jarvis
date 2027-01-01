// Live news & headline search using Google News RSS, Bing News RSS, and optional Google Search grounding in parallel.
// Every outbound feed URL passes through safety.mjs checkFetch before requesting, and browser URLs pass checkOpen.
import os from 'node:os';
import { z } from 'zod';
import { BLOCK, SAFE, checkFetch, checkOpen } from './safety.mjs';

const GOOGLE_TOPIC_CODES = {
  world: 'WORLD',
  tech: 'TECHNOLOGY',
  business: 'BUSINESS',
  science: 'SCIENCE',
  sports: 'SPORTS',
  entertainment: 'ENTERTAINMENT',
  health: 'HEALTH',
};

const TOPIC_QUERIES = {
  world: 'world news',
  tech: 'technology news',
  business: 'business finance news',
  science: 'science news',
  sports: 'sports news',
  entertainment: 'entertainment news',
  health: 'health news',
};

const TIME_TO_WHEN = {
  day: '1d',
  week: '7d',
  month: '30d',
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'after', 'before', 'about', 'under', 'your',
  'more', 'than', 'have', 'has', 'had', 'will', 'would', 'could', 'should', 'what', 'when', 'where', 'which', 'who',
  'why', 'how', 'says', 'said', 'news', 'latest', 'today', 'new',
]);

function decodeXmlEntities(raw) {
  return String(raw ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decodeXmlEntities(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = re.exec(block);
  return m ? m[1] : '';
}

function unwrapNewsUrl(rawUrl) {
  const url = decodeXmlEntities(rawUrl).trim();
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('bing.com') && /\/news\/apiclick/i.test(parsed.pathname)) {
      const dest = parsed.searchParams.get('url') || parsed.searchParams.get('apurl');
      if (dest && /^https?:\/\//i.test(dest)) return dest;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch {
    return '';
  }
  return '';
}

/** Builds a Google News browser search URL for the query or topic. */
export function buildNewsBrowserUrl(query = '', topic = '') {
  const q = String(query ?? '').trim();
  const t = String(topic ?? '').trim().toLowerCase();
  const effective = q || (t && t !== 'top' ? (TOPIC_QUERIES[t] ?? `${t} news`) : '');
  if (effective) {
    return `https://www.google.com/search?q=${encodeURIComponent(effective)}&tbm=nws`;
  }
  return 'https://news.google.com/';
}

/** Parses RSS <item> entries (Google News, Bing News, standard RSS 2.0) into structured headline objects. */
export function parseRssItems(xml, { sourceFallback = '', maxItems = 10 } = {}) {
  const src = String(xml ?? '');
  const out = [];
  const itemRe = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRe.exec(src)) && out.length < Math.max(1, maxItems)) {
    const block = match[1];
    let title = stripTags(extractTag(block, 'title'));
    if (!title) continue;

    const explicitSource = stripTags(extractTag(block, 'source'))
      || stripTags(extractTag(block, 'News:Source'));
    let source = explicitSource;

    if (!source) {
      const dash = title.lastIndexOf(' - ');
      if (dash > 12 && title.length - dash <= 48) {
        source = title.slice(dash + 3).trim();
        title = title.slice(0, dash).trim();
      }
    } else if (title.endsWith(` - ${source}`)) {
      title = title.slice(0, -(source.length + 3)).trim();
    }
    if (!source) source = sourceFallback;

    const link = unwrapNewsUrl(extractTag(block, 'link'));
    const rawDesc = extractTag(block, 'description');
    const cleanDesc = stripTags(rawDesc);
    const snippet = cleanDesc && cleanDesc.toLowerCase() !== title.toLowerCase()
      ? (cleanDesc.length > 220 ? `${cleanDesc.slice(0, 217).trimEnd()}…` : cleanDesc)
      : '';
    const pubRaw = stripTags(extractTag(block, 'pubDate'));
    const parsedMs = pubRaw ? Date.parse(pubRaw) : NaN;
    const publishedMs = Number.isFinite(parsedMs) ? parsedMs : 0;
    const date = publishedMs ? new Date(publishedMs).toISOString().slice(0, 10) : '';

    out.push({ title, source: source || 'News', link, snippet, publishedMs, date });
  }
  return out;
}

function titleTokens(title) {
  return new Set(
    String(title ?? '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w)),
  );
}

function isDuplicateTitle(aTokens, bTokens) {
  if (!aTokens.size || !bTokens.size) return false;
  let shared = 0;
  for (const tok of aTokens) if (bTokens.has(tok)) shared++;
  const denom = Math.min(aTokens.size, bTokens.size);
  return denom > 0 && shared / denom >= 0.7;
}

async function fetchGuardedText(url, { doFetch, guard, timeoutMs }) {
  const v = await guard(url);
  if (v.level === BLOCK) throw new Error(`Blocked for safety: ${v.reason}`);
  const res = await doFetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; JarvisNews/1.0)' },
  });
  if (!res.ok) throw new Error(`News feed request failed (HTTP ${res.status}).`);
  return res.text();
}

function extractGroundingSummary(text) {
  const m = /Summary of the results:\n([\s\S]*?)(?:\n\n|\n\(\d+ results via|$)/i.exec(String(text ?? ''));
  return m ? m[1].trim() : '';
}

/** Fetches live news headlines & optional sideSearch summary in parallel, deduplicated and sorted freshest first. */
export async function fetchNews({
  query = '',
  topic = '',
  timeRange = 'day',
  maxItems = 6,
  fetch: doFetch = (...a) => fetch(...a),
  guard = checkFetch,
  sideSearch = null,
  timeoutMs = 5500,
} = {}) {
  const q = String(query ?? '').trim();
  const t = String(topic ?? '').trim().toLowerCase();
  const range = TIME_TO_WHEN[timeRange] ? timeRange : 'day';
  const count = Math.max(1, Math.min(10, Math.round(Number(maxItems) || 6)));
  const effectiveQuery = q || (t && t !== 'top' ? (TOPIC_QUERIES[t] ?? `${t} news`) : '');
  const browserUrl = buildNewsBrowserUrl(q, t);
  const today = new Date().toISOString().slice(0, 10);

  let googleUrl;
  if (q) {
    googleUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:${TIME_TO_WHEN[range]}`)}&hl=en-US&gl=US&ceid=US:en`;
  } else if (t && GOOGLE_TOPIC_CODES[t]) {
    googleUrl = `https://news.google.com/rss/headlines/section/topic/${GOOGLE_TOPIC_CODES[t]}?hl=en-US&gl=US&ceid=US:en`;
  } else {
    googleUrl = 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en';
  }
  const bingQuery = effectiveQuery || 'top news today';
  const bingUrl = `https://www.bing.com/news/search?q=${encodeURIComponent(bingQuery)}&format=rss`;

  const tasks = [
    fetchGuardedText(googleUrl, { doFetch, guard, timeoutMs }).then((xml) => ({ kind: 'rss', items: parseRssItems(xml, { sourceFallback: 'Google News', maxItems: count + 4 }) })),
    fetchGuardedText(bingUrl, { doFetch, guard, timeoutMs }).then((xml) => ({ kind: 'rss', items: parseRssItems(xml, { sourceFallback: 'Bing News', maxItems: count + 4 }) })),
  ];
  if (typeof sideSearch === 'function') {
    tasks.push(
      Promise.resolve()
        .then(() => sideSearch({ query: effectiveQuery || 'top world news headlines today', maxResults: count, timeRange: range }))
        .then((res) => ({ kind: 'side', res })),
    );
  }

  const settled = await Promise.allSettled(tasks);
  let blockedErr = null;
  const rawItems = [];
  let summary = '';

  for (const s of settled) {
    if (s.status === 'rejected') {
      const msg = String(s.reason?.message ?? s.reason ?? '');
      if (/^Blocked for safety:/.test(msg)) blockedErr = s.reason;
      continue;
    }
    if (s.value?.kind === 'rss') {
      rawItems.push(...s.value.items);
    } else if (s.value?.kind === 'side' && s.value.res) {
      const text = typeof s.value.res === 'string' ? s.value.res : String(s.value.res.text ?? '');
      const sum = extractGroundingSummary(text);
      if (sum) summary = sum;
    }
  }

  if (!rawItems.length && !summary && blockedErr) throw blockedErr;

  rawItems.sort((a, b) => b.publishedMs - a.publishedMs);
  const items = [];
  const tokenSets = [];
  for (const item of rawItems) {
    const toks = titleTokens(item.title);
    if (tokenSets.some((prev) => isDuplicateTitle(prev, toks))) continue;
    tokenSets.push(toks);
    items.push(item);
    if (items.length >= count) break;
  }

  return {
    query: effectiveQuery || 'Top headlines',
    date: today,
    summary,
    items,
    browserUrl,
  };
}

/** Formats a fetched news brief into concise markdown lines for the model. */
export function formatNewsBrief(result, { openedInBrowser = false } = {}) {
  const lines = [`Latest news for "${result.query}" (${result.date}):`];
  if (openedInBrowser && result.browserUrl) {
    lines.push(`Browser search opened: ${result.browserUrl}`);
  }
  if (result.summary) {
    lines.push('', `Summary: ${result.summary}`);
  }
  if (Array.isArray(result.items) && result.items.length) {
    lines.push('');
    result.items.forEach((item, idx) => {
      const meta = [item.source, item.date].filter(Boolean).join(' · ');
      lines.push(`${idx + 1}. ${item.title}${meta ? ` [${meta}]` : ''}`);
      if (item.snippet) lines.push(`   ${item.snippet}`);
      if (item.link) lines.push(`   ${item.link}`);
    });
  } else if (!result.summary) {
    lines.push('', 'No live headlines were returned right now.');
  }
  return lines.join('\n');
}

export function createNewsTools({
  openTarget = null,
  sideSearch = null,
  home = os.homedir(),
  fetch: doFetch,
  guard = checkFetch,
} = {}) {
  return [{
    name: 'get_news',
    description: 'Fetch real-time latest news headlines and summaries from Google News RSS, Bing News RSS, and optional Google Search grounding. Set open_in_browser: true to pull up the live news search in the browser in parallel.',
    parameters: z.object({
      query: z.string().max(160).optional(),
      topic: z.enum(['top', 'world', 'tech', 'business', 'science', 'sports', 'entertainment', 'health']).optional(),
      time_range: z.enum(['day', 'week', 'month']).optional(),
      max_items: z.number().int().min(1).max(10).optional(),
      open_in_browser: z.boolean().optional(),
    }),
    execute: async ({ query, topic, time_range = 'day', max_items = 6, open_in_browser = false }) => {
      const browserUrl = buildNewsBrowserUrl(query, topic);
      let openedInBrowser = false;
      const shouldOpen = open_in_browser === true && typeof openTarget === 'function' && checkOpen(browserUrl, home).level === SAFE;

      const newsPromise = fetchNews({ query, topic, timeRange: time_range, maxItems: max_items, fetch: doFetch, guard, sideSearch });
      if (shouldOpen) {
        const openPromise = Promise.resolve().then(() => openTarget(browserUrl)).then(() => true, () => false);
        const [result, opened] = await Promise.all([newsPromise, openPromise]);
        openedInBrowser = opened;
        return formatNewsBrief(result, { openedInBrowser });
      }
      const result = await newsPromise;
      return formatNewsBrief(result, { openedInBrowser });
    },
  }];
}
