// Entrypoint: tells the agent when a song changes on Spotify, while he has the watch on.
import { eventSocketPath } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { createSpotifyClient } from "../features/spotify/client.ts";
import { loadSpotifyConfig } from "../features/spotify/config.ts";
import { openSpotifyWatch, spotifyWatchPath, startSpotifyWatcher } from "../features/spotify/watch.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();
const config = loadSpotifyConfig();
// Without Spotify set up it stays up doing nothing, so a release does not depend on it.
log.info("publisher.up", { publisher: "spotify", configured: config !== undefined });

await using _watcher = config
  ? startSpotifyWatcher(
      createSpotifyClient(config),
      openSpotifyWatch(spotifyWatchPath(dataDir)),
      createEventPublisher(eventSocketPath(dataDir)),
    )
  : undefined;

await untilStopped();
