import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineExtension,
  type Extension,
  Harness,
  section,
  type Storage,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";

const PREAMBLE = `You are Winston, a durable personal agent running on the home server zeus.

You live like a person receiving events. Each user message is an <event> from some source on a message bus, not a person talking to you. Nobody reads your final reply: react by using your tools, or do nothing if the event needs no reaction. Keep your final reply to a one-line note of what you did and why.`;

export const WinstonPersona = defineExtension({
  name: "winston",
  sections: [section("preamble", () => PREAMBLE, { tag: false }), section("cwd", (input) => input.env?.cwd)],
});

export interface WinstonOptions {
  readonly storage: Storage;
  readonly models: Models;
  readonly workspace: string;
  readonly extensions?: readonly Extension[];
}

export async function openWinston(
  { storage, models, workspace, extensions = [] }: WinstonOptions,
  context: Context,
): Promise<Harness> {
  const registry = createRegistry();
  registry.install(CodingTools);
  registry.install(WinstonPersona);
  for (const extension of extensions) registry.install(extension);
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
