import type { Buffer } from "node:buffer";
import type { Context } from "@earendil-works/chord/context";
import { AssistantEntry, type ConversationId, type ConversationView, type EntryId, type Observation, type Observer } from "@earendil-works/pi-durable";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { Utterance, VoiceRoom } from "./voice-room.ts";

/** The conversation as the timing sees it: `observeConversation` is the harness's. */
export type TimingConversation = {
  readonly id: ConversationId;
  observeConversation: (...args: [ConversationId, Observer<ConversationView>, Context]) => Promise<Observation<ConversationView>>;
};

/** The pieces a voice turn goes through, watched from the side: what the room and the voice tool use. */
export type TimingPorts = {
  /** The agent's conversation, which takes the turn up. */
  readonly conversation: TimingConversation;
  /** As the receiver publishes, so a turn is timed from when the agent can see it. */
  readonly publisher: Pick<EventPublisher, "publish">;
  /** The speech synthesis the voice tool calls, as a pass-through: the answer's audio. */
  readonly synthesize: <T>(text: string, make: () => Promise<T>) => Promise<T>;
  /** How long a stream of `SPOKEN_RATE` PCM plays, so an answer's playback is told apart from any other. */
  readonly playMs: (pcm: Buffer) => number;
  /** For watching the conversation. */
  readonly context: Context;
};

/** What someone said, and how far the answer to it has come. */
type Turn = {
  /** When it was said, or rather when this saw it: nobody tells when they started. */
  readonly heardMs: number;
  /** The event's id: what the agent gets for it, and what the log names the turn by. */
  readonly event: string;
  /** When it was published: the agent answers from then. */
  readonly publishedMs: number;
  /** How long the answer is expected to play: what tells its playback from any other. */
  audioMs: number;
  answeredMs?: number;
  synthesizingMs?: number;
  sendingMs?: number;
  /** Resolves once the turn was logged, or let go. */
  readonly done: Promise<void>;
  finish(): void;
};

/**
 * Times each voice turn from what someone said until the answer was said out loud, and logs it as one `voice.turn`:
 *
 * - `transcriptionMs`: until its transcript was published for the agent;
 * - `modelMs`: from there until the agent answered it, as seen in its conversation;
 * - `synthesisMs`: until the answer was audio;
 * - `sendMs`: until that audio was said, or someone talked over it;
 * - `totalMs`: from what was said until then.
 *
 * A stage nobody saw is left out, and a turn nothing answers in time is dropped. Only durations and the id of the event
 * are logged, never what was said.
 *
 * A voice turn is what `startVoiceReceiver` does with an utterance and what the agent says back through `voice_say`, so
 * this watches both from the side, through the same interfaces: `room.listen` and `room.play` on the channel, the
 * synthesis the tool calls, and the conversation. Takes the room's only listener.
 */
export const measureVoiceTurns = (
  room: Pick<VoiceRoom, "listen" | "play">,
  { conversation, context, publisher, playMs, synthesize }: TimingPorts,
): Disposable & { readonly settled: () => Promise<void> } => {
  const turns: Turn[] = [];
  let answering: Turn | undefined;
  let lastAnswer: EntryId | undefined;

  const observation = conversation.observeConversation(
    conversation.id,
    {
      advance: (call) => {
        if (call.kind === "value") answered(call.value);
      },
      end: () => {},
    },
    context,
  );

  const heard = (utterance: Utterance): void => {
    const turn = opened(`voice-${utterance.author.id}-${utterance.startedAt.getTime()}`);
    turns.push(turn);
    publisher.publish(published(turn, utterance));
  };

  /** The agent answers the newest turn without one: it takes turns up in the order they were published. */
  const answered = ({ entries }: ConversationView): void => {
    const newest = entries.findLast((entry) => entry.kind === AssistantEntry.kind);
    if (newest === undefined || newest.id === lastAnswer) return;
    lastAnswer = newest.id;
    answering ??= turns.findLast((turn) => turn.answeredMs === undefined && turn.sendingMs === undefined);
    if (answering !== undefined) answering.answeredMs = Date.now();
  };

  room.listen((utterance) => heard(utterance));

  return {
    [Symbol.dispose]: () => void observation.then(({ detach }) => detach()),
    settled: () => Promise.all(turns.map(({ done }) => done)).then(() => {}),
  };
};

/** A turn as someone starts it. */
const opened = (event: string): Turn => {
  let finish = (): void => {};
  const heardMs = Date.now();
  const done = new Promise<void>((resolve) => (finish = resolve));
  return { heardMs, event, publishedMs: heardMs, audioMs: 0, done, finish };
};

/** The turn's event, as the receiver publishes it: the agent gets the same id, so the logs can tell turns apart. */
const published = (turn: Turn, utterance: Utterance): WinstonEvent => ({
  id: turn.event,
  source: "discord",
  type: "discord.voice",
  time: utterance.startedAt.toISOString(),
  data: { author: utterance.author },
});
