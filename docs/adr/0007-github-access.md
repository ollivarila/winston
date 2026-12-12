# ADR 0007: GitHub access

**Date:** 2026-12-11
**Related:** [Feature: GitHub](../features/github.md) ·
[ADR 0001: Tool isolation](0001-tool-isolation.md) ·
[ADR 0003: Webhooks](0003-webhooks.md)

## Context

Winston changes code through pull requests, from a sandbox that runs whatever he
tells it to. A program there, or text he reads, may turn against him. So a stolen
credential or a bad PR must do little harm, and a human has to approve what gets
merged. For his own source a merge also deploys.

## Decision

### He acts as a GitHub App

PRs come from the App's own account, so the owner can approve them. The App is
installed on selected repos, and those are the repos he can change. Adding one is
a GitHub setting, not a deploy.

### The App cannot change CI workflows

It lacks the `workflows` permission, so GitHub rejects such pushes. Otherwise a PR
could change what CI runs and which secrets it reads. It can write contents and
pull requests, and read checks, commit statuses, metadata and issues. Issues is
there only because GitHub requires it for webhooks about PR comments.

### The key stays in the harness, the sandbox gets a token

The harness user holds the App's private key, which the tool user cannot read.
The harness makes tokens that last an hour and gives one to each command through
its environment. Nothing is stored in the sandbox. If no token can be made, the
command runs without one.

### He uses plain git and gh

No GitHub tools of our own: the shell he has can do all of it.

### Only the trusted login sets him to work

Anyone can comment on a public repo, so comments, reviews and review threads by
others are dropped, and so are his own. Checks count when he or the trusted login
started them.

### The human gate is set up per repo

Before a repo is added to the installation:

- **Protected default branch** — requires a PR, one approval and green CI, with
  no one allowed to bypass it.
- **Secrets out of reach of PRs** — PR runs can read repo secrets, so sensitive
  ones go into an environment limited to the default branch. This includes
  Winston's own deploy secrets.

## Alternatives considered

- **Personal access token** — acts as the owner, who could then not approve the
  PRs.
- **Deploy keys** — one with write access can push workflow changes.
- **Token stored in the sandbox** — simpler, but outlives the command and has to
  be renewed there.

## Consequences

- **A stolen token works for up to an hour** — at worst: spam branches, PRs and
  comments on the installation's repos.
- **A foothold in the sandbox keeps getting tokens** — to cut it off, stop the
  harness or suspend the App.
- **A repo added without protection is open** — he is told not to push to the
  default branch, but only the protection enforces it.
- **Environment details can end up in commits** — he is told not to, and secret
  scanning in CI and the owner's review are the backstop.
- **One installation** — one account or organization. More would need a token per
  installation.
