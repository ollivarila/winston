import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";

/**
 * Publishes to the bus of the agent process, through its socket. While nothing listens there, e.g. during a deploy, `publish` keeps
 * trying for `waitMs`; any other failure rejects at once.
 */
export const createEventPublisher = (path: string, { waitMs = 30_000 } = {}): EventPublisher => ({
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
          else reject(new Error(`Event bus answered ${res.statusCode}: ${Buffer.concat(chunks).toString("utf8")}`));
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
