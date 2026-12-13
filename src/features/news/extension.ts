import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import { compile, obj } from "@earendil-works/pi-schema";
import { isQuiet, type NewsReader } from "./store.ts";

/** How long a feed may go without an answer before it is reported as stale: a day, as in the poll summary. */
const STALE_MS = 86_400_000;

/**
 * `news_status`: whether ingestion is healthy, in the words the owner would use. A feature that stores and publishes
 * nothing is silent by nature, so it needs one place to ask: which feeds answered lately, which failed, and how much
 * is stored.
 *
 * `read` opens a store, if there is one, and gives back something that closes it: the connection is held for the one
 * answer and closed after, so asking twice does not leave one open. Reading a store that is gone, or that cannot be
 * opened, is answered as a state, never thrown at the model, since the question is whether ingestion works and
 * "never started" is an answer.
 */
export const createNewsExtension = (
  read: () => NewsReader | undefined,
  now: () => Date = () => new Date(),
): Extension =>
  defineExtension({
    name: "news",
    tools: [
      defineTool({
        name: "news_status",
        description:
          "Shows how the news feeds are doing: each feed, when it last answered, its last error and how many items it has given, plus the feeds that are failing, stale (no answer for a day) or quiet (they answer, but list nothing from the last 30 days: they may have moved). Use it when asked whether news ingestion works.",
        parameters: compile(obj({})),
        replay: "safe",
        execute: async () => ({ output: [{ type: "text" as const, text: newsReport(read, now()) }] }),
      }),
    ],
  });

/**
 * What `news_status` answers: a line of totals, then one line per feed, since that is what the answer is read for. The
 * store is opened here and closed with the answer, and every way it can fail — missing, locked, half-written, gone
 * between opening and reading — is reported as text, so the tool never turns into an exception.
 */
export const newsReport = (open: () => NewsReader | undefined, at: Date): string => {
  try {
    using reader = open();
    if (!reader) return "News ingestion has not started: no news store yet. The poller writes it on its first run.";
    return report(reader, at);
  } catch (error) {
    // A store that cannot be read is a poller that is broken, which is what the question was about.
    return `News ingestion cannot be read: ${error instanceof Error ? error.message : String(error)}`;
  }
};

const report = (store: NewsReader, at: Date): string => {
  const health = store.feedHealth();
  const problems = health.filter((feed) => feed.lastError !== null || stale(feed, at) || isQuiet(feed, at));
  const lines = health.map((feed) => {
    const state =
      feed.lastError !== null
        ? `FAILED ${feed.lastError}`
        : stale(feed, at)
          ? "STALE"
          : isQuiet(feed, at)
            ? "QUIET"
            : "ok";
    return `${feed.name} [${feed.kind}] ${state}: last ok ${feed.lastOkAt ?? "never"}, polled ${feed.lastPolledAt ?? "never"}, newest item ${feed.newestAt ?? "unknown"}, ${feed.itemsTotal} items`;
  });
  const total = health.reduce((sum, feed) => sum + feed.itemsTotal, 0);
  const recent = store.listRecent(new Date(at.getTime() - STALE_MS)).length;
  return [
    `feeds: ${health.length}, failing: ${health.filter((feed) => feed.lastError !== null).length}, stale: ${health.filter((feed) => stale(feed, at)).length}, quiet: ${health.filter((feed) => isQuiet(feed, at)).length}`,
    `items stored: ${total}, seen in the last day: ${recent}`,
    problems.length === 0
      ? "all feeds answered in the last day and list recent items"
      : `${problems.length} need a look`,
    ...lines,
  ].join("\n");
};

/** Never answered, or not for `STALE_MS`. */
const stale = (feed: { lastOkAt: string | null; lastPolledAt: string | null }, at: Date): boolean =>
  at.getTime() - (Date.parse(feed.lastOkAt ?? feed.lastPolledAt ?? "") || 0) > STALE_MS;
