import { expect, it } from "vitest";
import { newsReport } from "./extension.ts";
import { openNewsStore } from "./store.ts";

const at = new Date("2026-12-13T10:00:00Z");

it("says when every feed is fine, with what each has given", async () => {
  const store = openNewsStore(":memory:");
  store.upsertFeed({ url: "https://example.org/rss", name: "Example", parser: "rss", kind: "news" });
  store.recordPoll("Example", {}, at);
  store.insert({
    url: "https://example.org/1",
    source: "Example",
    title: "Story",
    summary: null,
    publishedAt: null,
    seenAt: at.toISOString(),
  });

  const report = newsReport(store, at);
  store.close();

  expect(report).toContain("feeds: 1, failing: 0, stale: 0");
  expect(report).toContain("all feeds answered in the last day");
  expect(report).toContain("Example [news] ok");
  expect(report).toContain("1 items");
});

it("names what failed and what has gone quiet", async () => {
  const store = openNewsStore(":memory:");
  store.upsertFeed({ url: "https://example.org/broken", name: "Broken", parser: "rss", kind: "news" });
  store.recordPoll("Broken", { error: new Error("503 from https://example.org/broken") }, at);
  store.upsertFeed({ url: "https://example.org/quiet", name: "Quiet", parser: "rss", kind: "paper" });
  store.recordPoll("Quiet", {}, new Date(at.getTime() - 2 * 86_400_000));

  const report = newsReport(store, at);
  store.close();

  expect(report).toContain("failing: 1, stale: 1");
  expect(report).toContain("Broken [news] FAILED 503");
  expect(report).toContain("Quiet [paper] STALE");
});
