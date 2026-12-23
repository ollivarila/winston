# ADR 0008: Voice

**Date:** 2026-12-13
**Related:** [Discord](../features/discord.md) ·
[ADR 0002: Event socket](0002-event-socket.md)

## Context

The user wants to call Winston and talk to him. Discord does not let people call
a bot, but a bot can join a voice channel, listen and talk.

## Decision

### Speech becomes text, and text becomes speech

Speech is recorded up to a pause of 0.8 seconds, turned into text and sent as an
event. Winston answers with a tool that reads his words out. The same agent does
the thinking, so he has his memory, tools and subagents on a call.

### It runs in the agent

Other sources of events have their own process
([ADR 0002](0002-event-socket.md)). Voice does not: one connection both listens
and talks, and talking is a tool of the agent. Stopping when the user talks over
him also needs both sides in one place. Speech still goes through the event
socket.

### Speech models over OpenRouter

Whisper large v3 turbo listens and Gemini 3.8 Flash Lite TTS talks. No new
account or key. The audio is played while it is still being made, so he starts
sooner.

Voice messages in the text channel use the same listening model, on audio sent
in its own container (Ogg from Discord) rather than as raw PCM, so nothing has
to convert it first.

## Alternatives considered

- **Speech-to-speech model** — answers faster and sounds more natural, but a
  second agent would do the talking, without his conversation and tools.
- **Local speech models** — free and private, but one more service to run.
- **Voice messages in the text channel** — simpler, but not a conversation.

## Consequences

- **Slower than a person** — every answer waits for the pause, two speech models
  and at least one step of the agent. Not measured yet.
- **Receiving audio is undocumented** — Discord does not support it officially
  for bots, so it can break without notice.
- **Audio leaves the server** — what is said in the channel goes to OpenRouter
  and the model providers.
- **A crash in voice takes the agent down** — it includes a native encryption
  library. Leaving the voice channel unset turns it off.
