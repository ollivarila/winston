import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { TranscriptExtension } from "./extension.ts";

const context = BACKGROUND_CONTEXT;

/** An agent whose model calls the tool written in an input as `name {json}`, and answers anything else with "ok". */
const startAgent = async () => {
  /** What the model got in its last request, without the prompt. */
  let seen = "";
  let result = "";
  const faux = fauxProvider();
  faux.setResponses(
    Array.from({ length: 200 }, () => (request) => {
      const messages = request.messages.filter(({ role }) => role !== "system");
      seen = JSON.stringify(messages);
      const last = messages.at(-1);
      if (last?.role === "toolResult") result = contentText(last.content);
      const call = last?.role === "user" ? /^(\w+) (\{.*\})$/.exec(contentText(last.content)) : null;
      if (!call) return fauxAssistantMessage("ok");
      return fauxAssistantMessage(fauxToolCall(call[1] ?? "", JSON.parse(call[2] ?? "")), { stopReason: "toolUse" });
    }),
  );
  const send = defineTool({
    name: "send",
    description: "Send a message",
    parameters: obj({ text: str() }),
    execute: async () => ({ output: [{ type: "text", text: "delivered as message-77" }] }),
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(defineExtension({ name: "send", tools: [send] }));
  registry.install(TranscriptExtension);
  const settings = { compaction: { keepRecentTokens: 1 } };
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  const say = async (content: string) => {
    await (await root.submit({ type: "input", content }, context)).wait(context);
    await harness.waitForIdle(context);
  };
  /** The result of a tool call. */
  const call = async (name: string, args: object) => {
    await say(`${name} ${JSON.stringify(args)}`);
    return result;
  };
  return {
    say,
    call,
    search: (query: string, before?: number) =>
      call("transcript_search", { query, ...(before === undefined ? {} : { before }) }),
    seen: () => seen,
    compact: async () => {
      await harness.waitForTask(await root.compact(undefined, context), context);
      await harness.waitForIdle(context);
    },
    [Symbol.asyncDispose]: () => harness.close(context),
  };
};

const ids = (result: string) => [...result.matchAll(/^#(\d+) /gm)].map(([, id]) => Number(id));

it("finds what compaction removed from the context", async () => {
  await using agent = await startAgent();
  await agent.say("The router password hint is Blue Heron");
  await agent.say("Something else");
  await agent.compact();
  await agent.say("And now?");
  expect(agent.seen()).not.toContain("Blue Heron");

  expect(await agent.search("blue heron")).toContain("[input] The router password hint is Blue Heron");
});

it("finds what the agent sent with a tool, and what the tool answered", async () => {
  await using agent = await startAgent();
  await agent.call("send", { text: 'He said "use\nhelix"' });

  expect(await agent.search('said "use helix"')).toContain("[you called send]");
  expect(await agent.search("message-77")).toContain("[result of send] delivered as message-77");
});

it("does not find its own searches", async () => {
  await using agent = await startAgent();
  await agent.say("The code word is heron");
  await agent.search("heron");
  const found = await agent.search("heron");

  // The inputs of this test ask for the search in words, and those are found; the calls and their results are not.
  expect(found).not.toContain("you called transcript_search");
  expect(found).not.toContain("result of transcript_search");
});

it("says when nothing is found", async () => {
  await using agent = await startAgent();
  await agent.say("hello there");
  const hello = ids(await agent.search("hello there")).at(-1) ?? 0;

  // Before the input that asks for the search, which has the word too.
  expect(await agent.search("heron", hello + 1)).toBe("Nothing found.");
  expect(await agent.search("hello", hello + 1)).toContain("[input] hello there");
});

it("shows the newest first, and goes on where it stopped without gaps or repeats", async () => {
  await using agent = await startAgent();
  for (let i = 1; i <= 25; i++) await agent.say(`heron number ${i}.`);

  const first = await agent.search("heron number");
  const before = Number(/before=(\d+)/.exec(first)?.[1]);
  const second = await agent.search("heron number", before);

  const numbers = [first, second].flatMap((result) =>
    [...result.matchAll(/heron number (\d+)\./g)].map(([, number]) => Number(number)),
  );
  expect(numbers).toEqual(Array.from({ length: 25 }, (_, i) => 25 - i));
  expect(second).not.toContain("before=");
});

it("shows only the part of a long entry around the match", async () => {
  await using agent = await startAgent();
  await agent.say(`${"a ".repeat(5_000)}heron${" b".repeat(5_000)}`);
  const found = await agent.search("a heron b");

  expect(found).toContain("a heron b");
  expect(found).toContain("[input] …");
  expect(found.length).toBeLessThan(1_500);
});

it("reads an entry with what was around it, in order", async () => {
  await using agent = await startAgent();
  await agent.say("first question");
  await agent.say("the heron question");
  await agent.say("last question");
  const id = ids(await agent.search("the heron question")).at(-1);
  const read = await agent.call("transcript_read", { id });

  const places = ["first question", "the heron question", "last question"].map((part) => read.indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual(places.toSorted((a, b) => a - b));
  expect(ids(read)).toEqual([...new Set(ids(read))]);
});

it("refuses to read an entry that does not exist", async () => {
  await using agent = await startAgent();
  expect(await agent.call("transcript_read", { id: 999_999 })).toContain("No entry 999999");
});
