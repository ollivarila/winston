import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Items older than this are dropped when the store is opened: a history long enough to notice a pattern. */
const KEEP_DAYS = 30;

/**
 * How long the address of a dropped item is remembered, so the feed listing it again does not make it news twice. A
 * fortnight past the retention window: far longer than any feed keeps listing something, and cheap, since a tombstone
 * is one short string.
 */
const TOMBSTONE_DAYS = 44;

export type NewsItem = {
  /** Normalised: what deduplicates an item. */
  readonly url: string;
  /** The feed it came from, by name; `kind` says what it is. */
  readonly source: string;
  readonly title: string;
  readonly summary: string | null;
  /** ISO 8601, as the feed gave it; null if it gave none. */
  readonly publishedAt: string | null;
  /** ISO 8601, when it was first stored. Distinguishes what is new from what the feed keeps listing. */
  readonly seenAt: string;
  /**
   * ISO 8601, when CISA added it to its exploited catalogue; null until then. Always set on what is read back, and
   * optional on what is inserted, since only the catalogue knows it and only at the time it knows it.
   */
  readonly exploitedAt?: string | null;
};

/** What inserting an item did: whether the address was new, and whether it changed a row that was already there. */
export type InsertResult = {
  readonly inserted: boolean;
  /** True when an existing row gained something it did not have, such as being marked exploited. */
  readonly changed: boolean;
};

/** What a source is: general news, a paper, an exploited vulnerability, or a lab's own announcements. */
export type NewsKind = "news" | "paper" | "vuln" | "lab";

export type NewsFeed = {
  readonly url: string;
  readonly name: string;
  /** How it is read: RSS or Atom, the Hacker News API, the CISA KEV catalogue, or the CVE API. */
  readonly parser: "rss" | "hn" | "kev" | "nvd";
  readonly kind: NewsKind;
};

/** Whether a source still works: what its last read did, and how much it has given. */
export type NewsFeedHealth = {
  readonly url: string;
  readonly name: string;
  readonly kind: NewsKind;
  /** ISO 8601, or null if it has never been read. */
  readonly lastPolledAt: string | null;
  /** ISO 8601, or null if it has never given an answer. */
  readonly lastOkAt: string | null;
  /** The last failure, kept until the next answer: a feed can fail once and be fine after. */
  readonly lastError: string | null;
  readonly itemsTotal: number;
};

/**
 * What can be asked of the store. A reader may not open it: the poller owns the file, and the agent only asks how it
 * is doing, so the reader is the same store minus what writes, enforced by the open being read-only as well.
 */
export type NewsReader = Disposable & Pick<NewsStore, "feeds" | "feedHealth" | "listRecent" | "unseenBy" | "close">;

export type NewsStore = Disposable & {
  /**
   * Stores an item unless its address is already there, or is a tombstone of one dropped recently. `exploitedAt` on an
   * item already stored marks it exploited instead of being lost, which is how NVD and the CISA catalogue share a row:
   * they both write the same NVD address, the first one inserts it, and whichever of the two learns it is exploited
   * first sets the flag.
   */
  insert(item: NewsItem, exploit?: { readonly exploitedAt: string | null }): InsertResult;
  /** All feeds, whether or not they have ever answered. */
  upsertFeed(feed: NewsFeed): void;
  feeds(): readonly NewsFeed[];
  /** What each feed's last read did, for `news_status`. */
  feedHealth(): readonly NewsFeedHealth[];
  /** Records how a read ended: it answered, or what failed. An answer with no entries still counts as health. */
  recordPoll(feed: string, result: { readonly error?: unknown }, at: Date): void;
  /** Everything published or seen since `since`, newest first. */
  listRecent(since: Date): readonly NewsItem[];
  /** Stored at or after `since` from `source`; newest first. For delivery, so only what arrived after the last poll. */
  unseenBy(source: string, since: Date): readonly NewsItem[];
  /** When something from `source` was last stored, or undefined if never: when a source that lists everything it has was last read. */
  lastSeen(source: string): Date | undefined;
  /** The newest `published_at` stored from `source`, or undefined if none: how far a catalogue that lists everything was read. */
  latestPublished(source: string): Date | undefined;
  /**
   * Drops items older than the retention window and remembers their addresses so they cannot come back as new. Measured
   * by when an item was published, or by when it was seen if it gave no date: an item a feed still lists is never
   * dropped, so nothing within the window loses its address.
   */
  prune(now: Date): number;
  close(): void;
};

