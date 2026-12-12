# winston

Durable personal agent on zeus, built on [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable). Inference via OpenRouter.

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

202 means stored. An event with a `source` and `id` seen before is dropped.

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

See [the spec](docs/spec/2026-12-11-github-access-design.md). One-time:

1. Create a GitHub App. Repository permissions: Contents write, Pull requests write, Checks read, Commit statuses read, Issues read (needed for the webhooks of PR comments). Nothing else, in particular not Workflows.
2. Install it on the repos winston may work on ("only select repositories"). Put its private key at `GITHUB_APP_PRIVATE_KEY` (mode 600, harness user) and set the `GITHUB_*` vars in the env file.
3. Install `gh` for the sandbox user.
4. Webhook: set the URL (`https://hooks.example.com/hooks/github`), content type `application/json`, and a secret (`openssl rand -hex 32`, also in `GITHUB_WEBHOOK_SECRET`). Subscribe to Issue comment, Pull request, Pull request review, Pull request review comment and Check suite.
5. Each installed repo: protect the default branch (PR, 1 approval, CI green, no bypass) and keep secrets out of reach of PR runs. For this repo: create environment `production` limited to `main` (optionally with a required reviewer) and move the deploy secrets into it.

## Deploy

Every push to `main`, merges included, deploys to the server over SSH via a jump host once CI passes. Run the CI workflow by hand (`workflow_dispatch`) to redeploy. It restarts the agent (`winston`) and the publishers (`winston-publisher@discord`, `winston-publisher@webhook`). A new publisher needs an entrypoint `src/bin/<name>-publisher.ts` and its unit added to the deploy step. Secrets of the `production` environment: `DEPLOY_SSH_KEY`, `VPS_HOST`, `VPS_SSH_PORT`, `VPS_SSH_USER`, `HOME_WG_IP`, `HOME_SSH_USER`.

Grafana dashboard: `deploy/grafana/winston-logs.json`, in the dashboard schema v2. Paste it into the dashboard's JSON model (Edit → Settings → JSON Model). Queries use the default Loki datasource.

Logs are one JSON object per line (`level`, `event`, fields), e.g. `event.received` and `event.done` (once per event), `event.duplicate` (a resent one, dropped), `event.rejected` (not a valid event, dropped), `context.request` (estimated tokens per part of the context), `context.compact`, `model.response` (tokens, context size, cost), `tool.result` (tool, ok, duration), `harness.report`. The dashboard's metrics are computed from these in Loki.

One-time on the server: create `~/winston/env` (mode 600) with `OPENROUTER_API_KEY=...`. The service won't start without it.
