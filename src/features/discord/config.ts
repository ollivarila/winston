export type DiscordConfig = {
  readonly token: string;
  readonly channelId: string;
};

export const loadDiscordConfig = (env: NodeJS.ProcessEnv = process.env): DiscordConfig => {
  const { DISCORD_BOT_TOKEN: token, DISCORD_CHANNEL_ID: channelId } = env;
  if (!token || !channelId) throw new Error("DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID are required");
  return { token, channelId };
};
