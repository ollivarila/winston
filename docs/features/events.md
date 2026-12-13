# Feature: Events

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0002: Event socket](../adr/0002-event-socket.md)

## Overview

Everything that sets Winston to work is an event: a Discord message, a PR review,
a due job. Events come in one way, whatever their source, and none that was
accepted is lost. This is what lets him act without being prompted.

## User stories

- **US-1** — As a user, I want him to react when something happens, so that I do
  not have to tell him.
- **US-2** — As a user, I want no accepted event to be lost or handled twice, so
  that I can rely on him.
- **US-3** — As a developer, I want to add a new source without changing the
  agent, so that he can react to more things.
- **US-4** — As a developer, I want each producer to be isolated so that failures don't
  crash the whole program.

## Acceptance criteria

**US-1**

- An accepted event starts work without a message from the user.

**US-2**

- An event is stored before it is accepted, and is still handled after a restart.
- An event sent again is handled once.
- While the agent is down or restarting, a source is told to try again.

**US-3**

- Any program running as Winston's own user can send an event, and he sees it.
- One source failing does not stop the others or the agent.

## Edge cases

- **Invalid or too large** — refused for good and logged, so it does not hold up
  later events. The limit is 1 MiB.
- **Text that looks like an event** — an event can quote strangers, such as a news
  title. The quoted text cannot end the event or pass for another one.
- **Forged events** — programs he runs cannot send any, since they run as another
  user.

## Non-goals

Sending events from other machines, storing events apart from the conversation,
and choosing which events he sees.
