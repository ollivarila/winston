import { describe, expect, it } from "vitest";
import { type Token, TokenCache } from "./client.ts";

const setup = () => {
  let now = 0;
  let minted = 0;
  const cache = new TokenCache(async (): Promise<Token> => ({ token: `t${++minted}`, expiresAt: now + 60 * 60_000 }), {
    now: () => now,
    marginMs: 5 * 60_000,
  });
  return { cache, advance: (ms: number) => (now += ms), minted: () => minted };
};

describe("TokenCache", () => {
  it("reuses the token until it is within the margin of expiring", async () => {
    const { cache, advance } = setup();
    expect(await cache.get()).toBe("t1");
    advance(54 * 60_000);
    expect(await cache.get()).toBe("t1");
    advance(2 * 60_000);
    expect(await cache.get()).toBe("t2");
  });

  it("shares one mint between concurrent callers", async () => {
    const { cache, minted } = setup();
    await Promise.all([cache.get(), cache.get(), cache.get()]);
    expect(minted()).toBe(1);
  });

  it("retries after a failed mint", async () => {
    let fail = true;
    const cache = new TokenCache(async () => {
      if (fail) throw new Error("down");
      return { token: "ok", expiresAt: Date.now() + 3_600_000 };
    });
    await expect(cache.get()).rejects.toThrow("down");
    fail = false;
    expect(await cache.get()).toBe("ok");
  });
});
