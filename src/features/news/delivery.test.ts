import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WinstonEvent } from "../../shared/events.ts";
import { createNewsDelivery } from "./delivery.ts";
import { newsFilterPath, openNewsFilter } from "./filter.ts";
import { createNewsJudge } from "./judge.ts";
import { type NewsItem, type NewsStore, newsStorePath, openNewsStore } from "./store.ts";

let now: Date;
let dir: string;
let store: NewsStore;
/** Requests the model got, and how it answers the next ones. */
let asked: { state: { title: string }; questions: { relevant: { instructions: string } } }[];
let answer: (title: string) => { status?: number; body: unknown };
/** Titles it was asked to compare with earlier ones, whether two are one story, and whether it can answer that. */
let compared: string[];
let sameStory: (title: string, earlier: string) => boolean;
let comparing: boolean;
let beforeAnswer: () => Promise<void>;
/** Events that reached the agent, and whether it is up. */
let events: WinstonEvent[];
let agentUp: boolean;
let closeServer: () => Promise<unknown>;
let deliver: () => Promise<void>;

const noul = (probability: number) => ({
  body: {
    answers: { relevant: { type: "noul", noul: probability } },
    usage: { input_tokens: 100, cost: 0.5, is_byok: false },
  },
});

/** Answers a question per earlier title, each of which quotes the title. */
const compare = (title: string, questions: Record<string, { instructions: string }>) =>
  comparing
    ? {
        body: {
          answers: Object.fromEntries(
            Object.entries(questions).map(([id, { instructions }]) => {
              const earlier = JSON.parse(/"(?:[^"\\]|\\.)*"/.exec(instructions)?.[0] ?? '""') as string;
              return [id, { type: "noul", noul: sameStory(title, earlier) ? 0.9 : 0.1 }];
            }),
          ),
          usage: { input_tokens: 100, cost: 0.25, is_byok: false },
        },
      }
    : { status: 503, body: { error: { message: "down" } } };

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  now = new Date("2026-12-13T10:00:00Z");
  dir = await mkdtemp(join(tmpdir(), "winston-news-"));
  store = openNewsStore(newsStorePath(dir), now);
  asked = [];
  compared = [];
  sameStory = () => false;
  comparing = true;
  events = [];
  agentUp = true;
  beforeAnswer = async () => {};
  answer = (title) => noul(title.startsWith("Big") ? 0.9 : 0.1);

  const server = createServer((req, res) => {
    void (async () => {
      let body = "";
      for await (const chunk of req) body += String(chunk);
      const request = JSON.parse(body) as (typeof asked)[number];
      const { title } = request.state;
      const relevance = "relevant" in request.questions;
      if (relevance) asked.push(request);
      else compared.push(title);
      await beforeAnswer();
      const { status = 200, body: reply } = relevance ? answer(title) : compare(title, request.questions);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
    })();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closeServer = () => new Promise((done) => server.close(done));

  const run = createNewsDelivery({
    store,
    filter: openNewsFilter(newsFilterPath(dir)),
    judge: createNewsJudge("key", `http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    publisher: {
      publish: async (event) => {
        if (!agentUp) throw new Error("Event bus answered 503");
        events.push(event);
      },
    },
    now: () => now,
  });
  deliver = () => run(new AbortController().signal);
});

afterEach(async () => {
  store.close();
  await closeServer();
  await rm(dir, { recursive: true });
  vi.restoreAllMocks();
});

const add = (title: string, fields: Partial<NewsItem> = {}) =>
  store.insert({
    url: `https://example.org/${title.replaceAll(" ", "-")}`,
    source: "Example",
    title,
    summary: null,
    publishedAt: now.toISOString(),
    seenAt: now.toISOString(),
    ...fields,
  });

const later = (minutes: number) => {
  now = new Date(now.getTime() + minutes * 60_000);
};

const titles = (event: WinstonEvent | undefined) =>
  (event?.data as { items: { title: string }[] } | undefined)?.items.map(({ title }) => title);

const logged = (name: string) =>
  [console.log, console.error]
    .flatMap((stream) => vi.mocked(stream).mock.calls.map(([line]) => JSON.parse(String(line)) as { event: string }))
    .filter(({ event }) => event === name);

it("sends what passes the filter as one event, and each item once", async () => {
  add("Big one");
  add("Big two");
  add("Small one");

  await deliver();
  later(60);
  await deliver();

  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ source: "news", type: "news.items" });
  expect(titles(events[0])?.toSorted()).toEqual(["Big one", "Big two"]);
  expect(asked).toHaveLength(3);
});

it("sends a story once, whichever sources have it, and not again later", async () => {
  sameStory = (title, earlier) => title.includes("ceasefire") && earlier.includes("ceasefire");
  answer = (title) => noul(title === 'Big "ceasefire" deal' ? 0.95 : 0.8);
  add("Big ceasefire at BBC", { source: "BBC" });
  add('Big "ceasefire" deal', { source: "NPR" });
  add("Big earthquake");
  await deliver();
  expect(events.map(titles)).toEqual([['Big "ceasefire" deal', "Big earthquake"]]);

  later(60);
  add("Big ceasefire at Yle", { source: "Yle" });
  await deliver();
  expect(events).toHaveLength(1);
  // It is settled, so it costs nothing more.
  later(10);
  await deliver();
  expect(compared.filter((title) => title === "Big ceasefire at Yle")).toHaveLength(1);

  // Days later it is news again.
  later(3 * 24 * 60);
  add("Big ceasefire anniversary");
  await deliver();
  expect(titles(events[1])).toEqual(["Big ceasefire anniversary"]);
});

it("logs what each item was closest to, and totals with the cost", async () => {
  sameStory = () => true;
  add("Big one");
  await deliver();
  later(10);
  add("Big two");
  await deliver();
  expect(logged("news.compared")).toEqual([
    expect.objectContaining({ title: "Big two", duplicate: true, closest: "Big one", probability: 0.9 }),
  ]);
  expect(logged("news.deduplicated")).toEqual([
    expect.objectContaining({ compared: 1, duplicates: 1, failed: 0, inputTokens: 100, costUsd: 0.25 }),
  ]);
});

it("keeps what could not be compared for the next read", async () => {
  add("Big one");
  await deliver();
  later(10);
  for (let i = 0; i < 8; i += 1) add(`Big ${i}`, { source: `Source ${i}` });
  comparing = false;
  await deliver();
  expect(events).toHaveLength(1);
  expect(compared).toHaveLength(5);
  expect(logged("news.filter_failed")).toEqual([expect.objectContaining({ down: true })]);

  later(10);
  comparing = true;
  await deliver();
  expect(titles(events[1])).toHaveLength(8);
});

it("compares and sends nothing more when turned off halfway comparing", async () => {
  add("Big one");
  await deliver();
  later(10);
  add("Big two");
  add("Big three");
  beforeAnswer = async () => {
    if (compared.length > 0) await openNewsFilter(newsFilterPath(dir)).turn(false);
  };
  await deliver();
  expect(compared).toHaveLength(1);
  expect(events).toHaveLength(1);
});

it("wakes nobody when nothing passes", async () => {
  add("Small one");
  await deliver();
  expect(events).toEqual([]);
});

it("judges by the filter as it is at that moment", async () => {
  await openNewsFilter(newsFilterPath(dir)).write("Only about saunas");
  add("Big one");
  await deliver();
  expect(asked[0]?.questions.relevant.instructions).toContain("Only about saunas");
});

it("judges and sends nothing while turned off, and does not catch up once turned on", async () => {
  const filter = openNewsFilter(newsFilterPath(dir));
  add("Big waiting");
  agentUp = false;
  await deliver();
  agentUp = true;
  asked = [];

  await filter.turn(false);
  add("Big meanwhile");
  await deliver();
  expect(asked).toEqual([]);
  expect(events).toEqual([]);

  await filter.turn(true);
  add("Big after");
  await deliver();
  later(60);
  await deliver();
  expect(asked.map(({ state }) => state.title)).toEqual(["Big after"]);
  expect(events.map(titles)).toEqual([["Big after"]]);
});

it("stops judging and sends nothing when turned off halfway", async () => {
  const filter = openNewsFilter(newsFilterPath(dir));
  for (let i = 0; i < 30; i += 1) add(`Big ${i}`);
  beforeAnswer = () => filter.turn(false);
  await deliver();
  // Only the ones already on their way.
  expect(asked.length).toBeLessThan(10);
  await filter.turn(true);
  beforeAnswer = async () => {};
  await deliver();
  expect(events).toEqual([]);
});

it("logs a verdict per item, and totals with the cost", async () => {
  add("Big one");
  add("Small one");
  await deliver();

  expect(logged("news.judged")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ source: "Example", title: "Big one", relevance: 0.9, passed: true }),
      expect.objectContaining({ source: "Example", title: "Small one", relevance: 0.1, passed: false }),
    ]),
  );
  expect(logged("news.filter")).toEqual([
    expect.objectContaining({ judged: 2, passed: 1, failed: 0, waiting: 0, inputTokens: 200, costUsd: 1 }),
  ]);
});

