import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { createGithubWebhook } from "./webhook.ts";

const trustedLogin = "owner";
const github = { botLogin: async () => "winston[bot]" };
const pull_request = { number: 7, title: "t", user: { login: "winston[bot]" }, head: { ref: "b" }, closed_at: "t" };
const body = Buffer.from(JSON.stringify({ action: "closed", repository: { full_name: "o/r" }, pull_request }));
const sign = (secret: string, data: Buffer) => `sha256=${createHmac("sha256", secret).update(data).digest("hex")}`;

const send = async (signature: string | undefined, data = body, type = "pull_request") => {
  const published: string[] = [];
  const publisher = { publish: async (event: { id: string }) => void published.push(event.id) };
  const headers = { "x-github-event": type, "x-hub-signature-256": signature };
  const status = await createGithubWebhook(
    { secret: "secret", trustedLogin },
    github,
    publisher,
  )({ headers, body: data });
  return { status, published };
};

it("accepts the signature from GitHub's documentation", async () => {
  const webhook = createGithubWebhook({ secret: "It's a Secret to Everybody", trustedLogin }, github, {
    publish: async () => {},
  });
  const signature = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
  // Past the signature check; the example body is not JSON.
  const status = await webhook({ headers: { "x-hub-signature-256": signature }, body: Buffer.from("Hello, World!") });
  expect(status).toBe(400);
});

it("publishes the events of a signed webhook", async () => {
  expect(await send(sign("secret", body))).toEqual({ status: 202, published: ["o/r:closed:7"] });
});

it("refuses a missing or wrong signature and a changed body", async () => {
  const refused = { status: 401, published: [] };
  expect(await send(undefined)).toEqual(refused);
  expect(await send(sign("other", body))).toEqual(refused);
  expect(await send(sign("secret", body), Buffer.from("{}"))).toEqual(refused);
});

const push = (sender: string, before: string) =>
  Buffer.from(
    JSON.stringify({
      repository: { full_name: "o/r" },
      ref: "refs/heads/main",
      before,
      after: "b",
      sender: { login: sender },
    }),
  );

it("reports a push by someone else, and ignores our own and dependabot's", async () => {
  const other = await send(sign("secret", push("owner", "a")), push("owner", "a"), "push");
  expect(other).toEqual({ status: 202, published: ["o/r:push:a:b"] });
  expect(await send(sign("secret", push("winston[bot]", "c")), push("winston[bot]", "c"), "push")).toEqual({
    status: 202,
    published: [],
  });
  expect(await send(sign("secret", push("dependabot[bot]", "d")), push("dependabot[bot]", "d"), "push")).toEqual({
    status: 202,
    published: [],
  });
});
