import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

it("drops items older than 30 days by publication, on open and when asked", () => {
  // Opened with the clock where the old item is still inside the window, so opening does not drop it first.
  const store = openNewsStore(path, new Date("2026-10-15T00:00:00Z"));
  store.insert(item("https://example.org/new", "2026-12-10T00:00:00.000Z", "2026-12-10T00:00:00.000Z"));
  store.insert(item("https://example.org/old", "2026-10-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"));
  // Nothing is past the window at that time.
  expect(store.prune(new Date("2026-10-15T00:00:00Z"))).toBe(0);
  // Two months later both are, each past the window by publication.
  expect(store.prune(new Date("2027-02-09T12:00:00Z"))).toBe(2);
  expect(urls(store)).toEqual([]);
  store.close();
});

it("drops only what is past the window, not everything older than the newest item", () => {
  const store = openNewsStore(path, new Date("2026-10-15T00:00:00Z"));
  store.insert(item("https://example.org/new", "2026-12-10T00:00:00.000Z", "2026-12-10T00:00:00.000Z"));
  store.insert(item("https://example.org/old", "2026-10-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"));

  // Just past thirty days from the old one, the new one is well inside the window.
  expect(store.prune(new Date("2026-11-05T00:00:00Z"))).toBe(1);
  expect(urls(store)).toEqual(["https://example.org/new"]);
  store.close();
});

it("does not drop an item seen long ago that a feed has only now published", () => {
  const store = openNewsStore(path, at);
  // Stored first seen in October, but dated now: an old page a feed only just started listing.
  store.insert(item("https://example.org/backfill", "2026-10-01T00:00:00.000Z", "2026-12-12T00:00:00.000Z"));

  expect(store.prune(new Date("2027-01-09T12:00:00Z"))).toBe(0);
  expect(urls(store)).toEqual(["https://example.org/backfill"]);
  store.close();
});

it("an item it drops cannot come back as new when the feed still lists it", () => {
  const store = openNewsStore(path, at);
  store.insert(item("https://example.org/old", "2026-10-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"));
  expect(store.prune(new Date("2027-01-09T12:00:00Z"))).toBe(1);

  // A feed that lists a year of stories would offer it again on the next poll; it is not news a second time.
  expect(store.insert(item("https://example.org/old", "2027-01-09T12:00:00.000Z")).inserted).toBe(false);
  expect(urls(store)).toEqual([]);
  store.close();
});

it("forgets a dropped address eventually, so the table does not grow for ever", () => {
  const store = openNewsStore(path, at);
  store.insert(item("https://example.org/old", "2026-10-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"));
  expect(store.prune(new Date("2027-01-09T12:00:00Z"))).toBe(1);
  // Well past the window the address is remembered for.
  store.prune(new Date("2028-01-09T12:00:00Z"));

  expect(store.insert(item("https://example.org/old", "2028-01-09T12:00:00.000Z")).inserted).toBe(true);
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
  store.upsertFeed({ url: "https://example.org/kept", name: "Kept", parser: "rss", kind: "news" });
  store.recordPoll("Kept", {}, at);

  expect(store.feedHealth().map(({ name }) => name)).toEqual(["Gone", "Kept"]);
  store.prune(at);
  expect(store.feedHealth().map(({ name }) => name)).toEqual(["Kept"]);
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
