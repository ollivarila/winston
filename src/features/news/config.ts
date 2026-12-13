export type NewsConfig = {
  /** Where the news store lives. Named by the environment, not defaulted: a reader writing into the checkout is a bug. */
  readonly dataDir: string;
};

/** Throws without `WINSTON_DATA_DIR`, like every other entry point does without its config, before anything opens. */
export const loadNewsConfig = (env: NodeJS.ProcessEnv = process.env): NewsConfig => {
  const { WINSTON_DATA_DIR: dataDir } = env;
  if (!dataDir) throw new Error("WINSTON_DATA_DIR is required");
  return { dataDir };
};
