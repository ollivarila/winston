import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { compile, obj } from "@earendil-works/pi-schema";
import type { NewsReader } from "./store.ts";

/** How long a feed may go without an answer before it is reported as stale: a day, as in the poll summary. */
const STALE_MS = 86_400_000;

/**
 * `news_status`: whether ingestion is healthy, in the words the owner would use. A feature that stores and publishes
 * nothing is silent by nature, so it needs one place to ask: which feeds answered lately, which failed, and how much
 * is stored.
 *
 * The reader belongs to the poller in another process. It is undefined until that process has run once, and reading a
 * store that is no longer there fails: both are answered as a state to report, never as an error, since the question
 * is whether ingestion works and "never started" is an answer.
 */
export const createNewsExtension = (
  reader: () => NewsReader | undefined,
  now: () => Date = () => new Date(),
): Extension =>
  defineExtension({
    name: "news",
    tools: [
      defineTool({
        name: "news_status",
        description:
          "Shows how the news feeds are doing: each feed, when it last answered, its last error and how many items it has given, plus the feeds that are stale or failing. Use it when asked whether news ingestion works.",
        parameters: compile(obj({})),
        replay: "safe",
        execute: async () => ({ output: [{ type: "text" as const, text: newsReport(reader(), now()) }] }),
      }),
    ],
  });

/** What `news_status` answers: a line of totals, then one line per feed, since that is what the answer is read for. */
export const newsReport = (reader: NewsReader | undefined, at: Date): string => {
  if (!reader) return "News ingestion has not started: no news store yet. The poller writes it on its first run.";
  try {
    return report(reader, at);
  } catch (error) {
    // A store that cannot be read is a poller that is broken, which is what the question was about.
    return `News ingestion cannot be read: ${error instanceof Error ? error.message : String(error)}`;
  }
};

const report = (store: NewsReader, at: Date): string => {
  const health = store.feedHealth();
  const problems = health.filter((feed) => feed.lastError !== null || stale(feed, at));
  const lines = health.map((feed) => {
    const state = feed.lastError !== null ? `FAILED ${feed.lastError}` : stale(feed, at) ? "STALE" : "ok";
    return `${feed.name} [${feed.kind}] ${state}: last ok ${feed.lastOkAt ?? "never"}, polled ${feed.lastPolledAt ?? "never"}, ${feed.itemsTotal} items`;
  });
  const total = health.reduce((sum, feed) => sum + feed.itemsTotal, 0);
  const recent = store.listRecent(new Date(at.getTime() - STALE_MS)).length;
  return [
    `feeds: ${health.length}, failing: ${health.filter((feed) => feed.lastError !== null).length}, stale: ${health.filter((feed) => stale(feed, at)).length}`,
    `items stored: ${total}, seen in the last day: ${recent}`,
    problems.length === 0 ? "all feeds answered in the last day" : `${problems.length} need a look`,
    ...lines,
  ].join("\n");
};

/** Never answered, or not for `STALE_MS`. */
const stale = (feed: { lastOkAt: string | null; lastPolledAt: string | null }, at: Date): boolean =>
  at.getTime() - (Date.parse(feed.lastOkAt ?? feed.lastPolledAt ?? "") || 0) > STALE_MS;
