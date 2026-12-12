import { type DiscordConfig, loadDiscordConfig } from "./features/discord/config.ts";
import { type GithubConfig, loadGithubConfig } from "./features/github/config.ts";
import { loadSandboxConfig, type SandboxConfig } from "./features/sandbox/config.ts";
import { loadDataDir } from "./shared/data-dir.ts";

export type Config = {
  readonly dataDir: string;
  readonly model: string;
  readonly sandbox: SandboxConfig;
  readonly discord: DiscordConfig;
  readonly github: GithubConfig;
  readonly exaApiKey: string | undefined;
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const dataDir = loadDataDir(env);
  return {
    dataDir,
    model: env.WINSTON_MODEL ?? "deepseek/deepseek-v4.1-flash-1017",
    sandbox: loadSandboxConfig(dataDir, env),
    discord: loadDiscordConfig(env),
    github: loadGithubConfig(dataDir, env),
    exaApiKey: env.EXA_API_KEY,
  };
};
