import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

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
  /** 0 to 1, how well it fits the filter; absent until it was judged. */
  readonly relevance?: number | undefined;
};

/** Items that go to the agent as one event. `id` stays the same until they arrived, so sending it again is harmless. */
export type NewsBatch = { readonly id: string; readonly items: readonly NewsItem[] };

/** What inserting an item did: whether the address was new, and whether it changed a row that was already there. */
export type InsertResult = {
  readonly inserted: boolean;
  /** True when an existing row gained something it did not have, such as being marked exploited. */
  readonly changed: boolean;
};

/** What a source is: general news, a paper, an exploited vulnerability, a lab's own announcements, or money and markets. */
export type NewsKind = "news" | "paper" | "vuln" | "lab" | "market";

export type NewsFeed = {
  readonly url: string;
  readonly name: string;
  /** How it is read: RSS or Atom, the Hacker News API, the CISA KEV catalogue, the CVE API, or Nasdaq's notices. */
  readonly parser: "rss" | "hn" | "kev" | "nvd" | "nasdaq";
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
  /** ISO 8601, the newest date on anything it has listed, or null if it never listed anything with a date. */
  readonly newestAt: string | null;
};

/**
 * What can be asked of the store. A reader may not open it: the poller owns the file, and the agent only asks how it
 * is doing, so the reader is the same store minus what writes, enforced by the open being read-only as well.
 */
export type NewsReader = Disposable & Pick<NewsStore, "feeds" | "feedHealth" | "listRecent" | "close">;

export type NewsStore = Disposable & {
  /**
   * Stores an item unless its address is already there. Items are kept for good. `exploitedAt` on an item already
   * stored marks it exploited instead of being lost, which is how NVD and the CISA catalogue share a
   * row: they both write the same NVD address, the first one inserts it, and whichever of the two learns it is
   * exploited first sets the flag.
   */
  insert(item: NewsItem, exploit?: { readonly exploitedAt: string | null }): InsertResult;
  /** All feeds, whether or not they have ever answered. */
  upsertFeed(feed: NewsFeed): void;
  feeds(): readonly NewsFeed[];
  /** What each feed's last read did, for `news_status`. */
  feedHealth(): readonly NewsFeedHealth[];
  /**
   * Records how a read ended: it answered, or what failed. An answer with no entries still counts as health. `newestAt`
   * is the newest date it listed, stored or not: an item another feed gave first is stored under that one's name.
   *
   * What a feed gave until its first answer is never judged or sent: it was there before anyone read the feed.
   */
  recordPoll(
    feed: string,
    result: { readonly error?: unknown; readonly newestAt?: string | undefined },
    at: Date,
  ): void;
  /** Everything published or seen since `since`, newest first. */
  listRecent(since: Date): readonly NewsItem[];
  /**
   * What is still news at `at` and was not judged yet: the newest of each source, then the second newest of each, and so
   * on, so a source that gives hundreds at once does not keep the others waiting. What failed before comes last.
   */
  unjudged(at: Date, limit: number): readonly NewsItem[];
  setRelevance(url: string, relevance: number): void;
  /** Judging the item gave no answer. */
  recordFailure(url: string): void;
  /** The batch that did not arrive yet, if there is one. */
  unsentBatch(): NewsBatch | undefined;
  /**
   * What could go in a new batch, most relevant first: still news at `at`, at least `minRelevance`, in no batch before,
   * at most `perSource` of each source.
   */
  candidates(at: Date, options: { readonly minRelevance: number; readonly perSource: number }): readonly NewsItem[];
  addBatch(items: readonly NewsItem[]): NewsBatch;
  /** Gives up on one item for good. */
  skip(url: string, at: Date): void;
  /** Titles of what was sent after `since`, the latest first. */
  sentTitles(since: Date, limit: number): readonly string[];
  markSent(batchId: string, at: Date): void;
  /** How many batches were sent after `since`. */
  sentSince(since: Date): number;
  /** Gives up, for good, on everything that could still be judged or sent at `at`. Returns how much it was. */
  skipUnsent(at: Date, minRelevance: number): number;
  /** When something from `source` was last stored, or undefined if never: when a source that lists everything it has was last read. */
  lastSeen(source: string): Date | undefined;
  /** The newest `published_at` stored from `source`, or undefined if none: how far a catalogue that lists everything was read. */
  latestPublished(source: string): Date | undefined;
  /** Forgets feeds that stopped being read, which is how one removed from the list leaves. Their items stay. */
  forgetGoneFeeds(now: Date): void;
  close(): void;
};

