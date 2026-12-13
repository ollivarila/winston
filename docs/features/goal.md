# Feature: Goal

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0009: Goals](../adr/0009-goals.md) · [Subagent](subagent.md) ·
[Cron](cron.md)

## Overview

The user tells Winston what must be true in the end, and he works until it is:
"keep going until CI is green on that PR". After each turn a separate judge
checks whether the goal is met. If not, he goes on without being asked.

## User stories

- **US-1** — As a user, I want him to go on until a condition holds, so that I do
  not have to say "continue".
- **US-2** — As a user, I want someone other than him to decide that it is done,
  so that I can trust it.
- **US-3** — As a user, I want a goal to span waiting, e.g. for CI or a review, so
  that it also works for things that take hours.
- **US-4** — As a user, I want to see, change and drop the goal, so that I stay in
  control.

## Acceptance criteria

**US-1**

- A goal asked for in plain words is worked on at once.
- A turn that ends with the goal not met is followed by another one, which is
  told what is missing.
- When the goal is met, or cannot be met, it is gone and the user hears the
  outcome.

**US-2**

- The goal counts as met only when the judge says so from what the conversation
  shows. His own claim is not proof.

**US-3**

- While he can only wait, he does not go on, and the goal stays. It is judged
  again after the next event he handles.
- Other messages are answered while a goal is set.

**US-4**

- He can show the goal, how long it has run, how often it was judged and the last
  verdict.
- Setting a goal replaces the current one. A dropped goal starts no more work.

## Edge cases

- **No progress** — after three turns in a row in which he did nothing, or the
  judge gave no verdict, the goal is given up and the user hears why.
- **No limit of its own** — as long as he does something, he goes on, and it costs
  money. A limit can be part of the goal: "stop after 20 rounds", "until 18:00".
- **Limit while waiting** — it is noticed at the next turn, not when it passes.
- **Nothing wakes him** — he is told to schedule a job before he waits for
  something that sends no event; nothing enforces it.
- **Long work** — the judge reads only the newest part of the conversation, with
  long outputs shortened, so old proof may have to be shown again.
- **Restart** — the goal stays, and he goes on where he was.
- **Model provider down** — if his turn fails, the goal stays, but he goes on only
  after the next event.

## Non-goals

Several goals at once, goals for subagents, and goals he sets without being
asked.
