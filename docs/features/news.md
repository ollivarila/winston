# Feature: News

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0002: Event socket](../adr/0002-event-socket.md)

## Overview

Winston reads the news for himself: what happened in the world and in Finland,
what is new to read, what is being exploited, what moves the markets, and what
the AI labs and central banks put out. He keeps all of it in his own store.
Nothing goes to him yet: this is the collecting half, and the delivering half
comes later.

Collecting is cheap, so the breadth comes for free. What is not free is knowing
that it still works, which is why every read reports what it did and every feed
records when it last answered.

## User stories

- **US-1** — As the owner, I want him to scan the sources I chose, so that I do
  not have to tell him what happened.
- **US-2** — As the owner, I want what he read to be kept, so that he can look
  back at any of it rather than only at what just arrived.
- **US-3** — As the owner, I want to see that reading still works, so that a
  source that went away is noticed rather than assumed quiet.
- **US-4** — As the owner, I want him to react on his own later, so that one day
  he can tell me what matters without being prompted. (Not yet: see non-goals.)

## Acceptance criteria

**US-1**

- The service asks for `WINSTON_DATA_DIR` before it opens anything, so it fails
  at once without it rather than starting into an empty state.
- The sources read are these, all of them news unless said otherwise:
  Hacker News front page; Yle News and Yle Uutiset; BBC World; Guardian World;
  NPR World; DW World; France 24; Al Jazeera; Euronews; Politico Europe;
  Bloomberg Politics; NYT World; WSJ World; South China Morning Post; Japan
  Times; The Hindu; ABC Australia; allAfrica; NYT US; Washington Post; NBC News;
  PBS NewsHour; Politico; Axios; Helsingin Sanomat; Iltalehti; Ilta-Sanomat; MTV
  Uutiset; Kauppalehti; Tivi; the Finnish Government's press releases; Simon
  Willison; Lobsters; LWN; Ars Technica; the Cloudflare and GitHub blogs; arXiv
  cs.AI and cs.LG (papers); CISA's known exploited vulnerabilities and the NVD's
  changed CVEs, BleepingComputer, The Record, Krebs on Security and oss-security
  (vulnerabilities); OpenAI, Google DeepMind and Anthropic (the labs); CNBC
  Finance and Economy, WSJ Markets, FT Markets, Bloomberg Markets, the
  Economist's finance section, what companies listed on Nasdaq Helsinki
  disclose, and the press releases of the Bank of Finland, its Bulletin, the
  Federal Reserve and the ECB (markets).
- A source is read every 10 minutes. All of them in a cycle take seconds. The
  first read of a process waits a few seconds, so nothing is fetched while the
  service is still starting.
- An item is stored once, however many times it is listed again. It is the same
  item if the address is the same bar what only says where a click came from.
- Reuters, AP and GitHub trending are not read: the first two answer 401 or 403
  without a subscription, and the third has no feed and would have to be
  scraped.

**US-2**

- Everything read is in one store that is his own, separate from his
  conversation. Nothing is dropped, however old it is.
- An item keeps where it leads, which source and what kind of source, its title,
  its summary, when it was published, when he first saw it, and whether CISA
  counts it as exploited. A CVE the CVE feed saw first and the catalogue later
  calls exploited is one item, with that marked on it.
- Each source also keeps what its last read did: when it was read, when it last
  answered, and the last error.

**US-3**

- Every cycle logs one line: how many sources were read, which failed, how many
  items they gave, how many were new, how many were already stored, and how long
  it took.
- A source that fails is logged by name as a warning, and the rest of the cycle
  goes on. It is not an error, so it does not start a run of his.
- A source that answers with nothing is logged too: a source that goes quiet is
  broken, not calm.
- A source that has not answered for a day is listed as stale in the next cycle's
  line.
- A source that answers, but lists nothing from the last 30 days, is logged by name
  as quiet every cycle. It has probably moved and left the old address behind.
- `news_status`, asked in any conversation, answers with the totals and one line
  per source: its state, when it last answered, when it was last read, its last
  error, its newest item and how much it has given. Before the reader has ever run it says so,
  rather than failing.
- The reader runs as its own service, `winston-publisher@news`. A release starts
  it and checks it like the other services, and its lines are in the same log
  stream as theirs.
- The dashboard shows new items per cycle and failing sources, and alerts when
  no cycle has run for an hour, a source fails three cycles in a row, or a source
  is quiet.

**US-4**

- Nothing is sent to him yet. The place that would decide what to send says so,
  in one function, and inverting it is the whole of the change.

## Edge cases

- **A source that is down** — logged, skipped, and its items are picked up in a
  later cycle if they are still listed then.
- **A source that lists everything it has** — the two vulnerability catalogues
  do. Only what was added since the last read is new. A first read takes the
  newest few rather than the whole history, so a fresh install stores days of
  CVEs rather than years.
- **A catalogue that does not change for a day** — CISA often adds nothing.
  The read compares against the newest entry stored, not against when it last
  looked, so a quiet day cannot hide the next addition.
- **The same story from two sources** — kept twice, once per source: the store
  deduplicates the address, not the event.
- **A source that never gave anything** — it is not called quiet, since there is no
  date to go by. `news_status` shows it with no items.
- **A restart** — the first cycle runs a few seconds after start, and items
  already stored are duplicates rather than news.
- **Slow source** — four sources are read at a time, and each read gives up
  after 10 seconds, so one slow host cannot stall the cycle.
- **Time** — everything is stored in UTC time; what a source says it was
  published is kept as it said it.
- **Two processes, one file** — the reader writes the store in its own service
  and the agent only ever reads it, opened read-only. Both are in WAL mode with a
  busy timeout, so a read still answers while a cycle commits, and the agent
  cannot hold a lock a cycle needs or write to a store it does not own.
- **No store yet** — `news_status` says the reader has not started, and one that
  cannot be read is reported as such, not as an error to the model.
- **A source that is taken off the list** — it leaves `news_status` a week
  later. What it gave is kept.
- **A disclosure in two languages** — companies in Helsinki file most of them in
  Finnish and English at the same moment. The English one is kept, and the
  Finnish one when there is no other.
- **Articles behind a paywall** — the FT, Bloomberg and others give a headline and
  a line or two. That is what is kept.

## Non-goals

Sending anything to the agent, an interest filter, a search or summary of what
was read, a limit on how much is kept, and share prices or a portfolio: markets
are read about, not followed.
