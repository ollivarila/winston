import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { eventSocketPath, openEventBus } from "./bus.ts";
import { createEventPublisher } from "./publisher.ts";

const event: WinstonEvent = { id: "1", source: "test", type: "ping", time: "2026-12-12T00:00:00Z", data: { n: "ä" } };

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "winston-"));
  path = eventSocketPath(dir);
});
afterEach(() => rm(dir, { recursive: true }));

const openRecordingBus = async () => {
  const bus = await openEventBus(path);
  const received: WinstonEvent[] = [];
  bus.subscribe(async (e) => void received.push(e));
  return { received, [Symbol.asyncDispose]: () => bus[Symbol.asyncDispose]() };
};

const postRaw = (body: string): Promise<number | undefined> =>
  new Promise((resolve, reject) => {
    const req = request({ socketPath: path, path: "/events", method: "POST", agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end(body);
  });

it("delivers a published event to its subscribers", async () => {
  await using bus = await openRecordingBus();
  await createEventPublisher(path).publish(event);
  expect(bus.received).toEqual([event]);
});

it("rejects an event nobody receives", async () => {
  await using _bus = await openEventBus(path);
  await expect(createEventPublisher(path).publish(event)).rejects.toThrow("503");
});

it("lets every subscriber finish before reporting a failure", async () => {
  await using bus = await openEventBus(path);
  const received: string[] = [];
  bus.subscribe(async () => {
    throw new Error("broken");
  });
  bus.subscribe(async ({ id }) => {
    await new Promise((done) => setTimeout(done, 5));
    received.push(id);
  });
  await expect(createEventPublisher(path).publish(event)).rejects.toThrow("503");
  expect(received).toEqual(["1"]);
});

it("drops events it will never accept, so publishers move on", async () => {
  await using bus = await openRecordingBus();
  const publisher = createEventPublisher(path);
  await publisher.publish({ ...event, id: "" });
  await publisher.publish({ ...event, data: "x".repeat(20 * 1024 * 1024) });
  await publisher.publish(event);
  expect(bus.received).toEqual([event]);
});

it("is waited for while it is still starting", async () => {
  const published = createEventPublisher(path).publish(event);
  await new Promise((done) => setTimeout(done, 50));
  await using bus = await openRecordingBus();
  await published;
  expect(bus.received).toEqual([event]);
});

it("is given up on when it never opens", async () => {
  await expect(createEventPublisher(path, { waitMs: 10 }).publish(event)).rejects.toThrow("ENOENT");
});

it("refuses bodies that are not an event", async () => {
  await using bus = await openRecordingBus();
  expect(await postRaw("not json")).toBe(400);
  expect(await postRaw(JSON.stringify({ ...event, id: undefined }))).toBe(400);
  expect(await postRaw(JSON.stringify({ ...event, data: "x".repeat(1024 * 1024) }))).toBe(413);
  expect(bus.received).toEqual([]);
});

it("replaces a leftover socket file and lets only its user in", async () => {
  await writeFile(path, "");
  await using _bus = await openEventBus(path);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});
