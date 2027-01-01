// News tool tests: RSS parsing, Bing URL unwrapping, parallel dedupe/sort, sideSearch summary, browser opening, schema. Run: npm test
import assert from 'node:assert/strict';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import { liveDeclarations } from '../livebrain.mjs';
import { buildNewsBrowserUrl, createNewsTools, fetchNews, formatNewsBrief, parseRssItems } from '../news.mjs';

const hasFormat = (node) => {
  if (!node || typeof node !== 'object') return false;
  if (typeof node.format === 'string') return true;
  return Object.values(node).some(hasFormat);
};

// Schema & Live declarations: flat, no string format.
{
  const [tool] = createNewsTools();
  assert.equal(hasFormat(resolveToolSchema(tool)), false, 'get_news has no string format');
  assert.deepEqual(liveDeclarations([tool])[0].functionDeclarations.map((d) => d.name), ['get_news']);
}

// Browser URL builder.
{
  assert.equal(buildNewsBrowserUrl('', ''), 'https://news.google.com/');
  assert.equal(buildNewsBrowserUrl('', 'tech'), 'https://www.google.com/search?q=technology%20news&tbm=nws');
  assert.equal(buildNewsBrowserUrl('OpenAI release'), 'https://www.google.com/search?q=OpenAI%20release&tbm=nws');
}

// RSS parsing: Google News CDATA + publisher split + Bing News redirect unwrap.
{
  const googleXml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title><![CDATA[Major AI Breakthrough Announced - Reuters]]></title>
      <link>https://news.google.com/rss/articles/abc123</link>
      <pubDate>Fri, 01 Jan 2027 10:00:00 GMT</pubDate>
      <description><![CDATA[<a href="https://news.google.com/rss/articles/abc123">Researchers unveil faster reasoning model.</a>]]></description>
    </item>
  </channel></rss>`;
  const gItems = parseRssItems(googleXml, { sourceFallback: '' });
  assert.equal(gItems[0].title, 'Major AI Breakthrough Announced');
  assert.equal(gItems[0].source, 'Reuters');
  assert.equal(gItems[0].date, '2027-01-01');
  assert.match(gItems[0].snippet, /faster reasoning model/);

  const bingXml = `<?xml version="1.0"?><rss><channel>
    <item>
      <title>New Quantum Chip Tested</title>
      <link>https://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3A%2F%2Fwww.bbc.com%2Fnews%2Fquantum-1</link>
      <pubDate>Fri, 01 Jan 2027 12:00:00 GMT</pubDate>
      <News:Source>BBC News</News:Source>
      <description>Team reports lower error rates in 2027 trial.</description>
    </item>
  </channel></rss>`;
  const bItems = parseRssItems(bingXml, { sourceFallback: 'Bing News' });
  assert.equal(bItems[0].source, 'BBC News');
  assert.equal(bItems[0].link, 'https://www.bbc.com/news/quantum-1');
}

// Parallel RSS + sideSearch merge + dedupe + recency sort + resilience when one feed fails.
{
  const gXml = `<rss><channel>
    <item><title>Major AI Breakthrough Announced Today - Reuters</title><link>https://reuters.com/1</link><pubDate>Fri, 01 Jan 2027 09:00:00 GMT</pubDate></item>
    <item><title>Markets Rally Across Europe - FT</title><link>https://ft.com/2</link><pubDate>Fri, 01 Jan 2027 08:00:00 GMT</pubDate></item>
  </channel></rss>`;
  const bXml = `<rss><channel>
    <item><title>Major AI Breakthrough Announced Today</title><link>https://www.bing.com/news/apiclick.aspx?url=https%3A%2F%2Fapnews.com%2Fdup</link><pubDate>Fri, 01 Jan 2027 11:00:00 GMT</pubDate><News:Source>AP</News:Source></item>
    <item><title>Space Probe Reaches Orbit - NASA</title><link>https://nasa.gov/probe</link><pubDate>Fri, 01 Jan 2027 12:00:00 GMT</pubDate></item>
  </channel></rss>`;
  const res = await fetchNews({
    query: 'tech',
    maxItems: 5,
    guard: async () => ({ level: 'safe' }),
    fetch: async (url) => {
      if (url.includes('news.google.com')) return { ok: true, text: async () => gXml };
      if (url.includes('bing.com')) return { ok: true, text: async () => bXml };
      throw new Error(`unexpected ${url}`);
    },
    sideSearch: async () => ({ text: 'Web search results for: "tech"\n\nSummary of the results:\nAI and space news lead today.\n\n(2 results via Google Search grounding)' }),
  });
  assert.equal(res.summary, 'AI and space news lead today.');
  assert.equal(res.items.length, 3, 'duplicate headline collapsed');
  assert.equal(res.items[0].title, 'Space Probe Reaches Orbit', 'newest item sorted first');

  // Resilient when Bing returns HTTP 500.
  const partial = await fetchNews({
    topic: 'world',
    guard: async () => ({ level: 'safe' }),
    fetch: async (url) => (url.includes('news.google.com') ? { ok: true, text: async () => gXml } : { ok: false, status: 500 }),
  });
  assert.equal(partial.items.length, 2);

  // Guard block propagates when nothing succeeds.
  await assert.rejects(
    fetchNews({ query: 'tech', guard: async () => ({ level: 'block', reason: 'local address' }), fetch: async () => { throw new Error('no'); } }),
    /Blocked for safety: local address/,
  );
}

// Tool opens browser URL in parallel only when open_in_browser: true.
{
  const opened = [];
  const [tool] = createNewsTools({
    openTarget: async (url) => { opened.push(url); },
    guard: async () => ({ level: 'safe' }),
    fetch: async () => ({ ok: true, text: async () => '<rss><channel><item><title>AI Update - Wired</title><link>https://wired.com/ai</link><pubDate>Fri, 01 Jan 2027 10:00:00 GMT</pubDate></item></channel></rss>' }),
  });
  const outNo = await tool.execute({ query: 'AI news', open_in_browser: false });
  assert.equal(opened.length, 0);
  assert.match(outNo, /AI Update/);
  assert.doesNotMatch(outNo, /Browser search opened:/);

  const outYes = await tool.execute({ query: 'AI news', open_in_browser: true });
  assert.equal(opened.length, 1);
  assert.equal(opened[0], 'https://www.google.com/search?q=AI%20news&tbm=nws');
  assert.match(outYes, /Browser search opened: https:\/\/www\.google\.com\/search\?q=AI%20news&tbm=nws/);
  assert.match(formatNewsBrief({ query: 'AI', date: '2027-01-01', summary: '', items: [], browserUrl: '' }), /No live headlines/);
}

console.log('news tests: passed');
