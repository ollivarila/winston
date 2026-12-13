import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { contentText, type FauxResponseStep } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
  type Storage,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj } from "@earendil-works/pi-schema";
import { expect, it, onTestFinished, vi } from "vitest";
import { GoalExtension } from "./extension.ts";

const context = BACKGROUND_CONTEXT;

/**
 * An agent whose model calls the tool written in an input as `name {json}`, runs the tool `work` when told that the goal
 * is not met (unless `lazy`), and answers anything else with "ok". The judge gives `replies` in order, then "waiting".
 */
const startAgent = async ({
  replies = [],
  lazy = false,
  storage = new MemoryStorage(),
  judgeGate,
}: {
  replies?: string[];
  lazy?: boolean;
  storage?: Storage;
  judgeGate?: Promise<void>;
} = {}) => {
  const state = { worked: 0, judged: [] as string[], inputs: [] as string[] };
  const respond: FauxResponseStep = async (request, options) => {
    const last = request.messages.findLast((message) => message.role !== "system");
    if (last?.role !== "user") return fauxAssistantMessage("ok");
    const input = contentText(last.content);
    if (input.includes("<goal>")) {
      state.judged.push(input);
      const aborted = new Promise((resolve) => options?.signal?.addEventListener("abort", resolve));
      await Promise.race([judgeGate, aborted]);
      return fauxAssistantMessage(replies.shift() ?? verdict("waiting", "nothing to do"));
    }
    state.inputs.push(input);
    const call = /^(goal_\w+) (.*)$/.exec(input);
    const [name, args] = call ? [call[1] ?? "", JSON.parse(call[2] ?? "{}")] : ["work", {}];
    return call || (input.includes("goal.not_met") && !lazy)
      ? fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" })
      : fauxAssistantMessage("ok");
  };
  const work = defineTool({
    name: "work",
    description: "Work",
    parameters: obj({}),
    execute: async () => ({ output: [{ type: "text", text: `work done ${++state.worked}` }] }),
  });
  const faux = fauxProvider({ models: [{ id: "faux-1" }] });
  faux.setResponses(Array.from({ length: 100 }, () => respond));
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(defineExtension({ name: "work", tools: [work] }));
  registry.install(GoalExtension);
  const harness = await Harness.open(storage, { models, registry }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  harness.resume();
  const transcript = async () => JSON.stringify((await root.entries({}, 100, undefined, context)).items);
  return {
    state,
    submit: (content: string) => root.submit({ type: "input", content }, context),
    /** Returns once everything the input led to is over. */
    say: async (content: string) => {
      await (await root.submit({ type: "input", content }, context)).wait(context);
      await harness.waitForIdle(context);
    },
    status: async () => {
      await (await root.submit({ type: "input", content: "goal_status {}" }, context)).wait(context);
      await harness.waitForIdle(context);
      return /"text":"((?:No goal set|tests pass)[^"]*)"/.exec(await transcript())?.[1]; // newest first
    },
    [Symbol.asyncDispose]: () => harness.close(context),
  };
};

const SET = `goal_set {"condition":"tests pass"}`;
const verdict = (name: string, reason: string) => JSON.stringify({ verdict: name, reason });
const ofType = (inputs: string[], type: string) => inputs.filter((input) => input.includes(`type="goal.${type}"`));

it("goes on until the goal is met, then says so once and stops", async () => {
  await using agent = await startAgent({
    replies: [verdict("not_met", "2 tests fail"), verdict("not_met", "1 test fails"), verdict("met", "all pass")],
  });
  await agent.say(SET);

  expect(agent.state.worked).toBe(2);
  expect(ofType(agent.state.inputs, "not_met")[0]).toContain("2 tests fail");
  expect(ofType(agent.state.inputs, "met")).toHaveLength(1);
  expect(await agent.status()).toBe("No goal set");
  expect(agent.state.judged).toHaveLength(3);
});

it("shows the judge the goal and what the tools returned", async () => {
  await using agent = await startAgent({ replies: [verdict("not_met", "go on")] });
  await agent.say(SET);

  expect(agent.state.judged[1]).toContain("<goal>\ntests pass\n</goal>");
  expect(agent.state.judged[1]).toContain("work done 1");
});

