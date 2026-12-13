import { expect, it } from "vitest";
import { normalizeUrl, parseFeed } from "./feed.ts";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
<channel>
  <title>Yle News</title>
  <item>
    <title>Government and SDP strike deal</title>
    <link>https://yle.fi/a/74-20261978?origin=rss</link>
    <description>If passed, Finnish authorities could spy on homes.</description>
    <pubDate>Fri, 11 Dec 2026 15:28:27 +0200</pubDate>
  </item>
  <item>
    <title><![CDATA[Turku bridge collapses]]></title>
    <link>https://yle.fi/a/74-20261952/</link>
    <description><![CDATA[<p>A garbage truck <b>struck</b> it &amp; left.</p>]]></description>
    <pubDate>Fri, 11 Dec 2026 14:00:00 +0200</pubDate>
  </item>
</channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>World</title>
  <entry>
    <title>Talks resume</title>
    <link rel="alternate" href="https://example.org/talks"/>
    <summary>Delegations met again.</summary>
    <updated>2026-12-13T09:00:00Z</updated>
  </entry>
</feed>`;

it("reads the entries of an RSS feed in document order", () => {
  expect(parseFeed(RSS)).toEqual([
    {
      title: "Government and SDP strike deal",
      link: "https://yle.fi/a/74-20261978",
      summary: "If passed, Finnish authorities could spy on homes.",
      publishedAt: "2026-12-11T13:28:27.000Z",
    },
    {
      title: "Turku bridge collapses",
      link: "https://yle.fi/a/74-20261952",
      summary: "A garbage truck struck it & left.",
      publishedAt: "2026-12-11T12:00:00.000Z",
    },
  ]);
});

it("reads an Atom feed, whose link is an attribute", () => {
  expect(parseFeed(ATOM)).toEqual([
    {
      title: "Talks resume",
      link: "https://example.org/talks",
      summary: "Delegations met again.",
      publishedAt: "2026-12-13T09:00:00.000Z",
    },
  ]);
});

it("skips an item without a link or a title, and survives one without a date", () => {
  const xml = `<rss><channel>
    <item><title>No link</title></item>
    <item><link>https://example.org/a</link></item>
    <item><title>Undated</title><link>https://example.org/b</link></item>
  </channel></rss>`;
  expect(parseFeed(xml)).toEqual([
    { title: "Undated", link: "https://example.org/b", summary: null, publishedAt: null },
  ]);
});

it("reads an arXiv announcement, which repeats the abstract and the doi namespace", () => {
  // arXiv skips weekends, so on a Sunday its feed is empty; this is the shape it has on a weekday.
  const xml = `<?xml version='1.0' encoding='UTF-8'?>
  <rss xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0">
    <channel><title>cs.AI updates on arXiv.org</title><link>http://rss.arxiv.org/rss/cs.AI</link>
      <item rdf:about="http://arxiv.org/abs/2612.00001">
        <title>arXiv:2612.00001v1 Announce Type: new</title>
        <link>https://arxiv.org/abs/2612.00001</link>
        <description>arXiv:2612.00001v1 Announce Type: new
Abstract: We show that a smaller model, given the right tools, matches a larger one.</description>
        <pubDate>Sat, 12 Dec 2026 00:00:00 -0500</pubDate>
        <dc:creator>Someone</dc:creator>
      </item>
    </channel>
  </rss>`;
  expect(parseFeed(xml)).toEqual([
    {
      title: "arXiv:2612.00001v1 Announce Type: new",
      link: "https://arxiv.org/abs/2612.00001",
      summary:
        "arXiv:2612.00001v1 Announce Type: new Abstract: We show that a smaller model, given the right tools, matches a larger one.",
      publishedAt: "2026-12-12T05:00:00.000Z",
    },
  ]);
});

it("refuses what is not a feed", () => {
  expect(() => parseFeed("<html><body>Not a feed</body></html>")).toThrow();
});

it("accepts a feed without entries", () => {
  expect(parseFeed("<rss><channel><title>Empty</title></channel></rss>")).toEqual([]);
});

it("normalises what only differs in how a click got there", () => {
  const same = [
    "https://example.org/a",
    "https://EXAMPLE.org/a/",
    "https://example.org/a#comments",
    "https://example.org/a?utm_source=rss",
    "https://example.org/a?origin=rss",
    // The Financial Times marks its feed links this way.
    "https://example.org/a?syn-25a6b1a6=1",
  ];
  expect(same.map(normalizeUrl)).toEqual(Array.from({ length: same.length }, () => "https://example.org/a"));
  expect(normalizeUrl("https://example.org/a?id=1&utm_medium=feed")).toBe("https://example.org/a?id=1");
});
