import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { InMemoryBus } from "./bus.ts";
import { createSocketPublisher, eventSocketPath, startEventSocket } from "./socket.ts";

const event: WinstonEvent = { id: "1", source: "test", type: "ping", time: "2026-12-12T00:00:00Z", data: { n: "ä" } };

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "winston-"));
  path = eventSocketPath(dir);
});
afterEach(() => rm(dir, { recursive: true }));

const recordingBus = () => {
  const bus = new InMemoryBus();
  const received: WinstonEvent[] = [];
  bus.subscribe(async (e) => void received.push(e));
  return { bus, received };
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

it("delivers an event to the bus of the listening process", async () => {
  const { bus, received } = recordingBus();
  await using _socket = await startEventSocket(path, bus);
  await createSocketPublisher(path).publish(event);
  expect(received).toEqual([event]);
});

it("rejects when the event could not be published", async () => {
  await using _socket = await startEventSocket(path, new InMemoryBus());
  await expect(createSocketPublisher(path).publish(event)).rejects.toThrow("503");
});

it("waits for a listener that is still starting", async () => {
  const { bus, received } = recordingBus();
  const published = createSocketPublisher(path).publish(event);
  await new Promise((done) => setTimeout(done, 50));
  await using _socket = await startEventSocket(path, bus);
  await published;
  expect(received).toEqual([event]);
});

it("gives up when nothing ever listens", async () => {
  await expect(createSocketPublisher(path, { waitMs: 10 }).publish(event)).rejects.toThrow("ENOENT");
});

it("refuses bodies that are not an event", async () => {
  const { bus, received } = recordingBus();
  await using _socket = await startEventSocket(path, bus);
  expect(await postRaw("not json")).toBe(400);
  expect(await postRaw(JSON.stringify({ ...event, id: undefined }))).toBe(400);
  expect(await postRaw(JSON.stringify({ ...event, data: "x".repeat(1024 * 1024) }))).toBe(413);
  expect(received).toEqual([]);
});

it("replaces a leftover socket file and lets only its user in", async () => {
  await writeFile(path, "");
  await using _socket = await startEventSocket(path, new InMemoryBus());
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});
