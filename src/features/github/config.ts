import { join } from "node:path";

export type GithubConfig = {
  readonly appId: string;
  readonly privateKeyFile: string;
  /** Needed only when the App has more than one installation. */
  readonly installationId?: number;
  /** `owner/name` of Winston's own source repo, for his prompt. */
  readonly sourceRepo?: string;
};

export const loadGithubConfig = (dataDir: string, env: NodeJS.ProcessEnv = process.env): GithubConfig => {
  const { GITHUB_APP_ID: appId } = env;
  if (!appId) throw new Error("GITHUB_APP_ID is required");
  return {
    appId,
    privateKeyFile: env.GITHUB_APP_PRIVATE_KEY ?? join(dataDir, "github", "app.pem"),
    installationId: env.GITHUB_INSTALLATION_ID ? Number(env.GITHUB_INSTALLATION_ID) : undefined,
    sourceRepo: env.WINSTON_SOURCE_REPO || undefined,
  };
};

export type GithubWebhookConfig = {
  /** The secret set in the App's webhook settings, which GitHub signs its webhooks with. */
  readonly secret: string;
  /** The one user, besides the App, whose actions become events. */
  readonly trustedLogin: string;
};

export const loadGithubWebhookConfig = (env: NodeJS.ProcessEnv = process.env): GithubWebhookConfig => {
  const { GITHUB_WEBHOOK_SECRET: secret, GITHUB_TRUSTED_LOGIN: trustedLogin } = env;
  if (!secret || !trustedLogin) throw new Error("GITHUB_WEBHOOK_SECRET and GITHUB_TRUSTED_LOGIN are required");
  return { secret, trustedLogin };
};
