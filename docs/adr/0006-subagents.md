# ADR 0006: Background subagents

**Date:** 2026-12-12
**Status:** Accepted
**Owner:** Olli Varila
**Related:** [ADR 0002: Event socket](0002-event-socket.md)

## Context

All work happens in the root conversation, one event at a time. Example: a
Discord message asks for a fix in a repo. Every file read and test log of that
fix stays in the root's context, and a second message waits until it is done.

## Decision

### Longer work goes to subagents

Winston gets tools to start, message, list and stop subagents, and decides
himself when to use them. A subagent has its own conversation. Only what it says
at the end of a turn reaches the root.

### They run in the background

Starting one returns at once and the root's turn ends, so it can handle the
next event or start more subagents. The reply comes back as an event-like
message that starts a new turn.

### They survive restarts

Subagents are durable work in the harness, like the root conversation. After a
restart they continue, and each reply arrives once.

### Only the root talks to people

A subagent has the root's model, sandbox, GitHub identity, MCP tools, writing
style and long-term memory, but cannot post to Discord, schedule jobs or start subagents. One voice, and no
chains of agents.

### Root and subagent can talk

A subagent's reply is a report or a question. Example: it asks which of two
branches to fix, and its turn ends. The root answers, and it goes on with
everything it had read. A message to a working subagent reaches it at its next
step, so it can be corrected without starting over.

A subagent stays available until stopped, e.g. for review comments on its PR.
An idle one costs nothing.

### Subagents do not talk to each other

They could wait for each other or chat in circles, and the root would not know
what they agreed. The root passes on what another one needs.

## Alternatives considered

- **Tool call that waits for the answer** — simpler, and also saves context, but
  the root is blocked until the slowest subagent is done.
- **One conversation per event source or thread** — parallel without
  delegation, but splits what Winston knows, and one long task still fills its
  conversation.
- **One task per subagent, then gone** — less to keep track of, but a question
  or a correction means starting over without the context.

## Consequences

- **Shared workspace** — subagents can touch the same files. They are told to
  change code only in their own git worktree; nothing enforces it.
- **Lost detail** — the root knows only what the messages say.
- **More hands on the memory** — subagents can also save and remove memories, so
  text one of them reads has another way in.
- **No cost limit** — neither the number of subagents nor the length of their
  work is capped.
- **Idle ones pile up** — Winston sees only the newest idle subagents in the
  list, but can message older ones by id.
