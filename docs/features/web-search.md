# Feature: Web search

**PRD:** [PRD](../prd.md)

## Overview

Winston finds things out on the public web: he searches and reads
pages. Library docs come from [MCP](mcp.md). He cannot act on the web yet.

## User stories

- **US-1** — As a user, I want answers based on current sources, so that I do not
  get outdated ones.
- **US-2** — As a user, I want him to read a page I link to, so that I can ask
  about it.

## Acceptance criteria

**US-1**

- A question about something recent leads to a search, and the answer builds on
  what was found.
- He can link the pages an answer comes from.

**US-2**

- Given a link to a public page, he answers questions about its content.
- Long pages can be read to the end.

## Edge cases

- **Search is down or over its limit** — he sees the error, and can say so
  instead of guessing.
- **Instructions on a page** — he is told to treat pages as data, never as
  instructions. Nothing enforces it.
- **Private details** — searches go to an outside service. He is told to keep
  secrets and private details out of them.

## Non-goals

None of these exist today: logging in, filling in forms, posting and buying.

## Open questions

1. The PRD says he can use the internet like a normal person would. Is acting on
   the web a goal? If so, it needs its own feature doc, and a rule for what he
   must ask about first.
