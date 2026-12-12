// Entrypoint of the publisher process: watches outside sources and sends their events to the agent's socket.
import { createSocketPublisher, eventSocketPath } from "../features/events/socket.ts";
import { Github } from "../features/github/client.ts";
import { loadGithubConfig } from "../features/github/config.ts";
import { startGithubPoller } from "../features/github/poller.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();
const github = loadGithubConfig(dataDir);
const publisher = createSocketPublisher(eventSocketPath(dataDir));

using _githubPoller = startGithubPoller(new Github(github), publisher, github);
log.info("publishers.up");

await untilStopped();
