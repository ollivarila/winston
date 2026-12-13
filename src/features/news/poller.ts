import { log } from "../../shared/log.ts";
import { toEvents } from "./delivery.ts";
import { type FeedEntry, normalizeUrl, parseFeed } from "./feed.ts";
import { isQuiet, type NewsFeed, type NewsItem, type NewsStore } from "./store.ts";

/** The stories read per poll; the front page holds more, the rest is picked up later if still there. */
const HN_STORIES = 30;

/**
 * The entries taken from a feed that lists more than the news: the rest is archive, and the store is not one. High
 * enough for the biggest daily batch, which is arXiv's, around 1000 papers a day in a busy category; a poll that runs
 * every 10 minutes takes them across several reads anyway, since the cap applies per read.
 */
const MAX_ENTRIES = 1_000;

/** The most the CVE API gives in one answer. Anything beyond it is asked for in another page. */
const NVD_PER_PAGE = 2_000;

/** Pages read per poll of the CVE API, so a day of NVD's modifications is covered without ever asking for dozens. */
const NVD_MAX_PAGES = 5;

/** What a first read of the catalogue takes: the newest additions, not the whole history. */
const KEV_FIRST_READ = 10;

/** How far back the first read of the CVE feed looks, since it has no earlier read to start from. */
const NVD_FIRST_WINDOW_MS = 3_600_000;

/** How long NVD is asked about, at most: it refuses a window longer than 120 days. */
const NVD_MAX_WINDOW_MS = 86_400_000;

/** Feeds read at the same time. More than this and a cycle starts to take longer than it should. */
const CONCURRENCY = 4;

/** How often the feeds are read: often enough to be current, rarely enough to be polite. */
const DEFAULT_EVERY_MS = 10 * 60_000;

/** How long the first read waits after start: the process is up and logging by then, and nothing is fetched before. */
const START_DELAY_MS = 5_000;

/** The NVD page of a CVE, which is where a KEV entry leads as a story leads to its article. */
const NVD_DETAIL = "https://nvd.nist.gov/vuln/detail/";

/** The CVE API, which takes a `lastModStartDate` and a `lastModEndDate`. */
const NVD_API = "https://services.nvd.nist.gov/rest/json/cves/2.0";

/**
 * What companies listed in Helsinki disclosed, newest first. The site has no feed, this is the API behind it. A
 * hundred is several days of them, so a reader that was down for a weekend misses none.
 */
const NASDAQ_HELSINKI = `https://api.news.eu.nasdaq.com/news/query.action?${new URLSearchParams({
  type: "json",
  globalGroup: "exchangeNotice",
  globalName: "NordicMainMarkets",
  market: "Main Market, Helsinki",
  timeZone: "UTC",
  dateMask: "yyyy-MM-dd HH:mm:ss",
  dir: "DESC",
  start: "0",
  limit: "100",
})}`;

/**
 * The sources polled, grouped by kind. Every one answered while this was built. Left out: Reuters and AP, which answer
 * 401 or 403 without a subscription; GitHub trending, which has no feed and would have to be scraped; Statistics
 * Finland, whose site no longer links a feed at all; and the Parliament, which stopped publishing feeds in 2026. The
 * Hacker News front page comes from its API; Anthropic publishes no feed of its own, so a community mirror of its
 * newsroom stands in, and its items link to anthropic.com.
 */
