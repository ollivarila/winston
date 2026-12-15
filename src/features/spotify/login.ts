import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { requestToken, SPOTIFY_URLS } from "./client.ts";

/** Everything the tools use: reading playback and devices, controlling them, and reading the owner's playlists. */
const SCOPES = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "playlist-read-private",
  "playlist-read-collaborative",
];

const LOGIN_PORT = 8888;

/**
 * Signs the owner in once and returns the refresh token. Spotify sends the browser back to a loopback address, so
 * this must run where the browser is; `show` gets the address to open.
 */
export const logIn = async (
  credentials: { readonly clientId: string; readonly clientSecret: string },
  show: (url: string) => void,
  { port = LOGIN_PORT, accounts = SPOTIFY_URLS.accounts }: { readonly port?: number; readonly accounts?: string } = {},
): Promise<string> => {
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const state = randomBytes(16).toString("hex");
  const { promise: code, resolve, reject } = Promise.withResolvers<string>();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", redirectUri);
    if (url.pathname !== "/callback") return void response.writeHead(404).end();
    const error = url.searchParams.get("error");
    const given = url.searchParams.get("code");
    // Anyone could open this address; only the redirect of this sign-in carries its state.
    if (url.searchParams.get("state") !== state) return void response.writeHead(400).end("Wrong state.");
    response.writeHead(error || !given ? 400 : 200).end(error ?? (given ? "Signed in. Close this tab." : "No code."));
    if (error || !given) reject(new Error(`Spotify refused the sign-in: ${error ?? "no code"}`));
    else resolve(given);
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  try {
    show(
      `${accounts}/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: credentials.clientId,
        scope: SCOPES.join(" "),
        redirect_uri: redirectUri,
        state,
      })}`,
    );
    const body = await requestToken(
      accounts,
      credentials,
      { grant_type: "authorization_code", code: await code, redirect_uri: redirectUri },
      undefined,
    );
    if (!body.refresh_token) throw new Error("Spotify: no refresh token");
    return body.refresh_token;
  } finally {
    server.closeAllConnections();
    server.close();
  }
};
