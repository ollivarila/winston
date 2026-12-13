// Entrypoint: reads the news feeds into the agent's data directory. Publishes nothing yet; see features/news/delivery.ts.
import { loadNewsConfig } from "../features/news/config.ts";
import { startNewsPoller } from "../features/news/poller.ts";
import { newsStorePath, openNewsStore } from "../features/news/store.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

// Config first, so a missing one fails before anything is opened or fetched.
const { dataDir } = loadNewsConfig();

using store = openNewsStore(newsStorePath(dataDir));
log.info("publisher.up", { publisher: "news" });

// Started after the log line, and it waits before its first read: no network work while the unit is still coming up.
await using _poller = startNewsPoller(store);

await untilStopped();
