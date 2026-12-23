// Entrypoint: sends messages posted in the Discord channel to the agent's event bus.
import { loadConfig } from "../config.ts";
import { loadDiscordConfig } from "../features/discord/config.ts";
import { connectDiscordFeed, discordCursorPath, startDiscordReceiver } from "../features/discord/receiver.ts";
import { createSpeech } from "../features/discord/speech.ts";
import { eventSocketPath } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();
const config = loadDiscordConfig();
// Voice messages are turned into words here, before they reach the agent.
const speech = createSpeech(loadConfig().openrouterApiKey);
const publisher = createEventPublisher(eventSocketPath(dataDir));

await using feed = await connectDiscordFeed(config);
using _receiver = startDiscordReceiver(feed, publisher, discordCursorPath(dataDir, config.channelId), { speech });
log.info("publisher.up", { publisher: "discord" });

await untilStopped();
