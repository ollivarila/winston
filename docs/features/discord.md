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
- **US-6** — As a user, I want to send a voice message instead of typing a
  question, so that I can ask him something with my hands busy.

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
- He does not stop talking when someone starts talking: he finishes his sentence
  and records what they say meanwhile, and answers it once that is done.
- It is the same conversation as the text channel: he knows what was written,
  and can be asked in writing about what was said.
- Links and code are posted in the text channel, not read out.

**US-6**

- A voice message is handled as if the words had been typed in it: he answers it
  in the text channel, like any other message.
- What he gets is the transcript, marked as spoken, so he treats misheard words
  as likely and does not say the text was typed.
- The transcription is done by the speech model on OpenRouter, not on the server.
- A voice message that cannot be turned into words reaches him as a short note
  saying so, so he can ask for the words instead of never hearing about it.

## Edge cases

- **Messages from bots** — ignored.
- **Attachments** — he gets the name and link, not the content, except for
  audio (see below).
- **Long answers** — one message holds 2000 characters. Longer ones have to be
  split or shortened.
- **First start** — messages older than the first start are not read.
- **Edited or deleted messages** — changes are not noticed.

- **Calling him** — Discord does not let people call a bot, so the user joins a
  voice channel instead.
- **Busy** — speech waits for his next step, like any event. He is told to say
  so before slow work; nothing enforces it.
- **Short sounds** — under 0.3 seconds they are ignored. Longer noise can be
  taken for words.
- **No pause** — speech is cut after a minute, and handled in parts.
- **Talking over each other** — he waits for the person to finish before saying
  the next thing, so his answer comes after what they said, not over it.
  Several things said in a row are answered one after the other.
- **Speech not understood** — if turning it into text fails, it is dropped and
  logged. The user hears nothing.
- **Restart during a call** — he comes back by himself. What was said meanwhile
  is lost.
- **No voice channel set** — voice is off, the rest works.

- **Voice messages** — an audio attachment is in Ogg (Opus) from Discord, and
  is sent to the speech model as it is, without converting it: no ffmpeg, nothing
  extra to install. MP3, M4A, WAV, WebM, FLAC and AAC are taken too, from
  the content type or else the file name. The audio is the only attachment that
  is not passed on by link: the link is signed, so it stays out of the event, and
  it does not mention that a message was audio at all.
- **One voice message per message** — only the first audio attachment is
  transcribed. Other files keep their name and link.
- **Long voice messages** — over 10 minutes or 20 MB it is not transcribed, and
  the message says so. A download is given up after 30 seconds, and a call to the
  speech model after 20, so neither hangs the publisher. A transcript that comes
  back empty is said to be so.
- **Transcription failed** — the note is in the message, which is published as
  any other, so a restart does not try the audio again.

## Non-goals

More than one text and one voice channel, direct messages, a web UI, and an allowlist of
users: the server is private, so everyone in it is trusted.
