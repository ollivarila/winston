# winston

Personal agent that is always on. He reacts to events, such as a Discord message, a PR review or a job he scheduled, and works on his own until it is done. Runs on zeus, built on [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable), with inference via OpenRouter.

## Docs

- [PRD](docs/prd.md): what winston is and why.
- [Features](docs/features): what each part does, with user stories and acceptance criteria. One doc per folder in `src/features/`.
- [ADRs](docs/adr): design decisions and their reasons.
- [Setup](docs/setup.md): one-time setup of the server, Discord, webhooks, GitHub and Grafana.

## Architecture

```mermaid
flowchart LR
  discordIn[Discord]
  githubIn[GitHub]
  grafanaIn[Grafana]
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
  grafanaIn -->|alerts| proxy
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

Everything that sets winston to work is an event. Publishers send events to the agent, which stores each one in a single root conversation before acknowledging it, so work survives restarts. Longer work goes to background subagents. Tools run as a separate user that cannot read winston's secrets.

## Run

```sh
pnpm install
pnpm sandbox:trust  # once: pin the sandbox host key
pnpm start          # runs the agent; reads .env
pnpm start:discord  # runs the Discord publisher; same .env
pnpm start:webhook  # runs the webhook publisher; same .env
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
```

Config comes from env vars, listed in [.env.example](.env.example).

## Deploy

Every push to `main`, merges included, deploys to the server over SSH via a jump host once CI passes. Run the CI workflow by hand (`workflow_dispatch`) to redeploy. It restarts the agent (`winston`) and the publishers (`winston-publisher@discord`, `winston-publisher@webhook`).

A release counts as up once every service has logged `winston.up` or `publisher.up` and then keeps running for a while. Otherwise the deploy fails and puts the previous release back, its unit files included. State is not rolled back. The CI log only says which service failed; the reason is in the journal on the server (`journalctl --user -t winston`).

A new publisher needs an entrypoint `src/bin/<name>-publisher.ts` and its instance added to `units` in `deploy/release.sh` (it reuses the `winston-publisher@` unit template).

## Operate

**Send an event by hand**, as the harness user:

```sh
curl --unix-socket "$WINSTON_DATA_DIR/events.sock" http://localhost/events \
  -d '{"id":"1","source":"manual","type":"test.ping","time":"2026-12-12T00:00:00Z"}'
```

202 means it is stored, 400 and 413 that it will never be accepted, 503 try again. Use a new `id` each time: one seen before is dropped.

**Edit jobs or memories by hand** in `cron.json` and `memory.json` in `$WINSTON_DATA_DIR`. Stop the agent first. Usually it is easier to ask Winston.

**Resend a missed GitHub webhook** from the App's settings (Advanced → Recent Deliveries). GitHub does not do it by itself.

**Logs** are one JSON object per line. `event` names what happened, e.g. `event.done`, `model.response` (tokens, cost) or `tool.result`. Start with `event.failed`, `event.unanswered` and `harness.report` when something is wrong.

**Dashboard**: paste `deploy/grafana/winston-logs.json` into a Grafana dashboard's JSON model (Edit → Settings → JSON Model). It is in the v2 schema (`elements`/`layout`, not the older `panels`) and uses the default Loki datasource.
