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
  type Harness as HarnessType,
  type Registry,
  section,
  type Storage,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { CodingTools } from "@earendil-works/pi-durable/tools";

const PREAMBLE = `Winston. Durable agent on zeus.

Each message = <event> from a bus, not a person talking. Reply with tools; final reply unseen. Keep it to one line.`;

const STYLE = `Extreme terse in EVERY interaction: Discord, PR descriptions, PR comments, review replies, commit messages, notes.
Fragments ok, drop articles and pleasantries, no "I", never restate the question, no summary of what they just read,
no closing offer, no chat. Grammar sacrifice fine. Numbers, paths, commands exact. Caveats yes, hedges no.`;

/** Compact here, well before a large window is full: every call resends the whole context. */
const COMPACT_AT_TOKENS = 300_000;

export type Winston = AsyncDisposable & {
  /** The root conversation events are fed into. */
  readonly root: ConversationHandle;
  /** To watch the root conversation from the outside. */
  readonly harness: Pick<HarnessType, "observeConversation">;
  readonly storage: Storage;
};

/** The harness only takes a reserve counted back from the window. Small windows keep the default reserve. */
export const compactionReserve = (contextWindow: number): number =>
  Math.max(contextWindow - COMPACT_AT_TOKENS, DEFAULT_COMPACTION_POLICY.reserveTokens);

/** Opens storage, the harness and the root conversation, and resumes pending work. */
export const startWinston = async (
  { dataDir, model, workspace, env, registry, extensions, rootExtensions, onReport }: WinstonOptions,
  context: Context,
): Promise<Winston> => {
  const models = createModels();
  models.setProvider(openrouterProvider()); // reads OPENROUTER_API_KEY

  registry.install(CodingTools);
  // Installed after CodingTools: an extension's tool replaces an earlier one of the same name (e.g. bash).
  registry.install(Common);
  for (const extension of [...extensions, ...rootExtensions]) registry.install(extension);

  const storage = await openNodeSqliteStorage(join(dataDir, "winston.sqlite"));
  const contextWindow = models.getModel("openrouter", model)?.contextWindow ?? 0;
  const rootOnly = new Set(rootExtensions.map(({ name }) => name));
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      env: ({ cwd }) => env(cwd),
      identity: { attribution: null },
      onReport,
      settings: {
        compaction: { reserveTokens: compactionReserve(contextWindow) },
        // Without it, events and subagent messages queued behind a failed run wait until another one arrives.
        afterFailedRun: "continue",
        // Read at every use, so extensions installed later, such as those of MCP servers, count too.
        get extensions() {
          return registry
            .snapshot()
            .installed()
            .filter(({ name }) => !rootOnly.has(name));
        },
      },
    },
    context,
  );

  const agent = {
    model: { provider: "openrouter", modelId: model },
    cwd: workspace,
    instructions: PREAMBLE,
    extensions: { add: rootExtensions },
  };
  const root = await harness.root(context, { agent });
  // root() applies the agent only when it creates the conversation; keep a stored one in step with config.
  await root.configure(agent, context);
  harness.resume();

  return {
    root,
    harness,
    storage,
    [Symbol.asyncDispose]: () => harness.close(context),
  };
};

type WinstonOptions = {
  readonly dataDir: string;
  readonly model: string;
  /** The agent's cwd. */
  readonly workspace: string;
  /** Builds the environment tools run in, from the conversation's cwd. */
  readonly env: (cwd: string | undefined) => ExecutionEnv;
  /** May already hold extensions, and may get more while the agent runs. */
  readonly registry: Registry;
  /** For every conversation. */
  readonly extensions: readonly Extension[];
  /** For the root conversation only, not its subagents. */
  readonly rootExtensions: readonly Extension[];
  readonly onReport: HarnessOptions["onReport"];
};

/** What the root conversation and its subagents have in common. */
const Common = defineExtension({
  name: "common",
  sections: [section("style", () => STYLE), section("cwd", (input) => input.env?.cwd)],
});
