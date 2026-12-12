// Entrypoint: sends messages posted in the Discord channel to the agent's event bus.
import { loadDiscordConfig } from "../features/discord/config.ts";
import { connectDiscordFeed, discordCursorPath, startDiscordReceiver } from "../features/discord/receiver.ts";
import { eventSocketPath } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();
const config = loadDiscordConfig();
const publisher = createEventPublisher(eventSocketPath(dataDir));

await using feed = await connectDiscordFeed(config);
using _receiver = startDiscordReceiver(feed, publisher, discordCursorPath(dataDir, config.channelId));
log.info("publisher.up", { publisher: "discord" });

await untilStopped();