it("keeps a batch the agent did not take, and sends the same one again after a restart", async () => {
  add("Big one");
  agentUp = false;
  await deliver();
  expect(logged("news.delivery_failed")).toHaveLength(1);

  // The id it was going to be sent with is what lets the agent recognize it.
  const { id } = store.unsentBatch() ?? {};
  store.close();
  store = openNewsStore(newsStorePath(dir), now);
  add("Big two");
  agentUp = true;
  const { id: afterRestart } = store.unsentBatch() ?? {};

  expect(id).toBeDefined();
  expect(afterRestart).toBe(id);
});

it("sends what is new after a batch that had to wait", async () => {
  add("Big one");
  agentUp = false;
  await deliver();
  agentUp = true;
  add("Big two");
  await deliver();
  later(60);
  await deliver();
  expect(events.map(titles)).toEqual([["Big one"], ["Big two"]]);
});

it("sends at most three events in any hour, and what had to wait in the next one", async () => {
  for (const title of ["Big 1", "Big 2", "Big 3", "Big 4", "Big 5"]) {
    add(title);
    await deliver();
    later(10);
  }
  expect(events.map(titles)).toEqual([["Big 1"], ["Big 2"], ["Big 3"]]);
  // What the limit goes by is stored, so a restart does not lift it.
  using reopened = openNewsStore(newsStorePath(dir), now);
  expect(reopened.sentSince(new Date(now.getTime() - 60 * 60_000))).toBe(3);

  // An hour after the first one there is room again.
  later(10);
  await deliver();
  expect(titles(events[3])?.toSorted()).toEqual(["Big 4", "Big 5"]);
  expect(events).toHaveLength(4);
});

