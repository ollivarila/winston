import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createMemoryExtension } from "./extension.ts";
import { memoriesPath, openMemories } from "./memories.ts";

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
  await memories.set({ name: "big", text: "x".repeat(7_900) });
  await expect(memories.set({ name: "more", text: "y".repeat(200) })).rejects.toThrow("Memory full");
  await memories.set({ name: "big", text: "short" });
  await memories.set({ name: "more", text: "y".repeat(200) });
  expect(memories.list().map(({ name }) => name)).toEqual(["big", "more"]);
});

const context = BACKGROUND_CONTEXT;

/** An agent whose model calls the tool written in an input as `name {json}`, and answers anything else with "ok". */
const startAgent = async () => {
  /** What the model got in its last request. */
  let prompt = "";
  let messages = "";
  const faux = fauxProvider();
  faux.setResponses(
    Array.from({ length: 100 }, () => (request) => {
      prompt = JSON.stringify(request.messages.filter(({ role }) => role === "system"));
      messages = JSON.stringify(request.messages.filter(({ role }) => role !== "system"));
      const last = request.messages.findLast(({ role }) => role !== "system");
      const call = last?.role === "user" ? /^(memory_\w+) (.*)$/.exec(contentText(last.content)) : null;
      if (!call) return fauxAssistantMessage("ok");
      return fauxAssistantMessage(fauxToolCall(call[1] ?? "", JSON.parse(call[2] ?? "")), { stopReason: "toolUse" });
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(createMemoryExtension(await openMemories(path)));
  const settings = { compaction: { keepRecentTokens: 1 } };
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  return {
    say: async (content: string) => {
      await (await root.submit({ type: "input", content }, context)).wait(context);
      return { prompt, messages };
    },
    compact: async () => {
      await harness.waitForTask(await root.compact(undefined, context), context);
      await root.waitForIdle(context);
    },
    [Symbol.asyncDispose]: () => harness.close(context),
  };
};

it("lets the agent save a memory, see it and remove it", async () => {
  await using agent = await startAgent();
  expect((await agent.say('memory_set {"name":"editor","text":"Uses helix"}')).prompt).toContain("editor: Uses helix");
  await agent.say('memory_remove {"name":"editor"}');
  expect((await openMemories(path)).list()).toEqual([]);
});

it("keeps memories in the prompt when the conversation is compacted", async () => {
  await using agent = await startAgent();
  await agent.say('memory_set {"name":"editor","text":"Uses helix"}');
  await agent.say("something said once");
  await agent.say("something else");
  await agent.compact();
  const { prompt, messages } = await agent.say("which editor?");
  // The messages that saved it are gone, so it can only come from the prompt.
  expect(messages).not.toContain("something said once");
  expect(messages).not.toContain("Uses helix");
  expect(prompt).toContain("editor: Uses helix");
});

it("gives a new conversation the memories of an earlier one", async () => {
  await (await openMemories(path)).set({ name: "editor", text: "Uses helix" });
  await using agent = await startAgent();
  expect((await agent.say("hi")).prompt).toContain("editor: Uses helix");
});
