import { chmod, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { compile, obj, opt, str, unsafe } from "@earendil-works/pi-schema";
import type { WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";

export type EventHandler = (event: WinstonEvent) => Promise<void>;

/**
 * Delivers every event to every subscriber. A handler acknowledges an event by resolving. When a publisher retries, all
 * subscribers get the event again, including those that acknowledged it, so handlers must be idempotent.
 */
export type EventBus = {
  subscribe(handler: EventHandler): () => void;
};

const MAX_BODY_BYTES = 1024 * 1024;

export const eventSocketPath = (dataDir: string): string => join(dataDir, "events.sock");

const eventSchema = compile(
  obj({
    id: str({ minLength: 1 }),
    source: str({ minLength: 1 }),
    type: str({ minLength: 1 }),
    time: str({ minLength: 1 }),
    data: opt(unsafe<JsonValue>()),
  }),
);

/**
 * Opens the bus. Its socket is the only way to put events on it: `POST /events` with one event as JSON, over HTTP on a
 * Unix socket only this user can open. 202 means every subscriber acknowledged the event, 400 and 413 that it will never
 * be accepted, 503 that a subscriber failed or there is none yet, so the sender should try again. The bus keeps nothing.
 */
export const openEventBus = async (path: string): Promise<EventBus & AsyncDisposable> => {
  const handlers = new Set<EventHandler>();

  const deliver = async (event: WinstonEvent): Promise<void> => {
    if (handlers.size === 0) throw new Error("No subscribers on the bus");
    // Let every handler finish before failing, so a retry never overlaps a running one.
    const results = await Promise.allSettled([...handlers].map((handler) => handler(event)));
    const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, `Subscribers failed: ${errors.map(String).join("; ")}`);
  };

  const handle = async (req: IncomingMessage): Promise<{ status: number; error?: string }> => {
    if (req.url !== "/events") return { status: 404, error: "Not found" };
    if (req.method !== "POST") return { status: 405, error: "Use POST" };
    const body = await readBody(req);
    if (body === undefined) return { status: 413, error: `Events are limited to ${MAX_BODY_BYTES} bytes` };
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return { status: 400, error: "Body is not JSON" };
    }
    const event = eventSchema.validate(value);
    if (!event.ok) {
      return { status: 400, error: event.errors.map((e) => `${e.path || "/"}: ${e.message}`).join("; ") };
    }
    try {
      await deliver(event.value);
      return { status: 202 };
    } catch (error) {
      log.error("event.delivery_failed", { key: `${event.value.source}:${event.value.id}`, error });
      return { status: 503, error: "Delivery failed" };
    }
  };

  const server = createServer((req, res) => {
    handle(req).then(
      ({ status, error }) => {
        // Closing also drops whatever is left of an oversized body.
        res.writeHead(status, { "content-type": "application/json", connection: "close" });
        res.end(JSON.stringify(error === undefined ? {} : { error }));
      },
      // Only reading the body can fail here: the sender is gone.
      () => res.destroy(),
    );
  });

  // A killed process leaves its socket file behind, which would block listening.
  await rm(path, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  await chmod(path, 0o600);

  return {
    subscribe: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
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
const readBody = async (req: IncomingMessage): Promise<string | undefined> => {
  const chunks: Buffer[] = [];
  let size = 0;
  // Without destroyOnReturn: false, leaving the loop early would cut the connection before the 413 is sent.
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};
