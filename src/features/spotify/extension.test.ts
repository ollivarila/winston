import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSpotifyClient } from "./client.ts";
import { createSpotifyExtension } from "./extension.ts";
import { openSpotifyWatch } from "./watch.ts";

type Request = { method: string; path: string; query: Record<string, string>; body: unknown; auth: string };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

let server: Server;
let requests: Request[];
/** Answers by "METHOD /path"; a function gets the request, e.g. to page by offset. */
let routes: Record<string, Reply | ((request: Request) => Reply | Promise<Reply>)>;
let tokens: number;
let watchPath: string;
/** When each API request arrived. */
let sent: number[];

beforeEach(async () => {
  requests = [];
  tokens = 0;
  routes = {};
  sent = [];
  watchPath = join(await mkdtemp(join(tmpdir(), "spotify-")), "watch.on");
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url ?? "/", "http://spotify");
    if (url.pathname === "/api/token") {
      tokens++;
      const form = new URLSearchParams(raw);
      const ok = form.get("refresh_token") === "refresh" && req.headers.authorization === basic;
      res.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
      return void res.end(
        JSON.stringify(ok ? { access_token: `token${tokens}`, expires_in: 3600 } : { error: "invalid_grant" }),
      );
    }
    const request: Request = {
      method: req.method ?? "",
      path: url.pathname.replace(/^\/v1/, ""),
      query: Object.fromEntries(url.searchParams),
      body: raw ? JSON.parse(raw) : undefined,
      auth: req.headers.authorization ?? "",
    };
    requests.push(request);
    sent.push(Date.now());
    const route = routes[`${request.method} ${request.path}`];
    const reply = typeof route === "function" ? await route(request) : (route ?? { status: 204 });
    res.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers });
    res.end(reply.body === undefined ? "" : JSON.stringify(reply.body));
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

const basic = `Basic ${Buffer.from("id:secret").toString("base64")}`;

/** A fresh process, as after a restart: only what is in the data directory is kept. */
const spotify = (refreshToken = "refresh", gapMs = 0) => {
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = createSpotifyClient({ clientId: "id", clientSecret: "secret", refreshToken }, dirname(watchPath), {
    urls: { api: `${base}/v1`, accounts: base },
    gapMs,
  });
  const tools = createSpotifyExtension(client, openSpotifyWatch(watchPath), dirname(watchPath)).tools ?? [];
  /** Calls a tool as the model would. */
  return async (name: string, params: Record<string, unknown> = {}): Promise<string> => {
    const tool = tools.find((candidate) => candidate.name === name);
    const { output } = (await tool?.execute(params as never, {} as never, {} as never)) ?? {};
    return String((output?.[0] as { text: string } | undefined)?.text);
  };
};

const device = (name: string, active = false) => ({
  id: `${name.toLowerCase()}-id`,
  name,
  type: "Speaker",
  is_active: active,
  is_restricted: false,
  volume_percent: 40,
});

const spotifyError = (status: number, message: string, reason?: string): Reply => ({
  status,
  body: { error: { status, message, ...(reason && { reason }) } },
});

/** A paged list of `items`, answered by the request's offset and limit. */
const paged =
  (items: readonly unknown[]) =>
  ({ query }: Request): Reply => {
    const offset = Number(query.offset);
    const limit = Number(query.limit);
    const end = offset + limit;
    return {
      body: { total: items.length, items: items.slice(offset, end), next: end < items.length ? "more" : null },
    };
  };

const track = (name: string, artist: string, album = "Album") => ({
  item: { name, uri: `spotify:track:${name.replace(/\W/g, "")}`, artists: [{ name: artist }], album: { name: album } },
});

const playlist = (id: string, name: string, snapshot = "s1") => ({
  id,
  name,
  uri: `spotify:playlist:${id}`,
  snapshot_id: snapshot,
});

