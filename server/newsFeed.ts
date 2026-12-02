export interface FeedHeadline {
  title: string;
  url: string;
  source: string;
  summary: string;
}

function stripTags(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xml: string, sourceName: string, limit = 6): FeedHeadline[] {
  const items: FeedHeadline[] = [];
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];

  for (const block of itemMatches.slice(0, limit)) {
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const linkMatch = /<link>([\s\S]*?)<\/link>/i.exec(block);
    const descMatch = /<description>([\s\S]*?)<\/description>/i.exec(block);

    const title = titleMatch ? stripTags(titleMatch[1]) : '';
    const url = linkMatch ? stripTags(linkMatch[1]) : '';
    const summary = descMatch ? stripTags(descMatch[1]).slice(0, 240) : '';

    if (title && url.startsWith('https://')) {
      items.push({ title, url, source: sourceName, summary });
    }
  }
  return items;
}

async function fetchHackerNewsTop(): Promise<FeedHeadline[]> {
  const res = await fetch(
    'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=10',
    { signal: AbortSignal.timeout(5000) }
  );
  if (!res.ok) return [];
  const data = (await res.json()) as {
    hits?: Array<{ title?: string; url?: string; story_url?: string }>;
  };
  const out: FeedHeadline[] = [];
  for (const hit of data.hits ?? []) {
    const title = (hit.title || '').trim();
    const url = (hit.url || hit.story_url || '').trim();
    if (title && url.startsWith('https://')) {
      out.push({
        title,
        url,
        source: 'Hacker News',
        summary: '',
      });
    }
  }
  return out.slice(0, 8);
}

async function fetchRssFeed(url: string, sourceName: string): Promise<FeedHeadline[]> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(5000),
    headers: { 'User-Agent': 'DaybreakTechStudio/1.0' },
  });
  if (!res.ok) return [];
  const xml = await res.text();
  return parseRssItems(xml, sourceName, 6);
}

export async function fetchLiveTechHeadlines(): Promise<FeedHeadline[]> {
  const results = await Promise.allSettled([
    fetchRssFeed('https://techcrunch.com/feed/', 'TechCrunch'),
    fetchRssFeed('https://feeds.arstechnica.com/arstechnica/technology-lab', 'Ars Technica'),
    fetchHackerNewsTop(),
  ]);

  const combined: FeedHeadline[] = [];
  const seenTitles = new Set<string>();

  for (const r of results) {
    if (r.status === 'fulfilled') {
      for (const item of r.value) {
        const key = item.title.toLowerCase();
        if (!seenTitles.has(key)) {
          seenTitles.add(key);
          combined.push(item);
        }
      }
    }
  }

  return combined.slice(0, 15);
}
