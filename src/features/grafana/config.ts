export type GrafanaWebhookConfig = {
  /** The HMAC secret of the contact point, which Grafana signs its webhooks with. */
  readonly secret: string;
};

export const loadGrafanaWebhookConfig = (env: NodeJS.ProcessEnv = process.env): GrafanaWebhookConfig => {
  const { GRAFANA_WEBHOOK_SECRET: secret } = env;
  if (!secret) throw new Error("GRAFANA_WEBHOOK_SECRET is required");
  return { secret };
};
