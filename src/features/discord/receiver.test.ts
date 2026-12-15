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
  const post = (id: number, bot = false, message: Partial<ChannelMessage> = {}) => {
    messages.push({
      id: String(id),
      channel_id: "c",
      timestamp: "2026-12-12T10:00:00.000000+00:00",
      content: `message ${id}`,
      author: { id: "u", username: "someone", bot },
      attachments: [],
      ...message,
    });
    for (const listener of listeners) listener();
  };
  /** The receiver has looked up its starting point and caught up. */
  const started = () => vi.waitFor(() => expect(feed.fetch.mock.calls.length).toBeGreaterThanOrEqual(2));
  return { feed, post, started };
};

const recorder = () => {
  const ids: string[] = [];
  const events: WinstonEvent[] = [];
  return {
    ids,
    events,
    publish: async (event: WinstonEvent) => {
      ids.push(event.id);
      events.push(event);
    },
  };
};

const voiceNote = (content = "", overrides: Partial<ChannelMessage["attachments"][number]> = {}) => ({
  content,
  attachments: [
    {
      filename: "voice-message.ogg",
      url: "https://cdn.example/audio?signed",
      content_type: "audio/ogg",
      size: 1000,
      ...overrides,
    },
  ],
});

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

it("publishes a voice message as what it says, marked as spoken", async () => {
  const { feed, post, started } = fakeChannel();
  const transcribe = vi.fn(async (_audio: Buffer, format?: string) => (format === "ogg" ? "Buy milk" : ""));
  const fetchAudio = vi.fn<typeof fetch>(async () => new Response(Buffer.from("OpusHead")));
  const { events, publish } = recorder();
  using _receiver = startDiscordReceiver(feed, { publish }, cursor, { ...fast, speech: { transcribe }, fetchAudio });
  await started();
  post(1, false, voiceNote("and eggs"));
  await vi.waitFor(() => expect(events).toHaveLength(1));
  expect(events[0]?.data).toMatchObject({ content: "and eggs\n\n[transcribed from voice: Buy milk]", attachments: [] });
  expect(transcribe).toHaveBeenCalledWith(Buffer.from("OpusHead"), "ogg");
});

it("says a voice message could not be transcribed, and keeps the attachment of a typed message", async () => {
  const { feed, post, started } = fakeChannel();
  const speech = { transcribe: async () => Promise.reject(new Error("402: Insufficient credits")) };
  const fetchAudio = vi.fn<typeof fetch>(async () => new Response("nope", { status: 404 }));
  const { events, publish } = recorder();
  using _receiver = startDiscordReceiver(feed, { publish }, cursor, { ...fast, speech, fetchAudio });
  await started();
  post(1, false, voiceNote());
  post(2, false, {
    attachments: [
      { filename: "photo.jpg", content_type: "image/jpeg", size: 10, url: "https://cdn.example/photo?signed" },
    ],
  });
  await vi.waitFor(() => expect(events).toHaveLength(2));
  expect(events[0]?.data).toMatchObject({ content: "[Voice message: could not be transcribed]", attachments: [] });
  expect(events[1]?.data).toMatchObject({
    content: "message 2",
    attachments: [{ name: "photo.jpg", url: "https://cdn.example/photo?signed", contentType: "image/jpeg", size: 10 }],
  });
});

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
