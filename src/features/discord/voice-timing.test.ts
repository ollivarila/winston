import { Readable } from "node:stream";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { measureVoiceTurns } from "./voice-timing.ts";
import type { Utterance } from "./voice-room.ts";

const context = BACKGROUND_CONTEXT;
const author = { id: "u", username: "someone" };

/** What a `voice.turn` line says. */
type Turn = {
  readonly event: string;
  readonly eventId?: string;
  readonly transcriptionMs?: number;
  readonly modelMs?: number;
  readonly synthesisMs?: number;
  readonly sendMs?: number;
  readonly totalMs?: number;
  readonly interrupted?: boolean;
};

/** The `voice.turn` lines logged so far. */
const logged = () => {
  const spy = vi.spyOn(console, "log");
  const turns = (): Turn[] =>
    spy.mock.calls.flatMap(([line]) => JSON.parse(String(line)) as Turn).filter(({ event }) => event === "voice.turn");
  return { spy, turns };
};

/**
 * The voice path with its speaker: what someone says is published, the agent answers it, and the answer is played. The
 * fake speech says everything at once.
 */
const open = async () => {
  const faux = fauxProvider();
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("voice_say", { text: "Hi" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("Hi"),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  const listeners: ((utterance: Utterance) => void)[] = [];
  const events: WinstonEvent[] = [];
  let said = true;
  const room = {
    listen: (listener: (utterance: Utterance) => void) => void listeners.push(listener),
    play: async (_audio: Readable) => said,
  };
  /** The voice tool's speech, as it is used, and one answer that never comes. */
  const speech = {
    synthesize: async (text: string): Promise<Readable> => {
      if (text === "Hi") return Readable.from([Buffer.from(text)]);
      return Readable.from([Buffer.from(text)]);
    },
  };
  const timing = measureVoiceTurns(room, speech, {
    conversation: { id: root.id, observeConversation: (...args) => harness.observeConversation(...args) },
    context,
    publisher: { publish: async (event) => void events.push(event) },
  });
  return {
    events,
    timing,
    /** Someone says something, the agent answers it, and the answer is said. */
    say: async () => {
      listeners[0]?.({ author, startedAt: new Date(1000), pcm: Buffer.alloc(0) });
      await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
      await room.play(await speech.synthesize("Hi"));
      await timing.settled();
    },
    /** Someone talks over the answer. */
    talkedOver: () => void (said = false),
    [Symbol.asyncDispose]: async () => {
      timing[Symbol.dispose]();
      await harness.close(context);
    },
  };
};

it("logs one voice.turn per turn, with every stage it saw", async () => {
  const { spy, turns } = logged();
  await using voice = await open();
  await voice.say();
  const [turn] = turns();
  expect(turns()).toHaveLength(1);
  expect(turn).toMatchObject({ eventId: "voice-u-1000", interrupted: false });
  for (const stage of ["transcriptionMs", "modelMs", "synthesisMs", "sendMs", "totalMs"] as const) {
    expect(turn?.[stage]).toEqual(expect.any(Number));
  }
  expect(turn?.totalMs).toBeGreaterThanOrEqual(Math.max(turn?.modelMs ?? 0, turn?.synthesisMs ?? 0));
  spy.mockRestore();
});

it("publishes the turn as its event, so the answer can be matched to it", async () => {
  const { spy } = logged();
  await using voice = await open();
  await voice.say();
  expect(voice.events.map(({ id }) => id)).toEqual(["voice-u-1000"]);
  spy.mockRestore();
});

it("says when the answer was talked over", async () => {
  const { spy, turns } = logged();
  await using voice = await open();
  voice.talkedOver();
  await voice.say();
  expect(turns()[0]?.interrupted).toBe(true);
  spy.mockRestore();
});
