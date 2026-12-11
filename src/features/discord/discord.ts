import { createHash } from "node:crypto";
import { defineExtension, defineTool, type Extension, section } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { Client, Events, GatewayIntentBits, type Message } from "discord.js";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import { clientSink, createPresenceExtension } from "../presence/presence.ts";

export type DiscordConfig = {
  readonly token: string;
  readonly channelId: string;
};

export const loadDiscordConfig = (env: NodeJS.ProcessEnv = process.env): DiscordConfig => {
  const { DISCORD_BOT_TOKEN: token, DISCORD_CHANNEL_ID: channelId } = env;
  if (!token || !channelId) throw new Error("DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID are required");
  return { token, channelId };
};

export type Discord = AsyncDisposable & {
  readonly client: Client;
  readonly channelId: string;
  /** Clears the bot's status when the connection is torn down. */
  readonly presence: { reset(): void };
};

/** Logs in. Needs the privileged Message Content intent enabled for the bot in the Discord developer portal. */
export const connectDiscord = async ({ token, channelId }: DiscordConfig): Promise<Discord> => {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  });
  client.once(Events.ClientReady, (ready) => log.info("discord.ready", { user: ready.user.tag }));
  await client.login(token);
  return {
    client,
    channelId,
    presence: { reset: () => client.user?.setPresence({ status: "online", activities: [] }) },
    [Symbol.asyncDispose]: () => client.destroy(),
  };
};

/** Producer: forwards messages posted in the channel as `discord.message` events. Messages from bots are skipped. */
export const forwardDiscordMessages = ({ client, channelId }: Discord, publisher: EventPublisher): void => {
  client.on(Events.MessageCreate, async (message) => {
    if (message.channelId !== channelId || message.author.bot) return;
    try {
      await publisher.publish(toEvent(message));
    } catch (error) {
      // Discord does not redeliver: a failed publish loses the message.
      log.error("discord.publish_failed", { messageId: message.id, error });
    }
  });
};

/** Lets the agent post to the channel, optionally as a reply to one of its messages. */
export const createDiscordExtension = ({ client, channelId }: Discord): Extension => {
  const send = defineTool({
    name: "discord_send",
    description:
      "Post a message to the Discord channel that discord.message events come from. Use replyTo with a message id to reply to it.",
    parameters: obj({
      content: str({ minLength: 1, maxLength: 2000 }),
      replyTo: opt(str({ description: "Id of the message to reply to" })),
    }),
    // Same nonce on a rerun, and Discord drops the duplicate.
    replay: "safe",
    execute: async ({ content, replyTo }, api) => {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isSendable()) throw new Error(`Channel ${channelId} is not sendable`);
      const sent = await channel.send({
        content,
        reply: replyTo ? { messageReference: replyTo, failIfNotExists: false } : undefined,
        allowedMentions: { parse: [], repliedUser: true },
        nonce: createHash("sha256").update(api.callId).digest("hex").slice(0, 25),
        enforceNonce: true,
      });
      return { output: [{ type: "text", text: `Sent message ${sent.id}` }] };
    },
  });
  return defineExtension({
    name: "discord",
    tools: [send],
    sections: [
      section(
        "discord",
        () =>
          "discord.message events are people writing to you. Answer them with discord_send when a reply is warranted; your final reply is not shown to them.",
      ),
    ],
  });
};

/** Shows what the agent is doing in the bot's Discord status. */
/** Shows what the agent is doing in the bot's Discord status. */
export const createDiscordPresenceExtension = (discord: Discord): ReturnType<typeof createPresenceExtension> =>
  createPresenceExtension({ sink: clientSink(discord.client), idle: "Waiting for an event" });

const toEvent = (message: Message): WinstonEvent => {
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
};
