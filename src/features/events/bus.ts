import type { EventHandler, EventPublisher, MessageBus, WinstonEvent } from "../../shared/events.ts";

/** In-process bus. Keeps nothing: an event is gone once `publish` settles. */
export class InMemoryBus implements MessageBus, EventPublisher {
  private readonly handlers = new Set<EventHandler>();

  subscribe(handler: EventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async publish(event: WinstonEvent): Promise<void> {
    if (this.handlers.size === 0) throw new Error("No subscribers on the bus");
    // Let every handler finish before failing, so a retry never overlaps a running one.
    const results = await Promise.allSettled([...this.handlers].map((handler) => handler(event)));
    const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, `Subscribers failed: ${errors.map(String).join("; ")}`);
  }
}