/** How old the newest thing a feed lists may be. Long enough for the slowest, such as a central bank's bulletin. */
const QUIET_MS = 30 * 86_400_000;

/** Whether a feed answers but lists nothing new any more, which is how one that moved elsewhere looks. */
export const isQuiet = ({ newestAt }: NewsFeedHealth, at: Date): boolean =>
  newestAt !== null && at.getTime() - Date.parse(newestAt) > QUIET_MS;

export const newsStorePath = (dataDir: string): string => join(dataDir, "news.sqlite");

/**
 * Opens the news store kept in the SQLite file at `path`, creating it if need be. `:memory:` gives a store that is gone
 * when it is disposed.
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
      exploited_at TEXT,
      relevance REAL,
      failures INTEGER NOT NULL DEFAULT 0,
      batch_id TEXT,
      skipped_at TEXT
    );
    -- What goes to the agent as one event. Apart from its items, since judging one again takes it out of its batch.
    CREATE TABLE IF NOT EXISTS batch (id TEXT PRIMARY KEY, sent_at TEXT);
    CREATE INDEX IF NOT EXISTS item_seen_at ON item (seen_at DESC);
    CREATE INDEX IF NOT EXISTS item_source_seen_at ON item (source, seen_at DESC);
    CREATE TABLE IF NOT EXISTS feed (
      url TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      parser TEXT NOT NULL,
      last_polled_at TEXT,
      last_ok_at TEXT,
      last_error TEXT,
      newest_at TEXT
    );
    CREATE INDEX IF NOT EXISTS feed_name ON feed (name);
    -- From when items were dropped after 30 days: the addresses that could not come back. Now they may.
    DROP TABLE IF EXISTS seen_url;
  `);
  // A store from before these columns: adding them is enough, the old rows simply are not exploited, judged or sent.
  const columns = db.prepare("PRAGMA table_info(item)").all() as unknown as readonly { name: string }[];
  for (const [name, type] of [
    ["exploited_at", "TEXT"],
    ["relevance", "REAL"],
    ["failures", "INTEGER NOT NULL DEFAULT 0"],
    ["batch_id", "TEXT"],
    ["skipped_at", "TEXT"],
  ] as const) {
    if (!columns.some((column) => column.name === name)) db.exec(`ALTER TABLE item ADD COLUMN ${name} ${type}`);
  }
  // Likewise; the next read of each feed fills it in.
  const feedColumns = db.prepare("PRAGMA table_info(feed)").all() as unknown as readonly { name: string }[];
  if (!feedColumns.some(({ name }) => name === "newest_at")) db.exec("ALTER TABLE feed ADD COLUMN newest_at TEXT");

  // Nothing is ever deleted from the table, so what runs after every read must not have to scan it.
  db.exec(`
    CREATE INDEX IF NOT EXISTS item_exploited_at ON item (exploited_at) WHERE exploited_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS item_batch_id ON item (batch_id) WHERE batch_id IS NOT NULL;
  `);

  const insert = db.prepare(
    `INSERT INTO item (url, source, title, summary, published_at, seen_at, exploited_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (url) DO NOTHING`,
  );
  // That it is exploited now is news of its own, so it is judged and sent again.
  const markExploited = db.prepare(
    `UPDATE item SET exploited_at = ?, relevance = NULL, batch_id = NULL, skipped_at = NULL
     WHERE url = ? AND exploited_at IS NULL`,
  );
  const upsertFeed = db.prepare(
    `INSERT INTO feed (url, name, kind, parser) VALUES (?, ?, ?, ?)
     ON CONFLICT (url) DO UPDATE SET name = excluded.name, kind = excluded.kind, parser = excluded.parser`,
  );
  const feeds = db.prepare("SELECT url, name, kind, parser FROM feed ORDER BY kind, name");
  // Whatever is in the table is read; a feed leaves it when `forgetGoneFeeds` does that, not when this is asked.
  const feedHealth = db.prepare(`
    SELECT feed.url, feed.name, feed.kind, feed.last_polled_at, feed.last_ok_at, feed.last_error, feed.newest_at,
           (SELECT COUNT(*) FROM item WHERE item.source = feed.name) AS items_total
    FROM feed ORDER BY feed.kind, feed.name
  `);
  const forgetFeeds = db.prepare("DELETE FROM feed WHERE last_polled_at < ?");
  const recordPoll = db.prepare(`
    UPDATE feed SET last_polled_at = ?, last_ok_at = CASE WHEN ? IS NULL THEN last_ok_at ELSE ? END,
                    last_error = ?, newest_at = NULLIF(MAX(COALESCE(newest_at, ''), COALESCE(?, '')), '')
    WHERE name = ?
  `);
  const skipFirstRead = db.prepare(`
    UPDATE item SET skipped_at = :at
    WHERE source = :name AND batch_id IS NULL AND skipped_at IS NULL
      AND EXISTS (SELECT 1 FROM feed WHERE name = :name AND last_ok_at IS NULL)
  `);
  const listRecent = db.prepare(`${ITEM} WHERE seen_at >= ? ORDER BY seen_at DESC`);
  const unjudged = db.prepare(`
    ${ITEM} WHERE relevance IS NULL AND ${OPEN}
    ORDER BY failures, ROW_NUMBER() OVER (PARTITION BY +source ORDER BY seen_at DESC, url), seen_at DESC LIMIT :limit
  `);
  const setRelevance = db.prepare("UPDATE item SET relevance = ? WHERE url = ?");
  const recordFailure = db.prepare("UPDATE item SET failures = failures + 1 WHERE url = ?");
  // One whose items were all taken out again has nothing to send.
  const unsentBatch = db.prepare(`
    SELECT id FROM batch WHERE sent_at IS NULL AND EXISTS (SELECT 1 FROM item WHERE batch_id = batch.id)
  `);
  const addBatch = db.prepare("INSERT INTO batch (id) VALUES (?)");
  const setBatch = db.prepare("UPDATE item SET batch_id = ? WHERE url = ?");
  const candidates = db.prepare(`
    SELECT * FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY +source ORDER BY relevance DESC, seen_at DESC) AS place
      FROM item WHERE relevance >= :minRelevance AND ${OPEN}
    ) WHERE place <= :perSource ORDER BY relevance DESC, seen_at DESC
  `);
  const skip = db.prepare("UPDATE item SET skipped_at = ? WHERE url = ?");
  const sentTitles = db.prepare(`
    SELECT item.title FROM batch JOIN item ON item.batch_id = batch.id
    WHERE batch.sent_at > ? ORDER BY batch.sent_at DESC, item.relevance DESC LIMIT ?
  `);
  const batchItems = db.prepare(`${ITEM} WHERE batch_id = ? ORDER BY relevance DESC, url`);
  const markSent = db.prepare("UPDATE batch SET sent_at = ? WHERE id = ?");
  const sentSince = db.prepare("SELECT COUNT(*) AS sent FROM batch WHERE sent_at > ?");
  const skipBatches = db.prepare(`
    UPDATE item SET batch_id = NULL, skipped_at = :at WHERE batch_id IN (SELECT id FROM batch WHERE sent_at IS NULL)
  `);
  const skipOpen = db.prepare(
    `UPDATE item SET skipped_at = :at WHERE (relevance IS NULL OR relevance >= :minRelevance) AND ${OPEN}`,
  );
  const lastSeen = db.prepare("SELECT MAX(seen_at) AS seen_at FROM item WHERE source = ?");
  const latestPublished = db.prepare("SELECT MAX(published_at) AS published_at FROM item WHERE source = ?");

  const store: NewsStore = {
    insert(item, exploit) {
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
    recordPoll: (name, { error, newestAt }, at) => {
      const ok = error === undefined ? at.toISOString() : null;
      if (ok) skipFirstRead.run({ at: ok, name });
      recordPoll.run(at.toISOString(), ok, ok, error === undefined ? null : message(error), newestAt ?? null, name);
    },
    listRecent: (since) => items(listRecent.all(since.toISOString())),
    unjudged: (at, limit) => items(unjudged.all({ ...newsSince(at), limit })),
    setRelevance: (url, relevance) => void setRelevance.run(relevance, url),
    recordFailure: (url) => void recordFailure.run(url),
    unsentBatch: () => {
      const id = unsentBatch.get()?.id as string | undefined;
      return id === undefined ? undefined : { id, items: items(batchItems.all(id)) };
    },
    candidates: (at, options) => items(candidates.all({ ...newsSince(at), ...options })),
    addBatch: (batch) => {
      const id = randomUUID();
      // Both or neither, so no item is ever in a batch that does not exist.
      db.exec("BEGIN IMMEDIATE");
      try {
        addBatch.run(id);
        for (const { url } of batch) setBatch.run(id, url);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return { id, items: batch };
    },
    skip: (url, at) => void skip.run(at.toISOString(), url),
    sentTitles: (since, limit) => sentTitles.all(since.toISOString(), limit).map(({ title }) => String(title)),
    markSent: (id, at) => void markSent.run(at.toISOString(), id),
    sentSince: (since) => Number(sentSince.get(since.toISOString())?.sent),
    skipUnsent: (at, minRelevance) => {
      const skippedAt = at.toISOString();
      const { changes } = skipBatches.run({ at: skippedAt });
      return Number(changes) + Number(skipOpen.run({ ...newsSince(at), at: skippedAt, minRelevance }).changes);
    },
    lastSeen: (source) => {
      const { seen_at: seenAt } = (lastSeen.get(source) ?? {}) as { seen_at?: string | null };
      return seenAt ? new Date(seenAt) : undefined;
    },
    latestPublished: (source) => {
      const { published_at: publishedAt } = (latestPublished.get(source) ?? {}) as { published_at?: string | null };
      return publishedAt ? new Date(publishedAt) : undefined;
    },
    // Nothing else would ever remove it, and it would answer `news_status` as broken for good.
    forgetGoneFeeds: (at) => void forgetFeeds.run(forgetCutoff(at)),
    close: () => db.close(),
    [Symbol.dispose]: () => db.close(),
  };

  /** Sets the flag on a row that is there, and says whether that changed anything. */
  const mark = (url: string, exploitedAt: string): boolean => Number(markExploited.run(exploitedAt, url).changes) > 0;

  store.forgetGoneFeeds(now);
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
    SELECT feed.url, feed.name, feed.kind, feed.last_polled_at, feed.last_ok_at, feed.last_error, feed.newest_at,
           (SELECT COUNT(*) FROM item WHERE item.source = feed.name) AS items_total
    FROM feed ORDER BY feed.kind, feed.name
  `);
  const listRecent = db.prepare(`${ITEM} WHERE seen_at >= ? ORDER BY seen_at DESC`);
  const feeds = db.prepare("SELECT url, name, kind, parser FROM feed ORDER BY kind, name");

  return {
    feeds: () => feeds.all() as unknown as readonly NewsFeed[],
    feedHealth: () => health(feedHealth.all()),
    listRecent: (since) => items(listRecent.all(since.toISOString())),
    close: () => db.close(),
    [Symbol.dispose]: () => db.close(),
  };
};

/** How long a statement waits for the other process to finish writing before it gives up: both writes are short. */
const BUSY_TIMEOUT_MS = 5_000;

const ITEM = "SELECT url, source, title, summary, published_at, seen_at, exploited_at, relevance FROM item";

/**
 * Found lately and not old already then: a feed read for the first time lists its archive too, and NVD lists old CVEs
 * whenever they change. What CISA just called exploited counts however old it is.
 */
const STILL_NEWS =
  "((seen_at >= :seen AND (published_at IS NULL OR published_at >= :dated)) OR exploited_at >= :dated)";

/**
 * What can still be judged or sent. In a query that numbers the items per source, write `+source`: without the plus
 * SQLite walks the whole index on it instead of looking up these few.
 */
const OPEN = `batch_id IS NULL AND skipped_at IS NULL AND ${STILL_NEWS}`;

/** `STILL_NEWS`'s parameters. A date may be no more than the day, and CISA's come late, so dates get a day more. */
const newsSince = (at: Date) => ({
  seen: new Date(at.getTime() - DAY_MS).toISOString(),
  dated: new Date(at.getTime() - 2 * DAY_MS).toISOString(),
});

const DAY_MS = 86_400_000;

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
    newestAt: (row.newest_at as string | null) ?? null,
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
    relevance: (row.relevance as number | null) ?? undefined,
  }));

/** A feed not read for this long is gone from the list, which is how a removed one leaves. */
const FORGET_DAYS = 7;

const forgetCutoff = (now: Date): string => new Date(now.getTime() - FORGET_DAYS * 86_400_000).toISOString();

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
