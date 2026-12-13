import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { newsStorePath, openNewsStore } from "./store.ts";

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "winston-news-"));
  path = newsStorePath(dir);
});
afterEach(() => rm(dir, { recursive: true }));

const item = (url: string, seenAt = "2026-12-13T10:00:00.000Z") => ({
  url,
  source: "Hacker News",
  title: `Story ${url.slice(-1)}`,
  summary: null,
  publishedAt: "2026-12-13T09:00:00.000Z",
  seenAt,
});

it("stores an item and reads it back with what it came with", async () => {
  const store = openNewsStore(path);
  expect(store.insert(item("https://example.org/1"))).toBe(true);
  store.close();

  const reopened = openNewsStore(path);
  expect(reopened.listRecent(new Date("2026-12-01T00:00:00Z"))).toEqual([item("https://example.org/1")]);
  reopened.close();
});

it("stores an item once, however often the feed lists it", () => {
  const store = openNewsStore(path);
  expect(store.insert(item("https://example.org/1"))).toBe(true);
  expect(store.insert(item("https://example.org/1"))).toBe(false);
  expect(store.listRecent(new Date("2026-12-01T00:00:00Z"))).toHaveLength(1);
  store.close();
});

it("drops items older than 30 days, on open and when asked", () => {
  const old = openNewsStore(path);
  old.insert(item("https://example.org/new", "2026-12-10T00:00:00.000Z"));
  old.close();

  const store = openNewsStore(path, new Date("2026-12-13T00:00:00Z"));
  expect(store.listRecent(new Date("2026-01-01T00:00:00Z")).map(({ url }) => url)).toEqual(["https://example.org/new"]);
  // Nothing is old at that time, so nothing goes.
  expect(store.prune(new Date("2026-12-13T00:00:00Z"))).toBe(0);
  // A month later the item is past the window, and pruning drops it.
  expect(store.prune(new Date("2027-01-09T12:00:00Z"))).toBe(1);
  expect(store.listRecent(new Date("2026-01-01T00:00:00Z"))).toEqual([]);
  store.close();
});

it("gives the items of one source seen since a time, so delivery sees each once", () => {
  const store = openNewsStore(path);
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
  const store = openNewsStore(path);
  store.upsertFeed({ url: "https://example.org/rss", name: "Example", parser: "rss", kind: "news" });
  store.upsertFeed({ url: "https://example.org/rss", name: "Example World", parser: "rss", kind: "news" });
  store.upsertFeed({ url: "https://example.org/kev", name: "CISA KEV", parser: "kev", kind: "vuln" });
  expect(store.feeds()).toEqual([
    { url: "https://example.org/rss", name: "Example World", parser: "rss", kind: "news" },
    { url: "https://example.org/kev", name: "CISA KEV", parser: "kev", kind: "vuln" },
  ]);
  store.close();
});

it("starts empty from a file that does not exist yet", () => {
  const store = openNewsStore(join(dir, "missing", "news.sqlite"));
  expect(store.listRecent(new Date("2026-01-01T00:00:00Z"))).toEqual([]);
  store.close();
});
