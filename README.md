# winston

Durable personal agent on zeus, built on [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable). Inference via OpenRouter.

## Dev

```sh
pnpm install
pnpm sandbox:trust  # once: pin the sandbox host key
pnpm start          # runs the daemon; reads .env
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
```

## Config (env)

| Var                    | Default                                   |
| ---------------------- | ----------------------------------------- |
| `OPENROUTER_API_KEY`   | required                                  |
| `WINSTON_DATA_DIR`     | `./data` (SQLite storage)                 |
| `WINSTON_SANDBOX_HOST` | required (tools run over SSH there)       |
| `WINSTON_SANDBOX_USER` | SSH default                               |
| `WINSTON_SANDBOX_PORT` | SSH default                               |
| `WINSTON_SANDBOX_KEY`  | `$WINSTON_DATA_DIR/ssh/id_ed25519`        |
| `WINSTON_WORKSPACE`    | required (agent cwd, path on the sandbox) |
| `WINSTON_MODEL`        | `deepseek/deepseek-v4.1-flash-1017`       |
| `DISCORD_BOT_TOKEN`    | required                                  |
| `DISCORD_CHANNEL_ID`   | required                                  |

## Deploy

Manual `workflow_dispatch` of CI deploys to the server over SSH via a jump host. Repo secrets: `DEPLOY_SSH_KEY`, `VPS_HOST`, `VPS_SSH_PORT`, `VPS_SSH_USER`, `HOME_WG_IP`, `HOME_SSH_USER`.

Grafana dashboard: `deploy/grafana/winston-logs.json`, in the dashboard schema v2. Paste it into the dashboard's JSON model (Edit → Settings → JSON Model). Queries use the default Loki datasource.

Logs are one JSON object per line (`level`, `event`, fields), e.g. `event.received`, `event.done`, `model.response` (tokens, cost), `tool.result` (tool, ok, duration), `harness.report`. The dashboard's metrics are computed from these in Loki.

One-time on the server: create `~/winston/env` (mode 600) with `OPENROUTER_API_KEY=...`. The service won't start without it.
