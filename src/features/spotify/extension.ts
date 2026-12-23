import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineExtension, defineTool, type Extension, section } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { log } from "../../shared/log.ts";
import { type SpotifyClient, SpotifyError, type SpotifyItem, type Track, toTrack } from "./client.ts";
import type { SpotifyWatch } from "./watch.ts";

/** Spotify's page size for playlists and their items. */
const PAGE = 50;
const MAX_MATCHES = 30;
/** Tracks in one mix: enough for hours, and few enough for one request. */
const MAX_MIX = 100;
/** What Spotify device ids look like; anything else is taken for a name. */
const DEVICE_ID = /^[0-9a-f]{40}$/;
const PLAYLIST_URI = /^spotify:playlist:[0-9A-Za-z]+$/;

const PROMPT = `The spotify_ tools control the owner's Spotify: what plays, where, and how loud. Do what the owner asks; do not start, stop or change music on your own.

- Playlists can be given by name, id or uri. When unsure which one the owner means, list them with spotify_playlists.
- Spotify limits how often you may ask. When it says to wait, wait that long before trying again, and do not call several spotify_ tools at once.
- To play something from their playlists, find it with spotify_search_playlists, then play it with spotify_play's kind and id taken from the track's uri, with the playlist given by name or id, so that the playlist goes on after it.
- Never pass a uri to a tool: a value that starts with the spotify prefix arrives cut after it. Give the kind and the id, split from the uri you were given.
- To play a kind of music from a playlist, get its artists with spotify_playlist_artists, choose the ones that fit from what you know of them, and play them with spotify_play's artists and playlist.
- Playback needs a device with Spotify open. When none is active, name one from spotify_status.
- spotify.track_changed events: a new song started, with the next ones. They come only while spotify_watch is on, and each costs a run, so turn it on only when the owner wants you to keep the music going, and off when they are done. Then keep a few songs queued that fit what they asked for; when enough are ahead, do nothing and say nothing.`;

/**
 * Lets the agent control the owner's playback and search the tracks of their own playlists. The tracks read are kept
 * in `dataDir`, so that a restart reads again only the playlists that changed.
 */
