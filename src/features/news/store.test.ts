import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { newsStorePath, openNewsReader, openNewsReaderWhenReady, openNewsStore } from "./store.ts";

const at = new Date("2026-12-13T10:00:00Z");

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "winston-news-"));
  path = newsStorePath(dir);
});
afterEach(() => rm(dir, { recursive: true }));

const item = (
  url: string,
  seenAt = "2026-12-13T10:00:00.000Z",
  publishedAt: string | null = "2026-12-13T09:00:00.000Z",
) => ({
  url,
  source: "Hacker News",
  title: `Story ${url.slice(-1)}`,
  summary: null,
  publishedAt,
  seenAt,
});

const urls = (store: { listRecent(since: Date): readonly { url: string }[] }) =>
  store.listRecent(new Date(0)).map(({ url }) => url);

it("stores an item and reads it back with what it came with", () => {
  const store = openNewsStore(path, at);
  expect(store.insert(item("https://example.org/1"))).toEqual({ inserted: true, changed: false });
  store.close();

  const reopened = openNewsStore(path, at);
  expect(reopened.listRecent(new Date("2026-12-01T00:00:00Z"))).toEqual([
    { ...item("https://example.org/1"), exploitedAt: null },
  ]);
  reopened.close();
});

it("stores an item once, however often the feed lists it", () => {
  const store = openNewsStore(path, at);
  expect(store.insert(item("https://example.org/1")).inserted).toBe(true);
  expect(store.insert(item("https://example.org/1")).inserted).toBe(false);
  expect(store.listRecent(new Date(0))).toHaveLength(1);
  store.close();
});

it("marks a row exploited when the catalogue learns of a CVE already stored, instead of dropping it", () => {
  const store = openNewsStore(path, at);
  // NVD saw it first: no date, just the CVE.
  store.insert(item("https://nvd.nist.gov/vuln/detail/CVE-2026-1001"));
  // The catalogue then says it is being exploited: the same address, so the flag lands on that row.
  const later = store.insert(item("https://nvd.nist.gov/vuln/detail/CVE-2026-1001"), {
    exploitedAt: "2026-12-12T00:00:00.000Z",
  });

  expect(later).toEqual({ inserted: false, changed: true });
  expect(store.listRecent(new Date(0))).toEqual([
    expect.objectContaining({
      url: "https://nvd.nist.gov/vuln/detail/CVE-2026-1001",
      exploitedAt: "2026-12-12T00:00:00.000Z",
    }),
  ]);
  // Saying it again changes nothing.
  expect(
    store.insert(item("https://nvd.nist.gov/vuln/detail/CVE-2026-1001"), { exploitedAt: "2026-12-12T00:00:00.000Z" }),
  ).toEqual({ inserted: false, changed: false });
  store.close();
});

it("keeps a CVE the catalogue saw first when NVD later lists it", () => {
  const store = openNewsStore(path, at);
  store.insert(item("https://nvd.nist.gov/vuln/detail/CVE-2026-1001"), { exploitedAt: "2026-12-12T00:00:00.000Z" });
  expect(store.insert(item("https://nvd.nist.gov/vuln/detail/CVE-2026-1001")).inserted).toBe(false);
  expect(store.listRecent(new Date(0))[0]?.exploitedAt).toBe("2026-12-12T00:00:00.000Z");
  store.close();
});

it("keeps items for good, however old they are", () => {
  const store = openNewsStore(path, at);
  store.insert(item("https://example.org/old", "2026-10-01T00:00:00.000Z", "2016-10-01T00:00:00.000Z"));
  store.forgetGoneFeeds(new Date("2036-01-01T00:00:00Z"));
  store.close();

  const reopened = openNewsStore(path, new Date("2036-01-01T00:00:00Z"));
  expect(urls(reopened)).toEqual(["https://example.org/old"]);
  expect(reopened.insert(item("https://example.org/old", "2036-01-01T00:00:00.000Z")).inserted).toBe(false);
  reopened.close();
});

it("takes back an item an older version dropped and remembered", () => {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE seen_url (url TEXT PRIMARY KEY, dropped_at TEXT NOT NULL)");
  db.exec("INSERT INTO seen_url VALUES ('https://example.org/old', '2026-12-13T00:00:00.000Z')");
  db.close();

  const store = openNewsStore(path, at);
  expect(store.insert(item("https://example.org/old")).inserted).toBe(true);
  store.close();
});