it("tells what plays and where, signed in with the refresh token", async () => {
  routes["GET /me/player"] = {
    body: {
      is_playing: true,
      shuffle_state: false,
      repeat_state: "off",
      progress_ms: 61_000,
      device: device("Kitchen", true),
      context: { uri: "spotify:playlist:p1" },
      item: {
        name: "Song",
        uri: "spotify:track:1",
        duration_ms: 200_000,
        artists: [{ name: "A" }, { name: "B" }],
        album: { name: "Record" },
      },
    },
  };
  routes["GET /me/player/devices"] = { body: { devices: [device("Kitchen", true), device("Laptop")] } };

  const status = await spotify()("spotify_status");

  expect(status).toContain("Playing: Song by A, B (Record) spotify:track:1");
  expect(status).toContain("At 1:01 of 3:20, on Kitchen, shuffle off, repeat off, from spotify:playlist:p1");
  expect(status).toContain("- Laptop (Speaker, volume 40) id laptop-id");
  expect(requests.every(({ auth }) => auth === "Bearer token1")).toBe(true);
});

it("says when nothing plays and Spotify is open nowhere", async () => {
  routes["GET /me/player/devices"] = { body: { devices: [] } };

  expect(await spotify()("spotify_status")).toBe("Nothing is playing.\nNo devices: Spotify is not open anywhere.");
});

it("keeps the access token until it expires", async () => {
  const call = spotify();
  await call("spotify_control", { action: "next" });
  await call("spotify_control", { action: "pause" });

  expect(tokens).toBe(1);
});

it("signs in again when Spotify no longer takes the access token", async () => {
  let first = true;
  routes["POST /me/player/next"] = () => (first ? ((first = false), spotifyError(401, "expired")) : { status: 204 });

  await spotify()("spotify_control", { action: "next" });

  expect(requests.map(({ auth }) => auth)).toEqual(["Bearer token1", "Bearer token2"]);
});

it("says to log in again when the refresh token stops working", async () => {
  await expect(spotify("revoked")("spotify_control", { action: "next" })).rejects.toThrow("pnpm spotify:login");
});

it("plays a track from its playlist, on a device named by the model", async () => {
  routes["GET /me/player/devices"] = { body: { devices: [device("Kitchen")] } };

  await spotify()("spotify_play", { uri: "spotify:track:1", playlist: "spotify:playlist:p1", device: "kitchen" });

  expect(requests.at(-1)).toMatchObject({
    method: "PUT",
    path: "/me/player/play",
    query: { device_id: "kitchen-id" },
    body: { context_uri: "spotify:playlist:p1", offset: { uri: "spotify:track:1" } },
  });
});

it.each([
  [{ uri: "spotify:track:1" }, { uris: ["spotify:track:1"] }],
  [{ uri: "spotify:album:1" }, { context_uri: "spotify:album:1" }],
  [{ playlist: "spotify:playlist:1" }, { context_uri: "spotify:playlist:1" }],
  [{}, undefined],
])("plays %j", async (params, body) => {
  await spotify()("spotify_play", params);

  expect(requests).toEqual([expect.objectContaining({ path: "/me/player/play", body })]);
});

it("names the devices there are when asked for one that is not", async () => {
  routes["GET /me/player/devices"] = { body: { devices: [device("Kitchen")] } };

  await expect(spotify()("spotify_play", { device: "Car" })).rejects.toThrow("No device Car. Devices: Kitchen");
  expect(requests.map(({ path }) => path)).toEqual(["/me/player/devices"]);
});

it("says what to do when no device is active", async () => {
  routes["PUT /me/player/pause"] = spotifyError(
    404,
    "Player command failed: No active device found",
    "NO_ACTIVE_DEVICE",
  );

  await expect(spotify()("spotify_control", { action: "pause" })).rejects.toThrow("Name a device from spotify_status");
});

it("says that playback needs Premium", async () => {
  routes["POST /me/player/next"] = spotifyError(403, "Player command failed: Premium required", "PREMIUM_REQUIRED");

  await expect(spotify()("spotify_control", { action: "next" })).rejects.toThrow("needs Premium");
});

it("sets the volume and queues tracks", async () => {
  const call = spotify();
  await call("spotify_control", { action: "volume", volume: 30 });
  await call("spotify_queue", { uri: "spotify:track:1" });

  expect(requests).toMatchObject([
    { method: "PUT", path: "/me/player/volume", query: { volume_percent: "30" } },
    { method: "POST", path: "/me/player/queue", query: { uri: "spotify:track:1" } },
  ]);
  await expect(call("spotify_control", { action: "volume" })).rejects.toThrow("volume is needed");
  // A playlist is not something the queue takes, and the tool says so itself rather than in its schema.
  await expect(call("spotify_queue", { uri: "spotify:playlist:16d3aaitHSmcT4pYiA3CR6" })).rejects.toThrow(
    "Not a track or episode",
  );
});

