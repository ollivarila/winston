import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MAX_TOTAL_CHARS, memoriesPath, openMemories } from "./memories.ts";

let dir: string;
let path: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "winston-"));
  path = memoriesPath(dir);
});
afterEach(() => rm(dir, { recursive: true }));

it("keeps memories across restarts, replacing by name", async () => {
  const memories = await openMemories(path);
  // Not awaited one by one: the agent may save several in parallel.
  await Promise.all([
    memories.set({ name: "editor", text: "Uses vim" }),
    memories.set({ name: "style", text: "Terse" }),
    memories.set({ name: "editor", text: "Uses helix" }),
  ]);
  expect(await memories.remove("style")).toBe(true);
  expect(await memories.remove("style")).toBe(false);
  expect((await openMemories(path)).list()).toEqual([{ name: "editor", text: "Uses helix" }]);
});

it("refuses a memory that does not fit, and still takes one that does", async () => {
  const memories = await openMemories(path);
  await memories.set({ name: "big", text: "x".repeat(MAX_TOTAL_CHARS - 100) });
  await expect(memories.set({ name: "more", text: "y".repeat(200) })).rejects.toThrow("Memory full");
  await memories.set({ name: "big", text: "short" });
  await memories.set({ name: "more", text: "y".repeat(200) });
  expect(memories.list().map(({ name }) => name)).toEqual(["big", "more"]);
});
