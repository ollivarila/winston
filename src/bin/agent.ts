import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry } from "@earendil-works/pi-durable";
import { loadConfig } from "../config.ts";
import { startWinston } from "../features/agent/winston.ts";
import { createCronExtension } from "../features/cron/extension.ts";
import { cronJobsPath, openCronJobs } from "../features/cron/jobs.ts";
import { startCronScheduler } from "../features/cron/scheduler.ts";
import { connectDiscord, createDiscordExtension, createPresenceExtension } from "../features/discord/discord.ts";
import { createSpeech } from "../features/discord/speech.ts";
import { connectVoiceRoom } from "../features/discord/voice-room.ts";
import { createVoiceExtension, startVoiceReceiver } from "../features/discord/voice.ts";
import { eventSocketPath, openEventBus } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { startEventRouter } from "../features/events/router.ts";
import { Github } from "../features/github/client.ts";
import { createGithubExtension } from "../features/github/extension.ts";
import { GoalExtension } from "../features/goal/extension.ts";
import { createGrafanaExtension } from "../features/grafana/extension.ts";
import { createLogsExtension } from "../features/logs/extension.ts";
import { connectMcp, defaultMcpServers } from "../features/mcp/mcp.ts";
import { createMemoryExtension } from "../features/memory/extension.ts";
import { createNewsExtension, createNewsFilterExtension } from "../features/news/extension.ts";
import { newsFilterPath, openNewsFilter } from "../features/news/filter.ts";
import { newsStorePath, openNewsReaderWhenReady } from "../features/news/store.ts";
import { memoriesPath, openMemories } from "../features/memory/memories.ts";
import { createObservabilityExtension, logReport } from "../features/observability/extension.ts";
import { startMetricsServer } from "../features/observability/metrics.ts";
import { openToolEnv } from "../features/sandbox/tool-env.ts";
import { createSpotifyClient } from "../features/spotify/client.ts";
import { createSpotifyExtension } from "../features/spotify/extension.ts";
import { openSpotifyWatch, spotifyWatchPath } from "../features/spotify/watch.ts";
import { SubagentExtension } from "../features/subagent/extension.ts";
import { TranscriptExtension } from "../features/transcript/extension.ts";
import { createExa } from "../features/web-search/exa.ts";
import { createWebSearchExtension } from "../features/web-search/extension.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const context = BACKGROUND_CONTEXT;
const config = loadConfig();

// Disposed in reverse order on exit, or if a later step fails.
await using _metrics = config.metrics ? await startMetricsServer(config.metrics, config.dataDir) : undefined;
await using toolEnv = openToolEnv(config.sandbox);
const registry = createRegistry();
await using _mcp = await connectMcp(defaultMcpServers(), (extension) => registry.install(extension));
await using discord = await connectDiscord(config.discord);
using voiceRoom = config.discord.voiceChannelId
  ? await connectVoiceRoom(discord, config.discord.voiceChannelId)
  : undefined;
const speech = createSpeech(config.openrouterApiKey);
const github = new Github(config.github);
const cronJobs = await openCronJobs(cronJobsPath(config.dataDir));
const memories = await openMemories(memoriesPath(config.dataDir));
// Read-only: the poller owns the file in its own process, and this only asks how it is doing.
const news = openNewsReaderWhenReady(newsStorePath(config.dataDir));
await using winston = await startWinston(
  {
    dataDir: config.dataDir,
    model: config.model,
    workspace: config.sandbox.workspace,
    env: toolEnv.create,
    registry,
    extensions: [
      createObservabilityExtension(),
      createPresenceExtension(discord, { idle: "Waiting for an event" }),
      createGithubExtension(github.tokens, config.github.sourceRepo),
      createMemoryExtension(memories),
      createWebSearchExtension(createExa(config.exaApiKey)),
      createNewsExtension(news),
      ...(config.logs ? [createLogsExtension(config.logs)] : []),
    ],
    // Only the root conversation talks to people, schedules work, starts subagents, has goals and a past to search,
    // and plays music.
    rootExtensions: [
      createDiscordExtension(discord),
      ...(voiceRoom ? [createVoiceExtension(voiceRoom, speech)] : []),
      createCronExtension(cronJobs),
      createGrafanaExtension(),
      createNewsFilterExtension(openNewsFilter(newsFilterPath(config.dataDir)), news),
      ...(config.spotify
        ? [
            createSpotifyExtension(
              createSpotifyClient(config.spotify, config.dataDir),
              openSpotifyWatch(spotifyWatchPath(config.dataDir)),
              config.dataDir,
            ),
          ]
        : []),
      SubagentExtension,
      GoalExtension,
      TranscriptExtension,
    ],
    onReport: logReport,
  },
  context,
);
// All events, also those of cron jobs, come in through the bus's socket; see the *-publisher.ts entry points.
await using bus = await openEventBus(eventSocketPath(config.dataDir));
await using _router = startEventRouter({ bus, conversation: winston.root, storage: winston.storage }, context);
if (voiceRoom) startVoiceReceiver(voiceRoom, speech, createEventPublisher(eventSocketPath(config.dataDir)));
await using _cron = startCronScheduler(cronJobs, createEventPublisher(eventSocketPath(config.dataDir)));
log.info("winston.up", { model: config.model });

await untilStopped();
