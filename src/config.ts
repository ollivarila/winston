import { type DiscordConfig, loadDiscordConfig } from "./features/discord/config.ts";
import { type GithubConfig, loadGithubConfig } from "./features/github/config.ts";
import { loadLogsConfig, type LogsConfig } from "./features/logs/config.ts";
import { loadMetricsConfig, type MetricsConfig } from "./features/observability/config.ts";
import { loadSandboxConfig, type SandboxConfig } from "./features/sandbox/config.ts";
import { loadSpotifyConfig, type SpotifyConfig } from "./features/spotify/config.ts";
import { loadDataDir } from "./shared/data-dir.ts";

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const dataDir = loadDataDir(env);
  return {
    dataDir,
    model: env.WINSTON_MODEL ?? "deepseek/deepseek-v4.1-flash-1017",
    sandbox: loadSandboxConfig(dataDir, env),
    discord: loadDiscordConfig(env),
    github: loadGithubConfig(dataDir, env),
    logs: loadLogsConfig(env),
    metrics: loadMetricsConfig(env),
    spotify: loadSpotifyConfig(env),
    // pi-ai reads it from the environment by itself; this is for speech.
    openrouterApiKey: env.OPENROUTER_API_KEY ?? "",
    exaApiKey: env.EXA_API_KEY,
  };
};

type Config = {
  readonly dataDir: string;
  readonly model: string;
  readonly sandbox: SandboxConfig;
  readonly discord: DiscordConfig;
  readonly github: GithubConfig;
  readonly logs: LogsConfig | undefined;
  readonly metrics: MetricsConfig | undefined;
  readonly spotify: SpotifyConfig | undefined;
  readonly openrouterApiKey: string;
  readonly exaApiKey: string | undefined;
};
