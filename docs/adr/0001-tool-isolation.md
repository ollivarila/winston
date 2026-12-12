# ADR 0001: Tool isolation on zeus

**Date:** 2026-12-09
**Status:** Accepted
**Owner:** Olli Varila
**Related:** none yet

## Context

Winston's tools (bash, read, write, edit) run with no limits as the service
account. Today that account is `prod`, which also runs other services.

Anyone who can post in the Discord channel can make winston run commands.
Example from a test run: a channel message asked winston to run `whoami`,
`id` and `uname -a`, and it posted the results back.

So a channel message can currently:

- **Read other services' secrets** — e.g. webhook URLs in their env files.
- **Read winston's own secrets** — the env file, or the harness's own
  environment through `/proc`, since tools are child processes of the harness.
- **Change other services** — binaries, crontab, systemd user units.
- **Reach the network** — including the WireGuard tunnel.

Two separate things need protecting:

1. **Other services from winston** — fixed by a different user account.
2. **Winston's secrets and storage from its own tools** — fixed only by
   running tools outside the harness's process, files and UID.

## Decision

### Tools run as a separate user over SSH (option C)

The harness stays on `prod` with its secrets and storage. Tools run as a new
`winston-sandbox` user through pi-env's daemon, started over SSH to
`winston-sandbox@localhost`. That user owns only the workspace: it cannot read
`prod`'s files (winston's and other services' secrets), environment or memory,
and this holds even if a later sandbox fails.

Keeping the harness on `prod` avoids moving state and changing the deploy
user. The cost: other `prod` services can still read winston's env file, as
today.

- **Host key pinned** — trusted once by the owner, who compares fingerprints
  with the host's key files. SSH never trusts keys on first use.
- **Key limited** — the tool user's `authorized_keys` entry has `restrict` and
  `from="127.0.0.1,::1"`: no forwarding, no pty, loopback only.
- **No local fallback** — a sandbox target is required, in development too.
  Tools never run in the harness process.

### Later: bubblewrap inside the tool user (option B)

C leaves the network and world-readable files open. B closes them and is a
follow-up.

A Discord allowlist was planned too, but dropped on 2026-12-12: the server is
private, so only trusted people can write to Winston.

## Alternatives considered

### Option A — Dedicated user only

A `winston` user runs the service. No sandbox.

- **Protects** — other services (homes are mode 750).
- **Does not protect** — winston's own env file, storage and process
  environment. Bash reads them as the same UID.
- **Setup** — useradd, enable-linger, deploy key, move state, change one
  deploy secret.

### Option B — Bubblewrap sandbox

Tools run through pi-env's daemon, started inside `bwrap`: read-only `/usr`,
only the workspace writable, empty environment, private `/proc` and PIDs,
network off unless allowed. The harness and its secrets stay outside.

- **Protects** — winston's secrets and storage from tools, and other
  services' files (not mounted).
- **Does not protect** — a sandbox escape (kernel bug) lands as the harness's
  UID, with its secrets readable.
- **Setup** — install bubblewrap. Works with or without option A.

### Option C — Separate tool user over SSH

Two users: `winston` runs the harness and owns the secrets;
`winston-sandbox` owns only the workspace. Tools run through pi-env's SSH
connection to `winston-sandbox@localhost`.

- **Protects** — winston's secrets by UID, not by sandbox: the tool user
  cannot read the harness's files, environment or memory.
- **Does not protect** — whatever is world-readable on the host, and the
  network, unless combined with B.
- **Setup** — two users, an SSH key pair between them, host key pinning.
  Adds an SSH hop per tool session.

### Option D — Container

Tools run in a Docker or podman container.

- **Protects** — about the same as B.
- **Does not protect** — `prod` or `winston` in the docker group is
  effectively root on zeus, so this needs rootless podman or Docker.
- **Setup** — the most: rootless runtime, image, volumes.

### Not chosen: chroot

Needs root to enter, shares PIDs and network, is escapable as root, and
needs a hand-built file tree. Bubblewrap gives the same file view without
root, plus private PIDs and network.

### On top of any option: allowed Discord users

Drop messages from authors not on an allowlist before they reach the bus.
Cheap, but not needed while the Discord server is private.

### Comparison

| Option | Other services safe | Own secrets safe | Survives sandbox escape | Setup |
| ------ | ------------------- | ---------------- | ----------------------- | ----- |
| A      | yes                 | no               | n/a                     | low   |
| B      | yes                 | yes              | no                      | low   |
| A + B  | yes                 | yes              | other services only     | low   |
| C      | yes                 | yes              | yes                     | mid   |
| C + B  | yes                 | yes              | yes                     | mid   |
| D      | yes                 | yes              | no                      | high  |

Chosen: C now, B next.

## Consequences

- **Setup on zeus** —
  1. Create `winston-sandbox` with home mode 750; check `prod`'s home is 750 too.
  2. As `prod`, make a key pair without passphrase in the data dir's `ssh/`
     folder; add its public key to `winston-sandbox`'s `authorized_keys` with the
     options above.
  3. Create the workspace in `winston-sandbox`'s home.
  4. Set the sandbox host, user and workspace in the env file, then run the
     trust command once and compare fingerprints.

- **Any sandbox** — tools see only the workspace. Work outside it (e.g.
  checking other services) needs explicit, narrow tools instead of raw bash.
- **Network stays open** — C does not cut it: winston can still fetch URLs.
  Option B, later, closes it.
- **Harness stays on `prod`** — no state move, deploy unchanged.
