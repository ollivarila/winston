import { expect, it } from "vitest";
import { compactionReserve } from "./winston.ts";

it("compacts at 300k tokens on a large window", () => {
  expect(1_048_576 - compactionReserve(1_048_576)).toBe(300_000);
});

it("keeps the default reserve when the window is smaller than the cap", () => {
  expect(compactionReserve(128_000)).toBe(16_384);
});
