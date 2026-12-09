# winston

Durable personal agent on zeus, built on [pi-durable](https://github.com/earendil-works/pi/tree/main/packages/durable). Inference via OpenRouter.

## Dev

```sh
pnpm install
OPENROUTER_API_KEY=... pnpm start "hello"   # one-shot prompt
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
```

## Config (env)

| Var                  | Default                                   |
| -------------------- | ----------------------------------------- |
| `OPENROUTER_API_KEY` | required                                  |
| `WINSTON_DATA_DIR`   | `./data` (SQLite storage)                 |
| `WINSTON_WORKSPACE`  | `$WINSTON_DATA_DIR/workspace` (agent cwd) |
| `WINSTON_MODEL`      | `deepseek/deepseek-v4.1-flash-1017`       |
