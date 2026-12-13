# Feature: Agent

**PRD:** [PRD](../prd.md) · **Related:** [Events](events.md) ·
[Subagent](subagent.md)

## Overview

The core of Winston: one ongoing conversation that everything goes into, and the
work that follows from it. It survives restarts and never starts over, so he
knows what happened before.

## User stories

- **US-1** — As a user, I want restarts not to matter, so that I can deploy at any
  time.
- **US-2** — As a user, I want him to know what we did before, so that I do not
  have to explain it again.
- **US-3** — As a user, I want to choose the model he runs on, so that I can trade
  quality against cost.

## Acceptance criteria

**US-1**

- A task cut off by a restart goes on by itself, without a new message.
- A failed run does not hold up the messages behind it.

**US-2**

- A message can refer to something from an earlier one, also from another source,
  e.g. a Discord question about a PR review.
- When the conversation gets too long, older messages are replaced by a summary
  and he keeps working.

**US-3**

- After a change of model and a restart, he goes on in the same conversation with
  the new model.

## Edge cases

- **Lost detail** — a summary drops things. What has to last belongs in
  [memory](memory.md); the rest he can [look up](transcript.md).
- **Busy** — events that arrive while he works wait, or reach him at his next
  step.
- **Model provider down** — the run fails and is logged. The user is not told.

## Non-goals

Several conversations with the user, a separate one per source, and choosing a
model per task.
