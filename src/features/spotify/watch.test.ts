import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import type { SpotifyClient } from "./client.ts";
import { openSpotifyWatch, type SpotifyWatch, startSpotifyWatcher } from "./watch.ts";

const track = (name: string) => ({ name, uri: `spotify:track:${name}`, artists: [{ name: "X" }] });

/** Spotify in memory: plays `playing`, with `queue` after it; `down` makes every request fail. */
let playing: ReturnType<typeof track> | undefined;
let queue: ReturnType<typeof track>[];
let down: boolean;
let queueDown: boolean;
let asked: string[];
let events: WinstonEvent[];
let watch: SpotifyWatch;

const spotify: SpotifyClient = {
  request: async (_method, path) => {
    asked.push(path);
    if (down) throw new Error("Spotify: 503");
    if (path === "/me/player/queue") {
      if (queueDown) throw new Error("Spotify: 503");
      return { queue };
    }
    return playing && { item: playing, context: { uri: "spotify:playlist:p" } };
  },
};

beforeEach(async () => {
  playing = undefined;
  queue = [];
  down = false;
  queueDown = false;
  asked = [];
  events = [];
  watch = openSpotifyWatch(join(await mkdtemp(join(tmpdir(), "spotify-")), "watch.on"));
});

const start = () =>
  startSpotifyWatcher(spotify, watch, { publish: async (event) => void events.push(event) }, { everyMs: 5 });

/** Lets the watcher look at least twice more. */
const checks = async () => {
  const seen = asked.length;
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(seen + 1));
};

it("asks Spotify nothing while off", async () => {
  playing = track("a");
  await using _watcher = start();
  await new Promise((done) => setTimeout(done, 50));

  expect(asked).toEqual([]);
});

it("tells of each new song, with what comes next, but not of the one playing when turned on", async () => {
  await watch.turn(true);
  playing = track("a");
  await using _watcher = start();
  await checks();
  expect(events).toEqual([]);

  playing = track("b");
  queue = Array.from({ length: 8 }, (_, index) => track(`next${index}`));
  await vi.waitFor(() => expect(events).toHaveLength(1));
  await checks();

  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    source: "spotify",
    type: "spotify.track_changed",
    data: {
      track: { name: "b", uri: "spotify:track:b", artists: ["X"] },
      context: "spotify:playlist:p",
      upNext: queue.slice(0, 5).map(({ name, uri }) => ({ name, uri, artists: ["X"] })),
    },
  });
});

it("tells when music starts again after nothing played", async () => {
  await watch.turn(true);
  await using _watcher = start();
  await checks();

  playing = track("a");
  await vi.waitFor(() => expect(events.map(({ data }) => data)).toMatchObject([{ track: { name: "a" } }]));
});

it("forgets what played while off, so turning it on again does not count as a change", async () => {
  await watch.turn(true);
  playing = track("a");
  await using _watcher = start();
  await checks();

  await watch.turn(false);
  playing = track("b");
  await new Promise((done) => setTimeout(done, 30));
  await watch.turn(true);
  await checks();

  expect(events).toEqual([]);
});

it("keeps watching after Spotify fails", async () => {
  await watch.turn(true);
  playing = track("a");
  down = true;
  await using _watcher = start();
  await checks();

  down = false;
  await checks();
  playing = track("b");
  await vi.waitFor(() => expect(events).toHaveLength(1));
});

it("tells of a song change again when it could not be told the first time", async () => {
  await watch.turn(true);
  playing = track("a");
  await using _watcher = start();
  await checks();

  queueDown = true;
  playing = track("b");
  await checks();
  expect(events).toEqual([]);

  queueDown = false;
  await vi.waitFor(() => expect(events.map(({ data }) => data)).toMatchObject([{ track: { name: "b" } }]));
});
