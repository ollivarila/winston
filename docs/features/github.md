# Feature: GitHub

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0007: GitHub access](../adr/0007-github-access.md) ·
[ADR 0001: Tool isolation](../adr/0001-tool-isolation.md) ·
[ADR 0003: Webhooks](../adr/0003-webhooks.md)

## Overview

Winston changes code through pull requests on GitHub, and follows each one up
until it is merged or closed. The user reviews and merges. His own source is one
of the repos, so he can improve himself the same way.

## User stories

- **US-1** — As a user, I want a PR for a change I describe, so that I only have
  to review it.
- **US-2** — As a user, I want him to handle my reviews, so that I do not have to
  start him again.
- **US-3** — As a user, I want him to fix failed CI and conflicts on his PRs, so
  that I only review what works.
- **US-4** — As a user, I want to decide what gets merged and which repos he can
  change, so that I stay in control.
- **US-5** — As a user, I want him to change his own source, so that he improves
  under my review.

## Acceptance criteria

**US-1**

- Asking for a change in a repo he has access to gives a PR under his own name,
  which the user can approve.
- The PR follows the repo's own rules and PR template.

**US-2**

- A review or comment from the user leads to new commits on the same PR, an
  answer, or both, without a message on Discord.
- Comments and reviews by anyone else do not set him to work.

**US-3**

- Failed CI on his PR leads to a fix, or to a message saying why not.
- A reported conflict with the default branch leads to an updated PR.

**US-4**

- He never merges or approves a PR.
- In a repo set up as ADR 0007 describes, a push to the default branch is
  rejected.
- A repo he was not given cannot be changed.
- A PR that was closed is not reopened unless asked.

**US-5**

- A PR on his own source goes live after the user merges it and CI passes, with
  no manual step. Without the merge it does not.

## Edge cases

- **CI workflow files** — GitHub rejects his changes to them. He tells the user
  instead.
- **No tools to test with** — he may lack a repo's toolchain, and then relies on
  its CI.
- **Late conflicts** — a conflict is reported only when the PR is opened or
  updated. One caused later, by another merge, is not noticed.
- **Missed events** — GitHub does not resend an event that was lost while
  something was down. The user can resend it from GitHub, or tell him.
- **Same event twice** — handled once.

## Non-goals

Merging, changing CI workflows, reviewing other people's PRs, working on GitHub
issues by himself, and more than one GitHub account or organization.

## Open questions

1. Should he take GitHub issues from the user as work, or only Discord requests?
2. Should he hear about his own deploys?
