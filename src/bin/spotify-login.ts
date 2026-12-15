// One-time: sign in to Spotify and print the refresh token for SPOTIFY_REFRESH_TOKEN. Run it where your browser is.
import { loadSpotifyCredentials } from "../features/spotify/config.ts";
import { logIn } from "../features/spotify/login.ts";

const refreshToken = await logIn(loadSpotifyCredentials(), (url) => console.log(`Open this to sign in:\n${url}`));
console.log(`SPOTIFY_REFRESH_TOKEN=${refreshToken}`);
