# Feature: MCP

**PRD:** [PRD](../prd.md)

## Overview

Winston can use tools that other services offer over MCP, a standard for this.
The only one so far is Context7, which gives him current library docs.

## User stories

- **US-1** — As a user, I want him to check library docs before using a library,
  so that his code fits the current version.
- **US-2** — As a developer, I want to add a service that speaks MCP without
  writing its tools, so that he learns new things quickly.

## Acceptance criteria

**US-1**

- He can look up the docs of a library by name, and so can subagents.

**US-2**

- Adding a server is one entry, and all its usable tools are offered to him.
- Tools with the same name on two servers both work.

## Edge cases

- **Server down at start** — he starts without its tools, and gets them once it is
  up.
- **Lost session** — he reconnects and the call goes through.
- **Failed call** — he sees the error. It is not repeated, as it may have run.
- **Tool the model cannot take** — skipped and logged; the rest still work.

## Non-goals

Servers that run on Winston's own machine, as they would run outside the sandbox
next to his secrets. Adding servers by chat, and offering his own tools to others.
