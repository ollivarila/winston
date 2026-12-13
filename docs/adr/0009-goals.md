# ADR 0009: Goals

**Date:** 2026-12-13
**Related:** [Feature: Goal](../features/goal.md) ·
[ADR 0006: Subagents](0006-subagents.md)

## Context

Winston ends his turn when he thinks he is done. Example: asked to get CI green,
he pushes a fix, says "should pass now" and stops. The user has to look and say
"go on". Claude Code solves this with `/goal`: after each turn a second model
decides whether a condition holds, and the agent continues until it does.

## Decision

### A judge decides, not Winston

After each turn a separate model call gets the goal and the newest part of the
conversation. It has no tools, so Winston has to show the proof. It uses his own
model: that one is cheap, and there is nothing more to configure.

### Four verdicts

Met, failed and not met are the ones of Claude Code. Waiting is new: Winston
handles events, so most long goals have hours in which there is nothing to do.
Without it he would check CI in a loop. The goal is judged again after the next
event.

### The goal belongs to the root conversation

It is the one that hears about CI, reviews and subagents, and that can tell the
user. Subagents do the work as before.

### Each round is a turn of its own

"Not met" arrives as an event-like message and starts a new turn. Other events
take their turn in between. If one is already queued, no message is sent: the
turn it starts is judged as well.

### Set in plain words

Winston sets the goal with a tool when asked to, as with scheduled jobs.

## Alternatives considered

- **Winston judges himself** — no extra call, but he is the one who stopped too
  early.
- **Keep the same turn going** — fewer messages, but the event that started it
  would stay open for hours.
- **A goal per subagent** — does not block the root, but a subagent does not hear
  of CI or reviews.
- **A Discord command** — exact, but a second way to ask for things.

## Consequences

- **More cost** — one more model call per turn while a goal is set, also for turns
  about something else.
- **Events wait a little longer** — until the judge is done.
- **The judge can be wrong** — it sees only the conversation, and text in it can
  mislead it.
- **No cap on rounds** — only doing nothing ends a goal early. The inference
  provider's spending limit still holds.