it("splits a lot of news over several events, most relevant first", async () => {
  answer = (title) => noul(title === "Big 24" ? 0.99 : 0.8);
  for (let i = 0; i < 25; i += 1) add(`Big ${i}`, { source: `Source ${i % 5}` });
  await deliver();
  later(60);
  await deliver();
  expect(events.map((event) => titles(event)?.length)).toEqual([20, 5]);
  expect(titles(events[0])?.[0]).toBe("Big 24");
});

it("does not let a source that floods push the others out", async () => {
  // More than is judged after one read, all of it newer and more relevant than the other source's item.
  const before = now.toISOString();
  later(1);
  for (let i = 0; i < 600; i += 1) add(`Big spam ${i}`, { source: "Spam" });
  add("Big real", { seenAt: before });
  answer = (title) => noul(title === "Big real" ? 0.75 : 0.99);

  await deliver();

  expect(asked).toHaveLength(500);
  expect(titles(events[0])).toHaveLength(6);
  expect(titles(events[0])).toContain("Big real");
});

it("stops asking a model that is down, and judges the items once it is back", async () => {
  for (let i = 0; i < 30; i += 1) add(`Big ${i}`, { source: `Source ${i}` });
  answer = () => ({ status: 503, body: { error: { message: "down" } } });
  await deliver();

  expect(asked.length).toBeLessThan(30);
  expect(events).toEqual([]);
  expect(logged("news.filter_failed")).toEqual([
    expect.objectContaining({ level: "warn", down: true, error: expect.stringContaining("503") }),
  ]);
  expect(logged("news.filter")).toEqual([expect.objectContaining({ judged: 0, waiting: 30 })]);

  answer = () => noul(0.9);
  await deliver();
  expect(titles(events[0])).toHaveLength(20);
});

it("does not let one item without an answer hold up the others", async () => {
  add("Big one");
  add("Odd one");
  answer = (title) => (title === "Odd one" ? { body: { answers: {} } } : noul(0.9));
  await deliver();
  expect(titles(events[0])).toEqual(["Big one"]);
});

it("is not stopped by items that never get an answer, however many", async () => {
  // The newest of their sources, so they are asked about first.
  for (let i = 0; i < 12; i += 1) add(`Odd ${i}`, { source: `Source ${i}` });
  for (let i = 0; i < 4; i += 1) add(`Big ${i}`, { source: "Other", seenAt: "2026-12-13T09:00:00.000Z" });
  answer = (title) => (title.startsWith("Odd") ? { body: { answers: {} } } : noul(0.9));

  for (let read = 0; read < 3; read += 1) await deliver();

  const sent = events.flatMap((event) => titles(event) ?? []);
  expect(sent.toSorted()).toEqual(["Big 0", "Big 1", "Big 2", "Big 3"]);
});

