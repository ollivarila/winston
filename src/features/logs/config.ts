export type LogsConfig = {
  /** Loki's base URL. */
  readonly url: string;
};

/** Undefined without `LOKI_URL`: the agent then has no tool to read its logs. */
export const loadLogsConfig = (env: NodeJS.ProcessEnv = process.env): LogsConfig | undefined =>
  env.LOKI_URL ? { url: env.LOKI_URL } : undefined;
