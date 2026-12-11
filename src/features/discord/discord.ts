import { createHash } from "node:crypto";
import {
  defineExtension,
  defineTool,
  type Extension,
  GenerationTask,
  hook,
  section,
  ToolTask,
} from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { Client, Events, GatewayIntentBits, type Message } from "discord.js";
import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import { clientSink, describeCall, presenceFor } from "./presence.ts";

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

/** What the status shows while the agent works; see `createDiscordExtension`. */
export type PresenceOptions = {
  /** Shown while nothing is running. Without it the bot just shows as online. */
  readonly idle?: string;
  /** Show the tool's command or path next to its name. */
  readonly showDetail?: boolean;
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

/**
 * Lets the agent post to the channel, optionally as a reply to one of its messages, and keeps the bot's status in step
 * with what the agent is doing: "Thinking…" while a generation runs, the tool name while a tool call runs, and the idle
 * text otherwise.
 *
 * Hooks only observe, and a failing presence update is logged rather than thrown: presence must never fail a run.
 * Concurrent calls are counted, so a call cut off by a restart leaves a stale label at worst, not a stuck one.
 */
export const createDiscordExtension = (
  { client, channelId }: Discord,
  { idle, showDetail = false }: PresenceOptions = {},
): Extension => {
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
  const sink = clientSink(client);
  let generations = 0;
  let tools = 0;
  let current: string | undefined;

  const set = (data: ReturnType<typeof presenceFor>): void => {
    void Promise.resolve(sink.setActivity(data)).catch((error: unknown) =>
      log.warn("discord.presence_failed", { error }),
    );
  };

  const show = (): void => {
    if (tools > 0) set(presenceFor("online", current ?? "a tool call"));
    else if (generations > 0) set(presenceFor("online", "Thinking…"));
    else set(presenceFor(idle === undefined ? "online" : "idle", idle));
  };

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
    hooks: [
      hook(GenerationTask, {
        beforeRequest: () => {
          generations += 1;
          show();
          return undefined;
        },
        afterResponse: () => {
          generations = Math.max(0, generations - 1);
          show();
          return undefined;
        },
      }),
      hook(ToolTask, {
        beforeTool: (call) => {
          tools += 1;
          current = describeCall(call.name, call.arguments, showDetail);
          show();
          return undefined;
        },
        afterTool: () => {
          tools = Math.max(0, tools - 1);
          if (tools === 0) current = undefined;
          show();
          return undefined;
        },
      }),
    ],
  });
};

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
