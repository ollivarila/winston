import type { PresenceData } from "discord.js";
import { ActivityType, Client, PresenceUpdateStatus } from "discord.js";
import { defineExtension, GenerationTask, hook, ToolTask } from "@earendil-works/pi-durable";
import { log } from "../../shared/log.ts";

/** What the status is set through; the Discord client, or a fake in tests. */
export type PresenceSink = {
  setActivity(data: PresenceData | undefined): Promise<unknown> | unknown;
};

export type PresenceOptions = {
  readonly sink: PresenceSink;
  /** Shown while nothing is running, when set. Without it the bot just shows as online. */
  readonly idle?: string;
  /** Show the tool's command or path next to its name. */
  readonly showDetail?: boolean;
};

const ONLINE = PresenceUpdateStatus.Online;
const IDLE = PresenceUpdateStatus.Idle;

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

/** Presence data for a quiet bot. */
export const presenceFor = (state: "online" | "idle", text?: string): PresenceData => ({
  status: state === "idle" ? IDLE : ONLINE,
  activities: text === undefined ? [] : [{ type: ActivityType.Custom, name: text }],
});

/**
 * Keeps the bot's Discord status in step with what the agent is doing: "Thinking" while a generation runs, the tool
 * name (or its command) while a tool call runs, quiet otherwise.
 *
 * Hooks only observe, and a failing sink is logged rather than thrown: presence must never fail a run. Concurrent calls
 * are counted, so a call cut off by a restart leaves a stale label at worst, not a stuck one.
 *
 * Returns a reset, for shutdown.
 */
export const createPresenceExtension = ({ sink, idle, showDetail = false }: PresenceOptions) => {
  let generations = 0;
  let tools = 0;
  let current: string | undefined;

  const set = (data: PresenceData): void => {
    void Promise.resolve(sink.setActivity(data)).catch((error: unknown) => log.warn("presence.set_failed", { error }));
  };

  const show = (): void => {
    if (tools > 0) set(presenceFor("online", current ?? "a tool call"));
    else if (generations > 0) set(presenceFor("online", "Thinking…"));
    else set(presenceFor(idle === undefined ? "online" : "idle", idle));
  };

  const reset = (): void => {
    generations = 0;
    tools = 0;
    current = undefined;
    set(presenceFor("online"));
  };

  const extension = defineExtension({
    name: "presence",
    hooks: [
      hook(GenerationTask, {
        beforeRequest: () => {
          generations += 1;
          show();
          return undefined;
        },
        afterResponse: () => {
          generations = Math.max(0, generations - 1);
          show();
        },
      }),
      hook(ToolTask, {
        beforeTool: (call) => {
          tools += 1;
          current = describeCall(call.name, call.arguments, showDetail);
          show();
          return undefined;
        },
        afterTool: () => {
          tools = Math.max(0, tools - 1);
          if (tools === 0) current = undefined;
          show();
          return undefined;
        },
      }),
    ],
  });

  return { extension, reset };
};

/** A presence sink over a Discord client, which may not be ready yet. */
export const clientSink = (client: Client): PresenceSink => ({
  setActivity: (data) => (data === undefined ? undefined : client.user?.setPresence(data)),
});
