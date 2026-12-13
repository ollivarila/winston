export type MetricsConfig = {
  /** Address to listen on; only the machine that scrapes should be able to reach it. */
  readonly host: string;
  readonly port: number;
};

/** Undefined when neither variable is set: metrics are off. */
export const loadMetricsConfig = (env: NodeJS.ProcessEnv = process.env): MetricsConfig | undefined => {
  const { METRICS_HOST: host, METRICS_PORT: port } = env;
  if (!host && !port) return undefined;
  if (!host || !port) throw new Error("METRICS_HOST and METRICS_PORT go together");
  return { host, port: Number(port) };
};
