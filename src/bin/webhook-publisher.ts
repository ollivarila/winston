// Entrypoint: receives webhooks and sends what they report to the agent's event bus. One handler per sender.
import { eventSocketPath } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { Github } from "../features/github/client.ts";
import { loadGithubConfig, loadGithubWebhookConfig } from "../features/github/config.ts";
import { createGithubWebhook } from "../features/github/webhook.ts";
import { loadGrafanaWebhookConfig } from "../features/grafana/config.ts";
import { createGrafanaWebhook } from "../features/grafana/webhook.ts";
import { loadWebhookConfig } from "../features/webhook/config.ts";
import { startWebhookServer } from "../features/webhook/server.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();
const github = new Github(loadGithubConfig(dataDir));
// GitHub waits 10 seconds for an answer, so do not wait longer for a restarting agent.
const publisher = createEventPublisher(eventSocketPath(dataDir), { waitMs: 8000 });

await using _server = await startWebhookServer(loadWebhookConfig(), {
  "/github": createGithubWebhook(loadGithubWebhookConfig(), github, publisher),
  "/grafana": createGrafanaWebhook(loadGrafanaWebhookConfig(), publisher),
});
log.info("publisher.up", { publisher: "webhook" });

await untilStopped();
