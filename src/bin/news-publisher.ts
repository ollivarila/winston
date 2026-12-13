// Entrypoint: reads the news feeds into the agent's data directory, and sends what passes the filter to its event bus.
import { eventSocketPath } from "../features/events/bus.ts";
import { createEventPublisher } from "../features/events/publisher.ts";
import { loadNewsConfig } from "../features/news/config.ts";
import { createNewsDelivery } from "../features/news/delivery.ts";
import { newsFilterPath, openNewsFilter } from "../features/news/filter.ts";
import { createNewsJudge } from "../features/news/judge.ts";
import { startNewsPoller } from "../features/news/poller.ts";
import { newsStorePath, openNewsStore } from "../features/news/store.ts";
import { log } from "../shared/log.ts";
import { untilStopped } from "../shared/until-stopped.ts";

// Config first, so a missing one fails before anything is opened or fetched.
const { dataDir, openrouterApiKey } = loadNewsConfig();

using store = openNewsStore(newsStorePath(dataDir));
const onPolled = createNewsDelivery({
  store,
  filter: openNewsFilter(newsFilterPath(dataDir)),
  judge: createNewsJudge(openrouterApiKey),
  publisher: createEventPublisher(eventSocketPath(dataDir)),
});
log.info("publisher.up", { publisher: "news" });

// Started after the log line, and it waits before its first read: no network work while the unit is still coming up.
await using _poller = startNewsPoller(store, { onPolled });

await untilStopped();
