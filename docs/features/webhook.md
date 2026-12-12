# Feature: Webhook

**PRD:** [PRD](../prd.md) · **Related:** [Events](events.md) ·
[GitHub](github.md) · [Grafana](grafana.md) ·
[ADR 0003: Webhooks](../adr/0003-webhooks.md)

## Overview

Services on the internet can tell Winston that something happened, at the moment
it does: GitHub and Grafana so far.

## User stories

- **US-1** — As a user, I want him to hear about changes at once, so that he does
  not react minutes later.
- **US-2** — As a user, I want only genuine senders to reach him, so that a
  stranger cannot set him to work.
- **US-3** — As a developer, I want to add a sender without touching the public
  server, so that it takes little work.

## Acceptance criteria

**US-1**

- A webhook becomes an event when it arrives, without polling.

**US-2**

- A request that fails its sender's check is refused and never reaches him.
- A request to an unknown path is refused.

**US-3**

- A new sender needs only its own handler, and the existing ones stay as they
  are.

## Edge cases

- **Agent down** — the sender is told to try again. Whether it does is up to the
  sender; GitHub does not.
- **Too large** — requests over 5 MiB are refused.
- **A crash** — stops all webhook senders until the restart, since they share a
  process. Discord is not affected.

## Non-goals

Sending webhooks, and storing requests to replay them later.
