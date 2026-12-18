import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { log } from "../../shared/log.ts";
import type { SpotifyConfig } from "./config.ts";

export const SPOTIFY_URLS = {
  api: "https://api.spotify.com/v1",
  accounts: "https://accounts.spotify.com",
};

const TIMEOUT_MS = 20_000;
/**
 * Time between two requests, which go one at a time. Spotify does not say what it allows, and going over it once cost
 * a day without Spotify: reading a playlist of thousands of tracks takes half a minute this way, and it is read once.
 */
const GAP_MS = 300;
/** Spotify asks to wait after too many requests; longer waits fail instead of holding up the agent. */
const MAX_RETRY_AFTER_S = 30;
const MAX_RETRIES = 3;
/** Refresh this long before the access token expires, so a request never carries one that just ran out. */
const EXPIRY_MARGIN_MS = 60_000;

/** What to do next, by the reason Spotify gives for refusing. */
const HINTS: Record<string, string> = {
  NO_ACTIVE_DEVICE: "Name a device from spotify_status, or ask the owner to open Spotify.",
  PREMIUM_REQUIRED: "Controlling playback needs Premium.",
  invalid_grant: "Run pnpm spotify:login again.",
};

/** The Web API, signed in as the owner. Throws `SpotifyError` with Spotify's own explanation when it refuses. */
export type SpotifyClient = {
  /** `undefined` when Spotify has nothing to say (204), e.g. nothing is playing. */
  request(
    method: "GET" | "PUT" | "POST",
    path: string,
    options: { readonly query?: Record<string, string | undefined>; readonly body?: unknown },
    signal: AbortSignal | undefined,
  ): Promise<unknown>;
};

/** A track or podcast episode, as Spotify gives it. */
export type SpotifyItem = {
  readonly name: string;
  readonly uri: string;
  readonly artists?: readonly { readonly name: string }[];
  readonly album?: { readonly name: string };
  readonly show?: { readonly name: string };
};

export type Track = {
  readonly name: string;
  readonly uri: string;
  /** Artists, or the show of an episode. Mutable only so that a track fits in an event. */
  readonly artists: string[];
  readonly album: string;
};

export class SpotifyError extends Error {
  readonly status: number;

  constructor(status: number, message: string, reason?: string) {
    const hint = reason === undefined ? undefined : HINTS[reason];
    super(`Spotify: ${status} ${message}${hint ? `. ${hint}` : ""}`);
    this.status = status;
  }
}

export const toTrack = ({ name, uri, artists, album, show }: SpotifyItem): Track => ({
  name,
  uri,
  artists: artists?.map((artist) => artist.name) ?? (show ? [show.name] : []),
  album: album?.name ?? "",
});

/** Asks Spotify's accounts service for tokens, with the app's credentials. */
export const requestToken = async (
  accounts: string,
  { clientId, clientSecret }: Pick<SpotifyConfig, "clientId" | "clientSecret">,
  grant: Record<string, string>,
  signal: AbortSignal | undefined,
): Promise<{ readonly access_token: string; readonly expires_in?: number; readonly refresh_token?: string }> => {
  const response = await send(`${accounts}/api/token`, signal, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(grant).toString(),
  });
  const body = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !body.access_token)
    throw new SpotifyError(
      response.status,
      `sign-in failed: ${body.error_description ?? body.error ?? "no access token"}`,
      body.error,
    );
  return { ...body, access_token: body.access_token };
};

/**
 * `dataDir` keeps until when Spotify asked to wait, so that neither a restart nor the other process asks before then:
 * asking early makes Spotify wait longer.
 */
