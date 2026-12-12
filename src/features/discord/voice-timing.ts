import type { Context } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type ConversationId,
  type ConversationView,
  type EntryId,
  type Observation,
  type Observer,
} from "@earendil-works/pi-durable";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { Speech } from "./speech.ts";
import type { Utterance, VoiceRoom } from "./voice-room.ts";

/** Past this the agent is not answering at all; the turn is logged with the stages it got to. */
const MAX_ANSWER_MS = 180_000;

/** What a turn is timed with: the conversation the agent answers in, and where the events go. */
export type TimingPorts = {
  /** As the receiver publishes, so the turn can be named like its event. */
  readonly publisher: Pick<EventPublisher, "publish">;
  /** The agent's conversation, which takes the turn up, and the harness's watch of it. */
  readonly conversation: TimingConversation;
  /** For watching the conversation. */
  readonly context: Context;
};

/** The conversation as the timing watches it: `observeConversation` is the harness's. */
export type TimingConversation = {
  readonly id: ConversationId;
  observeConversation: (
    ...args: [ConversationId, Observer<ConversationView>, Context]
  ) => Promise<Observation<ConversationView>>;
};

/**
 * A turn, from the end of what someone said until the answer to it was said, with when each of its stages ended:
 * `publishedMs` when its transcript went to the agent, `answeredMs` when the agent answered, `synthesizingMs` when the
 * answer was audio, and `sendingMs` when that audio was said, or was talked over.
 */
type Turn = {
  readonly event: string;
  readonly heardMs: number;
  publishedMs?: number;
  answeredMs?: number;
  synthesizingMs?: number;
  sendingMs?: number;
  /** Whether the answer was said to the end, or someone talked over it. */
  interrupted?: boolean;
  /** Resolves once the turn is logged, or let go. */
  readonly done: Promise<void>;
  finish(): void;
};

/**
 * Times each voice turn and logs it as one `voice.turn`:
 *
 * - `transcriptionMs`: until its transcript went to the agent;
 * - `modelMs`: from its publication until the agent answered it, as its conversation shows;
 * - `synthesisMs`: until the answer was audio;
 * - `sendMs`: until that audio was said, or someone talked over it;
 * - `totalMs`: from the end of what was said until then;
 * - `interrupted`, when someone talked over the answer.
 *
 * A stage nobody saw is left out. Only durations and the event's id are logged, never what was said.
 *
 * A voice turn is what the receiver does with an utterance and what the agent says back through `voice_say`, so this
 * watches both from the side, through the same interface: the room is heard and played, the speech is passed through,
 * and the conversation is watched. It takes the room's only listener.
 */
export const measureVoiceTurns = (
  room: Pick<VoiceRoom, "listen" | "play">,
  speech: Pick<Speech, "synthesize">,
  { conversation, context, publisher }: TimingPorts,
): Disposable & { readonly settled: () => Promise<void> } => {
  const turns: Turn[] = [];
  let answering: Turn | undefined;
  let lastAnswer: EntryId | undefined;

  const observer = (): Observer<ConversationView> => ({
    advance: (call) => {
      if (call.kind === "value") answered(call.value);
    },
    end: () => {},
  });

  const observation = conversation.observeConversation(conversation.id, observer(), context);

  /** The agent answers the oldest turn without one: it takes turns up in the order they were published. */
  const answered = ({ entries }: ConversationView): void => {
    const newest = entries.findLast((entry) => entry.kind === AssistantEntry.kind);
    if (newest === undefined || newest.id === lastAnswer) return;
    lastAnswer = newest.id;
    answering ??= turns.find((turn) => turn.answeredMs === undefined && turn.sendingMs === undefined);
    if (answering !== undefined) answering.answeredMs = Date.now();
  };

  /** The answer is made into audio right after the agent writes it, by the voice tool. */
  const synthesize = speech.synthesize;
  speech.synthesize = async (text, signal) => {
    const audio = await synthesize(text, signal);
    if (answering !== undefined) answering.synthesizingMs = Date.now();
    return audio;
  };

  const play = room.play;
  room.play = async (audio) => {
    const turn = answering !== undefined && answering.sendingMs === undefined ? answering : undefined;
    const said = await play(audio);
    if (turn !== undefined) {
      turn.sendingMs = Date.now();
      turn.interrupted = !said;
      turn.finish();
    }
    return said;
  };

  room.listen((utterance) => {
    const turn = heard(`voice-${utterance.author.id}-${utterance.startedAt.getTime()}`);
    turns.push(turn);
    publisher.publish(published(turn, utterance)).catch((error: unknown) => {
      log.warn("voice.turn_dropped", { eventId: turn.event, error });
      turn.finish();
    });
    // Also when nothing answers it: the turn shows up with the stages it got to.
    void Promise.race([turn.done, delay(MAX_ANSWER_MS)]).then(() => turn.finish());
  });

  return {
    [Symbol.dispose]: () => void observation.then(({ detach }) => detach()),
    settled: () => Promise.all(turns.map(({ done }) => done)).then(() => {}),
  };
};

/** A turn as someone finishes saying it; it is logged once, from its end. */
const heard = (event: string): Turn => {
  const finish = (): void => {
    if (turn.finish !== finish) return;
    turn.finish = noop;
    ends(turn, Date.now());
    settled.resolve();
  };
  /** The end of the turn, once it is over. */
  const settled = promise();
  const heardMs = Date.now();
  const turn: Turn = {
    event,
    heardMs,
    publishedMs: heardMs,
    done: settled.promise,
    finish,
  };
  return turn;
};

/** What a turn's `finish` becomes once it is logged. */
const noop = (): void => {};

/** A promise and the function that settles it. */
const promise = (): { readonly promise: Promise<void>; resolve(): void } => {
  let done: () => void;
  return { promise: new Promise<void>((resolve) => (done = resolve)), resolve: () => done() };
};

/** Resolves after `ms`. */
const delay = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Logs the turn with the stages it got to, and how long it took up to `endMs`. */
const ends = (turn: Turn, endMs: number): void =>
  log.info("voice.turn", {
    eventId: turn.event,
    ...timings(turn),
    totalMs: endMs - turn.heardMs,
    interrupted: turn.interrupted,
  });

/** The stages the turn got to, each from the end of the one before it. */
const timings = ({ heardMs, publishedMs, answeredMs, synthesizingMs, sendingMs }: Turn): Timings => ({
  transcriptionMs: publishedMs === undefined ? undefined : publishedMs - heardMs,
  modelMs: publishedMs === undefined || answeredMs === undefined ? undefined : answeredMs - publishedMs,
  synthesisMs: answeredMs === undefined || synthesizingMs === undefined ? undefined : synthesizingMs - answeredMs,
  sendMs: synthesizingMs === undefined || sendingMs === undefined ? undefined : sendingMs - synthesizingMs,
});

/** How long each stage of a turn took, in milliseconds; a stage nobody saw is absent. */
type Timings = {
  readonly transcriptionMs?: number;
  readonly modelMs?: number;
  readonly synthesisMs?: number;
  readonly sendMs?: number;
};

/** The event the agent gets for the turn, as the receiver publishes it, so that the logs name the turn the same. */
const published = (turn: Turn, utterance: Utterance): WinstonEvent => ({
  id: turn.event,
  source: "discord",
  type: "discord.voice",
  time: utterance.startedAt.toISOString(),
  data: { author: utterance.author },
});
