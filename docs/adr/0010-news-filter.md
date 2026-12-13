# ADR 0010: News filter

**Date:** 2026-12-13
**Related:** [Feature: News](../features/news.md) ·
[ADR 0002: Event socket](0002-event-socket.md)

## Context

The feeds give hundreds to thousands of new items a day. Every event is a run of
the agent that resends his whole conversation, so he cannot look at each item
himself. Something cheap has to decide which ones are worth it.

## Decision

### A decision model judges each item

Jev 1.14 by TypeSafe, over OpenRouter, with the same library as the agent's
own model. It answers a yes/no question
with a probability instead of text, so there is nothing to parse, and a limit can
be tuned on logged numbers. It costs $0.042 per million input tokens and nothing
for output: 5000 items of 500 tokens are about $0.10.

Each item is judged alone. That keeps a verdict independent of what else was new.

### The agent owns the filter's text

The owner says in Discord what they want more or less of, and the agent rewrites
the text. The limit stays fixed: one thing to tune is enough.

### The filter runs before the event bus

In the news reader's process, so the bus keeps delivering every event it accepts.
The text is a file that the agent writes and the reader reads. The news store
stays written by the reader only.

### At most three events an hour

An event costs far more than judging its items. One per read would be up to 144
runs a day, and a new or spammy source could cause them. Three in any hour makes
it 72 at most, whatever comes in. A limit per source keeps one that floods from
pushing out the rest.

One event an hour would be cheaper, and put more of a story's sources together, but
it would hold back urgent news on quiet days too, when there is no burst to stop.

A batch gets its id when it is put together and keeps it until it arrived. Sending
it again after a failure is then recognized as a duplicate.

### The same model finds repeats of a story

The first event held 20 items, about 15 of them one story from different sources. The
filter cannot see that, since it judges each item alone, and should not: whether
something matters does not depend on who else wrote it.

So what passed is compared just before it is sent, with the headlines he already got
and those picked for the same event. It is one request per item with a yes/no
question per headline, which is how TypeSafe advises finding duplicates, with
their limit of 0.7. With 100 headlines that is roughly 10 000 tokens, or $0.0004 an item,
and only the few that pass are compared.

It is done one by one, most relevant first, since each pick adds a headline to
compare with. Doing it at sending rather than judging means only headlines he really
got count.

## Alternatives considered

- **Comparing words in titles for repeats** — free, but Finnish and English titles of
  one story share none.
- **Leaving repeats to the agent** — he sees them, but only after they filled the
  event and were paid for.
- **A small chat model** — can give reasons and judge many items at once, but its
  answers need parsing and its scores are not probabilities.
- **Keywords per source** — free, but breaks on Finnish and English wording, and
  cannot express "only if it is major".
- **A subagent reading a digest** — better judgement, at many times the cost.

## Consequences

- If the model fails, news waits and the owner is told.
- Jev gives no reasons. Why an item passed can only be guessed from the text.
- Two different stories that look alike can be taken for one, and the second is lost.
- The limit of 0.7 is a guess until there are logs. Another model needs another
  limit, since probabilities differ between models.
