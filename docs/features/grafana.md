# Feature: Grafana

**PRD:** [PRD](../prd.md) · **Related:** [Webhook](webhook.md) ·
[GitHub](github.md) · [Logs](logs.md) · [Observability](observability.md) ·
[ADR 0003: Webhooks](../adr/0003-webhooks.md)

## Overview

When a Grafana alert fires, Winston looks for the cause and opens a PR with the
fix, or tells the user what to do. Alerts on his own errors let him repair
himself: the user only reviews and merges.

## User stories

- **US-1** — As a user, I want him to act on alerts, so that a fix is ready before
  I have looked.
- **US-2** — As a user, I want him to repair himself, so that he stays working
  with little effort from me.
- **US-3** — As a user, I want one reaction per problem, so that a lasting one does
  not cost money or fill the chat.

## Acceptance criteria

**US-1**

- A firing alert sets him to work without a message from the user.
- If the cause is in a repo he can change, he opens a PR and sends its link on
  Discord.
- Otherwise he says on Discord what fails, the likely cause and what to do.

**US-2**

- An alert on his own errors leads to a PR on his own source. It goes live like
  his other PRs, after the user merges it.

**US-3**

- An alert that Grafana repeats while it keeps firing is handled once.
- An alert that stopped and fires again is handled again.
- Alerts that fire together are separate events.

## Edge cases

- **Forged alerts** — a request without Grafana's signature is refused.
- **Little to go on** — he sees the alert's labels, annotations and values. He can
  look up his own logs, but not those of other services. A rule about one of them
  has to carry the error in its labels or annotations.
- **He is down** — he cannot repair what keeps him from running, such as a crash
  at startup or a model provider that is down. Alerts should also reach the user
  another way.
- **Missed alerts** — one that did not reach him comes again when Grafana repeats
  it, if it still fires.
- **Instructions in an alert** — alerts can quote logs. He is told to treat them
  as data. Nothing enforces it.
- **Same cause, several alerts** — he is told to check his open PRs first. Nothing
  enforces it.

## Non-goals

Reacting to resolved alerts, restarting services, reading the logs of other
services, changing alert rules, and merging his own fixes.
