import type { WinstonEvent } from "../../shared/events.ts";
import type { NewsItem } from "./store.ts";

/**
 * THE ONE PLACE that decides what was read goes out to the agent. Inverting it means publishing what this returns.
 *
 * Deliberately empty for now: a poller that sends every new item would wake the agent on each post from each feed, and
 * nothing yet decides which are worth his turn. The items are stored and pruned whether or not anything is sent.
 */
export const toEvents = (_read: readonly NewsItem[]): readonly WinstonEvent[] => [];
