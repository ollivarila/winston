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
 * Where producers put events. `publish` resolves once the event is dealt with: every subscriber acknowledged it, or it
 * was dropped because it can never be accepted. It rejects if a subscriber failed or there is none; nothing redelivers
 * the event then, so retrying is up to the producer.
 */
export type EventPublisher = {
  publish(event: WinstonEvent): Promise<void>;
};