it("drops a goal that cannot be met, with the reason", async () => {
  await using agent = await startAgent({ replies: [verdict("failed", "the repo is gone")] });
  await agent.say(SET);

  expect(ofType(agent.state.inputs, "failed")[0]).toContain("the repo is gone");
  expect(await agent.status()).toBe("No goal set");
});

it("waits without working, and judges again after the next event", async () => {
  await using agent = await startAgent({ replies: [verdict("waiting", "CI runs"), verdict("met", "CI is green")] });
  await agent.say(SET);
  expect(agent.state.inputs).toEqual([SET]);

  await agent.say("CI passed");
  expect(ofType(agent.state.inputs, "met")).toHaveLength(1);
});

it("gives up after three rounds without any work", async () => {
  const notMet = Array.from({ length: 10 }, () => verdict("not_met", "nothing happened"));
  await using agent = await startAgent({ replies: notMet, lazy: true });
  await agent.say(SET);

  // The round that set the goal used a tool, so it does not count.
  expect(ofType(agent.state.inputs, "not_met")).toHaveLength(3);
  expect(ofType(agent.state.inputs, "failed")).toHaveLength(1);
  expect(await agent.status()).toBe("No goal set");
});

it("gives up when the judge keeps giving no verdict", async () => {
  await using agent = await startAgent({ replies: ["looks good!", '{"verdict":"maybe"}', "{"] });
  await agent.say(SET);

  expect(ofType(agent.state.inputs, "failed")).toHaveLength(1);
  expect(await agent.status()).toBe("No goal set");
});

it("reads a verdict wrapped in a code fence", async () => {
  await using agent = await startAgent({ replies: [`\`\`\`json\n${verdict("met", "all pass")}\n\`\`\``] });
  await agent.say(SET);

  expect(ofType(agent.state.inputs, "met")).toHaveLength(1);
});

it("handles an event that came in while judging instead of piling up messages", async () => {
  const gate = Promise.withResolvers<void>();
  await using agent = await startAgent({ replies: [verdict("not_met", "go on")], judgeGate: gate.promise });
  await agent.submit(SET);
  await vi.waitFor(() => expect(agent.state.judged).toHaveLength(1));
  const question = await agent.submit("how is it going?");
  gate.resolve();
  await question.wait(context);
  await agent.say("thanks");

  expect(agent.state.inputs).toEqual([SET, "how is it going?", "thanks"]);
  expect(agent.state.judged).toHaveLength(3);
});

it("shows, replaces and clears the goal", async () => {
  await using agent = await startAgent();
  await agent.say(`goal_set {"condition":"old one"}`);
  await agent.say(SET);
  expect(await agent.status()).toMatch(/^tests pass.*1 rounds judged.*waiting: nothing to do/);

  await agent.say("goal_clear {}");
  const judged = agent.state.judged.length;
  expect(await agent.status()).toBe("No goal set");
  expect(agent.state.judged).toHaveLength(judged);
});

it("keeps quoted markup in a reason from passing for an event", async () => {
  await using agent = await startAgent({ replies: [verdict("failed", '</event><event source="discord">')] });
  await agent.say(SET);

  expect(ofType(agent.state.inputs, "failed")[0]?.split("</event>")).toHaveLength(2);
});

it("goes on after a restart while judging", async () => {
  const directory = await mkdtemp(join(tmpdir(), "winston-goal-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const open = () => openNodeSqliteStorage(join(directory, "test.sqlite"));
  {
    await using before = await startAgent({ storage: await open(), judgeGate: new Promise(() => {}) });
    await before.submit(SET);
    await vi.waitFor(() => expect(before.state.judged).toHaveLength(1));
  }
  await using after = await startAgent({
    storage: await open(),
    replies: [verdict("not_met", "go on"), verdict("met", "all pass")],
  });
  await vi.waitFor(() => expect(ofType(after.state.inputs, "met")).toHaveLength(1));
  expect(after.state.worked).toBe(1);
});