export const createSpotifyExtension = (spotify: SpotifyClient, watch: SpotifyWatch, dataDir: string): Extension => {
  const playlists = createPlaylistIndex(spotify, join(dataDir, "spotify-playlists.json"));
  return defineExtension({
    name: "spotify",
    tools: [
      defineTool({
        name: "spotify_status",
        description: "What is playing, where, and which devices can play.",
        parameters: obj({}),
        replay: "safe",
        execute: async (_params, _api, context) => text(await status(spotify, context.abortSignal)),
      }),
      defineTool({
        name: "spotify_play",
        description: `Play a track, album, artist or playlist by kind and id; or, with artists and playlist, up to ${MAX_MIX} of that playlist's tracks by those artists in random order; or resume what was playing when given neither.`,
        parameters: obj({
          // Not a uri: a value beginning `spotify:` reaches a tool cut after that prefix, so the tool builds one instead.
          kind: opt(
            oneOf(["track", "album", "playlist", "artist"], { description: "What to play, when not giving artists" }),
          ),
          id: opt(str({ minLength: 1, description: "The Spotify id of that track, album, playlist or artist" })),
          playlist: opt(
            playlistParameter(
              "For a track: the playlist to go on with after it. For artists: the playlist to take tracks from",
            ),
          ),
          artists: opt(
            arr(str({ minLength: 1 }), { minItems: 1, description: "Names as spotify_playlist_artists gives them" }),
          ),
          device: opt(str({ minLength: 1, description: "Device name or id; default the active one" })),
        }),
        execute: async (params, api, context) => {
          // What reached the tool, before anything is read out of it: a live call lost both the uri's tail and its name.
          log.info("spotify.play_args", { keys: Object.keys(params), ...params });
          const { kind, id } = params;
          if ((kind === undefined) !== (id === undefined)) throw new Error("Give kind and id together, or neither");
          const uri = kind !== undefined && id !== undefined ? `spotify:${kind}:${id}` : undefined;
          return play({ ...params, uri }, api, context, playlists, spotify);
        },
      }),

      defineTool({
        name: "spotify_control",
        description: "Pause, skip, go back, set the volume or turn shuffle on or off, on the active device.",
        parameters: obj({
          action: oneOf(["pause", "next", "previous", "volume", "shuffle_on", "shuffle_off"]),
          volume: opt(int({ minimum: 0, maximum: 100, description: "Percent, for action volume" })),
        }),
        execute: async ({ action, volume }, _api, { abortSignal }) => {
          const command = (method: "PUT" | "POST", path: string, query?: Record<string, string>) =>
            spotify.request(method, `/me/player/${path}`, { ...(query && { query }) }, abortSignal);
          switch (action) {
            case "pause":
              await command("PUT", "pause");
              break;
            case "next":
            case "previous":
              await command("POST", action);
              break;
            case "volume":
              if (volume === undefined) throw new Error("volume is needed for action volume");
              await command("PUT", "volume", { volume_percent: String(volume) });
              break;
            case "shuffle_on":
            case "shuffle_off":
              await command("PUT", "shuffle", { state: String(action === "shuffle_on") });
              break;
          }
          return text("Done.");
        },
      }),
      defineTool({
        name: "spotify_queue",
        description: "Add a track to the end of the queue, to play after what plays now.",
        parameters: obj({
          // As in spotify_play, an id rather than a uri: one that begins `spotify:` arrives cut.
          kind: oneOf(["track", "episode"], { description: "What to queue" }),
          id: str({ minLength: 1, description: "The Spotify id of that track or episode" }),
        }),
        execute: async ({ kind, id }, _api, { abortSignal }) => {
          const uri = `spotify:${kind}:${id}`;
          await spotify.request("POST", "/me/player/queue", { query: { uri } }, abortSignal);
          return text(`Queued ${uri}.`);
        },
      }),
      defineTool({
        name: "spotify_search_playlists",
        description:
          "Find tracks in the owner's playlists by title, artist or album, and playlists by name. Every word must match; case and accents do not matter. Give playlist to search only that one, which is quicker.",
        parameters: obj({
          query: str({ minLength: 1 }),
          playlist: opt(playlistParameter("Search only this one")),
        }),
        replay: "safe",
        execute: async ({ query, playlist }, _api, context) =>
          text(await playlists.search(query, playlist, context.abortSignal)),
      }),
      defineTool({
        name: "spotify_playlists",
        description: "The owner's playlists, own and followed: name, uri and number of tracks. Reads no tracks.",
        parameters: obj({}),
        replay: "safe",
        execute: async (_params, _api, context) => {
          const all = await playlists.list(context.abortSignal);
          if (all.length === 0) return text("No playlists.");
          return text(all.map(({ name, uri, items }) => `${name} ${uri} ${items?.total ?? "?"} tracks`).join("\n"));
        },
      }),
      defineTool({
        name: "spotify_playlist_artists",
        description: "The artists of one of the owner's playlists, with how many of its tracks each has, most first.",
        parameters: obj({ playlist: playlistParameter("The playlist") }),
        replay: "safe",
        execute: async ({ playlist }, _api, { abortSignal }) =>
          text(artistsOf(await playlists.tracks(await playlists.find(playlist, abortSignal), abortSignal))),
      }),
      defineTool({
        name: "spotify_watch",
        description:
          "Turns spotify.track_changed events on or off. On: you get one each time a song starts, within about 10 seconds. Stays as set until changed.",
        parameters: obj({ on: bool() }),
        replay: "safe",
        execute: async ({ on }) => {
          await watch.turn(on);
          log.info("spotify.watch_toggled", { on });
          return text(on ? "On. Events start with the next song." : "Off. No more song events.");
        },
      }),
    ],
    sections: [section("spotify", () => PROMPT)],
  });
};

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

