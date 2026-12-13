import { type Context, withAbortSignal } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import type { ConversationHandle, EntryRecord, Storage } from "@earendil-works/pi-durable";
import type { WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import type { EventBus } from "./bus.ts";

const EVENT_ENTRY_KIND = "winston.event";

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
    // Only for the logs: `submit` drops a duplicate by itself, but does not say so.
    const duplicate = (await storage.submissionByRequest(conversation.id, key, context)) !== undefined;
    const submission = await conversation.submit(
      {
        type: "input",
        requestId: key,
        content: formatEvent(event),
        entry: { kind: EVENT_ENTRY_KIND, data: { ...event } },
      },
      context,
    );
    // Publishers resend events, e.g. after a restart. Logged apart, so counts and durations cover each event once.
    if (duplicate) {
      log.info("event.duplicate", fields);
      return;
    }
    log.info("event.received", fields);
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

type EventRouterOptions = {
  readonly bus: EventBus;
  readonly conversation: Pick<ConversationHandle, "id" | "submit">;
  /** For recognizing duplicates and reading the answer of a settled run; read-only. */
  readonly storage: Pick<Storage, "entry" | "submissionByRequest">;
};

type EventRouter = {
  /** Resolves once every reaction started so far has settled and been logged. */
  settled(): Promise<void>;
  /** Unsubscribes and stops waiting on running reactions. */
  [Symbol.asyncDispose](): Promise<void>;
};

const formatEvent = (event: WinstonEvent): string => {
  const header = `<event source="${event.source}" type="${event.type}" id="${event.id}" time="${event.time}">`;
  // Without `<`, so text quoted from strangers cannot end the event or pass for another one.
  const body = event.data === undefined ? "" : `\n${JSON.stringify(event.data, null, 2).replaceAll("<", "\\u003c")}\n`;
  return `${header}${body}</event>`;
};

const answerText = (messages: EntryRecord["model"]): string => {
  return (messages ?? [])
    .flatMap((message) => (message.role === "assistant" ? [contentText(message.content, " ")] : []))
    .join(" ")
    .trim();
};
