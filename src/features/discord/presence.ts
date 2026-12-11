import type { Client, PresenceData } from "discord.js";
import { ActivityType, PresenceUpdateStatus } from "discord.js";

/** What the status is set through; the Discord client, or a fake in tests. */
export type PresenceSink = {
  setActivity(data: PresenceData): Promise<unknown> | unknown;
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
