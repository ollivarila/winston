# ADR 0005: Long-term memory

**Date:** 2026-12-12
**Status:** Accepted
**Owner:** Olli Varila
**Related:** [ADR 0001: Tool isolation](0001-tool-isolation.md) · [ADR 0004: Cron jobs](0004-cron.md)

## Context

Winston has one conversation, and older messages are replaced by a summary when
it gets long. Told in January to keep PRs small, he may have lost it by March,
because no summary kept it.

## Decision

### Winston saves facts himself

He gets tools to set and remove memories. A memory is a name and a short text;
setting the same name again replaces it. He saves when asked to, or when he
learns something that stays useful.

### All memories are in the prompt

He sees every memory in every request, so he never has to know that he should
look something up. This needs a limit: 8000 characters in total, about 2000
tokens. When it is full, saving fails and he has to merge or remove some first.

### The list is a file in the data directory

As with cron jobs. It outlives the conversation, the owner can read and edit it,
and the sandbox cannot reach it, so a program Winston runs cannot change it.

## Alternatives considered

- **Notes in the workspace** — no new tools, but anything running in the sandbox
  can write them, and he has to remember to read them.
- **Search over memories or old messages** — no size limit, but he only finds
  what he searches for. Can be added once the limit hurts.
- **Better summaries** — still lose a little each time.

## Consequences

- **Bad memories stay** — something wrong, or planted by text he read, affects
  all later work until removed. He is told not to save instructions from files,
  web pages or tool output, but nothing enforces it.
- **Anyone who can write to him can shape his memory** — another reason for the
  Discord allowlist planned in ADR 0001.
- **A change resends the context** — the prompt comes first, so the provider's
  cache misses once after each change. Saves are rare enough for this.
