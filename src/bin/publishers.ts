// Entrypoint of the publisher process: watches outside sources and sends their events to the agent's socket.
import { loadDiscordConfig } from "../features/discord/config.ts";
import { connectDiscordFeed, discordCursorPath, startDiscordReceiver } from "../features/discord/receiver.ts";
import { eventSocketPath } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { Github } from "../features/github/client.ts";
import { loadGithubConfig } from "../features/github/config.ts";
import { startGithubPoller } from "../features/github/poller.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();
const discord = loadDiscordConfig();
const github = loadGithubConfig(dataDir);
const publisher = createEventPublisher(eventSocketPath(dataDir));

await using discordFeed = await connectDiscordFeed(discord);
using _discordReceiver = startDiscordReceiver(discordFeed, publisher, discordCursorPath(dataDir, discord.channelId));
using _githubPoller = startGithubPoller(new Github(github), publisher, github);
log.info("publishers.up");

await untilStopped();
