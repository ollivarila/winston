# winston

Durable personal agent on zeus, built on [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable). Inference via OpenRouter.

## Dev

```sh
pnpm install
pnpm start   # runs the daemon; reads .env
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
```

## Config (env)

| Var                  | Default                                   |
| -------------------- | ----------------------------------------- |
| `OPENROUTER_API_KEY` | required                                  |
| `WINSTON_DATA_DIR`   | `./data` (SQLite storage)                 |
| `WINSTON_WORKSPACE`  | `$WINSTON_DATA_DIR/workspace` (agent cwd) |
| `WINSTON_MODEL`      | `deepseek/deepseek-v4.1-flash-1017`       |
| `DISCORD_BOT_TOKEN`  | unset (Discord producer off)              |
| `DISCORD_CHANNEL_ID` | unset (Discord producer off)              |

## Deploy

Manual `workflow_dispatch` of CI deploys to the server over SSH via a jump host. Repo secrets: `DEPLOY_SSH_KEY`, `VPS_HOST`, `VPS_SSH_PORT`, `VPS_SSH_USER`, `HOME_WG_IP`, `HOME_SSH_USER`.

Grafana dashboard: import `deploy/grafana/winston-logs.json` (Dashboards → New → Import, pick the Loki datasource).

One-time on the server: create `~/winston/env` (mode 600) with `OPENROUTER_API_KEY=...`. The service won't start without it.
