import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Cron } from "croner";

const ONCE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** Read once: the process's time zone, so schedules are interpreted in it rather than in croner's default. */
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export type CronJob = {
  /** Identifies the job; setting another one with the same name replaces it. */
  readonly name: string;
  /** Five cron fields, or an ISO 8601 date and time for a job that runs once. */
  readonly schedule: string;
  /** What to do, in the words the agent gets back when the job is due. */
  readonly task: string;
  /** ISO 8601 time of the next run. Stored, so a run missed during downtime is still due afterwards. */
  readonly next: string;
};

export type CronJobs = {
  list(): readonly CronJob[];
  /** Adds or replaces a job. Throws if the schedule is invalid or never due again. */
  set(job: Omit<CronJob, "next">, now: Date): Promise<CronJob>;
  /** False if there is no such job. */
  remove(name: string): Promise<boolean>;
  /** Moves a job that ran to its next run after `now`, or removes it if there is none. */
  advance(job: CronJob, now: Date): Promise<void>;
};

/** The first run after `after`, in the process's time zone; undefined if there is none. Throws on an invalid schedule. */
export const nextRun = (schedule: string, after: Date): Date | undefined => {
  if (!ONCE.test(schedule)) return new Cron(pattern(schedule), { timezone }).nextRun(after) ?? undefined;
  const at = new Date(schedule);
  if (Number.isNaN(at.getTime())) throw new Error(`Invalid date: ${schedule}`);
  return at > after ? at : undefined;
};

export const cronJobsPath = (dataDir: string): string => join(dataDir, "cron.json");

/** Opens the job list kept in the file at `path`. */
export const openCronJobs = async (path: string): Promise<CronJobs> => {
  const saved = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "[]";
    throw error;
  });
  let jobs = JSON.parse(saved) as readonly CronJob[];
  await mkdir(dirname(path), { recursive: true });

  let writing: Promise<void> = Promise.resolve();
  /** Changes are applied one at a time, and only count once they are on disk. */
  const update = (change: (current: readonly CronJob[]) => readonly CronJob[]): Promise<void> => {
    const write = writing.then(async () => {
      const changed = change(jobs);
      // Renamed into place, so a crash never leaves a half-written file.
      await writeFile(`${path}.tmp`, JSON.stringify(changed, null, 2));
      await rename(`${path}.tmp`, path);
      jobs = changed;
    });
    writing = write.catch(() => {});
    return write;
  };

  return {
    list: () => jobs,
    set: async ({ name, schedule, task }, now) => {
      const next = nextRun(schedule, now);
      if (!next) throw new Error(`Schedule is never due after ${now.toISOString()}: ${schedule}`);
      const job: CronJob = { name, schedule, task, next: next.toISOString() };
      await update((current) => [...current.filter((other) => other.name !== name), job]);
      return job;
    },
    remove: async (name) => {
      let found = false;
      await update((current) => {
        found = current.some((job) => job.name === name);
        return current.filter((job) => job.name !== name);
      });
      return found;
    },
    advance: (ran, now) =>
      // By identity: a job replaced or removed while it ran is left as it is now.
      update((current) =>
        current.flatMap((job) => {
          if (job !== ran) return [job];
          const next = nextRun(job.schedule, now);
          return next ? [{ ...job, next: next.toISOString() }] : [];
        }),
      ),
  };
};

/**
 * Minute hour day-of-month month day-of-week, as croner reads it without a mode: its fifth field is the second
 * one. "5-part" would shift every field one place to the right instead, making the fifth field the day of the
 * month and losing the day of the week.
 */
const pattern = (schedule: string) => {
  const fields = schedule.trim().split(/\s+/);
  // Croner counts from the second field: six non-star fields are a six-part pattern, which they are not.
  return fields.length === 6 && fields.every((field) => field !== "*") ? `${schedule} *` : schedule;
};
