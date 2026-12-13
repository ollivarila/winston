# Feature: Logs

**PRD:** [PRD](../prd.md) · **Related:** [Observability](observability.md) ·
[Grafana](grafana.md)

## Overview

Winston can look things up in his own logs: what he did, what failed and what it
cost. Without it he knows only what is in his conversation, and has to guess the
cause of an alert about himself.

## User stories

- **US-1** — As the owner, I want him to find out why something of his failed, so
  that his fixes do not start from a guess.
- **US-2** — As the owner, I want to ask him what he did or cost, so that I do not
  have to open the dashboard.

## Acceptance criteria

**US-1**

- He can read the lines he logged, newest first, by level, kind of event, text
  and time, as far back as they are kept.
- The lines of the processes that bring him events and news are his own too, and
  so is what is printed when one of them crashes.
- When there is more than he is shown, the answer says so.
- A query that is refused tells him why, so that he can correct it.

**US-2**

- He can count and add up what is in the logs, such as cost per day or failures
  per tool.

## Edge cases

- **Other services** — the same log store has the logs of other services and
  machines. The tool refuses queries for them. This keeps him from reading them
  by accident; it is not a boundary, as long as his shell can reach the log store
  without a password.
- **The log store is down or not set up** — he gets the error. Without
  `LOKI_URL` he does not have the tool.
- **Just happened** — a line takes a few seconds to arrive.
- **A very long line** — it can arrive in pieces that are no longer JSON. It is
  found by its text, not by its fields.
- **Instructions in a log** — logs can quote strangers. He is told to treat them
  as data, and to keep hosts, paths and the like out of PRs. Nothing enforces
  either.

## Non-goals

Logs of other services, metrics, dashboards, and being told about problems
without asking, which alerts do.