export const FEEDS = [
  // What happened, in the world and at home.
  {
    url: "https://hacker-news.firebaseio.com/v0/topstories.json",
    name: "Hacker News",
    parser: "hn",
    kind: "news",
  },
  { url: "https://yle.fi/rss/news", name: "Yle News", parser: "rss", kind: "news" },
  { url: "https://feeds.bbci.co.uk/news/world/rss.xml", name: "BBC World", parser: "rss", kind: "news" },
  { url: "https://www.theguardian.com/world/rss", name: "Guardian World", parser: "rss", kind: "news" },
  { url: "https://feeds.npr.org/1004/rss.xml", name: "NPR World", parser: "rss", kind: "news" },
  { url: "https://rss.dw.com/rdf/rss-en-world", name: "DW World", parser: "rss", kind: "news" },
  { url: "https://www.france24.com/en/rss", name: "France 24", parser: "rss", kind: "news" },
  { url: "https://www.aljazeera.com/xml/rss/all.xml", name: "Al Jazeera", parser: "rss", kind: "news" },
  { url: "https://www.euronews.com/rss", name: "Euronews", parser: "rss", kind: "news" },
  { url: "https://www.politico.eu/feed/", name: "Politico Europe", parser: "rss", kind: "news" },
  { url: "https://feeds.bloomberg.com/politics/news.rss", name: "Bloomberg Politics", parser: "rss", kind: "news" },
  { url: "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", name: "NYT World", parser: "rss", kind: "news" },
  { url: "https://feeds.content.dowjones.io/public/rss/RSSWorldNews", name: "WSJ World", parser: "rss", kind: "news" },
  { url: "https://www.scmp.com/rss/91/feed", name: "SCMP", parser: "rss", kind: "news" },
  { url: "https://www.japantimes.co.jp/feed/", name: "Japan Times", parser: "rss", kind: "news" },
  {
    url: "https://www.thehindu.com/news/international/feeder/default.rss",
    name: "The Hindu",
    parser: "rss",
    kind: "news",
  },
  { url: "https://www.abc.net.au/news/feed/51120/rss.xml", name: "ABC Australia", parser: "rss", kind: "news" },
  {
    url: "https://allafrica.com/tools/headlines/rdf/latest/headlines.rdf",
    name: "allAfrica",
    parser: "rss",
    kind: "news",
  },
  // The United States.
  { url: "https://rss.nytimes.com/services/xml/rss/nyt/US.xml", name: "NYT US", parser: "rss", kind: "news" },
  { url: "https://feeds.washingtonpost.com/rss/national", name: "Washington Post", parser: "rss", kind: "news" },
  { url: "https://feeds.nbcnews.com/nbcnews/public/news", name: "NBC News", parser: "rss", kind: "news" },
  { url: "https://www.pbs.org/newshour/feeds/rss/headlines", name: "PBS NewsHour", parser: "rss", kind: "news" },
  { url: "https://rss.politico.com/politics-news.xml", name: "Politico", parser: "rss", kind: "news" },
  { url: "https://api.axios.com/feed/", name: "Axios", parser: "rss", kind: "news" },
  // Finland, in Finnish, plus what the government puts out.
  { url: "https://yle.fi/rss/uutiset/paauutiset", name: "Yle Uutiset", parser: "rss", kind: "news" },
  { url: "https://www.hs.fi/rss/tuoreimmat.xml", name: "Helsingin Sanomat", parser: "rss", kind: "news" },
  { url: "https://www.iltalehti.fi/rss/uutiset.xml", name: "Iltalehti", parser: "rss", kind: "news" },
  { url: "https://www.is.fi/rss/uutiset.xml", name: "Ilta-Sanomat", parser: "rss", kind: "news" },
  { url: "https://www.mtvuutiset.fi/api/feed/rss/uutiset_uusimmat", name: "MTV Uutiset", parser: "rss", kind: "news" },
  { url: "https://feeds.kauppalehti.fi/rss/main", name: "Kauppalehti", parser: "rss", kind: "news" },
  { url: "https://www.tivi.fi/rss.xml", name: "Tivi", parser: "rss", kind: "news" },
  {
    url: "https://valtioneuvosto.fi/en/staattiset-feedit-en/-/asset_publisher/00Qguh1GvAiJ/rss",
    name: "Finnish Government",
    parser: "rss",
    kind: "news",
  },
  // Tech and software.
  { url: "https://simonwillison.net/atom/everything/", name: "Simon Willison", parser: "rss", kind: "news" },
  { url: "https://lobste.rs/rss", name: "Lobsters", parser: "rss", kind: "news" },
  { url: "https://lwn.net/headlines/rss", name: "LWN", parser: "rss", kind: "news" },
  { url: "https://feeds.arstechnica.com/arstechnica/index", name: "Ars Technica", parser: "rss", kind: "news" },
  { url: "https://blog.cloudflare.com/rss/", name: "Cloudflare Blog", parser: "rss", kind: "news" },
  { url: "https://github.blog/feed/", name: "GitHub Blog", parser: "rss", kind: "news" },
  // What is new to read.
  { url: "https://rss.arxiv.org/rss/cs.AI", name: "arXiv cs.AI", parser: "rss", kind: "paper" },
  { url: "https://rss.arxiv.org/rss/cs.LG", name: "arXiv cs.LG", parser: "rss", kind: "paper" },
  // What is being exploited, and what to do about it.
  {
    url: "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json",
    name: "CISA KEV",
    parser: "kev",
    kind: "vuln",
  },
  { url: NVD_API, name: "NVD CVEs", parser: "nvd", kind: "vuln" },
  { url: "https://www.bleepingcomputer.com/feed/", name: "BleepingComputer", parser: "rss", kind: "vuln" },
  { url: "https://therecord.media/feed", name: "The Record", parser: "rss", kind: "vuln" },
  { url: "https://krebsonsecurity.com/feed/", name: "Krebs on Security", parser: "rss", kind: "vuln" },
  { url: "https://seclists.org/rss/oss-sec.rss", name: "oss-security", parser: "rss", kind: "vuln" },
  // What the labs put out.
  { url: "https://openai.com/news/rss.xml", name: "OpenAI News", parser: "rss", kind: "lab" },
  { url: "https://deepmind.google/blog/rss.xml", name: "Google DeepMind", parser: "rss", kind: "lab" },
  {
    url: "https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic_news.xml",
    name: "Anthropic News",
    parser: "rss",
    kind: "lab",
  },
  // Money: markets, what listed companies have to disclose, and the central banks.
  {
    url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664",
    name: "CNBC Finance",
    parser: "rss",
    kind: "market",
  },
  {
    url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258",
    name: "CNBC Economy",
    parser: "rss",
    kind: "market",
  },
  {
    url: "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain",
    name: "WSJ Markets",
    parser: "rss",
    kind: "market",
  },
  { url: "https://www.ft.com/markets?format=rss", name: "FT Markets", parser: "rss", kind: "market" },
  { url: "https://feeds.bloomberg.com/markets/news.rss", name: "Bloomberg Markets", parser: "rss", kind: "market" },
  {
    url: "https://www.economist.com/finance-and-economics/rss.xml",
    name: "Economist Finance",
    parser: "rss",
    kind: "market",
  },
  { url: NASDAQ_HELSINKI, name: "Nasdaq Helsinki", parser: "nasdaq", kind: "market" },
  {
    url: "https://www.sttinfo.fi/rss/releases/latest?publisherId=1865",
    name: "Suomen Pankki",
    parser: "rss",
    kind: "market",
  },
  { url: "https://www.bofbulletin.fi/rss/articles/", name: "Bank of Finland Bulletin", parser: "rss", kind: "market" },
  { url: "https://www.federalreserve.gov/feeds/press_all.xml", name: "Federal Reserve", parser: "rss", kind: "market" },
  { url: "https://www.ecb.europa.eu/rss/press.html", name: "ECB", parser: "rss", kind: "market" },
] as const satisfies readonly NewsFeed[];

