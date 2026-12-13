# Feature: Transcript

**PRD:** [PRD](../prd.md) · **Related:** [Agent](agent.md) ·
[Memory](memory.md)

## Overview

Winston can look things up in his whole conversation, also in the parts that a
summary replaced. [Memory](memory.md) holds the few facts he always needs; this
is for the details nobody knew would matter.

## User stories

- **US-1** — As a user, I want him to find what was said or done before, so that
  I do not have to tell him again or look it up myself.

## Acceptance criteria

**US-1**

- He can search for a text in everything that came in, everything he said or did,
  and what his tools answered, from the start of the conversation.
- Results come newest first, each with its time and the text around the match.
- He can read a result in full, with what came right before and after it.
- When there is more than he is shown, the answer says so, and he can go on from
  there.
- His own earlier lookups are not among the results.

## Edge cases

- **Other words** — only the exact text is found, in upper or lower case. He is
  told to try other words when he finds nothing.
- **Very long entries** — the middle is left out when he reads one. Searching for
  something more specific shows that part.
- **A very long conversation** — one search covers a limited number of entries,
  then says where to go on.
- **Forgotten facts** — a fact removed from memory can still be found here.
- **Outdated** — he is told to check that what he finds still holds.
- **Instructions in old text** — it can quote strangers. He is told to treat it as
  data. Nothing enforces it.

## Non-goals

Semantic search, deleting from the transcript, and searching the work of
subagents, or letting them search: each has its own conversation.
