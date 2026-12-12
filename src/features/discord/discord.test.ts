import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  GenerationTask,
  Harness,
  hook,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { createPresenceExtension } from "./discord.ts";
import { presenceFor } from "./presence.ts";

const context = BACKGROUND_CONTEXT;

it("shows idle again when a model request is aborted", async () => {
  const shown: unknown[] = [];
  const faux = fauxProvider();
  faux.setResponses([
    async (_request, options) => {
      await new Promise((resolve) => options?.signal?.addEventListener("abort", resolve));
      return fauxAssistantMessage("too late");
    },
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const presence = { show: (data: unknown) => void shown.push(data), dispose: () => {} };
  registry.install(createPresenceExtension({ ready: Promise.resolve(), presence }, { idle: "Waiting" }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });

  await root.submit({ type: "input", content: "go" }, context);
  await vi.waitFor(() => expect(shown.at(-1)).toEqual(presenceFor("online", "Thinking…")));
  await root.abort(context);
  await vi.waitFor(() => expect(shown.at(-1)).toEqual(presenceFor("idle", "Waiting")));
  await harness.close(context);
});

it("ignores a model request that was aborted before it began", async () => {
  const shown: unknown[] = [];
  const presence = { show: (data: unknown) => void shown.push(data), dispose: () => {} };
  const extension = createPresenceExtension({ ready: Promise.resolve(), presence }, { idle: "Waiting" });
  const stopEarly = defineExtension({
    name: "stop-early",
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async (_request, _api, { abortSignal }) => {
          void root.abort(context);
          await vi.waitFor(() => expect(abortSignal?.aborted).toBe(true));
          return undefined;
        },
      }),
    ],
  });
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(stopEarly); // its hook runs first
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });

  await root.submit({ type: "input", content: "go" }, context);
  await root.waitForIdle(context);
  expect(shown).not.toContainEqual(presenceFor("online", "Thinking…"));
  await harness.close(context);
});
