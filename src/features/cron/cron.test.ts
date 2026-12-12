import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { cronJobsPath, openCronJobs } from "./jobs.ts";
import { publishDueJobs } from "./scheduler.ts";

let dir: string;
let path: string;
let published: WinstonEvent[];
const publisher = { publish: async (event: WinstonEvent) => void published.push(event) };
const ids = () => published.map(({ id }) => id);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "winston-"));
  path = cronJobsPath(dir);
  published = [];
});
afterEach(() => rm(dir, { recursive: true }));

const at = (time: string) => new Date(`2030-01-01T${time}Z`);
const local = (day: number, hour: number) => new Date(2030, 0, day, hour);
const everyHalfHour = { name: "check", schedule: "*/30 * * * *", task: "Check it" };

it("publishes a repeating job once per run", async () => {
  const jobs = await openCronJobs(path);
  await jobs.set(everyHalfHour, at("10:00:00"));
  for (const time of ["10:29:59", "10:30:00", "10:30:01", "11:00:00"]) await publishDueJobs(jobs, publisher, at(time));
  expect(ids()).toEqual(["check@2030-01-01T10:30:00.000Z", "check@2030-01-01T11:00:00.000Z"]);
});

it("publishes one late event for runs missed while down", async () => {
  await (await openCronJobs(path)).set(everyHalfHour, at("10:00:00"));
  const reopened = await openCronJobs(path);
  await publishDueJobs(reopened, publisher, at("12:10:00"));
  await publishDueJobs(reopened, publisher, at("12:10:01"));
  expect(ids()).toEqual(["check@2030-01-01T10:30:00.000Z"]);
  expect(reopened.list()[0]?.next).toBe("2030-01-01T12:30:00.000Z");
});

it("removes a one-off job after its run", async () => {
  const jobs = await openCronJobs(path);
  await jobs.set({ ...everyHalfHour, schedule: "2030-01-01T10:05Z" }, at("10:00:00"));
  await publishDueJobs(jobs, publisher, at("10:05:00"));
  expect(ids()).toEqual(["check@2030-01-01T10:05:00.000Z"]);
  expect((await openCronJobs(path)).list()).toEqual([]);
});

it("keeps a run due, with the same id, when publishing fails", async () => {
  const jobs = await openCronJobs(path);
  await jobs.set(everyHalfHour, at("10:00:00"));
  const down = { publish: () => Promise.reject(new Error("down")) };
  await expect(publishDueJobs(jobs, down, at("10:30:00"))).rejects.toThrow("down");
  await publishDueJobs(jobs, publisher, at("10:31:00"));
  expect(ids()).toEqual(["check@2030-01-01T10:30:00.000Z"]);
});

it("keeps a change made while the job is being published", async () => {
  const jobs = await openCronJobs(path);
  await jobs.set(everyHalfHour, at("10:00:00"));
  const changing = { publish: async () => void (await jobs.set({ ...everyHalfHour, task: "New" }, at("10:30:00"))) };
  await publishDueJobs(jobs, changing, at("10:30:00"));
  expect(jobs.list()).toMatchObject([{ task: "New", next: "2030-01-01T11:00:00.000Z" }]);
});

it.each(["nonsense", "0 0 30 2 *", "2030-13-01T10:00", "2029-12-31T10:00"])(
  "rejects the schedule %s",
  async (schedule) => {
    const jobs = await openCronJobs(path);
    await expect(jobs.set({ ...everyHalfHour, schedule }, at("10:00:00"))).rejects.toThrow();
    expect(jobs.list()).toEqual([]);
  },
);

/** When a job set at `now` runs first. */
const firstRun = async (schedule: string, now: Date) => {
  const jobs = await openCronJobs(path);
  return new Date((await jobs.set({ ...everyHalfHour, schedule }, now)).next);
};

it("reads five fields as minute hour day-of-month month day-of-week", async () => {
  // 2030-01-01 is a Tuesday, so the next Monday is the 7th.
  expect(await firstRun("0 10 * * 1", local(1, 0))).toEqual(local(7, 10));
  expect(await firstRun("*/15 * * * *", new Date(2030, 0, 1, 9, 1))).toEqual(new Date(2030, 0, 1, 9, 15));
  expect(await firstRun("*/15 * * * *", new Date(2030, 0, 1, 9, 59, 59))).toEqual(new Date(2030, 0, 1, 10));
});

it("reads schedules without an offset in local time", async () => {
  const after = new Date(2030, 0, 1, 9);
  expect(await firstRun("0 8 * * *", after)).toEqual(new Date(2030, 0, 2, 8));
  expect(await firstRun("2030-01-02T08:00", after)).toEqual(new Date(2030, 0, 2, 8));
});
