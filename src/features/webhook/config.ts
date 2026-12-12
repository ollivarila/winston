export type WebhookConfig = {
  /** Address to listen on; only the machine that forwards webhooks should be able to reach it. */
  readonly host: string;
  readonly port: number;
};

export const loadWebhookConfig = (env: NodeJS.ProcessEnv = process.env): WebhookConfig => {
  const { WEBHOOK_HOST: host, WEBHOOK_PORT: port } = env;
  if (!host || !port) throw new Error("WEBHOOK_HOST and WEBHOOK_PORT are required");
  return { host, port: Number(port) };
};
