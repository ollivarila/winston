import { describe, expect, it } from "vitest";
import { describeCall, presenceFor } from "./presence.ts";

describe("describeCall", () => {
  it("shows only the tool name without detail", () => {
    expect(describeCall("bash", { command: "pnpm test" }, false)).toBe("bash");
  });

  it("prefers the command, on one line, clipped", () => {
    expect(describeCall("bash", { command: "pnpm\n  test" }, true)).toBe("bash pnpm test");
    const long = describeCall("bash", { command: "x".repeat(200) }, true);
    expect(long.length).toBeLessThanOrEqual(6 + 48);
    expect(long.endsWith("…")).toBe(true);
  });

  it("falls back to the tool name when there is nothing to show", () => {
    expect(describeCall("read", { unrelated: "value" }, true)).toBe("read");
    expect(describeCall("read", undefined, true)).toBe("read");
  });
});

describe("presenceFor", () => {
  it("is online and quiet without text", () => {
    expect(presenceFor("online")).toEqual({ status: "online", activities: [] });
  });

  it("is idle with the given text", () => {
    const data = presenceFor("idle", "Waiting for an event");
    expect(data.status).toBe("idle");
    expect(data.activities?.[0]?.name).toBe("Waiting for an event");
  });
});
