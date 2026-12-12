export type DiscordConfig = {
  readonly token: string;
  readonly channelId: string;
  /** Voice is off without it. */
  readonly voiceChannelId: string | undefined;
};

export const loadDiscordConfig = (env: NodeJS.ProcessEnv = process.env): DiscordConfig => {
  const { DISCORD_BOT_TOKEN: token, DISCORD_CHANNEL_ID: channelId, DISCORD_VOICE_CHANNEL_ID: voiceChannelId } = env;
  if (!token || !channelId) throw new Error("DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID are required");
  return { token, channelId, voiceChannelId: voiceChannelId || undefined };
};
