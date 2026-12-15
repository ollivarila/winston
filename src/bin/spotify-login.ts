// One-time: sign in to Spotify and print the refresh token for SPOTIFY_REFRESH_TOKEN. Run it where your browser is.
import { logIn } from "../features/spotify/login.ts";

const clientId = process.env.SPOTIFY_CLIENT_ID;
const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error("Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET first.");
  process.exit(1);
}
const refreshToken = await logIn({ clientId, clientSecret }, (url) => console.log(`Open this to sign in:\n${url}`));
console.log(`SPOTIFY_REFRESH_TOKEN=${refreshToken}`);
