# Feature: Subagent

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0006: Subagents](../adr/0006-subagents.md)

## Overview

Winston hands longer work to subagents: copies of himself that work in the
background. He stays free for new messages and passes the outcome on. The user
talks only to Winston, never to a subagent.

## User stories

- **US-1** — As a user, I want to ask something while he works on a long task, so
  that I do not have to wait.
- **US-2** — As a user, I want several tasks done at the same time, so that they
  finish sooner.
- **US-3** — As a user, I want to correct a task that is under way, so that it
  does not have to start over.
- **US-4** — As a user, I want to ask what is going on and stop a task, so that I
  stay in control.
- **US-5** — As a user, I want the agent to delegate work so that context is preserved better.

## Acceptance criteria

**US-1**

- A question sent while a subagent works is answered before the subagent is
  done.
- When the subagent is done, the user hears the outcome once.

**US-2**

- Two independent tasks asked for together are worked on at the same time.

**US-3**

- A correction reaches a working subagent at its next step, and it keeps what it
  has done so far.
- A subagent that lacks an answer asks for it, and goes on with it.
- Follow-up work, e.g. a review on its PR, can go to the same subagent.

**US-4**

- He can list the working subagents.
- A stopped subagent does no more work and sends no report.

## Edge cases

- **Restart** — subagents go on where they were, and each report arrives once.
- **Failure** — Winston hears that a subagent failed and decides what to do.
- **Cut-off report** — marked as such, so he can ask for the rest.
- **Same files** — subagents share a workspace. They are told to change code only
  in their own copy; nothing enforces it.
- **Many at once** — there is no limit on their number or on how long they work,
  so the cost has none here either.

## Non-goals

Subagents that write to the user, schedule jobs, start subagents or talk to each
other.
