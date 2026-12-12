import { type Context, withAbortSignal } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import type { ConversationHandle, EntryRecord, Storage } from "@earendil-works/pi-durable";
import type { WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { EventBus } from "./bus.ts";

export type EventRouter = {
  /** Resolves once every reaction started so far has settled and been logged. */
  settled(): Promise<void>;
  /** Unsubscribes and stops waiting on running reactions. */
  [Symbol.asyncDispose](): Promise<void>;
};

export const EVENT_ENTRY_KIND = "winston.event";

export type EventRouterOptions = {
  readonly bus: EventBus;
  readonly conversation: Pick<ConversationHandle, "submit">;
  /** For reading the answer of a settled run; read-only. */
  readonly storage: Pick<Storage, "entry">;
};

/**
 * Bus subscriber that routes events to a conversation; for now there is only one. Each event is durably admitted before
 * it is acknowledged, and keyed by `source:id`, so a redelivered event is never answered twice.
 */
export const startEventRouter = ({ bus, conversation, storage }: EventRouterOptions, context: Context): EventRouter => {
  const inFlight = new Set<Promise<void>>();
  // Stopping cancels only the waits for logging; the runs themselves are durable and resume on restart.
  const stopped = new AbortController();
  const waitContext = withAbortSignal(stopped.signal, context);

  const unsubscribe = bus.subscribe(async (event) => {
    const key = `${event.source}:${event.id}`;
    const received = Date.now();
    const fields = { key, type: event.type };
    log.info("event.received", fields);
    const submission = await conversation.submit(
      {
        type: "input",
        requestId: key,
        content: formatEvent(event),
        entry: { kind: EVENT_ENTRY_KIND, data: { ...event } },
      },
      context,
    );
    // Acknowledge on admission; the reaction runs in the background.
    const reaction = submission
      .wait(waitContext)
      .then(async (settled) => {
        if (settled.status !== "done" || settled.type !== "input") {
          log.error("event.unanswered", { ...fields, reason: settled.reason, detail: settled.detail });
          return;
        }
        const answer = await storage.entry(settled.answer, context);
        log.info("event.done", {
          ...fields,
          durationMs: Date.now() - received,
          answer: answerText(answer?.entry.model),
        });
      })
      .catch((error: unknown) => {
        if (!stopped.signal.aborted) log.error("event.failed", { ...fields, error });
      })
      .finally(() => inFlight.delete(reaction));
    inFlight.add(reaction);
  });

  return {
    settled: async () => void (await Promise.all(inFlight)),
    [Symbol.asyncDispose]: async () => {
      unsubscribe();
      stopped.abort();
      await Promise.all(inFlight);
    },
  };
};

const formatEvent = (event: WinstonEvent): string => {
  const header = `<event source="${event.source}" type="${event.type}" id="${event.id}" time="${event.time}">`;
  const body = event.data === undefined ? "" : `\n${JSON.stringify(event.data, null, 2)}\n`;
  return `${header}${body}</event>`;
};

const answerText = (messages: EntryRecord["model"]): string => {
  return (messages ?? [])
    .flatMap((message) => (message.role === "assistant" ? [contentText(message.content, " ")] : []))
    .join(" ")
    .trim();
};
