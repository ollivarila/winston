import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, Harness, section, type Storage } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";

export const WinstonPersona = defineExtension({
  name: "winston",
  sections: [
    section("preamble", () => "You are Winston, a durable personal agent running on the home server zeus.", {
      tag: false,
    }),
    section("cwd", (input) => input.env?.cwd),
  ],
});

export interface WinstonOptions {
  readonly storage: Storage;
  readonly models: Models;
  readonly workspace: string;
}

export async function openWinston({ storage, models, workspace }: WinstonOptions, context: Context): Promise<Harness> {
  const registry = createRegistry();
  registry.install(CodingTools);
  registry.install(WinstonPersona);
  return Harness.open(
    storage,
    {
      models,
      registry,
      env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? workspace }),
      identity: { attribution: null },
    },
    context,
  );
}
