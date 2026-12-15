export type SpotifyConfig = {
  readonly clientId: string;
  readonly clientSecret: string;
  /** From `pnpm spotify:login`; lasts until the app's access is revoked. */
  readonly refreshToken: string;
};

const VARS = ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "SPOTIFY_REFRESH_TOKEN"] as const;

export type SpotifyPublisherConfig = {
  readonly dataDir: string;
  /** Undefined when Spotify is not set up: the publisher then does nothing. */
  readonly spotify: SpotifyConfig | undefined;
};

/** Undefined without the variables: the agent then has no Spotify tools. Some of them only is a mistake. */
export const loadSpotifyConfig = (env: NodeJS.ProcessEnv = process.env): SpotifyConfig | undefined => {
  const [clientId, clientSecret, refreshToken] = VARS.map((name) => env[name]);
  if (!clientId && !clientSecret && !refreshToken) return undefined;
  if (!clientId || !clientSecret || !refreshToken) throw new Error(`${VARS.join(", ")} go together`);
  return { clientId, clientSecret, refreshToken };
};

/** The publisher runs only as a unit, which always sets where the data is; anywhere else it is a mistake. */
export const loadSpotifyPublisherConfig = (env: NodeJS.ProcessEnv = process.env): SpotifyPublisherConfig => {
  if (!env.WINSTON_DATA_DIR) throw new Error("WINSTON_DATA_DIR is required");
  return { dataDir: env.WINSTON_DATA_DIR, spotify: loadSpotifyConfig(env) };
};

/** The app's credentials, which signing in needs before there is a refresh token. */
export const loadSpotifyCredentials = (
  env: NodeJS.ProcessEnv = process.env,
): Pick<SpotifyConfig, "clientId" | "clientSecret"> => {
  const { SPOTIFY_CLIENT_ID: clientId, SPOTIFY_CLIENT_SECRET: clientSecret } = env;
  if (!clientId || !clientSecret) throw new Error("SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are required");
  return { clientId, clientSecret };
};
