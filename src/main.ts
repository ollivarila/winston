import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry } from "@earendil-works/pi-durable";
import { loadConfig } from "./config.ts";
import { startWinston } from "./features/agent/winston.ts";
import { connectDiscord, createDiscordExtension, forwardDiscordMessages } from "./features/discord/discord.ts";
import { InMemoryBus } from "./features/events/bus.ts";
import { startGateway } from "./features/events/gateway.ts";
import { Github } from "./features/github/client.ts";
import { createGithubExtension } from "./features/github/extension.ts";
import { startGithubPoller } from "./features/github/poller.ts";
import { connectMcp, defaultMcpServers, loadMcpConfig } from "./features/mcp/mcp.ts";
import { createObservabilityExtension, logReport } from "./features/observability/extension.ts";
import { openToolEnv } from "./features/sandbox/tool-env.ts";
import { log } from "./shared/log.ts";

const untilStopped = (): Promise<void> => {
  // An empty event loop would exit; keep it busy so sleeping/pending tasks keep running.
  const keepAlive = setInterval(() => {}, 1 << 30);
  return new Promise<void>((done) => {
    process.once("SIGTERM", done);
    process.once("SIGINT", done);
  }).finally(() => clearInterval(keepAlive));
};

const context = BACKGROUND_CONTEXT;
const config = loadConfig();

// Disposed in reverse order on exit, or if a later step fails.
await using toolEnv = openToolEnv(config.sandbox);
const registry = createRegistry();
// Before Discord: messages that arrive between its login and the forwarding below are lost, so nothing slow goes there.
await using _mcp = await connectMcp(loadMcpConfig(defaultMcpServers()), (extension) => registry.install(extension));
await using discord = await connectDiscord(config.discord);
const github = new Github(config.github);
await using winston = await startWinston(
  {
    dataDir: config.dataDir,
    model: config.model,
    workspace: config.sandbox.workspace,
    env: toolEnv.create,
    registry,
    extensions: [
      createObservabilityExtension(),
      createDiscordExtension(discord, { idle: "Waiting for an event" }),
      createGithubExtension(github.tokens, config.github.sourceRepo),
    ],
    onReport: logReport,
  },
  context,
);
// In-process bus for now; producers will move out once a real bus exists.
const bus = new InMemoryBus();
await using _gateway = startGateway({ bus, conversation: winston.root, storage: winston.storage }, context);
// Producers start last: the in-process bus drops events published before the gateway subscribes.
forwardDiscordMessages(discord, bus);
using _githubPoller = startGithubPoller(github, bus, config.github);
log.info("winston.up", { model: config.model });

await untilStopped();
