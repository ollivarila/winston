import { resolve } from "node:path";

export interface Config {
  readonly dataDir: string;
  readonly workspace: string;
  readonly model: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = resolve(env.WINSTON_DATA_DIR ?? "data");
  return {
    dataDir,
    workspace: resolve(env.WINSTON_WORKSPACE ?? `${dataDir}/workspace`),
    model: env.WINSTON_MODEL ?? "deepseek/deepseek-v4.1-flash-1017",
  };
}
