import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import type { EventHandler } from "./bus.ts";
import { EVENT_ENTRY_KIND, startEventRouter } from "./router.ts";

const context = BACKGROUND_CONTEXT;

it("admits each event once, even when redelivered", async () => {
  const faux = fauxProvider();
  faux.setResponses([fauxAssistantMessage("noted"), fauxAssistantMessage("noted")]);
  const models = createModels();
  models.setProvider(faux.provider);
  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, { models, registry: createRegistry() }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  let deliver: EventHandler | undefined;
  const bus = {
    subscribe: (handler: EventHandler) => {
      deliver = handler;
      return () => {};
    },
  };
  await using router = startEventRouter({ bus, conversation: root, storage }, context);

  const event: WinstonEvent = { id: "1", source: "test", type: "ping", time: "2026-12-09T00:00:00Z", data: { n: 1 } };
  await deliver?.(event);
  await deliver?.(event);
  await deliver?.({ ...event, id: "2" });
  await router.settled();

  const page = await root.entries({}, 50, undefined, context);
  const events = page.items.filter((entry) => entry.kind === EVENT_ENTRY_KIND);
  expect(events.map((entry) => (entry.data as { id: string }).id).toSorted()).toEqual(["1", "2"]);
  await harness.close(context);
});