it("waits as long as Spotify asks when there were too many requests", async () => {
  let first = true;
  routes["POST /me/player/next"] = () =>
    first ? ((first = false), { status: 429, headers: { "retry-after": "0" } }) : { status: 204 };

  expect(await spotify()("spotify_control", { action: "next" })).toBe("Done.");
  expect(requests).toHaveLength(2);
});

it("fails when Spotify is down", async () => {
  const call = spotify();
  server.closeAllConnections();
  server.close();

  await expect(call("spotify_status")).rejects.toThrow();
});

it("finds tracks in a playlist of thousands, across all its pages", async () => {
  const many = Array.from({ length: 3000 }, (_, index) => track(`Filler ${index}`, "Nobody"));
  many[2500] = track("Hyvää yötä", "Ääniartisti", "Yö");
  routes["GET /me/playlists"] = paged([playlist("big", "Everything")]);
  routes["GET /playlists/big/items"] = paged(many);

  const found = await spotify()("spotify_search_playlists", { query: "hyvaa AANIARTISTI" });

  expect(found).toBe(
    "Tracks:\n- Hyvää yötä by Ääniartisti (Yö) spotify:track:Hyvyt, in Everything spotify:playlist:big",
  );
  expect(requests.filter(({ path }) => path === "/playlists/big/items")).toHaveLength(60);
});

it("lists a track once with every playlist it is in, and playlists by name", async () => {
  routes["GET /me/playlists"] = paged([playlist("a", "Running"), playlist("b", "Sunday running")]);
  routes["GET /playlists/a/items"] = paged([track("Run", "X"), track("Walk", "Y")]);
  routes["GET /playlists/b/items"] = paged([track("Run", "X")]);

  expect(await spotify()("spotify_search_playlists", { query: "run" })).toBe(
    [
      "Playlists:",
      "- Running spotify:playlist:a",
      "- Sunday running spotify:playlist:b",
      "Tracks:",
      "- Run by X (Album) spotify:track:Run, in Running spotify:playlist:a; Sunday running spotify:playlist:b",
    ].join("\n"),
  );
});

it("reads a playlist again only when it changed", async () => {
  let snapshot = "s1";
  let tracks = [track("Old", "X")];
  routes["GET /me/playlists"] = (request) => paged([playlist("a", "Mix", snapshot)])(request);
  routes["GET /playlists/a/items"] = (request) => paged(tracks)(request);
  const call = spotify();

  await call("spotify_search_playlists", { query: "old" });
  tracks = [track("New", "X")];
  expect(await call("spotify_search_playlists", { query: "new" })).toBe("Nothing found.");
  snapshot = "s2";
  expect(await call("spotify_search_playlists", { query: "new" })).toContain("New by X");
  expect(requests.filter(({ path }) => path === "/playlists/a/items")).toHaveLength(2);
});

it("says which followed playlists it could not search", async () => {
  routes["GET /me/playlists"] = paged([playlist("own", "Mine"), playlist("theirs", "Today's Hits")]);
  routes["GET /playlists/own/items"] = paged([track("Song", "X")]);
  routes["GET /playlists/theirs/items"] = spotifyError(403, "Forbidden");

  expect(await spotify()("spotify_search_playlists", { query: "song" })).toBe(
    [
      "Tracks:",
      "- Song by X (Album) spotify:track:Song, in Mine spotify:playlist:own",
      "Not searched: the tracks of 1 followed playlists, which Spotify shares only with their owners.",
    ].join("\n"),
  );
});

