import { createHmac, timingSafeEqual } from "node:crypto";
import type { EventPublisher } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { WebhookHandler } from "../../shared/webhook.ts";
import { type GithubPayload, pushEvent, toEvents } from "./adapter.ts";
import type { Github } from "./client.ts";
import type { GithubWebhookConfig } from "./config.ts";

/** Handler for the App's webhook: checks GitHub's signature and publishes the events the payload stands for. */
export const createGithubWebhook =
  (
    { secret, trustedLogin }: GithubWebhookConfig,
    github: Pick<Github, "botLogin">,
    publisher: EventPublisher,
  ): WebhookHandler =>
  async ({ headers, body }) => {
    const signature = Buffer.from(String(headers["x-hub-signature-256"] ?? ""));
    const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return 401;

    let payload: GithubPayload;
    try {
      payload = JSON.parse(body.toString("utf8")) as GithubPayload;
    } catch {
      return 400;
    }
    const type = String(headers["x-github-event"]);
    // Pushes have no PR and no author check of ours: the caller decides what a push to `main` means.
    const events =
      type === "push" && payload.sender?.login !== "dependabot[bot]"
        ? pushEvent(payload)
        : toEvents(type, payload, { bot: await github.botLogin(), trusted: trustedLogin });
    log.info("github.webhook", {
      delivery: headers["x-github-delivery"],
      type,
      action: payload.action,
      sender: payload.sender?.login,
      events: events.map((event) => event.id),
    });
    for (const event of events) await publisher.publish(event);
    return 202;
  };
