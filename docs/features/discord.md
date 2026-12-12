# Feature: Discord

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0002: Event socket](../adr/0002-event-socket.md)

## Overview

The user talks to Winston in one Discord channel, from any device. Winston
answers there, and also writes first when something needs attention, e.g. a
finished task or a due reminder.

## User stories

- **US-1** — As a user, I want to ask for something in Discord, so that I can use
  Winston from any device.
- **US-2** — As a user, I want to write at any time, so that I do not have to
  check whether he is up.
- **US-3** — As a user, I want to see whether he is working, so that I know my
  message was not lost.
- **US-4** — As a user, I want him to write to me first when it matters, so that
  I do not have to ask how things went.

## Acceptance criteria

**US-1**

- A question in the channel gets an answer in the same channel.
- Answers are short: no small talk, no repeating the question.
- A message that needs no answer may get none.

**US-2**

- Messages sent while he was down are handled once he is back, oldest first.
- A message is handled once, also when a restart happens halfway.

**US-3**

- His status shows "Thinking…" or the tool in use while he works, and "Waiting
  for an event" otherwise.

**US-4**

- The outcome of a task the user asked for is posted without being asked for.

## Edge cases

- **Messages from bots** — ignored.
- **Attachments** — he gets the name and link, not the content.
- **Long answers** — one message holds 2000 characters. Longer ones have to be
  split or shortened.
- **First start** — messages older than the first start are not read.
- **Edited or deleted messages** — changes are not noticed.

## Non-goals

More than one channel, direct messages, voice, a web UI, and an allowlist of
users: the server is private, so everyone in it is trusted.
