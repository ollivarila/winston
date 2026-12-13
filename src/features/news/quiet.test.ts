import { expect, it } from "vitest";
import { isQuietAt, QUIET, quietEndsAt } from "./quiet.ts";

/** Helsinki is UTC+2 in the winter and UTC+3 in the summer, so these are the same hours in the owner's zone. */
const winter = (hour: number, minute = 0) => new Date(Date.UTC(2026, 0, 14, hour - 2, minute)); // 2026-01-14, a Wednesday
const summer = (hour: number, minute = 0) => new Date(Date.UTC(2026, 6, 15, hour - 3, minute)); // 2026-07-15, a Wednesday

it("is quiet from midnight to eight in the owner's zone, and not a minute past either", () => {
  expect(isQuietAt(new Date("2026-01-13T21:59:00Z"))).toBe(false); // 23:59
  expect(isQuietAt(new Date("2026-01-13T22:00:00Z"))).toBe(true); // 00:00
  expect(isQuietAt(new Date("2026-01-14T05:59:00Z"))).toBe(true); // 07:59
  expect(isQuietAt(new Date("2026-01-14T06:00:00Z"))).toBe(false); // 08:00
});

it("reads the clock in Helsinki whatever the host's zone is", () => {
  // 2026-07-15T22:30Z is 01:30 in Helsinki and 23:30 the day before in UTC: quiet only in the owner's zone.
  expect(isQuietAt(new Date("2026-07-15T22:30:00Z"))).toBe(true);
  // 08:30 Helsinki is 05:30 UTC, which would still look like night on a UTC clock.
  expect(isQuietAt(new Date("2026-07-16T05:30:00Z"))).toBe(false);
});

it("shifts with daylight time, since the zone says the hour", () => {
  expect(isQuietAt(winter(23, 59))).toBe(false);
  expect(isQuietAt(winter(0))).toBe(true);
  expect(isQuietAt(winter(7, 59))).toBe(true);
  expect(isQuietAt(winter(8))).toBe(false);
  expect(isQuietAt(summer(23, 59))).toBe(false);
  expect(isQuietAt(summer(0))).toBe(true);
  expect(isQuietAt(summer(7, 59))).toBe(true);
  expect(isQuietAt(summer(8))).toBe(false);
});

it("says when the window ends, and only while it is on", () => {
  expect(quietEndsAt(winter(0))?.toISOString()).toBe(winter(8).toISOString());
  expect(quietEndsAt(winter(7, 59))?.toISOString()).toBe(new Date(Date.UTC(2026, 0, 14, 6, 59)).toISOString());
  expect(quietEndsAt(summer(2))?.toISOString()).toBe(summer(8).toISOString());
  expect(quietEndsAt(winter(8))).toBeUndefined();
  expect(quietEndsAt(winter(23, 59))).toBeUndefined();
});

it("pins the owner's zone", () => {
  expect(QUIET).toEqual({ timeZone: "Europe/Helsinki", from: 0, to: 8 });
});