/** Written out, so that a model that sends a misspelt parameter can still see where each value goes. */
const playlistParameter = (description: string): ReturnType<typeof str> =>
  str({ minLength: 1, description: `${description}: its name, id or uri, as spotify_playlists gives them` });

/** One playlist by uri, or by bare id. */
const asUri = (playlist: string): string | undefined =>
  PLAYLIST_URI.test(playlist) ? playlist : IDEA.test(playlist) ? `spotify:playlist:${playlist}` : undefined;

/** A Spotify id: nothing else in these parameter allows a typo to pass for one. */
const IDEA = /^[0-9A-Za-z]{5,}$/;

type Device = {
  readonly id: string | null;
  readonly name: string;
  readonly type: string;
  readonly is_active: boolean;
  readonly is_restricted: boolean;
  readonly volume_percent: number | null;
};

type Playback = {
  readonly is_playing: boolean;
  readonly shuffle_state: boolean;
  readonly repeat_state: string;
  readonly progress_ms: number | null;
  readonly device: Device;
  readonly context: { readonly uri: string } | null;
  readonly item: (SpotifyItem & { readonly duration_ms: number }) | null;
};

const status = async (spotify: SpotifyClient, signal: AbortSignal | undefined): Promise<string> => {
  const [playback, all] = await Promise.all([
    spotify.request("GET", "/me/player", {}, signal) as Promise<Playback | undefined>,
    devices(spotify, signal),
  ]);
  const lines: string[] = [];
  const item = playback?.item;
  if (!playback || !item) lines.push("Nothing is playing.");
  else
    lines.push(
      `${playback.is_playing ? "Playing" : "Paused"}: ${trackLine(toTrack(item))}`,
      `At ${time(playback.progress_ms ?? 0)} of ${time(item.duration_ms)}, on ${playback.device.name}, shuffle ${playback.shuffle_state ? "on" : "off"}, repeat ${playback.repeat_state}${playback.context ? `, from ${playback.context.uri}` : ""}`,
    );
  lines.push(
    all.length === 0 ? "No devices: Spotify is not open anywhere." : "Devices:",
    ...all.map(
      (device) =>
        `- ${device.name} (${device.type}${device.is_active ? ", active" : ""}${device.volume_percent === null ? "" : `, volume ${device.volume_percent}`}${device.is_restricted ? ", cannot be controlled" : ""}) id ${device.id}`,
    ),
  );
  return lines.join("\n");
};

const devices = async (spotify: SpotifyClient, signal: AbortSignal | undefined): Promise<readonly Device[]> =>
  ((await spotify.request("GET", "/me/player/devices", {}, signal)) as { devices: readonly Device[] }).devices;

/** "Name by artists (album) uri", as every tool writes a track. */
const trackLine = ({ name, uri, artists, album }: Track): string =>
  `${name}${artists.length > 0 ? ` by ${artists.join(", ")}` : ""}${album ? ` (${album})` : ""} ${uri}`;

const time = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** The id of the device `wanted` names; an id is taken as it is, since Spotify says so when it is wrong. */
const findDevice = async (spotify: SpotifyClient, wanted: string, signal: AbortSignal | undefined) => {
  if (DEVICE_ID.test(wanted)) return wanted;
  const all = await devices(spotify, signal);
  const device = all.find(({ name }) => name.toLowerCase() === wanted.toLowerCase());
  if (!device?.id) {
    const names = all.map(({ name }) => name).join(", ");
    throw new Error(`No device ${wanted}. ${names ? `Devices: ${names}` : "Spotify is not open anywhere."}`);
  }
  return device.id;
};

type PlaylistIndex = ReturnType<typeof createPlaylistIndex>;
type PlayParams = { uri?: string; playlist?: string; artists?: readonly string[]; device?: string };
type Played = ReturnType<typeof text>;

