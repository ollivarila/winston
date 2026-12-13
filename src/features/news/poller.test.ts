import { expect, it, vi } from "vitest";
import { FEEDS, type PollSummary, startNewsPoller } from "./poller.ts";
import { openNewsStore } from "./store.ts";

const yle = FEEDS[1].url;
const bbc = FEEDS[2].url;

/**
 * A `fetch` that answers every feed with `rss` unless `routes` says otherwise, so no feed fails by accident and the
 * cycle is the same as the real one in what it reads.
 */
const serve =
  (routes: Record<string, () => Response | Promise<Response>> = {}): typeof fetch =>
  async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const route = routes[url];
    if (route) return route();
    if (url.includes("topstories.json")) return Response.json([]);
    if (url.includes("known_exploited_vulnerabilities.json")) {
      return Response.json({ dateReleased: "2026-12-13T00:00:00Z", vulnerabilities: [] });
    }
    if (url.includes("cves/2.0")) return Response.json({ vulnerabilities: [] });
    if (url.includes("nasdaq.com")) return notices();
    return rss();
  };

const rss = (...items: string[]) => new Response(`<rss><channel>${items.join("")}</channel></rss>`);

/** Nasdaq's answer: what companies disclosed, newest first. */
const notices = (...list: Record<string, unknown>[]) => Response.json({ results: { item: list } });

const notice = (id: string, company: string, language: string, published: string) => ({
  headline: `${company} ${language}`,
  messageUrl: `https://view.example.org/view?id=${id}&lang=${language}`,
  company,
  cnsCategory: "Inside information",
  language,
  published,
});

const nasdaq = FEEDS.find(({ parser }) => parser === "nasdaq")?.url ?? "";

const kev = FEEDS.find(({ parser }) => parser === "kev")?.url ?? "";

/** A catalogue the way CISA writes one: every entry it has ever had, newest addition last. */
const catalogue = (...added: string[]) =>
  Response.json({
    dateReleased: "2026-12-13T00:00:00Z",
    count: added.length,
    vulnerabilities: added.map((dateAdded, i) => ({
      cveID: `CVE-2026-${1000 + i}`,
      vendorProject: "Vendor",
      product: "Product",
      vulnerabilityName: `Flaw ${i}`,
      shortDescription: `Description ${i}`,
      dateAdded,
    })),
  });

const item = (id: number) => `<item><title>Story ${id}</title><link>https://example.org/${id}</link></item>`;

const dated = (id: number, date: string) =>
  `<item><title>Story ${id}</title><link>https://example.org/${id}</link><pubDate>${date}</pubDate></item>`;

/** The CVE API's address for a page, built as the code builds it, so a fixture matches it exactly. */
const nvdPage = (startIndex: number, start = "2026-12-13T09:00:00.000Z", end = "2026-12-13T10:00:00.000Z") =>
  `${FEEDS.find(({ parser }) => parser === "nvd")?.url}?${new URLSearchParams({
    lastModStartDate: start,
    lastModEndDate: end,
    resultsPerPage: "2000",
    startIndex: String(startIndex),
  })}`;

const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
};

/** Every line logged, whichever stream it went to, so a level can be asserted rather than assumed. */
const lines = (): { level: string; event: string; feed?: string }[] =>
  [console.log, console.warn, console.error]
    .flatMap((stream) => vi.mocked(stream).mock.calls.map(([written]) => String(written)))
    .map((written) => JSON.parse(written) as { level: string; event: string; feed?: string })
    .filter(({ level }) => level !== undefined);

/** The `news.poll` lines logged, in order. The poller also reads once as it starts, so the last one is the explicit read. */
const polls = (): (PollSummary & { event: string })[] =>
  vi
    .mocked(console.log)
    .mock.calls.map(([written]) => JSON.parse(String(written)) as PollSummary & { event: string })
    .filter(({ event }) => event === "news.poll");

const failures = () => lines().filter(({ event }) => event === "news.feed_failed");

const empties = () => lines().filter(({ event }) => event === "news.feed_empty");

