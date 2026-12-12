import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { createGrafanaWebhook } from "./webhook.ts";

const sign = (data: string, secret = "secret") => createHmac("sha256", secret).update(data).digest("hex");

const alert = {
  status: "firing",
  labels: { alertname: "Winston errors", error: "boom" },
  annotations: { summary: "Winston logs errors" },
  startsAt: "2026-12-12T10:00:00Z",
  endsAt: "0001-01-01T00:00:00Z",
  generatorURL: "https://grafana.example.com/alerting/1/edit",
  fingerprint: "abc",
  values: { A: 3 },
};
const notify = (...alerts: object[]) => JSON.stringify({ receiver: "winston", status: "firing", alerts });

const send = async (body: string, signature = sign(body)) => {
  const published: WinstonEvent[] = [];
  const publisher = { publish: async (event: WinstonEvent) => void published.push(event) };
  const status = await createGrafanaWebhook(
    { secret: "secret" },
    publisher,
  )({ headers: { "x-grafana-alerting-signature": signature }, body: Buffer.from(body) });
  return { status, published };
};

it("publishes a firing alert with what is needed to find the cause", async () => {
  expect(await send(notify(alert))).toEqual({
    status: 202,
    published: [
      {
        id: "abc:2026-12-12T10:00:00Z",
        source: "grafana",
        type: "grafana.alert",
        time: "2026-12-12T10:00:00Z",
        data: { labels: alert.labels, annotations: alert.annotations, values: alert.values, url: alert.generatorURL },
      },
    ],
  });
});

it("publishes each firing alert of a group and leaves out resolved ones", async () => {
  const { status, published } = await send(
    notify(alert, { ...alert, fingerprint: "def" }, { ...alert, fingerprint: "ghi", status: "resolved" }),
  );
  expect(status).toBe(202);
  expect(published.map(({ id }) => id)).toEqual(["abc:2026-12-12T10:00:00Z", "def:2026-12-12T10:00:00Z"]);
});

it("gives a repeated alert the same id, and a new firing of it another", async () => {
  const idOf = async (startsAt: string) => (await send(notify({ ...alert, startsAt }))).published[0]?.id;
  expect(await idOf(alert.startsAt)).toBe(await idOf(alert.startsAt));
  expect(await idOf("2026-12-12T11:00:00Z")).not.toBe(await idOf(alert.startsAt));
});

it("accepts an alert whose query failed, which has no values", async () => {
  const { status, published } = await send(notify({ ...alert, values: null }));
  expect(status).toBe(202);
  expect(published).toHaveLength(1);
});

it("refuses a missing or wrong signature and a changed body", async () => {
  const body = notify(alert);
  const refused = { status: 401, published: [] };
  expect(await send(body, "")).toEqual(refused);
  expect(await send(body, sign(body, "other"))).toEqual(refused);
  expect(await send(`${body} `, sign(body))).toEqual(refused);
});

it("refuses a signed body that is not a Grafana notification", async () => {
  const refused = { status: 400, published: [] };
  expect(await send("not json")).toEqual(refused);
  expect(await send("{}")).toEqual(refused);
  expect(await send(notify({ status: "firing" }))).toEqual(refused);
});

it("fails when the agent does not take the event, so that Grafana is not told it arrived", async () => {
  const body = notify(alert);
  const webhook = createGrafanaWebhook(
    { secret: "secret" },
    {
      publish: async () => {
        throw new Error("down");
      },
    },
  );
  const request = { headers: { "x-grafana-alerting-signature": sign(body) }, body: Buffer.from(body) };
  await expect(webhook(request)).rejects.toThrow("down");
});
