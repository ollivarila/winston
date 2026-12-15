# Setup

One-time steps. Env vars are described in [.env.example](../.env.example).

## Server

1. Create the sandbox user and its SSH key as in [ADR 0001](adr/0001-tool-isolation.md), then run `pnpm sandbox:trust` once.
2. Create `~/winston/env` (mode 600) with every required variable. The services won't start without them.

## Discord

The bot needs the Message Content intent and the Read Message History permission. Without the permission Discord returns no messages, and no error.

For voice, create a voice channel, set its id as `DISCORD_VOICE_CHANNEL_ID`, and give the bot View Channel, Connect and Speak there.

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

## Grafana

1. Alerting → Contact points: add a webhook with URL `https://hooks.example.com/hooks/grafana`, method POST, and an HMAC secret (`openssl rand -hex 32`, also in `GRAFANA_WEBHOOK_SECRET`). Keep the default signature header and leave the timestamp header empty: with one, the signature differs and every alert is refused.
2. Add a contact point for yourself too, not in winston's Discord channel. It gets what he cannot handle, such as being down.
3. Notification policies: send `notify=winston` to his contact point and `notify=owner` to yours.
4. Import [the alert rules](../deploy/grafana/winston-alerts.yml) over the API, since the import form only offers Prometheus datasources. Import again after a deploy that adds a rule; repeating it is safe. Use a token of a service account with the Editor role, and the UID from the Loki datasource's page URL. The rules go to the folder `winston`; running it again replaces them:

```sh
sed 's/^groups:/winston:/' deploy/grafana/winston-alerts.yml |
  curl "$GRAFANA_URL/api/convert/prometheus/config/v1/rules" \
    -H "Authorization: Bearer $GRAFANA_TOKEN" \
    -H "X-Grafana-Alerting-Datasource-UID: $LOKI_UID" \
    -H "Content-Type: application/yaml" --data-binary @-
```

The labels and annotations are all he sees of an alert, so a rule for another service should carry its error in them, and the label `notify=winston`.

## Logs

Optional. Set `LOKI_URL` in the env file to the Loki his logs are shipped to, and winston can query them himself. He reads the stream with `syslog_identifier="winston"`, which the units set.

## Metrics

Optional. Set `METRICS_HOST` and `METRICS_PORT` in the env file to an address that only Prometheus can reach: there is no authentication. Then add a scrape job:

```yaml
- job_name: winston
  static_configs:
    - targets: ["<METRICS_HOST>:<METRICS_PORT>"]
```

The dashboard's "Database size" panel reads Grafana's default Prometheus datasource. The others read Loki.

## News

Nothing more to configure: the sources are in the code, the filter uses `OPENROUTER_API_KEY`, and the store is a file, `news.sqlite`, in the data directory, created on first start. It belongs to winston's user like the rest of that directory.

The news reader runs as the `news` publisher unit, `winston-publisher@news`, which a release starts and checks like the other services. Check it with `journalctl --user -u winston-publisher@news` for the line each cycle logs, or ask `news_status` in Discord. Its lines carry the same syslog identifier as the rest of winston, so the dashboard and the alerts see them.

Its alert rules are new, so import the rules again after the first deploy, as [above](#grafana): until then, a reader that stops is only visible in those logs. The dashboard has new panels too.

## Spotify

Optional. Controlling playback needs Spotify Premium.

1. Create an app at developer.spotify.com with the Web API and the redirect URI `http://127.0.0.1:8888/callback`. Add your account under User Management.
2. On a machine with a browser, set `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` and run `pnpm spotify:login`. Open the link it prints and sign in.
3. Put the three `SPOTIFY_*` vars in the env file and restart winston and `winston-publisher@spotify`.

The `spotify` publisher unit sends song events while winston has them turned on. A release starts it whether or not Spotify is set up; without the vars it does nothing.

## Deploy

Secrets of the `production` environment: `DEPLOY_SSH_KEY`, `VPS_HOST`, `VPS_SSH_PORT`, `VPS_SSH_USER`, `HOME_WG_IP`, `HOME_SSH_USER`.