/** Plays what the parameters ask for, once `spotify_play` has logged them. */
const play = async (
  { uri, playlist, artists, device }: PlayParams,
  _api: unknown,
  { abortSignal }: { abortSignal?: AbortSignal },
  playlists: PlaylistIndex,
  spotify: SpotifyClient,
): Promise<Played> => {
  if (artists && uri) throw new Error("Give artists with playlist, or a uri alone, not both");
  // A whole uri is played as it is; anything else is looked up, and so is a playlist to take tracks from.
  const from =
    playlist !== undefined && (artists || asUri(playlist) === undefined)
      ? await playlists.find(playlist, abortSignal)
      : undefined;
  if (artists && !from) {
    throw new Error(
      "artists needs a playlist: the name, id or uri of one, as spotify_playlists gives them. Call with " +
        '{"playlist": "spotify:playlist:...", "artists": ["..."]}',
    );
  }
  const context = asUri(playlist ?? "") ?? playlist;
  const mix = artists && from ? mixOf(await playlists.tracks(from, abortSignal), artists) : undefined;
  if (mix?.length === 0) throw new Error(`No tracks by ${artists?.join(", ")} in ${from?.name}`);
  const deviceId = device === undefined ? undefined : await findDevice(spotify, device, abortSignal);
  const body = mix ? { uris: mix.map((track) => track.uri) } : playBody(uri, context);
  await spotify.request("PUT", "/me/player/play", { query: { device_id: deviceId }, body }, abortSignal);
  const what = uri ?? context;
  return text(mix ? `Playing ${mix.length} tracks.` : what ? `Playing ${what}.` : "Resumed.");
};

const playBody = (uri: string | undefined, playlist: string | undefined) => {
  if (uri === undefined) return playlist === undefined ? undefined : { context_uri: playlist };
  if (!/^spotify:(track|episode):/.test(uri)) return { context_uri: uri };
  return playlist ? { context_uri: playlist, offset: { uri } } : { uris: [uri] };
};

/** Undefined tracks: a followed playlist, whose tracks Spotify shares only with its owner. */
type Playlist = { readonly name: string; readonly uri: string; readonly tracks: readonly Track[] | undefined };

/** One entry of a playlist; null when the track is no longer available. */
type Entry = { readonly item: SpotifyItem | null };

type ListedPlaylist = {
  readonly id: string;
  readonly name: string;
  readonly uri: string;
  readonly snapshot_id: string;
  /** Only how many tracks it has; Spotify leaves it out for some playlists it does not share. */
  readonly items?: { readonly total: number };
};

type Known = Map<string, { readonly snapshot: string; readonly playlist: Playlist }>;

