import { Client, Events, GatewayIntentBits, type Message } from "discord.js";
import type { EventPublisher, WinstonEvent } from "../events.ts";

export interface DiscordConfig {
  readonly token: string;
  readonly channelId: string;
}

/** Undefined, and the producer off, unless both variables are set. */
export function loadDiscordConfig(env: NodeJS.ProcessEnv = process.env): DiscordConfig | undefined {
  const { DISCORD_BOT_TOKEN: token, DISCORD_CHANNEL_ID: channelId } = env;
  return token && channelId ? { token, channelId } : undefined;
}

/**
 * Forwards messages posted in one Discord channel as `discord.message` events. Messages from bots are skipped.
 * Needs the privileged Message Content intent enabled for the bot in the Discord developer portal.
 */
export async function startDiscordProducer(
  { token, channelId }: DiscordConfig,
  publisher: EventPublisher,
): Promise<() => Promise<void>> {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  });

  client.once(Events.ClientReady, (ready) => console.log(`discord: logged in as ${ready.user.tag}`));
  client.on(Events.MessageCreate, async (message) => {
    if (message.channelId !== channelId || message.author.bot) return;
    try {
      await publisher.publish(toEvent(message));
    } catch (error) {
      // Discord does not redeliver: a failed publish loses the message.
      console.error(`discord: failed to publish message ${message.id}`, error);
    }
  });

  await client.login(token);
  return () => client.destroy();
}

function toEvent(message: Message): WinstonEvent {
  return {
    id: message.id,
    source: "discord",
    type: "discord.message",
    time: message.createdAt.toISOString(),
    data: {
      channelId: message.channelId,
      author: { id: message.author.id, username: message.author.username },
      content: message.content,
      attachments: message.attachments.map((attachment) => ({ name: attachment.name, url: attachment.url })),
    },
  };
}
