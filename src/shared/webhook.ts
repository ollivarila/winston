import type { IncomingHttpHeaders } from "node:http";

/** A request as it came in: nothing about it has been checked yet. */
export type WebhookRequest = {
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
};

/**
 * Handles the webhooks of one sender and returns the HTTP status to answer with. It must check who sent the request
 * itself. If it throws, the sender is told to try again.
 */
export type WebhookHandler = (request: WebhookRequest) => Promise<number>;
