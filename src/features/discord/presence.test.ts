import { describe, expect, it } from "vitest";
import type { PresenceData } from "discord.js";
import { createPresencePublisher, describeCall, presenceFor } from "./presence.ts";

const thinking = presenceFor("online", "Thinking…");
const bash = presenceFor("online", "bash");
const idle = presenceFor("idle", "Waiting for an event");

/** Let the pump run until it has nothing left to send. */
const settle = async () => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};

/** A sink that records every update, with an injected clock and a wait that advances it. */
const harness = () => {
  let clock = 0;
  const sent: PresenceData[] = [];
  const waits: number[] = [];
  const publisher = createPresencePublisher(
    { setActivity: (data) => void sent.push(data) },
    {
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
        await Promise.resolve();
      },
      onError: (error) => {
        throw error;
      },
    },
  );
  return { publisher, sent, waits, advance: (ms: number) => (clock += ms) };
};

describe("createPresencePublisher", () => {
  it("sends the wanted state once", async () => {
    const { publisher, sent } = harness();
    publisher.show(thinking);
    await settle();
    expect(sent).toEqual([thinking]);
  });

  it("does not resend a state equal to the last sent one", async () => {
    const { publisher, sent, advance } = harness();
    publisher.show(thinking);
    await settle();
    advance(20_000);
    publisher.show(presenceFor("online", "Thinking…"));
    await settle();
    expect(sent).toHaveLength(1);
  });

  it("coalesces a burst into the latest state", async () => {
    const { publisher, sent } = harness();
    publisher.show(thinking);
    publisher.show(bash);
    publisher.show(idle);
    await settle();
    // The first send happens before the burst is over in real time; the rest collapses to the latest state.
    expect(sent.at(-1)).toEqual(idle);
    expect(sent.length).toBeLessThanOrEqual(2);
  });

  it("spaces sends to 5 per 20 seconds", async () => {
    const { publisher, sent, waits } = harness();
    const showTools = async (names: readonly string[]) => {
      for (const name of names) {
        publisher.show(presenceFor("online", name));
        await settle();
      }
    };
    await showTools(["a", "b", "c", "d", "e"]);
    expect(waits).toEqual([]);
    // The sixth update has to wait out the window that the first one opened.
    await showTools(["f"]);
    expect(waits).toEqual([20_000]);
    expect(sent).toHaveLength(6);
  });

  it("stops sending after dispose", async () => {
    const { publisher, sent } = harness();
    publisher.dispose();
    publisher.show(thinking);
    await settle();
    expect(sent).toEqual([]);
  });
});

describe("describeCall", () => {
  it("shows only the tool name without detail", () => {
    expect(describeCall("bash", { command: "pnpm test" }, false)).toBe("bash");
  });

  it("prefers the command, on one line, clipped", () => {
    expect(describeCall("bash", { command: "pnpm\n  test" }, true)).toBe("bash pnpm test");
    const long = describeCall("bash", { command: "x".repeat(200) }, true);
    expect(long).toBe(`bash ${"x".repeat(47)}…`);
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