export type NewsPollOptions = {
  /** How urls are read; a test gives its own. */
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => Date;
  /** How long the poller waits between reads. */
  readonly everyMs?: number;
  /** Feeds read at the same time. */
  readonly concurrency?: number;
  /** False to leave the first read to the caller. Otherwise it happens after `startDelayMs`, not at once. */
  readonly pollOnStart?: boolean;
  /** The wait before the first read, so a unit that is still coming up does no network work. */
  readonly startDelayMs?: number;
};

export type NewsPoller = AsyncDisposable & {
  /** Reads every feed once and stores what is new; returns the new items. A feed that fails is logged and skipped. */
  poll(): Promise<readonly NewsItem[]>;
};

/**
 * Reads the feeds in `FEEDS` every `everyMs` and stores what is new. Reads once shortly after it starts, since a
 * restart is the usual reason for a new process, but not before the process that started it has finished starting.
 */
export const startNewsPoller = (
  store: NewsStore,
  {
    fetch = globalThis.fetch,
    now = () => new Date(),
    everyMs = DEFAULT_EVERY_MS,
    concurrency = CONCURRENCY,
    pollOnStart = true,
    startDelayMs = START_DELAY_MS,
  }: NewsPollOptions = {},
): NewsPoller => {
  const stopped = new AbortController();
  const poll = () => pollOnce(store, FEEDS, fetch, now(), concurrency);
  const run = async (): Promise<void> => {
    let wait = pollOnStart ? startDelayMs : everyMs;
    while (!stopped.signal.aborted) {
      // Rejects only when stopped, and disposing must not read the feeds one last time.
      await sleep(wait, stopped.signal).catch(() => {});
      if (stopped.signal.aborted) return;
      wait = everyMs;
      store.forgetGoneFeeds(now());
      try {
        // Nothing goes out yet; see delivery.ts for the one place that decides what does.
        log.info("news.delivered", { published: toEvents(await poll()).length });
      } catch (error) {
        log.error("news.poll_failed", { error });
      }
    }
  };
  const running = run();

  return {
    poll,
    [Symbol.asyncDispose]: async () => {
      stopped.abort();
      await running;
    },
  };
};