it("logs one summary per cycle: feeds, fetched, fresh, duplicates, duration", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  // One of the two is in the store already, so the cycle counts it as a duplicate.
  store.insert({
    url: "https://example.org/1",
    source: "Yle News",
    title: "Story 1",
    summary: null,
    publishedAt: null,
    seenAt: "2026-12-13T09:00:00.000Z",
  });
  const poller = startNewsPoller(store, {
    fetch: serve({ [yle]: () => rss(item(1), item(2)) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(polls().at(-1)).toMatchObject({
    feeds: FEEDS.length,
    feedsFailed: [],
    fetched: 2,
    fresh: 1,
    skipped: 1,
    durationMs: expect.any(Number),
  });
  vi.restoreAllMocks();
});

it("names the feeds that failed, and the rest still count", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const poller = startNewsPoller(store, {
    fetch: serve({ [yle]: () => new Response("nope", { status: 500 }), [bbc]: () => rss(item(1)) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();

  expect(polls().at(-1)?.feedsFailed).toEqual(["Yle News"]);
  expect(polls().at(-1)?.fetched).toBe(1);
  expect(failures().map(({ feed }) => feed)).toContain("Yle News");
  expect(store.feedHealth().find(({ name }) => name === "Yle News")?.lastError).toContain("500");
  store.close();
  vi.restoreAllMocks();
});

it("says so when a feed answers with nothing, landing on the catches", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const poller = startNewsPoller(store, {
    // An empty cycle: every feed answered and none had anything, which is a broken feed rather than a quiet one.
    fetch: serve({ [yle]: () => rss(), [bbc]: () => rss() }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(empties().map(({ feed }) => feed)).toContain("Yle News");
  vi.restoreAllMocks();
});

it("calls a feed stale once it has not answered for a day", async () => {
  quiet();
  let now = new Date("2026-12-12T00:00:00Z");
  const store = openNewsStore(":memory:", now);
  const poller = startNewsPoller(store, {
    // Yle answers at first, then stops answering at all, as a host that went away would.
    fetch: serve({
      [yle]: () => (now < new Date("2026-12-12T01:00:00Z") ? rss(item(1)) : Promise.reject(new Error("EHOSTUNREACH"))),
    }),
    now: () => now,
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  expect(polls().at(-1)?.stale).not.toContain("Yle News");

  // A day and a bit after its last answer it is stale, and says so in every cycle from then on.
  now = new Date("2026-12-13T06:00:00Z");
  await poller.poll();
  expect(polls().at(-1)?.feedsFailed).toContain("Yle News");
  expect(polls().at(-1)?.stale).toContain("Yle News");
  await poller[Symbol.asyncDispose]();
  store.close();

  vi.restoreAllMocks();
});

it("reads a few feeds at a time, so one slow host does not hold up the cycle", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  let running = 0;
  let most = 0;
  const slow = async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((done) => setTimeout(done, 5));
    running -= 1;
    return rss(item(1));
  };
  const poller = startNewsPoller(store, {
    fetch: serve(Object.fromEntries(FEEDS.map(({ url }) => [url, slow]))),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
    concurrency: 2,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(most).toBe(2);
  vi.restoreAllMocks();
});

it("takes the newest additions from the catalogue on its first read, not its whole history", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const days = ["2024-01-01", "2025-06-01", "2026-12-10", "2026-12-11", "2026-12-12"];
  const poller = startNewsPoller(store, {
    fetch: serve({ [kev]: () => catalogue(...days) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  const stored = store.listRecent(new Date(0));
  store.close();

  // Ten at most, and the newest of them: a catalogue of 1800 entries is not a day's news.
  expect(new Set(stored.map(({ publishedAt }) => publishedAt))).toEqual(
    new Set([
      "2026-12-12T00:00:00.000Z",
      "2026-12-11T00:00:00.000Z",
      "2026-12-10T00:00:00.000Z",
      "2025-06-01T00:00:00.000Z",
      "2024-01-01T00:00:00.000Z",
    ]),
  );
  expect(empties().map(({ feed }) => feed)).not.toContain("CISA KEV");
  vi.restoreAllMocks();
});

it("asks only for what was added after the newest entry it has, so a quiet day cannot hide the next one", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  let entries = ["2026-12-12"];
  const poller = startNewsPoller(store, {
    fetch: serve({ [kev]: () => catalogue(...entries) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();

  // The next day: the catalogue has not changed since, so nothing is new, and it must still be read properly.
  entries = ["2026-12-12"];
  const before = store.listRecent(new Date(0)).map(({ url }) => url);
  await poller.poll();
  expect(polls().at(-1)?.fresh).toBe(0);

  // A new addition is picked up, and only it.
  entries = ["2026-12-12", "2026-12-13"];
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  const fresh = store.listRecent(new Date(0)).filter(({ url }) => !before.includes(url));
  store.close();

  expect(fresh.map((stored) => [stored.url, stored.publishedAt])).toEqual([
    ["https://nvd.nist.gov/vuln/detail/CVE-2026-1001", "2026-12-13T00:00:00.000Z"],
  ]);
  vi.restoreAllMocks();
});

it("waits before its first read, so a unit that is still starting does no network work", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  let fetched = 0;
  const counts = async () => {
    fetched += 1;
    return rss(item(1));
  };
  const poller = startNewsPoller(store, {
    fetch: serve(Object.fromEntries(FEEDS.map(({ url }) => [url, counts]))),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    startDelayMs: 1_000,
  });
  await new Promise((done) => setTimeout(done, 150));
  expect(fetched).toBe(0);

  await new Promise((done) => setTimeout(done, 1_100));
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(fetched).toBeGreaterThan(0);
  vi.restoreAllMocks();
});

it("logs a feed that failed as a warning, not an error, so one hiccup starts no paid run", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const poller = startNewsPoller(store, {
    fetch: serve({ [yle]: () => new Response("nope", { status: 503 }) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(
    lines()
      .filter(({ event }) => event === "news.feed_failed")
      .map(({ level }) => level),
  ).toEqual(["warn"]);
  vi.restoreAllMocks();
});

it("calls the front page failed when none of its stories could be fetched", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const base = FEEDS[0].url;
  const poller = startNewsPoller(store, {
    fetch: serve({
      [base]: () => Response.json([1, 2, 3]),
      // The list answers, every story does not: a broken feed, not a quiet one.
      [base.replace(/topstories\.json$/, "item/1.json")]: () => new Response("gone", { status: 502 }),
      [base.replace(/topstories\.json$/, "item/2.json")]: () => new Response("gone", { status: 502 }),
      [base.replace(/topstories\.json$/, "item/3.json")]: () => new Response("gone", { status: 502 }),
    }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(polls().at(-1)?.feedsFailed).toEqual(["Hacker News"]);
  vi.restoreAllMocks();
});

it("accepts the front page when some stories are gone, which is normal", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const base = FEEDS[0].url;
  const poller = startNewsPoller(store, {
    fetch: serve({
      [base]: () => Response.json([1, 2]),
      // A story deleted between the list and the read answers null, which is not a failure.
      [base.replace(/topstories\.json$/, "item/1.json")]: () => new Response("null"),
      [base.replace(/topstories\.json$/, "item/2.json")]: () =>
        Response.json({ id: 2, type: "story", title: "Story 2" }),
    }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(polls().at(-1)?.feedsFailed).toEqual([]);
  vi.restoreAllMocks();
});

/** One CVE in an answer that says there are three, so a reader must ask again. */
const one = (id: number) =>
  Response.json({
    totalResults: 3,
    vulnerabilities: [
      {
        cve: {
          id: `CVE-2026-${id}`,
          descriptions: [{ lang: "en", value: "A flaw" }],
          published: "2026-12-13T10:00:00.000",
        },
      },
    ],
  });

it("pages the CVE API until it has every result, rather than losing what is past the first page", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  // Three results in total, one per page: a 2000-per-page API that has more than a page would say so this way.
  const poller = startNewsPoller(store, {
    fetch: serve({ [nvdPage(0)]: () => one(100), [nvdPage(2_000)]: () => one(101), [nvdPage(4_000)]: () => one(102) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  const stored = store.listRecent(new Date(0));
  store.close();

  expect(new Set(stored.map(({ title }) => title))).toEqual(new Set(["CVE-2026-100", "CVE-2026-101", "CVE-2026-102"]));
  vi.restoreAllMocks();
});

it("reads a CVE time with no zone as UTC, whatever zone the host is in", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const poller = startNewsPoller(store, {
    fetch: serve({
      [nvdPage(0)]: () =>
        Response.json({
          totalResults: 1,
          vulnerabilities: [
            {
              cve: {
                id: "CVE-2026-200",
                descriptions: [{ lang: "en", value: "A flaw" }],
                published: "2026-12-13T11:17:41.350",
              },
            },
          ],
        }),
    }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    everyMs: 3_600_000,
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  const stored = store.listRecent(new Date(0));
  store.close();

  // 11:17 UTC, not 11:17 in whatever zone the test runs in.
  expect(stored[0]?.publishedAt).toBe("2026-12-13T11:17:41.350Z");
  vi.restoreAllMocks();
});

it("stores what a listed company disclosed once, in English when there is a choice", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const poller = startNewsPoller(store, {
    fetch: serve({
      [nasdaq]: () =>
        notices(
          notice("1", "Both Oyj", "fi", "2026-12-11 17:00:00"),
          notice("2", "Both Oyj", "en", "2026-12-11 17:00:00"),
          notice("3", "Finnish Oyj", "fi", "2026-12-11 17:00:00"),
          // The same company again, this time only in Finnish.
          notice("4", "Both Oyj", "fi", "2026-12-11 09:30:00"),
          // Where the list ends: its English version may be the next one, so it cannot be told to be alone.
          notice("5", "Cut Off Oyj", "fi", "2026-12-07 17:00:00"),
        ),
    }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  const stored = store.listRecent(new Date(0));
  store.close();

  expect(stored.map(({ title, summary, publishedAt }) => ({ title, summary, publishedAt }))).toEqual([
    { title: "Both Oyj en", summary: "Both Oyj: Inside information", publishedAt: "2026-12-11T17:00:00.000Z" },
    { title: "Finnish Oyj fi", summary: "Finnish Oyj: Inside information", publishedAt: "2026-12-11T17:00:00.000Z" },
    { title: "Both Oyj fi", summary: "Both Oyj: Inside information", publishedAt: "2026-12-11T09:30:00.000Z" },
  ]);
  vi.restoreAllMocks();
});

it("counts Nasdaq as failed when it answers with something else than notices", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const poller = startNewsPoller(store, {
    fetch: serve({ [nasdaq]: () => Response.json({ error: "changed" }) }),
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(failures().map(({ feed }) => feed)).toEqual(["Nasdaq Helsinki"]);
  vi.restoreAllMocks();
});

it("names a feed that answers but lists nothing from the last month, as one that moved does", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const poller = startNewsPoller(store, {
    fetch: serve({
      // Its only recent date lies in the future, which is no sign of life.
      [yle]: () => rss(dated(1, "2026-11-01T00:00:00Z"), dated(2, "2027-06-01T00:00:00Z")),
      [bbc]: () => rss(dated(3, "2026-11-20T00:00:00Z"), dated(4, "2020-01-01T00:00:00Z")),
    }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    pollOnStart: false,
  });
  await poller.poll();
  await poller[Symbol.asyncDispose]();
  store.close();

  const named = lines().filter(({ event }) => event === "news.feed_quiet");
  expect(named).toMatchObject([{ level: "warn", feed: "Yle News", newestAt: "2026-11-01T00:00:00.000Z" }]);
  vi.restoreAllMocks();
});

it("does not call a feed quiet because another one gave its items first", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const story = `<item><title>Shared</title><link>https://example.org/1</link><pubDate>2026-12-12T00:00:00Z</pubDate></item>`;
  const poller = startNewsPoller(store, {
    fetch: serve({ [yle]: () => rss(story), [bbc]: () => rss(story) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    pollOnStart: false,
  });
  await poller.poll();
  const health = store.feedHealth().filter(({ url }) => url === yle || url === bbc);
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(health.map(({ newestAt }) => newestAt)).toEqual(["2026-12-12T00:00:00.000Z", "2026-12-12T00:00:00.000Z"]);
  vi.restoreAllMocks();
});

it("hands over after every read, with what it found in the store, also when that failed before", async () => {
  quiet();
  const store = openNewsStore(":memory:");
  const seen: number[] = [];
  const poller = startNewsPoller(store, {
    fetch: serve({ [yle]: () => rss(item(1)) }),
    now: () => new Date("2026-12-13T10:00:00Z"),
    startDelayMs: 0,
    everyMs: 5,
    onPolled: async () => {
      seen.push(store.listRecent(new Date(0)).length);
      if (seen.length === 1) throw new Error("broken once");
    },
  });
  await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1));
  await poller[Symbol.asyncDispose]();
  store.close();

  expect(seen[0]).toBe(1);
  vi.restoreAllMocks();
});