export const createSpotifyClient = (
  config: SpotifyConfig,
  dataDir: string,
  {
    urls = SPOTIFY_URLS,
    gapMs = GAP_MS,
  }: { readonly urls?: { readonly api: string; readonly accounts: string }; readonly gapMs?: number } = {},
): SpotifyClient => {
  let token: { readonly value: string; readonly expiresAt: number } | undefined;
  // Spotify may hand out a new refresh token; it replaces the configured one until a restart.
  let refreshToken = config.refreshToken;
  /** Shared by requests made at once, so they sign in once. */
  let pending: Promise<string> | undefined;
  const pause = openPause(join(dataDir, "spotify-paused-until"));
  const queue = createQueue(gapMs);

  const signIn = async (signal: AbortSignal | undefined): Promise<string> => {
    const body = await requestToken(
      urls.accounts,
      config,
      { grant_type: "refresh_token", refresh_token: refreshToken },
      signal,
    );
    if (body.refresh_token) refreshToken = body.refresh_token;
    token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 - EXPIRY_MARGIN_MS };
    return token.value;
  };

  const accessToken = (signal: AbortSignal | undefined): Promise<string> => {
    if (token && Date.now() < token.expiresAt) return Promise.resolve(token.value);
    pending ??= signIn(signal).finally(() => (pending = undefined));
    return pending;
  };

  return {
    request: async (method, path, { query, body }, signal) => {
      const params = new URLSearchParams(
        Object.entries({
          // Without it Spotify reports a podcast episode as nothing playing.
          ...(method === "GET" && path.startsWith("/me/player") && { additional_types: "track,episode" }),
          ...query,
        }).filter((entry): entry is [string, string] => entry[1] !== undefined),
      );
      const url = `${urls.api}${path}${params.size > 0 ? `?${params}` : ""}`;
      for (let attempt = 0; ; attempt++) {
        const bearer = await accessToken(signal);
        const wait = (await pause.until()) - Date.now();
        // Asking again before then only makes Spotify wait longer.
        if (wait > MAX_RETRY_AFTER_S * 1000) throw tooMany(wait);
        if (wait > 0) await sleep(wait, undefined, { signal });
        const started = Date.now();
        const response = await queue.run(() =>
          send(url, signal, {
            method,
            headers: {
              authorization: `Bearer ${bearer}`,
              ...(body !== undefined && { "content-type": "application/json" }),
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
          }),
        );
        const text = await response.text();
        log.info("spotify.request", {
          method,
          path,
          status: response.status,
          durationMs: Date.now() - started,
          // A uri that arrives cut short plays nothing and says only "not supported"; this shows which one it was.
          ...(body !== undefined && typeof body === "object" && body !== null && { body }),
        });
        if (response.status === 401 && attempt === 0) {
          token = undefined;
          continue;
        }
        const retryAfter = Number(response.headers.get("retry-after") ?? 1);
        if (response.status === 429) {
          const until = await pause.wait(Date.now() + retryAfter * 1000);
          if (attempt < MAX_RETRIES && retryAfter <= MAX_RETRY_AFTER_S) continue;
          throw tooMany(until - Date.now());
        }
        if (!response.ok) throw refusal(response.status, text);
        return text ? JSON.parse(text) : undefined;
      }
    },
  };
};

const send = (url: string, signal: AbortSignal | undefined, init: RequestInit): Promise<Response> => {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
};

/** Runs tasks one at a time, starting each at least `gapMs` after the one before. */
const createQueue = (gapMs: number) => {
  let last: Promise<unknown> = Promise.resolve();
  let startedAt = 0;
  return {
    run: <T>(task: () => Promise<T>): Promise<T> => {
      const turn = last.then(async () => {
        const wait = startedAt + gapMs - Date.now();
        if (wait > 0) await sleep(wait);
        startedAt = Date.now();
        return task();
      });
      last = turn.catch(() => undefined);
      return turn;
    },
  };
};

/** Until when Spotify asked to wait, kept in the file at `path` and in memory, whichever is later. */
const openPause = (path: string) => {
  let until = 0;
  return {
    until: async (): Promise<number> => {
      const stored = await readFile(path, "utf8").then(Number, () => 0);
      until = Math.max(until, Number.isFinite(stored) ? stored : 0);
      return until;
    },
    /** Waits until `time` too; gives the time to wait until. */
    wait: async (time: number): Promise<number> => {
      until = Math.max(until, time);
      // Renamed into place, so the other process never reads half of it.
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, String(until));
      await rename(temporary, path);
      return until;
    },
  };
};

const tooMany = (waitMs: number): SpotifyError =>
  new SpotifyError(
    429,
    `too many requests: Spotify asks to wait ${Math.ceil(waitMs / 1000)} s more. Try again after that, not before; what was read so far is kept`,
  );

const refusal = (status: number, text: string): SpotifyError => {
  try {
    const { error } = JSON.parse(text) as { error?: { message?: string; reason?: string } };
    return new SpotifyError(status, error?.message ?? text.slice(0, 500), error?.reason);
  } catch {
    return new SpotifyError(status, text.slice(0, 500));
  }
};
