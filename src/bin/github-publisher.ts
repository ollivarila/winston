// Entrypoint: sends what happens on Winston's pull requests to the agent's event bus.
import { eventSocketPath } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { Github } from "../features/github/client.ts";
import { loadGithubConfig } from "../features/github/config.ts";
import { startGithubPoller } from "../features/github/poller.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();
const config = loadGithubConfig(dataDir);
const publisher = createEventPublisher(eventSocketPath(dataDir));

using _poller = startGithubPoller(new Github(config), publisher, config);
log.info("publisher.up", { publisher: "github" });

await untilStopped();
