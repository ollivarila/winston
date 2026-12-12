import { expect, it } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { InMemoryBus } from "./bus.ts";

const event: WinstonEvent = { id: "1", source: "test", type: "ping", time: "2026-12-09T00:00:00Z" };

it("rejects an event nobody receives", async () => {
  await expect(new InMemoryBus().publish(event)).rejects.toThrow("No subscribers");
});

it("lets every subscriber finish before reporting a failure", async () => {
  const bus = new InMemoryBus();
  const received: string[] = [];
  bus.subscribe(async () => {
    throw new Error("broken");
  });
  bus.subscribe(async ({ id }) => {
    await new Promise((done) => setTimeout(done, 5));
    received.push(id);
  });

  await expect(bus.publish(event)).rejects.toThrow("broken");
  expect(received).toEqual(["1"]);
});
