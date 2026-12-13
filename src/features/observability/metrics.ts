import { once } from "node:events";
import { readdir, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Gauge, Registry } from "@prometheus-io/client";
import { log } from "../../shared/log.ts";
import type { MetricsConfig } from "./config.ts";

/** Serves `GET /metrics` for Prometheus. Values are read when it asks, so nothing runs in between. */
export const startMetricsServer = async (
  { host, port }: MetricsConfig,
  dataDir: string,
): Promise<AsyncDisposable & { readonly port: number }> => {
  const registry = new Registry();
  registerDatabaseSize(registry, dataDir);

  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url?.split("?", 1)[0] !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    registry.metrics().then(
      (body) => res.writeHead(200, { "content-type": registry.contentType }).end(body),
      (error: unknown) => {
        log.warn("metrics.failed", { error });
        res.writeHead(500).end();
      },
    );
  });
  await once(server.listen(port, host), "listening");

  return {
    port: (server.address() as AddressInfo).port,
    [Symbol.asyncDispose]: async () => {
      const closed = once(server, "close");
      server.close();
      // A scraper keeps its connection open between scrapes.
      server.closeAllConnections();
      await closed;
    },
  };
};

/** Every SQLite database in `dataDir`, also those another process writes. */
const registerDatabaseSize = (registry: Registry, dataDir: string): void => {
  const size = new Gauge({
    name: "winston_database_size_bytes",
    help: "Size of a SQLite database on disk, write-ahead log included",
    labelNames: ["database"],
    registers: [],
    async collect() {
      const files = (await readdir(dataDir)).filter((name) => name.endsWith(".sqlite"));
      const sizes = await Promise.all(
        files.map(async (file) => {
          const path = join(dataDir, file);
          return { database: file, bytes: (await fileSize(path)) + (await fileSize(`${path}-wal`)) };
        }),
      );
      // Set together and after the reads, so a database that is gone disappears and overlapping scrapes agree.
      this.reset();
      for (const { database, bytes } of sizes) this.set({ database }, bytes);
    },
  });
  registry.registerMetric(size);
};

/** Zero for a missing file: SQLite removes the write-ahead log when the last connection closes. */
const fileSize = async (path: string): Promise<number> => {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
};