/** What one cycle did, for `news.poll`. */
export type PollSummary = {
  /** Feeds read, however they ended. */
  readonly feeds: number;
  readonly feedsFailed: readonly string[];
  /** Entries the feeds gave, duplicates included. */
  readonly fetched: number;
  /** Entries that were not in the store before. */
  readonly fresh: number;
  /** That fresh and duplicates together. */
  readonly skipped: number;
  /** Feeds that have not answered for a day, by name. */
  readonly stale: readonly string[];
  readonly durationMs: number;
};

/** How long a feed may go without an answer before it counts as stale. */
const STALE_MS = 86_400_000;

/** Returns the new items, newest first. */
const bySeenAt = (a: NewsItem, b: NewsItem): number => b.seenAt.localeCompare(a.seenAt) || a.url.localeCompare(b.url);

/**
 * Reads the feeds a few at a time, so one slow host does not hold up the cycle and all of them at once do not look
 * like an attack, and logs what the cycle did. A feed that fails is logged with its name and the rest go on.
 */
const pollOnce = async (
  store: NewsStore,
  feeds: readonly NewsFeed[],
  fetch: typeof globalThis.fetch,
  at: Date,
  concurrency: number,
): Promise<readonly NewsItem[]> => {
  const started = Date.now();
  const stored: NewsItem[] = [];
  const failed: string[] = [];
  let fetched = 0;
  await pool(feeds, concurrency, async (feed) => {
    let entries: readonly FeedEntry[] = [];
    try {
      store.upsertFeed(feed);
      // Only the feeds that list everything they have need to know how far they got last time: a catalogue from the
      // newest item stored, the CVE API from when it last answered.
      const since =
        feed.parser === "kev"
          ? store.latestPublished(feed.name)
          : feed.parser === "nvd"
            ? store.lastSeen(feed.name)
            : undefined;
      entries = await read(feed, fetch, since, at);
      for (const entry of entries) {
        const item = toItem(feed, entry, at);
        // An address already stored is not new, but what came with it can be: a CVE NVD saw first is still one CISA
        // knows to be exploited, which is a fact worth keeping on the row that is already there.
        const { inserted, changed } = store.insert(item, { exploitedAt: entry.exploitedAt ?? null });
        if (inserted || changed) stored.push(item);
      }
      store.recordPoll(feed.name, { newestAt: newest(entries, at) }, at);
      // A feed that answers with nothing is broken quietly; it is worth saying so once.
      if (entries.length === 0) log.info("news.feed_empty", { feed: feed.name, url: feed.url });
    } catch (error) {
      failed.push(feed.name);
      store.recordPoll(feed.name, { error }, at);
      // A warning, not an error: one feed having a bad morning is not something to start a paid run over.
      log.warn("news.feed_failed", { feed: feed.name, url: feed.url, error });
    }
    fetched += entries.length;
  });
  const stale = staleFeeds(store, at);
  const names = new Set(feeds.map(({ name }) => name));
  for (const feed of store.feedHealth()) {
    if (names.has(feed.name) && isQuiet(feed, at)) {
      log.warn("news.feed_quiet", { feed: feed.name, url: feed.url, newestAt: feed.newestAt });
    }
  }
  const summary: PollSummary = {
    feeds: feeds.length,
    feedsFailed: failed.toSorted(),
    fetched,
    fresh: stored.length,
    skipped: fetched - stored.length,
    stale,
    durationMs: Date.now() - started,
  };
  log.info("news.poll", { ...summary });
  return stored.toSorted(bySeenAt);
};