it("shows the first matches and how many more there are", async () => {
  routes["GET /me/playlists"] = paged([playlist("a", "Mix")]);
  routes["GET /playlists/a/items"] = paged(Array.from({ length: 45 }, (_, index) => track(`Love ${index}`, "X")));

  const found = await spotify()("spotify_search_playlists", { query: "love" });

  expect(found.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(30);
  expect(found).toContain("15 more tracks match");
});

/** The track uris of the last play request. */
const played = () => requests.findLast(({ path }) => path === "/me/player/play")?.body as { uris: string[] };

const withArtists = (name: string, ...artists: string[]) => ({
  item: { name, uri: `spotify:track:${name}`, artists: artists.map((artist) => ({ name: artist })) },
});

it("lists a playlist's artists, most tracks first", async () => {
  routes["GET /me/playlists"] = paged([playlist("a", "Mix")]);
  routes["GET /playlists/a/items"] = paged([
    withArtists("1", "Zed"),
    withArtists("2", "Abba", "Zed"),
    withArtists("3", "Bach"),
    { item: null },
  ]);

  expect(await spotify()("spotify_playlist_artists", { playlist: "spotify:playlist:a" })).toBe("Zed 2; Abba 1; Bach 1");
});

it("refuses the artists of a playlist that is not the owner's", async () => {
  routes["GET /me/playlists"] = paged([playlist("theirs", "Hits")]);
  routes["GET /playlists/theirs/items"] = spotifyError(403, "Forbidden");
  const call = spotify();

  await expect(call("spotify_playlist_artists", { playlist: "spotify:playlist:theirs" })).rejects.toThrow(
    "only with its owner",
  );
  await expect(call("spotify_playlist_artists", { playlist: "spotify:playlist:other" })).rejects.toThrow(
    'No playlist "spotify:playlist:other". The owner\'s playlists: Hits spotify:playlist:theirs',
  );
});

it("plays a mix of a playlist's tracks by the chosen artists, at most 100", async () => {
  const tracks = [
    ...Array.from({ length: 150 }, (_, index) => withArtists(`jazz${index}`, "Miles Davis")),
    withArtists("feat", "Someone", "John Coltrane"),
    withArtists("rock", "Metallica"),
  ];
  routes["GET /me/playlists"] = paged([playlist("a", "Everything")]);
  routes["GET /playlists/a/items"] = paged(tracks);

  expect(
    await spotify()("spotify_play", { playlist: "spotify:playlist:a", artists: ["miles davis", "John Coltrane"] }),
  ).toBe("Playing 100 tracks.");
  const { uris } = played();
  expect(uris).toHaveLength(100);
  expect(new Set(uris).size).toBe(100);
  expect(uris).not.toContain("spotify:track:rock");
});

it("plays every matching track when there are few, and fails when there are none", async () => {
  routes["GET /me/playlists"] = paged([playlist("a", "Mix")]);
  routes["GET /playlists/a/items"] = paged([
    withArtists("1", "Bach"),
    withArtists("2", "Bach"),
    withArtists("3", "Abba"),
  ]);
  const call = spotify();

  await call("spotify_play", { playlist: "spotify:playlist:a", artists: ["Bach"] });
  const { uris } = played();
  expect(uris.toSorted()).toEqual(["spotify:track:1", "spotify:track:2"]);

  await expect(call("spotify_play", { playlist: "spotify:playlist:a", artists: ["Nobody"] })).rejects.toThrow(
    "No tracks by Nobody",
  );
  await expect(call("spotify_play", { artists: ["Bach"] })).rejects.toThrow("artists needs a playlist");
});

it("takes a playlist by bare id, and says how to pass one when artists come without it", async () => {
  routes["GET /me/playlists"] = paged([playlist("a", "Mix")]);
  routes["GET /playlists/a/items"] = paged([withArtists("1", "Bach")]);
  const call = spotify();

  // What the model actually sends when it has read the id somewhere.
  expect(await call("spotify_play", { playlist: "a", artists: ["Bach"] })).toBe("Playing 1 tracks.");
  expect(played().uris).toEqual(["spotify:track:1"]);

  // An empty one is still a lookup; a wrong name says which playlists there are, not that a playlist is missing.
  await expect(call("spotify_play", { artists: ["Bach"], playlist: "Nope" })).rejects.toThrow("No playlist");
  await expect(call("spotify_play", { uri: "spotify:track:1", artists: ["Bach"], playlist: "a" })).rejects.toThrow(
    "Give artists with playlist, or a uri alone, not both",
  );
});

it("turns song events on and off, off until turned on", async () => {
  const watch = openSpotifyWatch(watchPath);
  const call = spotify();
  expect(await watch.isOn()).toBe(false);

  await call("spotify_watch", { on: true });
  expect(await watch.isOn()).toBe(true);
  await call("spotify_watch", { on: false });
  expect(await watch.isOn()).toBe(false);
});

it("tells what plays also when it is a podcast", async () => {
  routes["GET /me/player"] = ({ query }) =>
    query.additional_types?.includes("episode")
      ? {
          body: {
            is_playing: true,
            shuffle_state: false,
            repeat_state: "off",
            progress_ms: 0,
            device: device("Kitchen", true),
            context: null,
            item: { name: "Episode 1", uri: "spotify:episode:1", duration_ms: 60_000, show: { name: "Show" } },
          },
        }
      : { status: 204 };
  routes["GET /me/player/devices"] = { body: { devices: [device("Kitchen", true)] } };

  expect(await spotify()("spotify_status")).toContain("Playing: Episode 1 by Show spotify:episode:1");
});

it("sends one request at a time, however many pages a search reads", async () => {
  let inFlight = 0;
  let most = 0;
  routes["GET /me/playlists"] = paged(Array.from({ length: 5 }, (_, index) => playlist(`p${index}`, `List ${index}`)));
  for (let index = 0; index < 5; index++)
    routes[`GET /playlists/p${index}/items`] = async (request) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((done) => setTimeout(done, 5));
      inFlight--;
      return paged(Array.from({ length: 500 }, (_, n) => track(`t${index}x${n}`, "X")))(request);
    };

  await spotify()("spotify_search_playlists", { query: "nothing" });

  expect(most).toBe(1);
});

