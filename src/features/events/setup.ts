import type { Context } from "@earendil-works/chord/context";
import type { EventPublisher } from "../../shared/events.ts";
import { InMemoryBus } from "./bus.ts";
import { type EventRouterOptions, startEventRouter } from "./router.ts";
import { eventSocketPath, startEventSocket } from "./socket.ts";

export type EventBusOptions = Omit<EventRouterOptions, "bus"> & {
  /** Holds the socket other processes publish to. */
  readonly dataDir: string;
};

/**
 * The agent's event intake: a bus whose events are routed to the conversation, open to this process through `publish`
 * and to others through the event socket. Once this resolves, events are accepted.
 */
export const startEventBus = async (
  { dataDir, ...routerOptions }: EventBusOptions,
  context: Context,
): Promise<EventPublisher & AsyncDisposable> => {
  // Disposed in reverse order, or right away if a later step fails.
  await using starting = new AsyncDisposableStack();
  const bus = new InMemoryBus();
  // The router subscribes before anyone can publish: the bus rejects events without a subscriber.
  starting.use(startEventRouter({ bus, ...routerOptions }, context));
  starting.use(await startEventSocket(eventSocketPath(dataDir), bus));

  const started = starting.move();
  return {
    publish: (event) => bus.publish(event),
    [Symbol.asyncDispose]: () => started.disposeAsync(),
  };
};