it("goes on when failures are scattered, and does not call the model down", async () => {
  for (let i = 0; i < 60; i += 1) add(`${i % 6 === 0 ? "Odd" : "Small"} ${i}`, { source: `Source ${i}` });
  let count = 0;
  answer = () => (count++ % 6 === 0 ? { status: 429, body: {} } : noul(0.1));
  await deliver();
  expect(asked).toHaveLength(60);
  expect(logged("news.filter_failed")).toEqual([expect.objectContaining({ failures: 10, down: false })]);
});

it("judges at night and sends nothing but the most relevant, then what passed after eight", async () => {
  now = new Date("2026-12-13T22:00:00Z"); // 00:00 in Helsinki
  add("Big one");
  add("Small one");
  await deliver();
  expect(asked.map(({ state }) => state.title).toSorted()).toEqual(["Big one", "Small one"]);
  expect(events).toEqual([]);
  expect(logged("news.quiet")).toEqual([expect.objectContaining({ level: "info", minRelevance: 0.95 })]);
  expect(store.unsentBatch()).toBeUndefined();

  later(30); // 00:30
  add("Big two");
  await deliver();
  expect(events).toEqual([]);

  later(30); // 01:00
  add("Big three");
  await deliver();
  expect(events).toEqual([]);

  later(6 * 60 + 50); // 07:50, still night
  await deliver();
  expect(events).toEqual([]);

  later(10); // 08:00, when the morning is on
  await deliver();
  expect(titles(events[0])?.toSorted()).toEqual(["Big one", "Big three", "Big two"]);
});

it("sends what is at the top of the scale in the night, and keeps the rest for the morning", async () => {
  answer = (title) => noul(title === "Big urgent" ? 0.95 : title === "Big almost" ? 0.94 : 0.8);
  now = new Date("2026-12-13T22:00:00Z"); // 00:00
  add("Big urgent");
  add("Big almost");
  add("Small one");
  await deliver();
  expect(events.map(titles)).toEqual([["Big urgent"]]);
  // Sent, so the morning does not send it again.
  later(10);
  await deliver();
  expect(events).toHaveLength(1);

  later(8 * 60 - 10); // 08:00
  await deliver();
  expect(titles(events[1])?.toSorted()).toEqual(["Big almost", "Small one"]);
});

it("takes no more of the night's urgent news than the hour holds, and sends the rest later", async () => {
  answer = () => noul(0.99);
  now = new Date("2026-12-13T21:50:00Z"); // 23:50, when the hour is still free
  for (let i = 0; i < 5; i += 1) {
    add(`Big ${i}`);
    await deliver();
    later(10);
  }
  // Three events an hour at most, as in the day: the fourth and fifth waited.
  expect(events).toHaveLength(3);
  expect(events.flatMap((event) => titles(event) ?? [])).toHaveLength(3);

  later(8 * 60); // 08:00
  await deliver();
  expect(titles(events[3])?.toSorted()).toEqual(["Big 3", "Big 4"]);
});

it("sends an urgent item once, whichever source has it", async () => {
  sameStory = (title, earlier) => title.includes("ceasefire") && earlier.includes("ceasefire");
  answer = () => noul(0.99);
  now = new Date("2026-12-13T22:00:00Z"); // 00:00
  add("Big ceasefire at BBC", { source: "BBC" });
  await deliver();
  later(10);
  add("Big ceasefire at Yle", { source: "Yle" });
  await deliver();
  expect(events.map(titles)).toEqual([["Big ceasefire at BBC"]]);
  expect(logged("news.compared")).toEqual([
    expect.objectContaining({ title: "Big ceasefire at Yle", duplicate: true }),
  ]);
});

it("sends a night's backlog on, a batch at a time and under the hourly limit", async () => {
  now = new Date("2026-12-13T22:00:00Z"); // 00:00
  answer = () => noul(0.9);
  // More than the reads after the window judge, so the rest is still waiting when the morning comes.
  for (let i = 1; i <= 1_000; i += 1) add(`Big ${i}`, { source: `Source ${i}` });
  later(8 * 60 - 10); // 07:50, still night
  await deliver();
  expect(events).toEqual([]);
  later(10); // 08:00
  await deliver();
  later(10);
  await deliver();
  later(10);
  await deliver();
  // A night's backlog is not one message, and three is all an hour holds.
  expect(events.map((event) => titles(event)?.length)).toEqual([20, 20, 20]);

  // The rest waits for the next hour, as it would at any other time of day.
  later(10);
  await deliver();
  expect(events).toHaveLength(3);
  later(30);
  await deliver();
  expect(events).toHaveLength(4);
  expect(logged("news.delivered")).toHaveLength(4);
}, 20_000);

