import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { loadConfig } from "./config.ts";
import { connectDiscord, createDiscordExtension, forwardDiscordMessages, loadDiscordConfig } from "./discord.ts";
import { InMemoryBus } from "./events.ts";
import { startGateway } from "./gateway.ts";
import { openToolEnv } from "./sandbox.ts";
import { openWinston } from "./winston.ts";

const context = BACKGROUND_CONTEXT;
const config = loadConfig();
if (!config.sandbox) await mkdir(config.workspace, { recursive: true });
const toolEnv = openToolEnv(config.workspace, config.sandbox);

const models = createModels();
models.setProvider(openrouterProvider()); // reads OPENROUTER_API_KEY

const discordConfig = loadDiscordConfig();
const discord = discordConfig ? await connectDiscord(discordConfig) : undefined;
const extensions = discord ? [createDiscordExtension(discord)] : [];

const storage = await openNodeSqliteStorage(join(config.dataDir, "winston.sqlite"));
const harness = await openWinston({ storage, models, env: toolEnv.create, extensions }, context);
const agent = { model: { provider: "openrouter", modelId: config.model }, cwd: config.workspace };
const root = await harness.root(context, { agent });
// root() applies the agent only when it creates the conversation; keep a stored one in step with config.
await root.configure(agent, context);
harness.resume();

// Stay up until stopped so events and sleeping/pending tasks keep running.
// In-process bus for now; producers will move out once a real bus exists.
const bus = new InMemoryBus();
const gateway = startGateway({ bus, conversation: root, storage }, context);
if (discord) forwardDiscordMessages(discord, bus);
console.log(`winston up (model ${config.model}, tools ${config.sandbox ? "in sandbox" : "in-process"})`);
const keepAlive = setInterval(() => {}, 1 << 30);
await new Promise<void>((done) => {
  process.once("SIGTERM", done);
  process.once("SIGINT", done);
});
clearInterval(keepAlive);
await discord?.client.destroy();
await gateway.stop();

await harness.close(context);
await toolEnv.close();
