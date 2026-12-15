# winston

Durable personal agent running on zeus. Skunkworks prototype: favor speed, but test what you build.

## Stack

- TypeScript run directly by Node 26 (type stripping, no build). Use `.ts` import extensions, erasable syntax only.
- Harness: `@earendil-works/pi-durable` (experimental, API changes between releases; check `node_modules/@earendil-works/pi-durable/README.md`).
- Inference: OpenRouter via `@earendil-works/pi-ai` (`OPENROUTER_API_KEY`).
- Storage: SQLite in `$WINSTON_DATA_DIR`. One writer process at a time.

## Commands

- `pnpm start` / `pnpm dev` (agent daemon), `pnpm start:discord` / `pnpm start:webhook` (event publishers, one process each, writing to the agent's socket)
- `pnpm typecheck`, `pnpm lint` (oxlint), `pnpm format` (oxfmt), `pnpm test` (vitest)

## Conventions

- Docs in `docs/` (`prd.md`, `features/`, `adr/`, `plan/`, `setup.md`) are the source of truth for behavior but should be used alongside source code because it will not document all edge cases. The PRD says what the product is and why, not its exact features; user stories and acceptance criteria live only in `docs/features/<name>.md`, one per folder in `src/features/` and with the same name. Change the doc in the same commit as the behavior. Docs never reference our own source code.
- New feature or change to the application behavior excluding small fixes should always be driven by a change in the requirements, thus requiring change in the documentation.
- We partition things together that change together i.e. features.

- Public repo: never commit environment details (IPs, domains, ports, usernames, keys, absolute paths, personal info; short hostnames are fine). Deploy config comes from GHA secrets, runtime config from env vars. Check new files for these before committing.

- PR descriptions follow `.github/pull_request_template.md`.

- Feature-based vertical slices: each feature in `src/features/<name>/` owns its config, code and tests. Features never import each other: duplicating code is fine, and a feature that needs another one means they belong together, so merge them. `src/shared/` holds only small cross-cutting utilities and contracts and never imports features. `src/bin/` holds the entrypoints, one file per process or script (`agent.ts`, `<source>-publisher.ts`, `sandbox-trust.ts`): they wire features together, hold no logic of their own, and nothing imports them. `src/config.ts` composes the agent's config.

## Data storage

Take extreme care with anything that touches stored data (SQLite schemas, migrations, files in `$WINSTON_DATA_DIR`): it is live, and a push to main deploys to it. Losing data is worse than any bug.

- Only add: new tables, columns and indexes. Never drop, rename, rewrite or delete stored data unless the owner explicitly agreed to that exact change.
- A migration runs on a store with real data, can be run again, and is safe if it stops halfway: use a transaction for what belongs together.
- Test every schema change against a store in the old format, with rows in it: all of them must still be there and readable.
- The previous release must still be able to open the store, so a rollback works.
- If a change could lose data, stop and ask first, and agree on a backup before it ships.

## Rate limits

Be very careful with how often we call outside services: going over a limit can lock one for a day. Pace requests, honor `Retry-After` (also across restarts), and keep what was already read instead of reading it again.

## Code style

- Deep modules: a tiny API that hides a lot. Export only what another module uses, or a test that would be awkward without it. Do not split a module if the parts only make sense together.
- Few data structures, many functions: better 100 functions on a handful of types than 10 functions on each of 10. Before adding a type, try to use one that exists; no wrappers or near-copies that only rename or reshape.

Modules read top down, the public part first:

1. Imports
2. Constants
3. Exported types
4. Exported functions
5. The rest: private types and helpers, in the order they are used

Exception: what runs while the module loads needs its `const`s defined above it, e.g. a task passed to an exported `defineExtension(...)`. Move up only those.

## Testing

- New or changed behavior, bug fixes included, comes with tests in the same commit or PR.
- Test behavior through a feature's public interface (its tools, events, files), not its internals: a refactoring should not break tests.
- Prefer, in this order: input → output, state with fakes (in-memory storage, temp dir, local HTTP server), mocks only to check a side effect on something external.
- Cover failures too: bad input, a service that is down, a restart halfway.
- No real network, services or keys in tests.
- No tests for wiring in `src/bin/`, types, prompt wording or what a library already guarantees. No coverage target.
- Colocated: `src/features/<name>/foo.test.ts`.
