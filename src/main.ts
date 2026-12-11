import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { loadConfig } from "./config.ts";
import { connectDiscord, createDiscordExtension, forwardDiscordMessages, loadDiscordConfig } from "./discord.ts";
import { InMemoryBus } from "./events.ts";
import { startGateway } from "./gateway.ts";
import { startWinston } from "./winston.ts";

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
await using discord = await connectDiscord(loadDiscordConfig());
await using winston = await startWinston(config, [createDiscordExtension(discord)], context);
// In-process bus for now; producers will move out once a real bus exists.
const bus = new InMemoryBus();
await using _gateway = startGateway({ bus, conversation: winston.root, storage: winston.storage }, context);
// Producers start last: the in-process bus drops events published before the gateway subscribes.
forwardDiscordMessages(discord, bus);
console.log(`winston up (model ${config.model}, tools ${config.sandbox ? "in sandbox" : "in-process"})`);

await untilStopped();
