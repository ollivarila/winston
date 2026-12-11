import type { Client, PresenceData } from "discord.js";
import { ActivityType, PresenceUpdateStatus } from "discord.js";
import { log } from "../../shared/log.ts";

/** What the status is set through; the Discord client, or a fake in tests. */
export type PresenceSink = {
  setActivity(data: PresenceData): Promise<unknown> | unknown;
};

/**
 * Discord accepts five presence updates per 20 seconds per session (gateway events, "Rate Limits"). Updates past that
 * are dropped, so the publisher spaces them: the latest wanted state waits for the next free slot.
 */
export const UPDATES_PER_WINDOW = 5;
export const WINDOW_MS = 20_000;

export type PresencePublisher = {
  /** Replace the status to show; a state equal to the last sent one is not sent again. */
  show(data: PresenceData): void;
  /** Stop sending; the wanted state is dropped. */
  dispose(): void;
};

/** Argument keys worth showing, in preference order. */
const DETAIL_KEYS = ["command", "path", "pattern", "query", "url", "file_path", "description"] as const;
const MAX_DETAIL = 48;

/** "bash" for a call, or "bash pnpm test" when detail is wanted and the arguments have something to show. */
export const describeCall = (name: string, args: unknown, showDetail: boolean): string => {
  if (!showDetail || args === null || typeof args !== "object") return name;
  for (const key of DETAIL_KEYS) {
    const value = (args as Record<string, unknown>)[key];
    if (typeof value !== "string" || value.trim() === "") continue;
    const oneLine = value.replace(/\s+/g, " ").trim();
    return `${name} ${oneLine.length > MAX_DETAIL ? `${oneLine.slice(0, MAX_DETAIL - 1)}…` : oneLine}`;
  }
  return name;
};

/** The status a quiet bot shows: idle with a line of text, or plain online without one. */
export const presenceFor = (state: "online" | "idle", text?: string): PresenceData => ({
  status: state === "idle" ? PresenceUpdateStatus.Idle : PresenceUpdateStatus.Online,
  activities: text === undefined ? [] : [{ type: ActivityType.Custom, name: text }],
});

/** A presence sink over a Discord client, which may not be ready yet. */
export const clientSink = (client: Client): PresenceSink => ({
  setActivity: (data) => client.user?.setPresence(data),
});

/** How two presence states compare: the status and the activity lines, not object identity. */
const same = (a: PresenceData, b: PresenceData): boolean =>
  a.status === b.status && JSON.stringify(a.activities ?? []) === JSON.stringify(b.activities ?? []);

/**
 * Coalescing, rate-limited presence updates: at most `UPDATES_PER_WINDOW` sends in any `WINDOW_MS`, never two sends of
 * the same state in a row, and whatever state is wanted at a send time is what goes out, so a burst of quick tool
 * calls costs one or two updates rather than one per hook.
 *
 * `now` and the waiting are injected so tests need no clocks or timers.
 */
export const createPresencePublisher = (
  sink: PresenceSink,
  {
    now = Date.now,
    wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    onError = (error: unknown) => log.warn("discord.presence_failed", { error }),
  }: {
    readonly now?: () => number;
    readonly wait?: (ms: number) => Promise<void>;
    readonly onError?: (error: unknown) => void;
  } = {},
): PresencePublisher => {
  const sentAt: number[] = [];
  let wanted: PresenceData | undefined;
  let last: PresenceData | undefined;
  let loop: Promise<void> | undefined;
  let disposed = false;

  /** Milliseconds to wait before another send is allowed, or 0. */
  const waitFor = (): number => {
    const window = sentAt.filter((at) => now() - at < WINDOW_MS);
    sentAt.splice(0, sentAt.length, ...window);
    const oldest = window[0] ?? 0;
    return window.length < UPDATES_PER_WINDOW ? 0 : WINDOW_MS - (now() - oldest);
  };

  const send = async (): Promise<void> => {
    const delay = waitFor();
    if (delay > 0) await wait(delay);
    if (disposed || wanted === undefined) return;
    const data = wanted;
    wanted = undefined;
    if (last !== undefined && same(last, data)) return;
    last = data;
    sentAt.push(now());
    try {
      await sink.setActivity(data);
    } catch (error) {
      onError(error);
    }
  };

  const pump = (): void => {
    // One loop at a time: it picks up whatever `wanted` holds when each send slot opens.
    loop ??= (async () => {
      try {
        // `send()` and `dispose()` change both conditions, which the rule cannot see through the await.
        for (let more = !disposed && wanted !== undefined; more;) {
          await send();
          more = !disposed && wanted !== undefined;
        }
      } finally {
        loop = undefined;
      }
    })();
  };

  return {
    show: (data) => {
      wanted = data;
      pump();
    },
    dispose: () => {
      disposed = true;
      wanted = undefined;
    },
  };
};