it("takes a device id as it is", async () => {
  const id = "0d1841b0976bae2a3a310dd74c0f3df354899bc8";
  await spotify()("spotify_play", { device: id });

  expect(requests).toMatchObject([{ path: "/me/player/play", query: { device_id: id } }]);
});

it("lists the playlists with their sizes, without reading a track", async () => {
  routes["GET /me/playlists"] = paged([
    { ...playlist("a", "Everything"), items: { href: "x", total: 3012 } },
    playlist("b", "Followed"),
  ]);

  expect(await spotify()("spotify_playlists")).toBe(
    "Everything spotify:playlist:a 3012 tracks\nFollowed spotify:playlist:b ? tracks",
  );
  expect(requests.map(({ path }) => path)).toEqual(["/me/playlists"]);
});

it("says when there are no playlists", async () => {
  routes["GET /me/playlists"] = paged([]);

  expect(await spotify()("spotify_playlists")).toBe("No playlists.");
});

it("searches one playlist only, reading no other", async () => {
  routes["GET /me/playlists"] = paged([playlist("a", "Everything"), playlist("b", "Other")]);
  routes["GET /playlists/a/items"] = paged([track("Song", "X")]);
  routes["GET /playlists/b/items"] = paged([track("Song two", "Y")]);
  const call = spotify();

  expect(await call("spotify_search_playlists", { query: "song", playlist: "spotify:playlist:a" })).toBe(
    "Tracks:\n- Song by X (Album) spotify:track:Song, in Everything spotify:playlist:a",
  );
  expect(requests.some(({ path }) => path === "/playlists/b/items")).toBe(false);
  await expect(call("spotify_search_playlists", { query: "song", playlist: "spotify:playlist:gone" })).rejects.toThrow(
    'No playlist "spotify:playlist:gone"',
  );
});

it("takes a playlist by its name or id too, case and accents aside", async () => {
  routes["GET /me/playlists"] = paged([playlist("abc123", "Kesä (੭｡╹▿╹｡)੭"), playlist("b", "Other")]);
  routes["GET /playlists/abc123/items"] = paged([withArtists("1", "Barry White"), withArtists("2", "Abba")]);
  const call = spotify();

  expect(await call("spotify_playlist_artists", { playlist: "kesa (੭｡╹▿╹｡)੭" })).toBe("Abba 1; Barry White 1");
  expect(await call("spotify_playlist_artists", { playlist: "abc123" })).toBe("Abba 1; Barry White 1");
  await call("spotify_play", { uri: "spotify:track:1", playlist: "abc123" });
  expect(played()).toEqual({ context_uri: "spotify:playlist:abc123", offset: { uri: "spotify:track:1" } });
  await call("spotify_play", { uri: "spotify:track:1", playlist: "spotify:playlist:" }).catch(() => undefined);
  expect(requests.at(-1)?.path).toBe("/me/playlists");
});

