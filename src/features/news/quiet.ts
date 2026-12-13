/**
 * When not to send news: the owner's night. Nothing is judged differently in it, and nothing is dropped: what passes
 * waits for the morning, and goes out as soon as the clock leaves the window, but what is at the top of the scale goes
 * through.
 */
export const QUIET = {
  /** Fixed here, not read from the host: the owner's night is Helsinki's, wherever the process runs. */
  timeZone: "Europe/Helsinki",
  /** The window is `[from, to)`: it starts at 00:00 midnight and ends at 08:00 in the morning, both Helsinki time. */
  from: 0,
  to: 8,
} as const;

/** Whether `at` falls in the quiet window, in the owner's zone. Daylight time is the zone's to know. */
export const isQuietAt = (at: Date): boolean => hourInOwnerZone(at) >= QUIET.from && hourInOwnerZone(at) < QUIET.to;

/**
 * When the window that holds `at` ends, or undefined when it already did. In the small hours that is the morning
 * after, since a window started before midnight; at any other hour there is none.
 */
export const quietEndsAt = (at: Date): Date | undefined => {
  const hour = hourInOwnerZone(at);
  if (hour < QUIET.from || hour >= QUIET.to) return undefined;
  return new Date(at.getTime() + (QUIET.to - hour) * 3_600_000);
};

/** 0 to 23 in `QUIET.timeZone`, whatever the host's zone is. Padded, so the hour is all that is parsed. */
const hourInOwnerZone = (at: Date): number =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: QUIET.timeZone }).format(at));
