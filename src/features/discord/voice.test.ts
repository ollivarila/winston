import { Readable } from "node:stream";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { createVoiceExtension, startVoiceReceiver } from "./voice.ts";
import type { Utterance } from "./voice-room.ts";

const context = BACKGROUND_CONTEXT;
const author = { id: "u", username: "someone" };

/** A receiver whose transcripts are what was said, in the order `transcribe` settles them. */
const startReceiver = (transcribe: (said: string) => Promise<string>) => {
  const listeners: ((utterance: Utterance) => void)[] = [];
  const events: WinstonEvent[] = [];
  startVoiceReceiver(
    { listen: (listener) => void listeners.push(listener) },
    { transcribe: (pcm) => transcribe(pcm.toString()) },
    { publish: async (event) => void events.push(event) },
  );
  let at = 0;
  const say = (text: string) => listeners[0]?.({ author, startedAt: new Date((at += 1000)), pcm: Buffer.from(text) });
  return { say, events, texts: () => events.map(({ data }) => (data as { text: string }).text) };
};

it("publishes what someone said", async () => {
  const { say, events } = startReceiver(async (said) => said);
  say("hello");
  await vi.waitFor(() =>
    expect(events).toEqual([
      {
        id: "voice-u-1000",
        source: "discord",
        type: "discord.voice",
        time: "1970-01-01T00:00:01.000Z",
        data: { author, text: "hello" },
      },
    ]),
  );
});

it("keeps the order when a later transcript is ready first", async () => {
  const { say, texts } = startReceiver(async (said) => {
    if (said === "first") await new Promise((done) => setTimeout(done, 20));
    return said;
  });
  say("first");
  say("second");
  await vi.waitFor(() => expect(texts()).toEqual(["first", "second"]));
});

it("skips noise and speech that could not be transcribed", async () => {
  const { say, texts } = startReceiver(async (said) => {
    if (said === "broken") throw new Error("down");
    return said === "cough" ? "" : said;
  });
  for (const said of ["broken", "cough", "hello"]) say(said);
  await vi.waitFor(() => expect(texts()).toEqual(["hello"]));
});

/** What the agent is told after calling voice_say. */
const voiceSay = async (room: Parameters<typeof createVoiceExtension>[0]): Promise<string> => {
  const faux = fauxProvider();
  let result = "";
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("voice_say", { text: "Hi" }), { stopReason: "toolUse" }),
    async (request) => {
      result = JSON.stringify(request.messages.at(-1));
      return fauxAssistantMessage("done");
    },
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(createVoiceExtension(room, { synthesize: async (text) => Readable.from([Buffer.from(text)]) }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  await (await root.submit({ type: "input", content: "go" }, context)).wait(context);
  await harness.close(context);
  return result;
};

it("tells the agent whether it was heard to the end", async () => {
  expect(await voiceSay({ occupied: () => true, play: async () => true })).toContain("Said");
  expect(await voiceSay({ occupied: () => true, play: async () => false })).toContain("Interrupted");
});

it("says nothing into an empty channel", async () => {
  const play = vi.fn(async () => true);
  expect(await voiceSay({ occupied: () => false, play })).toContain("Nobody is in the voice channel");
  expect(play).not.toHaveBeenCalled();
});
