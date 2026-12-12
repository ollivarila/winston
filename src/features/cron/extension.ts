import { defineExtension, defineTool, type Extension, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { CronJob, CronJobs } from "./jobs.ts";

const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const describe = ({ name, schedule, task, next }: CronJob): string =>
  `${name} [${schedule}] next ${new Date(next).toLocaleString("sv-SE", { timeZoneName: "short" })}: ${task}`;

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

/** Lets the agent schedule work for itself. */
export const createCronExtension = (jobs: CronJobs): Extension =>
  defineExtension({
    name: "cron",
    tools: [
      defineTool({
        name: "cron_set",
        description: "Schedule a task for yourself, repeating or once. Replaces the job with the same name.",
        parameters: obj({
          name: str({ minLength: 1, maxLength: 100, description: "Short kebab-case name, e.g. morning-summary" }),
          schedule: str({
            description: `Five cron fields (minute hour day month weekday), e.g. "0 8 * * 1-5", or for one run an ISO 8601 date and time, e.g. "2030-01-31T08:00". Time zone ${timeZone()}, unless the date has an offset or Z.`,
          }),
          task: str({
            minLength: 1,
            description: "What to do when due. Self-contained: this conversation may be compacted by then.",
          }),
        }),
        // Running it again sets the same job.
        replay: "safe",
        execute: async (job) => text(`Set ${describe(await jobs.set(job, new Date()))}`),
      }),
      defineTool({
        name: "cron_list",
        description: "List your scheduled jobs.",
        parameters: obj({}),
        replay: "safe",
        execute: async () => text(jobs.list().map(describe).join("\n") || "No jobs"),
      }),
      defineTool({
        name: "cron_remove",
        description: "Remove a scheduled job.",
        parameters: obj({ name: str() }),
        replay: "safe",
        execute: async ({ name }) => text((await jobs.remove(name)) ? `Removed ${name}` : `No job named ${name}`),
      }),
    ],
    sections: [
      section(
        "cron",
        () =>
          `cron.due events are jobs you scheduled with cron_set, for reminders and recurring work. Do data.task. After downtime a job runs once, late: if time is well past data.due, judge whether it still matters. Event times are UTC; people mean ${timeZone()}. Only schedule what was asked for: every run costs.`,
      ),
    ],
  });
