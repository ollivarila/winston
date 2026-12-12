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

### Each publisher runs in its own process

One service for Discord and one for webhooks ([ADR 0003](0003-webhooks.md)),
from the same repo and release. Each sends events to the agent. If Discord is
unreachable, GitHub events still arrive.

### Discord: one connection per process

The publisher's connection receives messages, the agent's sends them and shows
the bot's status. The publisher's is set to invisible so it does not compete
for the status.

The publisher saves the id of the last message it handled. A new message or a
reconnect makes it read the channel from there, so messages posted during
downtime are answered later.

### The bus listens on a Unix socket, speaking HTTP

The bus lives in the agent, and its socket is the only way to put events on it.
One request per event. The answer says what happened to it:

- **202** — stored durably by the agent.
- **400, 413** — not a valid event, or over 1 MiB. Retrying will not help, so
  the publisher logs the event and moves on. Otherwise one bad event would hold
  up all later ones.
- **503** — could not be stored. Try again.

### Only the harness user can connect

An event is trusted input: a forged `github.pr.review` would look like Olli's.
Tools run as another user ([ADR 0001](0001-tool-isolation.md)), so file
permissions keep Winston's own shell from sending events.

### Retrying is the publisher's job

The socket stores nothing. While the agent restarts, a publisher waits for
it to listen, then reports a failure: after 30 s, or 8 s for webhooks, as GitHub
gives up after 10 s. Resending is safe: the agent
drops a `source` and `id` it already has.

## Alternatives considered

- **JSON lines over the socket** — needs its own replies, matching of replies
  to events, and error codes. HTTP has all three.
- **TCP port** — needs authentication.
- **Message broker** — durable, but one more service to run for a few events a
  minute.
- **Polling Discord** — one connection less, but slower, and it asks even when
  nobody writes.

## Consequences

- **Three services to deploy** — every deploy restarts all of them.
- **Two holders of the GitHub App key** — same user, same file.
- **Status with two connections** — Discord allows them but does not document
  whose status is shown. Confirmed on the live bot: with the publisher
  invisible, the agent's status shows.
- **The bot needs Read Message History** — without it Discord returns no
  messages, and no error.
