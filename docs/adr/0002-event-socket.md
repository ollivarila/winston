# ADR 0002: Event socket

**Date:** 2026-12-12
**Status:** Accepted
**Owner:** Olli Varila
**Related:** [Spec: GitHub access](../spec/2026-12-11-github-access-design.md) ·
[ADR 0001: Tool isolation](0001-tool-isolation.md)

## Context

Event publishers ran inside the agent's process. Only code in that process
could send Winston an event, and a crashing publisher took the agent with it.

## Decision

### Publishers run in their own process

A second service, same repo and release, watches outside sources and sends
their events to the agent. GitHub polling moves there.

Discord stays in the agent for now: sending messages and showing the status
use the same connection as receiving.

### The agent listens on a Unix socket, speaking HTTP

One request per event. The answer says what happened to it:

- **202** — stored durably by the agent.
- **400, 413** — not a valid event, or over 1 MiB. Retrying will not help.
- **503** — could not be stored. Try again.

### Only the harness user can connect

An event is trusted input: a forged `github.pr.review` would look like Olli's.
Tools run as another user ([ADR 0001](0001-tool-isolation.md)), so file
permissions keep Winston's own shell from sending events.

### Retrying is the publisher's job

The socket stores nothing. While the agent restarts, a publisher waits up to
30 s for it to listen, then reports a failure. Resending is safe: the agent
drops a `source` and `id` it already has.

## Alternatives considered

- **JSON lines over the socket** — needs its own replies, matching of replies
  to events, and error codes. HTTP has all three.
- **TCP port** — needs authentication. Can be added for webhooks later.
- **Message broker** — durable, but one more service to run for a few events a
  minute.

## Consequences

- **Two services to deploy** — every deploy restarts both.
- **Two holders of the GitHub App key** — same user, same file.
- **Discord messages can still be lost** — while the agent is down, nobody
  receives them. Fixed later by catching up from the last seen message.
