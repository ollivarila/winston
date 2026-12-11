import { join } from "node:path";

export type GithubConfig = {
  readonly appId: string;
  readonly privateKeyFile: string;
  /** Needed only when the App has more than one installation. */
  readonly installationId?: number;
  /** The one user whose comments and reviews become events. */
  readonly trustedLogin: string;
  /** `owner/name`s to poll; undefined polls every repo of the installation. */
  readonly pollRepos?: readonly string[];
  /** `owner/name` of Winston's own source repo, for his prompt. */
  readonly sourceRepo?: string;
};

export const loadGithubConfig = (dataDir: string, env: NodeJS.ProcessEnv = process.env): GithubConfig => {
  const { GITHUB_APP_ID: appId, GITHUB_TRUSTED_LOGIN: trustedLogin } = env;
  if (!appId || !trustedLogin) throw new Error("GITHUB_APP_ID and GITHUB_TRUSTED_LOGIN are required");
  const pollRepos = env.GITHUB_POLL_REPOS?.split(",")
    .map((repo) => repo.trim())
    .filter(Boolean);
  for (const repo of pollRepos ?? []) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`GITHUB_POLL_REPOS entries must be owner/name, got ${repo}`);
  }
  return {
    appId,
    privateKeyFile: env.GITHUB_APP_PRIVATE_KEY ?? join(dataDir, "github", "app.pem"),
    installationId: env.GITHUB_INSTALLATION_ID ? Number(env.GITHUB_INSTALLATION_ID) : undefined,
    trustedLogin,
    pollRepos: pollRepos?.length ? pollRepos : undefined,
    sourceRepo: env.WINSTON_SOURCE_REPO || undefined,
  };
};
