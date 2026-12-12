# ADR 0003: Webhooks

**Date:** 2026-12-12
**Status:** Accepted
**Owner:** Olli Varila
**Related:** [Spec: GitHub access](../spec/2026-12-11-github-access-design.md) ·
[ADR 0002: Event socket](0002-event-socket.md)

## Context

GitHub was polled every minute, also when nothing happens. Webhooks report
changes at once, but zeus is not reachable from the internet. sampo is, and the
two share a WireGuard tunnel.

## Decision

### One server, one handler per sender

sampo forwards webhooks through the tunnel to a webhook publisher on zeus. It
knows nothing about the senders: it picks a handler by path and passes the
request on untouched. A new sender needs a handler, and no change on sampo.

Each handler checks its own sender, since every sender proves itself
differently. Raw requests never go on the bus: everything there reaches the
agent.

### A GitHub webhook is turned into our event directly

The handler checks GitHub's signature, and an adapter makes the event from the
payload. Comments, reviews and the PR's own life are kept only on Winston's own
PRs and only when the trusted login wrote them. Checks are the exception, see
Consequences, and so are pushes, which belong to no PR.

The one API call is the App's own login, cached after the first webhook and used
to tell Winston's PRs and comments from everyone else's. Nothing about the PR
itself is read from GitHub's API.

## Alternatives considered

- **Keep polling** — no setup outside zeus, but slower, and it asks even when
  nothing happens.
- **Match on headers or body** — means trusting content before it is checked.
- **Caddy picks the publisher** — keeps one process per source, but every new
  one needs another port and a change on sampo.
- **Publish the raw payload** — large, and carries text from strangers.
- **Use the webhook as a trigger and read the PR from the API** — makes up for
  missed webhooks and can combine all checks of a commit, but needs waiting,
  retries and a startup check.

## Consequences

- **The GitHub App needs Issues read** — GitHub sends PR comments only with it.
  Winston's token can then read issues too.
- **All webhook senders share a process** — a failing request does not affect
  the others, a crash does.
- **Events can be lost** — GitHub does not resend a webhook when sampo, the
  tunnel, the publisher or the agent is down. It can be resent by hand from the
  App's settings for a few days; the agent drops what it already has.
- **One event per PR of a check suite** — a commit with several CI workflows
  gives several events, and so does a suite that covers several PRs. The
  payload does not say whose PR it is, so checks are reported when Winston or
  the trusted login started them. That includes the trusted login's own PRs.
- **Pushes are not filtered by author** — `github.push` reports a branch push
  unless Winston or Dependabot caused it.
