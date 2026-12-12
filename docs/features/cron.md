# Feature: Cron

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0004: Cron jobs](../adr/0004-cron.md)

## Overview

Winston does work at a set time, once or repeatedly. The user asks in plain words
and he sets the job himself. A job can be any task, not only a reminder: "every
Monday, check whether a new version of X is out".

## User stories

- **US-1** — As a user, I want to be reminded at a given time, so that I do not
  have to remember it.
- **US-2** — As a user, I want work to repeat on a schedule, so that it happens
  without me.
- **US-3** — As a user, I want to see, change and remove jobs, so that old ones do
  not keep running.

## Acceptance criteria

**US-1**

- "Remind me tomorrow at 17" gives one message at that time, then the job is
  gone.

**US-2**

- "Every weekday at 8, summarize my open PRs" runs on each weekday at 8, and not
  on weekends, until removed.
- A job does its task without needing the conversation it was asked for in.

**US-3**

- He can list all jobs with their schedule, next run and task.
- Setting a job with an existing name replaces it.
- A removed job does not run again.

## Edge cases

- **Missed runs** — if he was down for several runs, he gets one late run and
  decides whether it still matters.
- **Restart during a run** — the job is not run twice.
- **Busy** — a job that is due while he works waits for its turn.
- **Time in the past, or never due** — refused, with the reason.
- **Time zone** — one for all jobs, the server's, unless a one-time job names its
  own.

## Non-goals

Schedules finer than a minute, a time zone per repeating job, and jobs he sets
without being asked: every run costs money.
