import type { JsonValue } from "@earendil-works/chord/json";

/** Envelope for anything put on the bus. Follows the CloudEvents core attributes. */
export type WinstonEvent = {
  /** Unique per `source`; redelivery of the same event reuses it. */
  readonly id: string;
  /** Who sent it, e.g. `saunamon` or `github`. */
  readonly source: string;
  /** What happened, e.g. `sauna.ready`. */
  readonly type: string;
  /** ISO 8601 time the event happened. */
  readonly time: string;
  readonly data?: JsonValue;
};

/** Where producers put events. */
export type EventPublisher = {
  publish(event: WinstonEvent): Promise<void>;
};

export type EventHandler = (event: WinstonEvent) => Promise<void>;

/**
 * A message bus winston consumes from. Delivery is at least once: a handler that resolves acknowledges the event,
 * one that rejects leaves it for redelivery.
 */
export type MessageBus = {
  subscribe(handler: EventHandler): () => void;
};
