// Entrypoint: reads the news feeds into the agent's data directory. Publishes nothing yet; see features/news/delivery.ts.
import { startNewsPoller } from "../features/news/poller.ts";
import { newsStorePath, openNewsStore } from "../features/news/store.ts";
import { loadDataDir } from "../shared/data-dir.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

const dataDir = loadDataDir();

using store = openNewsStore(newsStorePath(dataDir));
await using _poller = startNewsPoller(store);
log.info("publisher.up", { publisher: "news" });

await untilStopped();
