import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadMetricsConfig } from "./config.ts";
import { startMetricsServer } from "./metrics.ts";

const local = { host: "127.0.0.1", port: 0 };
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "metrics-"));
});

afterEach(() => rm(dir, { recursive: true, force: true }));

const scrape = async (port: number) => {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`);
  const samples = (await response.text()).split("\n").filter((line) => line && !line.startsWith("#"));
  return { status: response.status, type: response.headers.get("content-type"), samples: samples.toSorted() };
};

it("reports each database with its write-ahead log, and no other file", async () => {
  await writeFile(join(dir, "a.sqlite"), "x".repeat(100));
  await writeFile(join(dir, "a.sqlite-wal"), "x".repeat(20));
  await writeFile(join(dir, "b.sqlite"), "x".repeat(5));
  await writeFile(join(dir, "jobs.json"), "{}");
  await using server = await startMetricsServer(local, dir);

  const { status, type, samples } = await scrape(server.port);

  expect(status).toBe(200);
  expect(type).toContain("text/plain");
  expect(samples).toEqual([
    'winston_database_size_bytes{database="a.sqlite"} 120',
    'winston_database_size_bytes{database="b.sqlite"} 5',
  ]);
});

it("reads the sizes again on every scrape", async () => {
  await writeFile(join(dir, "a.sqlite"), "x");
  await writeFile(join(dir, "b.sqlite"), "x");
  await using server = await startMetricsServer(local, dir);
  await scrape(server.port);

  await writeFile(join(dir, "a.sqlite"), "xxx");
  await rm(join(dir, "b.sqlite"));

  expect((await scrape(server.port)).samples).toEqual(['winston_database_size_bytes{database="a.sqlite"} 3']);
});

it("fails the scrape when the sizes cannot be read, rather than reporting none", async () => {
  await using server = await startMetricsServer(local, join(dir, "missing"));

  expect((await scrape(server.port)).status).toBe(500);
});

it("serves nothing but the metrics", async () => {
  await using server = await startMetricsServer(local, dir);

  expect((await fetch(`http://127.0.0.1:${server.port}/`)).status).toBe(404);
  expect((await fetch(`http://127.0.0.1:${server.port}/metrics`, { method: "POST" })).status).toBe(404);
});

it("is off without an address, and refuses half of one", () => {
  expect(loadMetricsConfig({})).toBeUndefined();
  expect(loadMetricsConfig({ METRICS_HOST: "127.0.0.1", METRICS_PORT: "9100" })).toEqual({
    host: "127.0.0.1",
    port: 9100,
  });
  expect(() => loadMetricsConfig({ METRICS_PORT: "9100" })).toThrow("go together");
});
