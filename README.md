# winston

Durable personal agent on zeus, built on [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable). Inference via OpenRouter.

## Architecture

```mermaid
flowchart LR
  discordIn[Discord]
  githubIn[GitHub]
  proxy["Reverse proxy<br/>(public host)"]

  subgraph zeus
    subgraph harnessUser[Harness user]
      discordPub[Discord publisher]
      webhookPub[Webhook publisher]
      subgraph agent[Agent process]
        bus["Event bus<br/>(Unix socket)"]
        router[Event router]
        harness["Harness<br/>(root conversation)"]
        subagents["Subagents<br/>(own conversations)"]
        cron[Cron scheduler]
      end
      db[(SQLite)]
    end
    subgraph sandboxUser[Sandbox user]
      tools["Tools<br/>(bash, read, write, edit)"]
    end
  end

  discordOut[Discord]
  openrouter[OpenRouter]
  mcp[MCP servers]
  githubOut[GitHub]

  discordIn -->|messages| discordPub
  githubIn -->|webhooks| proxy --> webhookPub
  discordPub -->|event| bus
  webhookPub -->|event| bus
  cron -->|event| bus
  bus --> router --> harness
  harness -->|tasks, messages| subagents -->|replies| harness
  harness -->|sets jobs| cron
  harness <--> db
  harness -->|inference| openrouter
  harness -->|tool calls| mcp
  harness -->|"tool calls (SSH)"| tools
  harness -->|replies, status| discordOut
  tools -->|git, gh| githubOut
```

1. A publisher turns a Discord message or a GitHub webhook into an event and sends it to the bus.
2. The router stores the event in the root conversation, and only then is it acknowledged. The work survives restarts from there.
3. The harness calls the model and runs the tools it asks for. Winston answers through tools as well: a Discord message, a PR comment, a push.
4. Longer work goes to subagents, several at once if needed. They run in the background, so the root conversation stays small and free for new events, and gets only their replies. It can answer their questions and correct them while they work.

The reasons are in the ADRs: [tool isolation](docs/adr/0001-tool-isolation.md), [event socket](docs/adr/0002-event-socket.md), [webhooks](docs/adr/0003-webhooks.md), [cron jobs](docs/adr/0004-cron.md), [memory](docs/adr/0005-memory.md), [subagents](docs/adr/0006-subagents.md), [GitHub access](docs/adr/0007-github-access.md). What each feature does is in [docs/features](docs/features), and why Winston exists in the [PRD](docs/prd.md).

## Glossary

| Term              | Meaning                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Agent             | The main process: event bus, router and harness. Also "Winston", the persona the model plays             |
| Harness           | pi-durable's runtime: runs the model and tool loop, and resumes unfinished work after a restart          |
| Root conversation | The one conversation all events go to                                                                    |
| Subagent          | A copy of the agent working in the background in its own conversation; talks only to the root            |
| Event             | Something that happened, with `id`, `source`, `type`, `time` and `data`, e.g. `github.pr.comment`        |
| Publisher         | A separate process that turns something outside into events, and retries while the agent is down         |
| Event bus         | Takes events in over a Unix socket and passes them to the router. Stores nothing itself                  |
| Event router      | Puts each event into the conversation once; a resent one (same `source` and `id`) is dropped             |
| Cron job          | A task Winston scheduled for himself, repeating or once. Arrives as a `cron.due` event                   |
| Memory            | A fact Winston saved for good. All of them are in his prompt, also after compaction                      |
| Webhook handler   | The part of the webhook publisher for one sender: checks the request is genuine and turns it into events |
| Trusted login     | The GitHub user whose PR comments and reviews reach Winston. Those of others are ignored                 |
| Sandbox           | The separate user that tools run as, over SSH. It cannot read the harness's secrets                      |
| Workspace         | The agent's working directory in the sandbox                                                             |
| Extension         | Adds tools, prompt sections or hooks to the harness, e.g. Discord, GitHub, logging                       |
| MCP server        | A remote service that offers the agent more tools, e.g. Context7 for library docs                        |
| Compaction        | Replacing older messages with a summary when the context gets too large                                  |

## Dev

```sh
pnpm install
pnpm sandbox:trust  # once: pin the sandbox host key
pnpm start          # runs the agent; reads .env
pnpm start:discord  # runs the Discord publisher; same .env
pnpm start:webhook  # runs the webhook publisher; same .env
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
```

## Config (env)

| Var                      | Default                                                   |
| ------------------------ | --------------------------------------------------------- |
| `OPENROUTER_API_KEY`     | required                                                  |
| `WINSTON_DATA_DIR`       | `./data` (SQLite storage)                                 |
| `WINSTON_SANDBOX_HOST`   | required (tools run over SSH there)                       |
| `WINSTON_SANDBOX_USER`   | SSH default                                               |
| `WINSTON_SANDBOX_PORT`   | SSH default                                               |
| `WINSTON_SANDBOX_KEY`    | `$WINSTON_DATA_DIR/ssh/id_ed25519`                        |
| `WINSTON_WORKSPACE`      | required (agent cwd, path on the sandbox)                 |
| `WINSTON_MODEL`          | `deepseek/deepseek-v4.1-flash-1017`                       |
| `TZ`                     | process time zone `Intl` reports; cron uses it            |
| `EXA_API_KEY`            | unset; web search works without it, at a low rate limit   |
| `DISCORD_BOT_TOKEN`      | required                                                  |
| `DISCORD_CHANNEL_ID`     | required                                                  |
| `GITHUB_APP_ID`          | required                                                  |
| `GITHUB_TRUSTED_LOGIN`   | required; whose PR comments and reviews count             |
| `GITHUB_APP_PRIVATE_KEY` | `$WINSTON_DATA_DIR/github/app.pem`                        |
| `GITHUB_INSTALLATION_ID` | the App's only installation                               |
| `WINSTON_SOURCE_REPO`    | unset; `owner/name` of winston's own repo, for his prompt |
| `WEBHOOK_HOST`           | required; address the webhook publisher listens on        |
| `WEBHOOK_PORT`           | required                                                  |
| `GITHUB_WEBHOOK_SECRET`  | required; same as in the App's webhook settings           |

