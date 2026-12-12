# Spec: GitHub access

**Date:** 2026-12-11
**Status:** Draft
**Owner:** Olli Varila

**PRD:** none yet · **Related:** [ADR 0001: Tool isolation](../adr/0001-tool-isolation.md) ·
[ADR 0002: Event socket](../adr/0002-event-socket.md)

## Overview

Winston can work on GitHub repos through pull requests. His tools clone, edit,
push and open PRs from the sandbox with plain `git` and `gh`, using a
short-lived token that the harness keeps fresh. Reviews, comments and CI
results come back as events on his bus. Olli reviews and merges. Winston never
merges.

His own source is just one of these repos. Changing himself is a PR on it,
deployed automatically once Olli merges it.

## Locked decisions

- **GitHub App identity** — PRs come from `winston[bot]`, so Olli can approve
  them. A PAT would act as Olli, who could then not approve the PRs.
- **Access is the App installation** — the repos selected when installing the
  App are the repos Winston can use. Adding one is a GitHub setting, not a
  redeploy. One installation (one account or org) for now.
- **No `workflows` permission** — GitHub rejects pushes that touch workflow
  files, so a PR cannot change what CI runs or which secrets it reads. This
  also rules out deploy keys: a write deploy key can push workflow changes.
- **Key in the harness, token in the sandbox** — the App's private key stays
  with the harness user, which the tool user cannot read
  ([ADR 0001](../adr/0001-tool-isolation.md)). The harness mints 1h
  installation tokens and hands them to each sandbox command through its env. A leaked token is
  useless within the hour.
- **No custom GitHub tools** — Winston uses `git` and `gh` through his
  existing bash tool.
- **Polling producer** — GitHub events come from a poller in the publisher
  process ([ADR 0002](../adr/0002-event-socket.md)), which runs as the harness
  user and reads the same key. Webhooks will later come via sampo with the same event shapes; they are out
  of scope here.
- **CI is the checker** — the sandbox has no dev toolchains, so each repo's CI
  checks its PRs.
- **Human gate** — branch protection on the default branch, per repo. For
  winston, merging also deploys, so Olli's review is the last gate.

## 1. GitHub App

Installed with "only select repositories", on the repos Winston may work on.

| Permission      | Access |
| --------------- | ------ |
| Contents        | write  |
| Pull requests   | write  |
| Checks          | read   |
| Commit statuses | read   |
| Metadata        | read   |

Nothing else: no workflows, no administration.

Config comes from the harness's env. The feature is off unless the App id and
trusted login are set:

- **`GITHUB_APP_ID`** — the App id.
- **`GITHUB_APP_PRIVATE_KEY`** — path to the PEM, mode 600, owned by the
  harness user. Defaults to a file in the data dir.
- **`GITHUB_TRUSTED_LOGIN`** — the one user whose comments and reviews become
  events.
- **`GITHUB_INSTALLATION_ID`** — optional. Only needed if the App has more than
  one installation; otherwise the only one is used.
- **`GITHUB_POLL_REPOS`** — optional, comma-separated `owner/name`s. Limits the
  poller to these repos; unset, it polls every repo of the installation.

Separately, **`WINSTON_SOURCE_REPO`** (`owner/name`) tells Winston's persona
where his own source lives. It is not special to the GitHub integration.

## 2. Token in the sandbox

The harness signs a 10 min RS256 JWT with the App key, then exchanges it for
an installation token. One token covers every repo of the installation.

- **Delivery** — the harness adds the token to the env of every bash command it
  runs in the sandbox: as `GH_TOKEN` for `gh`, plus a git credential helper for
  GitHub HTTPS, set through git's env config. So `git push` and `gh pr create`
  work with no auth files in the sandbox. The prompt says never to print it.
- **Refresh** — the token is cached in harness memory and minted again when it
  is within 5 min of expiry. The poller (section 4) mints its own.
- **Mint fails** — the command runs anyway, unauthenticated, and the failure
  is logged.
- **Dev mode** — the same, for in-process commands.

Setup on zeus: `gh` installed and on the tool user's `PATH`. The tool user
needs network access to GitHub; when bubblewrap arrives (ADR 0001 option B),
GitHub must be allowed through.

## 3. Working copies and flow

- **Discovery** — Winston lists his repos with
  `gh api /installation/repositories`.
- **Location** — clones in the sandbox workspace. Winston never touches his
  running release.
- **Flow** — fetch, branch off the default branch, edit, commit, push,
  `gh pr create`. To update a PR he pushes more commits to the same branch.
  He answers reviews with `gh pr comment`.
- **Conventions** — prefixed kebab-case branches and short capitalized commit
  messages. His prompt also carries these rules:
  - Never commit env details, above all in public repos.
  - Never push to the default branch and never force-push.
  - Don't reopen closed PRs unless asked.

## 4. Events

A poller in the GitHub publisher process runs every 60 s over `GITHUB_POLL_REPOS`, or every
repo of the installation (that list is refreshed every 10 min). In each repo it
only looks at open PRs opened by the App, plus PRs it saw open on the previous
tick, so it also notices them closing. A repo whose poll fails is logged and
skipped; the others go on.