it("sends the batch that went unsent before the night too, ahead of what is urgent", async () => {
  now = new Date("2026-12-13T21:40:00Z"); // 23:40, so that the failed batch is before the night
  agentUp = false;
  for (let i = 1; i <= 2; i += 1) add(`Big first ${i}`, { source: `First ${i}` });
  await deliver();
  agentUp = true;
  later(20); // 00:00
  answer = (title) => noul(title === "Big urgent" ? 0.99 : 0.9);
  add("Big urgent");
  await deliver();
  // What failed is not urgent by its score, but it had already been taken to be sent.
  expect(events.map(titles)).toEqual([["Big first 1", "Big first 2"]]);

  later(10);
  await deliver();
  expect(titles(events[1])).toEqual(["Big urgent"]);
});

it("gives up on what the morning would find too old to be news, as at any other hour", async () => {
  now = new Date("2026-12-13T21:00:00Z"); // 23:00
  add("Big one");
  later(6 * 60); // 05:00
  add("Big stale", { publishedAt: "2026-12-01T00:00:00.000Z" });
  later(3 * 60); // 08:00
  await deliver();
  expect(titles(events[0])).toEqual(["Big one"]);
});

it("drops an item the model refuses to judge, instead of asking again", async () => {
  add("Refused");
  answer = () => ({
    body: { answers: { relevant: { type: "refusal" } }, usage: { input_tokens: 100, output_tokens: 0, cost: 0.5 } },
  });
  await deliver();
  await deliver();
  expect(asked).toHaveLength(1);
  expect(events).toEqual([]);
  expect(logged("news.judged")).toEqual([expect.objectContaining({ refused: true, passed: false })]);
});

it("leaves old items alone: a feed's archive, and what waited for more than a day", async () => {
  add("Big archive", { publishedAt: "2026-12-01T00:00:00.000Z" });
  add("Big waiting", { publishedAt: null });
  later(25 * 60);
  await deliver();
  expect(asked).toEqual([]);
  expect(events).toEqual([]);
});

it("leaves alone what a feed listed when it was first read, and sends what it adds after", async () => {
  store.upsertFeed({ url: "https://example.org/feed", name: "Example", parser: "rss", kind: "news" });
  add("Big before");
  store.recordPoll("Example", { error: new Error("cut off halfway") }, now);
  store.recordPoll("Example", {}, now);
  await deliver();
  expect(asked).toEqual([]);

  later(10);
  add("Big after");
  store.recordPoll("Example", {}, now);
  await deliver();
  expect(events.map(titles)).toEqual([["Big after"]]);
});

it("sends a CVE again once it is exploited, however old it is", async () => {
  add("Big CVE");
  await deliver();
  later(30 * 24 * 60);
  add("Big CVE");
  store.insert(
    {
      url: "https://example.org/Big-CVE",
      source: "CISA KEV",
      title: "Big CVE",
      summary: null,
      publishedAt: null,
      seenAt: now.toISOString(),
    },
    { exploitedAt: now.toISOString() },
  );
  await deliver();
  expect(events).toHaveLength(2);
  expect(events[1]?.data).toMatchObject({ items: [{ title: "Big CVE", exploitedAt: now.toISOString() }] });
});

it("counts an event towards the hour also after its only item was judged again", async () => {
  add("Big CVE");
  await deliver();
  const sent = () => store.sentSince(new Date(now.getTime() - 60 * 60_000));
  expect(sent()).toBe(1);
  store.insert(
    { url: "https://example.org/Big-CVE", source: "KEV", title: "", summary: null, publishedAt: null, seenAt: "" },
    { exploitedAt: now.toISOString() },
  );
  expect(sent()).toBe(1);
});

it("takes over a store from before items were judged", async () => {
  const path = join(dir, "old.sqlite");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE item (url TEXT PRIMARY KEY, source TEXT NOT NULL, title TEXT NOT NULL, summary TEXT,
    published_at TEXT, seen_at TEXT NOT NULL, exploited_at TEXT);
    INSERT INTO item VALUES ('https://example.org/1', 'Example', 'Story', NULL, NULL, '2026-12-13T09:00:00.000Z', NULL)`);
  old.close();

  using migrated = openNewsStore(path, now);
  expect(migrated.unjudged(now, 10).map(({ title }) => title)).toEqual(["Story"]);
});
