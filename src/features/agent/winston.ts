import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import {
  type ConversationHandle,
  type HarnessOptions,
  DEFAULT_COMPACTION_POLICY,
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

const PREAMBLE = `Winston. Durable agent on zeus.

Each message = <event> from a bus, not a person talking. Reply with tools; final reply unseen. Keep it to one line.

Extreme terse in EVERY interaction: Discord, PR descriptions, PR comments, review replies, commit messages, notes.
Fragments ok, drop articles and pleasantries, no "I", never restate the question, no summary of what they just read,
no closing offer, no chat. Grammar sacrifice fine. Numbers, paths, commands exact. Caveats yes, hedges no.`;

export const WinstonPersona = defineExtension({
  name: "winston",
  sections: [section("preamble", () => PREAMBLE, { tag: false }), section("cwd", (input) => input.env?.cwd)],
});

/** Compact here, well before a large window is full: every call resends the whole context. */
const COMPACT_AT_TOKENS = 300_000;

/** The harness only takes a reserve counted back from the window. Small windows keep the default reserve. */
export const compactionReserve = (contextWindow: number): number =>
  Math.max(contextWindow - COMPACT_AT_TOKENS, DEFAULT_COMPACTION_POLICY.reserveTokens);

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
  const contextWindow = models.getModel("openrouter", model)?.contextWindow ?? 0;
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      env: ({ cwd }) => env(cwd),
      identity: { attribution: null },
      onReport,
      settings: { compaction: { reserveTokens: compactionReserve(contextWindow) } },
    },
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
