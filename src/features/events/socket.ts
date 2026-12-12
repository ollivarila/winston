import { chmod, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, request } from "node:http";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { JsonValue } from "@earendil-works/chord/json";
import { compile, obj, opt, str, unsafe } from "@earendil-works/pi-schema";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";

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
 * Lets other processes publish: `POST /events` with one event as JSON, over HTTP on a Unix socket only this user can
 * open. 202 means the event was published, 400 and 413 that it never will be, 503 that the sender should try again.
 */
export const startEventSocket = async (path: string, publisher: EventPublisher): Promise<AsyncDisposable> => {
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
      await publisher.publish(event.value);
      return { status: 202 };
    } catch (error) {
      log.error("event.publish_failed", { key: `${event.value.source}:${event.value.id}`, error });
      return { status: 503, error: "Publishing failed" };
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

/**
 * Publishes to another process's event socket. While nothing listens there, e.g. during a deploy, `publish` keeps
 * trying for `waitMs`; any other failure rejects at once.
 */
export const createSocketPublisher = (path: string, { waitMs = 30_000 } = {}): EventPublisher => ({
  publish: async (event) => {
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        return await post(path, event);
      } catch (error) {
        if (!isNotListening(error) || Date.now() >= deadline) throw error;
        await sleep(Math.min(500, waitMs));
      }
    }
  },
});

const isNotListening = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ECONNREFUSED");

const post = (socketPath: string, event: WinstonEvent): Promise<void> =>
  new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(event));
    const req = request(
      {
        socketPath,
        path: "/events",
        method: "POST",
        headers: { "content-type": "application/json", "content-length": body.length },
        agent: false,
        signal: AbortSignal.timeout(30_000),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          if (res.statusCode === 202) resolve();
          else reject(new Error(`Event socket answered ${res.statusCode}: ${Buffer.concat(chunks).toString("utf8")}`));
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
