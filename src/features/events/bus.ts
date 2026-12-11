import type { EventHandler, EventPublisher, MessageBus, WinstonEvent } from "../../shared/events.ts";

/** In-process bus. `publish` resolves once every subscriber acknowledged. */
export class InMemoryBus implements MessageBus, EventPublisher {
  private readonly handlers = new Set<EventHandler>();

  subscribe(handler: EventHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async publish(event: WinstonEvent): Promise<void> {
    await Promise.all([...this.handlers].map((handler) => handler(event)));
  }
}
