# PRD: Winston

## Description: what is it?

Winston is a personal agent assistant that is always on. He receives events from various sources
and reacts to them. He is a generalist that can use the internet like a normal person would. He can be used to delegate work and he will proactively take ownership.

## Problem: what problem is this solving?

An agent works only while someone sits with it. It acts when prompted, then
stops. Two examples:

- **Research** — the user asks an agent whether a new version of a tool is out.
  Not yet. It comes out a week later, and the agent says nothing, because nobody
  asked again.
- **Code** — an agent opens a PR and the session ends. An hour later CI fails.
  Nothing happens until the user starts a new session and explains it all again.

So the human has to:

- **Watch** — notice that something happened.
- **Restart** — open a session for every next step.
- **Repeat** — explain again what an earlier session already knew.

## Why: how do we know this is real and worth solving?

Hypothesis is that in order to scale agents we need to go from micromanagement to managing agents i.e. removing human from the loop as much as possible. For code, that means up to the merge.
Agents are already reactive but human prompting being the only _event_ for action is not scalable.

Not known yet: whether an agent that works alone saves more time than checking
its work takes. That is what the experiment below should answer.

## Success: how do we know we have solved it?

- **He works without prompting** — a growing share of his work is started by
  events and schedules, not by a message from the user.
- **He finishes what he starts** — the user rarely has to step in or redo a
  task.
- **His work can be trusted** — checking a result takes little effort, e.g. a PR
  can be merged after a short review. Needs strong guardrails.
- **He is worth it** — costs under $20 per month.
- **He is safe** — enough guardrails to minimize harm.

## Audience: who are we building for?

People who want a generalist durable agent. The first user is a developer, but the work is not only code.
No plans to package as a product yet.

## What: roughly, what does it look like in the product?

- **Chat** — Receive and send messages via a chat platform like Discord, or talk
  to him there.
- **Background work** — long tasks go to subagents, so he stays free to answer.
- **Goals** — told what must be true in the end, he goes on until it is.
- **Scheduled jobs** — reminders and repeating work, asked for in plain words.
- **Memory** — he learns and remembers things.
- **Web** — ability to use the web for research.
- **Code changes** — he opens PRs under his own name, then handles reviews,
  failed CI and conflicts without being asked. He changes his own source the
  same way.
- **Self-repair** — alerts on his own errors, or on other services, lead to a fix
  or a message without being asked.

For code, the human is the merge gate: Winston never merges, and nothing reaches a default
branch without human approval. The goal is less work per review, not no review.

## How: what is the experiment plan?

1. **Use him for real tasks** — of all kinds, not only code.
2. **Note each time the user had to step in, and why** — the most common reason
   decides what to build next.

## When: when does it ship?

Continuously: every merge goes live.
