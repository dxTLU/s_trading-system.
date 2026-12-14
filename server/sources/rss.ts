/**
 * Minimal RSS 2.0 reader for news feeds. Feeds are small and well-formed in
 * practice; this handles CDATA, character entities and the <source> element,
 * and ignores everything else. No external XML library is needed.
 */

export interface RssItem {
  title: string;
  link: string;
  description: string;
  pubDate: number | null;
  /** Publisher name from <source>, when the feed provides it (Google News does). */
  source: string | null;
  guid: string | null;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** Text content of an element body: CDATA unwrapped, tags stripped, entities decoded, whitespace collapsed. */
export function textOf(raw: string): string {
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c: string) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  // Entity-encoded HTML (common in descriptions) is decoded first, then its tags removed.
  s = decodeEntities(s);
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s);
  return s.replace(/\s+/g, ' ').trim();
}

function element(block: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? (m[1] as string) : null;
}

/** Parse the items of an RSS 2.0 document. Throws when the text is not RSS. */
export function parseRss(xml: string): RssItem[] {
  if (!/<rss[\s>]/i.test(xml) && !/<channel[\s>]/i.test(xml)) throw new Error('Not an RSS feed');
  const items: RssItem[] = [];
  for (const m of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const block = m[1] as string;
    const title = textOf(element(block, 'title') ?? '');
    if (!title) continue;
    const date = element(block, 'pubDate');
    const t = date ? Date.parse(textOf(date)) : NaN;
    const link = textOf(element(block, 'link') ?? '');
    const guid = element(block, 'guid');
    const source = element(block, 'source');
    items.push({
      title,
      link,
      description: textOf(element(block, 'description') ?? ''),
      pubDate: Number.isFinite(t) ? t : null,
      source: source ? textOf(source) || null : null,
      guid: guid ? textOf(guid) || null : null,
    });
  }
  return items;
}
