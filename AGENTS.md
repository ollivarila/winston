# winston

Durable personal agent running on zeus. Skunkworks prototype: favor speed, keep tests minimal.

## Stack

- TypeScript run directly by Node 26 (type stripping, no build). Use `.ts` import extensions, erasable syntax only.
- Harness: `@earendil-works/pi-durable` (experimental, API changes between releases; check `node_modules/@earendil-works/pi-durable/README.md`).
- Inference: OpenRouter via `@earendil-works/pi-ai` (`OPENROUTER_API_KEY`).
- Storage: SQLite in `$WINSTON_DATA_DIR`. One writer process at a time.

## Commands

- `pnpm start` / `pnpm dev` (agent daemon), `pnpm start:discord` / `pnpm start:webhook` (event publishers, one process each, writing to the agent's socket)
- `pnpm typecheck`, `pnpm lint` (oxlint), `pnpm format` (oxfmt), `pnpm test` (vitest)

## Conventions

- Docs in `docs/` (`adr/`, `spec/`, `plan/`, `prd.md`) are the source of truth. Docs never reference our own source code.

- Public repo: never commit environment details (IPs, domains, ports, usernames, keys, absolute paths, personal info; short hostnames are fine). Deploy config comes from GHA secrets, runtime config from env vars. Check new files for these before committing.

- PR descriptions follow `.github/pull_request_template.md`.

- Feature-based vertical slices: each feature in `src/features/<name>/` owns its config, code and tests. Features never import each other: duplicating code is fine, and a feature that needs another one means they belong together, so merge them. `src/shared/` holds only small cross-cutting utilities and contracts and never imports features. `src/bin/` holds the entrypoints, one file per process or script (`agent.ts`, `<source>-publisher.ts`, `sandbox-trust.ts`): they wire features together, hold no logic of their own, and nothing imports them. `src/config.ts` composes the agent's config.
- Tests colocated: `src/features/<name>/foo.test.ts`. Only test tricky logic.
