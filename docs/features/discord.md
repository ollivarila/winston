# Feature: Discord

**PRD:** [PRD](../prd.md) · **Related:**
[ADR 0002: Event socket](../adr/0002-event-socket.md) ·
[ADR 0008: Voice](../adr/0008-voice.md)

## Overview

The user talks to Winston in one Discord channel, from any device. Winston
answers there, and also writes first when something needs attention, e.g. a
finished task or a due reminder. In a voice channel the user can also talk to
him, like on a call.

## User stories

- **US-1** — As a user, I want to ask for something in Discord, so that I can use
  Winston from any device.
- **US-2** — As a user, I want to write at any time, so that I do not have to
  check whether he is up.
- **US-3** — As a user, I want to see whether he is working, so that I know my
  message was not lost.
- **US-4** — As a user, I want him to write to me first when it matters, so that
  I do not have to ask how things went.
- **US-5** — As a user, I want to talk to him and hear him answer, so that I can
  use him without typing.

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

**US-5**

- He joins the voice channel when the first person does, and leaves with the
  last one.
- What someone says, up to a pause, is answered out loud in the same channel.
- He stops talking when someone talks over him, and answers what they said.
- It is the same conversation as the text channel: he knows what was written,
  and can be asked in writing about what was said.
- Links and code are posted in the text channel, not read out.

## Timing

Every voice turn logs one `voice.turn` line, so the time can be split between
what it takes to hear someone and to answer them: `transcriptionMs` until the
transcript goes to him, `modelMs` until he answers, `synthesisMs` until the
answer is audio, `sendMs` until it has been said, and `totalMs` for all of it.
`eventId` names the event the turn came in as, and `interrupted` says whether
someone talked over the answer. A stage nobody saw is left out, and a turn he
does not answer in three minutes is logged with the stages it got to. Nothing
of what was said or heard is logged.

## Edge cases

- **Messages from bots** — ignored.
- **Attachments** — he gets the name and link, not the content.
- **Long answers** — one message holds 2000 characters. Longer ones have to be
  split or shortened.
- **First start** — messages older than the first start are not read.
- **Edited or deleted messages** — changes are not noticed.

- **Calling him** — Discord does not let people call a bot, so the user joins a
  voice channel instead.
- **Busy** — speech waits for his next step, like any event. He is told to say
  so before slow work; nothing enforces it.
- **Short sounds** — under 0.3 seconds they are ignored. Longer noise can stop
  him, or be taken for words.
- **No pause** — speech is cut after a minute, and handled in parts.
- **Speech not understood** — if turning it into text fails, it is dropped and
  logged. The user hears nothing.
- **Restart during a call** — he comes back by himself. What was said meanwhile
  is lost.
- **No voice channel set** — voice is off, the rest works.

## Non-goals

More than one text and one voice channel, direct messages, a web UI, and an allowlist of
users: the server is private, so everyone in it is trusted.
