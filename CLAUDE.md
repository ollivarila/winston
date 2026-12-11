# winston

Durable personal agent running on zeus. Skunkworks prototype: favor speed, keep tests minimal.

## Stack

- TypeScript run directly by Node 26 (type stripping, no build). Use `.ts` import extensions, erasable syntax only.
- Harness: `@earendil-works/pi-durable` (experimental, API changes between releases; check `node_modules/@earendil-works/pi-durable/README.md`).
- Inference: OpenRouter via `@earendil-works/pi-ai` (`OPENROUTER_API_KEY`).
- Storage: SQLite in `$WINSTON_DATA_DIR`. One writer process at a time.

## Commands

- `pnpm start` / `pnpm dev` (daemon)
- `pnpm typecheck`, `pnpm lint` (oxlint), `pnpm format` (oxfmt), `pnpm test` (vitest)

## Conventions

- Docs in `docs/` (`adr/`, `spec/`, `plan/`, `prd.md`) are the source of truth. Docs never reference our own source code.

- Public repo: never commit environment details (IPs, domains, ports, usernames, keys, absolute paths, personal info; short hostnames are fine). Deploy config comes from GHA secrets, runtime config from env vars. Check new files for these before committing.

- Tests colocated: `src/foo.test.ts`. Only test tricky logic.