export const newsStorePath = (dataDir: string): string => join(dataDir, "news.sqlite");

/**
 * Opens the news store kept in the SQLite file at `path`, creating it if need be, and drops items past the retention
 * window. `:memory:` gives a store that is gone when it is disposed.
 *
 * Another process may have the file open at the same time: the poller writes it and the agent reads it. WAL lets a
 * reader work on the last committed state while a writer commits, and the busy timeout makes a writer that finds the
 * other one in the middle of a write wait a moment instead of failing. Both processes open the same way; a reader that
 * must not write uses `openNewsReader`.
 */
export const openNewsStore = (path: string, now = new Date()): NewsStore => {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS item (
      url TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT,
      published_at TEXT,
      seen_at TEXT NOT NULL,
      exploited_at TEXT
    );
    CREATE INDEX IF NOT EXISTS item_seen_at ON item (seen_at DESC);
    CREATE INDEX IF NOT EXISTS item_source_seen_at ON item (source, seen_at DESC);
    CREATE TABLE IF NOT EXISTS feed (
      url TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      parser TEXT NOT NULL,
      last_polled_at TEXT,
      last_ok_at TEXT,
      last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS feed_name ON feed (name);
    -- What was dropped, so a feed still listing it does not make it news again.
    CREATE TABLE IF NOT EXISTS seen_url (
      url TEXT PRIMARY KEY,
      dropped_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS seen_url_dropped_at ON seen_url (dropped_at);
  `);
  // A store from before this column: adding it is enough, the old rows simply are not exploited.
  const columns = db.prepare("PRAGMA table_info(item)").all() as unknown as readonly { name: string }[];
  if (!columns.some(({ name }) => name === "exploited_at")) db.exec("ALTER TABLE item ADD COLUMN exploited_at TEXT");

  const insert = db.prepare(
    `INSERT INTO item (url, source, title, summary, published_at, seen_at, exploited_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (url) DO NOTHING`,
  );
  const markExploited = db.prepare("UPDATE item SET exploited_at = ? WHERE url = ? AND exploited_at IS NULL");
  const dropped = db.prepare("SELECT 1 FROM seen_url WHERE url = ?");
  const upsertFeed = db.prepare(
    `INSERT INTO feed (url, name, kind, parser) VALUES (?, ?, ?, ?)
     ON CONFLICT (url) DO UPDATE SET name = excluded.name, kind = excluded.kind, parser = excluded.parser`,
  );
  const feeds = db.prepare("SELECT url, name, kind, parser FROM feed ORDER BY kind, name");
  // Whatever is in the table is read; a feed leaves it when `prune` forgets it, not when this is asked.
  const feedHealth = db.prepare(`
    SELECT feed.url, feed.name, feed.kind, feed.last_polled_at, feed.last_ok_at, feed.last_error,
           (SELECT COUNT(*) FROM item WHERE item.source = feed.name) AS items_total
    FROM feed ORDER BY feed.kind, feed.name
  `);
  const forgetFeeds = db.prepare("DELETE FROM feed WHERE last_polled_at < ?");
  const recordPoll = db.prepare(`
    UPDATE feed SET last_polled_at = ?, last_ok_at = CASE WHEN ? IS NULL THEN last_ok_at ELSE ? END,
                    last_error = ?
    WHERE name = ?
  `);
  const listRecent = db.prepare(`${ITEM} WHERE seen_at >= ? ORDER BY seen_at DESC`);
  const unseenBy = db.prepare(`${ITEM} WHERE source = ? AND seen_at >= ? ORDER BY seen_at DESC`);
  const lastSeen = db.prepare("SELECT MAX(seen_at) AS seen_at FROM item WHERE source = ?");
  const latestPublished = db.prepare("SELECT MAX(published_at) AS published_at FROM item WHERE source = ?");
  const expired = db.prepare("SELECT url FROM item WHERE COALESCE(published_at, seen_at) < ?");
  const remove = db.prepare("DELETE FROM item WHERE url = ?");
  const remember = db.prepare("INSERT INTO seen_url (url, dropped_at) VALUES (?, ?) ON CONFLICT (url) DO NOTHING");
  const dropTombstones = db.prepare("DELETE FROM seen_url WHERE dropped_at < ?");

  const store: NewsStore = {
    insert(item, exploit) {
      // A tombstone is an address this store already had and dropped: it is not new a second time.
      if (dropped.get(item.url)) {
        return { inserted: false, changed: exploit?.exploitedAt ? mark(item.url, exploit.exploitedAt) : false };
      }
      const { changes } = insert.run(
        item.url,
        item.source,
        item.title,
        item.summary,
        item.publishedAt,
        item.seenAt,
        exploit?.exploitedAt ?? null,
      );
      if (changes > 0) return { inserted: true, changed: false };
      return { inserted: false, changed: exploit?.exploitedAt ? mark(item.url, exploit.exploitedAt) : false };
    },
    upsertFeed: ({ url, name, kind, parser }) => void upsertFeed.run(url, name, kind, parser),
    feeds: () => feeds.all() as unknown as readonly NewsFeed[],
    feedHealth: () => health(feedHealth.all()),
    recordPoll: (name, { error }, at) => {
      const ok = error === undefined ? at.toISOString() : null;
      recordPoll.run(at.toISOString(), ok, ok, error === undefined ? null : message(error), name);
    },
    listRecent: (since) => items(listRecent.all(since.toISOString())),
    unseenBy: (source, since) => items(unseenBy.all(source, since.toISOString())),
    lastSeen: (source) => {
      const { seen_at: seenAt } = (lastSeen.get(source) ?? {}) as { seen_at?: string | null };
      return seenAt ? new Date(seenAt) : undefined;
    },
    latestPublished: (source) => {
      const { published_at: publishedAt } = (latestPublished.get(source) ?? {}) as { published_at?: string | null };
      return publishedAt ? new Date(publishedAt) : undefined;
    },
    prune: (at) => {
      // A feed removed from the list, or renamed, stops being read and is forgotten after FORGET_DAYS: nothing else
      // would ever remove it, and it would answer `news_status` as broken for good.
      forgetFeeds.run(forgetCutoff(at));
      const cutoffAt = cutoff(at);
      // Each address is remembered as it goes, so a feed that still lists it cannot bring it back as new.
      const urls = expired.all(cutoffAt) as unknown as readonly { url: string }[];
      for (const { url } of urls) {
        remember.run(url, at.toISOString());
        remove.run(url);
      }
      dropTombstones.run(tombstoneCutoff(at));
      return urls.length;
    },
    close: () => db.close(),
    [Symbol.dispose]: () => db.close(),
  };

  /** Sets the flag on a row that is there, and says whether that changed anything. */
  const mark = (url: string, exploitedAt: string): boolean => Number(markExploited.run(exploitedAt, url).changes) > 0;

  store.prune(now);
  return store;
};

/**
 * A reader that is opened once and kept, for a process that asks now and then, rather than a connection per question.
 * `undefined` means there is no store to read, and the next question tries again, so one written later is picked up.
 * A connection that can no longer answer — the file replaced or removed under it — is dropped and reopened, so a
 * reader left open for days does not become a store that reads as empty forever.
 */
export const openNewsReaderWhenReady = (path: string): (() => NewsReader | undefined) => {
  let open: NewsReader | undefined;
  return () => {
    if (open && works(open)) return open;
    open = openNewsReader(path);
    return open;
  };
};

/** Whether a reader can still answer, asked of the cheapest thing it can do. */
const works = (reader: NewsReader): boolean => {
  try {
    reader.feeds();
    return true;
  } catch {
    try {
      reader.close();
    } catch {
      // Already closed, which is the case this is here for.
    }
    return false;
  }
};

/**
 * Opens the news store for reading only, for a process that does not own it: the agent asks how the poller is doing
 * without being able to change the file, so it cannot hold a write lock or write to a store it does not own. Missing
 * the file is not an error, it is a poller that has not run yet: `undefined` says so, and the answer is an empty state.
 */
export const openNewsReader = (path: string): NewsReader | undefined => {
  // Read-only opens refuse to create the file, which is how a poller that has not run yet shows up.
  if (!existsSync(path)) return undefined;
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  // Read-only connections cannot create the schema, so a file without one reads as nothing stored.
  const feedHealth = db.prepare(`
    SELECT feed.url, feed.name, feed.kind, feed.last_polled_at, feed.last_ok_at, feed.last_error,
           (SELECT COUNT(*) FROM item WHERE item.source = feed.name) AS items_total
    FROM feed ORDER BY feed.kind, feed.name
  `);
  const listRecent = db.prepare(`${ITEM} WHERE seen_at >= ? ORDER BY seen_at DESC`);
  const unseenBy = db.prepare(`${ITEM} WHERE source = ? AND seen_at >= ? ORDER BY seen_at DESC`);
  const feeds = db.prepare("SELECT url, name, kind, parser FROM feed ORDER BY kind, name");

  return {
    feeds: () => feeds.all() as unknown as readonly NewsFeed[],
    feedHealth: () => health(feedHealth.all()),
    listRecent: (since) => items(listRecent.all(since.toISOString())),
    unseenBy: (source, since) => items(unseenBy.all(source, since.toISOString())),
    close: () => db.close(),
    [Symbol.dispose]: () => db.close(),
  };
};

/** How long a statement waits for the other process to finish writing before it gives up: both writes are short. */
const BUSY_TIMEOUT_MS = 5_000;

const ITEM = "SELECT url, source, title, summary, published_at, seen_at, exploited_at FROM item";

/** Rows of the feed-health query, which two opens share. */
const health = (rows: readonly Record<string, unknown>[]): readonly NewsFeedHealth[] =>
  rows.map((row) => ({
    url: String(row.url),
    name: String(row.name),
    kind: String(row.kind) as NewsKind,
    lastPolledAt: (row.last_polled_at as string | null) ?? null,
    lastOkAt: (row.last_ok_at as string | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
    itemsTotal: Number(row.items_total),
  }));

/** Rows as items: SQLite writes the names in snake case, and gives nulls for what a feed did not have. */
const items = (rows: readonly Record<string, unknown>[]): readonly NewsItem[] =>
  rows.map((row) => ({
    url: String(row.url),
    source: String(row.source),
    title: String(row.title),
    summary: (row.summary as string | null) ?? null,
    publishedAt: (row.published_at as string | null) ?? null,
    seenAt: String(row.seen_at),
    exploitedAt: (row.exploited_at as string | null) ?? null,
  }));

/** ISO 8601, `KEEP_DAYS` before `now`, by `seen_at`. */
const cutoff = (now: Date): string => new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();

/** A feed not read for this long is gone from the list, which is how a removed one leaves. */
const FORGET_DAYS = 7;

const forgetCutoff = (now: Date): string => new Date(now.getTime() - FORGET_DAYS * 86_400_000).toISOString();

const tombstoneCutoff = (now: Date): string => new Date(now.getTime() - TOMBSTONE_DAYS * 86_400_000).toISOString();

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
