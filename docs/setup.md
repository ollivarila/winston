# Setup

One-time steps. Env vars are described in [.env.example](../.env.example).

## Server

1. Create the sandbox user and its SSH key as in [ADR 0001](adr/0001-tool-isolation.md), then run `pnpm sandbox:trust` once.
2. Create `~/winston/env` (mode 600) with every required variable. The services won't start without them.

## Discord

The bot needs the Message Content intent and the Read Message History permission. Without the permission Discord returns no messages, and no error.

## Webhooks

The webhook publisher should listen on an address that only the forwarding machine can reach. With Caddy there:

```
hooks.example.com {
	handle_path /hooks/* {
		reverse_proxy <WEBHOOK_HOST>:<WEBHOOK_PORT>
	}
	respond 404
}
```

## GitHub

The reasons are in [ADR 0007](adr/0007-github-access.md).

1. Create a GitHub App. Repository permissions: Contents write, Pull requests write, Checks read, Commit statuses read, Issues read (needed for the webhooks of PR comments), plus Metadata read, which GitHub grants with the rest. Nothing else, in particular not Workflows.
2. Install it on the repos winston may work on ("only select repositories"). Put its private key at `GITHUB_APP_PRIVATE_KEY` (mode 600, harness user) and set the `GITHUB_*` vars in the env file.
3. Install `gh` for the sandbox user.
4. Webhook: set the URL (`https://hooks.example.com/hooks/github`), content type `application/json`, and a secret (`openssl rand -hex 32`, also in `GITHUB_WEBHOOK_SECRET`). Subscribe to Issue comment, Pull request, Pull request review, Pull request review comment, Pull request review thread, Check suite and Push.
5. Each installed repo: protect the default branch (PR, 1 approval, CI green, no bypass) and keep secrets out of reach of PR runs. For this repo: create environment `production` limited to `main`, without a required reviewer (that would make every deploy wait for a click), and move the deploy secrets into it.

## Deploy

Secrets of the `production` environment: `DEPLOY_SSH_KEY`, `VPS_HOST`, `VPS_SSH_PORT`, `VPS_SSH_USER`, `HOME_WG_IP`, `HOME_SSH_USER`.
