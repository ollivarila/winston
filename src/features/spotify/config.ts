export type SpotifyConfig = {
  readonly clientId: string;
  readonly clientSecret: string;
  /** From `pnpm spotify:login`; lasts until the app's access is revoked. */
  readonly refreshToken: string;
};

const VARS = ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "SPOTIFY_REFRESH_TOKEN"] as const;

/** Undefined without the variables: the agent then has no Spotify tools. Some of them only is a mistake. */
export const loadSpotifyConfig = (env: NodeJS.ProcessEnv = process.env): SpotifyConfig | undefined => {
  const [clientId, clientSecret, refreshToken] = VARS.map((name) => env[name]);
  if (!clientId && !clientSecret && !refreshToken) return undefined;
  if (!clientId || !clientSecret || !refreshToken) throw new Error(`${VARS.join(", ")} go together`);
  return { clientId, clientSecret, refreshToken };
};