/** The owner's playlists, kept in the file at `path` and read again only when Spotify says one changed. */
const createPlaylistIndex = (spotify: SpotifyClient, path: string) => {
  let loaded: Promise<Known> | undefined;
  const knownPlaylists = () => (loaded ??= loadKnown(path));
  /** One save at a time, each with all that is known by then. A failed one costs only reading again after a restart. */
  let saving: Promise<void> = Promise.resolve();
  const save = (known: Known) =>
    (saving = saving.then(() =>
      saveKnown(path, known).catch((error: unknown) => log.warn("spotify.playlists_not_saved", { error })),
    ));
  /** Pages of a read cut short, e.g. by Spotify asking to wait, so that trying again goes on from there. */
  const unfinished = new Map<string, { readonly snapshot: string; readonly done: Map<number, readonly Entry[]> }>();

  const listed = (signal: AbortSignal | undefined) => pages<ListedPlaylist>(spotify, "/me/playlists", signal, {});

  const read = async ({ id, name, uri, snapshot_id }: ListedPlaylist, signal: AbortSignal | undefined) => {
    const known = await knownPlaylists();
    const cached = known.get(id);
    if (cached?.snapshot === snapshot_id) return cached.playlist;
    if (unfinished.get(id)?.snapshot !== snapshot_id) unfinished.set(id, { snapshot: snapshot_id, done: new Map() });
    let tracks: Track[] | undefined;
    try {
      const items = await pages<Entry>(
        spotify,
        `/playlists/${id}/items`,
        signal,
        { fields: "total,items(item(name,uri,artists(name),album(name),show(name)))" },
        unfinished.get(id)?.done,
      );
      tracks = items.flatMap(({ item }) => (item ? [toTrack(item)] : []));
    } catch (error) {
      if (!(error instanceof SpotifyError && error.status === 403)) throw error;
    }
    unfinished.delete(id);
    const playlist = { name, uri, tracks };
    known.set(id, { snapshot: snapshot_id, playlist });
    await save(known);
    return playlist;
  };

  return {
    list: listed,
    /** The playlist `wanted` names by its uri, id or name. */
    find: async (wanted: string, signal: AbortSignal | undefined): Promise<ListedPlaylist> =>
      findPlaylist(await listed(signal), wanted),
    /** Its tracks, read only if it changed. */
    tracks: async (playlist: ListedPlaylist, signal: AbortSignal | undefined): Promise<readonly Track[]> => {
      const { tracks } = await read(playlist, signal);
      if (!tracks) throw new Error(`Spotify shares the tracks of ${playlist.name} only with its owner`);
      return tracks;
    },
    /** What matches `query`, in `only` or in all of them, as text for the model. */
    search: async (query: string, only: string | undefined, signal: AbortSignal | undefined): Promise<string> => {
      const current = await listed(signal);
      // Playlists that are gone are forgotten, when the file is next written.
      const ids = new Set(current.map(({ id }) => id));
      const known = await knownPlaylists();
      for (const id of known.keys()) if (!ids.has(id)) known.delete(id);
      const chosen = only === undefined ? current : [findPlaylist(current, only)];
      const all = await Promise.all(chosen.map((playlist) => read(playlist, signal)));
      const words = normalize(query).split(/\s+/).filter(Boolean);
      const matches = (searched: string) => {
        const haystack = normalize(searched);
        return words.every((word) => haystack.includes(word));
      };
      const tracks = new Map<string, { track: Track; in: Playlist[] }>();
      for (const playlist of all)
        for (const track of playlist.tracks ?? []) {
          if (!matches(`${track.name} ${track.artists.join(" ")} ${track.album}`)) continue;
          const found = tracks.get(track.uri) ?? { track, in: [] };
          if (!found.in.includes(playlist)) found.in.push(playlist);
          tracks.set(track.uri, found);
        }
      return render(
        all.filter((playlist) => matches(playlist.name)),
        [...tracks.values()],
        all.filter((playlist) => !playlist.tracks).length,
      );
    },
  };
};

/**
 * Every item of a paged list. Reads the first page for the total, then the rest at once; the client keeps how many
 * run at the same time in check.
 */
const pages = async <I>(
  spotify: SpotifyClient,
  path: string,
  signal: AbortSignal | undefined,
  query: Record<string, string>,
  /** Pages already read, by offset; filled in as pages arrive, so a failed read keeps what it got. */
  done = new Map<number, readonly I[]>(),
): Promise<I[]> => {
  const page = async (offset: number) => {
    const { total, items } = (await spotify.request(
      "GET",
      path,
      { query: { ...query, limit: String(PAGE), offset: String(offset) } },
      signal,
    )) as { readonly total: number; readonly items: readonly I[] };
    done.set(offset, items);
    return total;
  };
  const total = await page(0);
  const offsets = Array.from({ length: Math.ceil(total / PAGE) - 1 }, (_, index) => (index + 1) * PAGE);
  await Promise.all(offsets.filter((offset) => !done.has(offset)).map(page));
  return [0, ...offsets].flatMap((offset) => done.get(offset) ?? []);
};