it("gives the items of one source seen since a time, so delivery sees each once", () => {
  const store = openNewsStore(path, at);
  store.insert(item("https://example.org/a", "2026-12-13T10:00:00.000Z"));
  store.insert({ ...item("https://example.org/b", "2026-12-13T11:00:00.000Z"), source: "Yle News" });
  expect(store.unseenBy("Hacker News", new Date("2026-12-13T10:00:00Z")).map(({ url }) => url)).toEqual([
    "https://example.org/a",
  ]);
  expect(store.unseenBy("Yle News", new Date("2026-12-13T10:00:01Z")).map(({ url }) => url)).toEqual([
    "https://example.org/b",
  ]);
  store.close();
});

it("keeps a feed once, and a newer name replaces the old one", () => {
  const store = openNewsStore(path, at);
  store.upsertFeed({ url: "https://example.org/rss", name: "Example", parser: "rss", kind: "news" });
  store.upsertFeed({ url: "https://example.org/rss", name: "Example World", parser: "rss", kind: "news" });
  store.upsertFeed({ url: "https://example.org/kev", name: "CISA KEV", parser: "kev", kind: "vuln" });
  expect(store.feeds()).toEqual([
    { url: "https://example.org/rss", name: "Example World", parser: "rss", kind: "news" },
    { url: "https://example.org/kev", name: "CISA KEV", parser: "kev", kind: "vuln" },
  ]);
  store.close();
});

it("forgets a feed that stopped being read, which is how a removed or renamed one leaves", () => {
  const store = openNewsStore(path, new Date("2026-11-01T00:00:00Z"));
  store.upsertFeed({ url: "https://example.org/gone", name: "Gone", parser: "rss", kind: "news" });
  store.recordPoll("Gone", {}, new Date("2026-11-01T00:00:00Z"));
  store.insert({ ...item("https://example.org/gone/1"), source: "Gone" });
  store.upsertFeed({ url: "https://example.org/kept", name: "Kept", parser: "rss", kind: "news" });
  store.recordPoll("Kept", {}, at);

  expect(store.feedHealth().map(({ name }) => name)).toEqual(["Gone", "Kept"]);
  store.forgetGoneFeeds(at);
  expect(store.feedHealth().map(({ name }) => name)).toEqual(["Kept"]);
  // What it gave stays.
  expect(urls(store)).toEqual(["https://example.org/gone/1"]);
  store.close();
});

it("remembers the newest date a feed listed, also in a store from before it did", () => {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE feed (url TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, parser TEXT NOT NULL,
    last_polled_at TEXT, last_ok_at TEXT, last_error TEXT);
    INSERT INTO feed VALUES ('https://example.org/rss', 'Example', 'news', 'rss', NULL, NULL, NULL)`);
  db.close();
  const store = openNewsStore(path, at);
  const newest = () => store.feedHealth()[0]?.newestAt;

  expect(newest()).toBeNull();
  store.recordPoll("Example", { newestAt: "2026-12-12T00:00:00.000Z" }, at);
  // Neither an empty answer, a failure nor an older date takes it back.
  store.recordPoll("Example", {}, at);
  store.recordPoll("Example", { error: new Error("503") }, at);
  store.recordPoll("Example", { newestAt: "2026-12-01T00:00:00.000Z" }, at);
  expect(newest()).toBe("2026-12-12T00:00:00.000Z");
  store.close();
});

it("starts empty from a file that does not exist yet", () => {
  const store = openNewsStore(join(dir, "missing", "news.sqlite"), at);
  expect(store.listRecent(new Date(0))).toEqual([]);
  store.close();
});

it("opens once for a reader that is asked again, and again after it stops working", async () => {
  openNewsStore(path, at).close();
  const reader = openNewsReaderWhenReady(path);
  const first = reader();
  expect(reader()).toBe(first);

  // A connection that cannot answer any more is dropped rather than kept as a store that always reads empty.
  first?.close();
  const second = reader();
  expect(second).not.toBe(first);
  expect(second?.listRecent(new Date(0))).toEqual([]);
  second?.close();
});

it("reads nothing, rather than failing, until the poller has written its store", () => {
  expect(openNewsReader(path)).toBeUndefined();
  expect(openNewsReaderWhenReady(path)()).toBeUndefined();
});
