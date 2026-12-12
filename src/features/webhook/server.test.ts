import { expect, it } from "vitest";
import type { WebhookRequest } from "../../shared/webhook.ts";
import { startWebhookServer } from "./server.ts";

const local = { host: "127.0.0.1", port: 0 };

it("passes a request untouched to the handler of its path and answers with its status", async () => {
  const received: WebhookRequest[] = [];
  await using server = await startWebhookServer(local, {
    "/a": async (request) => {
      received.push(request);
      return 202;
    },
    "/b": async () => 401,
  });
  const post = (path: string) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: "POST",
      body: " {not json ",
      headers: { "x-test": "1" },
    });

  expect((await post("/a")).status).toBe(202);
  expect((await post("/b")).status).toBe(401);
  expect((await post("/c")).status).toBe(404);
  expect(received.map(({ headers, body }) => [headers["x-test"], body.toString()])).toEqual([["1", " {not json "]]);
});

it("tells the sender to try again when the handler throws", async () => {
  await using server = await startWebhookServer(local, {
    "/a": async () => {
      throw new Error("broken");
    },
  });
  expect((await fetch(`http://127.0.0.1:${server.port}/a`, { method: "POST" })).status).toBe(503);
});

it("refuses bodies over the limit", async () => {
  await using server = await startWebhookServer(local, { "/a": async () => 202 });
  const response = await fetch(`http://127.0.0.1:${server.port}/a`, { method: "POST", body: "x".repeat(6_000_000) });
  expect(response.status).toBe(413);
});