/** What was kept; nothing if there is no file or it cannot be read, since it is only a copy of what Spotify has. */
const loadKnown = async (path: string): Promise<Known> => {
  try {
    const stored = JSON.parse(await readFile(path, "utf8")) as Record<
      string,
      { snapshot: string; name: string; uri: string; tracks: Track[] | null }
    >;
    return new Map(
      Object.entries(stored).map(([id, { snapshot, name, uri, tracks }]) => [
        id,
        { snapshot, playlist: { name, uri, tracks: tracks ?? undefined } },
      ]),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") log.warn("spotify.playlists_unreadable", { error });
    return new Map();
  }
};

/** Renamed into place, so a crash never leaves half of it. */
const saveKnown = async (path: string, known: Known): Promise<void> => {
  const stored = Object.fromEntries(
    [...known].map(([id, { snapshot, playlist }]) => [id, { snapshot, ...playlist, tracks: playlist.tracks ?? null }]),
  );
  await writeFile(`${path}.tmp`, JSON.stringify(stored));
  await rename(`${path}.tmp`, path);
};

/** By uri, id or name, case and accents aside; when none fits, says which there are, so the next try can. */
const findPlaylist = (listed: readonly ListedPlaylist[], wanted: string): ListedPlaylist => {
  const name = normalize(wanted.trim());
  const found =
    listed.find(({ uri, id }) => uri === wanted || id === wanted) ??
    listed.find((playlist) => normalize(playlist.name) === name);
  if (found) return found;
  const names = listed.map((playlist) => `${playlist.name} ${playlist.uri}`).join("; ");
  throw new Error(`No playlist "${wanted}". ${names ? `The owner's playlists: ${names}` : "The owner has none."}`);
};

const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

const render = (
  playlists: readonly Playlist[],
  tracks: readonly { readonly track: Track; readonly in: readonly Playlist[] }[],
  unreadable: number,
): string => {
  const lines: string[] = [];
  if (playlists.length > 0)
    lines.push("Playlists:", ...playlists.map((playlist) => `- ${playlist.name} ${playlist.uri}`));
  if (tracks.length > 0) {
    lines.push(
      "Tracks:",
      ...tracks
        .slice(0, MAX_MATCHES)
        .map(
          ({ track, in: found }) =>
            `- ${trackLine(track)}, in ${found.map((playlist) => `${playlist.name} ${playlist.uri}`).join("; ")}`,
        ),
    );
    if (tracks.length > MAX_MATCHES)
      lines.push(`${tracks.length - MAX_MATCHES} more tracks match. Add a word to narrow it.`);
  }
  if (lines.length === 0) lines.push("Nothing found.");
  if (unreadable > 0)
    lines.push(
      `Not searched: the tracks of ${unreadable} followed playlists, which Spotify shares only with their owners.`,
    );
  return lines.join("\n");
};

/** Up to `MAX_MIX` of the tracks with any of `artists`, in random order. */
const mixOf = (tracks: readonly Track[], artists: readonly string[]): Track[] => {
  const wanted = new Set(artists.map(normalize));
  const unique = new Map<string, Track>();
  for (const track of tracks)
    if (track.artists.some((artist) => wanted.has(normalize(artist)))) unique.set(track.uri, track);
  const mix = [...unique.values()];
  for (let index = mix.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [mix[index], mix[other]] = [mix[other] as Track, mix[index] as Track];
  }
  return mix.slice(0, MAX_MIX);
};

/** One line, most tracks first: a playlist of thousands has hundreds of artists. */
const artistsOf = (tracks: readonly Track[]): string => {
  const counts = new Map<string, number>();
  for (const track of tracks) for (const artist of track.artists) counts.set(artist, (counts.get(artist) ?? 0) + 1);
  if (counts.size === 0) return "No artists: the playlist is empty.";
  return [...counts]
    .toSorted(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([artist, count]) => `${artist} ${count}`)
    .join("; ");
};
