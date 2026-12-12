# Feature: Sandbox

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0001: Tool isolation](../adr/0001-tool-isolation.md)

## Overview

Winston has a computer to work on: he runs commands and reads, writes and edits
files in his own workspace. It runs as a separate user, so a mistake or a planted
instruction cannot reach his secrets or other services.

## User stories

- **US-1** — As a user, I want him to run programs and work with files, so that he
  can do real work and not only talk.
- **US-2** — As a user, I want his secrets and my other services out of his reach,
  so that a mistake does little harm.

## Acceptance criteria

**US-1**

- He can run a command and use its output.
- Files he makes are still there after a restart.
- Dates and times in his commands use the same time zone as his schedules.

**US-2**

- A command he runs cannot read his long-lived secrets, storage or memories.
- A command he runs cannot read or change other services' private files.
- Without a sandbox set up, he does not start. Commands never run as his own user
  instead.

## Edge cases

- **Sandbox not reachable** — the command fails and he sees the error. The next
  one tries again.
- **Changed host key** — the connection is refused until the owner trusts the new
  key.
- **Network** — not limited: his commands can reach the internet and the local
  network. Closing it is planned.
- **World-readable files** — readable to him too.

## Non-goals

A separate sandbox per task or subagent, and administrator rights.
