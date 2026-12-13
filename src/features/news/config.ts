export type NewsConfig = {
  /** Where the news store lives. Named by the environment, not defaulted: a reader writing into the checkout is a bug. */
  readonly dataDir: string;
  /** For the model that filters. */
  readonly openrouterApiKey: string;
};

/** Throws when a variable is missing, like every other entry point does without its config, before anything opens. */
export const loadNewsConfig = (env: NodeJS.ProcessEnv = process.env): NewsConfig => {
  const { WINSTON_DATA_DIR: dataDir, OPENROUTER_API_KEY: openrouterApiKey } = env;
  if (!dataDir) throw new Error("WINSTON_DATA_DIR is required");
  if (!openrouterApiKey) throw new Error("OPENROUTER_API_KEY is required");
  return { dataDir, openrouterApiKey };
};
