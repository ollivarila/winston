import { expect, it } from "vitest";
import { loadSpotifyConfig, loadSpotifyCredentials, loadSpotifyPublisherConfig } from "./config.ts";

const all = { SPOTIFY_CLIENT_ID: "id", SPOTIFY_CLIENT_SECRET: "secret", SPOTIFY_REFRESH_TOKEN: "refresh" };

it("is off without the variables, and on with all of them", () => {
  expect(loadSpotifyConfig({})).toBeUndefined();
  expect(loadSpotifyConfig(all)).toEqual({ clientId: "id", clientSecret: "secret", refreshToken: "refresh" });
});

it("refuses some of the variables only, so a typo does not turn Spotify off unnoticed", () => {
  expect(() => loadSpotifyConfig({ ...all, SPOTIFY_REFRESH_TOKEN: "" })).toThrow("go together");
});

it("runs the publisher only where the data is set, with or without Spotify", () => {
  expect(() => loadSpotifyPublisherConfig({})).toThrow("WINSTON_DATA_DIR is required");
  expect(loadSpotifyPublisherConfig({ WINSTON_DATA_DIR: "/data" })).toEqual({ dataDir: "/data", spotify: undefined });
});

it("signs in with the app's credentials only", () => {
  expect(() => loadSpotifyCredentials({ SPOTIFY_CLIENT_ID: "id" })).toThrow("are required");
  expect(loadSpotifyCredentials(all)).toEqual({ clientId: "id", clientSecret: "secret" });
});
