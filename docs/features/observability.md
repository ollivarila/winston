# Feature: Observability

**PRD:** [PRD](../prd.md)

## Overview

The owner can see what Winston did, what it cost and what went wrong, in logs and
on a dashboard. Without it, work done while nobody watches cannot be checked.

## User stories

- **US-1** — As the owner, I want to see what he costs, so that I can keep it under
  the PRD's limit.
- **US-2** — As the owner, I want to see what he did and what failed, so that I can
  find out why something went wrong.
- **US-3** — As the owner, I want to see what fills his context, so that I can make
  him cheaper.
- **US-4** — As the owner, I want full visibility to what the agent is doing, so that
  I know that it is working correctly.
- **US-5** — As the owner, I want to see how big his databases are, so that I notice
  one that keeps growing before the disk is full.

## Acceptance criteria

**US-1**

- Every answer from the model is logged with its tokens and cost.

**US-2**

- Every event is logged when it arrives and when it is done, with how long it
  took.
- Every tool call is logged with whether it worked and how long it took.
- Failures that nobody else sees, e.g. in storage, are logged too.

**US-3**

- Every model request is logged with its size per part: prompt, tools, messages
  and tool results.

**US-5**

- The size of each of his databases is a Prometheus metric,
  `winston_database_size_bytes`, including what is written but not yet merged
  into the main file. The dashboard shows it over time. A restart merges it, so
  the size can drop by a few megabytes without anything being lost.
- Metrics are served at `/metrics` when `METRICS_HOST` and `METRICS_PORT` are
  set, and off without them.

## Edge cases

- **Restart during a tool call** — its duration is missing.
- **Resent events** — logged apart, so each event counts once.
- **Sizes that cannot be read** — the scrape fails, rather than showing no
  databases.

## Non-goals

Sending alerts (Grafana does, see [Grafana](grafana.md)), a spending limit (the
inference provider enforces one), and cost per task or PR.

## Open questions

1. The PRD measures how much of his work starts without the user, and how often
   the user has to step in. The first can be counted from the event sources. The
   second is not logged: is a manual note enough?
