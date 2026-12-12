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

/**
 * Where producers put events. `publish` resolves once every subscriber acknowledged the event. It rejects if any of
 * them failed or there are none; nothing redelivers the event then, so retrying is up to the producer.
 */
export type EventPublisher = {
  publish(event: WinstonEvent): Promise<void>;
};

export type EventHandler = (event: WinstonEvent) => Promise<void>;

/**
 * Delivers every event to every subscriber. A handler acknowledges an event by resolving. When a producer retries, all
 * subscribers get the event again, including those that acknowledged it, so handlers must be idempotent.
 */
export type MessageBus = {
  subscribe(handler: EventHandler): () => void;
};
