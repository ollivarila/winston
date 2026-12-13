import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { NewsFilter } from "./filter.ts";
import type { NewsJudge } from "./judge.ts";
import { pool } from "./pool.ts";
import type { NewsBatch, NewsStore } from "./store.ts";

/** How relevant an item must be to be sent. Every item's relevance is logged, so this can be tuned on real ones. */
export const MIN_RELEVANCE = 0.7;

/** Items judged after one read. A busy day's arXiv is more than this; the rest waits for the next read. */
const MAX_JUDGED = 500;

/** Items judged at the same time. */
const CONCURRENCY = 8;

/** After this many failures in a row the model is down rather than one item odd, so the rest waits for the next read. */
const MAX_FAILURES = 5;

/** Events in any hour. Each one is a paid run that resends his conversation, so a burst of news must not be one of runs. */
const MAX_EVENTS_PER_HOUR = 3;

const HOUR_MS = 60 * 60_000;

/** What one event holds. The share of a source is limited, so one that floods does not push the others out. */
const BATCH = { minRelevance: MIN_RELEVANCE, limit: 20, perSource: 5 };

const MAX_SUMMARY_CHARS = 500;

type NewsDeliveryOptions = {
  readonly store: NewsStore;
  readonly filter: Pick<NewsFilter, "read" | "isOn">;
  readonly judge: NewsJudge;
  readonly publisher: EventPublisher;
  readonly now?: () => Date;
};

/**
 * Judges what is new in the store by the filter, and sends what passes to the agent, as one event, a few an hour at most. Call it after every
 * read: what could not be judged or sent is tried again then, for as long as it is news. While the filter is off,
 * nothing is judged or sent, and what came in meanwhile is skipped, so turning it on does not bring all of it at once.
 */
export const createNewsDelivery =
  ({ store, filter, judge, publisher, now = () => new Date() }: NewsDeliveryOptions) =>
  async (signal: AbortSignal): Promise<void> => {
    const skip = () => log.info("news.skipped", { items: store.skipUnsent(now(), MIN_RELEVANCE) });
    if (!(await filter.isOn())) return skip();
    await judgeNew(store, filter, judge, now(), signal);
    if (signal.aborted) return;
    // It may have been turned off while judging.
    if (!(await filter.isOn())) return skip();
    if (store.sentSince(new Date(now().getTime() - HOUR_MS)) >= MAX_EVENTS_PER_HOUR) return;
    const batch = store.nextBatch(now(), BATCH);
    if (!batch) return;
    try {
      await publisher.publish(toEvent(batch, now()));
    } catch (error) {
      // A warning, not an error: the agent is down or restarting, and the batch is kept.
      log.warn("news.delivery_failed", { batch: batch.id, items: batch.items.length, error });
      return;
    }
    store.markSent(batch.id, now());
    log.info("news.delivered", { batch: batch.id, items: batch.items.length });
  };

/** Logs a line per item and one for all of them, for metrics and for tuning the filter. */
const judgeNew = async (
  store: NewsStore,
  filter: NewsDeliveryOptions["filter"],
  judge: NewsJudge,
  at: Date,
  signal: AbortSignal,
): Promise<void> => {
  const started = Date.now();
  const prompt = await filter.read();
  const errors: unknown[] = [];
  let inARow = 0;
  let down = false;
  const total = { judged: 0, passed: 0, inputTokens: 0, costUsd: 0 };
  const waiting = store.unjudged(at, MAX_JUDGED);
  await pool(waiting, CONCURRENCY, async (item) => {
    if (signal.aborted || down) return;
    // Asked for each item: turned off means no more cost, not after the hundreds that may be left.
    if (!(await filter.isOn())) return;
    try {
      const { relevance: verdict, inputTokens, costUsd } = await judge(item, prompt, signal);
      // It will not judge this one however often it is asked.
      const refused = verdict === undefined;
      const relevance = verdict ?? 0;
      store.setRelevance(item.url, relevance);
      inARow = 0;
      const passed = relevance >= MIN_RELEVANCE;
      total.judged += 1;
      total.passed += Number(passed);
      total.inputTokens += inputTokens;
      total.costUsd += costUsd;
      log.info("news.judged", { source: item.source, title: item.title, url: item.url, relevance, passed, refused });
    } catch (error) {
      if (signal.aborted) return;
      errors.push(error);
      store.recordFailure(item.url);
      inARow += 1;
      down ||= inARow >= MAX_FAILURES;
    }
  });
  if (errors.length > 0) log.warn("news.filter_failed", { failures: errors.length, down, error: errors[0] });
  log.info("news.filter", {
    ...total,
    failed: errors.length,
    // Left for the next read, the failed ones included.
    waiting: waiting.length - total.judged,
    durationMs: Date.now() - started,
  });
};

const toEvent = ({ id, items }: NewsBatch, at: Date): WinstonEvent => ({
  id,
  source: "news",
  type: "news.items",
  time: at.toISOString(),
  data: {
    items: items.map(({ url, source, title, summary, publishedAt, exploitedAt, relevance }) => ({
      title,
      url,
      source,
      summary: summary?.slice(0, MAX_SUMMARY_CHARS) ?? null,
      publishedAt,
      ...(exploitedAt ? { exploitedAt } : {}),
      relevance: relevance ?? null,
    })),
  },
});