## Events

The agent runs as one process, and each publisher (Discord, webhooks) as its own process that sends events to the agent. The agent itself only sends to Discord and shows its status there. The bot needs the Message Content intent and the Read Message History permission. See [ADR 0002](docs/adr/0002-event-socket.md). Anything running as the same user can send the agent an event:

```sh
curl --unix-socket "$WINSTON_DATA_DIR/events.sock" http://localhost/events \
  -d '{"id":"1","source":"manual","type":"test.ping","time":"2026-12-12T00:00:00Z"}'
```

202 means every subscriber acknowledged the event, so the router has stored it in the conversation. 400 and 413 will never be accepted, 503 means try again. The bus itself stores nothing. An event with a `source` and `id` seen before is dropped.

## Cron jobs

Ask Winston, e.g. "every weekday at 8, summarize my open PRs" or "remind me on 2026-03-01 at 17". A repeating job has five cron fields; a job that runs once needs an ISO 8601 date and time. He keeps the jobs in `$WINSTON_DATA_DIR/cron.json`; stop the agent before editing it by hand. Runs missed while the agent was down give one late event. See [ADR 0004](docs/adr/0004-cron.md).

## Memory

Ask Winston to remember something, or to forget it; he also saves lasting facts on his own. He keeps them in `$WINSTON_DATA_DIR/memory.json`; stop the agent before editing it by hand. See [ADR 0005](docs/adr/0005-memory.md).

## Web search

Winston searches the web with `web_search` and reads pages with `web_read`. Both use [Exa](https://exa.ai), which also works without a key, at a low rate limit; set `EXA_API_KEY` to use your own account's quota instead.

## Webhooks

The webhook publisher passes each request to the handler of its path; see [ADR 0003](docs/adr/0003-webhooks.md). `/github` is the only one so far. GitHub does not resend webhooks missed while something was down; resend them from the App's settings (Advanced → Recent Deliveries). It should listen on an address that only the forwarding machine can reach. With Caddy there:

```
hooks.example.com {
	handle_path /hooks/* {
		reverse_proxy <WEBHOOK_HOST>:<WEBHOOK_PORT>
	}
	respond 404
}
```

## GitHub

See [ADR 0007](docs/adr/0007-github-access.md). One-time:

1. Create a GitHub App. Repository permissions: Contents write, Pull requests write, Checks read, Commit statuses read, Issues read (needed for the webhooks of PR comments), plus Metadata read, which GitHub grants with the rest. Nothing else, in particular not Workflows.
2. Install it on the repos winston may work on ("only select repositories"). Put its private key at `GITHUB_APP_PRIVATE_KEY` (mode 600, harness user) and set the `GITHUB_*` vars in the env file.
3. Install `gh` for the sandbox user.
4. Webhook: set the URL (`https://hooks.example.com/hooks/github`), content type `application/json`, and a secret (`openssl rand -hex 32`, also in `GITHUB_WEBHOOK_SECRET`). Subscribe to Issue comment, Pull request, Pull request review, Pull request review comment, Pull request review thread, Check suite and Push.
5. Each installed repo: protect the default branch (PR, 1 approval, CI green, no bypass) and keep secrets out of reach of PR runs. For this repo: create environment `production` limited to `main`, without a required reviewer (that would make every deploy wait for a click), and move the deploy secrets into it.

## Deploy

Every push to `main`, merges included, deploys to the server over SSH via a jump host once CI passes. Run the CI workflow by hand (`workflow_dispatch`) to redeploy. It restarts the agent (`winston`) and the publishers (`winston-publisher@discord`, `winston-publisher@webhook`). A new publisher needs an entrypoint `src/bin/<name>-publisher.ts` and its instance added to `UNITS` in the deploy step (it reuses the `winston-publisher@` unit template). Secrets of the `production` environment: `DEPLOY_SSH_KEY`, `VPS_HOST`, `VPS_SSH_PORT`, `VPS_SSH_USER`, `HOME_WG_IP`, `HOME_SSH_USER`.

Grafana dashboard: `deploy/grafana/winston-logs.json`, in the v2 dashboard schema (`elements`/`layout`, not the older `panels`). Paste it into the dashboard's JSON model (Edit → Settings → JSON Model). Queries use the default Loki datasource.

Logs are one JSON object per line (`level`, `event`, fields), e.g. `event.received` and `event.done` (once per event), `event.duplicate` (a resent one, dropped), `event.rejected` (not a valid event, dropped), `context.request` (estimated tokens per part of the context), `context.compact`, `model.response` (tokens, context size, cost), `tool.result` (tool, ok, `durationMs`), `harness.report`. Others report failures and connections: `event.failed`, `event.unanswered`, `event.delivery_failed`, `github.webhook`, `webhook.received`, `webhook.failed`, `discord.*`, `mcp.*`, `subagent.*`, `cron.publish_failed`, `winston.up`, `publisher.up`. The dashboard's metrics are computed from these in Loki.

One-time on the server: create `~/winston/env` (mode 600) with `OPENROUTER_API_KEY=...`. The service won't start without it.
