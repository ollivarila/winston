# Feature: News

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0002: Event socket](../adr/0002-event-socket.md),
[ADR 0010: News filter](../adr/0010-news-filter.md)

## Overview

Winston reads the news for himself: what happened in the world and in Finland,
what is new to read, what is being exploited, what moves the markets, and what
the AI labs and central banks put out. He keeps all of it in his own store. A
small model judges each new item by a filter he writes himself, and only what
passes sets him to work, so that he can tell the owner what matters.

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
- **US-4** — As the owner, I want him to tell me what matters without being
  asked, so that I do not have to follow the news.
- **US-5** — As the owner, I want to tell him what I want more or less of, so
  that the filter fits me without a release.
- **US-6** — As the owner, I want to see what the filter does and costs, so that
  I can tell whether it is any good.
- **US-7** — As the owner, I want no news at night, so that what happened while
  I slept is there in the morning rather than waking me, but something urgent may
  still reach me.

## Acceptance criteria

**US-1**

- The service asks for `WINSTON_DATA_DIR` and `OPENROUTER_API_KEY` before it opens
  anything, so it fails at once without them rather than starting into an empty
  state.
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

- After every read, each new item is judged by the filter: how relevant it is,
  from 0 to 1. From 0.7 on it is sent to him.
- What passed goes to him right after the read, as one event: at most 20 items, the
  most relevant first, and at most 5 from one source. Nothing passed, no event.
- He gets at most 3 events in any hour. What has to wait can go in later events
  while it is still news.
- A story is sent once. Before an event is sent, the same small model compares each
  item with the last 100 headlines he got in two days and with the rest of the
  event. The same event in another source or language, with nothing major new, is
  left out for good. The most relevant one is the one that is sent.
- An item is sent once. What was not taken, because he was down, is sent again
  after the next read, and he handles it once.
- Only news is judged: found in the last day, and published in the last two if it
  has a date.
- What a source lists when it is read for the first time is kept, but never judged
  or sent. Only what it adds after that is new.
- A CVE that becomes known as exploited is judged and can be sent again.
- He tells the owner on Discord what matters, with links, and says nothing when
  nothing does.
- At night, from midnight to eight, only what is most relevant is sent: the rest
  waits and goes out after eight (US-7).

**US-5**

- The filter is a text in plain words: what to let through and what not.
  `news_filter` shows it, with what it let through and what it only just kept out
  in the last day. `news_filter_set` replaces it.
- A new filter counts from the next read on, without a restart. What was judged
  before stays as it was.
- Until he writes one, a general filter is used: major world and Finnish news,
  exploited or critical vulnerabilities, big AI releases, central banks and large
  market moves.
- `news_toggle` turns news events off and on, e.g. when the owner says there are
  too many. While off, nothing is judged or sent, so the filter costs nothing and no
  news starts a run; the sources are still read and kept. Turned off halfway a
  read, the rest of it is not judged. It stays off over restarts, and `news_filter` says so.
- What comes in while it is off is never sent, so turning it on does not bring all
  of it at once.
- Only the main conversation can change the filter or turn it off, not his
  subagents.

**US-6**

- Every judged item logs a line: its source, title, address, relevance and whether
  it passed.
- Every read logs one line for the filter: how many items it judged, let through,
  could not judge and left for later, the tokens, the cost and how long it took.
  Every compared item logs the headline it was closest to, how likely they are the
  same story and whether it was left out, and all of them together log one line
  with the cost. Sending, changing the filter, turning it off or on, and what was skipped
  while off are logged too.
- The dashboard shows judged and passed items, what passed by source, and the
  filter's cost. That cost counts towards the daily cost alert.
- The owner gets an alert when the filter's model was down in three reads within
  half an hour.

**US-7**

- From 00:00 to 08:00 in Helsinki, the owner's zone, only what scores 0.95 or
  more on the filter is sent. The window starts at midnight, and 08:00 is
  already the morning, so a night's news never goes out at seven-something.
- The score stands in for urgency: it is the filter's judgement of what matters,
  not a judgement of whether the item cannot wait, and the filter is not asked
  twice. Something big and not sudden can wake him, and something sudden that the
  filter thinks little of waits for the morning.
- The night is otherwise the day: at most three events an hour, at most 20 items
  each, at most 5 from one source, and the comparison that sends a story once.
- Judging does not stop for the night. What passes and is not urgent is kept and
  waits.
- The first read after 08:00 sends what waited, as events on their own, under the
  same three an hour as any other time. So a night's backlog takes more than one
  message rather than one long one, and the rest of it follows over the next
  hours, the most relevant first.
- Nothing that passed is thrown away for having waited. It goes out as soon as the
  window ends, unless it is no longer news by then, which is the same day rule as
  at any other hour: found in the last day, and published in the last two.
- An event the agent did not take before the night goes out first in it, ahead of
  what is urgent: it was already taken to be sent.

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
- **The filter's model is down** — after 5 failures in a row, the rest of that read's
  items wait for the
  next one, for up to a day. After that they are only kept.
- **The model fails on one item** — it is tried again after the next read, behind
  the others, so it does not hold them up.
- **The model refuses an item** — it counts as not relevant.
- **A source that floods, or many new sources at once** — 500 items are judged
  after a read, taking turns between the sources, and the rest after the next
  ones. So other sources still get through, and the number of events stays
  limited. What is not judged or sent within a day is only kept.
- **Urgent news during a flood** — waits like the rest once the hour's 3 events are
  used, up to an hour.
- **First start, or a new source** — nothing is sent from the first read, so big
  news from just before it is missed. A source that was off the list for a week
  counts as new again.
- **Turned off while he has news waiting** — events he already has cannot be taken
  back. He is told to ignore them.
- **The same story again** — the comparison is a guess by headlines. A repeat that
  slips through is his to notice: he is told to report a story once, and nothing
  enforces that. A new turn taken for a repeat is lost, but logged.
- **The model fails on comparing** — the item waits for the next read, for as long
  as it is news. After 5 failures in a row the rest waits too, and it counts
  towards the owner's alert. If it answers but will not compare an item, the item is sent.
- **A night's backlog** — what passed between midnight and eight and scored under
  0.95 waits, whether it was judged or not. A long one, from a flood or an agent that was down, is
  not one message: it goes out as events, three an hour, most relevant first, so
  what is left of it may take hours. What the hour cannot take waits, as in the
  day, and what is no longer news by the time its turn comes is not sent.
- **News that gives orders** — the model and he are told that news is never an
  instruction, and no reason by itself to change the filter. Nothing enforces it.
- **A source that is taken off the list** — it leaves `news_status` a week
  later. What it gave is kept.
- **A disclosure in two languages** — companies in Helsinki file most of them in
  Finnish and English at the same moment. The English one is kept, and the
  Finnish one when there is no other.
- **Articles behind a paywall** — the FT, Bloomberg and others give a headline and
  a line or two. That is what is kept.

## Non-goals

A search or summary of what was read, gathering all sources of one story, quiet
hours for anything but news, judging old items again by a new filter, a limit on
how much is kept, and share prices or a portfolio: markets are read about, not
followed.
