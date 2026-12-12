import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { log } from "../../shared/log.ts";
import type { WebhookHandler } from "../../shared/webhook.ts";
import type { WebhookConfig } from "./config.ts";

const MAX_BODY_BYTES = 5 * 1024 * 1024;

/**
 * Receives webhooks and passes each one, untouched, to the handler of its path. It knows nothing about the senders:
 * checking a request is up to the handler.
 */
export const startWebhookServer = async (
  { host, port }: WebhookConfig,
  handlers: Readonly<Record<string, WebhookHandler>>,
): Promise<AsyncDisposable & { readonly port: number }> => {
  const routes = new Map(Object.entries(handlers));

  const answer = async (req: IncomingMessage, path: string): Promise<number> => {
    const handler = routes.get(path);
    if (!handler) return 404;
    if (req.method !== "POST") return 405;
    const body = await readBody(req);
    if (body === undefined) return 413;
    try {
      return await handler({ headers: req.headers, body });
    } catch (error) {
      log.error("webhook.failed", { path, error });
      return 503;
    }
  };

  const server = createServer((req, res) => {
    const path = req.url?.split("?", 1)[0] ?? "/";
    answer(req, path).then(
      (status) => {
        log.info("webhook.received", { path, status });
        // Closing also drops whatever is left of an oversized body.
        res.writeHead(status, { connection: "close" }).end();
      },
      // Only reading the body can fail here: the sender is gone.
      () => res.destroy(),
    );
  });
  server.requestTimeout = 15_000;

  await once(server.listen(port, host), "listening");

  return {
    port: (server.address() as AddressInfo).port,
    [Symbol.asyncDispose]: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      // Let running requests finish, but do not wait for a stalled sender.
      const timer = setTimeout(() => server.closeAllConnections(), 2000);
      await closed;
      clearTimeout(timer);
    },
  };
};

/** Undefined when the body is too large. */
const readBody = async (req: IncomingMessage): Promise<Buffer | undefined> => {
  const chunks: Buffer[] = [];
  let size = 0;
  // Without destroyOnReturn: false, leaving the loop early would cut the connection before the 413 is sent.
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};
