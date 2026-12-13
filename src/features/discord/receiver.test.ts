import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { type ChannelFeed, type ChannelMessage, discordCursorPath, startDiscordReceiver } from "./receiver.ts";

const fast = { retryMs: 1 };

let dir: string;
let cursor: string;
beforeEach(async () => {
  dir = await mkdtemp(`${tmpdir()}/winston-`);
  cursor = discordCursorPath(dir, "c");
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

/** A channel that pages like Discord: `after` gives the messages that follow it, newest first. */
const fakeChannel = () => {
  const messages: ChannelMessage[] = [];
  const listeners: (() => void)[] = [];
  const feed = {
    fetch: vi.fn<ChannelFeed["fetch"]>(async ({ after, limit }) =>
      (after === undefined
        ? messages.slice(-limit)
        : messages.filter((m) => BigInt(m.id) > BigInt(after)).slice(0, limit)
      ).toReversed(),
    ),
    subscribe: (listener: () => void) => void listeners.push(listener),
  };
  const post = (id: number, bot = false) => {
    messages.push({
      id: String(id),
      channel_id: "c",
      timestamp: "2026-12-12T10:00:00.000000+00:00",
      content: `message ${id}`,
      author: { id: "u", username: "someone", bot },
      attachments: [],
    });
    for (const listener of listeners) listener();
  };
  /** The receiver has looked up its starting point and caught up. */
  const started = () => vi.waitFor(() => expect(feed.fetch.mock.calls.length).toBeGreaterThanOrEqual(2));
  return { feed, post, started };
};

const recorder = () => {
  const ids: string[] = [];
  return { ids, publish: async (event: WinstonEvent) => void ids.push(event.id) };
};

it("starts at the newest message and publishes later ones in order, without bots", async () => {
  const { feed, post, started } = fakeChannel();
  post(8);
  const { ids, publish } = recorder();
  using _receiver = startDiscordReceiver(feed, { publish }, cursor, fast);
  await started();
  post(9);
  post(10, true);
  post(11);
  await vi.waitFor(() => expect(ids).toEqual(["9", "11"]));
});

it("does not read the channel while nothing happens", async () => {
  const { feed, started } = fakeChannel();
  using _receiver = startDiscordReceiver(feed, recorder(), cursor, fast);
  await started();
  await new Promise((done) => setTimeout(done, 30));
  expect(feed.fetch).toHaveBeenCalledTimes(2);
});

it("catches up on everything posted while it was down", async () => {
  const { feed, post, started } = fakeChannel();
  post(1);
  {
    using _receiver = startDiscordReceiver(feed, recorder(), cursor, fast);
    await started();
  }
  for (let id = 2; id <= 251; id += 1) post(id);
  const { ids, publish } = recorder();
  using _receiver = startDiscordReceiver(feed, { publish }, cursor, fast);
  // The waitFor polls, it does not settle: the first look can catch the catch-up between pages. The position is written
  // to disk after each message, which takes a slow machine longer than the default second.
  await vi.waitFor(() => expect(ids).toEqual(Array.from({ length: 250 }, (_, i) => String(i + 2))), 15_000);
}, 20_000);

it("retries a message that failed to publish before moving on", async () => {
  const { feed, post, started } = fakeChannel();
  const attempts: string[] = [];
  const publish = async (event: WinstonEvent) => {
    attempts.push(event.id);
    if (attempts.length === 1) throw new Error("agent is down");
  };
  using _receiver = startDiscordReceiver(feed, { publish }, cursor, fast);
  await started();
  post(1);
  post(2);
  await vi.waitFor(() => expect(attempts).toEqual(["1", "1", "2"]));
});