/** Runs `work` on each of `items`, at most `limit` at a time. */
const pool = async <T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> => {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await work(items[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
};

/**
 * The feeds that have not answered for `STALE_MS`, and the ones that have never answered at all. Keyed on the last
 * answer only: `lastPolledAt` moves on every attempt, so using it would call a feed that only ever fails healthy.
 */
const staleFeeds = (store: NewsStore, at: Date): readonly string[] =>
  store
    .feedHealth()
    .filter(({ lastOkAt }) => at.getTime() - (Date.parse(lastOkAt ?? "") || 0) > STALE_MS)
    .map(({ name }) => name)
    .toSorted();

/** The newest date among the entries. One in the future says nothing about whether the feed is alive. */
const newest = (entries: readonly FeedEntry[], at: Date): string | undefined =>
  entries
    .flatMap(({ publishedAt }) => (publishedAt !== null && publishedAt <= at.toISOString() ? [publishedAt] : []))
    .toSorted()
    .at(-1);

/** The feed's entries, as the feed orders them. */
const read = async (
  feed: NewsFeed,
  fetch: typeof globalThis.fetch,
  since: Date | undefined,
  at: Date,
): Promise<readonly FeedEntry[]> => {
  if (feed.parser === "hn") return readHackerNews(feed.url, fetch);
  if (feed.parser === "nvd") return readNvd(since, at, fetch);
  const body = await get(feed.url, fetch);
  if (feed.parser === "kev") return kevEntries(body, since);
  if (feed.parser === "nasdaq") return nasdaqEntries(body);
  // A feed ordered newest first, as all of these are, keeps its newest ones and drops the archive.
  return parseFeed(body).slice(0, MAX_ENTRIES);
};

/**
 * The front page as entries: ids first, then each story. A story that is gone by the time it is read is not a failure,
 * it returns `null`. A story that could not be fetched is, and the feed counts as failed when none of them could be:
 * the front page answering and every story request failing is a broken feed, not a quiet one.
 */
const readHackerNews = async (url: string, fetch: typeof globalThis.fetch): Promise<readonly FeedEntry[]> => {
  const ids = (JSON.parse(await get(url, fetch)) as readonly unknown[]).slice(0, HN_STORIES);
  const items = await Promise.all(
    ids.map((id) =>
      get(`${url.replace(/topstories\.json$/, "")}item/${String(id)}.json`, fetch)
        .then((body) => JSON.parse(body) as unknown)
        .catch(() => undefined),
    ),
  );
  const entries = items.flatMap((item) => {
    const entry = hnEntry(item);
    return entry ? [entry] : [];
  });
  // Every id failed to arrive: nothing came back, and the ids themselves prove the front page had something to offer.
  if (entries.length === 0 && ids.length > 0 && items.every((item) => item === undefined)) {
    throw new Error(`No story of ${String(ids.length)} could be fetched from ${url}`);
  }
  return entries;
};

/** One HN item: the story itself, or the article it points to. A comment or a deleted story is not news. */
const hnEntry = (item: unknown): FeedEntry | undefined => {
  if (typeof item !== "object" || item === null) return undefined;
  const story = item as Record<string, unknown>;
  const id = typeof story.id === "number" ? story.id : undefined;
  const title = typeof story.title === "string" ? story.title : undefined;
  if (id === undefined || !title || story.type !== "story" || story.deleted === true || story.dead === true) {
    return undefined;
  }
  return {
    title,
    link: normalizeUrl(
      typeof story.url === "string" && story.url ? story.url : `https://news.ycombinator.com/item?id=${id}`,
    ),
    summary: null,
    publishedAt: typeof story.time === "number" ? new Date(story.time * 1000).toISOString() : null,
  };
};

/**
 * The CVEs the catalogue got since it was last read. The whole catalogue is the source, but only what is new is news:
 * a first read takes the newest few rather than the 1800 entries it already had, and every read after it takes what
 * was added after `since`. Anchoring on the newest `dateAdded` stored, rather than on when the last read happened,
 * means a day the catalogue does not change (it often does not) cannot hide the next one.
 */
const kevEntries = (body: string, since: Date | undefined): readonly FeedEntry[] => {
  const added = kevCatalogue(body)
    .filter((vulnerability) => vulnerability.dateAdded !== null)
    // Newest first, so a first read is the recent end of the catalogue.
    .toSorted((a, b) => (b.dateAdded ?? "").localeCompare(a.dateAdded ?? ""))
    .filter((vulnerability) => since === undefined || (vulnerability.dateAdded ?? "") >= since.toISOString());
  return (since === undefined ? added.slice(0, KEV_FIRST_READ) : added).map((vulnerability) => ({
    title: `${vulnerability.cveID}: ${vulnerability.title}`,
    link: `${NVD_DETAIL}${vulnerability.cveID}`,
    summary: vulnerability.summary,
    publishedAt: vulnerability.dateAdded,
    // The same address the CVE API uses, so this marks that row rather than being a second one.
    exploitedAt: vulnerability.dateAdded ?? undefined,
  }));
};

/**
 * The disclosures as entries. Most companies file the same one in Finnish and in English, as two notices at the same
 * moment: the English one is kept, and the Finnish one only when it is all there is.
 */
const nasdaqEntries = (body: string): readonly FeedEntry[] => {
  const { results } = JSON.parse(body) as { results?: { item?: readonly Record<string, unknown>[] } };
  if (!Array.isArray(results?.item)) throw new Error("Not a list of Nasdaq notices");
  const notices = results.item as readonly Record<string, unknown>[];
  const inEnglish = new Set(notices.filter(({ language }) => language === "en").map(moment));
  // The list is cut off somewhere, possibly between the two versions of a notice. So at its oldest moment a Finnish one
  // may only seem to be alone; it was stored long ago if it really is.
  const oldest = notices.at(-1)?.published;
  return notices.flatMap((notice) => {
    const { headline, messageUrl, company, cnsCategory, published, language } = notice;
    if (typeof headline !== "string" || typeof messageUrl !== "string") return [];
    if (language !== "en" && (published === oldest || inEnglish.has(moment(notice)))) return [];
    return [
      {
        title: headline,
        link: messageUrl,
        summary: [company, cnsCategory].filter((part) => typeof part === "string").join(": ") || null,
        // Asked for in UTC, and written without saying so.
        publishedAt: typeof published === "string" ? utcIso(published.replace(" ", "T")) : null,
      },
    ];
  });
};

/** What the language versions of one notice have in common. */
const moment = ({ company, published }: Record<string, unknown>): string => `${String(company)} ${String(published)}`;

/** The CVE API's path for what changed since the last read, or the last hour if it has never been read. */
const nvdUrl = (since: Date | undefined, at: Date, startIndex = 0): string => {
  const start = new Date(
    Math.max((since ?? new Date(at.getTime() - NVD_FIRST_WINDOW_MS)).getTime(), at.getTime() - NVD_MAX_WINDOW_MS),
  );
  const query = new URLSearchParams({
    lastModStartDate: start.toISOString(),
    lastModEndDate: at.toISOString(),
    resultsPerPage: String(NVD_PER_PAGE),
    startIndex: String(startIndex),
  });
  return `${NVD_API}?${query}`;
};

/**
 * The CVEs changed in the window, page by page until the API has given all of them. The API answers at most
 * `NVD_PER_PAGE` per call, and a day of NVD's modifications is several pages, so one page would silently lose the rest.
 */
const readNvd = async (
  since: Date | undefined,
  at: Date,
  fetch: typeof globalThis.fetch,
): Promise<readonly FeedEntry[]> => {
  const entries: FeedEntry[] = [];
  for (let page = 0; page < NVD_MAX_PAGES; page += 1) {
    const body = await get(nvdUrl(since, at, page * NVD_PER_PAGE), fetch);
    const { vulnerabilities = [], totalResults = 0 } = JSON.parse(body) as {
      vulnerabilities?: readonly { cve?: Record<string, unknown> }[];
      totalResults?: number;
    };
    entries.push(...nvdEntries(vulnerabilities));
    if (entries.length >= totalResults || vulnerabilities.length === 0) break;
  }
  return entries;
};

/** The CVEs a page holds. A CVE changed again is the same item, since it has the same url. */
const nvdEntries = (vulnerabilities: readonly { cve?: Record<string, unknown> }[]): readonly FeedEntry[] =>
  vulnerabilities.flatMap(({ cve }) => {
    const cveID = typeof cve?.id === "string" ? cve.id : undefined;
    const description = englishDescription(cve?.descriptions);
    if (!cveID || !description) return [];
    return [
      {
        title: cveID,
        link: `${NVD_DETAIL}${cveID}`,
        summary: description,
        publishedAt: utcIso(cve?.published),
      },
    ];
  });

/** What of the catalogue is worth storing: the vulnerability, where it is and what it does. */
const kevCatalogue = (body: string): readonly KevVulnerability[] => {
  const { vulnerabilities } = JSON.parse(body) as { vulnerabilities?: readonly Record<string, unknown>[] };
  return (vulnerabilities ?? []).flatMap((entry) => {
    const cveID = typeof entry.cveID === "string" ? entry.cveID : undefined;
    const name = typeof entry.vulnerabilityName === "string" ? entry.vulnerabilityName : undefined;
    if (!cveID || !name) return [];
    const vendor = typeof entry.vendorProject === "string" ? entry.vendorProject : "";
    const product = typeof entry.product === "string" ? entry.product : "";
    return [
      {
        cveID,
        title: `${[vendor, product].filter(Boolean).join(" ")}: ${name}`,
        summary: typeof entry.shortDescription === "string" ? entry.shortDescription : null,
        dateAdded: iso(entry.dateAdded),
      },
    ];
  });
};

type KevVulnerability = {
  readonly cveID: string;
  readonly title: string;
  readonly summary: string | null;
  /** ISO 8601, or null if the catalogue gave none. */
  readonly dateAdded: string | null;
};

/** The English description of a CVE, which is the one NVD always has. */
const englishDescription = (descriptions: unknown): string | null => {
  if (!Array.isArray(descriptions)) return null;
  const english = descriptions.find((entry) => entry?.lang === "en") ?? descriptions[0];
  return typeof english?.value === "string" ? english.value : null;
};

/** ISO 8601, or null if it is not a date. */
const iso = (value: unknown): string | null => {
  const parsed = typeof value === "string" ? new Date(value) : new Date(NaN);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

/**
 * ISO 8601, reading a time with no zone as UTC. NVD writes `2026-12-13T11:17:41.350` and means UTC; `new Date` would
 * read that in the host's zone, which is only right when the host happens to be UTC. A value that already says its zone
 * (`...Z`, `...+02:00`) is left to the platform.
 */
const utcIso = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const zoneless = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value);
  return iso(zoneless ? `${value}Z` : value);
};

const toItem = (feed: { readonly name: string }, entry: FeedEntry, at: Date): NewsItem => ({
  url: normalizeUrl(entry.link),
  source: feed.name,
  title: entry.title,
  summary: entry.summary,
  publishedAt: entry.publishedAt,
  seenAt: at.toISOString(),
});

/** Refuses anything but a 2xx answer, so a blocked or moved feed is a failure rather than an empty one. */
const get = async (url: string, fetch: typeof globalThis.fetch): Promise<string> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} from ${url}`);
  return response.text();
};

/** Rejects when `signal` aborts. */
const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
