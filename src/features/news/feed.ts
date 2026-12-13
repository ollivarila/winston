/** What a feed gives us of one entry. */
export type FeedEntry = {
  readonly title: string;
  /** Where it lives; deduplicates it. */
  readonly link: string;
  readonly summary: string | null;
  /** ISO 8601, as the feed gave it; null if it gave none. */
  readonly publishedAt: string | null;
  /** When CISA added it as exploited; only its catalogue has it. */
  readonly exploitedAt?: string;
};

/** The feed's entries in document order. Throws if `xml` is not RSS or Atom. */
export const parseFeed = (xml: string): readonly FeedEntry[] => {
  const isAtom = /<(?:\w+:)?feed[\s>]/.test(xml) && !/<(?:\w+:)?rss[\s>]/.test(xml);
  const entries = [...xml.matchAll(isAtom ? ATOM_ENTRY : RSS_ITEM)];
  if (entries.length === 0 && !/<(?:\w+:)?(?:rss|feed)[\s>]/.test(xml)) {
    throw new Error("Not an RSS or Atom feed");
  }
  return entries.flatMap(([, fragment]) => {
    const entry = parseEntry(fragment ?? "");
    return entry ? [entry] : [];
  });
};

/** Query parameters that only say where a click came from, so they do not make a new item. */
const TRACKING = /^(utm_.*|ref|ref_src|origin|fbclid|gclid|mc_cid|mc_eid|ocid|syn-.*|at_medium|at_campaign)$/;

/** Identifies an item across feeds: no fragment, no tracking parameters, no host case, no trailing slash. */
export const normalizeUrl = (raw: string): string => {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    // Not an absolute URL: compare as it is, so we do not make one up.
    return trimmed;
  }
  url.hash = "";
  url.hostname = url.hostname.toLowerCase();
  url.protocol = url.protocol.toLowerCase();
  // Over a snapshot, so lint's `no-useless-spread` is wrong here: deleting while iterating the live params skips the
  // next key, leaving some tracking params in.
  // oxlint-disable-next-line unicorn/no-useless-spread
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING.test(key)) url.searchParams.delete(key);
  }
  const withoutSlash = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  const query = url.searchParams.toString();
  return `${url.protocol}//${url.host}${withoutSlash}${query ? `?${query}` : ""}`;
};

/** One element's content, at any depth, with the prefix a default namespace may give it. */
const element = (xml: string, name: string): string | undefined => {
  const match = new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(xml);
  return match ? text(match[1] ?? "") : undefined;
};

/** An element's text with the entities resolved, for what is used as a value rather than read as prose. */
const attribute = (xml: string, name: string): string | undefined => {
  const match = new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(xml);
  return match ? resolveEntities(stripCdata(match[1] ?? "")).trim() : undefined;
};

/**
 * The text of a fragment: marked-up content as plain text, and entities resolved. A summary often carries its HTML
 * escaped (`&lt;p&gt;`), so the markup is stripped once after resolving and once more after stripping: whichever
 * shape it came in, what is left is prose.
 */
const text = (fragment: string): string =>
  resolveEntities(plain(resolveEntities(plain(stripCdata(fragment)))))
    .replace(/\s+/g, " ")
    .trim();

/** A fragment with its markup taken out, whatever shape that markup came in. */
const plain = (value: string): string =>
  value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

/** CDATA sections keep their content as it is, markup and entities included. */
const stripCdata = (fragment: string): string => {
  let out = "";
  let rest = fragment;
  for (;;) {
    const start = rest.indexOf("<![CDATA[");
    if (start === -1) return out + rest;
    const end = rest.indexOf("]]>", start);
    if (end === -1) return out + rest;
    out += `${rest.slice(0, start)}${rest.slice(start + "<![CDATA[".length, end)}`;
    rest = rest.slice(end + "]]>".length);
  }
};

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The five XML entities, plus what HTML feeds leave unescaped; anything else stays as it is. */
const resolveEntities = (value: string): string =>
  value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
  });

const RSS_ITEM = /<(?:\w+:)?item(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?item>/g;
const ATOM_ENTRY = /<(?:\w+:)?entry(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?entry>/g;
/** What an item means, if it says where it is and what it is. An item without a link cannot be deduplicated. */
const parseEntry = (fragment: string): FeedEntry | undefined => {
  const link = normalizeUrl(linkOf(fragment) ?? "");
  const title = element(fragment, "title") ?? "";
  if (!/^[a-z][a-z\d+.-]*:/i.test(link) || title === "") return undefined;
  return {
    title,
    link,
    summary: element(fragment, "description") ?? element(fragment, "summary") ?? element(fragment, "content") ?? null,
    publishedAt: date(
      attribute(fragment, "pubDate") ??
        attribute(fragment, "published") ??
        attribute(fragment, "updated") ??
        // DW and other RSS 1.0 feeds date their items this way and carry no pubDate.
        attribute(fragment, "date") ??
        "",
    ),
  };
};

/**
 * Where an entry leads. Atom puts it in an attribute, and a feed may carry several `link` elements (its own `rel="self"`
 * included), so the alternate one wins and one with no `rel` is next; `self` and the like are never the entry.
 */
const linkOf = (fragment: string): string | undefined => {
  const links = [...fragment.matchAll(/<(?:\w+:)?link\b([^>]*)>/gi)].map(([, attrs]) => ({
    rel: /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs ?? "")?.[1]?.toLowerCase() ?? "",
    href: resolveEntities(/\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs ?? "")?.[1] ?? ""),
  }));
  const rel = (value: string) => links.find((link) => link.rel === value && link.href)?.href;
  return rel("alternate") ?? links.find((link) => link.rel === "" && link.href)?.href ?? element(fragment, "link");
};

/** RFC 822, as RSS writes it, or ISO 8601, as Atom does. */
const date = (value: string): string | null => {
  const parsed = new Date(value);
  return value !== "" && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null;
};
