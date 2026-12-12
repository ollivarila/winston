import { setTimeout as sleep } from "node:timers/promises";
import type { EventPublisher } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { CronJobs } from "./jobs.ts";

/**
 * Publishes a `cron.due` event for every job that is due. A job that missed several runs gets one event. The event id
 * has the time the run was due, so a run published again after a crash is recognized as a duplicate.
 */
export const publishDueJobs = async (jobs: CronJobs, publisher: EventPublisher, now: Date): Promise<void> => {
  for (const job of jobs.list().filter(({ next }) => new Date(next) <= now)) {
    await publisher.publish({
      id: `${job.name}@${job.next}`,
      source: "cron",
      type: "cron.due",
      time: now.toISOString(),
      data: { name: job.name, schedule: job.schedule, due: job.next, task: job.task },
    });
    await jobs.advance(job, now);
  }
};

/** Publishes due jobs until disposed. A failed run stays due and is tried again. */
export const startCronScheduler = (
  jobs: CronJobs,
  publisher: EventPublisher,
  { checkMs = 1000, retryMs = 10_000 } = {},
): AsyncDisposable => {
  const stopped = new AbortController();
  const run = async (): Promise<void> => {
    while (!stopped.signal.aborted) {
      let waitMs = checkMs;
      try {
        await publishDueJobs(jobs, publisher, new Date());
      } catch (error) {
        log.error("cron.publish_failed", { error });
        waitMs = retryMs;
      }
      // Rejects only when stopped.
      await sleep(waitMs, undefined, { signal: stopped.signal }).catch(() => {});
    }
  };
  const running = run();

  return {
    [Symbol.asyncDispose]: async () => {
      stopped.abort();
      await running;
    },
  };
};
