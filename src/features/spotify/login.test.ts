import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { logIn } from "./login.ts";

let accounts: Server;
let exchanged: URLSearchParams[];

beforeEach(async () => {
  exchanged = [];
  accounts = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    exchanged.push(form);
    const ok = form.get("code") === "good";
    res.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
    res.end(JSON.stringify(ok ? { refresh_token: "refresh", access_token: "a" } : { error: "invalid_grant" }));
  });
  await once(accounts.listen(0, "127.0.0.1"), "listening");
});
afterEach(() => {
  accounts.closeAllConnections();
  accounts.close();
});

/** Signs in, with the browser coming back to the callback with `params`, after a stranger's visit without state. */
const signIn = (params: (state: string) => Record<string, string>) => {
  const port = 40_000 + Math.floor(Math.random() * 20_000);
  const visits: number[] = [];
  const done = logIn(
    { clientId: "id", clientSecret: "secret" },
    (url) => {
      const state = new URL(url).searchParams.get("state") ?? "";
      const callback = `http://127.0.0.1:${port}/callback`;
      void (async () => {
        visits.push((await fetch(`${callback}?code=stolen`)).status);
        visits.push((await fetch(`${callback}?${new URLSearchParams(params(state))}`)).status);
      })();
    },
    { port, accounts: `http://127.0.0.1:${(accounts.address() as AddressInfo).port}` },
  );
  return { done, visits };
};

it("returns the refresh token of the browser's sign-in, not of a stranger's visit", async () => {
  const { done, visits } = signIn((state) => ({ code: "good", state }));

  expect(await done).toBe("refresh");
  expect(visits[0]).toBe(400);
  expect(exchanged).toHaveLength(1);
  expect(exchanged[0]?.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
});

it("fails when the owner declines", async () => {
  await expect(signIn((state) => ({ error: "access_denied", state })).done).rejects.toThrow("access_denied");
  expect(exchanged).toEqual([]);
});

it("fails when Spotify does not take the code", async () => {
  await expect(signIn((state) => ({ code: "bad", state })).done).rejects.toThrow("invalid_grant");
});
