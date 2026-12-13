# Feature: Memory

**PRD:** [PRD](../prd.md) · **Related:**
[Transcript](transcript.md) ·
[ADR 0005: Long-term memory](../adr/0005-memory.md)

## Overview

Winston keeps facts that stay useful for months: preferences, corrections,
decisions, and facts about the user's projects and machines. He saves them when
asked, or on his own when he learns one, and has all of them at hand at all
times.

## User stories

- **US-1** — As a user, I want him to remember what I tell him, so that I do not
  have to repeat it.
- **US-2** — As a user, I want him to learn from my corrections, so that he does
  not make the same mistake twice.
- **US-3** — As a user, I want to see, correct and delete what he remembers, so
  that wrong facts do not stay.

## Acceptance criteria

**US-1**

- A fact he was told to remember is still used months later, after the
  conversation has been summarized and after restarts.
- Subagents know it too.

**US-2**

- A lasting correction, e.g. "keep PRs small", is saved without the user asking
  for it.
- Task progress, secrets, and what a repo's docs already say are not saved.

**US-3**

- Asked what he remembers, he can tell all of it.
- A corrected fact replaces the old one.
- A forgotten fact is gone from his memories. It stays in the
  conversation, where he can still [look it up](transcript.md).

## Edge cases

- **Full** — the total is limited to 8000 characters. A new fact that does not
  fit is refused, and he has to merge or remove some first.
- **Outdated facts** — he is told to check a memory before relying on it.
- **Planted facts** — he is told not to save instructions from files, web pages
  or tool output. Nothing enforces it.

## Non-goals

Storing documents, separate memories per person or project, RAG, semantic
search, memory cleanup.
