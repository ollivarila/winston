import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { AssistantEntry } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { loadConfig } from "./config.ts";
import { openWinston } from "./winston.ts";

const context = BACKGROUND_CONTEXT;
const config = loadConfig();
await mkdir(config.workspace, { recursive: true });

const models = createModels();
models.setProvider(openrouterProvider()); // reads OPENROUTER_API_KEY

const storage = await openNodeSqliteStorage(join(config.dataDir, "winston.sqlite"));
const harness = await openWinston({ storage, models, workspace: config.workspace }, context);
const root = await harness.root(context, {
  agent: { model: { provider: "openrouter", modelId: config.model }, cwd: config.workspace },
});
harness.resume();

// Temporary: one-shot prompt from argv until an input channel exists. Local dev only:
// storage allows one writer, so never run this against the daemon's data dir.
const prompt = process.argv.slice(2).join(" ");
if (prompt) {
  const settled = await (await root.submit({ type: "input", content: prompt }, context)).wait(context);
  if (settled.status === "done" && settled.type === "input") {
    const answer = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
    console.log(answer?.model?.[0]);
  } else {
    console.error("unanswered:", settled);
  }
} else {
  // Daemon: stay up until stopped so sleeping/pending tasks keep running.
  console.log(`winston up (model ${config.model})`);
  const keepAlive = setInterval(() => {}, 1 << 30);
  await new Promise<void>((done) => {
    process.once("SIGTERM", done);
    process.once("SIGINT", done);
  });
  clearInterval(keepAlive);
}

await harness.close(context);
