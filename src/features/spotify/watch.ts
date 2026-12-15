import { access, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { EventPublisher } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import { type SpotifyClient, type SpotifyItem, toTrack } from "./client.ts";

/** Often enough to queue before a song ends, rarely enough to stay far below Spotify's limits. */
const DEFAULT_EVERY_MS = 10_000;
/** Songs named in an event: enough to tell whether more need queueing. */
const UP_NEXT = 5;

/** Whether the agent is told of song changes. Off until turned on, and kept over restarts. */
export type SpotifyWatch = {
  isOn(): Promise<boolean>;
  turn(on: boolean): Promise<void>;
};

export const spotifyWatchPath = (dataDir: string): string => join(dataDir, "spotify-watch.on");

/** On while the file at `path` exists. Read every time, since the agent and the watcher are separate processes. */
export const openSpotifyWatch = (path: string): SpotifyWatch => ({
  isOn: () =>
    access(path).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    ),
  turn: (on) => (on ? writeFile(path, "") : rm(path, { force: true })),
});

/**
 * Asks Spotify what plays while the watch is on, and publishes `spotify.track_changed` when the song changes. The first
 * song seen after starting or being turned on is not a change: the agent knows what he turned on.
 */
export const startSpotifyWatcher = (
  spotify: SpotifyClient,
  watch: SpotifyWatch,
  publisher: EventPublisher,
  { everyMs = DEFAULT_EVERY_MS, now = () => new Date() }: { readonly everyMs?: number; readonly now?: () => Date } = {},
): AsyncDisposable => {
  const stopped = new AbortController();
  /** Undefined: nothing seen yet. Null: nothing played. */
  let last: string | null | undefined;

  const check = async () => {
    if (!(await watch.isOn())) {
      last = undefined;
      return;
    }
    const playing = (await spotify.request("GET", "/me/player/currently-playing", {}, stopped.signal)) as
      | { readonly item: SpotifyItem | null; readonly context: { readonly uri: string } | null }
      | undefined;
    const item = playing?.item ?? null;
    if (!item || last === undefined || last === item.uri) {
      last = item?.uri ?? null;
      return;
    }
    const { queue } = (await spotify.request("GET", "/me/player/queue", {}, stopped.signal)) as {
      readonly queue: readonly SpotifyItem[];
    };
    const at = now();
    await publisher.publish({
      id: `${at.getTime()}-${item.uri}`,
      source: "spotify",
      type: "spotify.track_changed",
      time: at.toISOString(),
      data: {
        track: toTrack(item),
        context: playing?.context?.uri ?? null,
        upNext: queue.slice(0, UP_NEXT).map(toTrack),
      },
    });
    // Only now: a change that could not be told is tried again on the next check.
    last = item.uri;
    log.info("spotify.track_changed", { uri: item.uri });
  };

  const running = (async () => {
    while (!stopped.signal.aborted) {
      // Rejects only when stopped.
      await sleep(everyMs, undefined, { signal: stopped.signal }).catch(() => {});
      if (stopped.signal.aborted) return;
      try {
        await check();
      } catch (error) {
        if (!stopped.signal.aborted) log.warn("spotify.watch_failed", { error });
      }
    }
  })();

  return {
    [Symbol.asyncDispose]: async () => {
      stopped.abort();
      await running;
    },
  };
};
