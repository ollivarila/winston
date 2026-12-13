import { defineExtension, defineTool, type Extension, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { EventPublisher } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { Speech } from "./speech.ts";
import type { Utterance, VoiceRoom } from "./voice-room.ts";

/**
 * Producer: publishes what people say in the voice channel as `discord.voice` events, in the order they finished
 * saying it. Speech that cannot be transcribed or published is logged and dropped: an answer much later would be no use.
 */
export const startVoiceReceiver = (
  room: Pick<VoiceRoom, "listen">,
  speech: Pick<Speech, "transcribe">,
  publisher: EventPublisher,
): void => {
  const publish = async ({ author, startedAt }: Utterance, transcript: Promise<string>): Promise<void> => {
    const text = await transcript;
    if (text === "") return;
    await publisher.publish({
      id: `voice-${author.id}-${startedAt.getTime()}`,
      source: "discord",
      type: "discord.voice",
      time: startedAt.toISOString(),
      data: { author, text },
    });
  };

  let last: Promise<void> = Promise.resolve();
  room.listen((utterance) => {
    // Transcribed at once, published in turn.
    const transcript = speech.transcribe(utterance.pcm);
    transcript.catch(() => {});
    last = last
      .then(() => publish(utterance, transcript))
      .catch((error: unknown) => log.error("voice.not_heard", { error }));
  });
};

/** Lets the agent talk in the voice channel. */
export const createVoiceExtension = (
  room: Pick<VoiceRoom, "occupied" | "play">,
  speech: Pick<Speech, "synthesize">,
): Extension =>
  defineExtension({
    name: "discord-voice",
    tools: [
      defineTool({
        name: "voice_say",
        description:
          "Say something out loud in the Discord voice channel. Waits while they talk, and returns when it has been said.",
        parameters: obj({ text: str({ minLength: 1, maxLength: 1000, description: "Exactly the words to speak" }) }),
        // Not replay-safe: after a restart the moment has passed.
        execute: async ({ text }, _api, context) => {
          if (!room.occupied()) throw new Error("Nobody is in the voice channel. Use discord_send.");
          // He waits for them to finish; if it could not be said at all, the turn knows why.
          if (!(await room.play(await speech.synthesize(text, context.abortSignal)))) {
            throw new Error("Not said: the voice channel was in the way. What they say comes as the next event.");
          }
          return { output: [{ type: "text", text: "Said" }] };
        },
      }),
    ],
    sections: [
      section(
        "discord-voice",
        () =>
          `discord.voice events are people talking to you on a call, transcribed, so expect misheard words; ignore noise.
Answer with voice_say, not discord_send. The terse style does not apply there: talk like a person, in one to three short full sentences, in their language.
Only speakable words: no markdown, links, code or ids. Send those with discord_send and say you did.
They wait in silence, so before anything slower than a quick lookup say in a few words what you will do, then hand long work to a subagent.`,
      ),
    ],
  });