| Type                       | When                                                      | `id`                         |
| -------------------------- | --------------------------------------------------------- | ---------------------------- |
| `github.pr.comment`        | New issue comment on the PR                               | `<repo>:comment:<id>`        |
| `github.pr.review`         | Review submitted (approved, changes requested, commented) | `<repo>:review:<id>`         |
| `github.pr.review_comment` | New inline review comment                                 | `<repo>:review_comment:<id>` |
| `github.pr.checks`         | Every check on the head commit has completed              | `<repo>:checks:<sha>`        |
| `github.pr.closed`         | PR closed; `data.merged` says whether it was merged       | `<repo>:closed:<pr>`         |

- **`source`** — `github`.
- **`data`** — the PR's repo, number, title and branch, plus the item: author, body,
  and file and line for inline comments. For checks it is each check's name
  and conclusion, and the failing logs' URLs.
- **Trust** — comments and reviews are only emitted when written by
  `GITHUB_TRUSTED_LOGIN`. In public repos anyone can comment, so anyone else's
  text is a prompt-injection path and is dropped. The App's own comments are dropped too.
- **Dedupe** — events are derived statelessly from each PR's current state, with
  stable ids. The poller skips ids it already published (kept in memory, added
  only after `publish` resolves). After a restart it republishes everything and
  the router drops ids it already admitted.
- **Agent down** — an event that could not be published is tried again on the
  next tick, also when its PR has closed since. A PR closed while the publisher
  process is down gets no closed event.
- **Rate limit** — one call per repo plus a few per PR each tick, well under
  the App's 5000 req/h for a handful of repos.

## 5. Per-repo setup

The App's missing `workflows` permission protects every repo. The rest of the
human gate is set per repo, before adding it to the installation:

- **Branch protection on the default branch** — requires a PR, 1 approval and
  green CI. No bypass actors, and the App is not one.
- **Secrets CI can reach from PRs** — PR runs from same-repo branches can read
  repo secrets. Anything sensitive goes into an environment limited to the
  default branch.

For winston itself:

- **PR trigger** — CI runs on `pull_request` as well as on push to `main`.
  The deploy job runs only on `main`, after the checks pass: on every push,
  or on manual dispatch.
- **Deploy secrets in an environment** — PR runs from same-repo branches can
  read repo secrets. The SSH deploy secrets move to a `production` environment
  that only `main` may use. It has no required reviewer, which would make
  every deploy wait for a click.
- **Secret scan** — CI runs gitleaks, as a backstop against env details
  getting committed.

## 6. Threats

- **Token stolen from the sandbox** — it is valid for an hour at most, and
  limited to the App's permissions on the installation's repos. Worst case: spam branches,
  PRs and comments as `winston[bot]`.
- **Foothold kept in the sandbox** — it keeps getting fresh tokens. The App
  permissions and branch protection still bound what it can do. To cut it
  off, stop the harness or suspend the App.
- **App key stolen** — the tool user cannot read it
  ([ADR 0001](../adr/0001-tool-isolation.md)).
- **Harmful code pushed** — GitHub rejects workflow changes. Everything else
  goes through Olli's review and CI.
- **Prompt injection through comments** — handled by the trusted-login filter.
  Discord gets the same treatment with the planned allowlist.
- **Self-merge or self-deploy** — prevented by branch protection and no admin
  permission. A push to `main` deploys, so nothing else stands between a merge
  and production.
- **Repo added without protection** — Winston could push straight to its
  default branch. The prompt forbids it, but only the per-repo setup enforces
  it.
- **Env details in commits** — covered by the prompt rule, gitleaks and
  Olli's review.

## 7. Error handling

- **Token mint fails** — logged. Tool commands run without a token, and the
  poller skips the tick. Both try to mint again on next use.
- **Push or `gh` fails** — Winston sees the error in his bash output.
  - Rejected for workflow files: he drops that change and tells Olli on
    Discord.
  - Not a fast-forward: he fetches and rebases.
  - Auth expired: he retries after the next refresh.
- **Rate limited** — the poller sleeps until the reset time.
- **Poll or publish fails** — logged. The event is not marked published, so it
  comes again on the next tick.

## 8. Testing

Classical style, and only the tricky logic:

- **Event derivation** — given a PR's API state, the right events come out with
  stable ids. This is a pure function.
- **Trust filter** — untrusted and self-authored comments and reviews are
  dropped.
- **Checks aggregation** — no event until every check has completed, then
  exactly one per head SHA, and a new SHA after a push reports again.
- **Token cache** — reused before the refresh margin, re-minted after it.

Not tested: GitHub HTTP calls, JWT signing and the env injection. They get
exercised by hand against real repos.

## Open questions

1. Should Winston also take GitHub issues from Olli as work items, or only
   Discord requests?
2. Should Winston hear about his own deploys, or should they stay fully out of
   his view?
3. Should the poll interval back off when no PRs are open?
4. More than one installation (Olli's account plus orgs): one token per
   installation, picked per repo by the credential helper.

## Non-goals (from PRD)

Webhooks (via sampo later), auto-merge, more than one App
installation, and custom GitHub tools for the agent.
