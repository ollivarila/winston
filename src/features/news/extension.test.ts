import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createNewsExtension } from "./extension.ts";
import { newsStorePath, openNewsReader, openNewsStore } from "./store.ts";

const at = new Date("2026-12-13T10:00:00Z");

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "winston-news-"));
  path = newsStorePath(dir);
});
afterEach(() => rm(dir, { recursive: true }));

/** The answer `news_status` gives, through the tool the agent gets, as the model would call it. */
const ask = async (reader: () => ReturnType<typeof openNewsReader>): Promise<string> => {
  const [tool] = createNewsExtension(reader, () => at).tools ?? [];
  const { output } = (await tool?.execute({}, {} as never, {} as never)) ?? {};
  return String((output?.[0] as { text: string } | undefined)?.text);
};

it("answers through the tool about what the poller stored in its own process", async () => {
  const poller = openNewsStore(path, at);
  poller.upsertFeed({ url: "https://example.org/rss", name: "Example", parser: "rss", kind: "news" });
  poller.recordPoll("Example", {}, at);
  poller.insert({
    url: "https://example.org/1",
    source: "Example",
    title: "Story",
    summary: null,
    publishedAt: null,
    seenAt: at.toISOString(),
  });
  poller.close();

  const answer = await ask(() => openNewsReader(path));

  expect(answer).toContain("feeds: 1, failing: 0, stale: 0");
  expect(answer).toContain("Example [news] ok");
  expect(answer).toContain("1 items");
});

it("names what failed and what has gone quiet", async () => {
  const poller = openNewsStore(path, at);
  poller.upsertFeed({ url: "https://example.org/broken", name: "Broken", parser: "rss", kind: "news" });
  poller.recordPoll("Broken", { error: new Error("503 from https://example.org/broken") }, at);
  poller.upsertFeed({ url: "https://example.org/quiet", name: "Quiet", parser: "rss", kind: "paper" });
  poller.recordPoll("Quiet", {}, new Date(at.getTime() - 2 * 86_400_000));
  poller.upsertFeed({ url: "https://example.org/moved", name: "Moved", parser: "rss", kind: "news" });
  poller.recordPoll("Moved", { newestAt: "2025-01-27T00:00:00.000Z" }, at);
  poller.close();

  const answer = await ask(() => openNewsReader(path));

  expect(answer).toContain("failing: 1, stale: 1");
  expect(answer).toContain("Broken [news] FAILED 503");
  expect(answer).toContain("Quiet [paper] STALE");
  expect(answer).toContain("Moved [news] QUIET");
});

it("says ingestion has not started while the poller has not written its store", async () => {
  expect(openNewsReader(path)).toBeUndefined();
  expect(await ask(() => openNewsReader(path))).toContain("has not started");
});

it("cannot write through the reader, so the agent cannot change the poller's store", async () => {
  openNewsStore(path, at).close();
  using reader = openNewsReader(path) as NonNullable<ReturnType<typeof openNewsReader>>;

  expect(() => reader.listRecent(new Date(0))).not.toThrow();
  expect("insert" in reader).toBe(false);
  expect("forgetGoneFeeds" in reader).toBe(false);
});

it("reads while the poller has the same file open for writing", () => {
  // Two opens of one file, as the two processes have it: the writer keeps working and the reader sees what it committed.
  const poller = openNewsStore(path, at);
  const reader = openNewsReader(path) as NonNullable<ReturnType<typeof openNewsReader>>;
  poller.insert({
    url: "https://example.org/1",
    source: "Example",
    title: "Story",
    summary: null,
    publishedAt: null,
    seenAt: at.toISOString(),
  });

  expect(reader.listRecent(new Date(0)).map(({ url }) => url)).toEqual(["https://example.org/1"]);
  expect(
    poller.insert({
      url: "https://example.org/2",
      source: "Example",
      title: "Second",
      summary: null,
      publishedAt: null,
      seenAt: at.toISOString(),
    }),
  ).toEqual({ inserted: true, changed: false });
  reader.close();
  poller.close();
});

it("never throws at the model when the store went away under it", async () => {
  openNewsStore(path, at).close();
  // A closed handle is a store that cannot be read any more, which is what a broken poller looks like.
  const gone = openNewsReader(path);
  gone?.close();

  const answer = await ask(() => gone);

  expect(answer).toContain("cannot be read");
});
