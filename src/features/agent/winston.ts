import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import {
  type ConversationHandle,
  type HarnessOptions,
  defineExtension,
  type Extension,
  Harness,
  type Registry,
  section,
  type Storage,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { CodingTools } from "@earendil-works/pi-durable/tools";

const PREAMBLE = `You are Winston, a durable personal agent running on the home server zeus.

You live like a person receiving events. Each user message is an <event> from some source on a message bus, not a person talking to you. Nobody reads your final reply: react by using your tools, or do nothing if the event needs no reaction. Keep your final reply to a one-line note of what you did and why.`;

export const WinstonPersona = defineExtension({
  name: "winston",
  sections: [section("preamble", () => PREAMBLE, { tag: false }), section("cwd", (input) => input.env?.cwd)],
});

export type Winston = AsyncDisposable & {
  /** The root conversation events are fed into. */
  readonly root: ConversationHandle;
  readonly storage: Storage;
};

export type WinstonOptions = {
  readonly dataDir: string;
  readonly model: string;
  /** The agent's cwd. */
  readonly workspace: string;
  /** Builds the environment tools run in, from the conversation's cwd. */
  readonly env: (cwd: string | undefined) => ExecutionEnv;
  /** May already hold extensions, and may get more while the agent runs. */
  readonly registry: Registry;
  readonly extensions: readonly Extension[];
  readonly onReport: HarnessOptions["onReport"];
};

/** Opens storage, the harness and the root conversation, and resumes pending work. */
export const startWinston = async (
  { dataDir, model, workspace, env, registry, extensions, onReport }: WinstonOptions,
  context: Context,
): Promise<Winston> => {
  const models = createModels();
  models.setProvider(openrouterProvider()); // reads OPENROUTER_API_KEY

  registry.install(CodingTools);
  // Installed after CodingTools: an extension's tool replaces an earlier one of the same name (e.g. bash).
  registry.install(WinstonPersona);
  for (const extension of extensions) registry.install(extension);

  const storage = await openNodeSqliteStorage(join(dataDir, "winston.sqlite"));
  const harness = await Harness.open(
    storage,
    { models, registry, env: ({ cwd }) => env(cwd), identity: { attribution: null }, onReport },
    context,
  );

  const agent = { model: { provider: "openrouter", modelId: model }, cwd: workspace };
  const root = await harness.root(context, { agent });
  // root() applies the agent only when it creates the conversation; keep a stored one in step with config.
  await root.configure(agent, context);
  harness.resume();

  return {
    root,
    storage,
    [Symbol.asyncDispose]: () => harness.close(context),
  };
};
