import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { NewsFilter } from "./filter.ts";
import type { NewsJudge } from "./judge.ts";
import { pool } from "./pool.ts";
import { isQuietAt, quietEndsAt } from "./quiet.ts";
import type { NewsBatch, NewsItem, NewsStore } from "./store.ts";

/** How relevant an item must be to be sent. Every item's relevance is logged, so this can be tuned on real ones. */
export const MIN_RELEVANCE = 0.7;

/**
 * How relevant an item must be to go out in the owner's night. A stand-in for urgency: the filter's score, not a
 * judgement of whether it cannot wait, so something that is a big story but not sudden goes out too.
 */
export const NIGHT_RELEVANCE = 0.95;

/** Items judged after one read. A busy day's arXiv is more than this; the rest waits for the next read. */
const MAX_JUDGED = 500;

/** Items judged at the same time. */
const CONCURRENCY = 8;

/** After this many failures in a row the model is down rather than one item odd, so the rest waits for the next read. */
const MAX_FAILURES = 5;

/** Events in any hour. Each one is a paid run that resends his conversation, so a burst of news must not be one of runs. */
const MAX_EVENTS_PER_HOUR = 3;

const HOUR_MS = 60 * 60_000;

/** Items in one event. */
const MAX_ITEMS = 20;

/** What one event is made from. The share of a source is limited, so one that floods does not push the others out. */
const CANDIDATES = { minRelevance: MIN_RELEVANCE, perSource: 5 };

/** How likely an item must be the same story as one sent before to be left out. TypeSafe's own example uses this too. */
const MIN_SAME_STORY = 0.7;

/** What an item is compared with: the latest titles sent in this time. Each one is paid for with every item. */
const REMEMBERED_MS = 2 * 86_400_000;
const MAX_REMEMBERED = 100;

const MAX_SUMMARY_CHARS = 500;

type NewsDeliveryOptions = {
  readonly store: NewsStore;
  readonly filter: Pick<NewsFilter, "read" | "isOn">;
  readonly judge: NewsJudge;
  readonly publisher: EventPublisher;
  readonly now?: () => Date;
};

/**
 * Judges what is new in the store by the filter, and sends what passes to the agent, each story once, as one event, a
 * few an hour at most. Call it after every read: what could not be judged or sent is tried again then, for as long as it is news. While the filter is off,
 * nothing is judged or sent, and what came in meanwhile is skipped, so turning it on does not bring all of it at once.
 *
 * In the owner's night it judges as usual and sends only what is at the top of the scale, `NIGHT_RELEVANCE`: the
 * filter's score stands in for urgency, it is not a judgement of it. The poller runs every ten minutes, so the first
 * read after the window sends the rest, one event at a time under the hourly limit. Nothing waits that would not wait
 * in the day: an item that passed is unsent until it goes, and one that is no longer news by the morning goes the way
 * of every other old item.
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
    // At night only what is at the top of the scale goes out; the hour's limit holds there too, so a night of floods is
    // not a run of his for each item. The batch that failed before goes first, whatever it holds.
    const night = isQuietAt(now());
    if (night) log.info("news.quiet", { until: quietEndsAt(now())?.toISOString(), minRelevance: NIGHT_RELEVANCE });
    if (store.sentSince(new Date(now().getTime() - HOUR_MS)) >= MAX_EVENTS_PER_HOUR) return;
    // What a failed send left over is sent before anything new, so the night and the morning start with what waited longest.
    let batch = store.unsentBatch();
    if (!batch) {
      const minRelevance = night ? NIGHT_RELEVANCE : MIN_RELEVANCE;
      const items = await pickNew(store, filter, judge, now(), { ...CANDIDATES, minRelevance }, signal);
      if (signal.aborted) return;
      if (!(await filter.isOn())) return skip();
      if (items.length === 0) return;
      batch = store.addBatch(items);
    }
    try {
      await publisher.publish(toEvent(batch, now()));
    } catch (error) {
      // A warning, not an error: the agent is down or restarting, and the batch is kept.
      log.warn("news.delivery_failed", { batch: batch.id, items: batch.items.length, error });
      return;
    }
    store.markSent(batch.id, now());
    log.info("news.delivered", { batch: batch.id, items: batch.items.length, ...(night ? { night } : {}) });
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
      const { relevance: verdict, inputTokens, costUsd } = await judge.relevance(item, prompt, signal);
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

/**
 * The most relevant items that are not a story he already got, nor one of each other. One at a time, since each depends
 * on those picked before it. What could not be compared stays for the next read.
 */
const pickNew = async (
  store: NewsStore,
  filter: NewsDeliveryOptions["filter"],
  judge: NewsJudge,
  at: Date,
  candidates: typeof CANDIDATES,
  signal: AbortSignal,
): Promise<readonly NewsItem[]> => {
  const started = Date.now();
  const sent = store.sentTitles(new Date(at.getTime() - REMEMBERED_MS), MAX_REMEMBERED);
  const picked: NewsItem[] = [];
  const errors: unknown[] = [];
  let inARow = 0;
  const total = { compared: 0, duplicates: 0, inputTokens: 0, costUsd: 0 };
  for (const item of store.candidates(at, candidates)) {
    if (picked.length === MAX_ITEMS || inARow === MAX_FAILURES || signal.aborted || !(await filter.isOn())) break;
    const earlier = [...picked.map(({ title }) => title), ...sent];
    if (earlier.length === 0) {
      picked.push(item);
      continue;
    }
    try {
      const { match, inputTokens, costUsd } = await judge.sameStory(item, earlier, signal);
      inARow = 0;
      // Without an answer it counts as new: a story told twice is better than one never told.
      const duplicate = match !== undefined && match.probability >= MIN_SAME_STORY;
      if (duplicate) store.skip(item.url, at);
      else picked.push(item);
      total.compared += 1;
      total.duplicates += Number(duplicate);
      total.inputTokens += inputTokens;
      total.costUsd += costUsd;
      log.info("news.compared", {
        source: item.source,
        title: item.title,
        url: item.url,
        duplicate,
        closest: match?.title,
        probability: match?.probability,
      });
    } catch (error) {
      if (signal.aborted) break;
      errors.push(error);
      inARow += 1;
    }
  }
  if (errors.length > 0) {
    log.warn("news.filter_failed", { failures: errors.length, down: inARow === MAX_FAILURES, error: errors[0] });
  }
  if (total.compared + errors.length > 0) {
    log.info("news.deduplicated", { ...total, failed: errors.length, durationMs: Date.now() - started });
  }
  return picked;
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