it("names the playlists there are when given one that is not, such as a uri without its id", async () => {
  routes["GET /me/playlists"] = paged([playlist("a", "Mix")]);

  await expect(spotify()("spotify_playlist_artists", { playlist: "spotify:playlist:" })).rejects.toThrow(
    'No playlist "spotify:playlist:". The owner\'s playlists: Mix spotify:playlist:a',
  );
});

it("goes on from where a read cut short by too many requests stopped", async () => {
  const tracks = Array.from({ length: 500 }, (_, index) => track(`t${index}`, "X"));
  let refusals = 0;
  routes["GET /me/playlists"] = paged([playlist("a", "Big")]);
  routes["GET /playlists/a/items"] = (request) => {
    // Every try at one page is refused, until the read has given up once.
    if (request.query.offset === "250" && refusals < 4) {
      refusals++;
      return { status: 429, headers: { "retry-after": "0" } };
    }
    return paged(tracks)(request);
  };
  const call = spotify();

  await expect(call("spotify_search_playlists", { query: "t1" })).rejects.toThrow("Try again after that");
  const before = requests.filter(({ path }) => path === "/playlists/a/items").length;
  expect(await call("spotify_search_playlists", { query: "t499" })).toContain("t499 by X");
  const again = requests.filter(({ path }) => path === "/playlists/a/items").slice(before);
  expect(again.map(({ query }) => query.offset)).toEqual(["0", "250"]);
});

it("does not ask again while Spotify wants a long wait", async () => {
  routes["POST /me/player/next"] = { status: 429, headers: { "retry-after": "3600" } };
  const call = spotify();

  await expect(call("spotify_control", { action: "next" })).rejects.toThrow("wait 3600 s more");
  await expect(call("spotify_control", { action: "pause" })).rejects.toThrow("Spotify asks to wait");
  expect(requests).toHaveLength(1);
});

it("leaves time between requests", async () => {
  const call = spotify("refresh", 50);
  await call("spotify_control", { action: "next" });
  await call("spotify_control", { action: "next" });

  expect(requests).toHaveLength(2);
  const [first, second] = sent;
  expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(45);
});

const reads = () => requests.filter(({ path }) => path.endsWith("/items")).length;

it("keeps the tracks read over a restart, and reads again only what changed", async () => {
  let snapshot = "s1";
  routes["GET /me/playlists"] = (request) => paged([playlist("a", "Big", snapshot), playlist("b", "Small")])(request);
  routes["GET /playlists/a/items"] = paged(Array.from({ length: 120 }, (_, index) => track(`a${index}`, "X")));
  routes["GET /playlists/b/items"] = paged([track("Song", "Y")]);

  await spotify()("spotify_search_playlists", { query: "song" });
  expect(reads()).toBe(4);
  expect(await spotify()("spotify_search_playlists", { query: "a119" })).toContain("a119 by X");
  expect(reads()).toBe(4);
  snapshot = "s2";
  await spotify()("spotify_search_playlists", { query: "song" });
  expect(reads()).toBe(7);
});

it("reads everything again when the kept copy cannot be read", async () => {
  await writeFile(join(dirname(watchPath), "spotify-playlists.json"), "{ half");
  routes["GET /me/playlists"] = paged([playlist("a", "Mix")]);
  routes["GET /playlists/a/items"] = paged([track("Song", "X")]);

  expect(await spotify()("spotify_search_playlists", { query: "song" })).toContain("Song by X");
});

it("does not ask Spotify again before the wait it asked for, also after a restart", async () => {
  routes["POST /me/player/next"] = { status: 429, headers: { "retry-after": "86000" } };

  await expect(spotify()("spotify_control", { action: "next" })).rejects.toThrow("wait 86000 s more");
  await expect(spotify()("spotify_status")).rejects.toThrow("Spotify asks to wait");
  expect(requests).toHaveLength(1);
});
