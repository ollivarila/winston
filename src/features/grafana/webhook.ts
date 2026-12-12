import { createHmac, timingSafeEqual } from "node:crypto";
import type { JsonValue } from "@earendil-works/chord/json";
import { arr, compile, map, obj, opt, type Static, str, unsafe } from "@earendil-works/pi-schema";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { WebhookHandler } from "../../shared/webhook.ts";
import type { GrafanaWebhookConfig } from "./config.ts";

/** The parts of an alert we read. */
const Alert = obj(
  {
    status: str(),
    labels: map(str()),
    annotations: opt(map(str())),
    startsAt: str({ minLength: 1 }),
    /** Identifies the alert by its labels, so it is the same each time that alert fires. */
    fingerprint: str({ minLength: 1 }),
    generatorURL: opt(str()),
    /** What the rule's queries gave; null when they failed. */
    values: opt(unsafe<JsonValue>()),
  },
  { open: true },
);

const notification = compile(obj({ alerts: arr(Alert) }, { open: true }));

/**
 * Handler for a Grafana webhook contact point: checks Grafana's signature and publishes an event per firing alert.
 * Resolved alerts are left out: they need no work, and when Winston's own failures are what fires, reacting to the end
 * of one could start the next.
 */
export const createGrafanaWebhook =
  ({ secret }: GrafanaWebhookConfig, publisher: EventPublisher): WebhookHandler =>
  async ({ headers, body }) => {
    const signature = Buffer.from(String(headers["x-grafana-alerting-signature"] ?? ""));
    const expected = Buffer.from(createHmac("sha256", secret).update(body).digest("hex"));
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return 401;

    let payload: unknown;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return 400;
    }
    if (!notification.check(payload)) {
      log.error("grafana.rejected", { errors: notification.errors(payload) });
      return 400;
    }
    const events = payload.alerts.filter(({ status }) => status === "firing").map(toEvent);
    log.info("grafana.webhook", { alerts: payload.alerts.length, events: events.map((event) => event.id) });
    for (const event of events) await publisher.publish(event);
    return 202;
  };

const toEvent = (alert: Static<typeof Alert>): WinstonEvent => ({
  // Grafana repeats an alert that keeps firing. The start time makes those the same event, and a new firing a new one.
  id: `${alert.fingerprint}:${alert.startsAt}`,
  source: "grafana",
  type: "grafana.alert",
  time: alert.startsAt,
  data: {
    labels: alert.labels,
    annotations: alert.annotations ?? {},
    values: alert.values ?? null,
    url: alert.generatorURL ?? null,
  },
});
