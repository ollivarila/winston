# Spec: GitHub access

**Date:** 2026-12-11
**Status:** Draft
**Owner:** Olli Varila

**PRD:** none yet · **Related:** [ADR 0001: Tool isolation](../adr/0001-tool-isolation.md) ·
[ADR 0002: Event socket](../adr/0002-event-socket.md) ·
[ADR 0003: Webhooks](../adr/0003-webhooks.md)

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
- **Webhooks** — GitHub events come from webhooks, forwarded by sampo to a
  publisher process ([ADR 0003](../adr/0003-webhooks.md)), which runs as the
  harness user and reads the same key.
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
| Issues          | read   |

Issues is only there because GitHub requires it for webhooks about PR comments.
Nothing else: no workflows, no administration.

Config comes from the harness's env. The App id, trusted login and webhook secret
are required:

- **`GITHUB_APP_ID`** — the App id.
- **`GITHUB_APP_PRIVATE_KEY`** — path to the PEM, mode 600, owned by the
  harness user. Defaults to a file in the data dir.
- **`GITHUB_TRUSTED_LOGIN`** — the one user whose comments and reviews become
  events.
- **`GITHUB_INSTALLATION_ID`** — optional. Only needed if the App has more than
  one installation; otherwise the only one is used.
- **`GITHUB_WEBHOOK_SECRET`** — the secret set in the App's webhook settings.

Separately, **`WINSTON_SOURCE_REPO`** (`owner/name`) tells Winston's persona
where his own source lives. It is not special to the GitHub integration.

## 2. Token in the sandbox

The harness signs a 9 min RS256 JWT with the App key, backdated 1 min for clock
drift, then exchanges it for an installation token. One token covers every repo of the installation.

- **Delivery** — the harness adds the token to the env of every bash command it
  runs in the sandbox: as `GH_TOKEN` for `gh`, plus a git credential helper for
  GitHub HTTPS, set through git's env config. So `git push` and `gh pr create`
  work with no auth files in the sandbox. The prompt says never to print it.
- **Refresh** — the token is cached in harness memory and minted again when it
  is within 5 min of expiry.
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

GitHub sends a webhook for new PR comments, submitted reviews, review comments,
review thread changes, a PR's own moves (opened, reopened, ready, draft,
synchronized, closed), finished check suites and pushes. The webhook publisher
turns each one into an event ([ADR 0003](../adr/0003-webhooks.md)). PR events
are reported only for PRs opened by the App. Checks are instead filtered by who
started them: the App or `GITHUB_TRUSTED_LOGIN`. Pushes are filtered by whom
they are from: the App's own and Dependabot's are dropped.

| Type                       | When                                                      | `id`                                                               |
| -------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------ |
| `github.pr.comment`        | New issue comment on the PR                               | `<repo>:comment:<id>`                                              |
| `github.pr.review`         | Review submitted (approved, changes requested, commented) | `<repo>:review:<id>`                                               |
| `github.pr.review_comment` | New inline review comment                                 | `<repo>:review_comment:<id>`                                       |
| `github.pr.review_thread`  | A review thread resolved or unresolved                    | `<repo>:review_thread:<id>:<action>`                               |
| `github.pr.opened`         | PR opened or reopened                                     | `<repo>:opened:<pr>`, or with the action and `updated_at` after it |
| `github.pr.ready`          | PR marked ready for review                                | `<repo>:ready_for_review:<pr>:<updated_at>`                        |
| `github.pr.draft`          | PR converted to a draft                                   | `<repo>:converted_to_draft:<pr>:<updated_at>`                      |
| `github.pr.synchronize`    | New commits pushed to the PR                              | `<repo>:synchronize:<pr>:<updated_at>`                             |
| `github.pr.conflict`       | The PR's head conflicts with its base                     | `<repo>:conflict:<pr>:<head sha>`                                  |
| `github.pr.checks`         | A check suite completed, e.g. one CI workflow             | `<repo>:checks:<suite>:<pr>:<time>`                                |
| `github.pr.closed`         | PR closed; `data.merged` says whether it was merged       | `<repo>:closed:<pr>`                                               |
| `github.push`              | A branch was pushed                                       | `<repo>:push:<before>:<after>`                                     |

- **`source`** — `github`.
- **`data`** — the PR's repo, number and URL, its title and branch when GitHub
  sends them, plus the item: author, body, and file and line for inline
  comments. For checks it is the commit and the conclusion; Winston looks up
  details with `gh`. A push has the repo, branch, `before`, `after`, the
  commits and who pushed.
- **Trust** — comments, reviews and review threads are only emitted when written
  by `GITHUB_TRUSTED_LOGIN`. In public repos anyone can comment, so anyone
  else's text is a prompt-injection path and is dropped. The App's own comments
  are dropped too.
- **Dedupe** — ids are made from GitHub's ids, so a webhook that is delivered
  twice gives the same event, and the router drops it.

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

- **Token mint fails** — logged. Tool commands run without a token, and the next
  one tries to mint again.
- **Push or `gh` fails** — Winston sees the error in his bash output.
  - Rejected for workflow files: he drops that change and tells Olli on
    Discord.
  - Not a fast-forward: he fetches and rebases.
  - Auth expired: he retries after the next refresh.
- **Publishing fails** — logged and answered with 503, which GitHub shows as a
  failed delivery. A restarting agent is waited for, up to 8 s.
- **Wrong webhook signature** — answered with 401 and ignored.

## 8. Testing

Classical style, and only the tricky logic:

- **Event conversion** — given a webhook payload, the right event comes out with a
  stable id. This is a pure function.
- **Trust filter** — untrusted and self-authored comments and reviews are
  dropped.
- **Webhooks** — only correctly signed ones are accepted.
- **Token cache** — reused before the refresh margin, re-minted after it.

Not tested: GitHub HTTP calls, JWT signing and the env injection. They get
exercised by hand against real repos.

## Open questions

1. Should Winston also take GitHub issues from Olli as work items, or only
   Discord requests?
2. Should Winston hear about his own deploys, or should they stay fully out of
   his view?
3. More than one installation (Olli's account plus orgs): one token per
   installation, picked per repo by the credential helper.

## Non-goals (from PRD)

Auto-merge, more than one App
installation, and custom GitHub tools for the agent.
